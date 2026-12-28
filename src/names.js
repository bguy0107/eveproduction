// Player structures have ids from here up; stations and systems are far below.
export const FIRST_STRUCTURE_ID = 1_000_000_000_000;
const NAMES_PER_REQUEST = 1000;
const RECHECK_MS = 7 * 24 * 3600_000;

/** Looks up the names of places and characters once, and remembers them. */
export function createNames({ db, esi }) {
  /** The ids that have no name yet. Ones EVE couldn't name are tried again after a week. */
  function unnamed(table, ids) {
    const known = db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND (name IS NOT NULL OR checked_at >= ?)`);
    return [...new Set(ids)].filter((id) => !known.get(id, Date.now() - RECHECK_MS));
  }

  const save = (table, id, name) => db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET
    name = excluded.name, checked_at = excluded.checked_at`).run(id, name ?? null, Date.now());

  /** One unknown id makes EVE refuse the whole list, so that is halved to find the others. */
  async function ask(ids, byId) {
    try {
      const { data } = await esi.request('/universe/names', { method: 'POST', body: ids });
      for (const n of data) byId.set(n.id, n.name);
    } catch (err) {
      if (err.status !== 404) throw err;
      if (ids.length < 2) return;
      const half = ids.length >> 1;
      await ask(ids.slice(0, half), byId);
      await ask(ids.slice(half), byId);
    }
  }

  async function lookUp(table, ids) {
    for (let i = 0; i < ids.length; i += NAMES_PER_REQUEST) {
      const some = ids.slice(i, i + NAMES_PER_REQUEST);
      const byId = new Map();
      await ask(some, byId);
      for (const id of some) save(table, id, byId.get(id));
    }
  }

  return {
    /** Corporations and alliances work too. */
    characters: (ids) => lookUp('character_names', unnamed('character_names', ids)),

    /** token: of a character who may be able to dock at the structures */
    async locations(ids, token) {
      const missing = unnamed('locations', ids);
      await lookUp('locations', missing.filter((id) => id < FIRST_STRUCTURE_ID));
      for (const id of missing.filter((i) => i >= FIRST_STRUCTURE_ID)) {
        try {
          const { data } = await esi.request(`/universe/structures/${id}`, { token });
          save('locations', id, data.name);
        } catch (err) {
          // 403: the character can't dock there. What is in it still counts, without a name.
          if (![401, 403, 404].includes(err.status)) throw err;
          save('locations', id, null);
        }
      }
    },
  };
}
