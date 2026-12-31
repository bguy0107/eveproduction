/**
 * Compressed ore to buy instead of minerals, when that costs less.
 *
 * Rules, as EVE applies them:
 *  - ore is reprocessed in whole batches, of 100 units for most compressed ore
 *  - minerals out = floor(batches × minerals in a batch × yield)
 *  - yield = (50% + rig) × security, for a rig × (1 + structure) × (1 + 3% × Reprocessing) × (1 + 2% × Reprocessing Efficiency)
 *    × (1 + 2% × the skill for that ore) × (1 + implant)
 *  - the owner of the station takes a tax in ISK: a share of what comes out, at CCP's adjusted prices
 */
import { ORE_IMPLANTS, ORE_RIGS, ORE_SECURITY, ORE_STRUCTURES } from './costs.js';

const REPROCESSING = 3385, EFFICIENCY = 3389;
const WORTH_IT = 0.001; // an ore that saves less than this share of the cost isn't worth another line to buy

/** The share of an ore's minerals that comes out. levelOf: gives someone's level of a skill */
export function oreYield(settings, levelOf, skillId) {
  const inStation = settings.oreStructure === 'station', rig = inStation ? 0 : ORE_RIGS[settings.oreRig];
  return (0.5 + rig) * (rig ? ORE_SECURITY[settings.oreSecurity] : 1) * (1 + ORE_STRUCTURES[settings.oreStructure])
    * (1 + 0.03 * levelOf(REPROCESSING)) * (1 + 0.02 * levelOf(EFFICIENCY)) * (1 + 0.02 * levelOf(skillId)) * (1 + ORE_IMPLANTS[settings.oreImplant]);
}

/**
 * Whose skills count: the character that gets the most out of ore, since anyone's alt can do it.
 * Returns { name, levelOf }, where name is null when it goes by the level in Settings.
 */
export function bestRefiner(data, settings, characters) {
  const known = !settings.characterOre ? [] : characters.filter((c) => c.skill_levels).map((c) => {
    const levels = JSON.parse(c.skill_levels), levelOf = (id) => levels[id] ?? 0;
    return { name: c.name, levelOf, score: data.ores.reduce((sum, o) => sum + oreYield(settings, levelOf, o.skillId), 0) };
  });
  return known.sort((a, b) => b.score - a.score)[0] ?? { name: null, levelOf: () => settings.oreSkill };
}

/** What this many units cost, from the cheapest step up. Infinity when there aren't that many for sale. */
function costOf(steps, units) {
  let cost = 0, left = units;
  for (const s of steps) {
    if (left <= 0) break;
    const n = Math.min(left, s.units);
    cost += n * s.price;
    left -= n;
  }
  return left > 0 ? Infinity : cost;
}

/**
 * Finds how much of each column to take so that every row gets at least 1 for the least cost, with the simplex method for
 * columns that have a most.
 * @param columns [{ cost, most, gives }], where gives has an amount for each row
 * @param dear    for each row, the cost of getting 1 in some other way, which is where this starts
 */
function cheapest(columns, dear) {
  const rows = dear.length, EPS = 1e-9;
  // Columns are scaled to give at most 1, so tiny and huge batches are as exact.
  const scale = columns.map((c) => Math.max(...c.gives));
  const all = [...columns.map((c, j) => ({ cost: c.cost / scale[j], most: c.most * scale[j], col: c.gives.map((g) => g / scale[j]) })),
    ...dear.map((_, i) => ({ cost: 0, most: Infinity, col: dear.map((__, r) => r === i ? -1 : 0) })), // more than needed
    ...dear.map((cost, i) => ({ cost, most: Infinity, col: dear.map((_, r) => r === i ? 1 : 0) }))];
  const count = all.length, table = dear.map((_, r) => Float64Array.from(all, (v) => v.col[r]));
  const basis = dear.map((_, i) => count - rows + i), value = dear.map(() => 1), full = new Uint8Array(count), inBasis = new Uint8Array(count);
  for (const j of basis) inBasis[j] = 1;
  const reduced = Float64Array.from(all, (v) => v.cost - v.col.reduce((sum, a, r) => sum + a * dear[r], 0));
  const tiny = EPS * Math.max(...dear);
  for (let round = 0; round < 5000; round++) {
    // The steepest way down, or after a while the first one, which can't go around in circles
    let enter = -1, steepest = tiny;
    for (let j = 0; j < count; j++) {
      if (inBasis[j]) continue;
      const gain = full[j] ? reduced[j] : -reduced[j];
      if (gain > steepest) { enter = j; if (round > 1000) break; steepest = gain; }
    }
    if (enter < 0) break;
    const way = full[enter] ? -1 : 1;
    let step = all[enter].most, leave = -1, toMost = false;
    for (let r = 0; r < rows; r++) {
      const change = -way * table[r][enter];
      if (Math.abs(change) < EPS) continue;
      const room = change < 0 ? value[r] / -change : (all[basis[r]].most - value[r]) / change;
      if (room < step - 1e-12) { step = Math.max(0, room); leave = r; toMost = change > 0; }
    }
    if (step === Infinity) break;
    for (let r = 0; r < rows; r++) value[r] -= way * step * table[r][enter];
    if (leave < 0) { full[enter] = 1 - full[enter]; continue; }
    const out = basis[leave], from = full[enter] ? all[enter].most : 0;
    inBasis[out] = 0; full[out] = toMost ? 1 : 0;
    inBasis[enter] = 1; full[enter] = 0;
    basis[leave] = enter; value[leave] = from + way * step;
    const pivotRow = table[leave], pivot = pivotRow[enter];
    for (let j = 0; j < count; j++) pivotRow[j] /= pivot;
    for (let r = 0; r < rows; r++) {
      const by = r === leave ? 0 : table[r][enter];
      if (by) for (let j = 0; j < count; j++) table[r][j] -= by * pivotRow[j];
    }
    const by = reduced[enter];
    for (let j = 0; j < count; j++) reduced[j] -= by * pivotRow[j];
  }
  const taken = columns.map((_, j) => full[j] ? all[j].most : 0);
  basis.forEach((j, r) => { if (j < columns.length) taken[j] = value[r]; });
  return taken.map((n, j) => Math.max(0, n / scale[j]));
}

/** Prices for buying on top of what else is bought. others: Map(type -> units) of that, which gets the cheapest orders */
export const onTopOf = (others, { steps, supply }) => ({
  steps(typeId) {
    let first = others.get(typeId) ?? 0;
    return !first ? steps(typeId) : steps(typeId).map((s) => { const n = Math.min(first, s.units); first -= n; return { ...s, units: s.units - n }; }).filter((s) => s.units > 0);
  },
  supply(typeId, units = 1) {
    const first = others.get(typeId) ?? 0, all = supply(typeId, first + units);
    if (!first || all.each === null) return all;
    const before = supply(typeId, first);
    return { each: (all.each * (first + units) - before.each * first) / units, atJita: all.atJita - before.atJita, short: all.short - before.short };
  },
});

/**
 * A shopping list with compressed ore in it where that is cheaper: { shopping, ore }.
 * @param forOre   from shoppingList(), of the jobs that may use ore
 * @param shopping the same for all jobs. What the others take of a mineral is still bought as it is, and comes first at the cheapest orders.
 * @param instead  gives oreInstead() for a list, and prices from the calculator
 */
export function withOre(forOre, shopping, instead, supply) {
  const wanted = new Map(forOre.map((b) => [b.typeId, b.buy])), others = new Map(shopping.map((b) => [b.typeId, b.buy - (wanted.get(b.typeId) ?? 0)]));
  const ore = instead(forOre, others);
  if (!ore?.ores.length) return { shopping, ore };
  const left = new Map(ore.minerals.map((b) => [b.typeId, b.buy])), replaced = new Set(ore.replaces);
  const rest = shopping.map((b) => {
    if (!replaced.has(b.typeId)) return b;
    const buy = others.get(b.typeId) + (left.get(b.typeId) ?? 0);
    if (!buy) return null;
    const priced = supply(b.typeId, buy);
    return { ...b, ...priced, buy, volume: b.volume === null ? null : b.volume / b.buy * buy, total: priced.each * buy };
  }).filter(Boolean);
  return { ore, shopping: [...ore.ores, ...rest].sort((a, b) => (b.total ?? Infinity) - (a.total ?? Infinity) || a.name.localeCompare(b.name)) };
}

/** Several lines of the same item as one */
function joinLines(lines) {
  const joined = new Map();
  for (const l of lines) {
    const j = joined.get(l.typeId);
    if (!j) { joined.set(l.typeId, l); continue; }
    const buy = j.buy + l.buy, total = j.total === null || l.total === null ? null : j.total + l.total, gives = new Map();
    for (const g of [...j.gives ?? [], ...l.gives ?? []]) gives.set(g.typeId, { ...g, units: g.units + (gives.get(g.typeId)?.units ?? 0) });
    joined.set(l.typeId, { ...j, buy, total, each: total === null ? null : total / buy, volume: j.volume === null || l.volume === null ? null : j.volume + l.volume, ...(gives.size && { gives: [...gives.values()], share: (j.share * j.buy + l.share * l.buy) / buy }) });
  }
  return [...joined.values()];
}

/**
 * The same as withOre() for jobs that reprocess their ore at different places: one after another, each on top of what the ones before it buy.
 * @param groups [{ forOre, instead }], one for each place
 */
export function withOreAt(groups, shopping, supply) {
  return groups.reduce((sofar, { forOre, instead }) => {
    const { shopping: list, ore } = withOre(forOre, sofar.shopping, instead, supply), was = sofar.ore;
    if (!was || !ore) return { shopping: list, ore: ore ?? was };
    const plus = (key) => was[key] + ore[key], shares = [...was.yields ?? [], ...ore.yields ?? []], spare = new Map();
    for (const s of [...was.spare, ...ore.spare]) spare.set(s.typeId, { ...s, units: s.units + (spare.get(s.typeId)?.units ?? 0) });
    return { shopping: joinLines(list), ore: { ...ore, ores: joinLines([...was.ores, ...ore.ores]), minerals: [...was.minerals, ...ore.minerals], spare: [...spare.values()],
      tax: plus('tax'), total: plus('total'), before: plus('before'), saved: plus('saved'), volumeBefore: plus('volumeBefore'),
      replaces: [...new Set([...was.replaces, ...ore.replaces])], yields: shares.length ? [Math.min(...shares), Math.max(...shares)] : null } };
  }, { shopping, ore: null });
}

/**
 * The cheapest mix of compressed ore and minerals that covers the minerals on a shopping list.
 * @param shopping from shoppingList()
 * @param steps    gives what is for sale of a type where materials come from, cheapest first: [{ price, units }], or [] when nothing is. Units can be Infinity.
 * @param supply   from the calculator. Minerals that run out there can come from Jita, so they are priced as on the shopping list.
 * @param adjusted Map(type -> CCP's adjusted price), for the tax
 * @returns null when there is no mineral with a price on the list, or no ore is known. Otherwise { ores, minerals, spare, tax, total, before, saved, ... }: what to
 *          buy instead of the minerals, and what those cost before. ores is empty when minerals are cheaper.
 */
export function oreInstead(data, settings, refiner, shopping, { steps, supply }, adjusted) {
  const wanted = shopping.filter((b) => data.minerals.has(b.typeId) && b.buy > 0 && supply(b.typeId, b.buy).each !== null);
  if (!wanted.length || !data.ores.length) return null;
  const mineralCost = (i, units) => units ? supply(wanted[i].typeId, units).each * units : 0;
  // For the exact answer, whatever isn't for sale nearby counts at the average of what it takes to get all of it.
  const mineralSteps = wanted.map((b, i) => {
    const near = steps(b.typeId), there = near.reduce((sum, s) => sum + s.units, 0), rest = b.buy - there;
    return [...near, { price: rest > 0 ? (mineralCost(i, b.buy) - costOf(near, there)) / rest : near.at(-1).price, units: Infinity }];
  });
  const before = wanted.reduce((sum, b, i) => sum + mineralCost(i, b.buy), 0);

  const options = data.ores.map((ore) => {
    const share = oreYield(settings, refiner.levelOf, ore.skillId);
    const each = wanted.map((b) => (ore.materials.get(b.typeId) ?? 0) * share);
    const tax = settings.oreTax / 100 * [...ore.materials].reduce((sum, [id, n]) => sum + n * share * (adjusted.get(id) ?? 0), 0);
    return { ore, share, each, tax, steps: each.some((n) => n > 0) ? steps(ore.id) : [] };
  }).filter((o) => o.steps.length);

  const columns = options.flatMap((option) => option.steps.map((s) => ({ option, cost: s.price * option.ore.portion + option.tax, most: s.units / option.ore.portion, gives: option.each.map((n, i) => n / wanted[i].buy) })));
  mineralSteps.forEach((list, i) => list.slice(0, -1).forEach((s) => columns.push({ option: null, cost: s.price * wanted[i].buy, most: s.units / wanted[i].buy, gives: wanted.map((_, r) => r === i ? 1 : 0) })));
  const taken = cheapest(columns, wanted.map((b, i) => mineralSteps[i].at(-1).price * b.buy));

  // Only whole batches can be reprocessed, so this looks around the exact answer for the best whole numbers.
  let batches = new Map();
  columns.forEach((c, j) => { if (c.option && taken[j] > 1e-9) batches.set(c.option, (batches.get(c.option) ?? 0) + taken[j]); });
  batches = new Map([...batches].map(([o, n]) => [o, Math.floor(n + 1e-6)]));
  // Each ore is a stack of its own, so each is rounded down by itself.
  const out = (plan, i) => [...plan].reduce((sum, [o, n]) => sum + Math.floor(n * o.each[i] + 1e-6), 0);
  const totalOf = (plan) => [...plan].reduce((sum, [o, n]) => sum + costOf(o.steps, n * o.ore.portion) + n * o.tax, 0)
    + wanted.reduce((sum, b, i) => sum + mineralCost(i, Math.max(0, b.buy - out(plan, i))), 0);
  let total = totalOf(batches);
  for (let better = true, round = 0; better && round < 50; round++) {
    better = false;
    for (const [o, n] of batches) for (const next of [n + 1, n - 1]) {
      if (next < 0) continue;
      const plan = new Map(batches).set(o, next), cost = totalOf(plan);
      if (cost < total - 0.01) { batches = plan; total = cost; better = true; break; }
    }
  }
  // An ore that hardly helps is one more thing to buy and haul for nothing.
  for (const [o] of [...batches].sort(([a, n], [b, m]) => costOf(a.steps, n * a.ore.portion) - costOf(b.steps, m * b.ore.portion))) {
    const plan = new Map(batches);
    plan.delete(o);
    const cost = totalOf(plan);
    if (cost < total + before * WORTH_IT) { batches = plan; total = cost; }
  }

  const name = (id) => data.types.get(id).name, sized = (id, units) => { const each = data.types.get(id).volume; return each === null ? null : each * units; };
  const line = (typeId, units, cost, more) => ({ ...more, typeId, name: name(typeId), buy: units, volume: sized(typeId, units), each: cost / units, total: cost });
  const ores = [...batches].filter(([, n]) => n > 0).map(([o, n]) => ({ ...line(o.ore.id, n * o.ore.portion, costOf(o.steps, n * o.ore.portion)), share: o.share,
    gives: [...o.ore.materials].map(([id, each]) => ({ typeId: id, name: name(id), units: Math.floor(n * each * o.share + 1e-6) })).filter((g) => g.units) })).sort((a, b) => b.total - a.total);
  const made = new Map();
  for (const o of ores) for (const g of o.gives) made.set(g.typeId, (made.get(g.typeId) ?? 0) + g.units);
  const minerals = wanted.map((b, i) => { const units = Math.max(0, b.buy - (made.get(b.typeId) ?? 0)); return units && line(b.typeId, units, mineralCost(i, units), supply(b.typeId, units)); }).filter(Boolean);
  const needed = new Map(wanted.map((b) => [b.typeId, b.buy]));
  const spare = [...made].map(([typeId, units]) => ({ typeId, name: name(typeId), units: units - (needed.get(typeId) ?? 0) })).filter((s) => s.units > 0);
  const shares = options.map((o) => o.share);
  return { ores, minerals, spare, tax: [...batches].reduce((sum, [o, n]) => sum + n * o.tax, 0), total, before, saved: before - total,
    replaces: wanted.map((b) => b.typeId), volumeBefore: wanted.reduce((sum, b) => sum + (b.volume ?? 0), 0),
    refiner: refiner.name, yields: shares.length ? [Math.min(...shares), Math.max(...shares)] : null };
}
