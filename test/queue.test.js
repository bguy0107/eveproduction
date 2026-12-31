import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { loadMarket } from '../src/market.js';
import { seedSampleMarket } from '../src/demo.js';
import { createCalculator, readSettings } from '../src/costs.js';
import { createStock, defaultPlaces, materialsOf, needMore, planQueue, shoppingList, stepChecks } from '../src/queue.js';

const db = openDb(':memory:');
seedSampleMarket(db);
const data = loadStaticData(db);
const market = loadMarket(db);
const buyer = createCalculator(data, market, readSettings());
const RIFTER = 587, RIFTER_BP = 691, WOLF_BP = 11372, PLATE = 11545, PLATE_BP = 17322, COMPOSITE = 16670, FORMULA = 46166, PYERITE = 35, MEXALLON = 36;
const near = (a, b) => assert.ok(Math.abs(a - b) < Math.max(1e-6 * Math.abs(b), 1e-6), `${a} is not ${b}`);
let item = 1;
const print = (type_id, runs = -1, me = 0) => ({ item_id: item++, type_id, runs, me, te: 0, quantity: 1, location: HERE });
const job = (blueprint, more = {}) => ({ id: item++, blueprint_id: blueprint.type_id ?? blueprint, item_id: blueprint.item_id ?? null, me: blueprint.me ?? null, te: 0,
  copy_runs: blueprint.runs > 0 ? blueprint.runs : null, runs: 1, choices: {}, done: [], location: null, shipping: 0, use_stock: 1, ...more });
const HERE = 60000001, THERE = 60000002;
/** Puts units at HERE, or at the places given as { place: units } */
const stocked = (stock) => { const s = createStock(); for (const [id, n] of stock) for (const [place, units] of typeof n === 'number' ? [[HERE, n]] : Object.entries(n)) s.add(id, Number(place), units); return s; };
const plan = (queue, blueprints, { stock = new Map(), prices = market.prices, indices = market.indices, reactionSystemId = 30002813, buyReactions, optimal } = {}) => planQueue(data,
  ({ scienceAt, ...systems }) => createCalculator(data, { ...market, prices, indices }, { ...readSettings({ buildComponents: false, reactionSystemId, ...systems }), scienceAt }, new Map()), queue, { stock: stocked(stock), places: new Map([[HERE, 'Here Station'], [THERE, 'There Station']]), everything: blueprints, usable: blueprints, buyReactions, optimal });
const names = (list) => list.map((x) => x.typeId);

test('parts are made when that is cheaper and the blueprint is there', () => {
  const wolf = print(WOLF_BP, 4, 2), rifter = print(RIFTER_BP, -1, 10), plate = print(PLATE_BP, -1, 10), formula = print(FORMULA);
  const [all] = plan([job(wolf, { runs: 4 })], [wolf, rifter, plate, formula]);
  // 60 plates at ME 2 for 4 runs, each from 40 composites at ME 10. One reaction run makes far more than that.
  const plates = all.makes.find((m) => m.typeId === PLATE);
  assert.deepEqual([plates.needed, plates.runs, plates.spare], [236, 236, 0]);
  const reaction = all.parts.find((p) => p.typeId === COMPOSITE);
  assert.equal(reaction.needed, 236 * 36);
  assert.equal(reaction.best, reaction.make < reaction.buy ? 'build' : 'buy');
  assert.equal(all.blueprint, null);
  assert.deepEqual([all.costs.copying, all.costs.invention, all.costs.contracts], [0, 0, 0]);
  assert.ok(all.saved > 0);
  // Without their blueprints everything is bought, even though making it would cost less
  const [none] = plan([job(wolf, { runs: 4 })], [wolf]);
  assert.deepEqual(none.makes, []);
  assert.ok(none.parts.find((p) => p.typeId === PLATE).make < none.parts.find((p) => p.typeId === PLATE).buy);
  near(none.saved, 0);
  assert.equal(none.parts.find((p) => p.typeId === PLATE).worthPrint, true);
  assert.ok(all.parts.every((p) => !p.worthPrint));
  assert.ok(none.withBlueprints.count > 0 && none.withBlueprints.saves > 0);
  assert.equal(all.parts.find((p) => p.typeId === PLATE).does, 'build');
});

test('a reaction for a small amount counts the whole run', () => {
  const plate = print(PLATE_BP), formula = print(FORMULA);
  const composite = (runs) => plan([job(plate, { runs })], [plate, formula])[0].parts.find((p) => p.typeId === COMPOSITE);
  assert.equal(composite(1).best, 'buy');
  // Two amounts within one run cost the same to make
  near(composite(1).make, composite(200).make);
  const forced = plan([job(plate, { choices: { [COMPOSITE]: 'build' } })], [plate, formula])[0];
  assert.deepEqual(forced.makes.map((m) => [m.typeId, m.runs, m.spare]), [[COMPOSITE, 1, 9960]]);
  assert.ok(forced.saved < 0);
  near(forced.total, forced.costs.materials + forced.costs.fees);
});

test('steps come in the order they can be done', () => {
  const wolf = print(WOLF_BP, 1, 2);
  const [p] = plan([job(wolf, { choices: { [PLATE]: 'build', [COMPOSITE]: 'build', [RIFTER]: 'build' } })], [wolf]);
  assert.deepEqual(p.makes.map((m) => [m.typeId, m.level]), [[COMPOSITE, 1], [RIFTER, 1], [PLATE, 2]]);
  // Mexallon goes into the Wolf, the Rifter and the reaction, and is bought once
  assert.equal(p.buying.filter((b) => b.typeId === MEXALLON).length, 1);
  assert.equal(p.buying.find((b) => b.typeId === MEXALLON).needed, 4900 + 2250 + 20_000);
});

test('jobs share what someone has, and finished ones take nothing', () => {
  const rifter = print(RIFTER_BP), stock = () => new Map([[PYERITE, 8000]]);
  const held = (jobs) => jobs.map((j) => j.buying.find((b) => b.typeId === PYERITE)).map((b) => [b.held, b.buy]);
  const two = plan([job(rifter), job(rifter)], [rifter], { stock: stock() });
  assert.deepEqual(held(two), [[6000, 0], [2000, 4000]]);
  assert.equal(shoppingList(two, buyer).find((b) => b.typeId === PYERITE).buy, 4000);
  // Only what is still to buy has to be shipped, at 0.01 m³ a unit
  assert.equal(two[0].buying.find((b) => b.typeId === PYERITE).volume, 0);
  near(shoppingList(two, buyer).find((b) => b.typeId === PYERITE).volume, 40);
  near(two[0].total, two[1].total); // what they have still counts as a cost
  const later = plan([job(rifter, { done: ['build'] }), job(rifter)], [rifter], { stock: stock() });
  assert.deepEqual(held(later), [[0, 6000], [6000, 0]]);
  assert.equal(shoppingList(later, buyer).find((b) => b.typeId === PYERITE), undefined);
});

test('parts someone has are not made or bought again', () => {
  const wolf = print(WOLF_BP, 1, 2), plate = print(PLATE_BP, -1, 10);
  const [p] = plan([job(wolf)], [wolf, plate], { stock: new Map([[PLATE, 20]]) });
  assert.equal(p.makes.find((m) => m.typeId === PLATE).needed, 39);
  const [full] = plan([job(wolf)], [wolf, plate], { stock: new Map([[PLATE, 59]]) });
  assert.ok(!names(full.makes).includes(PLATE) && !names(full.parts).includes(PLATE));
});

test('copies only count for the runs they have, and not when they are queued themselves', () => {
  const wolf = print(WOLF_BP, 1, 2);
  const makes = (blueprints, queue = [job(wolf)]) => names(plan(queue, [wolf, ...blueprints]).at(-1).makes).includes(PLATE);
  assert.equal(makes([print(PLATE_BP, 59)]), true);
  assert.equal(makes([print(PLATE_BP, 58)]), false);
  const copy = print(PLATE_BP, 59);
  assert.equal(makes([copy], [job(copy), job(wolf)]), false);
  assert.equal(makes([print(PLATE_BP, 60)], [job(wolf), job(wolf)]), false); // the first job used them
});

test('a Tech II blueprint that still has to be invented comes first, with what inventing takes', () => {
  const original = print(RIFTER_BP);
  const [p] = plan([job(WOLF_BP, { runs: 3 })], [original]);
  assert.equal(p.blueprint.source, 'invention');
  assert.equal(p.blueprint.original, true);
  assert.equal(p.blueprint.copies, 3);
  assert.equal(p.blueprint.attempts, Math.ceil(3 / p.blueprint.chance));
  assert.equal(p.buying.find((b) => b.typeId === 20172).needed, 2 * p.blueprint.attempts);
  assert.ok(p.costs.copying > 0 && p.costs.invention > 0);
  near(p.total, p.costs.materials + p.costs.fees + p.costs.copying + p.costs.invention);
  // Copies that are there don't have to be made, as long as they are enough
  const [ready, second] = plan([job(WOLF_BP, { runs: 3 }), job(WOLF_BP, { runs: 3 })], [print(RIFTER_BP, p.blueprint.attempts)]);
  assert.deepEqual([ready.blueprint.readyCopies, ready.blueprint.attempts, ready.costs.copying], [true, p.blueprint.attempts, 0]);
  near(ready.costs.invention, p.costs.invention);
  assert.equal(second.blueprint.readyCopies, false); // the first job uses them
  near(second.costs.copying, p.costs.copying);
  near(ready.total, second.total - second.costs.copying);
});

test('a material without a price leaves the total unknown', () => {
  const rifter = print(RIFTER_BP), prices = new Map(market.prices);
  prices.delete(MEXALLON);
  const [p] = plan([job(rifter)], [rifter], { prices });
  assert.equal(p.total, null);
  assert.deepEqual(p.missing, ['Mexallon']);
});

test('all reactions can be bought, whatever is cheaper or was chosen', () => {
  const plate = print(PLATE_BP), formula = print(FORMULA);
  const queue = () => [job(plate, { runs: 250 }), job(plate, { choices: { [COMPOSITE]: 'build' } }), job(formula)];
  const made = (jobs) => jobs.map((j) => names(j.makes));
  assert.deepEqual(made(plan(queue(), [plate, formula])), [[COMPOSITE], [COMPOSITE], []]);
  const bought = plan(queue(), [plate, formula], { buyReactions: true });
  assert.deepEqual(made(bought), [[], [], []]);
  assert.equal(bought[0].buying.find((b) => b.typeId === COMPOSITE).buy, 10_000);
  assert.equal(bought[0].withBlueprints.count, 0);
  assert.equal(bought[2].build.typeId, COMPOSITE); // a queued reaction is still run
  // Components are still made
  const wolf = print(WOLF_BP, 4, 2);
  assert.deepEqual(names(plan([job(wolf, { runs: 4 })], [wolf, plate, formula], { buyReactions: true })[0].makes), [PLATE]);
});

test('parts can be made without looking at blueprints, but only when that is cheaper', () => {
  const wolf = print(WOLF_BP, 4, 2), queue = (choices = {}) => [job(wolf, { runs: 4, choices })];
  const off = plan(queue(), [wolf])[0], on = plan(queue(), [wolf], { optimal: true })[0];
  assert.deepEqual(names(off.makes), []);
  assert.ok(names(on.makes).includes(PLATE));
  for (const p of on.parts) assert.equal(p.does, p.make !== null && p.make < p.buy ? 'build' : 'buy', p.name);
  assert.ok(on.total < off.total && on.saved > 0);
  assert.equal(on.withBlueprints.count, 0);
  // Reactions are left alone when those are all bought, and so is what someone chose
  const both = plan(queue(), [wolf], { optimal: true, buyReactions: true })[0];
  assert.ok(names(both.makes).includes(PLATE) && !names(both.makes).includes(COMPOSITE));
  const chosen = plan(queue({ [PLATE]: 'buy' }), [wolf], { optimal: true })[0].parts.find((p) => p.typeId === PLATE);
  assert.deepEqual([chosen.best, chosen.does, chosen.worthPrint], ['build', 'buy', false]);
  // One plate needs a whole reaction run, which costs more than buying the composites
  const plate = print(PLATE_BP);
  assert.deepEqual(names(plan([job(plate)], [plate], { optimal: true })[0].makes), []);
});

test('a job only counts what is at the place it is built', () => {
  const rifter = print(RIFTER_BP), stock = new Map([[PYERITE, { [HERE]: 1000, [THERE]: 6000 }]]);
  const at = (...locations) => plan(locations.map((location) => job(rifter, { location })), [rifter], { stock })
    .map((j) => { const b = j.buying.find((x) => x.typeId === PYERITE); return [b.held, b.buy, b.elsewhere.map((e) => [e.location, e.units]), j.placeKnown, j.printAt]; });
  assert.deepEqual(at('Here Station'), [[1000, 5000, [[THERE, 6000]], true, null]]);
  assert.deepEqual(at('there station'), [[6000, 0, [[HERE, 1000]], true, HERE]]);
  assert.deepEqual(at(null), [[6000, 0, [], true, null]]);
  // Somewhere they have nothing is not the same as anywhere
  assert.deepEqual(at('Far Station'), [[0, 6000, [[THERE, 6000], [HERE, 1000]], false, HERE]]);
  // Each place is used up on its own
  assert.deepEqual(at('Here Station', 'There Station', 'There Station').map((r) => r.slice(0, 2)), [[1000, 5000], [6000, 0], [0, 6000]]);
  const wolf = print(WOLF_BP, 1, 2), plate = print(PLATE_BP, -1, 10);
  const made = (location) => { const m = plan([job(wolf, { location })], [wolf, plate])[0].makes.find((x) => x.typeId === PLATE); return m.printMoves ? m.printAt : null; }; // where it has to be moved from
  assert.deepEqual([made('Here Station'), made('There Station'), made(null)], [null, HERE, null]);
});

test('shipping is part of what a job costs, but not of what making parts saves', () => {
  const wolf = print(WOLF_BP, 4, 2), plate = print(PLATE_BP, -1, 10);
  const [free] = plan([job(wolf)], [wolf, plate]), [shipped] = plan([job(wolf, { shipping: 5e6 })], [wolf, plate]);
  assert.equal(shipped.costs.shipping, 5e6);
  near(shipped.total, free.total + 5e6);
  near(shipped.saved, free.saved);
});

test('job fees are for the system a job is built in', () => {
  const named = (name) => [...data.systems.values()].find((s) => s.name === name).id;
  const indices = new Map([['Jita', 0.1], ['Perimeter', 0.02], ['Tama', 0.03]].flatMap(([name, n]) => ['manufacturing', 'reaction', 'copying', 'invention'].map((a) => [`${named(name)}:${a}`, n])));
  const rifter = print(RIFTER_BP), formula = print(FORMULA);
  const at = (blueprint, location) => plan([job(blueprint, { location })], [rifter, formula], { indices })[0];
  const index = (location, kind = 'manufacturing', blueprint = rifter) => { const p = at(blueprint, location); return [p.facilities[kind].system, p.facilities[kind].index, p.systemKnown]; };
  assert.deepEqual(index('Jita IV - Moon 4 - Caldari Navy Assembly Plant'), ['Jita', 0.1, true]);
  assert.deepEqual(index('perimeter - My Factory'), ['Perimeter', 0.02, true]);
  assert.deepEqual(index('Jitaville'), ['Perimeter', 0.02, false]); // the one from the settings
  assert.deepEqual(index(null), ['Perimeter', 0.02, false]);
  // 0.25% facility tax and the 4% surcharge come on top
  near(at(rifter, 'Jita IV').costs.fees / at(rifter, null).costs.fees, 0.1425 / 0.0625);
  // Parts keep the reaction system from the settings, and nothing reacts in high security
  assert.deepEqual(index('Jita IV', 'reaction'), ['Tama', 0.03, true]);
  assert.deepEqual([index('Jita IV', 'reaction', formula)[0], at(formula, 'Jita IV').noReactions], ['Tama', true]);
  // A reaction they queued itself uses its own place where that is possible
  const queued = plan([job(formula, { location: 'Tama - Refinery' })], [formula], { indices, reactionSystemId: named('Jita') })[0];
  assert.deepEqual([queued.facilities.reaction.system, queued.noReactions], ['Tama', false]);
  assert.equal(plan([job(formula)], [formula], { indices, reactionSystemId: named('Jita') })[0].facilities.reaction.system, 'Jita');
});

test('a blueprint is copied and invented at a place of its own', () => {
  const named = (name) => [...data.systems.values()].find((s) => s.name === name).id, rifter = print(RIFTER_BP);
  const indices = new Map([['Jita', 0.1], ['Perimeter', 0.02], ['Tama', 0.03]].flatMap(([name, index]) => ['manufacturing', 'reaction', 'invention', 'copying', 'researching_material_efficiency', 'researching_time_efficiency'].map((a) => [`${named(name)}:${a}`, index])));
  const at = (more, stock = new Map()) => plan([job(WOLF_BP, { location: 'Here Station', ...more })], [rifter], { indices, stock })[0];
  const [near1, far] = [at({ invent_location: 'Perimeter - Lab' }), at({ invent_location: 'Jita - Lab' })];
  assert.deepEqual([near1, far].map((p) => [p.facilities.invention.system, p.facilities.copying.index, p.facilities.materialResearch.index, p.facilities.timeResearch.index, p.inventSystemKnown]), [['Perimeter', 0.02, 0.02, 0.02, true], ['Jita', 0.1, 0.1, 0.1, true]]);
  assert.ok(far.costs.copying > near1.costs.copying && far.costs.invention > near1.costs.invention);
  near(far.costs.fees, near1.costs.fees); // the build itself stays where it is
  // Without one, it is done where the job is built
  assert.deepEqual([at({}).facilities.invention.system, at({ location: 'Jita - Factory' }).facilities.invention.system], ['Perimeter', 'Jita']);
  // Datacores have to be there, and nothing else
  const core = far.buying.find((b) => b.forInvention), stock = new Map([[core.typeId, { [HERE]: 1, [THERE]: 1000 }]]);
  const held = (more) => at(more, stock).buying.find((b) => b.typeId === core.typeId && b.forInvention).held;
  assert.deepEqual([held({}), held({ invent_location: 'There Station' }) > 1, held({ invent_location: 'Nowhere' })], [1, true, 0]);
});

test('a job lists the blueprints it needs that are not there', () => {
  const lacking = (queue, blueprints, options) => plan(queue, blueprints, options)[0].lacking.map((l) => [l.step, l.use, l.source, l.copyRuns]);
  const wolf = print(WOLF_BP, 1, 2), formula = print(FORMULA), plate = print(PLATE_BP), rifter = print(RIFTER_BP);
  assert.deepEqual(lacking([job(wolf)], [wolf, plate, formula, rifter]), []);
  // Parts that are bought don't need their blueprint
  assert.deepEqual(lacking([job(wolf)], [wolf]), []);
  const force = { choices: { [PLATE]: 'build' } };
  assert.deepEqual(lacking([job(wolf, force)], [wolf]), [[`make/${PLATE}`, 'part', 'market', 0]]);
  assert.deepEqual(lacking([job(wolf, force)], [wolf, print(PLATE_BP, 5)]), [[`make/${PLATE}`, 'part', 'market', 5]]);
  // Inventing takes a Tech I original, or copies with enough runs
  const own = ['blueprint', 'build', 'invention', 0];
  assert.deepEqual(lacking([job(WOLF_BP)], [rifter]), [own]);
  assert.deepEqual(lacking([job(WOLF_BP)], [print(RIFTER_BP, 50)]), [own]);
  assert.deepEqual(lacking([job(WOLF_BP)], [print(RIFTER_BP, 1)]), [own, ['blueprint', 'invent', 'market', 1]]);
  assert.deepEqual(lacking([job(WOLF_BP)], []), [own, ['blueprint', 'invent', 'market', 0]]);
  assert.deepEqual(lacking([job(RIFTER_BP)], []), [['blueprint', 'build', 'market', 0]]);
});

test('the volume of what a job makes counts all its runs, with ships packaged', () => {
  const wolf = print(WOLF_BP, 4, 2), formula = print(FORMULA);
  const volume = (blueprint, runs) => plan([job(blueprint, { runs })], [blueprint])[0].build;
  assert.deepEqual([volume(wolf, 1).volume, volume(wolf, 4).volume], [2500, 10_000]);
  // A reaction makes many units each run
  const { units, volume: made } = volume(formula, 2);
  assert.ok(units > 2);
  near(made, units * data.types.get(COMPOSITE).volume);
});

test('the whole job is planned at once, so parts can share a reaction run', () => {
  // The best of every way to make or buy the parts, found by trying them all
  const cheapest = (queue, blueprints, options) => {
    const ids = [PLATE, COMPOSITE, RIFTER];
    return Math.min(...Array.from({ length: 2 ** ids.length }, (_, n) => plan([{ ...queue, choices: Object.fromEntries(ids.map((id, i) => [id, n >> i & 1 ? 'build' : 'buy'])) }], blueprints, options)[0].total));
  };
  const wolf = print(WOLF_BP, -1, 2);
  for (const runs of [1, 2, 3, 4, 7, 20, 100]) {
    const [p] = plan([job(wolf, { runs })], [wolf], { optimal: true });
    near(p.total, cheapest(job(wolf, { runs }), [wolf], { optimal: true }));
    for (const part of p.parts) assert.equal(part.does, part.best);
  }
});

test('the optimal plan ignores what is there, and still uses it', () => {
  const wolf = print(WOLF_BP, 4, 2), queue = () => [job(wolf, { runs: 4 })];
  const [bare] = plan(queue(), [wolf], { optimal: true });
  const [stocked] = plan(queue(), [wolf], { optimal: true, stock: new Map([[PLATE, 100]]) });
  assert.deepEqual(stocked.parts, bare.parts);
  const plates = (p) => p.makes.find((m) => m.typeId === PLATE);
  assert.deepEqual([plates(bare).needed, plates(stocked).needed, plates(stocked).held], [236, 136, 100]);
  assert.ok(stocked.lacking.some((l) => l.step === `make/${PLATE}`));
  // Plates they have count at what making them costs, which is less than their price
  const [all] = plan(queue(), [wolf], { optimal: true, stock: new Map([[PLATE, 236]]) });
  assert.ok(!names(all.makes).includes(PLATE));
  near(all.costs.materials, all.buying.reduce((sum, b) => sum + b.heldCost + b.total, 0));
  near(all.total, bare.total);
  const had = all.buying.find((b) => b.typeId === PLATE);
  assert.ok(had.heldCost < had.each * 236);
});

test('using what is in the hangars never makes a job cost more', () => {
  const wolf = print(WOLF_BP, -1, 2), prints = [wolf, print(RIFTER_BP), print(PLATE_BP, -1, 7), print(FORMULA)];
  for (const options of [{}, { optimal: true }, { buyReactions: true }]) for (const runs of [1, 3, 20]) {
    const total = (use_stock, stock) => plan([job(wolf, { runs, use_stock })], prints, { ...options, stock: new Map(stock) })[0].total;
    for (const stock of [[[PLATE, 20]], [[PLATE, 59 * runs]], [[COMPOSITE, 300]], [[COMPOSITE, 5000]], [[RIFTER, 1], [PLATE, 70], [COMPOSITE, 900]], [[PYERITE, 5000], [MEXALLON, 100]]]) {
      const off = total(0, stock), on = total(1, stock);
      assert.ok(on <= off + 1, `${JSON.stringify([options, runs, stock])}: ${on} is more than ${off}`);
    }
  }
});

test('what was bought for one job isn’t used by another, so nothing is left off the shopping list', () => {
  const rifter = print(RIFTER_BP);
  const short = (queue, units) => {
    const jobs = plan(queue, [rifter], { stock: new Map([[PYERITE, units]]) });
    return [jobs.map((j) => j.buying.find((b) => b.typeId === PYERITE).held), shoppingList(jobs, buyer).find((b) => b.typeId === PYERITE)?.buy ?? 0];
  };
  const bought = { done: ['buy'] };
  // Each takes 6,000. The order in the queue doesn't matter for what was bought.
  assert.deepEqual(short([job(rifter), job(rifter, bought)], 6000), [[0, 6000], 6000]);
  assert.deepEqual(short([job(rifter, bought), job(rifter)], 6000), [[6000, 0], 6000]);
  assert.deepEqual(short([job(rifter), job(rifter, bought)], 9000), [[3000, 6000], 3000]);
  // The jobs stay in their own order
  const queue = [job(rifter), job(rifter, bought)];
  assert.deepEqual(plan(queue, [rifter]).map((j) => j.id), queue.map((j) => j.id));
});

test('every material of a Tech II build is had, bought or made, in the amounts EVE asks for', () => {
  const wolf = print(WOLF_BP, -1, 2), rifter = print(RIFTER_BP), plate = print(PLATE_BP, -1, 7), formula = print(FORMULA);
  for (const options of [{}, { optimal: true }, { optimal: true, buyReactions: true }]) for (const stock of [[], [[PYERITE, 5000], [PLATE, 70], [RIFTER, 1], [MEXALLON, 9000]]]) for (const runs of [1, 3, 20]) {
    const [p] = plan([job(wolf, { runs })], [wolf, rifter, plate, formula], { ...options, stock: new Map(stock) });
    const used = new Map(), had = new Map(), add = (map, id, n) => map.set(id, (map.get(id) ?? 0) + n);
    for (const made of [p.build, ...p.makes]) {
      const recipe = data.recipeByProduct.get(made.typeId);
      for (const m of recipe.materials) {
        const quantity = Math.max(made.runs, Math.ceil(Number((made.runs * m.quantity * (1 - (recipe.kind === 'reaction' ? 0 : made.me) / 100)).toFixed(2))));
        assert.equal(made.materials.find((x) => x.typeId === m.typeID).quantity, quantity);
        add(used, m.typeID, quantity);
      }
    }
    for (const b of p.buying) add(had, b.typeId, b.held + b.buy);
    for (const m of p.makes) add(had, m.typeId, m.held + m.units - m.spare);
    assert.deepEqual([...had].sort(), [...used].sort());
  }
});

test('a tick for buying only comes off when there is more to buy', () => {
  const wolf = print(WOLF_BP, -1, 2), rifter = print(RIFTER_BP), bought = { done: ['buy'] };
  const base = job(wolf, { runs: 2, ...bought }), other = job(rifter, bought);
  const more = (change, stock = new Map(), from = [base, other]) => needMore(plan(from, [wolf, rifter], { stock }), plan(from.map((j) => j === base ? { ...j, ...change } : j), [wolf, rifter], { stock })).map((j) => j.id);
  assert.deepEqual(more({}), []);
  assert.deepEqual(more({ runs: 3 }), [base.id]);
  assert.deepEqual(more({ runs: 1 }), []);
  assert.deepEqual(more({ choices: { [PLATE]: 'build' } }), [base.id]);
  assert.deepEqual(more({ runs: 3, done: [] }), []); // wasn't ticked
  assert.deepEqual(more({ runs: 3, done: ['buy', 'build'] }), []); // finished
  // Enough is there already
  const plenty = new Map([[PLATE, 1e6], [RIFTER, 1e3], ...[34, PYERITE, MEXALLON, 37, 38, 39, 40, COMPOSITE].map((id) => [id, 1e9])]);
  assert.deepEqual(more({ runs: 3 }, plenty), []);
  assert.deepEqual(more({ location: 'Far Station' }, plenty), [base.id]);
});

test('the last step is checked against what is in the hangars where it is built', () => {
  const wolf = print(WOLF_BP, -1, 2), rifter = print(RIFTER_BP);
  const at = { location: 'Here Station' }, SHIP = RIFTER;
  const stack = (type_id, quantity, more = {}) => ({ owner: 'corp:1', type_id, quantity, location: HERE, hangar: 3, assembled: 0, container_id: null, container_type_id: null, container_name: null, ...more });
  const check = (queue, stacks) => { const jobs = plan(queue, [wolf, rifter]); return stepChecks(data, jobs, stacks).get(jobs[0].build) ?? null; };
  const [{ build: { materials } }] = plan([job(wolf, at)], [wolf]);
  const all = (more) => materials.map((m) => stack(m.typeId, m.quantity, more));
  const others = (typeId) => all().filter((s) => s.type_id !== typeId);

  assert.equal(check([job(wolf)], all()), null); // no place
  assert.equal(check([job(wolf, { ...at, done: ['build'] })], all()), null); // finished
  const none = check([job(wolf, { location: 'Nowhere' })], all());
  assert.deepEqual([none.ready, none.materials.length, none.together], [0, materials.length, false]);
  // What is missing says where else it is, and what isn't missing doesn't
  const far = all({ location: 777, hangar: 5 }), split = check([job(wolf, at)], [...others(PLATE), ...far]);
  assert.deepEqual(none.materials.every((m) => m.elsewhere.length === 1 && m.elsewhere[0].location === HERE), true);
  assert.deepEqual(split.materials.filter((m) => m.elsewhere.length).map((m) => [m.typeId, m.there, m.elsewhere.map((e) => [e.location, e.owner, e.hangar, e.units === m.needed])]), [[PLATE, 0, [[777, 'corp:1', 5, true]]]]);
  assert.ok(materialsOf(plan([job(wolf, at)], [wolf])).includes(PLATE));
  const full = check([job(wolf, at)], all());
  assert.deepEqual([full.ready, full.together], [materials.length, true]);
  assert.equal(check([job(wolf, at)], all({ location: THERE })).ready, 0);

  // Spread over two hangars, it is all there but not together
  const spread = check([job(wolf, at)], [...others(RIFTER), stack(RIFTER, 1, { owner: 'char:1', hangar: 0 })]);
  assert.deepEqual([spread.ready, spread.together], [materials.length, false]);
  // What a job can't take is listed and doesn't count
  for (const [more, problem] of [[{ assembled: 1 }, 'assembled'], [{ hangar: 0 }, 'loose'], [{ container_id: 9, container_type_id: SHIP }, 'ship']]) {
    const c = check([job(wolf, at)], [...others(RIFTER), stack(RIFTER, 1, more)]), row = c.materials.find((m) => m.typeId === RIFTER);
    assert.deepEqual([c.ready, row.there, row.where[0].units, row.where[0].problem], [materials.length - 1, 0, 1, problem]);
  }
  // Another job that counts on the same Mexallon, because its materials were ticked as bought
  const shared = (more) => check([job(wolf, at), job(rifter, { ...at, ...more })], all()).materials.find((m) => m.typeId === MEXALLON).shared.map((s) => s.name);
  assert.deepEqual(shared({ done: ['buy'] }), ['Rifter']);
  assert.deepEqual(shared({}), []); // still on its list to buy
  assert.deepEqual(shared({ done: ['buy', 'build'] }), []);
  assert.deepEqual(shared({ done: ['buy'], location: 'There Station' }), []);
});

test('reactions are run at a place of their own, and what they make is moved', () => {
  const plate = print(PLATE_BP), formula = print(FORMULA), wolf = print(WOLF_BP, -1, 2), all = [wolf, plate, formula];
  const TAMA = 60000003, places = new Map([[HERE, 'Jita Station'], [TAMA, 'Tama - Refinery']]);
  const calculatorIn = (systems) => createCalculator(data, market, readSettings({ buildComponents: false, ...systems }), new Map());
  const build = { [PLATE]: 'build', [COMPOSITE]: 'build' };
  const jobsOf = (more, stock = new Map()) => planQueue(data, calculatorIn, [job(wolf, { choices: build, location: 'Jita Station', react_location: 'Tama - Refinery', ...more })], { stock: stocked(stock), places, everything: all, usable: all });
  const [plain] = jobsOf({}), needed = plain.makes.find((m) => m.typeId === PLATE).materials.find((m) => m.typeId === COMPOSITE).quantity;
  assert.deepEqual(plain.makes.map((m) => m.typeId), [COMPOSITE, PLATE]);
  assert.deepEqual(plain.moves.map((m) => [m.step, m.materials.map((x) => [x.typeId, x.quantity])]), [['move/build', [[COMPOSITE, needed]]]]);
  assert.equal(plain.facilities.reaction.system, 'Tama');
  assert.deepEqual([plain.makes[0].printThere, plain.makes[0].printAt, plain.makes[1].printThere, plain.printThere], [false, HERE, true, true]);
  // Without a place to compare with, a blueprint only has to be somewhere
  const prints = (more) => jobsOf(more)[0].makes.map((m) => [m.printThere, m.printAt, m.printMoves]);
  assert.deepEqual(prints({}), [[false, HERE, true], [true, null, false]]);
  assert.deepEqual(prints({ location: null }), [[false, HERE, true], [false, HERE, false]]);
  assert.deepEqual(prints({ react_location: null }), [[false, HERE, false], [true, null, false]]); // Jita can't have reactions
  assert.deepEqual(prints({ react_location: null, location: 'Tama - Refinery' }), [[false, HERE, true], [false, HERE, true]]);
  // Nothing to move without a second place
  for (const more of [{ react_location: null }, { react_location: 'jita station ' }, { location: null }]) assert.deepEqual(jobsOf(more)[0].moves, []);
  assert.deepEqual([jobsOf({ react_location: null })[0].reactsAt, jobsOf({ react_location: null, location: 'Tama - Refinery' })[0].reactsAt], [null, 'Tama - Refinery']);

  // The Wolf's Mexallon counts where it is built, and the reaction's where that is run
  const mexallon = (stock) => { const b = jobsOf({}, new Map([[MEXALLON, stock]]))[0].buying.find((x) => x.typeId === MEXALLON); return [b.needed, b.held, b.buy, b.toReact, b.elsewhere]; };
  assert.deepEqual(mexallon({}), [24_900, 0, 24_900, 20_000, []]);
  assert.deepEqual(mexallon({ [HERE]: 30_000 }), [24_900, 4900, 20_000, 20_000, [{ location: HERE, units: 25_100 }]]);
  assert.deepEqual(mexallon({ [TAMA]: 30_000 }), [24_900, 20_000, 4900, 0, [{ location: TAMA, units: 10_000 }]]);
  // Composites that are ready where they are made only have to be moved, and those where it is built don't
  const composites = (stock) => { const [j] = jobsOf({}, new Map([[COMPOSITE, stock]])); return [j.makes.some((m) => m.typeId === COMPOSITE), j.moves[0]?.materials[0].quantity ?? 0, j.makes.find((m) => m.typeId === PLATE).materials.find((m) => m.typeId === COMPOSITE).quantity]; };
  assert.deepEqual(composites({ [TAMA]: 50_000 }), [false, needed, needed]);
  assert.deepEqual(composites({ [HERE]: 100, [TAMA]: 50_000 }), [false, needed - 100, needed]);
  assert.deepEqual(composites({ [HERE]: 50_000 }), [false, 0, needed]);

  const stack = (type_id, quantity, location) => ({ owner: 'char:1', type_id, quantity, location, hangar: 0, assembled: 0, container_id: null, container_type_id: null, container_name: null });
  const lay = (step, place) => step.materials.map((m) => stack(m.typeId, m.quantity, place));
  const check = (stacksFor, more) => {
    const [j] = jobsOf(more), checks = stepChecks(data, [j], stacksFor(...j.makes));
    return [...j.makes, ...j.moves].map((s) => { const c = checks.get(s); return c && [c.ready, c.materials.length, c.together]; });
  };
  const [r, c] = plain.makes.map((m) => m.materials.length);
  assert.deepEqual(check((a, b) => [...lay(a, TAMA), ...lay(b, HERE)]), [[r, r, true], [c, c, true], [0, 1, false]]);
  assert.deepEqual(check((a, b) => [...lay(a, HERE), ...lay(b, TAMA)]), [[0, r, false], [0, c, false], [1, 1, true]]);
  // Without a place, or once ticked, there is nothing to check
  assert.deepEqual(check((a) => lay(a, TAMA), { location: null }), [[r, r, true], undefined]);
  assert.deepEqual(check((a) => lay(a, TAMA), { react_location: null })[0], undefined); // no reactions in Jita
  assert.deepEqual(check((a) => lay(a, TAMA), { done: [`make/${COMPOSITE}`, 'move/build'] }).filter((x) => !x).length, 2);
  // The build takes the same Mexallon as the reaction, when both are in one place and it was all ticked as bought
  const shared = (more) => { const [j] = jobsOf({ done: ['buy'], ...more }), step = j.makes[0]; return stepChecks(data, [j], lay(step, TAMA)).get(step).materials.find((m) => m.typeId === MEXALLON).shared; };
  assert.deepEqual(shared({ location: 'Tama - Refinery' }), [{ name: null, units: 4900 }]);
  assert.deepEqual(shared({}), []);
});

test('a job can leave what is in the hangars to the others, and keep what is its own', () => {
  const rifter = print(RIFTER_BP), wolf = print(WOLF_BP, -1, 2), plate = print(PLATE_BP), all = [rifter, wolf, plate];
  const held = (jobs, stock) => plan(jobs, all, { stock: new Map(stock) }).map((j) => { const b = j.buying.find((x) => x.typeId === PYERITE); return [b.held, b.buy]; });
  const off = (more) => job(rifter, { use_stock: 0, ...more }), on = () => job(rifter);
  // A Rifter takes 6000. One that uses nothing leaves it all, wherever it is in the queue
  assert.deepEqual(held([off(), on()], [[PYERITE, 8000]]), [[0, 6000], [6000, 0]]);
  // Once bought, that is no longer for the others, also those before it
  assert.deepEqual(held([on(), off({ done: ['buy'] })], [[PYERITE, 8000]]), [[2000, 4000], [0, 6000]]);
  assert.deepEqual(held([on(), off({ done: ['buy', 'build'] })], [[PYERITE, 8000]]), [[6000, 0], [0, 6000]]);
  // Only at the place it is built
  assert.deepEqual(held([on(), off({ done: ['buy'], location: 'There Station' })], [[PYERITE, { [HERE]: 6000, [THERE]: 6000 }]])[0], [6000, 0]);
  // A part that was made for it is its own too, before and after the rest is bought
  const plates = (done, use_stock = 0) => plan([job(wolf), job(wolf, { use_stock, choices: { [PLATE]: 'build' }, done })], all, { stock: new Map([[PLATE, 60]]) })[0];
  const first = (p) => p.buying.find((b) => b.typeId === PLATE)?.held ?? p.makes.find((m) => m.typeId === PLATE).held;
  assert.equal(first(plates([])), 59);
  assert.equal(first(plates([`make/${PLATE}`])), 1);
  assert.equal(first(plates([`make/${PLATE}`, 'buy'])), 1);
  // Also when both use what is in the hangars, and the other comes first
  const both = (done, more) => plan([job(wolf, { done: ['buy'] }), job(wolf, { choices: { [PLATE]: 'build' }, done, ...more })], all, { stock: new Map([[PLATE, 60]]) }).map(first);
  assert.deepEqual(both(['buy']), [59, 1]);
  assert.deepEqual(both([`make/${PLATE}`, 'buy']), [1, 59]);
  assert.deepEqual(both([`make/${PLATE}`]), [1, 59]);
  assert.equal(both([`make/${PLATE}`, 'buy', 'build'])[0], 59); // finished, so it needs no more
  assert.equal(both([`make/${PLATE}`, 'buy'], { location: 'There Station' })[0], 59); // they are at another place
});

test('new jobs get the places from Settings, or the only one in the system from there', () => {
  const settings = readSettings({}); // Perimeter and Tama
  const all = (names, more) => defaultPlaces(data, { ...settings, ...more }, new Map(names.map((name, i) => [i, name])));
  const at = (...asked) => { const { build, react } = all(...asked); return { build, react }; };
  assert.deepEqual(at(['Perimeter - Factory', 'Tama - Refinery', 'Jita IV']), { build: 'Perimeter - Factory', react: 'Tama - Refinery' });
  assert.deepEqual(at(['Perimeter - Factory', 'Perimeter - Other', 'Jita IV']), { build: null, react: null });
  assert.deepEqual(at(['Perimeter - Factory', 'Tama - Refinery'], { buildPlace: 'Jita IV', reactPlace: 'Tama - New' }), { build: 'Jita IV', react: 'Tama - New' });
  assert.equal(at(['Perimeter - Factory'], { reactionSystemId: settings.buildSystemId }).react, null); // no reactions in high security
  // Inventions go where things are built unless they have a place of their own, and copying where they are invented
  const science = (...asked) => { const { invent, copy } = all(...asked); return [invent, copy]; };
  assert.deepEqual(science(['Perimeter - Factory']), ['Perimeter - Factory', null]);
  assert.deepEqual(science(['Perimeter - Factory'], { buildPlace: 'Jita IV' }), ['Jita IV', null]);
  assert.deepEqual(science(['Perimeter - Factory'], { inventPlace: 'Tama - Lab', copyPlace: 'Jita IV' }), ['Tama - Lab', 'Jita IV']);
});

test('reactions that use the fewest units go first, but never before one whose output they take', () => {
  const formula = data.recipeByProduct.get(COMPOSITE), wolf = print(WOLF_BP, -1, 2);
  const prints = [wolf, print(990_000), print(990_001)];
  const small = 34, big = PYERITE, build = { ...data.recipes.get(WOLF_BP), materials: [small, big].map((typeID) => ({ typeID, quantity: 100 })) };
  /** The reactions of a Wolf that takes two things from reactions. sizes: how much each of those uses */
  const makesOf = (sizes, extra = []) => {
    const more = [small, big].map((productId, n) => ({ ...formula, blueprintId: 990_000 + n, productId, productQuantity: 1e6, materials: [{ typeID: MEXALLON, quantity: sizes[n] }, ...(n === 0 ? extra : [])] }));
    const changed = { ...data, recipes: new Map([...data.recipes, [WOLF_BP, build], ...more.map((r) => [r.blueprintId, r])]), recipeByProduct: new Map([...data.recipeByProduct, [build.productId, build], ...more.map((r) => [r.productId, r])]) };
    const [p] = planQueue(changed, (systems) => createCalculator(changed, market, readSettings({ buildComponents: false, ...systems }), new Map()), [job(wolf, { choices: { [small]: 'build', [big]: 'build' } })],
      { stock: createStock(), places: new Map([[HERE, 'Here Station']]), everything: prints, usable: prints });
    return names(p.makes.filter((m) => m.kind === 'reaction'));
  };
  assert.deepEqual(makesOf([10, 5000]), [small, big]);
  assert.deepEqual(makesOf([5000, 10]), [big, small]);
  assert.deepEqual(makesOf([1, 5000], [{ typeID: big, quantity: 1 }]), [big, small]);
});

test('each reaction is checked against what the ones before it leave', () => {
  const reaction = (typeId, needs, more = {}) => ({ step: `make/${typeId}`, typeId, name: `Reaction ${typeId}`, kind: 'reaction', units: 1, materials: needs.map(([id, quantity]) => ({ typeId: id, name: `${id}`, quantity })), ...more });
  const queued = (makes, more = {}) => ({ id: item++, useStock: false, done: ['buy'], finished: false, apart: false, location: 'Here', reactsAt: 'Here', builtAt: HERE, reactAt: HERE, buying: [], moves: [], makes,
    build: { typeId: RIFTER, kind: 'manufacturing', units: 1, materials: [] }, ...more });
  const stack = (type_id, quantity, hangar = 1) => ({ owner: 'corp:1', type_id, quantity, location: HERE, hangar, assembled: 0, container_id: null, container_type_id: null, container_name: null });
  const there = (jobs, stacks) => { const checks = stepChecks(data, jobs, stacks); return jobs.map((j) => j.makes.map((m) => checks.get(m)?.materials.map((x) => x.there))); };
  const makes = () => [reaction(1, [[34, 100]]), reaction(2, [[34, 150], [35, 10]]), reaction(3, [[34, 200]])];

  assert.deepEqual(there([queued(makes())], [stack(34, 300), stack(35, 10)]), [[[300], [200, 10], [50]]]);
  // One that is ticked has already used its materials
  assert.deepEqual(there([queued(makes(), { done: ['buy', 'make/1'] })], [stack(34, 300), stack(35, 10)]), [[undefined, [300, 10], [150]]]);
  // It says who took it, and doesn't warn about reactions that wait for their turn
  const one = queued(makes()), checks = stepChecks(data, [one], [stack(34, 300)]);
  assert.deepEqual(checks.get(one.makes[2]).materials[0].before, [{ name: 'Reaction 1', job: null, units: 100 }, { name: 'Reaction 2', job: null, units: 150 }]);
  assert.deepEqual(checks.get(one.makes[0]).materials[0].shared, []);
  assert.deepEqual(checks.get(one.makes[2]).materials[0].where.map((w) => w.units), [50]);
  // A reaction takes from the hangar that has everything, so the next one can still find its own together
  const apart = queued([reaction(1, [[34, 100], [35, 10]]), reaction(2, [[34, 500]])]);
  assert.equal(stepChecks(data, [apart], [stack(34, 500), stack(34, 100, 2), stack(35, 10, 2)]).get(apart.makes[1]).together, true);

  // The next job gets what the first leaves. What the first still has to buy isn't taken from there.
  const two = (more) => there([queued([reaction(1, [[34, 100]])], more), queued([reaction(2, [[34, 150]])])], [stack(34, 200)]);
  assert.deepEqual(two(), [[[200]], [[100]]]);
  assert.deepEqual(two({ done: [], buying: [{ typeId: 34, buy: 100, toReact: 0 }] }), [[[200]], [[200]]]);
  assert.deepEqual(two({ builtAt: THERE, reactAt: THERE }), [[[0]], [[200]]]);
  // What the second one made is kept for it, though the first comes before it. That one can have the 50 that are left over
  const kept = [queued([reaction(1, [[34, 100]])]), queued([reaction(34, []), reaction(2, [[34, 150]])], { done: ['buy', 'make/34'] })];
  assert.deepEqual(there(kept, [stack(34, 200)]), [[[50]], [undefined, [150]]]);
  assert.deepEqual(stepChecks(data, kept, [stack(34, 200)]).get(kept[0].makes[0]).materials[0].before, [{ name: 'Rifter', job: 'Rifter', units: 150 }]);
  // Bought for the second one, so that goes first, like in the plan
  assert.deepEqual(two({ done: [], useStock: true }), [[[50]], [[200]]]);
});
