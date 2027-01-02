import { cheapestCopies } from './blueprint-copies.js';
import { setMeta, transaction } from './db.js';
import { JITA } from './stations.js';
import { reaching, saveNearBuys } from './reach.js';
import { saveSellOrders, sellSupply } from './supply.js';

export const THE_FORGE = JITA.regionId;
export const JITA_4_4 = JITA.id;

/** Collects the best prices at one station from pages of market orders. steps: also keeps every sell order, as [price, units] in asks.
 * reaches: from reaching(), to also collect the best buy orders from nearby in near: type -> price */
export function createOrderBook(stationId = JITA_4_4, { steps = false, reaches = () => false } = {}) {
  const seen = new Set();
  const book = new Map(), near = new Map();
  return {
    add(orders) {
      for (const o of orders) {
        // Orders for a large minimum amount don't set the price for ordinary sales.
        if (o.is_buy_order && o.min_volume > 1) continue;
        if (o.location_id !== stationId) {
          if (reaches(o)) near.set(o.type_id, Math.max(near.get(o.type_id) ?? 0, o.price));
          continue;
        }
        if (seen.has(o.order_id)) continue;
        seen.add(o.order_id);
        let row = book.get(o.type_id);
        if (!row) book.set(o.type_id, row = { sell: null, buy: null, sellVolume: 0, buyVolume: 0, ...(steps && { asks: [] }) });
        if (o.is_buy_order) {
          row.buy = Math.max(row.buy ?? 0, o.price);
          row.buyVolume += o.volume_remain;
        } else {
          row.sell = Math.min(row.sell ?? Infinity, o.price);
          row.sellVolume += o.volume_remain;
          if (steps) row.asks.push([o.price, o.volume_remain]);
        }
      }
    },
    book, near,
  };
}

export async function updateJitaPrices(db, esi, onPage = () => {}, onOrders = () => {}) {
  const { book, near, add } = createOrderBook(JITA_4_4, { steps: true, reaches: reaching(db, JITA.systemId) });
  await esi.eachPage(`/markets/${THE_FORGE}/orders?order_type=all`, { concurrency: 10 }, (orders, pages) => {
    add(orders);
    onOrders(orders);
    onPage(pages);
  });
  if (!book.size) throw new Error('EVE returned no Jita orders, so the old prices were kept.');
  savePrices(db, book, { near });
  return book.size;
}

export function savePrices(db, book, { at = Date.now(), near } = {}) {
  transaction(db, () => {
    db.exec('DELETE FROM prices');
    const add = db.prepare('INSERT INTO prices VALUES (?, ?, ?, ?, ?)');
    for (const [id, r] of book) add.run(id, r.sell, r.buy, r.sellVolume, r.buyVolume);
    saveSellOrders(db, JITA_4_4, book);
    saveNearBuys(db, JITA_4_4, book, near);
    setMeta(db, 'prices_at', at);
  });
}

const TOP_ORDERS = 10;
// A few huge orders would hide the usual size, so the 3 largest are thrown out. With few orders that would leave too little.
// Orders this many times cheaper or dearer than the best one aren't meant to trade soon. Some ask for millions of units at 0.01 ISK.
const FAR_OFF = 2;
const largestToDrop = (count) => count >= 6 ? 3 : count >= 3 ? 1 : 0;

/** How big the best orders are: { average, orders: [{ units, counted }] }, best price first, without those far from the best price. The average leaves out the 3 largest, or only the largest when there are fewer than 6 orders. */
function usualSize(orders, better) {
  // At the same price, the older order goes first.
  const sorted = [...orders].sort((a, b) => better(a, b) || a.order_id - b.order_id);
  const near = (o) => Math.max(o.price, sorted[0].price) <= FAR_OFF * Math.min(o.price, sorted[0].price);
  const top = sorted.filter(near).slice(0, TOP_ORDERS).map((o) => ({ units: o.volume_remain, counted: true }));
  for (const o of [...top].sort((a, b) => b.units - a.units).slice(0, largestToDrop(top.length))) o.counted = false;
  const counted = top.filter((o) => o.counted);
  return { average: counted.length ? counted.reduce((sum, o) => sum + o.units, 0) / counted.length : null, orders: top };
}

/**
 * How big the best orders for an item at a station are right now: the highest-priced buy orders as { average, orders }, and the lowest-priced sell orders as sell: { average, orders }
 * lowestSell: the lowest price it is for sale at there, and how many at that price: { price, units }, or null when nobody sells it
 * highestBuy: the same for the highest buy price
 * Buy orders count with those that reach the station from nearby, and without those for a large minimum amount, as in the prices.
 */
export async function topOrders(db, esi, typeId, station = JITA) {
  const { data } = await esi.all(`/markets/${station.regionId}/orders?order_type=all&type_id=${typeId}`);
  const selling = data.filter((o) => !o.is_buy_order && o.location_id === station.id);
  const reaches = reaching(db, station.systemId);
  const buying = data.filter((o) => o.is_buy_order && !(o.min_volume > 1) && (o.location_id === station.id || reaches(o)));
  const best = (orders, pick) => {
    if (!orders.length) return null;
    const price = orders.reduce((found, o) => pick(found, o.price), orders[0].price);
    return { price, units: orders.reduce((sum, o) => sum + (o.price === price ? o.volume_remain : 0), 0) };
  };
  return { ...usualSize(buying, (a, b) => b.price - a.price), sell: usualSize(selling, (a, b) => a.price - b.price),
    lowestSell: best(selling, Math.min), highestBuy: best(buying, Math.max) };
}

/** The best prices for an item at a station right now, with the buy orders that reach it from nearby: { buy, sell }, each null without such an order */
export async function pricesNow(db, esi, typeId, station = JITA) {
  const { data } = await esi.all(`/markets/${station.regionId}/orders?order_type=all&type_id=${typeId}`);
  const { book, near, add } = createOrderBook(station.id, { reaches: reaching(db, station.systemId) });
  add(data);
  const { buy = null, sell = null } = book.get(typeId) ?? {};
  return { buy: Math.max(buy ?? 0, near.get(typeId) ?? 0) || null, sell };
}

export async function updateIndustryData(db, esi) {
  const [adjusted, systems] = await Promise.all([esi.all('/markets/prices'), esi.all('/industry/systems')]);
  if (!adjusted.data.length || !systems.data.length) throw new Error('EVE returned no industry data.');
  saveIndustryData(db, adjusted.data, systems.data);
}

export function saveIndustryData(db, adjusted, systems) {
  transaction(db, () => {
    db.exec('DELETE FROM adjusted_prices; DELETE FROM cost_indices;');
    const addPrice = db.prepare('INSERT OR REPLACE INTO adjusted_prices VALUES (?, ?, ?)');
    for (const p of adjusted) addPrice.run(p.type_id, p.adjusted_price ?? null, p.average_price ?? null);
    const addIndex = db.prepare('INSERT OR REPLACE INTO cost_indices VALUES (?, ?, ?)');
    for (const s of systems) {
      for (const c of s.cost_indices) addIndex.run(s.solar_system_id, c.activity, c.cost_index);
    }
    setMeta(db, 'industry_at', Date.now());
  });
}

export function loadMarket(db) {
  const reference = db.prepare('SELECT * FROM adjusted_prices').all();
  // What an item trades for across EVE. Stands in for items nobody sells in Jita, such as capital ships.
  const averages = new Map(reference.filter((p) => p.average).map((p) => [p.type_id, p.average]));
  return {
    supply: sellSupply(db, JITA_4_4, averages),
    prices: new Map(db.prepare('SELECT * FROM prices').all().map((p) => [p.type_id, p])),
    adjusted: new Map(reference.map((p) => [p.type_id, p.adjusted])),
    averages,
    // Blueprints that turned out not to be for sale. Those not looked up yet get the benefit of the doubt.
    unsold: new Set(db.prepare('SELECT type_id FROM blueprint_sales WHERE on_sale = 0').all().map((r) => r.type_id)),
    copies: cheapestCopies(db),
    indices: new Map(db.prepare('SELECT * FROM cost_indices').all()
      .map((c) => [`${c.system_id}:${c.activity}`, c.value])),
  };
}
