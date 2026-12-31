import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { createOrderBook, JITA_4_4, loadMarket, saveIndustryData, savePrices } from '../src/market.js';
import { materialPricesAt, saveHubPrices } from '../src/hubs.js';
import { createSupply, sellSupply } from '../src/supply.js';
import { seedSampleMarket } from '../src/demo.js';
import { createCalculator, readSettings } from '../src/costs.js';
import { copyStock } from '../src/invention.js';
import { createStock, planQueue, shoppingList } from '../src/queue.js';
import { wishRows } from '../src/wishlist.js';

const HEK = 60005686;
const TRITANIUM = 34, MEXALLON = 36, RIFTER = 587, RIFTER_BP = 691, WOLF = 11371, WOLF_BP = 11372, PLATE = 11545, PLATE_BP = 17322, COMPOSITE = 16670, FORMULA = 46166, DATACORE = 20172;
const db = openDb(':memory:');
seedSampleMarket(db);
const data = loadStaticData(db), market = loadMarket(db);
const near = (a, b) => assert.ok(Math.abs(a - b) < Math.max(1e-6 * Math.abs(b), 1e-6), `${a} is not ${b}`);
const sum = (list, f) => list.reduce((total, x) => total + f(x), 0);
/** A market where only these units are for sale at the sample price of each item, and the rest is dearer. Others have no end. */
const withSteps = (rows) => ({ ...market, supply: createSupply(new Map(Object.entries(rows).map(([id, steps]) => [Number(id), steps]))) });
const calculate = (m, settings = {}, owned) => createCalculator(data, m, readSettings(settings), owned);
const recipe = (typeId) => data.recipeByProduct.get(typeId);

test('sell orders are kept with the prices of a station, with those at one price together', () => {
  const mine = openDb(':memory:');
  const order = (order_id, price, volume_remain, more) => ({ order_id, type_id: 34, location_id: JITA_4_4, price, volume_remain, min_volume: 1, is_buy_order: false, ...more });
  const { book, add } = createOrderBook(JITA_4_4, { steps: true });
  add([order(1, 6, 10), order(2, 5, 3), order(3, 6, 20), order(4, 4, 9, { is_buy_order: true }), order(5, 1, 9, { location_id: HEK }), order(6, 500, 1)]);
  add([order(2, 5, 3)]);
  savePrices(mine, book);
  assert.deepEqual(loadMarket(mine).supply.steps(34), [{ price: 5, units: 3 }, { price: 6, units: 30 }, { price: 500, units: 1 }]);
  assert.equal(loadMarket(mine).supply.steps(35), null);
  // One for more than 10 times what it trades for across EVE is left out
  saveIndustryData(mine, [{ type_id: 34, adjusted_price: 5, average_price: 5 }], [{ solar_system_id: 1, cost_indices: [] }]);
  assert.equal(loadMarket(mine).supply.steps(34).length, 2);
  saveHubPrices(mine, HEK, book);
  assert.equal(sellSupply(mine, HEK).steps(34).length, 3);
  savePrices(mine, new Map([[34, { sell: 7, buy: 1, sellVolume: 1, buyVolume: 1 }]]));
  assert.equal(loadMarket(mine).supply.steps(34), null); // never older than the prices
  assert.equal(sellSupply(mine, HEK).steps(34).length, 3);
});

test('an amount takes the cheapest orders first', () => {
  const supply = createSupply(new Map([[1, [5, 3, 6, 30, 9, 2]], [2, '[100,1,2000,5]']]), new Map([[2, 5]]));
  assert.deepEqual(supply.fill(1, 3), { total: 15, filled: 3, last: 5 });
  assert.deepEqual(supply.fill(1, 4), { total: 21, filled: 4, last: 6 });
  assert.deepEqual(supply.fill(1, 34), { total: 204, filled: 34, last: 9 });
  assert.deepEqual(supply.fill(1, 100), { total: 213, filled: 35, last: 9 });
  assert.deepEqual(supply.fill(2, 3), { total: 100, filled: 1, last: 100 }); // the cheapest stays, however dear
  assert.equal(supply.fill(3, 1), null);
});

test('a hub that runs out is topped up from Jita, and what is short there counts at the highest price', () => {
  const at = (hub, jita, settings) => calculate({ ...market, ...materialPricesAt(new Map([[34, { sell: 5, buy: 4 }]]), createSupply(new Map([[34, hub]])), { ...market, supply: createSupply(new Map([[34, jita], [35, [18, 1, 20, 9]]])) }, 'sell') }, settings);
  assert.deepEqual(at([5, 10], [4.2, 100]).supply(34, 10), { each: 5, atJita: 0, short: 0 });
  near(at([5, 10], [4.2, 100]).materialPrice(34, 30), (50 + 20 * 4.2) / 30);
  assert.equal(at([5, 10], [4.2, 100]).supply(34, 30).atJita, 20);
  const short = at([5, 10], [4.2, 15]).supply(34, 30);
  assert.deepEqual([short.atJita, short.short], [15, 5]);
  near(short.each, (50 + 15 * 4.2 + 5 * 5) / 30);
  // Nobody sells Pyerite at the hub at all
  assert.deepEqual(at([5, 10], [4.2, 1]).supply(35, 5), { each: (18 + 4 * 20) / 5, atJita: 5, short: 0 });
  // An own buy order is filled at one price
  assert.deepEqual(calculate(withSteps({ 34: [4.2, 1, 9, 100] }), { materialPrice: 'buy', brokerFee: 0 }).supply(34, 50), { each: 3.9, atJita: 0, short: 0 });
});

test('a build costs what all of its materials cost together, so more runs can cost more each', () => {
  const m = withSteps({ [TRITANIUM]: [4.2, 30_000, 5, 1e9] });
  const one = calculate(m, { runs: 1 }).evaluate(recipe(RIFTER)), ten = calculate(m, { runs: 10 }).evaluate(recipe(RIFTER));
  near(one.materials.find((x) => x.typeId === TRITANIUM).total, 28_800 * 4.2);
  near(ten.materials.find((x) => x.typeId === TRITANIUM).total, 30_000 * 4.2 + 258_000 * 5);
  assert.ok(ten.buildCost > one.buildCost);
  near(ten.materialTotal, sum(ten.materials, (x) => x.total));
  assert.deepEqual([ten.borrowed, ten.short], [[], []]);
  assert.deepEqual(calculate(withSteps({ [TRITANIUM]: [4.2, 30_000] })).evaluate(recipe(RIFTER)).short, [TRITANIUM]);
});

test('two parts can’t both count on the same cheap orders', () => {
  // The Wolf takes Mexallon itself, and so does the Rifter that goes into it.
  const own = new Map([[RIFTER_BP, { me: 0, te: 0, runs: -1, original: true }], [WOLF_BP, { me: 0, te: 0, runs: -1, original: true }]]);
  const prices = new Map(market.prices).set(PLATE, { sell: 1, buy: 1 }); // else those are built from Mexallon too
  const { materials } = calculate({ ...withSteps({ [MEXALLON]: [75, 5000, 80, 1e9] }), prices }, { runs: 1, buildComponents: true }, own).evaluate(recipe(WOLF));
  const rifter = materials.find((x) => x.typeId === RIFTER), mexallon = materials.find((x) => x.typeId === MEXALLON);
  const plain = calculate({ ...market, prices }, { runs: 1, buildComponents: true }, own).evaluate(recipe(WOLF)).materials.find((x) => x.typeId === RIFTER);
  assert.ok(rifter.build && !mexallon.build);
  near(mexallon.each, (5000 * 75 + 2500 * 80) / 7500);
  near(rifter.each - plain.each, 2500 * (mexallon.each - 75));
});

test('invention pays for the datacores of every attempt it takes', () => {
  const m = withSteps({ [DATACORE]: [95_000, 2, 200_000, 1e6] });
  const { blueprint } = calculate(m).evaluate(recipe(WOLF));
  const usual = calculate(market).evaluate(recipe(WOLF)).blueprint;
  const needed = 2 * Math.ceil(1 / blueprint.chance), each = (2 * 95_000 + (needed - 2) * 200_000) / needed;
  near(blueprint.perCopy - usual.perCopy, 2 * (each - 95_000) / blueprint.chance);
  assert.equal(blueprint.uses, undefined);
});

test('the Build Queue prices whole jobs, and the shopping list prices all of them together', () => {
  const m = withSteps({ [TRITANIUM]: [4.2, 30_000, 5, 1e9] });
  const prints = [RIFTER_BP].map((type_id, i) => ({ item_id: i + 1, type_id, runs: -1, me: 10, te: 0, quantity: 1, location: 1 }));
  const queued = (id) => ({ id, blueprint_id: RIFTER_BP, item_id: 1, me: 10, te: 0, copy_runs: null, runs: 1, choices: {}, done: [], location: null, shipping: 0, use_stock: 1 });
  const plan = (jobs, held = 0) => {
    const stock = createStock();
    if (held) stock.add(TRITANIUM, 1, held);
    return planQueue(data, (more) => calculate(m, { buildComponents: false, ...more }), jobs, { stock, places: new Map(), everything: prints, usable: prints });
  };
  const jobs = plan([queued(1), queued(2)]), bought = (list) => list.find((b) => b.typeId === TRITANIUM);
  for (const j of jobs) near(bought(j.buying).total, 28_800 * 4.2);
  near(bought(shoppingList(jobs, calculate(m))).total, 30_000 * 4.2 + 27_600 * 5);
  // What someone has counts at what buying it as well would cost, so the job costs the same with it
  const big = { ...queued(1), runs: 2 }, [without] = plan([big]), [having] = plan([big], 20_000);
  near(having.total, without.total);
  near(bought(having.buying).total, 30_000 * 4.2 + 7600 * 5);
  near(bought(having.buying).heldCost, 20_000 * 5);
});

test('a part is made when there are too few cheap ones to buy', () => {
  const prints = [PLATE_BP, FORMULA].map((type_id, i) => ({ item_id: i + 1, type_id, runs: -1, me: 0, te: 0, quantity: 1, location: 1 }));
  const does = (m) => planQueue(data, (more) => calculate(m, { buildComponents: false, ...more }), [{ id: 1, blueprint_id: PLATE_BP, item_id: 1, me: 0, te: 0, copy_runs: null, runs: 200, choices: {}, done: [], location: null, shipping: 0, use_stock: 1 }],
    { stock: createStock(), places: new Map(), everything: prints, usable: prints })[0].parts.find((p) => p.typeId === COMPOSITE);
  const plenty = does({ ...market, prices: new Map(market.prices).set(COMPOSITE, { sell: 300, buy: 1 }) });
  const few = does({ ...withSteps({ [COMPOSITE]: [300, 100, 5000, 1e9] }), prices: new Map(market.prices).set(COMPOSITE, { sell: 300, buy: 1 }) });
  assert.deepEqual([plenty.does, few.does], ['buy', 'build']);
  near(few.buy, 100 * 300 + 7900 * 5000);
});

test('copies in one row and wishes count for everything they take', () => {
  const m = withSteps({ [PLATE]: [42_000, 60, 60_000, 1e6] }), calculator = calculate(m);
  const copies = [1, 2].map((item_id) => ({ item_id, type_id: WOLF_BP, runs: 1, me: 0, te: 0, owner: 'char:1', location: 1, container_id: null }));
  const cost = (list) => [...copyStock(data, calculator, list, { traded: new Map(), usualPrices: new Map() }).values()][0].buildCost;
  near(cost(copies) - cost(copies.slice(0, 1)), 60 * 9000);
  const [wish] = wishRows(data, calculator, market.averages, { assets: [], blueprints: [] }, [{ type_id: PLATE, quantity: 100, added_at: 1 }]);
  near(wish.total, 60 * 42_000 + 40 * 60_000);
  assert.equal(wish.short, 0);
});
