import { transaction } from './db.js';
import { lastPublishedDay, publishedAt } from './history.js';
import { JITA_4_4 } from './market.js';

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

/** Adds units to an item in a map of type -> { low, high }. */
export function addSold(sold, typeId, low, high) {
  const row = sold.get(typeId);
  if (row) { row.low += low; row.high += high; } else sold.set(typeId, { low, high });
}

/**
 * Estimates what sold in Jita 4-4 by comparing each reading of its orders with the one before. EVE doesn't publish
 * sales per station.
 *
 * Units that left an order were sold: nobody can make an order smaller, only cancel it. An order that is gone sold out
 * or was cancelled, and there is no telling which. So `low` counts only the first kind and `high` counts both. Orders
 * placed and sold out between two readings are never seen.
 *
 * `last` is the reading to go on from after a restart, see loadReading.
 */
export function createSalesTracker({ maxGapMs = MAX_GAP_MS, last = null } = {}) {
  // last: { at, orders: order id -> { typeId, left, endsAt, missing } }

  /** Begins a reading. One that fails halfway is simply never finished, and the next compares with the one before it. */
  function start(at = Date.now()) {
    const before = last && at - last.at <= maxGapMs ? last : null;
    const orders = new Map();
    const sold = new Map();
    const count = (typeId, low, high) => addSold(sold, typeId, low, high);
    return {
      add(page) {
        for (const o of page) {
          if (o.location_id !== JITA_4_4 || orders.has(o.order_id)) continue;
          const issued = Date.parse(o.issued);
          const endsAt = issued + o.duration * DAY_MS;
          const known = before?.orders.get(o.order_id);
          // Most orders didn't change. Keeping those saves a lot of memory.
          const same = known && known.left === o.volume_remain && known.endsAt === endsAt && !known.missing;
          orders.set(o.order_id, same ? known : { typeId: o.type_id, left: o.volume_remain, endsAt, missing: false });
          if (!before) continue;
          const units = known ? known.left - o.volume_remain : issued > before.at ? o.volume_total - o.volume_remain : 0;
          if (units > 0) count(o.type_id, units, units);
        }
      },
      /** What sold since the last reading: { from, to, sold: type -> { low, high } }, or null if there is no telling. */
      finish() {
        if (!before) {
          last = { at, orders };
          return null;
        }
        let vanished = 0;
        for (const [id, order] of before.orders) {
          if (orders.has(id) || order.endsAt <= at) continue;
          // Orders can slip between two pages while EVE updates the list, so one only counts as gone the second time.
          if (order.missing && at - before.at < SAME_LIST_MS) orders.set(id, order);
          else if (order.missing) count(order.typeId, 0, order.left);
          else {
            vanished++;
            orders.set(id, { ...order, missing: true });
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
  [Float64Array, (id) => id], [Uint32Array, (id, o) => o.typeId], [Uint32Array, (id, o) => o.left],
  [Uint32Array, (id, o) => o.endsAt / 1000], [Uint8Array, (id, o) => Number(o.missing)],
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
  const [ids, types, left, ends, missing] = COLUMNS.map(([type]) => {
    const column = new type(bytes.buffer, offset, count);
    offset += column.byteLength;
    return column;
  });
  const orders = new Map();
  for (let i = 0; i < count; i++) {
    orders.set(ids[i], { typeId: types[i], left: left[i], endsAt: ends[i] * 1000, missing: missing[i] === 1 });
  }
  return orders;
}

/** The reading saved last, for a tracker to go on from. Null when there is none, or none that can be used. */
export function loadReading(db) {
  const saved = db.prepare('SELECT at, orders FROM jita_reading').get();
  return saved && saved.orders.length % ORDER_BYTES === 0 ? { at: saved.at, orders: unpackOrders(saved.orders) } : null;
}

/**
 * Adds what one reading found to the day it belongs to, and keeps the reading itself for after a restart. Both are saved
 * at once: sales without the reading they came from would be counted again.
 */
export function saveSales(db, found, last = null) {
  transaction(db, () => {
    if (found) addSales(db, found);
    db.exec('DELETE FROM jita_reading');
    if (last) db.prepare('INSERT INTO jita_reading VALUES (1, ?, ?)').run(last.at, packOrders(last.orders));
  });
}

function addSales(db, { from, to, sold }) {
  const day = Math.floor((from + to) / 2 / DAY_MS);
  const add = db.prepare(`INSERT INTO jita_sales VALUES (?, ?, ?, ?) ON CONFLICT (type_id, day) DO UPDATE SET
    low = low + excluded.low, high = high + excluded.high`);
  for (const [typeId, { low, high }] of sold) add.run(typeId, day, low, high);
  db.prepare(`INSERT INTO jita_sales_days (day, minutes) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET minutes = minutes + excluded.minutes`)
    .run(day, (to - from) / 60_000);
}

/** The days between two others whose orders were watched: day -> { minutes, filled }. */
export const watchedDays = (db, from, to) => new Map(db.prepare('SELECT day, minutes, filled FROM jita_sales_days WHERE day BETWEEN ? AND ?')
  .all(from, to).map((d) => [d.day, d]));

/**
 * One item's estimated sales on each day that was watched, with the share of the day that was. `enough` tells whether that
 * is enough to go by. Jita can't sell more than the whole region did, which corrects most of the cancelled orders.
 */
export function salesByDay(db, typeId, from, to) {
  const covered = db.prepare('SELECT covered_from AS "from", covered_to AS "to" FROM history_types WHERE type_id = ?').get(typeId);
  return db.prepare(`SELECT d.day, d.minutes, COALESCE(s.low, 0) AS low, COALESCE(s.high, 0) AS high, h.volume
      FROM jita_sales_days d LEFT JOIN jita_sales s ON s.day = d.day AND s.type_id = ?1
      LEFT JOIN history_days h ON h.day = d.day AND h.type_id = ?1
      WHERE d.day BETWEEN ?2 AND ?3 ORDER BY d.day`).all(typeId, from, to)
    .map(({ day, minutes, low, high, volume }) => {
      const region = volume ?? (covered && day >= covered.from && day <= covered.to ? 0 : Infinity);
      return { day, low, high: Math.max(low, Math.min(high, region)), share: Math.min(1, minutes / DAY_MINUTES), enough: minutes >= MIN_WATCHED };
    });
}

/**
 * When the next day with an estimate shows up, if the app keeps running from now on. fills: whether missed hours are
 * filled in after a day ends, so that every day gets one.
 */
export function nextEstimateAt(db, now, fills = false) {
  const today = Math.floor(now / DAY_MS);
  const watched = (day) => db.prepare('SELECT minutes FROM jita_sales_days WHERE day = ?').get(day)?.minutes ?? 0;
  const yesterday = today - 1;
  if (yesterday > lastPublishedDay(now) && (watched(yesterday) >= MIN_WATCHED || (fills && db.prepare('SELECT 1 FROM jita_sales_days WHERE day <= ?').get(yesterday)))) return publishedAt(yesterday);
  if (fills) return publishedAt(today);
  // The time since the last reading is only added with the next one.
  const readAt = db.prepare('SELECT at FROM jita_reading').get()?.at ?? 0;
  const since = now - readAt <= MAX_GAP_MS ? Math.max(readAt, today * DAY_MS) : now;
  const possible = watched(today) + ((today + 1) * DAY_MS - since) / 60_000;
  return publishedAt(possible >= MIN_WATCHED + MARGIN_MINUTES ? today : today + 1);
}
