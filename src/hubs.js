import { getMeta, setMeta, transaction } from './db.js';
import { ARCHIVE_SETTLE_DAYS, createArchiveReader, lastPublishedDay, PERIODS, toDate, toDay, writeSlowly } from './history.js';
import { createOrderBook } from './market.js';
import { HUBS } from './stations.js';

/*
 * Prices and sales at the trade hubs besides Jita, for the Margin Finder. They have tables and jobs of their own, so nothing that
 * goes wrong here can hold up Jita's prices or its sales estimate.
 */

const FILES_PER_SAVE = 10;
// EVE allows 12,000 tokens in 15 minutes for region markets, and Jita and people's orders need most of them. These regions take about 1,100.
const PAGES_AT_ONCE = 4;

// ---- Prices ----

const pricesKey = (stationId) => `hub_prices_at:${stationId}`;
/** When a hub's prices were read, null when they never were */
export const hubPricesAt = (db, stationId) => Number(getMeta(db, pricesKey(stationId))) || null;

export function saveHubPrices(db, stationId, book, at = Date.now()) {
  transaction(db, () => {
    db.prepare('DELETE FROM hub_prices WHERE station_id = ?').run(stationId);
    const add = db.prepare('INSERT INTO hub_prices VALUES (?, ?, ?, ?)');
    for (const [id, r] of book) add.run(stationId, id, r.sell, r.buy);
    setMeta(db, pricesKey(stationId), at);
  });
}

/** Reads the hubs one after another. One that fails keeps its old prices and doesn't stop the others. freshMs: skips those read less than this long ago */
export async function updateHubPrices(db, esi, { freshMs = 0, now = Date.now } = {}) {
  const failed = [];
  let read = 0;
  for (const { id, short, regionId } of HUBS) {
    if (now() - (hubPricesAt(db, id) ?? 0) < freshMs) continue;
    try {
      const { book, add } = createOrderBook(id);
      await esi.eachPage(`/markets/${regionId}/orders?order_type=all`, { concurrency: PAGES_AT_ONCE }, add);
      if (!book.size) throw new Error('EVE returned no orders');
      saveHubPrices(db, id, book, now());
      read++;
    } catch (err) {
      failed.push(`${short}: ${err.message}`);
    }
  }
  if (failed.length) throw new Error(failed.join('; '));
  return read;
}

/** The best prices at a hub: type -> { sell, buy } */
export const hubPrices = (db, stationId) =>
  new Map(db.prepare('SELECT type_id, sell, buy FROM hub_prices WHERE station_id = ?').all(stationId).map((p) => [p.type_id, p]));

// ---- Sales ----

const REGION_IDS = [...new Set(HUBS.map((s) => s.regionId))];

/** The archived days that at least one hub's region still lacks, newest first. totals: { 'YYYY-MM-DD': rows in that file } */
export function missingHubDays(db, totals, wanted, now) {
  const have = new Set(db.prepare('SELECT region_id, day, total FROM hub_files').all().map((r) => `${r.region_id}/${r.day}/${r.total}`));
  const settled = lastPublishedDay(now) - ARCHIVE_SETTLE_DAYS;
  return Object.entries(totals).map(([date, total]) => ({ date, day: toDay(date), total }))
    .filter((f) => f.day <= settled && f.day > settled - wanted && REGION_IDS.some((id) => !have.has(`${id}/${f.day}/${f.total}`)))
    .sort((a, b) => b.day - a.day);
}

/** Saves archive files: [{ day, total, rows }]. As with the other archives, a day only counts once all of it is there. */
export async function saveHubSales(db, files, gapMs) {
  const add = db.prepare('INSERT OR REPLACE INTO hub_sales VALUES (?, ?, ?, ?)');
  await writeSlowly(db, files.flatMap((f) => f.rows), (r) => add.run(r.regionId, r.day, r.typeId, r.volume), gapMs,
    (a, b) => a.regionId - b.regionId || a.day - b.day || a.typeId - b.typeId);
  transaction(db, () => {
    const done = db.prepare('INSERT OR REPLACE INTO hub_files VALUES (?, ?, ?)');
    for (const { day, total } of files) for (const id of REGION_IDS) done.run(id, day, total);
  });
}

/** Fills in the days of sales we don't have yet, and drops those too old to be shown. Safe to stop and run again. */
export async function importHubSales(db, { typeIds, wanted, contact, dbFile, now = Date.now, gapMs = 250,
  reader = createArchiveReader({ contact, dbFile }), onDay = () => {} }) {
  let unsaved = 0;
  try {
    const files = missingHubDays(db, await reader.totals(), wanted, now());
    try {
      for (const [i, file] of files.entries()) {
        await reader.readHubs(file, typeIds, REGION_IDS);
        if (++unsaved === FILES_PER_SAVE) {
          await reader.saveHubs();
          unsaved = 0;
        }
        onDay(files.length - i - 1);
        await new Promise((r) => setTimeout(r, gapMs));
      }
    } finally {
      if (unsaved) await reader.saveHubs();
    }
    const oldest = lastPublishedDay(now()) - ARCHIVE_SETTLE_DAYS - wanted;
    for (const id of REGION_IDS) {
      for (const table of ['hub_sales', 'hub_files']) db.prepare(`DELETE FROM ${table} WHERE region_id = ? AND day <= ?`).run(id, oldest);
    }
    return files.length;
  } finally {
    await reader.close();
  }
}

/** Reads how much each item sells in a hub's region. The archives change about once a day, so each answer is kept until they do. */
export function createHubTrades(db) {
  const kept = new Map(); // `${region}/${period}` -> { version, traded }

  /**
   * How far the sales of a region go: { periods, archive }, for offering only the periods they cover.
   * wanted: how many days this server fills in
   */
  function span(regionId, wanted) {
    const { days, oldest, newest } = db.prepare('SELECT COUNT(*) AS days, MIN(day) AS oldest, MAX(day) AS newest FROM hub_files WHERE region_id = ?').get(regionId);
    return { periods: days ? PERIODS.filter((p) => oldest <= newest - p + 1) : [],
      archive: wanted ? { days, oldest: days ? toDate(oldest) : null, wanted } : null };
  }

  /** What sold over the last `period` archived days: type -> { dailyVolume }. Items that didn't sell at all aren't in it. */
  function traded(regionId, period) {
    const { newest, files, size } = db.prepare('SELECT MAX(day) AS newest, COUNT(*) AS files, TOTAL(total) AS size FROM hub_files WHERE region_id = ?').get(regionId);
    const key = `${regionId}/${period}`, version = `${newest}/${files}/${size}`;
    if (kept.get(key)?.version !== version) {
      const start = newest - period + 1;
      // A day that isn't there isn't counted as one without sales.
      const { days } = db.prepare('SELECT COUNT(*) AS days FROM hub_files WHERE region_id = ? AND day BETWEEN ? AND ?').get(regionId, start, newest);
      const rows = db.prepare('SELECT type_id, SUM(volume) AS volume FROM hub_sales WHERE region_id = ? AND day BETWEEN ? AND ? GROUP BY type_id')
        .all(regionId, start, newest);
      kept.set(key, { version, traded: new Map(rows.map((r) => [r.type_id, { dailyVolume: r.volume / days }])) });
    }
    return kept.get(key).traded;
  }

  return { span, traded };
}
