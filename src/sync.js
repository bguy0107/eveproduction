import { transaction } from './db.js';

// Player structures have ids from here up; stations and systems are far below.
const FIRST_STRUCTURE_ID = 1_000_000_000_000;
const LOCATION_RECHECK_MS = 7 * 24 * 3600_000;

/** Follows containers and ships up to the station or structure they are in. */
export function rootLocation(asset, byItemId) {
  let current = asset;
  const seen = new Set();
  while (byItemId.has(current.location_id) && !seen.has(current.location_id)) {
    seen.add(current.location_id);
    current = byItemId.get(current.location_id);
  }
  return current.location_id;
}

export function saveAssets(db, owner, assets, blueprints) {
  const byItemId = new Map(assets.map((a) => [a.item_id, a]));
  transaction(db, () => {
    db.prepare('DELETE FROM assets WHERE owner = ?').run(owner);
    db.prepare('DELETE FROM blueprints WHERE owner = ?').run(owner);
    const addAsset = db.prepare('INSERT OR REPLACE INTO assets VALUES (?, ?, ?, ?, ?)');
    for (const a of assets) {
      addAsset.run(owner, a.item_id, a.type_id, a.quantity, rootLocation(a, byItemId));
    }
    const addBlueprint = db.prepare('INSERT OR REPLACE INTO blueprints VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const b of blueprints) {
      addBlueprint.run(owner, b.item_id, b.type_id, b.quantity, b.runs,
        b.material_efficiency, b.time_efficiency);
    }
  });
}

export function createSync({ db, esi, accounts, minIntervalMs, log = console.log }) {
  const running = new Map();
  /** Two requests to sync the same thing share one run. */
  const once = (key, fn) => {
    if (!running.has(key)) running.set(key, fn().finally(() => running.delete(key)));
    return running.get(key);
  };
  const nextSync = (expires) => Math.max(expires, Date.now() + minIntervalMs);

  async function nameLocations(owner, token) {
    const ids = db.prepare(`SELECT DISTINCT root_location_id AS id FROM assets
      LEFT JOIN locations ON locations.id = root_location_id
      WHERE owner = ? AND (locations.id IS NULL OR (locations.name IS NULL AND checked_at < ?))`)
      .all(owner, Date.now() - LOCATION_RECHECK_MS).map((r) => r.id);
    const save = db.prepare(`INSERT INTO locations VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET
      name = excluded.name, checked_at = excluded.checked_at`);

    const fixed = ids.filter((id) => id < FIRST_STRUCTURE_ID);
    const byId = new Map();
    if (fixed.length) {
      try {
        // One unknown id makes EVE refuse the whole list, so fall back to asking one by one.
        const { data } = await esi.request('/universe/names', { method: 'POST', body: fixed });
        for (const n of data) byId.set(n.id, n.name);
      } catch (err) {
        if (err.status !== 404) throw err;
        for (const id of fixed) {
          await esi.request('/universe/names', { method: 'POST', body: [id] })
            .then(({ data }) => byId.set(id, data[0]?.name), () => {});
        }
      }
      for (const id of fixed) save.run(id, byId.get(id) ?? null, Date.now());
    }
    for (const id of ids.filter((i) => i >= FIRST_STRUCTURE_ID)) {
      try {
        const { data } = await esi.request(`/universe/structures/${id}`, { token });
        save.run(id, data.name, Date.now());
      } catch (err) {
        // 403: the character can't dock there. The assets still count, without a name.
        if (![401, 403, 404].includes(err.status)) throw err;
        save.run(id, null, Date.now());
      }
    }
  }

  async function pull(owner, base, token) {
    const [assets, blueprints] = await Promise.all([
      esi.all(`${base}/assets`, { token, concurrency: 5 }),
      esi.all(`${base}/blueprints`, { token, concurrency: 5 }),
    ]);
    saveAssets(db, owner, assets.data, blueprints.data);
    await nameLocations(owner, token);
    return Math.max(assets.expires, blueprints.expires);
  }

  const syncCharacter = (row) => once(`char:${row.id}`, async () => {
    try {
      const token = await accounts.accessToken(row.id);
      let director = 0;
      if (accounts.wantsCorporation(row)) {
        const { data } = await esi.request(`/characters/${row.id}/roles`, { token });
        director = data.roles?.includes('Director') ? 1 : 0;
      }
      db.prepare('UPDATE characters SET is_director = ? WHERE id = ?').run(director, row.id);
      const expires = await pull(`char:${row.id}`, `/characters/${row.id}`, token);
      db.prepare('UPDATE characters SET synced_at = ?, sync_after = ?, sync_error = NULL WHERE id = ?')
        .run(Date.now(), nextSync(expires), row.id);
    } catch (err) {
      log(`Sync failed for character ${row.id}: ${err.message}`);
      db.prepare('UPDATE characters SET sync_error = ? WHERE id = ?').run(err.message, row.id);
    }
  });

  const syncCorporation = (corporationId, directorId) => once(`corp:${corporationId}`, async () => {
    try {
      const token = await accounts.accessToken(directorId);
      const expires = await pull(`corp:${corporationId}`, `/corporations/${corporationId}`, token);
      db.prepare('UPDATE corporations SET synced_at = ?, sync_after = ?, sync_error = NULL WHERE id = ?')
        .run(Date.now(), nextSync(expires), corporationId);
    } catch (err) {
      log(`Sync failed for corporation ${corporationId}: ${err.message}`);
      db.prepare('UPDATE corporations SET sync_error = ? WHERE id = ?').run(err.message, corporationId);
    }
  });

  /** Syncs everything that is due, for one user or for everyone. */
  async function syncDue(userId = null) {
    const due = db.prepare(`SELECT * FROM characters WHERE refresh_token IS NOT NULL AND sync_after <= ?
      AND (? IS NULL OR user_id = ?)`).all(Date.now(), userId, userId);
    for (const row of due) await syncCharacter(row);

    const corps = db.prepare(`SELECT corporations.id, MIN(c.id) AS director FROM corporations
      JOIN characters c ON c.corporation_id = corporations.id AND c.is_director = 1
        AND c.refresh_token IS NOT NULL
      WHERE corporations.sync_after <= ? AND (? IS NULL OR c.user_id = ?) GROUP BY corporations.id`)
      .all(Date.now(), userId, userId);
    for (const corp of corps) await syncCorporation(corp.id, corp.director);
  }

  return { syncDue };
}
