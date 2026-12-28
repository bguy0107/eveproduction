import { transaction } from './db.js';
import { createOrderBook, JITA_4_4, THE_FORGE } from './market.js';
import { createArchiveReader, lastPublishedDay, median, PERIODS, toDate, writeSlowly } from './history.js';
import { salesByDay } from './jita-sales.js';

const DAY_MS = 24 * 3600_000;
// EVE Ref needs a few minutes to publish the last orders of a day.
const SETTLE_MS = 30 * 60_000;
const FILES_PER_SAVE = 10;
/** How far back to fill in. Each day is a download of about 6 MB, so this is kept shorter than The Forge's history. */
export const JITA_DAYS = 90;

const COLUMNS = ['is_buy_order', 'location_id', 'min_volume', 'order_id', 'price', 'type_id', 'volume_remain', 'region_id'];

/**
 * Picks the best Jita 4-4 prices out of an EVE Ref order file, as [{ typeId, sell, buy }]. Those files list one region
 * after another, so this stops at the end of The Forge, about a quarter of the way in.
 */
export async function parseOrders(lines, typeIds) {
  let at = null;
  let inForge = false;
  const { add, book } = createOrderBook();
  for await (const line of lines) {
    if (!line) continue;
    const cells = line.split(',');
    if (!at) {
      at = COLUMNS.map((name) => cells.indexOf(name));
      if (at.includes(-1)) throw new Error(`EVE Ref changed its order file layout: ${line.slice(0, 200)}`);
      continue;
    }
    const [isBuy, location, minVolume, orderId, price, typeId, left, region] = at.map((i) => cells[i]);
    if (Number(region) !== THE_FORGE) {
      if (inForge) break;
      continue;
    }
    inForge = true;
    if (Number(location) !== JITA_4_4 || !typeIds.has(Number(typeId))) continue;
    add([{ is_buy_order: isBuy === 'true', location_id: JITA_4_4, min_volume: Number(minVolume), order_id: Number(orderId),
      price: Number(price), type_id: Number(typeId), volume_remain: Number(left) }]);
  }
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
  const sales = salesByDay(db, typeId, oldest + 1, end);

  const days = new Map(prices.map(({ day, sell, buy }) => [day, { date: toDate(day), sell, buy }]));
  for (const { day, low, high } of sales) days.set(day, { date: toDate(day), sell: null, buy: null, ...days.get(day), low, high });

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
      const watched = sold.reduce((sum, d) => sum + d.share, 0);
      const perDay = (key) => (watched ? sold.reduce((sum, d) => sum + d[key], 0) / watched : null);
      return { period, days: read.filter((day) => day > end - period).length, sell: middle(priced, 'sell'), buy: middle(priced, 'buy'),
        salesDays: sold.length, low: perDay('low'), high: perDay('high') };
    }),
    loading: read.filter((day) => day > end - wanted).length < wanted * 0.95,
  };
}
