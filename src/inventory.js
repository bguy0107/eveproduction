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
    blueprints: db.prepare(`SELECT b.*, COALESCE(b.root_location_id, a.root_location_id) AS location, a.hangar FROM blueprints b
      LEFT JOIN assets a ON a.owner = b.owner AND a.item_id = b.item_id WHERE b.${inOwners}`).all(...owners),
    locations: db.prepare(`SELECT DISTINCT root_location_id AS id, locations.name FROM assets
      LEFT JOIN locations ON locations.id = root_location_id WHERE ${inOwners}`).all(...owners),
  };
}

/** Where some types of items are, for each hangar and container they are in. */
export const stacksOf = (db, owners, types) => db.prepare(`SELECT owner, type_id, root_location_id AS location, hangar, assembled, container_id, container_type_id,
    MAX(container_name) AS container_name, SUM(quantity) AS quantity
  FROM assets WHERE type_id IN (${placeholders(types)}) AND owner IN (${placeholders(owners)})
  GROUP BY owner, type_id, root_location_id, hangar, assembled, container_id, container_type_id`).all(...types, ...owners);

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

/** Everything the market trades that has a recipe. Items it doesn't trade can't be priced, and most are leftovers. */
export const buildableTypes = (data) => [...data.recipeByProduct.keys()].filter((id) => data.types.get(id)?.marketGroupId);

// Units a day. Below this, what someone builds would take too long to sell.
const MIN_DAILY_SALES = 1;

/**
 * What an evaluated recipe makes, costs and earns, and how it sells. usualPrices: for items whose Jita price is far
 * above what people pay, what they do pay.
 */
export function saleFigures(data, result, calculator, { traded, usualPrices }) {
  const { productId: typeId, kind, buildCost, jita, estimate, sell, profit, margin } = result;
  const { name, group } = data.types.get(typeId);
  const history = traded.get(typeId);
  // Buy orders and EVE-wide averages aren't asking prices, so a stray order can't have set them.
  const usualPrice = jita !== null && jita === sell ? usualPrices.get(typeId) ?? null : null;
  return {
    typeId, name, group, kind, buildCost, jita, estimate, usualPrice,
    ...(usualPrice === null ? { profit, margin } : calculator.profitAt(usualPrice, buildCost)),
    dailyVolume: history?.dailyVolume ?? null, periodAverage: history?.average ?? null, changePct: history?.changePct ?? null,
  };
}

/**
 * One row per blueprint type held, with how many runs the held materials cover, and one for every other item that can
 * be built. Items known to sell less than MIN_DAILY_SALES are left out. toBuy: tells which original someone could buy to build an item, if they need one. usualPrices: for items whose price is far above what people pay, what they do pay.
 */
export function blueprintRows(data, calculator, owned, assets, blueprints, { traded = new Map(), usualPrices = new Map() } = {}, toBuy = () => null) {
  const stock = new Map();
  for (const a of assets) stock.set(a.type_id, (stock.get(a.type_id) ?? 0) + a.quantity);
  const counts = new Map();
  for (const b of blueprints) {
    const count = counts.get(b.type_id) ?? { originals: 0, copies: 0, copyRuns: 0 };
    if (b.runs === -1) count.originals += Math.max(1, b.quantity);
    else { count.copies += 1; count.copyRuns += b.runs; }
    counts.set(b.type_id, count);
  }
  const names = (ids) => ids.map((id) => data.types.get(id)?.name ?? `Type ${id}`);
  const row = (recipe, more) => {
    const result = calculator.evaluate(recipe);
    return {
      ...saleFigures(data, result, calculator, { traded, usualPrices }), me: result.me, blueprintId: recipe.blueprintId, borrowed: names(result.borrowed), short: names(result.short),
      blueprintSource: result.blueprint.source, blueprintUnknown: Boolean(result.blueprint.unknown),
      ...more,
    };
  };

  const rows = [];
  const listed = new Set();
  for (const [blueprintId, own] of owned) {
    const recipe = data.recipes.get(blueprintId);
    if (!recipe) continue;
    const result = calculator.evaluate(recipe);
    const count = counts.get(blueprintId);
    const covered = Math.min(...result.materials.map((m) =>
      Math.floor((stock.get(m.typeId) ?? 0) / (m.quantity / result.runs))));
    listed.add(recipe.productId);
    rows.push(row(recipe, { owned: true, ...count, te: own.te,
      buildableRuns: count.originals ? covered : Math.min(covered, count.copyRuns) }));
  }
  for (const typeId of buildableTypes(data)) {
    const recipe = data.recipeByProduct.get(typeId);
    if (listed.has(typeId) || calculator.evaluate(recipe).blueprint.source === 'none') continue;
    rows.push(row(recipe, { owned: false, buildableRuns: null, original: toBuy(typeId) }));
  }
  // Without a figure the sales history hasn't loaded yet, which doesn't make it a slow seller.
  return rows.filter((r) => r.dailyVolume === null || r.dailyVolume >= MIN_DAILY_SALES);
}

/** The same for blueprints that are alike and together: same owner, place, container, kind, ME and TE. */
export const samePrints = (b) => [b.type_id, b.owner, b.location, b.container_id, b.runs === -1, b.me, b.te].join('/');

/**
 * Where blueprints are, for one item or for all. Those that are alike and together are one row. itemId is one of them, and
 * queued how many are in queued, a set of item ids.
 */
export function blueprintPlaces(data, blueprints, productId = null, queued = new Set()) {
  const rows = new Map();
  for (const b of blueprints) {
    if (productId !== null && data.recipes.get(b.type_id)?.productId !== productId) continue;
    const original = b.runs === -1;
    const key = samePrints(b);
    const row = rows.get(key) ?? { itemId: b.item_id, typeId: b.type_id, owner: b.owner, location: b.location, containerTypeId: b.container_type_id,
      containerName: b.container_name, original, me: b.me, te: b.te, count: 0, runs: 0, queued: 0 };
    if (queued.has(b.item_id)) row.queued += 1;
    row.count += original ? Math.max(1, b.quantity) : 1;
    if (!original) row.runs += b.runs;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.original - a.original || b.me - a.me || b.runs - a.runs);
}
