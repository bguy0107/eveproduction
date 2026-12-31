import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { loadMarket } from '../src/market.js';
import { seedSampleMarket } from '../src/demo.js';
import { createCalculator, readSettings } from '../src/costs.js';
import { bestBlueprints } from '../src/inventory.js';
import { copyStock, inventionJobs, techTwoCopies } from '../src/invention.js';

const db = openDb(':memory:');
seedSampleMarket(db);
const data = loadStaticData(db);
const market = loadMarket(db);
const RIFTER_BP = 691, WOLF = 11371, WOLF_BP = 11372, PLATE_BP = 17322;
const near = (a, b) => assert.ok(Math.abs(a - b) < Math.max(1e-6 * Math.abs(b), 1e-6), `${a} is not ${b}`);
const print = (type_id, runs, me = 0) => ({ type_id, runs, me, te: 0, quantity: runs === -1 ? -1 : -2 });

function jobs(blueprints, { settings = {}, prices = market, traded = new Map(), usualPrices = new Map() } = {}) {
  const s = readSettings(settings);
  const calculator = createCalculator(data, prices, s, bestBlueprints(blueprints));
  return { rows: inventionJobs(data, calculator, s, blueprints, { traded, usualPrices }), calculator };
}

test('Tech II copies are free to use, while inventing counts its cost', () => {
  const { rows, calculator } = jobs([print(RIFTER_BP, -1, 10), print(WOLF_BP, 1, 2)]);
  const [build, invent] = rows;
  assert.deepEqual(rows.map((r) => [r.job, r.typeId]), [['build', WOLF], ['invent', WOLF]]);
  assert.equal(build.copyCost, undefined);
  assert.equal(invent.source, 'Rifter Blueprint');
  // Same ME and runs, so inventing is all the difference
  near(invent.buildCost - build.buildCost, invent.copyCost);
  near(build.profit - invent.profit, invent.copyCost);
  near(invent.buildCost, calculator.evaluate(data.recipes.get(WOLF_BP)).buildCost);
  near(invent.chance, 0.3 * (1 + 4 / 40 + 8 / 30));
});

test('inventing does not borrow the ME of a copy someone has, and counts with invention turned off', () => {
  const { rows: [build, invent] } = jobs([print(RIFTER_BP, -1), print(WOLF_BP, 1, 7)], { settings: { includeInvention: false } });
  assert.equal(build.me, 7);
  assert.equal(invent.me, 2);
  assert.ok(invent.copyCost > 0);
});

test('only Tech II blueprints and Tech I originals that lead to one are listed', () => {
  assert.deepEqual(jobs([print(RIFTER_BP, 10), print(PLATE_BP, -1)]).rows, []);
});

test('blueprints with the same ME share a row, and the biggest copy sets the size of a job', () => {
  const { rows } = jobs([print(WOLF_BP, 4, 2), print(WOLF_BP, 9, 2), print(WOLF_BP, 3, 5), print(WOLF_BP, -1, 2)],
    { settings: { runs: 6 } });
  assert.deepEqual(rows.map((r) => [r.original, r.me, r.prints, r.runsLeft, r.runs]),
    [[false, 2, 2, 13, 9], [false, 5, 1, 3, 3], [true, 2, 1, null, 6]]);
  for (const r of rows) near(r.jobProfit, r.profit * r.units);
});

test('a missing datacore price gives no profit instead of free invention', () => {
  const prices = new Map(market.prices);
  prices.delete(20172);
  const [invent] = jobs([print(RIFTER_BP, -1)], { prices: { ...market, prices } }).rows;
  assert.deepEqual([invent.buildCost, invent.profit, invent.jobProfit, invent.copyCost], [null, null, null, null]);
});

test('profits count with the usual price when Jita asks far more', () => {
  const [normal] = jobs([print(WOLF_BP, 1, 2)]).rows;
  const [row] = jobs([print(WOLF_BP, 1, 2)], { usualPrices: new Map([[WOLF, 20e6]]), traded: new Map([[WOLF, { dailyVolume: 3 }]]) }).rows;
  assert.equal(row.usualPrice, 20e6);
  assert.equal(row.dailyVolume, 3);
  assert.ok(row.jobProfit < normal.jobProfit);
});

test('the decryptor that makes an item cheapest is picked, and its price and effects count', () => {
  const withPrices = (list) => ({ ...market, prices: new Map([...market.prices, ...list.map(([id, sell]) => [id, { sell, buy: sell }])]) });
  const invent = (list) => jobs([print(RIFTER_BP, -1)], { prices: withPrices(list) }).rows[0];
  const none = invent([]);
  assert.equal(none.decryptor, null);
  assert.equal(none.ways.length, 1); // decryptors without a price can't be compared

  const parity = invent([[34204, 1000]]);
  assert.deepEqual([parity.decryptor, parity.runs, parity.units, parity.me], ['Parity', 4, 4, 3]);
  near(parity.chance, none.chance * 1.5);
  near(parity.copyCost, (none.copyCost * none.chance + 1000) / parity.chance);
  near(parity.jobProfit, parity.profit * 4);
  assert.deepEqual(parity.ways.map((w) => w.decryptor), ['Parity', null]);

  const dear = invent([[34204, 1e9]]);
  assert.equal(dear.decryptor, null);
  assert.deepEqual(dear.ways.map((w) => w.decryptor), [null, 'Parity']);
});

test('a decryptor never makes the chance more than certain', () => {
  const inventions = new Map([[WOLF_BP, data.inventions.get(WOLF_BP).map((o) => ({ ...o, probability: 0.9 }))]]);
  const s = readSettings();
  const prices = { ...market, prices: new Map(market.prices).set(34202, { sell: 1, buy: 1 }) };
  const source = { ...data, inventions };
  const [row] = inventionJobs(source, createCalculator(source, prices, s), s, [print(RIFTER_BP, -1)], { traded: new Map(), usualPrices: new Map() });
  assert.ok(row.ways.every((w) => w.chance === 1));
});

test('the chance follows the real skills of a character, and construction skills only have to be there', () => {
  const [option] = data.inventions.get(WOLF_BP);
  const skills = [{ id: 1, name: 'Minmatar Encryption Methods', level: 1, perLevel: 1 / 40 }, { id: 2, name: 'Mechanical Engineering', level: 1, perLevel: 1 / 30 },
    { id: 3, name: 'Minmatar Starship Engineering', level: 1, perLevel: 1 / 30 }, { id: 4, name: 'Capital Ship Construction', level: 1, perLevel: 0 }];
  const source = { ...data, inventions: new Map([[WOLF_BP, [{ ...option, skills }]]]) };
  const invent = (skillLevels) => {
    const s = { ...readSettings({ inventionSkill: 2 }), skillLevels };
    return inventionJobs(source, createCalculator(source, market, s), s, [print(RIFTER_BP, -1)], { traded: new Map(), usualPrices: new Map() })[0];
  };
  const real = invent({ 1: 5, 2: 3, 3: 1 });
  near(real.chance, 0.3 * (1 + 5 / 40 + 4 / 30));
  assert.deepEqual(real.skills.map((x) => [x.has, x.missing]), [[5, false], [3, false], [1, false], [0, true]]);
  const assumed = invent(undefined);
  near(assumed.chance, 0.3 * (1 + 2 / 40 + 4 / 30));
  assert.equal(assumed.skills, null);
  assert.ok(real.copyCost < assumed.copyCost);
});

test('the stock of Tech II copies earns what each copy makes as a job of its own', () => {
  const list = [print(RIFTER_BP, 10), print(WOLF_BP, -1, 2), print(WOLF_BP, 1, 2), print(WOLF_BP, 7, 2), print(WOLF_BP, 3, 5)].map((b, i) => ({ ...b, item_id: i, owner: 'char:1', location: 1, container_id: null }));
  const copies = techTwoCopies(data, list);
  assert.deepEqual(copies.map((b) => b.item_id), [2, 3, 4]); // no Tech I and no originals
  const calculator = createCalculator(data, market, readSettings(), bestBlueprints(list));
  const none = { traded: new Map(), usualPrices: new Map() };
  const stock = copyStock(data, calculator, copies, none);
  assert.deepEqual([...stock].map(([id, r]) => [id, r.typeId, r.units]), [[2, WOLF, 8], [4, WOLF, 3]]);
  const job = (me, runs) => { const r = calculator.evaluateWith(data.recipes.get(WOLF_BP), { me, ready: true }, runs); return r.profit * r.units; };
  near(stock.get(2).totalProfit, job(2, 1) + job(2, 7));
  near(stock.get(4).totalProfit, job(5, 3));

  const prices = new Map(market.prices);
  prices.delete(11545); // a material nobody sells
  const [[, row]] = copyStock(data, createCalculator(data, { ...market, prices }, readSettings()), copies, none);
  assert.deepEqual([row.buildCost, row.profit, row.totalProfit], [null, null, null]);
});

test('originals to buy are only listed on request, with their price', () => {
  const s = readSettings();
  const list = (blueprints, toBuy) => inventionJobs(data, createCalculator(data, market, s), s, blueprints, { traded: new Map(), usualPrices: new Map() }, toBuy);
  const none = new Set();
  assert.deepEqual(list([]), []);
  const [row] = list([], { originals: none, unsold: none });
  assert.deepEqual([row.job, row.typeId, row.source, row.buyOriginal, row.originalPrice], ['invent', WOLF, 'Rifter Blueprint', true, 2_800_000]);
  // The figures are the same as for someone who has it, who isn't told to buy it
  const [own] = list([print(RIFTER_BP, -1)], { originals: new Set([RIFTER_BP]), unsold: none });
  near(row.jobProfit, own.jobProfit);
  assert.deepEqual([own.buyOriginal, own.originalPrice], [false, null]);
  assert.deepEqual(list([], { originals: new Set([RIFTER_BP]), unsold: none }), []); // another of their characters has it
  assert.deepEqual(list([], { originals: none, unsold: new Set([RIFTER_BP]) }), []); // nobody sells it
});

test('an invention says which of the blueprints it needs are there', () => {
  const needs = (blueprints, buildComponents, usable) => {
    const s = readSettings({ buildComponents });
    // Nobody sells the parts, so building them is the only way
    const parts = data.recipes.get(WOLF_BP).materials.map((m) => m.typeID).filter((id) => data.recipeByProduct.has(id));
    assert.ok(parts.length);
    const prices = { ...market, prices: new Map([...market.prices].filter(([id]) => !parts.includes(id))) };
    return inventionJobs(data, createCalculator(data, prices, s, bestBlueprints(blueprints)), s, blueprints, { traded: new Map(), usualPrices: new Map() }, null, usable)[0].needs;
  };
  const rifter = print(RIFTER_BP, -1);
  assert.deepEqual(needs([rifter], false), [{ name: 'Rifter Blueprint', have: true }]); // parts are bought
  const some = needs([rifter], true);
  assert.deepEqual(some.filter((n) => n.name === 'Rifter Blueprint'), [{ name: 'Rifter Blueprint', have: true }]); // once, though it also builds the hull
  assert.ok(some.some((n) => n.name === 'Sample Armor Plate Blueprint' && !n.have));
  assert.ok(needs([rifter], true, new Set(data.recipes.keys())).every((n) => n.have)); // another of their characters has the rest
});
