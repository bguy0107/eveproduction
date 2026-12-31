import { transaction } from './db.js';
import { sharedRuns } from './patience.js';
import { CONTAINER_GROUPS } from './shipping.js';
import { DIVISIONS_SCOPE } from './sso.js';

const ROLE_RECHECK_MS = 3600_000;
const OFFICE = 27; // what a corporation's hangars are in
const NAMES_PER_REQUEST = 1000;
const HANGAR_NAMES_MS = 3600_000; // EVE updates them once an hour

/** The asset, then the container, ship and office around it, from the inside out. */
function withParents(asset, byItemId) {
  const path = [asset];
  const seen = new Set();
  let current = asset;
  while (byItemId.has(current.location_id) && !seen.has(current.location_id)) {
    seen.add(current.location_id);
    current = byItemId.get(current.location_id);
    path.push(current);
  }
  return path;
}

/** Follows containers and ships up to the station or structure they are in. */
export const rootLocation = (asset, byItemId) => withParents(asset, byItemId).at(-1).location_id;

/** Which of a corporation's seven hangars something is in, however deep, or 0. */
export function hangarOf(asset, byItemId) {
  const divisions = withParents(asset, byItemId).map((a) => /^CorpSAG([1-7])$/.exec(a.location_flag)?.[1]);
  return Number(divisions.findLast(Boolean) ?? 0);
}

/** The container or ship something is in, if any. */
const containerOf = (item, byItemId) => {
  const parent = byItemId.get(item.location_id);
  return parent && parent.type_id !== OFFICE ? parent : null;
};

/** containerNames: Map(item -> the name its owner gave it) */
export function saveAssets(db, owner, assets, blueprints, containerNames = new Map()) {
  const byItemId = new Map(assets.map((a) => [a.item_id, a]));
  transaction(db, () => {
    db.prepare('DELETE FROM assets WHERE owner = ?').run(owner);
    db.prepare('DELETE FROM blueprints WHERE owner = ?').run(owner);
    const addAsset = db.prepare('INSERT OR REPLACE INTO assets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const a of assets) {
      const container = containerOf(a, byItemId);
      addAsset.run(owner, a.item_id, a.type_id, a.quantity, rootLocation(a, byItemId), hangarOf(a, byItemId), a.is_singleton ? 1 : 0,
        container?.item_id ?? null, container?.type_id ?? null, containerNames.get(container?.item_id) ?? null);
    }
    const addBlueprint = db.prepare('INSERT OR REPLACE INTO blueprints VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const remember = db.prepare('INSERT INTO known_blueprints VALUES (?, ?, ?) ON CONFLICT (item_id) DO UPDATE SET me = excluded.me, original = excluded.original');
    for (const b of blueprints) {
      remember.run(b.item_id, b.material_efficiency, b.runs === -1 ? 1 : 0);
      const container = containerOf(b, byItemId);
      addBlueprint.run(owner, b.item_id, b.type_id, b.quantity, b.runs,
        b.material_efficiency, b.time_efficiency, rootLocation(b, byItemId) ?? null,
        container?.item_id ?? null, container?.type_id ?? null, containerNames.get(container?.item_id) ?? null);
    }
  });
}

export function createSync({ db, esi, accounts, names, progress, minIntervalMs, log = console.log }) {
  const once = sharedRuns();
  const nextSync = (expires) => Math.max(expires, Date.now() + minIntervalMs);

  const nameLocations = (owner, token) => names.locations(
    db.prepare(`SELECT root_location_id AS id FROM assets WHERE owner = ? AND root_location_id IS NOT NULL
      UNION SELECT root_location_id FROM blueprints WHERE owner = ? AND root_location_id IS NOT NULL`)
      .all(owner, owner).map((r) => r.id), token);

  /** The names people gave the containers that hold anything, and the ships that hold blueprints. */
  async function nameContainers(owner, base, token, assets, blueprints) {
    const byItemId = new Map(assets.map((a) => [a.item_id, a]));
    const boxTypes = new Set(db.prepare(`SELECT id FROM types WHERE group_name IN ${CONTAINER_GROUPS}`).all().map((t) => t.id));
    const boxes = assets.map((a) => containerOf(a, byItemId)).filter((c) => boxTypes.has(c?.type_id));
    const ids = [...new Set([...blueprints.map((b) => containerOf(b, byItemId)), ...boxes].map((c) => c?.item_id).filter(Boolean))];
    const names = new Map();
    const ask = async (body) => {
      const { data } = await esi.request(`${base}/assets/names`, { token, method: 'POST', body });
      // EVE says "None" for something without a name of its own.
      for (const n of data) if (n.name && n.name !== 'None') names.set(n.item_id, n.name);
    };
    try {
      for (let i = 0; i < ids.length; i += NAMES_PER_REQUEST) {
        const some = ids.slice(i, i + NAMES_PER_REQUEST);
        try {
          await ask(some);
        } catch (err) {
          // One item that can't have a name makes EVE refuse the whole list, so halve it to find the others.
          if (err.status !== 404) throw err;
          const split = async (list) => {
            if (list.length < 2) return;
            const half = list.length >> 1;
            for (const part of [list.slice(0, half), list.slice(half)]) {
              await ask(part).catch((e) => { if (e.status !== 404) throw e; return split(part); });
            }
          };
          await split(some);
        }
      }
    } catch (err) {
      // The assets matter more than these names, so keep the ones from last time.
      log(`Container names failed for ${owner}: ${err.message}`);
      for (const r of db.prepare(`SELECT container_id AS id, container_name AS name FROM blueprints WHERE owner = ? AND container_name IS NOT NULL
        UNION SELECT container_id, container_name FROM assets WHERE owner = ? AND container_name IS NOT NULL`).all(owner, owner)) {
        if (!names.has(r.id)) names.set(r.id, r.name);
      }
    }
    return names;
  }

  async function pull(owner, base, token) {
    const startedAt = Date.now();
    const [assets, blueprints] = await Promise.all([
      esi.all(`${base}/assets`, { token, concurrency: 5 }),
      esi.all(`${base}/blueprints`, { token, concurrency: 5 }),
    ]);
    saveAssets(db, owner, assets.data, blueprints.data,
      await nameContainers(owner, base, token, assets.data, blueprints.data));
    await nameLocations(owner, token);
    progress.took(owner, Date.now() - startedAt);
    return Math.max(assets.expires, blueprints.expires);
  }

  /** Asks EVE whether a character may read its corporation's assets: a Director, or the CEO. */
  async function checkRoles(row, token) {
    if (!accounts.wantsCorporation(row)) return;
    const { data } = await esi.request(`/characters/${row.id}/roles`, { token });
    let allowed = Boolean(data.roles?.includes('Director'));
    if (!allowed) {
      // EVE doesn't always list roles for a CEO, who outranks directors.
      const { data: corporation } = await esi.request(`/corporations/${row.corporation_id}`);
      allowed = corporation.ceo_id === row.id;
    }
    db.prepare('UPDATE characters SET is_director = ?, roles_checked_at = ? WHERE id = ?')
      .run(allowed ? 1 : 0, Date.now(), row.id);
  }

  const syncCharacter = (row) => once(`char:${row.id}`, async () => {
    try {
      const token = await accounts.accessToken(row.id);
      await checkRoles(row, token);
      const expires = await pull(`char:${row.id}`, `/characters/${row.id}`, token);
      db.prepare('UPDATE characters SET synced_at = ?, sync_after = ?, sync_error = NULL WHERE id = ?')
        .run(Date.now(), nextSync(expires), row.id);
    } catch (err) {
      log(`Sync failed for character ${row.id}: ${err.message}`);
      db.prepare('UPDATE characters SET sync_error = ? WHERE id = ?').run(err.message, row.id);
    }
  });

  const syncCorporation = (corporationId, directors) => once(`corp:${corporationId}`, async () => {
    let problem;
    for (const director of directors) {
      try {
        const token = await accounts.accessToken(director.id);
        const expires = await pull(`corp:${corporationId}`, `/corporations/${corporationId}`, token);
        db.prepare('UPDATE corporations SET synced_at = ?, sync_after = ?, sync_error = NULL WHERE id = ?')
          .run(Date.now(), nextSync(expires), corporationId);
        return;
      } catch (err) {
        log(`Sync failed for corporation ${corporationId} with character ${director.id}: ${err.message}`);
        problem = err.status === 403
          ? `EVE refused to give ${director.name} the corporation’s assets. Check that ${director.name} has the Director role in game.`
          : err.message;
      }
    }
    db.prepare('UPDATE corporations SET sync_error = ? WHERE id = ?').run(problem, corporationId);
  });

  /** Reads what corporations call their hangars, for directors whose login covers that. Assets don't wait for it or fail with it. */
  async function syncHangarNames(userId) {
    const readers = db.prepare(`SELECT c.id, c.scopes, c.corporation_id FROM corporations JOIN characters c ON c.corporation_id = corporations.id
        AND c.is_director = 1 AND c.refresh_token IS NOT NULL
      WHERE COALESCE(corporations.hangars_at, 0) <= ? AND (? IS NULL OR c.user_id = ?) ORDER BY c.id`)
      .all(Date.now() - HANGAR_NAMES_MS, userId, userId).filter((c) => c.scopes.split(' ').includes(DIVISIONS_SCOPE));
    for (const [id, directors] of Map.groupBy(readers, (c) => c.corporation_id)) {
      await once(`hangars:${id}`, async () => {
        for (const director of directors) {
          try {
            const { data } = await esi.request(`/corporations/${id}/divisions`, { token: await accounts.accessToken(director.id) });
            const names = Object.fromEntries((data.hangar ?? []).filter((d) => d.name?.trim()).map((d) => [d.division, d.name.trim()]));
            db.prepare('UPDATE corporations SET hangar_names = ?, hangars_at = ? WHERE id = ?').run(JSON.stringify(names), Date.now(), id);
            return;
          } catch (err) {
            log(`Hangar names failed for corporation ${id} with character ${director.id}: ${err.message}`);
          }
        }
        // Keeps the last known names, and tries again in an hour.
        db.prepare('UPDATE corporations SET hangars_at = ? WHERE id = ?').run(Date.now(), id);
      });
    }
  }

  const dueCharacters = (userId) => db.prepare(`SELECT * FROM characters WHERE refresh_token IS NOT NULL
    AND sync_after <= ? AND (? IS NULL OR user_id = ?)`).all(Date.now(), userId, userId);

  /** Directors who can read the corporations that are due, by corporation. */
  const dueCorporations = (userId) => Map.groupBy(db.prepare(`SELECT c.id, c.name, c.corporation_id FROM corporations
      JOIN characters c ON c.corporation_id = corporations.id AND c.is_director = 1
        AND c.refresh_token IS NOT NULL
      WHERE corporations.sync_after <= ? AND (? IS NULL OR c.user_id = ?) ORDER BY c.id`)
    .all(Date.now(), userId, userId), (d) => d.corporation_id);

  /** Syncs everything that is due, for one user or for everyone. */
  async function syncDue(userId = null) {
    const load = progress.start('assets', [
      ...dueCharacters(userId).map((c) => `char:${c.id}`), ...[...dueCorporations(userId).keys()].map((id) => `corp:${id}`)]);
    try {
      await syncAll(userId);
    } finally {
      load.end();
    }
  }

  async function syncAll(userId) {
    const now = Date.now();
    for (const row of dueCharacters(userId)) await syncCharacter(row);

    // Someone may have been made a director since. Look again at once when a person asks, else once an hour.
    const unsure = db.prepare(`SELECT * FROM characters WHERE refresh_token IS NOT NULL AND is_director = 0
      AND COALESCE(roles_checked_at, 0) <= ? AND (? IS NULL OR user_id = ?)`)
      .all(userId ? now : now - ROLE_RECHECK_MS, userId, userId).filter(accounts.wantsCorporation);
    for (const row of unsure) {
      try {
        await checkRoles(row, await accounts.accessToken(row.id));
      } catch (err) {
        log(`Role check failed for character ${row.id}: ${err.message}`);
      }
    }

    for (const [corporationId, members] of dueCorporations(userId)) {
      await syncCorporation(corporationId, members);
    }
    await syncHangarNames(userId);
  }

  return { syncDue };
}
