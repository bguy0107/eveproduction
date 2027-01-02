import { getMeta, setMeta, transaction } from './db.js';
import { ARCHIVE_SETTLE_DAYS, createArchiveReader, inPortions, lastPublishedDay, median, PERIODS, STRAY_ASK_FACTOR, toDate, toDay, USUAL_DAYS, USUAL_MIN_TRADES, writeSlowly } from './history.js';
import { createOrderBook } from './market.js';
import { reaching, saveNearBuys } from './reach.js';
import { HUBS } from './stations.js';
import { saveSales } from './station-sales.js';
import { saveSellOrders } from './supply.js';

/*
 * Prices and sales at the trade hubs besides Jita, for the Margin Finder and What To Build. They have tables and jobs of their own, so nothing that
 * goes wrong here can hold up Jita's prices or its sales estimate.
 */

const FILES_PER_SAVE = 10;
// EVE allows 12,000 tokens in 15 minutes for region markets, and Jita and people's orders need most of them. These regions take about 1,100.
const PAGES_AT_ONCE = 4;

// ---- Prices ----

const pricesKey = (stationId) => `hub_prices_at:${stationId}`;
/** When a hub's prices were read, null when they never were */
export const hubPricesAt = (db, stationId) => Number(getMeta(db, pricesKey(stationId))) || null;

export function saveHubPrices(db, stationId, book, { at = Date.now(), near } = {}) {
  transaction(db, () => {
    db.prepare('DELETE FROM hub_prices WHERE station_id = ?').run(stationId);
    const add = db.prepare('INSERT INTO hub_prices VALUES (?, ?, ?, ?)');
    for (const [id, r] of book) add.run(stationId, id, r.sell, r.buy);
    saveSellOrders(db, stationId, book);
    saveNearBuys(db, stationId, book, near);
    setMeta(db, pricesKey(stationId), at);
  });
}

/** Reads the hubs one after another. One that fails keeps its old prices and doesn't stop the others. freshMs: skips those read less than this long ago. trackers: station id -> what estimates its sales, from createTrackers() */
export async function updateHubPrices(db, esi, { freshMs = 0, now = Date.now, trackers = new Map() } = {}) {
  const failed = [];
  let read = 0;
  for (const { id, systemId, short, regionId } of HUBS) {
    if (now() - (hubPricesAt(db, id) ?? 0) < freshMs) continue;
    try {
      const { book, near, add } = createOrderBook(id, { steps: true, reaches: reaching(db, systemId) });
      const tracker = trackers.get(id), reading = tracker?.start(now());
      await esi.eachPage(`/markets/${regionId}/orders?order_type=all`, { concurrency: PAGES_AT_ONCE }, (orders) => { add(orders); reading?.add(orders); });
      if (!book.size) throw new Error('EVE returned no orders');
      saveHubPrices(db, id, book, { at: now(), near });
      if (reading) saveSales(db, id, reading.finish(), tracker.last());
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

/**
 * What materials cost at a hub, for the build cost calculator: { prices, borrowed, supply, elsewhere }. What nobody sells there, or nobody buys, counts at
 * Jita's price instead, because one missing material would leave the cost of everything made with it unknown. Those are in borrowed.
 * What runs out at the hub comes from Jita too.
 * @param supply what is for sale at the hub, from sellSupply()
 * @param jita   from loadMarket()
 */
export function materialPricesAt(hub, supply, jita, side) {
  const prices = new Map(hub), borrowed = new Set();
  for (const [id, p] of jita.prices) {
    if ((hub.get(id)?.[side] ?? null) !== null || p[side] === null) continue;
    prices.set(id, p);
    borrowed.add(id);
  }
  return { prices, borrowed, supply, elsewhere: { prices: jita.prices, supply: jita.supply } };
}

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
  const add = db.prepare('INSERT OR REPLACE INTO hub_sales VALUES (?, ?, ?, ?, ?)');
  await writeSlowly(db, files.flatMap((f) => f.rows), (r) => add.run(r.regionId, r.day, r.typeId, r.volume, r.average), gapMs,
    (a, b) => a.regionId - b.regionId || a.typeId - b.typeId || a.day - b.day);
  transaction(db, () => {
    const done = db.prepare('INSERT OR REPLACE INTO hub_files VALUES (?, ?, ?)');
    for (const { day, total } of files) for (const id of REGION_IDS) done.run(id, day, total);
  });
}

/** Fills in the days of sales we don't have yet. Safe to stop and run again. */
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
    return files.length;
  } finally {
    await reader.close();
  }
}

/** How many of each item sell a day in a region: type -> number, or null for regions whose sales the app doesn't have */
export function regionDailySales(db, regionId, typeIds, period) {
  const { newest } = db.prepare('SELECT MAX(day) AS newest FROM hub_files WHERE region_id = ?').get(regionId);
  const { days } = db.prepare('SELECT COUNT(*) AS days FROM hub_files WHERE region_id = ? AND day > ?').get(regionId, newest - period);
  const sold = days ? new Map(db.prepare(`SELECT type_id, SUM(volume) AS volume FROM hub_sales WHERE region_id = ? AND type_id IN (SELECT value FROM json_each(?))
    AND day > ? GROUP BY type_id`).all(regionId, JSON.stringify(typeIds), newest - period).map((r) => [r.type_id, r.volume / days])) : null;
  return new Map(typeIds.map((id) => [id, sold && (sold.get(id) ?? 0)]));
}

/** How one item sold in the region of a trade hub besides Jita, in the form of what createHistory() answers for The Forge. EVE Ref's lowest and highest prices aren't kept. */
export function regionItem(db, { regionId }, typeId, now) {
  const end = db.prepare('SELECT MAX(day) AS day FROM hub_files WHERE region_id = ?').get(regionId).day ?? lastPublishedDay(now) - ARCHIVE_SETTLE_DAYS;
  const oldest = end - PERIODS.at(-1);
  const read = db.prepare('SELECT day FROM hub_files WHERE region_id = ? AND day > ?').all(regionId, oldest).map((r) => r.day);
  const rows = db.prepare('SELECT day, average, volume FROM hub_sales WHERE region_id = ? AND type_id = ? AND day > ? AND volume > 0 ORDER BY day').all(regionId, typeId, oldest);
  /** The average price over the days from one to another, weighted by what sold */
  const average = (from, to) => {
    const some = rows.filter((r) => r.day >= from && r.day <= to), units = some.reduce((sum, r) => sum + r.volume, 0);
    return units ? some.reduce((sum, r) => sum + r.average * r.volume, 0) / units : null;
  };
  return {
    lastDay: toDate(end),
    days: rows.map(({ day, ...r }) => ({ date: toDate(day), ...r, highest: null, lowest: null })),
    periods: PERIODS.map((period) => {
      const start = end - period + 1, days = read.filter((day) => day >= start).length, short = period <= 7;
      // As for The Forge: short periods are compared with the days before them, and from longer ones the last week with all of it.
      const recent = short ? average(start, end) : average(end - 6, end), base = short ? average(start - period, start - 1) : average(start, end);
      return { period, days, dailyVolume: days ? rows.filter((r) => r.day >= start).reduce((sum, r) => sum + r.volume, 0) / days : null,
        average: average(start, end), lowest: null, highest: null, changePct: recent && base ? (recent / base - 1) * 100 : null };
    }),
  };
}

/** Reads how much each item sells in a hub's region. The archives change about once a day, so each answer is kept until they do. */
export function createHubTrades(db) {
  const kept = new Map(); // what was worked out -> { version, value }, the value a promise
  /** The items that ever sold in a region. Goes from one item to the next, because reading all their days takes long. */
  const typesIn = (regionId) => db.prepare(`WITH RECURSIVE t (id) AS (SELECT MIN(type_id) FROM hub_sales WHERE region_id = ?1
    UNION ALL SELECT (SELECT MIN(type_id) FROM hub_sales WHERE region_id = ?1 AND type_id > t.id) FROM t WHERE t.id IS NOT NULL)
    SELECT id FROM t WHERE id IS NOT NULL`).all(regionId).map((r) => r.id);
  const files = (regionId) => db.prepare(`SELECT MIN(day) AS oldest, MAX(day) AS newest, COUNT(*) AS days, TOTAL(total) AS size
    FROM hub_files WHERE region_id = ?`).get(regionId);
  function once(key, { newest, days, size }, work) {
    const version = `${newest}/${days}/${size}`;
    if (kept.get(key)?.version !== version) {
      const value = work();
      kept.set(key, { version, value });
      value.catch(() => { if (kept.get(key)?.value === value) kept.delete(key); });
    }
    return kept.get(key).value;
  }

  /**
   * How far the sales of a region go: { periods, archive }, for offering only the periods they cover.
   * wanted: how many days this server fills in
   */
  function span(regionId, wanted) {
    const { days, oldest, newest } = files(regionId);
    return { periods: days ? PERIODS.filter((p) => oldest <= newest - p + 1) : [],
      archive: wanted ? { days, oldest: days ? toDate(oldest) : null, wanted } : null };
  }

  /**
   * How items traded over the last `period` archived days: type -> { dailyVolume, average, changePct }, with the same meaning as from
   * compare() for The Forge. Items that didn't sell in that time aren't in it.
   */
  function traded(regionId, period) {
    const known = files(regionId);
    return once(`${regionId}/${period}`, known, () => {
      const start = known.newest - period + 1;
      // A day that isn't there isn't counted as one without sales.
      const { days } = db.prepare('SELECT COUNT(*) AS days FROM hub_files WHERE region_id = ? AND day BETWEEN ? AND ?').get(regionId, start, known.newest);
      const short = period <= 7;
      const recent = short ? start : known.newest - 6;
      const base = short ? [start - period, start - 1] : [start, known.newest];
      const read = db.prepare(`SELECT type_id, SUM(volume) FILTER (WHERE day >= ?1) AS volume,
          SUM(average * volume) FILTER (WHERE day >= ?1) / SUM(volume) FILTER (WHERE day >= ?1) AS average,
          SUM(average * volume) FILTER (WHERE day >= ?2) / SUM(volume) FILTER (WHERE day >= ?2) AS recent,
          SUM(average * volume) FILTER (WHERE day BETWEEN ?3 AND ?4) / SUM(volume) FILTER (WHERE day BETWEEN ?3 AND ?4) AS base
        FROM hub_sales WHERE region_id = ?5 AND type_id IN (SELECT value FROM json_each(?8)) AND day BETWEEN ?6 AND ?7 AND volume > 0 GROUP BY type_id`);
      return inPortions(typesIn(regionId), (ids) => read.all(start, recent, ...base, regionId, Math.min(start, base[0]), known.newest, JSON.stringify(ids))
        .filter((r) => r.volume).map((r) => [r.type_id, { dailyVolume: r.volume / days, average: r.average,
          changePct: r.recent && r.base ? (r.recent / r.base - 1) * 100 : null }]));
    });
  }

  /** What each item usually trades for in a region: the middle price of the last month, for items traded on enough days */
  function usual(regionId) {
    const known = files(regionId);
    return once(`${regionId}/usual`, known, () => {
      const read = db.prepare('SELECT average FROM hub_sales WHERE region_id = ? AND type_id = ? AND day > ? AND volume > 0 AND average IS NOT NULL');
      return inPortions(typesIn(regionId), (ids) => ids.flatMap((id) => {
        const days = read.all(regionId, id, known.newest - USUAL_DAYS);
        return days.length >= USUAL_MIN_TRADES ? [[id, median(days.map((d) => d.average))]] : [];
      }));
    });
  }

  /** The usual price of items whose lowest sell price at a hub is more than `factor` times what people pay. The rest are left out. */
  const overpriced = async (regionId, prices, factor = STRAY_ASK_FACTOR) => new Map([...await usual(regionId)].filter(([id, price]) => prices.get(id)?.sell > price * factor));

  /**
   * How far the average sale price of a few items in a region moved over each period, in percent: type -> [{ period, changePct }]. Each end
   * is the middle one of the three traded days closest to it, so one stray sale doesn't count. Null when there aren't three within half a week.
   */
  function changes(regionId, typeIds, periods) {
    const { newest } = files(regionId);
    const near = (end) => Array.from({ length: 7 }, (_, i) => end - 3 + i);
    const days = newest === null ? [] : [0, ...periods].flatMap((p) => near(newest - p));
    const rows = db.prepare(`SELECT type_id, day, average FROM hub_sales WHERE region_id = ? AND day IN (SELECT value FROM json_each(?))
      AND type_id IN (SELECT value FROM json_each(?)) AND volume > 0 AND average > 0`).all(regionId, JSON.stringify([...new Set(days)]), JSON.stringify(typeIds));
    const byType = Map.groupBy(rows, (r) => r.type_id);
    return new Map(typeIds.map((id) => {
      const priceAt = (end) => {
        const closest = (byType.get(id) ?? []).filter((r) => Math.abs(r.day - end) <= 3).sort((a, b) => Math.abs(a.day - end) - Math.abs(b.day - end)).slice(0, 3);
        return closest.length === 3 ? median(closest.map((r) => r.average)) : null;
      };
      const now = priceAt(newest);
      return [id, periods.map((period) => {
        const then = now && priceAt(newest - period);
        return { period, changePct: then ? (now / then - 1) * 100 : null };
      })];
    }));
  }

  return { span, traded, overpriced, changes };
}
