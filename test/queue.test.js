import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { loadMarket } from '../src/market.js';
import { seedSampleMarket } from '../src/demo.js';
import { createCalculator, readSettings } from '../src/costs.js';
import { createStock, planQueue, shoppingList } from '../src/queue.js';

const db = openDb(':memory:');
seedSampleMarket(db);
const data = loadStaticData(db);
const market = loadMarket(db);
const RIFTER = 587, RIFTER_BP = 691, WOLF_BP = 11372, PLATE = 11545, PLATE_BP = 17322, COMPOSITE = 16670, FORMULA = 46166, PYERITE = 35, MEXALLON = 36;
const near = (a, b) => assert.ok(Math.abs(a - b) < Math.max(1e-6 * Math.abs(b), 1e-6), `${a} is not ${b}`);
let item = 1;
const print = (type_id, runs = -1, me = 0) => ({ item_id: item++, type_id, runs, me, te: 0, quantity: 1, location: HERE });
const job = (blueprint, more = {}) => ({ id: item++, blueprint_id: blueprint.type_id ?? blueprint, item_id: blueprint.item_id ?? null, me: blueprint.me ?? null, te: 0,
  copy_runs: blueprint.runs > 0 ? blueprint.runs : null, runs: 1, choices: {}, done: [], location: null, shipping: 0, ...more });
const HERE = 60000001, THERE = 60000002;
/** Puts units at HERE, or at the places given as { place: units } */
const stocked = (stock) => { const s = createStock(); for (const [id, n] of stock) for (const [place, units] of typeof n === 'number' ? [[HERE, n]] : Object.entries(n)) s.add(id, Number(place), units); return s; };
const plan = (queue, blueprints, { stock = new Map(), prices = market.prices, indices = market.indices, reactionSystemId = 30002813, buyReactions, reactAll, makeAll } = {}) => planQueue(data,
  (systems) => createCalculator(data, { ...market, prices, indices }, readSettings({ buildComponents: false, reactionSystemId, ...systems }), new Map()), queue, { stock: stocked(stock), places: new Map([[HERE, 'Here Station'], [THERE, 'There Station']]), everything: blueprints, usable: blueprints, buyReactions, reactAll, makeAll });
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
  assert.equal(shoppingList(two).find((b) => b.typeId === PYERITE).buy, 4000);
  // Only what is still to buy has to be shipped, at 0.01 m³ a unit
  assert.equal(two[0].buying.find((b) => b.typeId === PYERITE).volume, 0);
  near(shoppingList(two).find((b) => b.typeId === PYERITE).volume, 40);
  near(two[0].total, two[1].total); // what they have still counts as a cost
  const later = plan([job(rifter, { done: ['build'] }), job(rifter)], [rifter], { stock: stock() });
  assert.deepEqual(held(later), [[0, 6000], [6000, 0]]);
  assert.equal(shoppingList(later).find((b) => b.typeId === PYERITE), undefined);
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
  const off = plan(queue(), [wolf])[0], on = plan(queue(), [wolf], { makeAll: true })[0];
  assert.deepEqual(names(off.makes), []);
  assert.ok(names(on.makes).includes(PLATE));
  for (const p of on.parts) assert.equal(p.does, p.make !== null && p.make < p.buy ? 'build' : 'buy', p.name);
  assert.ok(on.total < off.total && on.saved > 0);
  assert.equal(on.withBlueprints.count, 0);
  // Reactions are left alone when those are all bought, and so is what someone chose
  const both = plan(queue(), [wolf], { makeAll: true, buyReactions: true })[0];
  assert.ok(names(both.makes).includes(PLATE) && !names(both.makes).includes(COMPOSITE));
  const chosen = plan(queue({ [PLATE]: 'buy' }), [wolf], { makeAll: true })[0].parts.find((p) => p.typeId === PLATE);
  assert.deepEqual([chosen.best, chosen.does, chosen.worthPrint], ['build', 'buy', false]);
  // One plate needs a whole reaction run, which costs more than buying the composites
  const plate = print(PLATE_BP);
  assert.deepEqual(names(plan([job(plate)], [plate], { makeAll: true })[0].makes), []);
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
  const made = (location) => plan([job(wolf, { location })], [wolf, plate])[0].makes.find((m) => m.typeId === PLATE).printAt;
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

test('all reactions can be run, whatever is cheaper or was chosen', () => {
  const wolf = print(WOLF_BP, 4, 2), plate = print(PLATE_BP, -1, 10), formula = print(FORMULA);
  const small = (choices, options, blueprints = [plate, formula]) => plan([job(plate, { choices })], blueprints, options)[0];
  // One run makes far more than this job needs, so buying is cheaper
  assert.deepEqual(names(small({}).makes), []);
  const reacted = small({ [COMPOSITE]: 'buy' }, { reactAll: true });
  assert.deepEqual(reacted.makes.map((m) => [m.typeId, m.runs]), [[COMPOSITE, 1]]);
  assert.equal(reacted.parts.find((p) => p.typeId === COMPOSITE).must, 'build');
  // The total has all that goes into the whole run, and its fee
  assert.ok(!names(reacted.buying).includes(COMPOSITE));
  near(reacted.costs.fees, reacted.build.fee + reacted.makes[0].fee);
  near(reacted.total, reacted.buying.reduce((sum, b) => sum + b.each * b.needed, 0) + reacted.costs.fees);
  assert.ok(reacted.total > small({}).total);
  // Without the formula too, with a caution
  assert.deepEqual(small({}, { reactAll: true }, [plate]).lacking.map((l) => l.step), [`make/${COMPOSITE}`]);
  // Units they have are used first
  assert.deepEqual(names(small({}, { reactAll: true, stock: new Map([[COMPOSITE, 1000]]) }).makes), []);
  // Components still go by what is cheaper and which blueprints are there
  const component = (blueprints, options) => plan([job(wolf)], blueprints, { reactAll: true, ...options })[0];
  assert.deepEqual(names(component([wolf, formula]).makes), []);
  assert.equal(component([wolf, formula]).skipsReactions, 1);
  assert.deepEqual(names(component([wolf, formula, plate]).makes).sort(), [PLATE, COMPOSITE].sort());
  assert.equal(component([wolf, formula, plate]).skipsReactions, 0);
  assert.ok(names(component([wolf], { makeAll: true }).makes).includes(PLATE));
});
