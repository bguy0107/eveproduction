import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { loadMarket } from '../src/market.js';
import { seedSampleMarket } from '../src/demo.js';
import { createCalculator, readSettings } from '../src/costs.js';
import { bestBlueprints } from '../src/inventory.js';
import { inventionJobs } from '../src/invention.js';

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
