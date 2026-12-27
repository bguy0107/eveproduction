import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { createOrderBook, JITA_4_4, loadMarket } from '../src/market.js';
import { SAMPLE, seedSampleMarket } from '../src/demo.js';
import { createCalculator, materialQuantity, readSettings } from '../src/costs.js';
import { bestBlueprints } from '../src/inventory.js';

const db = openDb(':memory:');
seedSampleMarket(db);
const data = loadStaticData(db);
const market = loadMarket(db);
const RIFTER = 587, WOLF = 11371, WOLF_BP = 11372, PLATE = 11545;
const priceOf = Object.fromEntries(SAMPLE.prices.map(([id, sell]) => [id, sell]));
const near = (a, b) => assert.ok(Math.abs(a - b) < Math.max(1e-6 * Math.abs(b), 1e-6), `${a} is not ${b}`);
const evaluate = (typeId, settings = {}, owned) =>
  createCalculator(data, market, readSettings(settings), owned).evaluate(data.recipeByProduct.get(typeId));

test('material quantities round per job, with at least one per run', () => {
  assert.equal(materialQuantity(100, 1, 10), 90);
  assert.equal(materialQuantity(1, 100, 10), 100);
  assert.equal(materialQuantity(15, 10, 10), 135);
  assert.equal(materialQuantity(3, 1, 10), 3);
  // 0.9 × 0.99 leaves floating point dust that must not add an extra unit
  assert.equal(materialQuantity(1000, 1, 10, 0.99), 891);
});

test('a Tech I ship costs its materials plus the job fee', () => {
  const r = evaluate(RIFTER, { runs: 1 });
  const base = [[34, 32000], [35, 6000], [36, 2500], [37, 500]];
  const materials = base.reduce((s, [id, q]) => s + q * 0.9 * priceOf[id], 0);
  const eiv = base.reduce((s, [id, q]) => s + q * priceOf[id] * 0.95, 0);
  near(r.materialTotal, materials);
  near(r.jobFee, eiv * (0.045 + 0.0025 + 0.04));
  near(r.buildCost, materials + r.jobFee);
  near(r.profit, 720_000 * (1 - 0.04875) - r.buildCost);
});

test('structure bonus lowers the index part of the fee, not the taxes', () => {
  const npc = evaluate(RIFTER, { runs: 1 });
  const sotiyo = evaluate(RIFTER, { runs: 1, structure: 'sotiyo' });
  near(sotiyo.jobFee / npc.jobFee, (0.045 * 0.95 + 0.0425) / (0.045 + 0.0425));
  assert.equal(sotiyo.materials[0].quantity, Math.ceil(32000 * 0.9 * 0.99));
});

test('Tech II includes invention, averaged over failures', () => {
  const r = evaluate(WOLF);
  assert.equal(r.me, 2);
  assert.equal(r.runs, 1);
  near(r.blueprint.chance, 0.3 * (1 + 4 / 40 + 8 / 30));
  assert.ok(r.blueprint.perCopy > (2 * 95_000 + 2 * 78_000) / r.blueprint.chance);
  const without = evaluate(WOLF, { includeInvention: false });
  near(r.total - without.total, r.blueprint.perCopy);
  const original = evaluate(WOLF, {}, new Map([[WOLF_BP, { me: 5, te: 0, runs: -1, original: true }]]));
  assert.equal(original.blueprint.perRun, 0);
});

test('building components only replaces buying when it is cheaper', () => {
  const bought = evaluate(WOLF).materials.find((m) => m.typeId === PLATE);
  assert.equal(bought.each, 42_000);
  const built = evaluate(WOLF, { buildComponents: true }).materials.find((m) => m.typeId === PLATE);
  assert.ok(built.build && built.each < 42_000);
  const mineral = evaluate(WOLF, { buildComponents: true }).materials.find((m) => m.typeId === 36);
  assert.equal(mineral.build, false);
});

test('a missing material price gives no build cost instead of a low one', () => {
  const prices = new Map(market.prices);
  prices.delete(36);
  const r = createCalculator(data, { ...market, prices }, readSettings()).evaluate(data.recipeByProduct.get(RIFTER));
  assert.equal(r.buildCost, null);
  assert.equal(r.profit, null);
  assert.deepEqual(r.missing, [36]);
});

test('an item nobody sells in Jita uses the EVE-wide average, marked as an estimate', () => {
  const prices = new Map(market.prices).set(RIFTER, { sell: null, buy: 5 });
  const averages = new Map([[RIFTER, 700_000]]);
  const r = createCalculator(data, { ...market, prices, averages }, readSettings()).evaluate(data.recipeByProduct.get(RIFTER));
  assert.equal(r.jita, 700_000);
  assert.equal(r.estimate, true);
  assert.equal(evaluate(RIFTER).estimate, false);
});

test('recipes that need each other do not loop forever', () => {
  const recipe = (blueprintId, productId, typeID) =>
    ({ blueprintId, kind: 'manufacturing', productId, productQuantity: 1, maxRuns: 1, materials: [{ typeID, quantity: 1 }] });
  const a = recipe(1, 10, 11), b = recipe(2, 11, 10);
  const loop = { types: new Map([[1, { marketGroupId: 1 }], [2, { marketGroupId: 1 }]]), systems: new Map(),
    inventions: new Map(), recipes: new Map([[1, a], [2, b]]), recipeByProduct: new Map([[10, a], [11, b]]) };
  const m = { prices: new Map([[10, { sell: 5 }], [11, { sell: 7 }]]), adjusted: new Map(), averages: new Map(), indices: new Map() };
  const r = createCalculator(loop, m, readSettings({ buildComponents: true })).evaluate(a);
  assert.equal(r.materials[0].each, 5);
});

test('settings outside their range are refused', () => {
  assert.throws(() => readSettings({ defaultMe: 11 }), RangeError);
  assert.throws(() => readSettings({ runs: 1.5 }), RangeError);
  assert.throws(() => readSettings({ structure: 'constructor' }), RangeError);
  assert.throws(() => readSettings({ salesTax: null }), RangeError);
});

test('the order book only counts ordinary Jita 4-4 orders', () => {
  const { book, add } = createOrderBook();
  const order = (order_id, is_buy_order, price, extra) =>
    ({ order_id, is_buy_order, price, type_id: 34, location_id: JITA_4_4, volume_remain: 10, min_volume: 1, ...extra });
  add([order(1, false, 5), order(2, false, 4), order(3, false, 1, { location_id: 1 }),
    order(4, true, 3), order(5, true, 9, { min_volume: 1000 })]);
  add([order(1, false, 5)]);
  assert.deepEqual(book.get(34), { sell: 4, buy: 3, sellVolume: 20, buyVolume: 10 });
});

test('an original beats a copy, then the best ME wins', () => {
  const best = bestBlueprints([
    { type_id: 1, runs: 10, me: 10, te: 0 }, { type_id: 1, runs: -1, me: 5, te: 0 }, { type_id: 1, runs: -1, me: 8, te: 0 },
  ]);
  assert.deepEqual(best.get(1), { me: 8, te: 0, runs: -1, original: true });
});
