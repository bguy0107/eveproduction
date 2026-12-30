import { sharedRuns } from './patience.js';

/*
 * What jobs, contracts, market orders, wallets and colonies have in common: all are read every few minutes for each character and corporation, with
 * scopes that older logins don't have. A kind is { table, noun, characterScope, corporationScope, role }. Its table
 * notes when each owner was last read, and when that last differed from the time before.
 */

const canRead = (row, scope) => Boolean(row.refresh_token) && row.scopes.split(' ').includes(scope);

/** Notes a successful read. */
export function noteRead(db, { table }, owner, changed) {
  const now = Date.now();
  db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, NULL) ON CONFLICT (owner) DO UPDATE SET read_at = excluded.read_at,
    changed_at = CASE WHEN ? AND read_at IS NOT NULL THEN changed_at ELSE excluded.changed_at END, error = NULL`)
    .run(owner, now, now, changed ? 0 : 1);
}

/**
 * Makes a function that reads one user's characters and the corporations they direct, or everyone's.
 * read(owner, path, token, characterId) does the reading for one of them, path being where EVE keeps what they have.
 */
export function createReader({ db, accounts, kind, read, log }) {
  const once = sharedRuns();

  const failed = (owner, message) => db.prepare(`INSERT INTO ${kind.table} VALUES (?, NULL, NULL, ?)
    ON CONFLICT (owner) DO UPDATE SET error = excluded.error`).run(owner, message);

  const readCharacter = (row) => once(`char:${row.id}`, async () => {
    try {
      await read(`char:${row.id}`, `/characters/${row.id}`, await accounts.accessToken(row.id), row.id);
    } catch (err) {
      log(`Reading ${kind.noun} failed for character ${row.id}: ${err.message}`);
      failed(`char:${row.id}`, err.message);
    }
  });

  const readCorporation = (corporationId, readers) => once(`corp:${corporationId}`, async () => {
    let problem;
    for (const reader of readers) {
      try {
        return await read(`corp:${corporationId}`, `/corporations/${corporationId}`, await accounts.accessToken(reader.id), reader.id);
      } catch (err) {
        log(`Reading ${kind.noun} failed for corporation ${corporationId} with character ${reader.id}: ${err.message}`);
        problem = err.status === 403
          ? `EVE refused to give ${reader.name} the corporation’s ${kind.noun}. Check that ${reader.name} has the ${kind.role} role in game.`
          : err.message;
      }
    }
    failed(`corp:${corporationId}`, problem);
  });

  return async function sync(userId = null) {
    const rows = db.prepare('SELECT * FROM characters WHERE ? IS NULL OR user_id = ? ORDER BY id').all(userId, userId);
    for (const row of rows.filter((r) => canRead(r, kind.characterScope))) await readCharacter(row);
    const readers = rows.filter((r) => r.is_director && canRead(r, kind.corporationScope));
    for (const [corporationId, directors] of Map.groupBy(readers, (r) => r.corporation_id)) {
      await readCorporation(corporationId, directors);
    }
  };
}

const readOf = (db, { table }, owner) => db.prepare(`SELECT * FROM ${table} WHERE owner = ?`).get(owner);

/** Changes when what any of these owners have does. */
export const readsVersion = (db, kind, owners) => owners.map((o) => `${o}@${readOf(db, kind, o)?.changed_at ?? ''}`).join();

/** What stands in the way of seeing everything: logins from before the app read this, expired ones, and refusals.
 * whose: 'corporation' or 'personal' leaves out what only matters for the other. characterId: leaves out their other characters */
export function readProblems(db, kind, accounts, userId, whose = 'all', characterId = null) {
  const characters = accounts.userCharacters(userId).filter((c) => characterId === null || c.id === characterId);
  const corporations = whose === 'personal' ? [] : accounts.visibleCorporations(userId);
  const own = whose !== 'corporation';
  const directorsOf = (id) => db.prepare('SELECT * FROM characters WHERE corporation_id = ? AND is_director = 1').all(id);
  const unread = corporations.filter((c) => !directorsOf(c.id).some((d) => canRead(d, kind.corporationScope)));

  const logins = characters.map((c) => ({
    name: c.name, expired: !c.refresh_token, own: own && !canRead(c, kind.characterScope),
    corporation: c.is_director ? unread.find((u) => u.id === c.corporation_id)?.name ?? null : null,
    // A plain login would not replace one that covers the corporation.
    corp: Boolean(c.is_director) || accounts.wantsCorporation(c),
  })).filter((l) => l.own || l.corporation);
  const readable = [
    ...characters.filter((c) => own && canRead(c, kind.characterScope)).map((c) => ({ owner: `char:${c.id}`, name: c.name })),
    ...corporations.filter((c) => !unread.includes(c)).map((c) => ({ owner: `corp:${c.id}`, name: c.name })),
  ].map((o) => ({ name: o.name, read: readOf(db, kind, o.owner) }));
  return {
    logins,
    // Someone else has to sign in again for these.
    waiting: unread.filter((c) => !c.director).map((c) => c.name),
    errors: readable.filter((o) => o.read?.error).map((o) => ({ name: o.name, error: o.read.error, readAt: o.read.read_at })),
    reading: readable.filter((o) => !o.read).map((o) => o.name),
  };
}
