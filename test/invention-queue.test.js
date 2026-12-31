import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { loadMarket } from '../src/market.js';
import { seedSampleMarket } from '../src/demo.js';
import { createCalculator, readSettings } from '../src/costs.js';
import { createStock, planQueue, stepChecks, needMore, shoppingList } from '../src/queue.js';
import { addInvention, changeInvention, copiesThere, planInventions, queuedInventions, readyToMove, unfinishedInventions, withCopies } from '../src/invention-queue.js';

const db = openDb(':memory:');
seedSampleMarket(db);
const data = loadStaticData(db), market = loadMarket(db);
const buyer = createCalculator(data, market, readSettings());
const RIFTER_BP = 691, WOLF_BP = 11372, CORE_A = 20172, CORE_B = 20410, SYMMETRY = 34206;
const HERE = 60000001, THERE = 60000002, PLACES = new Map([[HERE, 'Perimeter - Lab'], [THERE, 'Jita IV - Copies']]);
const near = (a, b) => assert.ok(Math.abs(a - b) < Math.max(1e-6 * Math.abs(b), 1e-6), `${a} is not ${b}`);
let item = 1;
const print = (type_id, runs = -1, location = HERE) => ({ item_id: item++, type_id, runs, me: 0, te: 0, quantity: 1, location, owner: 'char:1' });
const invent = (more = {}) => ({ id: item++, blueprint_id: WOLF_BP, source_id: RIFTER_BP, runs: 10, decryptor: 0, location: null, copy_location: null, shipping: 0, use_stock: 1, done: [], ...more });
const build = (more = {}) => ({ id: item++, blueprint_id: WOLF_BP, item_id: null, me: null, te: null, copy_runs: null, runs: 1, choices: {}, done: [], location: null, shipping: 0, use_stock: 1, ...more });

function plan(inventions, { blueprints = [], stock = [], builds = [], copying = [], prices = market.prices, indices = market.indices } = {}) {
  const calculatorIn = (more) => createCalculator(data, { ...market, prices, indices }, readSettings({ includeInvention: true, ...more }), new Map());
  const have = createStock();
  for (const [id, units, place = HERE] of stock) have.add(id, place, units);
  let planned;
  const built = planQueue(data, calculatorIn, builds, { stock: have, places: PLACES, everything: blueprints, usable: blueprints,
    reserve: (left) => { planned = planInventions(data, calculatorIn, calculatorIn({}), inventions, { ...left, places: PLACES, blueprints, copying }); } });
  return { jobs: planned, built, calculator: calculatorIn({}) };
}
const bought = (job, id) => { const { held, buy } = job.buying.find((b) => b.typeId === id); return [held, buy]; };

test('an invention costs its datacores, copying and fees, and gives copies by chance', () => {
  const { jobs: [job], calculator } = plan([invent()], { blueprints: [print(RIFTER_BP)] });
  near(job.chance, 0.3 * (1 + 4 / 40 + 8 / 30));
  near(job.copiesOut, 10 * job.chance);
  near(job.atLeastOne, 1 - (1 - job.chance) ** 10);
  assert.deepEqual(job.buying.map((b) => [b.typeId, b.buy]), [[CORE_A, 20], [CORE_B, 20]]);
  near(job.costs.materials, 20 * 95_000 + 20 * 78_000);
  assert.deepEqual([job.copies.toCopy, job.copies.moving, job.lacking.length], [10, 0, 0]);
  // The same as what every other page counts for one copy, times the copies that come out
  const { blueprint } = calculator.evaluateWith(data.recipes.get(WOLF_BP), { me: 2, inventFrom: RIFTER_BP }, 1);
  near(job.total / job.copiesOut, blueprint.perCopy);
  near(job.buildCost, calculator.evaluateWith(data.recipes.get(WOLF_BP), { me: 2, inventFrom: RIFTER_BP }, 1).buildCost);
});

test('the best decryptor makes each item cheapest, unless one is picked', () => {
  const prices = new Map([...market.prices, [SYMMETRY, { sell: 1000, buy: 900 }]]), blueprints = [print(RIFTER_BP)];
  const [best, none, picked] = plan([invent({ decryptor: null }), invent(), invent({ decryptor: 34202 })], { blueprints, prices }).jobs;
  assert.deepEqual([best.decryptorName, best.runsEach, best.me, best.buying.find((b) => b.typeId === SYMMETRY).buy], ['Symmetry', 3, 3, 10]);
  assert.ok(best.buildCost < none.buildCost);
  assert.deepEqual(best.ways.map((w) => w.decryptor), ['Symmetry', null]); // the rest has no price
  assert.deepEqual([none.decryptorName, none.best], [null, 'Symmetry']);
  // One without a price can be picked, but its cost isn't known
  assert.deepEqual([picked.total, picked.missing.length, picked.decryptorName], [null, 1, 'Attainment']);
});

test('copies at hand come off what is to be copied, and those at the other place are moved', () => {
  const blueprints = [print(RIFTER_BP, -1, THERE), print(RIFTER_BP, 3), print(RIFTER_BP, 4, THERE)];
  const at = { location: 'Perimeter - Lab', copy_location: 'Jita IV - Copies' };
  const [job, next] = plan([invent(at), invent(at)], { blueprints }).jobs;
  assert.deepEqual([job.copies.here, job.copies.there, job.copies.toCopy, job.copies.moving], [3, 4, 3, 7]);
  assert.deepEqual([job.original.there, readyToMove(job, blueprints)], [true, 4]);
  assert.equal(next.copies.toCopy, 10); // the first one uses them
  assert.deepEqual(copiesThere(next, blueprints), [{ location: HERE, copies: 1, runs: 3 }, { location: THERE, copies: 1, runs: 4 }]); // but they still lie there
  const lying = (more) => copiesThere(plan([invent(more)], { blueprints }).jobs[0], blueprints).map((c) => c.location);
  assert.deepEqual([lying({ location: 'Perimeter - Lab' }), lying({ location: 'Nowhere' }), lying({})], [[HERE], [], [HERE, THERE]]);
  // Without a place of its own, copying is done where it is invented
  const [one] = plan([invent({ location: 'Perimeter - Lab' })], { blueprints }).jobs;
  assert.deepEqual([one.copies.toCopy, one.copies.moving, one.copies.elsewhere, one.original.there], [7, 0, 4, false]);
  // What is being copied now will be there
  assert.equal(plan([invent()], { blueprints, copying: [{ typeId: RIFTER_BP, location: HERE, runs: 2 }] }).jobs[0].copies.toCopy, 1);
});

test('each place has its own cost index', () => {
  const indices = new Map([['30000142:copying', 0.1], ['30000142:invention', 0.1], ['30000144:copying', 0.01], ['30000144:invention', 0.01]]);
  const fees = (more) => { const [{ costs, facilities }] = plan([invent(more)], { blueprints: [print(RIFTER_BP)], indices }).jobs; return [costs.invention, costs.copying, facilities.invention.system, facilities.copying.system]; };
  const lab = fees({ location: 'Perimeter - Lab' }), both = fees({ location: 'Perimeter - Lab', copy_location: 'Jita IV - Copies' });
  assert.deepEqual([lab[2], lab[3], both[2], both[3]], ['Perimeter', 'Perimeter', 'Perimeter', 'Jita']);
  assert.equal(lab[0], both[0]);
  assert.ok(both[1] > lab[1]);
});

test('a missing blueprint is a step of its own', () => {
  const [job] = plan([invent()]).jobs;
  assert.deepEqual(job.lacking.map((l) => [l.step, l.name, l.source]), [['blueprint', 'Rifter Blueprint', 'market']]);
  // Enough copies make the original needless
  const [covered] = plan([invent()], { blueprints: [print(RIFTER_BP, 10)] }).jobs;
  assert.deepEqual([covered.lacking, covered.copies.toCopy, covered.costs.copying], [[], 0, 0]);
});

test('the two queues never count the same item twice', () => {
  const blueprints = [print(RIFTER_BP)], stock = [[CORE_A, 25]];
  // The build job has to invent its blueprint, which takes the same datacores
  const both = (builds, inventions = [invent()]) => { const p = plan(inventions, { blueprints, stock, builds }); return [bought(p.jobs[0], CORE_A), p.built[0].buying.find((b) => b.typeId === CORE_A).held]; };
  assert.deepEqual(both([build()]), [[20, 0], 5]);
  const takes = plan([], { blueprints, stock, builds: [build()] }).built[0].buying.find((b) => b.typeId === CORE_A).needed;
  // What was bought for a build stays with it
  assert.deepEqual(both([build({ done: ['buy'] })]), [[Math.min(20, 25 - takes), Math.max(0, takes - 5)], takes]);
  // Done, or not to use what they have
  assert.deepEqual(both([build()], [invent({ done: ['invent'] })]), [[0, 20], takes]);
  assert.deepEqual(both([build()], [invent({ use_stock: 0 })]), [[0, 20], takes]);
  assert.deepEqual(both([build()], [invent({ use_stock: 0, done: ['buy'] })]), [[0, 20], 5]);

  // Copies too: those to invent from can't be built with, and one queued to build with isn't there to invent from
  const copy = print(RIFTER_BP, 10), rifter = build({ blueprint_id: RIFTER_BP, item_id: copy.item_id, me: 0, te: 0, copy_runs: 10 });
  assert.equal(plan([invent()], { blueprints: [copy], builds: [rifter] }).jobs[0].copies.here, 0);
  const wolf = print(WOLF_BP, 1), withRifter = () => build({ item_id: wolf.item_id, me: 2, te: 0, copy_runs: 1, choices: { 587: 'build' } });
  const hull = (inventions) => plan(inventions, { blueprints: [copy, wolf], builds: [withRifter()] }).built[0].makes.find((m) => m.typeId === 587).blueprint;
  assert.deepEqual([hull([]), hull([invent()])], [true, false]);
});

test('materials bought for one invention stay with it, and more to buy is noticed', () => {
  const stock = [[CORE_A, 20]];
  const [first, second] = plan([invent(), invent({ done: ['buy'] })], { stock }).jobs;
  assert.deepEqual([bought(first, CORE_A), bought(second, CORE_A)], [[0, 20], [20, 0]]);
  const id = 5000, job = (runs) => plan([invent({ id, runs, done: ['buy'] })], { stock }).jobs;
  assert.equal(needMore(job(10), job(11)).length, 1);
  assert.equal(needMore(job(10), job(9)).length, 0);
  assert.deepEqual(shoppingList(plan([invent(), invent()], { stock }).jobs, buyer).map((i) => [i.typeId, i.buy]), [[CORE_B, 40], [CORE_A, 20]]);
});

test('the last step checks the datacores and copies that lie where it is invented', () => {
  const blueprints = [print(RIFTER_BP, 4), print(RIFTER_BP, 8, THERE)];
  const { jobs } = plan([invent({ location: 'Perimeter - Lab', runs: 5 })], { blueprints, stock: [[CORE_A, 10]] });
  const stacks = [{ owner: 'char:1', type_id: CORE_A, location: HERE, quantity: 10 }];
  const check = withCopies(jobs[0], stepChecks(data, jobs, stacks).get(jobs[0].build), jobs, blueprints);
  assert.deepEqual([check.ready, check.materials.map((m) => [m.typeId, m.needed, m.there])], [1, [[RIFTER_BP, 5, 4], [CORE_A, 10, 10], [CORE_B, 10, 0]]]);
  assert.deepEqual(check.materials.map((m) => m.elsewhere.map((e) => [e.location, e.units])), [[[THERE, 8]], [], []]);
});

test('jobs are added from a blueprint, and refuse what is impossible', () => {
  db.exec("INSERT INTO users (id, created_at, settings) VALUES (7, 0, '{}'), (8, 0, '{}')");
  const original = print(RIFTER_BP), copy = print(RIFTER_BP, 6, THERE), holdings = { blueprints: [original, copy], assets: [] };
  const add = (what, defaults = { invent: null, copy: null }) => addInvention(db, data, 7, holdings, { blueprintId: WOLF_BP, ...what }, { places: PLACES, defaults, now: 0 });
  assert.deepEqual(add({}), { name: 'Wolf Blueprint', runs: 4 }); // a success takes 3.3 attempts
  assert.equal(add({ itemId: copy.item_id }, { invent: 'My Lab', copy: 'My Copies' }).runs, 6);
  assert.deepEqual(queuedInventions(db, 7).map((j) => [j.source_id, j.location, j.copy_location]), [[RIFTER_BP, 'Perimeter - Lab', null], [RIFTER_BP, 'My Lab', 'My Copies']]);
  for (const wrong of [{ itemId: 999_999 }, { blueprintId: RIFTER_BP }, { sourceId: 34 }, { blueprintId: '1' }]) assert.throws(() => add(wrong), { name: 'Error' });

  const [{ id }] = queuedInventions(db, 7), change = (what, user = 7) => changeInvention(db, data, user, id, PLACES, what);
  for (const wrong of [{ runs: 0 }, { runs: 1.5 }, { decryptor: 5 }, { sourceId: 34 }, { step: 'build' }, { shipping: 'lots' }]) assert.throws(() => change(wrong));
  assert.throws(() => change({ runs: 2 }, 8));
  change({ runs: 12, decryptor: SYMMETRY, location: '', copyLocation: 'jita', shipping: '5m', useStock: false, step: 'copy', isDone: true });
  const [job] = queuedInventions(db, 7);
  assert.deepEqual([job.runs, job.decryptor, job.location, job.copy_location, job.shipping, job.use_stock, job.done], [12, SYMMETRY, null, 'Jita IV - Copies', 5e6, 0, ['copy']]);
  change({ step: 'invent', isDone: true });
  assert.equal(unfinishedInventions(db, 7), 1);
});
