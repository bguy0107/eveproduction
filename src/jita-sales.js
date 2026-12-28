import { transaction } from './db.js';
import { JITA_4_4 } from './market.js';

const DAY_MS = 24 * 3600_000;
const DAY_MINUTES = 24 * 60;
// After a longer gap than this, too much happened unseen to say what sold.
const MAX_GAP_MS = 2 * 3600_000;
// So many orders never vanish at once. It means that EVE left out part of the list.
const MAX_VANISHED = 0.1;
// Days watched for less than this are left out. Most of them are the day of a start or an update.
const MIN_WATCHED = 20 * 60;

/**
 * Estimates what sold in Jita 4-4 by comparing each reading of its orders with the one before. EVE doesn't publish
 * sales per station.
 *
 * Units that left an order were sold: nobody can make an order smaller, only cancel it. An order that is gone sold out
 * or was cancelled, and there is no telling which. So `low` counts only the first kind and `high` counts both. Orders
 * placed and sold out between two readings are never seen.
 *
 * The last reading is kept in memory. After a restart, the first reading only gives the next one something to compare to.
 */
export function createSalesTracker({ maxGapMs = MAX_GAP_MS } = {}) {
  let last = null; // { at, orders: order id -> { typeId, left, endsAt, missing } }

  /** Begins a reading. One that fails halfway is simply never finished, and the next compares with the one before it. */
  function start(at = Date.now()) {
    const before = last && at - last.at <= maxGapMs ? last : null;
    const orders = new Map();
    const sold = new Map();
    const count = (typeId, low, high) => {
      const row = sold.get(typeId);
      if (row) { row.low += low; row.high += high; } else sold.set(typeId, { low, high });
    };
    return {
      add(page) {
        for (const o of page) {
          if (o.location_id !== JITA_4_4 || orders.has(o.order_id)) continue;
          const issued = Date.parse(o.issued);
          orders.set(o.order_id, { typeId: o.type_id, left: o.volume_remain, endsAt: issued + o.duration * DAY_MS, missing: false });
          if (!before) continue;
          const known = before.orders.get(o.order_id);
          const units = known ? known.left - o.volume_remain : issued > before.at ? o.volume_total - o.volume_remain : 0;
          if (units > 0) count(o.type_id, units, units);
        }
      },
      /** What sold since the last reading: { from, to, sold: type -> { low, high } }, or null if there is no telling. */
      finish() {
        last = { at, orders };
        if (!before) return null;
        let vanished = 0;
        for (const [id, order] of before.orders) {
          if (orders.has(id) || order.endsAt <= at) continue;
          // Orders can slip between two pages while EVE updates the list, so one only counts as gone the second time.
          if (order.missing) count(order.typeId, 0, order.left);
          else {
            vanished++;
            orders.set(id, { ...order, missing: true });
          }
        }
        if (vanished > before.orders.size * MAX_VANISHED) {
          last = null; // starts over with the next reading
          return null;
        }
        return { from: before.at, to: at, sold };
      },
    };
  }

  return { start };
}

/** Adds what one reading found to the day it belongs to. */
export function saveSales(db, { from, to, sold }) {
  const day = Math.floor((from + to) / 2 / DAY_MS);
  transaction(db, () => {
    const add = db.prepare(`INSERT INTO jita_sales VALUES (?, ?, ?, ?) ON CONFLICT (type_id, day) DO UPDATE SET
      low = low + excluded.low, high = high + excluded.high`);
    for (const [typeId, { low, high }] of sold) add.run(typeId, day, low, high);
    db.prepare(`INSERT INTO jita_sales_days VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET minutes = minutes + excluded.minutes`)
      .run(day, (to - from) / 60_000);
  });
}

/**
 * One item's estimated sales on each day that was watched, with the share of the day that was. Jita can't sell more than
 * the whole region did, which corrects most of the cancelled orders.
 */
export function salesByDay(db, typeId, from, to) {
  const covered = db.prepare('SELECT covered_from AS "from", covered_to AS "to" FROM history_types WHERE type_id = ?').get(typeId);
  return db.prepare(`SELECT d.day, d.minutes, COALESCE(s.low, 0) AS low, COALESCE(s.high, 0) AS high, h.volume
      FROM jita_sales_days d LEFT JOIN jita_sales s ON s.day = d.day AND s.type_id = ?1
      LEFT JOIN history_days h ON h.day = d.day AND h.type_id = ?1
      WHERE d.day BETWEEN ?2 AND ?3 AND d.minutes >= ${MIN_WATCHED} ORDER BY d.day`).all(typeId, from, to)
    .map(({ day, minutes, low, high, volume }) => {
      const region = volume ?? (covered && day >= covered.from && day <= covered.to ? 0 : Infinity);
      return { day, low, high: Math.max(low, Math.min(high, region)), share: Math.min(1, minutes / DAY_MINUTES) };
    });
}
