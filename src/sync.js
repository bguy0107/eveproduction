import { transaction } from './db.js';

// Player structures have ids from here up; stations and systems are far below.
const FIRST_STRUCTURE_ID = 1_000_000_000_000;
const ROLE_RECHECK_MS = 3600_000;
const OFFICE = 27; // what a corporation's hangars are in
const NAMES_PER_REQUEST = 1000;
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
    const addAsset = db.prepare('INSERT OR REPLACE INTO assets VALUES (?, ?, ?, ?, ?)');
    for (const a of assets) {
      addAsset.run(owner, a.item_id, a.type_id, a.quantity, rootLocation(a, byItemId));
    }
    const addBlueprint = db.prepare('INSERT OR REPLACE INTO blueprints VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const b of blueprints) {
      const container = containerOf(b, byItemId);
      addBlueprint.run(owner, b.item_id, b.type_id, b.quantity, b.runs,
        b.material_efficiency, b.time_efficiency, rootLocation(b, byItemId) ?? null,
        container?.item_id ?? null, container?.type_id ?? null, containerNames.get(container?.item_id) ?? null);
    }
  });
}

export function createSync({ db, esi, accounts, progress, minIntervalMs, log = console.log }) {
  const running = new Map();
  /** Two requests to sync the same thing share one run. */
  const once = (key, fn) => {
    if (!running.has(key)) running.set(key, fn().finally(() => running.delete(key)));
    return running.get(key);
  };
  const nextSync = (expires) => Math.max(expires, Date.now() + minIntervalMs);

  async function nameLocations(owner, token) {
    const ids = db.prepare(`SELECT held.id FROM (
        SELECT root_location_id AS id FROM assets WHERE owner = ?
        UNION SELECT root_location_id FROM blueprints WHERE owner = ?) AS held
      LEFT JOIN locations ON locations.id = held.id
      WHERE held.id IS NOT NULL AND (locations.id IS NULL OR (locations.name IS NULL AND checked_at < ?))`)
      .all(owner, owner, Date.now() - LOCATION_RECHECK_MS).map((r) => r.id);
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

  /** The names people gave the containers and ships that hold blueprints. */
  async function nameContainers(owner, base, token, assets, blueprints) {
    const byItemId = new Map(assets.map((a) => [a.item_id, a]));
    const ids = [...new Set(blueprints.map((b) => containerOf(b, byItemId)?.item_id).filter(Boolean))];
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
      for (const r of db.prepare('SELECT container_id AS id, container_name AS name FROM blueprints WHERE owner = ? AND container_name IS NOT NULL').all(owner)) {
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
  }

  return { syncDue };
}
