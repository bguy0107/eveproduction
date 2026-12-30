import { transaction } from './db.js';
import { dropContracts } from './contracts.js';
import { dropOrders } from './orders.js';
import { dropPoints } from './totals.js';
import { dropColonies } from './planets.js';
import { dropWallets } from './wallets.js';
import { atMost } from './patience.js';
import { randomToken, sha256 } from './secrets.js';
import { CORPORATION_SCOPES, LoginExpiredError, OPEN_WINDOW_SCOPE } from './sso.js';

const SESSION_MS = 30 * 24 * 3600_000;
const CORP_CHECK_MS = 3600_000;
const CORP_CHECK_RETRY_MS = 5 * 60_000;
// How long a page may wait for that check. After this it uses the last known answer.
const CORP_CHECK_PATIENCE_MS = 2000;
// Below this are NPC corporations, which anyone can be in.
const FIRST_PLAYER_CORPORATION = 98_000_000;

export class NotAllowedError extends Error {}

const hasAll = (have, want) => want.every((s) => have.includes(s));

export function createAccounts({ db, vault, sso, esi, allowedCorporations = [],
  patienceMs = CORP_CHECK_PATIENCE_MS }) {
  const character = (id) => db.prepare('SELECT * FROM characters WHERE id = ?').get(id);

  function allowedCorps() {
    if (allowedCorporations.length) return allowedCorporations;
    const saved = db.prepare("SELECT value FROM meta WHERE key = 'home_corporation'").get()?.value;
    return saved ? [Number(saved)] : [];
  }

  /** The first person to sign in claims the app for their corporation. */
  function claimIfNew(characterId, corporationId) {
    if (allowedCorporations.length) return;
    if (db.prepare("SELECT 1 FROM meta WHERE key IN ('home_corporation', 'home_character')").get()) return;
    const [key, value] = corporationId >= FIRST_PLAYER_CORPORATION
      ? ['home_corporation', corporationId] : ['home_character', characterId];
    db.prepare('INSERT INTO meta VALUES (?, ?)').run(key, String(value));
  }

  const isMember = (characterId, corporationId) =>
    allowedCorps().includes(corporationId) ||
    db.prepare("SELECT value FROM meta WHERE key = 'home_character'").get()?.value === String(characterId);

  async function fetchCorporation(characterId) {
    const { data } = await esi.request('/characters/affiliation', { method: 'POST', body: [characterId] });
    const corporationId = data[0]?.corporation_id;
    if (!corporationId) throw new Error('EVE did not say which corporation this character is in.');
    return corporationId;
  }

  async function rememberCorporation(id) {
    if (db.prepare('SELECT 1 FROM corporations WHERE id = ?').get(id)) return;
    const { data } = await esi.request(`/corporations/${id}`);
    db.prepare('INSERT OR IGNORE INTO corporations (id, name) VALUES (?, ?)').run(id, data.name);
  }

  function dropCharacterData(id) {
    db.prepare('DELETE FROM assets WHERE owner = ?').run(`char:${id}`);
    db.prepare('DELETE FROM blueprints WHERE owner = ?').run(`char:${id}`);
    db.prepare('DELETE FROM jobs WHERE owner = ?').run(`char:${id}`);
    db.prepare('DELETE FROM finished_jobs WHERE owner = ?').run(`char:${id}`);
    db.prepare('DELETE FROM job_reads WHERE owner = ?').run(`char:${id}`);
    dropContracts(db, `char:${id}`);
    dropOrders(db, `char:${id}`);
    dropWallets(db, `char:${id}`);
    dropColonies(db, `char:${id}`);
    dropPoints(db, `char:${id}`);
  }

  /** Leaving a corporation ends the approval, so rejoining needs a new one. */
  const dropOldApprovals = (id, corporationId) =>
    db.prepare('DELETE FROM corporation_viewers WHERE character_id = ? AND corporation_id <> ?').run(id, corporationId);

  const dropEmptyUsers = () =>
    db.prepare('DELETE FROM users WHERE id NOT IN (SELECT user_id FROM characters)').run();

  /** Stores a completed EVE login and returns the user it belongs to. */
  async function completeLogin(login, linkUserId = null) {
    const corporationId = await fetchCorporation(login.characterId);
    await rememberCorporation(corporationId);

    return transaction(db, () => {
      claimIfNew(login.characterId, corporationId);
      let existing = character(login.characterId);
      // The character was sold to someone else: the old account loses it.
      if (existing && existing.owner_hash && login.ownerHash && existing.owner_hash !== login.ownerHash) {
        dropCharacterData(existing.id);
        db.prepare('DELETE FROM characters WHERE id = ?').run(existing.id);
        dropEmptyUsers();
        existing = undefined;
      }
      if (linkUserId && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(linkUserId)) linkUserId = null;

      let userId = linkUserId ?? existing?.user_id;
      const member = isMember(login.characterId, corporationId) || (userId && userHasAccess(userId));
      if (!member) {
        throw new NotAllowedError(`${login.name} is not in a corporation that can use this app.`);
      }
      if (!userId) {
        userId = Number(db.prepare('INSERT INTO users (created_at) VALUES (?)').run(Date.now()).lastInsertRowid);
      }
      db.prepare(`INSERT INTO characters (id, user_id, name, owner_hash, corporation_id, corp_checked_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id,
        name = excluded.name, owner_hash = excluded.owner_hash,
        is_director = CASE WHEN corporation_id = excluded.corporation_id THEN is_director ELSE 0 END,
        corporation_id = excluded.corporation_id,
        corp_checked_at = excluded.corp_checked_at`)
        .run(login.characterId, userId, login.name, login.ownerHash, corporationId, Date.now());
      dropOldApprovals(login.characterId, corporationId);
      dropEmptyUsers();

      // A plain sign-in must not replace a login that also covers corporation access.
      const keepOld = existing?.refresh_token && !hasAll(login.scopes, existing.scopes.split(' '));
      if (!keepOld) saveTokens(login);
      return userId;
    });
  }

  function saveTokens(login) {
    db.prepare(`UPDATE characters SET scopes = ?, refresh_token = ?, access_token = ?, access_expires_at = ?,
      sync_after = 0, sync_error = NULL, roles_checked_at = NULL WHERE id = ?`)
      .run(login.scopes.join(' '), vault.seal(login.refreshToken), vault.seal(login.accessToken),
        login.expiresAt, login.characterId);
  }

  const refreshing = new Map();
  /** A working access token for a character. Concurrent callers share one refresh. */
  async function accessToken(id) {
    const row = character(id);
    if (!row?.refresh_token) throw new LoginExpiredError('EVE login expired. Sign in again.');
    if (row.access_token && row.access_expires_at > Date.now()) return vault.open(row.access_token);
    if (!refreshing.has(id)) {
      refreshing.set(id, (async () => {
        try {
          const login = await sso.refresh(vault.open(row.refresh_token));
          db.prepare(`UPDATE characters SET refresh_token = ?, access_token = ?, access_expires_at = ?
            WHERE id = ?`).run(vault.seal(login.refreshToken ?? vault.open(row.refresh_token)),
            vault.seal(login.accessToken), login.expiresAt, id);
          return login.accessToken;
        } catch (err) {
          if (err instanceof LoginExpiredError) {
            db.prepare(`UPDATE characters SET refresh_token = NULL, access_token = NULL, scopes = '',
              is_director = 0, sync_error = ? WHERE id = ?`).run(err.message, id);
          }
          throw err;
        } finally {
          refreshing.delete(id);
        }
      })());
    }
    return refreshing.get(id);
  }

  const userCharacters = (userId) =>
    db.prepare('SELECT * FROM characters WHERE user_id = ? ORDER BY name').all(userId);

  function userHasAccess(userId) {
    return userCharacters(userId).some((c) => isMember(c.id, c.corporation_id));
  }

  const membershipChecks = new Map(); // user -> { startedAt, done, retryAt }

  /**
   * Re-reads which corporation the user's characters are in, at most once an hour. Pages share one check and
   * wait for it only briefly, so they stay quick while EVE is slow or down.
   */
  async function refreshMembership(userId) {
    const stale = userCharacters(userId).filter((c) => c.corp_checked_at < Date.now() - CORP_CHECK_MS);
    if (!stale.length) return;
    let check = membershipChecks.get(userId);
    if (!check || check.retryAt <= Date.now()) {
      check = { startedAt: Date.now(), retryAt: Infinity };
      check.done = checkMembership(stale).finally(() => { check.retryAt = Date.now() + CORP_CHECK_RETRY_MS; });
      membershipChecks.set(userId, check);
    }
    const patience = check.startedAt + patienceMs - Date.now();
    if (patience > 0) await atMost(patience, check.done);
  }

  async function checkMembership(stale) {
    try {
      const { data } = await esi.request('/characters/affiliation', { method: 'POST', body: stale.map((c) => c.id) });
      for (const a of data) {
        await rememberCorporation(a.corporation_id);
        db.prepare(`UPDATE characters SET corp_checked_at = ?, corporation_id = ?,
          is_director = CASE WHEN corporation_id = ? THEN is_director ELSE 0 END WHERE id = ?`)
          .run(Date.now(), a.corporation_id, a.corporation_id, a.character_id);
        dropOldApprovals(a.character_id, a.corporation_id);
      }
    } catch (err) {
      // EVE goes down every day. Keep the last known answer until it is back.
      console.warn(`Could not check corporation membership: ${err.message}`);
    }
  }

  /** Corporations whose assets this user may see: as a director, or because a director approved them. */
  function visibleCorporations(userId) {
    return db.prepare(`SELECT corporations.*, MAX(c.is_director) AS director FROM corporations
      JOIN characters c ON c.corporation_id = corporations.id
      LEFT JOIN corporation_viewers v ON v.corporation_id = corporations.id AND v.character_id = c.id
      WHERE c.user_id = ? AND (c.is_director = 1 OR v.character_id IS NOT NULL)
      GROUP BY corporations.id ORDER BY corporations.name`).all(userId);
  }

  const isDirector = (userId, corporationId) => Boolean(db.prepare(
    'SELECT 1 FROM characters WHERE user_id = ? AND corporation_id = ? AND is_director = 1').get(userId, corporationId));

  /** Whether any director's EVE login still works for reading the corporation's assets. */
  const hasReader = (corporationId) => Boolean(db.prepare(
    'SELECT 1 FROM characters WHERE corporation_id = ? AND is_director = 1 AND refresh_token IS NOT NULL').get(corporationId));

  /** Signed-in members of a corporation, for a director deciding who sees its assets. */
  function corporationMembers(corporationId) {
    return db.prepare(`SELECT c.id, c.name, c.is_director AS director, v.character_id IS NOT NULL AS approved
      FROM characters c LEFT JOIN corporation_viewers v
        ON v.character_id = c.id AND v.corporation_id = c.corporation_id
      WHERE c.corporation_id = ? ORDER BY c.name`).all(corporationId);
  }

  function setViewer(corporationId, characterId, approved) {
    if (approved) {
      db.prepare(`INSERT OR IGNORE INTO corporation_viewers
        SELECT corporation_id, id FROM characters WHERE id = ? AND corporation_id = ?`).run(characterId, corporationId);
    } else {
      db.prepare('DELETE FROM corporation_viewers WHERE corporation_id = ? AND character_id = ?')
        .run(corporationId, characterId);
    }
  }

  return {
    completeLogin, accessToken, userCharacters, userHasAccess, refreshMembership, visibleCorporations,
    isDirector, hasReader, corporationMembers, setViewer,

    canOpenWindows: (row) => Boolean(row.refresh_token) && row.scopes.split(' ').includes(OPEN_WINDOW_SCOPE),
    wantsCorporation: (row) => hasAll(row.scopes.split(' '), CORPORATION_SCOPES),

    removeCharacter(userId, id) {
      transaction(db, () => {
        const { changes } = db.prepare('DELETE FROM characters WHERE id = ? AND user_id = ?').run(id, userId);
        if (changes) dropCharacterData(id);
        dropEmptyUsers();
      });
    },

    createState({ linkUserId = null, corp = false }) {
      const state = randomToken();
      db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(Date.now());
      db.prepare('INSERT INTO oauth_states VALUES (?, ?, ?, ?)')
        .run(state, linkUserId, corp ? 1 : 0, Date.now() + 10 * 60_000);
      return state;
    },
    takeState(state) {
      const row = db.prepare('DELETE FROM oauth_states WHERE state = ? RETURNING *').get(state);
      return row && row.expires_at > Date.now() ? row : null;
    },

    createSession(userId) {
      const id = randomToken();
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
      db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha256(id), userId, Date.now() + SESSION_MS);
      return { id, maxAge: SESSION_MS };
    },
    sessionUser(id) {
      if (!id) return null;
      return db.prepare(`SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id
        WHERE id_hash = ? AND expires_at > ?`).get(sha256(id), Date.now()) ?? null;
    },
    endSession(id) {
      db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sha256(id));
    },
  };
}
