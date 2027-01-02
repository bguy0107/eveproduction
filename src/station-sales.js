import { transaction } from './db.js';
import { ARCHIVE_SETTLE_DAYS, inPortions, lastPublishedDay, publishedAt } from './history.js';
import { JITA, STATIONS } from './stations.js';

const DAY_MS = 24 * 3600_000;
export const DAY_MINUTES = 24 * 60;
// After a longer gap than this, too much happened unseen to say what sold.
export const MAX_GAP_MS = 2 * 3600_000;
// So many orders never vanish at once. It means that EVE left out part of the list.
const MAX_VANISHED = 0.1;
// EVE renews its list every 5 minutes. A reading sooner than that, as after a restart, can be the same list again.
const SAME_LIST_MS = 5 * 60_000;
// Days watched for less than this are left out. Most of them are the day of a start or an update.
const MIN_WATCHED = 20 * 60;
// Room for the readings around midnight, which count for one day or the other as a whole.
const MARGIN_MINUTES = 30;
// Trades happen at the best price. An order further from it than this share was cancelled when it is gone.
const NEAR_BEST = 0.005;

/** Adds what sold of an item to a map of type -> { low, high, buyLow, buyHigh }. buy: whether it was sold to a buy order */
export function addSold(sold, typeId, low, high, buyLow = 0, buyHigh = 0) {
  const row = sold.get(typeId);
  if (row) { row.low += low; row.high += high; row.buyLow += buyLow; row.buyHigh += buyHigh; } else sold.set(typeId, { low, high, buyLow, buyHigh });
}

/** The best sell and buy price of each item among the orders of a reading: type -> { sell, buy }. Orders for a large minimum amount don't set one. */
export function bestPrices(orders) {
  const best = new Map();
  for (const { typeId, price, buy, bulk, missing } of orders.values()) {
    if (bulk || missing) continue;
    let row = best.get(typeId);
    if (!row) best.set(typeId, row = { sell: null, buy: null });
    if (buy) row.buy = Math.max(row.buy ?? 0, price); else row.sell = Math.min(row.sell ?? Infinity, price);
  }
  return best;
}

/** Whether an order was close enough to the best price of its kind to be next in line for a trade. */
function nearBest({ price, buy }, best) {
  const first = best?.[buy ? 'buy' : 'sell'] ?? price;
  // Prices with cents can be a hair off, so the limit has a little slack.
  return buy ? price >= first * (1 - NEAR_BEST - 1e-9) : price <= first * (1 + NEAR_BEST + 1e-9);
}

/**
 * Estimates what sold at one station by comparing each reading of its orders with the one before. EVE doesn't publish
 * sales per station.
 *
 * Units that left an order were sold: nobody can make an order smaller, only cancel it. An order that is gone sold out
 * or was cancelled, and there is no telling which, unless its price was too far from the best one to sell. So `low` counts only the first kind and
 * `high` adds the orders that are gone and were near the best price. Orders placed and sold out between two readings are never seen.
 *
 * `last` is the reading to go on from after a restart, see loadReading.
 */
export function createSalesTracker({ stationId = JITA.id, maxGapMs = MAX_GAP_MS, last = null } = {}) {
  // last: { at, orders: order id -> { typeId, left, endsAt, price, buy, bulk, missing, near } }

  /** Begins a reading. One that fails halfway is simply never finished, and the next compares with the one before it. */
  function start(at = Date.now()) {
    const before = last && at - last.at <= maxGapMs ? last : null;
    const orders = new Map();
    const sold = new Map();
    const count = ({ typeId, buy }, low, high) => addSold(sold, typeId, low, high, buy ? low : 0, buy ? high : 0);
    return {
      add(page) {
        for (const o of page) {
          if (o.location_id !== stationId || orders.has(o.order_id)) continue;
          const issued = Date.parse(o.issued);
          const endsAt = issued + o.duration * DAY_MS;
          const known = before?.orders.get(o.order_id);
          // Most orders didn't change. Keeping those saves a lot of memory.
          const same = known && known.left === o.volume_remain && known.endsAt === endsAt && known.price === o.price && !known.missing;
          const order = same ? known : { typeId: o.type_id, left: o.volume_remain, endsAt, price: o.price, buy: o.is_buy_order, bulk: o.is_buy_order && o.min_volume > 1,
            missing: false, near: false };
          orders.set(o.order_id, order);
          if (!before) continue;
          const units = known ? known.left - o.volume_remain : issued > before.at ? o.volume_total - o.volume_remain : 0;
          if (units > 0) count(order, units, units);
        }
      },
      /** How many orders there are so far */
      size: () => orders.size,
      /** What sold since the last reading: { from, to, sold: type -> { low, high, buyLow, buyHigh } }, or null if there is no telling. */
      finish() {
        if (!before) {
          last = { at, orders };
          return null;
        }
        let vanished = 0;
        let best = null; // the best prices when the orders that are gone were last seen
        for (const [id, order] of before.orders) {
          if (orders.has(id) || order.endsAt <= at) continue;
          // Orders can slip between two pages while EVE updates the list, so one only counts as gone the second time.
          if (order.missing && at - before.at < SAME_LIST_MS) orders.set(id, order);
          else if (order.missing) count(order, 0, order.near ? order.left : 0);
          else {
            vanished++;
            best ??= bestPrices(before.orders);
            orders.set(id, { ...order, missing: true, near: nearBest(order, best.get(order.typeId)) });
          }
        }
        // The next reading is compared with the one before this, so nothing is lost.
        if (vanished > before.orders.size * MAX_VANISHED) return null;
        last = { at, orders };
        return { from: before.at, to: at, sold };
      },
    };
  }

  return { start, last: () => last };
}

// How the orders of a reading are stored: a column of each of these after the other. Times are in seconds.
const COLUMNS = [
  [Float64Array, (id) => id], [Float64Array, (id, o) => o.price], [Uint32Array, (id, o) => o.typeId], [Uint32Array, (id, o) => o.left],
  [Uint32Array, (id, o) => o.endsAt / 1000], [Uint8Array, (id, o) => o.missing | o.buy << 1 | o.bulk << 2 | o.near << 3],
];
const ORDER_BYTES = COLUMNS.reduce((sum, [type]) => sum + type.BYTES_PER_ELEMENT, 0);

function packOrders(orders) {
  const bytes = new Uint8Array(orders.size * ORDER_BYTES);
  let offset = 0;
  for (const [type, value] of COLUMNS) {
    const column = new type(bytes.buffer, offset, orders.size);
    let i = 0;
    for (const [id, order] of orders) column[i++] = value(id, order);
    offset += column.byteLength;
  }
  return bytes;
}

function unpackOrders(stored) {
  const bytes = new Uint8Array(stored); // a copy that starts at 0, which the wider columns need
  const count = bytes.length / ORDER_BYTES;
  let offset = 0;
  const [ids, prices, types, left, ends, flags] = COLUMNS.map(([type]) => {
    const column = new type(bytes.buffer, offset, count);
    offset += column.byteLength;
    return column;
  });
  const orders = new Map();
  for (let i = 0; i < count; i++) {
    const is = (bit) => (flags[i] >> bit & 1) === 1;
    orders.set(ids[i], { typeId: types[i], left: left[i], endsAt: ends[i] * 1000, price: prices[i], buy: is(1), bulk: is(2), missing: is(0), near: is(3) });
  }
  return orders;
}

/** The reading of a station saved last, for a tracker to go on from. Null when there is none, or none that can be used. */
export function loadReading(db, stationId) {
  const saved = db.prepare('SELECT at, orders FROM station_readings WHERE station_id = ?').get(stationId);
  return saved && saved.orders.length % ORDER_BYTES === 0 ? { at: saved.at, orders: unpackOrders(saved.orders) } : null;
}

/** One tracker for each trade hub, going on from what was saved: station id -> tracker */
export const createTrackers = (db, maxGapMs) => new Map(STATIONS.map(({ id }) => [id, createSalesTracker({ stationId: id, maxGapMs, last: loadReading(db, id) })]));

/**
 * Adds what one reading found to the day it belongs to, and keeps the reading itself for after a restart. Both are saved
 * at once: sales without the reading they came from would be counted again.
 */
export function saveSales(db, stationId, found, last = null) {
  transaction(db, () => {
    if (found) addSales(db, stationId, found);
    if (last) db.prepare('INSERT OR REPLACE INTO station_readings VALUES (?, ?, ?)').run(stationId, last.at, packOrders(last.orders));
    else db.prepare('DELETE FROM station_readings WHERE station_id = ?').run(stationId);
  });
}

function addSales(db, stationId, { from, to, sold }) {
  const day = Math.floor((from + to) / 2 / DAY_MS);
  // What was sold to buy orders stays unknown for a day that began without counting it.
  const add = db.prepare(`INSERT INTO station_sales VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (station_id, type_id, day) DO UPDATE SET
    low = low + excluded.low, high = high + excluded.high, buy_low = buy_low + excluded.buy_low, buy_high = buy_high + excluded.buy_high`);
  for (const [typeId, { low, high, buyLow = 0, buyHigh = 0 }] of sold) if (high) add.run(stationId, typeId, day, low, high, buyLow, buyHigh);
  db.prepare(`INSERT INTO station_sales_days (station_id, day, minutes) VALUES (?, ?, ?)
    ON CONFLICT (station_id, day) DO UPDATE SET minutes = minutes + excluded.minutes`).run(stationId, day, (to - from) / 60_000);
}

/**
 * The days between two others whose orders were watched at every trade hub: day -> { minutes, filled }, for the hub that was watched least. Days that are
 * outdated or lack a hub count as not watched there.
 */
export const watchedDays = (db, from, to) => new Map(db.prepare(`SELECT day, MIN(CASE WHEN outdated THEN 0 ELSE minutes END) AS minutes, MIN(filled) AS filled, COUNT(*) AS stations
  FROM station_sales_days WHERE day BETWEEN ? AND ? GROUP BY day`).all(from, to)
  .map((d) => [d.day, d.stations < STATIONS.length ? { minutes: 0, filled: 0 } : { minutes: d.minutes, filled: d.filled }]));

/** The newest day whose sales in a station's region are known, or will be before long. */
export function lastDayAt(db, { id, regionId }, now) {
  if (id === JITA.id) return lastPublishedDay(now);
  return db.prepare('SELECT MAX(day) AS day FROM hub_files WHERE region_id = ?').get(regionId).day ?? lastPublishedDay(now) - ARCHIVE_SETTLE_DAYS;
}

const statements = new WeakMap(); // database -> Map(sql -> statement)
/** A statement that is kept, because whole lists ask for the sales of thousands of items one by one. */
function prepared(db, sql) {
  if (!statements.has(db)) statements.set(db, new Map());
  const known = statements.get(db);
  if (!known.has(sql)) known.set(sql, db.prepare(sql));
  return known.get(sql);
}

/** What an item sold in the whole region of a station on each of these days: a function from the day to the units, or Infinity when that isn't known */
function regionSold(db, { id, regionId }, typeId, from, to) {
  if (id !== JITA.id) {
    const read = new Set(prepared(db, 'SELECT day FROM hub_files WHERE region_id = ? AND day BETWEEN ? AND ?').all(regionId, from, to).map((r) => r.day));
    const sold = new Map(prepared(db, 'SELECT day, volume FROM hub_sales WHERE region_id = ? AND type_id = ? AND day BETWEEN ? AND ?').all(regionId, typeId, from, to).map((r) => [r.day, r.volume]));
    return (day) => sold.get(day) ?? (read.has(day) ? 0 : Infinity);
  }
  const covered = prepared(db, 'SELECT covered_from AS "from", covered_to AS "to" FROM history_types WHERE type_id = ?').get(typeId);
  const sold = new Map(prepared(db, 'SELECT day, volume FROM history_days WHERE type_id = ? AND day BETWEEN ? AND ?').all(typeId, from, to).map((r) => [r.day, r.volume]));
  return (day) => sold.get(day) ?? (covered && day >= covered.from && day <= covered.to ? 0 : Infinity);
}

/**
 * One item's estimated sales at a station on each day that was watched, with the share of the day that was. `enough` tells whether that
 * is enough to go by. A station can't sell more than its whole region did, which corrects many of the cancelled orders.
 * buy is the part sold to buy orders and sell the rest, as { low, high }. Both are null for days when they weren't told apart.
 */
export function salesByDay(db, station, typeId, from, to) {
  const region = regionSold(db, station, typeId, from, to);
  return prepared(db, `SELECT d.day, d.minutes, COALESCE(s.low, 0) AS low, COALESCE(s.high, 0) AS high, COALESCE(s.buy_low, 0) AS buyLow, COALESCE(s.buy_high, 0) AS buyHigh, d.outdated
      FROM station_sales_days d LEFT JOIN station_sales s ON s.station_id = d.station_id AND s.day = d.day AND s.type_id = ?2
      WHERE d.station_id = ?1 AND d.day BETWEEN ?3 AND ?4 ORDER BY d.day`).all(station.id, typeId, from, to)
    .map(({ day, minutes, low, high: most, buyLow, buyHigh, outdated }) => {
      const high = Math.max(low, Math.min(most, region(day)));
      // What the region didn't sell is taken off both kinds alike.
      const part = (from, to) => ({ low: from, high: from + (most > low ? (to - from) * (high - low) / (most - low) : 0) });
      return { day, low, high, buy: outdated ? null : part(buyLow, buyHigh), sell: outdated ? null : part(low - buyLow, most - buyHigh),
        share: Math.min(1, minutes / DAY_MINUTES), enough: minutes >= MIN_WATCHED };
    });
}

/** The estimated sales per day over some of the days from salesByDay(), all with enough to go by. salesDays: how many, share: how much of them was watched */
export function averageSales(sold) {
  const full = sold.reduce((sum, d) => sum + d.share, 0);
  const perDay = (key) => (full ? sold.reduce((sum, d) => sum + d[key], 0) / full : null);
  // Sell and buy orders are only told apart when that is known for all of the days, or the two wouldn't add up to the total.
  const part = (key) => (full && sold.every((d) => d[key]) ? Object.fromEntries(['low', 'high'].map((k) => [k, sold.reduce((sum, d) => sum + d[key][k], 0) / full])) : null);
  return { salesDays: sold.length, share: sold.length ? full / sold.length : null, low: perDay('low'), high: perDay('high'), bySell: part('sell'), byBuy: part('buy') };
}

/** What one item sells per day at a station lately, over the last `period` days. Only days that tell sell and buy orders apart count, so both are always known. */
export function recentSales(db, station, typeId, now, period) {
  const end = lastDayAt(db, station, now);
  return averageSales(salesByDay(db, station, typeId, end - period + 1, end).filter((d) => d.enough && d.sell));
}

/** What one item sold at a station on the latest day the app has an estimate for, as from averageSales() with the day added, or null without one in the last `within` days */
export function latestSales(db, station, typeId, now, within = 30) {
  const end = lastDayAt(db, station, now);
  const latest = salesByDay(db, station, typeId, end - within + 1, end).filter((d) => d.enough && d.sell).at(-1);
  return latest ? { day: new Date(latest.day * DAY_MS).toISOString().slice(0, 10), ...averageSales([latest]) } : null;
}

const PORTION = 200;
const KEEP_MS = 3600_000;

/**
 * The same as recentSales() for the long lists, which need it for thousands of items. What was worked out is kept until a day is added or filled in, or an
 * hour has passed. Resolves to { salesDays, share, sold: Map(type -> [from sell orders low, high, to buy orders low, high]) }. sold is empty without any days.
 */
export function createStationSales(db, { now = Date.now } = {}) {
  const kept = new Map(); // station/period -> { version, at, sold }
  return async (station, typeIds, period) => {
    const end = lastDayAt(db, station, now()), from = end - period + 1;
    const days = db.prepare('SELECT day, minutes, outdated FROM station_sales_days WHERE station_id = ? AND day BETWEEN ? AND ? ORDER BY day').all(station.id, from, end)
      .filter((d) => d.minutes >= MIN_WATCHED && !d.outdated);
    if (!days.length) return { salesDays: 0, share: null, sold: new Map() };
    const key = `${station.id}/${period}`, version = JSON.stringify(days);
    let known = kept.get(key);
    if (known?.version !== version || now() - known.at > KEEP_MS) kept.set(key, known = { version, at: now(), sold: new Map() });
    const missing = typeIds.filter((id) => !known.sold.has(id));
    const read = (id) => {
      const { bySell, byBuy } = averageSales(salesByDay(db, station, id, from, end).filter((d) => d.enough && d.sell));
      return bySell && [bySell.low, bySell.high, byBuy.low, byBuy.high].map((n) => Math.round(n * 100) / 100);
    };
    for (const [id, units] of await inPortions(missing, (ids) => ids.map((id) => [id, read(id)]), PORTION)) known.sold.set(id, units);
    return { salesDays: days.length, share: days.reduce((sum, d) => sum + Math.min(1, d.minutes / DAY_MINUTES), 0) / days.length, sold: known.sold };
  };
}

/**
 * When the next day with an estimate shows up, if the app keeps running from now on. fills: whether missed hours are
 * filled in after a day ends, so that every day gets one.
 */
export function nextEstimateAt(db, station, now, fills = false) {
  // Sales of the other regions are only known from EVE Ref, which takes longer.
  const later = station.id === JITA.id ? 0 : ARCHIVE_SETTLE_DAYS;
  const shownAt = (day) => publishedAt(day + later);
  const today = Math.floor(now / DAY_MS);
  const watched = (day) => db.prepare('SELECT minutes FROM station_sales_days WHERE station_id = ? AND day = ?').get(station.id, day)?.minutes ?? 0;
  const first = db.prepare('SELECT MIN(day) AS day FROM station_sales_days WHERE station_id = ?').get(station.id).day ?? Infinity;
  for (let day = today - 1 - later; day < today; day++) {
    if (shownAt(day) > now && (watched(day) >= MIN_WATCHED || (fills && first <= day))) return shownAt(day);
  }
  if (fills) return shownAt(today);
  // The time since the last reading is only added with the next one.
  const readAt = db.prepare('SELECT at FROM station_readings WHERE station_id = ?').get(station.id)?.at ?? 0;
  const since = now - readAt <= MAX_GAP_MS ? Math.max(readAt, today * DAY_MS) : now;
  const possible = watched(today) + ((today + 1) * DAY_MS - since) / 60_000;
  return shownAt(possible >= MIN_WATCHED + MARGIN_MINUTES ? today : today + 1);
}
