import { transaction } from './db.js';
import { createOrderBook, JITA_4_4, THE_FORGE } from './market.js';
import {
  createArchiveReader, lastPublishedDay, median, PERIODS, STRAY_ASK_FACTOR, STRAY_FACTOR, toDate, tradeReader, writeSlowly,
} from './history.js';
import { salesByDay } from './jita-sales.js';

const DAY_MS = 24 * 3600_000;
// EVE Ref needs a few minutes to publish the last orders of a day.
const SETTLE_MS = 30 * 60_000;
const FILES_PER_SAVE = 10;
/**
 * How far back to fill in. Each day is a download of about 6 MB, so this is kept shorter than The Forge's history. The
 * change over 90 days needs the price from before they started, and a day or two may be missing.
 */
export const JITA_DAYS = 93;

const COLUMNS = ['is_buy_order', 'location_id', 'min_volume', 'order_id', 'price', 'type_id', 'volume_remain', 'volume_total', 'issued',
  'duration', 'region_id'];

/**
 * Gives the Jita 4-4 orders in an EVE Ref order file one by one, the way EVE's own API has them. Those files list one
 * region after another, so this stops at the end of The Forge, about a quarter of the way in.
 */
export async function* jitaOrders(lines) {
  let at = null;
  let inForge = false;
  for await (const line of lines) {
    if (!line) continue;
    const cells = line.split(',');
    if (!at) {
      at = COLUMNS.map((name) => cells.indexOf(name));
      if (at.includes(-1)) throw new Error(`EVE Ref changed its order file layout: ${line.slice(0, 200)}`);
      continue;
    }
    const [isBuy, location, minVolume, orderId, price, typeId, left, total, issued, duration, region] = at.map((i) => cells[i]);
    if (Number(region) !== THE_FORGE) {
      if (inForge) return;
      continue;
    }
    inForge = true;
    if (Number(location) !== JITA_4_4) continue;
    yield { is_buy_order: isBuy === 'true', location_id: JITA_4_4, min_volume: Number(minVolume), order_id: Number(orderId), price: Number(price),
      type_id: Number(typeId), volume_remain: Number(left), volume_total: Number(total), issued, duration: Number(duration) };
  }
}

/** Picks the best Jita 4-4 prices out of an EVE Ref order file, as [{ typeId, sell, buy }]. */
export async function parseOrders(lines, typeIds) {
  const { add, book } = createOrderBook();
  for await (const order of jitaOrders(lines)) if (typeIds.has(order.type_id)) add([order]);
  if (!book.size) throw new Error('EVE Ref sent an order file without Jita');
  return [...book].map(([typeId, { sell, buy }]) => ({ typeId, sell, buy }));
}

/** The days still to be read, newest first. */
export function missingJitaDays(db, wanted, now) {
  const have = new Set(db.prepare('SELECT day FROM jita_files').all().map((r) => r.day));
  const newest = Math.floor((now - SETTLE_MS) / DAY_MS) - 1;
  return Array.from({ length: wanted }, (_, i) => newest - i).filter((day) => !have.has(day))
    .map((day) => ({ day, date: toDate(day) }));
}

/** Saves order files: [{ day, rows }]. As with the other archives, a day only counts once all of it is there. */
export async function saveJitaDays(db, files, gapMs) {
  const add = db.prepare('INSERT OR REPLACE INTO jita_days VALUES (?, ?, ?, ?)');
  const rows = files.flatMap(({ day, rows }) => rows.map((r) => ({ ...r, day })));
  await writeSlowly(db, rows, (r) => add.run(r.typeId, r.day, r.sell, r.buy), gapMs);
  transaction(db, () => {
    for (const { day } of files) db.prepare('INSERT OR REPLACE INTO jita_files VALUES (?)').run(day);
  });
}

/** Fills in the daily Jita prices we don't have yet, from the last orders of each day. Safe to stop and run again. */
export async function importJitaDays(db, { typeIds, wanted = JITA_DAYS, contact, dbFile, now = Date.now, gapMs = 250,
  reader = createArchiveReader({ contact, dbFile }), log = console.log, onDay = () => {} }) {
  let unsaved = 0;
  let read = 0;
  try {
    const files = missingJitaDays(db, wanted, now());
    if (files.length > 3) log(`Reading ${files.length} days of Jita prices. This runs in the background.`);
    try {
      for (const [i, file] of files.entries()) {
        // A day EVE Ref has no orders for is tried again next time.
        if (await reader.readJita(file, typeIds)) { unsaved++; read++; } else log(`EVE Ref has no orders for ${file.date} yet.`);
        if (unsaved === FILES_PER_SAVE) {
          await reader.saveJita();
          unsaved = 0;
        }
        onDay(files.length - i - 1);
        await new Promise((r) => setTimeout(r, gapMs));
      }
    } finally {
      if (unsaved) await reader.saveJita();
    }
    return read;
  } finally {
    await reader.close();
  }
}

const TYPES_PER_DELETE = 500;

/** Deletes Jita prices and sales from more than `keepDays` days ago, a few items at a time so the pages can go on. */
export async function dropOldJitaDays(db, keepDays, now = Date.now(), gapMs = 20) {
  if (keepDays === Infinity) return;
  const before = Math.floor(now / DAY_MS) - keepDays;
  for (const table of ['jita_days', 'jita_sales']) {
    const last = db.prepare(`SELECT MAX(type_id) AS id FROM ${table}`).get().id ?? 0;
    const drop = db.prepare(`DELETE FROM ${table} WHERE type_id BETWEEN ? AND ? AND day < ?`);
    for (let id = 0; id <= last; id += TYPES_PER_DELETE) {
      drop.run(id, id + TYPES_PER_DELETE - 1, before);
      await new Promise((r) => setTimeout(r, gapMs));
    }
  }
  for (const table of ['jita_files', 'jita_sales_days']) db.prepare(`DELETE FROM ${table} WHERE day < ?`).run(before);
}

/**
 * What one item cost in Jita 4-4, and about how many were sold there, day by day and per period. Covers the same days as
 * The Forge's history, so the two can be compared.
 */
export function jitaItem(db, typeId, now, wanted = 0) {
  const end = lastPublishedDay(now);
  const oldest = end - PERIODS.at(-1);
  const prices = db.prepare('SELECT day, sell, buy FROM jita_days WHERE type_id = ? AND day > ? AND day <= ? ORDER BY day')
    .all(typeId, oldest, end);
  const read = db.prepare('SELECT day FROM jita_files WHERE day > ? AND day <= ?').all(oldest, end).map((r) => r.day);
  const watched = salesByDay(db, typeId, oldest + 1, end);
  const sales = watched.filter((d) => d.enough);

  const days = new Map(prices.map(({ day, sell, buy }) => [day, { date: toDate(day), sell, buy }]));
  for (const { day, low, high, share, enough } of watched) {
    days.set(day, { date: toDate(day), sell: null, buy: null, ...days.get(day), ...(enough && { low, high }), share });
  }

  const middle = (rows, side) => {
    const known = rows.map((r) => r[side]).filter((v) => v !== null);
    return known.length ? median(known) : null;
  };
  return {
    days: [...days].sort(([a], [b]) => a - b).map(([, d]) => d),
    periods: PERIODS.map((period) => {
      const inPeriod = (r) => r.day > end - period;
      const priced = prices.filter(inPeriod);
      const sold = sales.filter(inPeriod);
      const full = sold.reduce((sum, d) => sum + d.share, 0);
      const perDay = (key) => (full ? sold.reduce((sum, d) => sum + d[key], 0) / full : null);
      return { period, days: read.filter((day) => day > end - period).length, sell: middle(priced, 'sell'), buy: middle(priced, 'buy'),
        salesDays: sold.length, share: sold.length ? full / sold.length : null, low: perDay('low'), high: perDay('high') };
    }),
    loading: read.filter((day) => day > end - wanted).length < wanted * 0.95,
  };
}

const USUAL_DAYS = 30;

/**
 * How far the lowest sell price in Jita 4-4 moved over each period, in percent, or null when that can't be told.
 *
 * An asking price says little when it is the only one left and nobody would pay it. So a price only counts when it is
 * close to the middle one of the month around it, and not far above what people really pay in The Forge. A price that
 * really moved is told from such an order by the last three days being close to it too.
 */
export function jitaChanges(db, typeId, periods, sellNow, now) {
  const sells = db.prepare('SELECT day, sell FROM jita_days WHERE type_id = ? AND sell IS NOT NULL AND day >= ? ORDER BY day DESC')
    .all(typeId, Math.floor(now / DAY_MS) - Math.max(...periods) - USUAL_DAYS);
  const trades = tradeReader(db, now);
  const traded = trades.newestDay(typeId);
  const paid = traded && trades.month(typeId, traded);
  const most = paid ? median(paid.map((r) => r.average)) * STRAY_ASK_FACTOR : Infinity;

  const near = (a, b) => a >= b / STRAY_FACTOR && a <= b * STRAY_FACTOR;
  const settled = sells.length >= 3 && sells.slice(0, 3).every((r) => near(r.sell, sellNow));
  const counts = (price, day) => {
    const around = sells.filter((r) => Math.abs(r.day - day) <= USUAL_DAYS / 2).map((r) => r.sell);
    return price <= most && around.length > 0 && (near(price, median(around)) || (settled && near(price, sellNow)));
  };
  const today = Math.floor(now / DAY_MS);
  const known = sellNow && counts(sellNow, today);
  return periods.map((period) => {
    // Prices are from the end of a day, so this is the one read closest to that many days ago.
    const day = Math.round(now / DAY_MS - period) - 1;
    const then = known && [day, day - 1, day + 1].map((d) => sells.find((r) => r.day === d)).find((r) => r && counts(r.sell, r.day));
    return { period, changePct: then ? (sellNow / then.sell - 1) * 100 : null };
  });
}
