import { isForSale } from './blueprint-sales.js';
import { samePrints, saleFigures } from './inventory.js';

const BLUEPRINT_CATEGORY = 9;
export const INVENTED_ME = 2; // without a decryptor
/** What each decryptor does to an attempt: times the chance, and added to the runs and the ME of the copy. From EVE's item attributes, which the app doesn't download. */
export const DECRYPTORS = [
  { id: 34201, name: 'Accelerant', chance: 1.2, runs: 1, me: 2 },
  { id: 34202, name: 'Attainment', chance: 1.8, runs: 4, me: -1 },
  { id: 34203, name: 'Augmentation', chance: 0.6, runs: 9, me: -2 },
  { id: 34204, name: 'Parity', chance: 1.5, runs: 3, me: 1 },
  { id: 34205, name: 'Process', chance: 1.1, runs: 0, me: 3 },
  { id: 34206, name: 'Symmetry', chance: 1, runs: 2, me: 1 },
  { id: 34207, name: 'Optimized Attainment', chance: 1.9, runs: 2, me: 1 },
  { id: 34208, name: 'Optimized Augmentation', chance: 0.9, runs: 7, me: 2 },
];

/** The Tech I blueprints a blueprint can be invented from. Tech III comes from relics, so it has none. */
const sourcesOf = (data, blueprintId) => (data.inventions.get(blueprintId) ?? [])
  .filter((option) => data.types.get(option.sourceId)?.categoryId === BLUEPRINT_CATEGORY);

/** The row with the lowest cost for each item, along with how the others compare, cheapest first. Decryptors without a price can't be compared. */
function bestWay(rows) {
  const known = rows.filter((r) => r.buildCost !== null).sort((a, b) => a.buildCost - b.buildCost);
  const ways = known.map(({ decryptor, chance, runs, me, buildCost, profit, jobProfit }) => ({ decryptor, chance, runs, me, buildCost, profit, jobProfit }));
  return { ...(known[0] ?? rows[0]), ways };
}

/**
 * The Tech II jobs someone can start, one row each: building from the Tech II blueprints they have, and inventing from
 * their Tech I originals. A copy they already have costs nothing here, because what it took to get it is spent either
 * way. One that still has to be invented counts what that costs, failed attempts included, with the decryptor that makes the item
 * cheapest, or none if that is.
 * toBuy: also lists what could be invented from Tech I originals that NPCs sell and this person doesn't have, as
 * { originals: Set of the ones they have anywhere, unsold }. The price of those isn't in the figures.
 * usable: Set(blueprint types they have anywhere, copies included), to tell which of the blueprints an invention needs are there.
 */
export function inventionJobs(data, calculator, settings, blueprints, { traded, usualPrices }, toBuy = null, usable = new Set(blueprints.map((b) => b.type_id))) {
  const row = (job, recipe, print, runs, more) => {
    const result = calculator.evaluateWith(recipe, print, runs);
    const figures = saleFigures(data, result, calculator, { traded, usualPrices });
    // Without a price for a datacore, inventing would look free.
    if (result.blueprint.unknown) Object.assign(figures, { buildCost: null, profit: null, margin: null });
    return {
      job, blueprintId: recipe.blueprintId, ...figures, me: result.me, runs, units: result.units,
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
  const forSale = toBuy && isForSale(data, toBuy.unsold);
  const priceOf = (option) => data.types.get(option.sourceId).basePrice ?? null;
  /** The originals to invent something from: all that they have, or else the cheapest one for sale. */
  const waysIn = (id) => {
    const options = sourcesOf(data, id), have = options.filter((o) => originals.has(o.sourceId));
    if (have.length || !toBuy || options.some((o) => toBuy.originals.has(o.sourceId))) return have;
    return options.filter((o) => forSale(o.sourceId)).sort((a, b) => (priceOf(a) ?? Infinity) - (priceOf(b) ?? Infinity)).slice(0, 1);
  };
  /** What it takes to invent something and build it: the Tech I blueprint, and those of the parts that are cheaper to build. */
  const needs = (id, sourceId) => [sourceId, ...calculator.partPrints(data.recipes.get(id)).filter((part) => part !== sourceId)]
    .map((part) => ({ name: data.types.get(part)?.name ?? `Type ${part}`, have: usable.has(part) }));
  const invent = [...data.inventions.keys()].filter((id) => data.recipes.has(id)).flatMap((id) =>
    waysIn(id).map((option) => ({ needs: needs(id, option.sourceId), ...bestWay([null, ...DECRYPTORS].map((decryptor) => row('invent', data.recipes.get(id),
        { me: INVENTED_ME + (decryptor?.me ?? 0), inventFrom: option.sourceId, decryptor }, option.runs + (decryptor?.runs ?? 0), (print) => ({
          sourceId: option.sourceId, source: data.types.get(option.sourceId).name,
          buyOriginal: !originals.has(option.sourceId), originalPrice: originals.has(option.sourceId) ? null : priceOf(option), decryptor: decryptor?.name ?? null, chance: print.chance ?? null, copyCost: print.perCopy ?? null, skills: print.skills ?? null,
        })))) })));
  return [...build, ...invent];
}

/** The Tech II copies among someone's blueprints. */
export const techTwoCopies = (data, blueprints) =>
  blueprints.filter((b) => b.runs > 0 && data.recipes.has(b.type_id) && sourcesOf(data, b.type_id).length);

/**
 * What building with each group of Tech II copies earns, for those that are alike and together: Map(item id of the first one -> figures).
 * Every copy is a job of its own, because materials are rounded up per job, but they are bought for all of them together. The copies cost nothing: what it took to get them is spent either way.
 */
export function copyStock(data, calculator, copies, { traded, usualPrices }) {
  return new Map([...Map.groupBy(copies, samePrints).values()].map((prints) => {
    const [{ item_id: itemId, type_id: id, me }] = prints;
    const runs = prints.reduce((sum, b) => sum + b.runs, 0);
    const jobs = prints.map((b) => calculator.evaluateWith(data.recipes.get(id), { me, ready: true }, b.runs, runs));
    const units = jobs.reduce((sum, j) => sum + j.units, 0);
    const buildCost = jobs.some((j) => j.total === null) ? null : jobs.reduce((sum, j) => sum + j.total, 0) / units;
    const figures = saleFigures(data, { ...jobs[0], buildCost, ...calculator.profitAt(jobs[0].jita, buildCost) }, calculator, { traded, usualPrices });
    const names = (ids) => ids.map((typeId) => data.types.get(typeId).name);
    return [itemId, { ...figures, units, borrowed: names(jobs[0].borrowed), short: names(jobs[0].short), totalProfit: figures.profit === null ? null : figures.profit * units }];
  }));
}
