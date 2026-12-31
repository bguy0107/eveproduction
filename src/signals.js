import { inPortions, median, tradeReader, tradedTypes } from './history.js';

const YEAR = 365;
/** An item is listed while its price is at most this many percent above its lowest of the year. */
export const NEAR_LOW_PCT = 10;
/** Units a day over the last SALES_DAYS days. Items that sell less are left out, and so are those that sold on fewer than half of these days. */
export const MIN_SOLD = 1;
export const SALES_DAYS = 30;
// A price is the middle one of this many days with sales, so a single stray sale is never a low.
const PRICE_DAYS = 3;
// The first sale has to be from the first weeks of the year. Newer items have no yearly low, and neither has any item while its history loads.
const START_DAYS = 30;
// An item that last sold longer ago than this has no price now.
const LAST_SALE_DAYS = 7;

/**
 * Where an item's price is in its range of the past year, or null when that isn't known or it rarely sells.
 * days: the days with sales in the year up to `end`, oldest first: [{ day, average, volume }]
 */
export function yearRange(days, end) {
  const recent = days.filter((d) => d.day > end - SALES_DAYS);
  const dailyVolume = recent.reduce((sum, d) => sum + d.volume, 0) / SALES_DAYS;
  if (dailyVolume < MIN_SOLD || recent.length < SALES_DAYS / 2) return null;
  if (days[0].day > end - YEAR + START_DAYS || days.at(-1).day <= end - LAST_SALE_DAYS) return null;
  const prices = days.slice(PRICE_DAYS - 1).map((_, i) => median(days.slice(i, i + PRICE_DAYS).map((d) => d.average)));
  const price = prices.at(-1), low = prices.reduce((a, b) => Math.min(a, b)), high = prices.reduce((a, b) => Math.max(a, b));
  return { price, low, high, aboveLowPct: (price / low - 1) * 100, belowHighPct: (1 - price / high) * 100,
    dailyVolume, lastVolume: days.at(-1).volume, lastDay: days.at(-1).day };
}

// Prices of the year only change when a day is added. EVE's own API adds those item by item, so this is worked out again after a while.
const KEEP_MS = 3600_000;

/** Finds the items near their lowest price of the year, for everyone at once. */
export function createSignals(db) {
  let found = null; // { data, version, at, rows }
  let working = null;
  let failedAt = -Infinity;

  const versionNow = () => JSON.stringify(db.prepare('SELECT MAX(day) AS newest, COUNT(*) AS files, TOTAL(total) AS size FROM history_files').get());

  async function work(data, now) {
    const version = versionNow(), read = tradeReader(db, now);
    const soldLately = db.prepare('SELECT TOTAL(volume) AS sold FROM history_days WHERE type_id = ? AND day > ? AND day <= ?');
    const year = db.prepare('SELECT day, average, volume FROM history_days WHERE type_id = ? AND day > ? AND day <= ? AND volume > 0 ORDER BY day');
    const rows = await inPortions(tradedTypes(data), (ids) => ids.flatMap((typeId) => {
      const end = read.newestDay(typeId);
      // Most items are ruled out by this, without reading their year.
      if (end === null || soldLately.get(typeId, end - SALES_DAYS, end).sold < MIN_SOLD * SALES_DAYS) return [];
      const range = yearRange(year.all(typeId, end - YEAR, end), end);
      return range && range.aboveLowPct <= NEAR_LOW_PCT ? [[typeId, range]] : [];
    }));
    found = { data, version, at: now, rows };
  }

  /** Starts working it out again when that is due. Answers with the promise while it runs. */
  function refresh(data, now) {
    if (working) return working;
    if (found?.data === data && now - found.at < KEEP_MS && found.version === versionNow()) return null;
    working = work(data, now).finally(() => { working = null; });
    return working;
  }

  return {
    /** Item -> yearRange() of those near their low. Waits the first time, and later answers with what is known meanwhile. */
    async rows(data, now) {
      const work = refresh(data, now);
      if (work && !found) await work;
      else work?.catch(() => {});
      return found.rows;
    },
    /** How many there are, for the menu, and since when. Never waits: the count is null until it was worked out once. */
    count(data, now) {
      if (data?.types.size && now - failedAt > KEEP_MS / 60) refresh(data, now)?.catch((err) => { failedAt = now; console.error(`Market Signals: ${err.message}`); });
      return { count: found?.rows.size ?? null, at: found?.at ?? null };
    },
  };
}
