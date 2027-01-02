import { transaction } from './db.js';
import { createOrderBook } from './market.js';
import { JITA, STATIONS } from './stations.js';
import {
  createArchiveReader, inPortions, median, PERIODS, STRAY_ASK_FACTOR, STRAY_FACTOR, toDate, tradeReader, writeSlowly,
} from './history.js';
import { averageSales, lastDayAt, salesByDay } from './station-sales.js';

const DAY_MS = 24 * 3600_000;
// EVE Ref needs a few minutes to publish the last orders of a day.
const SETTLE_MS = 30 * 60_000;
const FILES_PER_SAVE = 10;
/**
 * How far back to fill in when sales aren't, which bring the prices along. Each day is a download of about 17 MB, so this is kept shorter than the
 * sales in the regions. The change over 90 days needs the price from before they started, and a day or two may be missing.
 */
export const PRICE_DAYS = 93;

const COLUMNS = ['is_buy_order', 'location_id', 'min_volume', 'order_id', 'price', 'type_id', 'volume_remain', 'volume_total', 'issued',
  'duration', 'region_id'];
const LOCATION = COLUMNS.indexOf('location_id'), REGION = COLUMNS.indexOf('region_id');
// Looking up the region of a line takes time, so only one in so many tells whether the last region has passed.
const LINES_PER_CHECK = 500;

/**
 * Gives the orders at some stations in an EVE Ref order file the way EVE's own API has them, a list for each piece of text. Those files list one
 * region after another, by id, so this stops after the last region it needs.
 */
export async function* stationOrders(texts, stations) {
  const wanted = new Map(stations.map(({ id }) => [String(id), id]));
  const lastRegion = Math.max(...stations.map((s) => s.regionId));
  let at = null, rest = '', lines = 0;
  for await (const text of texts) {
    const all = rest + (typeof text === 'string' ? text : text.toString('latin1'));
    const found = [];
    let from = 0, done = false;
    for (let to; (to = all.indexOf('\n', from)) >= 0; from = to + 1) {
      if (!at) {
        const header = all.slice(from, to).trim().split(',');
        at = COLUMNS.map((name) => header.indexOf(name));
        if (at.includes(-1)) throw new Error(`EVE Ref changed its order file layout: ${all.slice(from, to).slice(0, 200)}`);
        continue;
      }
      // Most lines are for other places, so the station is looked at before anything else.
      let start = from;
      for (let n = 0; n < at[LOCATION]; n++) start = all.indexOf(',', start) + 1;
      const location = wanted.get(all.slice(start, all.indexOf(',', start)));
      if (++lines % LINES_PER_CHECK === 0 && Number(all.slice(from, to).split(',')[at[REGION]]) > lastRegion) {
        done = true;
        break;
      }
      if (!location) continue;
      const cells = all.slice(from, to).split(',');
      const [isBuy, , minVolume, orderId, price, typeId, left, total, issued, duration] = at.map((i) => cells[i]);
      found.push({ is_buy_order: isBuy === 'true', location_id: location, min_volume: Number(minVolume), order_id: Number(orderId), price: Number(price),
        type_id: Number(typeId), volume_remain: Number(left), volume_total: Number(total), issued, duration: Number(duration) });
    }
    if (found.length) yield found;
    if (done) return;
    rest = all.slice(from);
  }
}

/** Picks the best prices at some stations out of an EVE Ref order file, as [{ stationId, typeId, sell, buy }]. */
export async function parseOrders(texts, stations, typeIds) {
  const books = stations.map(({ id }) => ({ id, ...createOrderBook(id) }));
  for await (const orders of stationOrders(texts, stations)) for (const { add } of books) add(orders);
  if (books.some(({ book }) => !book.size)) throw new Error('EVE Ref sent an order file without some of the trade hubs');
  return books.flatMap(({ id, book }) => [...book].filter(([typeId]) => typeIds.has(typeId)).map(([typeId, { sell, buy }]) => ({ stationId: id, typeId, sell, buy })));
}

/** The days that still have to be read for one of the trade hubs, newest first, with the hubs that lack them: [{ day, date, stationIds }] */
export function missingPriceDays(db, wanted, now) {
  const have = new Set(db.prepare('SELECT station_id, day FROM station_files').all().map((r) => `${r.station_id}/${r.day}`));
  const newest = Math.floor((now - SETTLE_MS) / DAY_MS) - 1;
  return Array.from({ length: wanted }, (_, i) => newest - i)
    .map((day) => ({ day, date: toDate(day), stationIds: STATIONS.map((s) => s.id).filter((id) => !have.has(`${id}/${day}`)) }))
    .filter((d) => d.stationIds.length);
}

/** Saves order files: [{ day, stationIds, rows }]. As with the other archives, a day only counts once all of it is there. */
export async function savePriceDays(db, files, gapMs) {
  const add = db.prepare('INSERT OR REPLACE INTO station_days VALUES (?, ?, ?, ?, ?)');
  const rows = files.flatMap(({ day, rows }) => rows.map((r) => ({ ...r, day })));
  await writeSlowly(db, rows, (r) => add.run(r.stationId, r.typeId, r.day, r.sell, r.buy), gapMs, (a, b) => a.stationId - b.stationId || a.typeId - b.typeId || a.day - b.day);
  transaction(db, () => {
    const done = db.prepare('INSERT OR REPLACE INTO station_files VALUES (?, ?)');
    for (const { day, stationIds } of files) for (const id of stationIds) done.run(id, day);
  });
}

/** Fills in the daily prices at the trade hubs we don't have yet, from the last orders of each day. Safe to stop and run again. */
export async function importPriceDays(db, { typeIds, wanted = PRICE_DAYS, contact, dbFile, now = Date.now, gapMs = 250,
  reader = createArchiveReader({ contact, dbFile }), log = console.log, onDay = () => {} }) {
  let unsaved = 0;
  let read = 0;
  try {
    const files = missingPriceDays(db, wanted, now());
    if (files.length > 3) log(`Reading ${files.length} days of prices at the trade hubs. This runs in the background.`);
    try {
      for (const [i, file] of files.entries()) {
        // A day EVE Ref has no orders for is tried again next time.
        if (await reader.readPrices(file, typeIds)) { unsaved++; read++; } else log(`EVE Ref has no orders for ${file.date} yet.`);
        if (unsaved === FILES_PER_SAVE) {
          await reader.savePrices();
          unsaved = 0;
        }
        onDay(files.length - i - 1);
        await new Promise((r) => setTimeout(r, gapMs));
      }
    } finally {
      if (unsaved) await reader.savePrices();
    }
    return read;
  } finally {
    await reader.close();
  }
}

/**
 * What one item cost at a trade hub's station, and about how many were sold there, day by day and per period. Covers the same days as
 * the history of its region, so the two can be compared.
 */
export function stationItem(db, station, typeId, now, wanted = 0) {
  const end = lastDayAt(db, station, now);
  const oldest = end - PERIODS.at(-1);
  const prices = db.prepare('SELECT day, sell, buy FROM station_days WHERE station_id = ? AND type_id = ? AND day > ? AND day <= ? ORDER BY day')
    .all(station.id, typeId, oldest, end);
  const read = db.prepare('SELECT day FROM station_files WHERE station_id = ? AND day > ? AND day <= ?').all(station.id, oldest, end).map((r) => r.day);
  const watched = salesByDay(db, station, typeId, oldest + 1, end);
  const sales = watched.filter((d) => d.enough);

  const days = new Map(prices.map(({ day, sell, buy }) => [day, { date: toDate(day), sell, buy }]));
  for (const { day, low, high, sell, buy, share, enough } of watched) {
    days.set(day, { date: toDate(day), sell: null, buy: null, ...days.get(day), ...(enough && { low, high, bySell: sell, byBuy: buy }), share });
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
      return { period, days: read.filter((day) => day > end - period).length, sell: middle(priced, 'sell'), buy: middle(priced, 'buy'),
        ...averageSales(sold) };
    }),
    loading: read.filter((day) => day > end - wanted).length < wanted * 0.95,
  };
}

// Of the days that are compared, the station's prices have to be known for this share, and the item has to have had a price there on this share
const MIN_READ = 0.9, MIN_PRICED = 0.5;

/**
 * How prices at a trade hub's own station moved, for the long lists. Each day counts with its last best price, all days alike, over the same days as
 * compare() in history.js: from 30 days up the last 7 against the whole period, and up to 7 days the period against as many days before it.
 * What was worked out is kept until other days are known.
 *
 * Resolves to { days, known, prices: Map(type -> { average, changePct }) }. days: how many the app has of the station, and known: whether those are
 * enough for this period. Items without a price on enough days aren't in prices. side: 'sell' for the lowest sell orders, 'buy' for the highest buy orders
 */
export function createStationPrices(db) {
  const kept = new Map(); // station/period/side -> { version, answer }, the answer a promise
  return (station, period, side) => {
    const read = db.prepare('SELECT day FROM station_files WHERE station_id = ? ORDER BY day').all(station.id).map((r) => r.day);
    const key = `${station.id}/${period}/${side}`, version = `${read[0]}/${read.at(-1)}/${read.length}`;
    if (kept.get(key)?.version !== version) {
      const answer = pricesOver(db, station, period, side, read);
      kept.set(key, { version, answer });
      answer.catch(() => { if (kept.get(key)?.answer === answer) kept.delete(key); });
    }
    return kept.get(key).answer;
  };
}

async function pricesOver(db, station, period, side, read) {
  const end = read.at(-1), short = period <= 7;
  const recent = short ? [end - period + 1, end] : [end - 6, end];
  const base = short ? [end - 2 * period + 1, end - period] : [end - period + 1, end];
  const length = ([from, to]) => to - from + 1, within = ([from, to]) => (r) => r.day >= from && r.day <= to;
  const enough = (span) => read.filter((day) => within(span)({ day })).length >= length(span) * MIN_READ;
  if (!read.length || !enough(recent) || !enough(base)) return { days: read.length, known: false, prices: new Map() };

  const find = db.prepare(`SELECT day, ${side === 'buy' ? 'buy' : 'sell'} AS price FROM station_days WHERE station_id = ? AND type_id = ? AND day BETWEEN ? AND ?`);
  // Goes from one item to the next, because reading all their days takes long
  const types = db.prepare(`WITH RECURSIVE t (id) AS (SELECT MIN(type_id) FROM station_days WHERE station_id = ?1
    UNION ALL SELECT (SELECT MIN(type_id) FROM station_days WHERE station_id = ?1 AND type_id > t.id) FROM t WHERE t.id IS NOT NULL)
    SELECT id FROM t WHERE id IS NOT NULL`).all(station.id).map((r) => r.id);
  const prices = await inPortions(types, (ids) => ids.flatMap((id) => {
    const all = find.all(station.id, id, base[0], end).filter((r) => r.price > 0);
    if (!all.length) return [];
    // A lone order with a typo says nothing about the price
    const usual = median(all.map((r) => r.price));
    const sound = all.filter((r) => r.price <= usual * STRAY_ASK_FACTOR && r.price >= usual / STRAY_ASK_FACTOR);
    const average = (span) => {
      const some = sound.filter(within(span));
      return some.length >= length(span) * MIN_PRICED ? some.reduce((sum, r) => sum + r.price, 0) / some.length : null;
    };
    const now = average(recent), before = average(base);
    return now && before ? [[id, { average: before, changePct: (now / before - 1) * 100 }]] : [];
  }));
  return { days: read.length, known: true, prices };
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
  const sells = db.prepare('SELECT day, sell FROM station_days WHERE station_id = ? AND type_id = ? AND sell IS NOT NULL AND day >= ? ORDER BY day DESC')
    .all(JITA.id, typeId, Math.floor(now / DAY_MS) - Math.max(...periods) - USUAL_DAYS);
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
