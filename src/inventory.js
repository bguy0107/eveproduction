const BLUEPRINT_CATEGORY = 9;
const STATION_CATEGORY = 3;

/** The best blueprint of each type among the chosen owners: originals first, then highest ME. */
export function bestBlueprints(rows) {
  const best = new Map();
  for (const b of rows) {
    const candidate = { me: b.me, te: b.te, runs: b.runs, original: b.runs === -1 };
    const current = best.get(b.type_id);
    if (!current || candidate.original > current.original ||
        (candidate.original === current.original && candidate.me > current.me)) {
      best.set(b.type_id, candidate);
    }
  }
  return best;
}

const placeholders = (list) => list.map(() => '?').join(',');

export function readOwned(db, owners) {
  const inOwners = `owner IN (${placeholders(owners)})`;
  return {
    assets: db.prepare(`SELECT type_id, root_location_id AS location, SUM(quantity) AS quantity
      FROM assets WHERE ${inOwners} GROUP BY type_id, root_location_id`).all(...owners),
    // Blueprints read before their location was kept may still be found among the assets.
    blueprints: db.prepare(`SELECT b.*, COALESCE(b.root_location_id, a.root_location_id) AS location FROM blueprints b
      LEFT JOIN assets a ON a.owner = b.owner AND a.item_id = b.item_id WHERE b.${inOwners}`).all(...owners),
    locations: db.prepare(`SELECT DISTINCT root_location_id AS id, locations.name FROM assets
      LEFT JOIN locations ON locations.id = root_location_id WHERE ${inOwners}`).all(...owners),
  };
}

const slim = ({ kind, me, runs, buildCost, jita, estimate, sell, buy, difference, differencePct, profit, margin, blueprint, missing }) =>
  ({ kind, me, runs, buildCost, jita, estimate, sell, buy, difference, differencePct, profit, margin,
    blueprintSource: blueprint.source, blueprintUnknown: Boolean(blueprint.unknown), missing: missing.length });

/** Whether an asset belongs in the Assets list. Blueprints have their own page, and a corporation's office isn't an item. */
export const isListed = (type) =>
  Boolean(type) && type.categoryId !== BLUEPRINT_CATEGORY && type.categoryId !== STATION_CATEGORY;

/** One row per item type held: where it is, its build cost, its Jita price and how that price moved. */
export function itemRows(data, calculator, assets, { location = null, changes = new Map(), usualPrices = new Map() } = {}) {
  const here = assets.filter((a) => (!location || a.location === location) && isListed(data.types.get(a.type_id)));
  return [...Map.groupBy(here, (a) => a.type_id)].map(([typeId, held]) => {
    const type = data.types.get(typeId);
    const recipe = data.recipeByProduct.get(typeId);
    const result = recipe && calculator.evaluate(recipe);
    return {
      typeId, name: type.name, group: type.group,
      quantity: held.reduce((sum, a) => sum + a.quantity, 0),
      // Where most of it is comes first
      places: held.map((a) => ({ id: a.location, quantity: a.quantity })).sort((a, b) => b.quantity - a.quantity),
      changePct: changes.get(typeId) ?? null,
      // Set when the Jita price is far above what people pay, so it can't be used as the value
      usualPrice: usualPrices.get(typeId) ?? null,
      ...(result && result.blueprint.source !== 'none' ? slim(result) : { kind: null, ...calculator.jitaPrice(typeId) }),
    };
  });
}

/** One row per blueprint type held, with how many runs the held materials cover. */
export function blueprintRows(data, calculator, owned, assets, blueprints, traded = new Map()) {
  const stock = new Map();
  for (const a of assets) stock.set(a.type_id, (stock.get(a.type_id) ?? 0) + a.quantity);
  const counts = new Map();
  for (const b of blueprints) {
    const count = counts.get(b.type_id) ?? { originals: 0, copies: 0, copyRuns: 0 };
    if (b.runs === -1) count.originals += Math.max(1, b.quantity);
    else { count.copies += 1; count.copyRuns += b.runs; }
    counts.set(b.type_id, count);
  }
  const rows = [];
  for (const [blueprintId, own] of owned) {
    const recipe = data.recipes.get(blueprintId);
    if (!recipe) continue;
    const result = calculator.evaluate(recipe);
    const product = data.types.get(recipe.productId);
    const count = counts.get(blueprintId);
    const perRun = (m) => m.quantity / result.runs;
    const covered = Math.min(...result.materials.map((m) =>
      Math.floor((stock.get(m.typeId) ?? 0) / perRun(m))));
    rows.push({
      typeId: recipe.productId, blueprintId, name: product.name, group: product.group, ...count, te: own.te,
      buildableRuns: count.originals ? covered : Math.min(covered, count.copyRuns),
      dailyVolume: traded.get(recipe.productId)?.dailyVolume ?? null,
      periodAverage: traded.get(recipe.productId)?.average ?? null,
      changePct: traded.get(recipe.productId)?.changePct ?? null,
      ...slim(result),
    });
  }
  return rows;
}

/** Where the blueprints for one item are. The same kind of blueprint in the same place, with the same owner, is one row. */
export function blueprintPlaces(data, blueprints, productId) {
  const rows = new Map();
  for (const b of blueprints) {
    if (data.recipes.get(b.type_id)?.productId !== productId) continue;
    const original = b.runs === -1;
    const key = [b.owner, b.location, b.container_id, original, b.me, b.te].join('/');
    const row = rows.get(key) ?? { owner: b.owner, location: b.location, containerTypeId: b.container_type_id,
      containerName: b.container_name, original, me: b.me, te: b.te, count: 0, runs: 0 };
    row.count += original ? Math.max(1, b.quantity) : 1;
    if (!original) row.runs += b.runs;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.original - a.original || b.me - a.me || b.runs - a.runs);
}
