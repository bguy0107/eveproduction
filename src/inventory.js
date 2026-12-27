const BLUEPRINT_CATEGORY = 9;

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
    blueprints: db.prepare(`SELECT * FROM blueprints WHERE ${inOwners}`).all(...owners),
    locations: db.prepare(`SELECT DISTINCT root_location_id AS id, locations.name FROM assets
      LEFT JOIN locations ON locations.id = root_location_id WHERE ${inOwners}`).all(...owners),
  };
}

const slim = ({ kind, me, runs, buildCost, jita, estimate, sell, buy, difference, differencePct, profit, margin, blueprint, missing }) =>
  ({ kind, me, runs, buildCost, jita, estimate, sell, buy, difference, differencePct, profit, margin,
    blueprintSource: blueprint.source, blueprintUnknown: Boolean(blueprint.unknown), missing: missing.length });

/** One row per item type held, with its build cost next to its Jita price. */
export function itemRows(data, market, calculator, assets, location = null) {
  const held = new Map();
  for (const a of assets) {
    if (location && a.location !== location) continue;
    held.set(a.type_id, (held.get(a.type_id) ?? 0) + a.quantity);
  }
  const rows = [];
  for (const [typeId, quantity] of held) {
    const type = data.types.get(typeId);
    if (!type || type.categoryId === BLUEPRINT_CATEGORY) continue;
    const recipe = data.recipeByProduct.get(typeId);
    const price = market.prices.get(typeId);
    rows.push({
      typeId, name: type.name, group: type.group, quantity,
      ...(recipe ? slim(calculator.evaluate(recipe))
        : { kind: null, sell: price?.sell ?? null, buy: price?.buy ?? null }),
    });
  }
  return rows;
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
