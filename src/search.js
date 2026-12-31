const BLUEPRINT_CATEGORY = 9;
const STATION_CATEGORY = 3;
// These carry the name of a ship or module, which is what people usually look for: blueprints, then SKINs and emblems.
const NAMED_AFTER = new Map([[BLUEPRINT_CATEGORY, 1], [91, 2], [2118, 2]]);

export const SHORTEST_SEARCH = 2;
const MOST_ROWS = 50;

/** People type any kind of apostrophe, and EVE's names have several too. */
const plain = (text) => text.toLowerCase().replace(/[’‘`]/g, "'").replace(/\s+/g, ' ').trim();

/**
 * What is in the game with every word of a search in its name, best match first: the exact name, then names that start
 * with it, then those with it at the start of a word. rows holds the first ones, and total says how many there are.
 * fits: which types to look among
 */
export function searchItems(data, text, fits = () => true) {
  const wanted = plain(text), words = wanted.split(' ');
  if (wanted.length < SHORTEST_SEARCH) return { rows: [], total: 0 };
  const found = [];
  for (const type of data.types.values()) {
    if (!type.published || type.categoryId === STATION_CATEGORY || !fits(type.id)) continue;
    const name = plain(type.name);
    if (!words.every((w) => name.includes(w))) continue;
    // A blueprint has no page of its own, so it leads to the one of what it makes.
    const blueprint = type.categoryId === BLUEPRINT_CATEGORY;
    const pageId = blueprint ? data.recipes.get(type.id)?.productId : type.id;
    if (!pageId) continue;
    const match = name === wanted ? 0 : name.startsWith(wanted) ? 1 : ` ${name}`.includes(` ${wanted}`) ? 2 : 3;
    found.push({ type, blueprint, pageId, order: [match, NAMED_AFTER.get(type.categoryId) ?? 0, type.marketGroupId ? 0 : 1] });
  }
  found.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.order[2] - b.order[2] ||
    a.type.name.localeCompare(b.type.name, 'en', { numeric: true }));
  return { total: found.length, rows: found.slice(0, MOST_ROWS).map(({ type, blueprint, pageId }) =>
    ({ typeId: type.id, name: type.name, group: type.group, blueprint, pageId, product: blueprint ? data.types.get(pageId).name : null })) };
}

/** How many of these someone has, everywhere: type -> units. Blueprints are counted from their own list, as on the Wish List. */
export function ownedUnits(db, owners, rows) {
  const ids = (blueprint) => JSON.stringify(rows.filter((r) => r.blueprint === blueprint).map((r) => r.typeId));
  const count = (table, units, types) => db.prepare(`SELECT type_id AS id, SUM(${units}) AS units FROM ${table}
    WHERE owner IN (SELECT value FROM json_each(?)) AND type_id IN (SELECT value FROM json_each(?)) GROUP BY type_id`).all(JSON.stringify(owners), types);
  return new Map([...count('assets', 'quantity', ids(false)), ...count('blueprints', 'max(1, quantity)', ids(true))].map((r) => [r.id, r.units]));
}
