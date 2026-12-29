import { saleFigures } from './inventory.js';

const BLUEPRINT_CATEGORY = 9;
// What an invented copy starts with. Decryptors change it, and aren't counted.
const INVENTED = { me: 2, te: 4 };

/** The Tech I blueprints a blueprint can be invented from. Tech III comes from relics, so it has none. */
const sourcesOf = (data, blueprintId) => (data.inventions.get(blueprintId) ?? [])
  .filter((option) => data.types.get(option.sourceId)?.categoryId === BLUEPRINT_CATEGORY);

/**
 * The Tech II jobs someone can start, one row each: building from the Tech II blueprints they have, and inventing from
 * their Tech I originals. A copy they already have costs nothing here, because what it took to get it is spent either
 * way. One that still has to be invented counts what that costs, failed attempts included.
 */
export function inventionJobs(data, calculator, settings, blueprints, { traded, usualPrices }) {
  const row = (job, recipe, print, runs, more) => {
    const result = calculator.evaluateWith(recipe, print, runs);
    const figures = saleFigures(data, result, calculator, { traded, usualPrices });
    // Without a price for a datacore, inventing would look free.
    if (result.blueprint.unknown) Object.assign(figures, { buildCost: null, profit: null, margin: null });
    return {
      job, ...figures, me: result.me, runs, units: result.units,
      jobProfit: figures.profit === null ? null : figures.profit * result.units, ...more(result.blueprint),
    };
  };

  const have = Map.groupBy(blueprints.filter((b) => data.recipes.has(b.type_id) && sourcesOf(data, b.type_id).length),
    (b) => [b.type_id, b.runs === -1, b.me].join('/'));
  const build = [...have.values()].map((prints) => {
    const [{ type_id: id, me, runs }] = prints;
    const recipe = data.recipes.get(id);
    const original = runs === -1;
    // A job uses one copy, so the one with the most runs is the biggest job there is.
    const most = original ? settings.runs : Math.max(...prints.map((b) => b.runs));
    return row('build', recipe, { me, ready: true }, most, () => ({
      original, prints: original ? prints.reduce((sum, b) => sum + Math.max(1, b.quantity), 0) : prints.length,
      runsLeft: original ? null : prints.reduce((sum, b) => sum + b.runs, 0),
    }));
  });

  const originals = new Set(blueprints.filter((b) => b.runs === -1).map((b) => b.type_id));
  const invent = [...data.inventions.keys()].filter((id) => data.recipes.has(id)).flatMap((id) =>
    sourcesOf(data, id).filter((option) => originals.has(option.sourceId)).map((option) =>
      row('invent', data.recipes.get(id), { ...INVENTED, inventFrom: option.sourceId }, option.runs, (print) => ({
        source: data.types.get(option.sourceId).name, chance: print.chance ?? null, copyCost: print.perCopy ?? null,
      }))));
  return [...build, ...invent];
}
