import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { createOrderBook, JITA_4_4, loadMarket } from '../src/market.js';
import { SAMPLE, seedSampleMarket } from '../src/demo.js';
import { createCalculator, materialQuantity, readSettings } from '../src/costs.js';
import { bestBlueprints, blueprintRows, itemRows } from '../src/inventory.js';
import { updateBlueprintSales } from '../src/blueprint-sales.js';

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

test('materials bought with own orders cost the broker fee too', () => {
  const buy = (brokerFee) => evaluate(WOLF, { materialPrice: 'buy', brokerFee });
  near(buy(2).materialTotal, buy(0).materialTotal * 1.02);
  near(buy(2).materials.find((m) => m.typeId === PLATE).each, 38_000 * 1.02);
  near(buy(2).blueprint.perCopy - buy(0).blueprint.perCopy, (2 * 88_000 + 2 * 71_000) * 0.02 / buy(0).blueprint.chance);
  near(evaluate(WOLF, { brokerFee: 2 }).materialTotal, evaluate(WOLF, { brokerFee: 0 }).materialTotal);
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

test('only blueprints that can be had count as buildable', () => {
  const RIFTER_BP = 691;
  const as = (materials, { unsold = [], copies, owned, settings = {} } = {}, productId = RIFTER) => {
    const recipe = { ...data.recipeByProduct.get(productId), ...(materials && { materials }) };
    return createCalculator(data, { ...market, unsold: new Set(unsold), copies }, readSettings(settings), owned).evaluate(recipe).blueprint;
  };
  const own = new Map([[RIFTER_BP, { me: 0, te: 0, runs: 1, original: false }]]);
  const praxis = [{ typeID: 34, quantity: 1 }];
  assert.equal(as(null).source, 'market');
  assert.deepEqual(as(null, { unsold: [RIFTER_BP] }), { perRun: 0, source: 'unknown', unknown: true });
  assert.equal(as(praxis, { unsold: [RIFTER_BP] }).source, 'none');
  assert.equal(as([{ typeID: RIFTER, quantity: 1 }], { unsold: [RIFTER_BP] }).source, 'none');
  assert.equal(as([{ typeID: PLATE, quantity: 1 }], { unsold: [RIFTER_BP] }).source, 'unknown'); // a faction upgrade of another item
  assert.equal(as(praxis).source, 'market'); // shuttles are one mineral too, and are sold
  assert.equal(as(praxis, { unsold: [RIFTER_BP], owned: own }).source, 'owned');
  // The cheapest contract stands in for blueprints that only come as copies, and for no others
  const copies = new Map([[RIFTER_BP, { perRun: 50, me: 3 }], [11372, { perRun: 70, me: 1 }]]);
  assert.deepEqual(as(null, { unsold: [RIFTER_BP], copies }), { perRun: 50, me: 3, source: 'contract' });
  assert.equal(as(null, { copies }).source, 'market');
  assert.equal(as(praxis, { unsold: [RIFTER_BP], copies }).source, 'none');
  assert.equal(as(null, { unsold: [RIFTER_BP], copies, owned: own }).source, 'owned');
  assert.equal(as(null, { copies }, WOLF).source, 'invention');
  assert.equal(as(null, { unsold: [RIFTER_BP], copies }, WOLF).perRun, 70);
  const recipe = data.recipeByProduct.get(RIFTER);
  const at = (me, perRun) => createCalculator(data, { ...market, unsold: new Set([RIFTER_BP]), copies: new Map([[RIFTER_BP, { perRun, me }]]) }, readSettings()).evaluate(recipe);
  assert.equal(at(3, 50).me, 3);
  near(at(3, 50).total - at(3, 0).total, 50 * at(3, 50).runs);
  // Invented from a copy that isn't sold either, unless you have it
  assert.equal(as(null, { unsold: [RIFTER_BP] }, WOLF).source, 'unknown');
  assert.equal(as(null, { unsold: [RIFTER_BP], owned: own }, WOLF).source, 'invention');
});

test('an item with a stand-in recipe is listed as unbuildable, with its price', () => {
  const recipes = new Map([[RIFTER, { ...data.recipeByProduct.get(RIFTER), materials: [{ typeID: 34, quantity: 1 }] }]]);
  const calculator = createCalculator({ ...data, recipeByProduct: recipes }, { ...market, unsold: new Set([691]) }, readSettings());
  const [row] = itemRows({ ...data, recipeByProduct: recipes }, calculator, [{ type_id: RIFTER, location: 1, quantity: 2 }]);
  assert.equal(row.kind, null);
  assert.equal(row.jita, 720_000);
  assert.equal(row.buildCost, undefined);
});

test('blueprints count as sold when any region sells them, and are looked up once a week', async () => {
  const mine = openDb(':memory:');
  seedSampleMarket(mine);
  const asked = [];
  const esi = { request: async (path) => { asked.push(path); return { data: /10000043.*type_id=17322$/.test(path) ? [{}] : [] }; } };
  mine.prepare('INSERT INTO prices VALUES (46166, 5, NULL, 1, 0)').run(); // for sale in Jita, so no need to ask
  const week = 7 * 24 * 3600_000, now = 10 * week;
  assert.equal(await updateBlueprintSales(mine, esi, data, now), 3);
  assert.deepEqual([...loadMarket(mine).unsold], [691]);
  assert.ok(!asked.some((p) => /46166|11372/.test(p)));
  asked.length = 0;
  assert.equal(await updateBlueprintSales(mine, esi, data, now + week - 1), 0);
  assert.equal(asked.length, 0);
  assert.equal(await updateBlueprintSales(mine, esi, data, now + week), 3);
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

test('everything that can be built is listed, with owned blueprints first in line for their item', () => {
  const recipes = new Map(data.recipeByProduct);
  const gift = 36;                     // a stand-in recipe nobody sells
  recipes.set(gift, { ...recipes.get(RIFTER), blueprintId: 999, productId: gift, materials: [{ typeID: 34, quantity: 1 }] });
  const all = { ...data, recipeByProduct: recipes };
  const list = (extra = {}, settings = {}, more = {}) => {
    const owned = new Map([[691, { me: 10, te: 20, runs: -1, original: true }]]);
    const calculator = createCalculator(all, { ...market, ...extra }, readSettings(settings), owned);
    const rows = blueprintRows(all, calculator, owned, [{ type_id: 34, quantity: 1e9 }],
      [{ type_id: 691, runs: -1, quantity: -1 }], more);
    return new Map(rows.map((r) => [r.typeId, r]));
  };
  const rows = list();
  assert.deepEqual([...rows.keys()].sort((a, b) => a - b), [RIFTER, WOLF, PLATE, 16670].sort((a, b) => a - b));
  assert.equal(rows.get(RIFTER).owned, true);
  assert.equal(rows.get(RIFTER).buildableRuns, 0);
  assert.equal(rows.get(PLATE).owned, false);
  assert.equal(rows.get(PLATE).buildableRuns, null);
  assert.equal(rows.get(PLATE).me, 10);
  assert.equal(rows.get(WOLF).me, 2);
  assert.equal(rows.get(WOLF).blueprintSource, 'invention');
  // A copy that isn't sold as an original can't be researched
  const plate = list({ unsold: new Set([17322]) }).get(PLATE);
  assert.equal(plate.blueprintSource, 'unknown');
  assert.equal(plate.me, 0);
  // A lone absurd sell order doesn't make a profit, but says nothing about buy orders
  const usualPrices = new Map([[RIFTER, 1000]]);
  const odd = list({}, {}, { usualPrices }).get(RIFTER);
  assert.equal(odd.usualPrice, 1000);
  near(odd.profit, 1000 * (1 - 0.04875) - odd.buildCost);
  assert.equal(list({}, { productPrice: 'buy' }, { usualPrices }).get(RIFTER).usualPrice, null);
  // Slow sellers are left out, even with a blueprint. No figure only means that it hasn't loaded.
  const traded = new Map([[RIFTER, { dailyVolume: 0.9 }], [WOLF, { dailyVolume: 1 }], [PLATE, { dailyVolume: null }], [16670, { dailyVolume: 0 }]]);
  assert.deepEqual([...list({}, {}, { traded }).keys()].sort((a, b) => a - b), [WOLF, PLATE]);
});
