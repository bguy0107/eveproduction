import { inPortions, median, STRAY_FACTOR, tradeReader, tradedTypes } from './history.js';
import { JITA } from './stations.js';

const YEAR = 365;
/** An item is listed while its price is within this many percent of its lowest or highest of the year. */
export const NEAR_PCT = 3;
/** An item within this many percent of both had a steady price all year. A yearly high also needs sales this close to it. */
export const STEADY_PCT = 10;
/** Units a day over the last SALES_DAYS days. Items that sell less are left out, and so are those that sold on fewer than half of these days. */
export const MIN_SOLD = 1;
export const SALES_DAYS = 30;
// A price is the middle one of this many days with sales, so a single stray sale is never a low.
const PRICE_DAYS = 3;
// What an item usually sells for around a day is the middle price of this many days with sales. A price that lasts for more than half of them is a real one.
const USUAL_SALES = 9;
// The first sale has to be from the first weeks of the year. Newer items have no yearly low, and neither has any item while its history loads.
const START_DAYS = 30;
// An item that last sold longer ago than this has no price now.
const LAST_SALE_DAYS = 7;

const near = (price, usual) => price >= usual / STRAY_FACTOR && price <= usual * STRAY_FACTOR;

/**
 * Leaves out the days whose price is far from what the item usually sold for around then, such as when someone sold a pile to a 0.01 ISK buy
 * order. A day only has to fit the sales up to it or the sales from it on, so both sides of a lasting drop or rise stay.
 */
export function withoutOdd(days) {
  const prices = days.map((d) => d.average);
  if (near(Math.max(...prices), Math.min(...prices))) return days;
  const last = Math.max(days.length - USUAL_SALES, 0);
  const usual = Array.from({ length: last + 1 }, (_, i) => median(prices.slice(i, i + USUAL_SALES))); // from each day on
  return days.filter((d, i) => near(d.average, usual[Math.min(i, last)]) || near(d.average, usual[Math.max(i - USUAL_SALES + 1, 0)]));
}

const middles = (days) => days.slice(PRICE_DAYS - 1).map((_, i) => median(days.slice(i, i + PRICE_DAYS).map((d) => d.average)));

/**
 * What an item sold for lately and at most and least in the past year, or null when that isn't known or it rarely sells.
 * newPrice: what it sold for on the last days when those were all left out as odd. Only today's price can tell whether that is real.
 * days: the days with sales in the year up to `end`, oldest first: [{ day, average, volume }]
 */
export function yearRange(days, end) {
  const recent = days.filter((d) => d.day > end - SALES_DAYS);
  const dailyVolume = recent.reduce((sum, d) => sum + d.volume, 0) / SALES_DAYS;
  if (dailyVolume < MIN_SOLD || recent.length < SALES_DAYS / 2) return null;
  if (days[0].day > end - YEAR + START_DAYS || days.at(-1).day <= end - LAST_SALE_DAYS) return null;
  const usual = withoutOdd(days), prices = middles(usual);
  if (!prices.length) return null;
  const latest = days.slice(-PRICE_DAYS), newPrice = latest.some((d) => usual.includes(d)) ? null : median(latest.map((d) => d.average));
  const price = prices.at(-1), low = prices.reduce((a, b) => Math.min(a, b)), high = prices.reduce((a, b) => Math.max(a, b));
  return { price, low, high, newPrice, dailyVolume, lastVolume: days.at(-1).volume, lastDay: days.at(-1).day };
}

/** The same with its new price counted, if today's price agrees that it is real. */
function settle({ newPrice, ...range }, sell) {
  if (newPrice === null || !sell || !near(newPrice, sell)) return range;
  return { ...range, price: newPrice, low: Math.min(range.low, newPrice), high: Math.max(range.high, newPrice) };
}

/**
 * Whether an item is near its yearly 'low' or 'high' now, and how many percent above that it is (negative when below), or null when it is near neither.
 * sell: the lowest sell order at the station. One within STEADY_PCT of both had a steady price all year, which is no signal.
 *
 * Sell orders usually ask more than what an item trades for. So one that is near the low says enough, also when it is even lower. For a high
 * people must have paid about that much too, and an order far above it only asks for more than anyone paid.
 */
export function signalOf({ price, low, high }, sell) {
  if (!sell) return null;
  const share = NEAR_PCT / 100, wide = STEADY_PCT / 100;
  if (sell <= low * (1 + wide) && sell >= high * (1 - wide)) return null;
  if (sell <= low * (1 + share)) return { status: 'low', offPct: (sell / low - 1) * 100 };
  return sell >= high * (1 - share) && sell <= high * (1 + share) && price >= high * (1 - wide) ? { status: 'high', offPct: (sell / high - 1) * 100 } : null;
}

// Prices of the year only change when a day is added. EVE's own API adds those item by item, so this is worked out again after a while.
const KEEP_MS = 3600_000;
// Each takes a whole year of days, so fewer at a time than usual.
const TYPES_PER_READ = 50;

const newestFiles = 'MAX(day) AS newest, COUNT(*) AS files, TOTAL(total) AS size';

/** Where the sales around Jita are: { version, reader }. version changes when there are new ones, and reader(now) tells how to read an item. */
const forgeSales = (db) => ({
  version: () => db.prepare(`SELECT ${newestFiles} FROM history_files`).get(),
  reader(now) {
    const { newestDay } = tradeReader(db, now);
    const sold = db.prepare('SELECT TOTAL(volume) AS sold FROM history_days WHERE type_id = ? AND day > ? AND day <= ?');
    const days = db.prepare('SELECT day, average, volume FROM history_days WHERE type_id = ? AND day > ? AND day <= ? AND volume > 0 ORDER BY day');
    return { newestDay, sold: (...asked) => sold.get(...asked).sold, days: (...asked) => days.all(...asked) };
  },
});

/** The same for the region of another trade hub. */
function hubSales(db, regionId) {
  const version = () => db.prepare(`SELECT ${newestFiles} FROM hub_files WHERE region_id = ?`).get(regionId);
  return { version, reader() {
    const { newest } = version();
    const sold = db.prepare('SELECT TOTAL(volume) AS sold FROM hub_sales WHERE region_id = ? AND type_id = ? AND day > ? AND day <= ?');
    const days = db.prepare(`SELECT day, average, volume FROM hub_sales WHERE region_id = ? AND type_id = ? AND day > ? AND day <= ?
      AND volume > 0 AND average > 0 ORDER BY day`);
    return { newestDay: () => newest, sold: (...asked) => sold.get(regionId, ...asked).sold, days: (...asked) => days.all(regionId, ...asked) };
  } };
}

/** How many days of the past year the app has the sales of a trade hub's region for: { days, wanted } */
export function hubYear(db, regionId) {
  const { days } = db.prepare(`SELECT COUNT(*) AS days FROM hub_files WHERE region_id = ?1
    AND day > (SELECT MAX(day) FROM hub_files WHERE region_id = ?1) - ?2`).get(regionId, YEAR);
  return { days, wanted: YEAR };
}

/** Finds the items near their lowest or highest price of the year at one station, for everyone at once. */
function stationSignals({ version, reader }) {
  let found = null; // { data, version, at, ranges }, with the yearRange() of every item that has one
  let matched = null; // { ranges, prices, rows }
  let working = null;
  let failedAt = -Infinity;

  const versionNow = () => JSON.stringify(version());

  async function work(data, now) {
    const version = versionNow(), read = reader(now);
    const ranges = await inPortions(tradedTypes(data), (ids) => ids.flatMap((typeId) => {
      const end = read.newestDay(typeId);
      // Most items are ruled out by this, without reading their year.
      if (end === null || read.sold(typeId, end - SALES_DAYS, end) < MIN_SOLD * SALES_DAYS) return [];
      const range = yearRange(read.days(typeId, end - YEAR, end), end);
      return range ? [[typeId, range]] : [];
    }), TYPES_PER_READ);
    found = { data, version, at: now, ranges };
  }

  /** Starts working it out again when that is due. Answers with the promise while it runs. */
  function refresh(data, now) {
    if (working) return working;
    if (found?.data === data && now - found.at < KEEP_MS && found.version === versionNow()) return null;
    working = work(data, now).finally(() => { working = null; });
    return working;
  }

  /** Only compares again when there is something new to compare. */
  function match(prices) {
    const { ranges } = found;
    if (matched?.ranges !== ranges || matched.prices !== prices) {
      const rows = new Map();
      for (const [typeId, range] of ranges) {
        const sell = prices.get(typeId)?.sell, settled = settle(range, sell), signal = signalOf(settled, sell);
        if (signal) rows.set(typeId, { ...signal, sell, ...settled });
      }
      matched = { ranges, prices, rows };
    }
    return matched.rows;
  }

  return {
    /** Item -> its signal, lowest sell price and yearRange(). Waits the first time, and later answers with what is known meanwhile. */
    async rows(data, prices, now) {
      const work = refresh(data, now);
      if (work && !found) await work;
      else work?.catch(() => {});
      return match(prices);
    },
    /** How many there are, for the menu, and since when. Never waits: the count is null until it was worked out once. */
    count(data, prices, now) {
      if (data?.types.size && now - failedAt > KEEP_MS / 60) refresh(data, now)?.catch((err) => { failedAt = now; console.error(`Market Signals: ${err.message}`); });
      return { count: found ? match(prices).size : null, at: found?.at ?? null };
    },
    at: () => found?.at ?? null,
  };
}

/**
 * The same for every station the app has prices for. Each is only worked out once someone looks at it.
 * prices: item -> { sell } at that station, the same Map until they are read again
 */
export function createSignals(db) {
  const stations = new Map(); // id -> stationSignals()
  function at(station) {
    if (!stations.has(station.id)) stations.set(station.id, stationSignals(station === JITA ? forgeSales(db) : hubSales(db, station.regionId)));
    return stations.get(station.id);
  }
  return {
    rows: (station, ...asked) => at(station).rows(...asked),
    count: (station, ...asked) => at(station).count(...asked),
    /** Changes when any of them was worked out again, so an open page shows it. */
    version: () => [...stations].map(([id, s]) => `${id}:${s.at()}`).join(),
  };
}
