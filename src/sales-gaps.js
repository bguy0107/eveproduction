import { availableParallelism } from 'node:os';
import { transaction } from './db.js';
import { STATIONS } from './stations.js';
import { createArchiveReader, toDate, writeSlowly } from './history.js';
import { addSold, bestPrices, createSalesTracker, DAY_MINUTES, MAX_GAP_MS, watchedDays } from './station-sales.js';

const DAY_MS = 24 * 3600_000;
// EVE Ref needs a few minutes to publish the last orders of a day.
const SETTLE_MS = 30 * 60_000;
// Shorter gaps are bridged without losing anything, so a day below this has a real one.
const COMPLETE_MINUTES = 23 * 60;
// EVE Ref has a copy every 30 minutes, but sometimes skips a few.
const REPLAY_GAP_MS = 2.5 * 3600_000;
// One day is a download of about 850 MB, for all trade hubs at once. After a longer outage than this, only the newest days are filled in.
const MOST_DAYS = 365;
const FILES_A_DAY = 50;
const MAX_FAILURES = 3;
// More hardly helps, because the orders are compared on a single one.
const MAX_CORES = 4;
// The last copy of a day is from its last hour, or it isn't complete.
const LAST_COPY_MS = 3600_000;
const SHOWN_DAYS = 7;
const YEAR_DAYS = 365;

/**
 * The days whose sales weren't watched all the way at every trade hub, newest first. `wanted` is how many past days to have. When it is
 * null, that is every day since the app first watched, because each one is a large download.
 */
export function daysToFill(db, wanted, now) {
  const newest = Math.floor((now - SETTLE_MS) / DAY_MS) - 1;
  const { first } = db.prepare('SELECT MIN(day) AS first FROM station_sales_days').get();
  const oldest = wanted === null ? Math.max(first ?? Infinity, newest - MOST_DAYS + 1) : newest - wanted + 1;
  const known = watchedDays(db, oldest === Infinity ? newest : oldest, newest);
  const days = [];
  for (let day = newest; day >= oldest; day--) {
    const d = known.get(day);
    if (!d?.filled && !(d?.minutes >= COMPLETE_MINUTES)) days.push(day);
  }
  return days;
}

/**
 * Works out one day's sales from copies of the orders, given in order of time. It takes two from the day before: one to
 * compare the first of the day with, and one to know which orders were already missing then.
 */
export function createReplay(day, stations = STATIONS) {
  const hubs = stations.map(({ id }) => ({ stationId: id, tracker: createSalesTracker({ stationId: id, maxGapMs: REPLAY_GAP_MS }), sold: new Map(), minutes: 0 }));
  return {
    /** Reads one copy. The orders come in small lists, because all of them at once need a lot of memory. */
    async add(at, lists) {
      const readings = hubs.map(({ tracker }) => tracker.start(at));
      for await (const orders of lists) for (const reading of readings) reading.add(orders);
      if (readings.some((r) => !r.size())) throw new Error('EVE Ref sent an order file without some of the trade hubs');
      for (const [i, hub] of hubs.entries()) {
        const found = readings[i].finish();
        if (!found || found.to < day * DAY_MS) continue;
        hub.minutes += (found.to - found.from) / 60_000;
        for (const [typeId, { low, high, buyLow, buyHigh }] of found.sold) addSold(hub.sold, typeId, low, high, buyLow, buyHigh);
      }
    },
    /** prices are those at the end of the day, or null when it has no copy from then */
    result: () => ({ day, hubs: hubs.map(({ stationId, tracker, sold, minutes }) => {
      const last = tracker.last();
      return { stationId, sold, minutes: Math.min(minutes, DAY_MINUTES), prices: last?.at >= (day + 1) * DAY_MS - LAST_COPY_MS ? bestPrices(last.orders) : null };
    }) }),
  };
}

/**
 * Replaces what was counted at each hub on a day, unless that covers more of it. Either way the day isn't tried again. A few rows are written
 * at a time, and the day only counts at the end, so one that is cut short is worked out again.
 */
export async function saveReplay(db, { day, hubs }, gapMs) {
  for (const { stationId, sold, minutes, prices } of hubs) {
    const before = db.prepare('SELECT minutes, outdated FROM station_sales_days WHERE station_id = ? AND day = ?').get(stationId, day);
    const better = !before || before.outdated || minutes > before.minutes;
    if (better) {
      const old = db.prepare('SELECT 1 FROM station_sales WHERE station_id = ? AND type_id = ? AND day = ?');
      const drop = db.prepare('DELETE FROM station_sales WHERE station_id = ? AND type_id = ? AND day = ?');
      const add = db.prepare('INSERT OR REPLACE INTO station_sales VALUES (?, ?, ?, ?, ?, ?, ?)');
      const rows = [...sold].filter(([, s]) => s.high).map(([typeId, s]) => ({ typeId, day, ...s }));
      const gone = itemsAt(db, stationId).filter((typeId) => !sold.get(typeId)?.high && old.get(stationId, typeId, day)).map((typeId) => ({ typeId, day, gone: true }));
      await writeSlowly(db, [...rows, ...gone], (r) => (r.gone ? drop.run(stationId, r.typeId, day)
        : add.run(stationId, r.typeId, day, r.low, r.high, r.buyLow ?? 0, r.buyHigh ?? 0)), gapMs);
    }
    if (prices) {
      const add = db.prepare('INSERT OR REPLACE INTO station_days VALUES (?, ?, ?, ?, ?)');
      await writeSlowly(db, [...prices].map(([typeId, p]) => ({ typeId, day, ...p })), (r) => add.run(stationId, r.typeId, day, r.sell, r.buy), gapMs);
    }
    transaction(db, () => {
      if (prices) db.prepare('INSERT OR REPLACE INTO station_files VALUES (?, ?)').run(stationId, day);
      db.prepare('INSERT OR REPLACE INTO station_sales_days VALUES (?, ?, ?, 1, 0)').run(stationId, day, better ? minutes : before.minutes);
    });
  }
}

/** The items with estimated sales at a station. Goes from one item to the next, because reading all their days takes long. */
const itemsAt = (db, stationId) => db.prepare(`WITH RECURSIVE t (id) AS (SELECT MIN(type_id) FROM station_sales WHERE station_id = ?1
  UNION ALL SELECT (SELECT MIN(type_id) FROM station_sales WHERE station_id = ?1 AND type_id > t.id) FROM t WHERE t.id IS NOT NULL)
  SELECT id FROM t WHERE id IS NOT NULL`).all(stationId).map((r) => r.id);

/** Fills in missed days from EVE Ref's copies of the orders, one day at a time. It goes as fast as it can while `idle` says that nobody uses the app. */
export function createGapFiller({ db, wanted, contact, dbFile, now = Date.now, log = console.log, gapMs = 250, idle = () => false,
  openReader = () => createArchiveReader({ contact, dbFile }) }) {
  let filling = null;
  const failed = new Set();

  async function fillDay(reader, day, onFile) {
    const files = await reader.listReplay(day);
    // Without the end of the day, it is too early. A day further back won't get any better.
    const ended = files.length && files.at(-1).at >= (day + 1) * DAY_MS - LAST_COPY_MS;
    if (!ended && day >= Math.floor(now() / DAY_MS) - 2) {
      log(`EVE Ref doesn't have all orders of ${toDate(day)} yet.`);
      return false;
    }
    let failures = 0;
    for (const [i, file] of files.entries()) {
      try {
        await reader.readReplay(file, idle() ? Math.min(availableParallelism(), MAX_CORES) : 1);
        failures = 0;
      } catch (err) {
        // The files around one that can't be read make up for it.
        if (++failures === MAX_FAILURES) throw err;
      }
      onFile(files.length - i - 1);
      if (!idle()) await new Promise((r) => setTimeout(r, gapMs));
    }
    await reader.saveReplay();
    return true;
  }

  return {
    /** The day being filled in right now, or null. */
    filling: () => filling,
    pending: () => daysToFill(db, wanted, now()),
    /**
     * onFile is told how many files are left after each. Answers how many days were filled in. inTurn runs one day's
     * work: many days take hours, so other loads get a turn in between.
     */
    async run(onFile = () => {}, inTurn = (job) => job()) {
      const tried = new Set();
      // Asked again for each day, so that a new gap goes before older ones. A day that failed before goes last.
      const waiting = () => {
        const days = daysToFill(db, wanted, now()).filter((day) => !tried.has(day));
        return [...days.filter((day) => !failed.has(day)), ...days.filter((day) => failed.has(day))];
      };
      const count = waiting().length;
      if (count) log(`Filling in sales at the trade hubs for ${count} day${count > 1 ? 's' : ''} that weren't watched all the way.`);
      let filled = 0;
      for (let days = waiting(); days.length; days = waiting()) {
        const [day] = days;
        tried.add(day);
        await inTurn(async () => {
          const reader = openReader();
          filling = day;
          try {
            if (await fillDay(reader, day, (left) => onFile((days.length - 1) * FILES_A_DAY + left))) filled++;
            failed.delete(day);
          } catch (err) {
            failed.add(day);
            throw err;
          } finally {
            filling = null;
            await reader.close();
          }
        });
      }
      return filled;
    },
  };
}

/**
 * How complete the readings of the orders at the trade hubs are: { complete, of, hubs, recent, rebuilding, days }. A day is as complete as the hub that was
 * read least. complete is how many of the past `of` days are, hubs the same for each hub alone, recent the percentage of yesterday and today so far that was read, and rebuilding is how
 * many finished days still have hours to fill in.
 * Null when they were never read. pending: the days still to be filled in; filling: the one under way.
 */
export function orderIntegrity(db, now, { pending = [], filling = null, fills = true } = {}) {
  const today = Math.floor(now / DAY_MS);
  const { first } = db.prepare('SELECT MIN(day) AS first FROM station_sales_days').get();
  const { at, hubs } = db.prepare('SELECT MIN(at) AS at, COUNT(*) AS hubs FROM station_readings').get();
  if (first === null && !hubs) return null;
  const readAt = hubs === STATIONS.length ? at : 0;
  const known = watchedDays(db, today - YEAR_DAYS, today);
  // The time since the last reading only counts with the next one. By then it may turn out to be a gap.
  const upTo = now - readAt <= MAX_GAP_MS ? Math.max(readAt, today * DAY_MS) : now;
  const days = [];
  const rebuild = new Set(pending);
  for (let day = today; day >= Math.max(first ?? today, today - SHOWN_DAYS + 1); day--) {
    const of = day === today ? (upTo - day * DAY_MS) / 60_000 : DAY_MINUTES;
    const { minutes = 0, filled = 0 } = known.get(day) ?? {};
    const watched = Math.min(minutes, of);
    const gap = of - watched >= DAY_MINUTES - COMPLETE_MINUTES;
    const state = day === today ? (gap && fills ? 'later' : 'today')
      : day === filling ? 'filling' : pending.includes(day) || (gap && fills && !filled && day === today - 1) ? 'waiting'
        : gap ? 'incomplete' : filled ? 'filled' : 'live';
    if (state === 'waiting') rebuild.add(day); // yesterday isn't pending until its last copies are out
    days.push({ date: toDate(day), watched, of, state });
  }
  // The year always counts in full, so that days without any readings show.
  let complete = 0;
  for (let day = today - YEAR_DAYS; day < today; day++) if (known.get(day)?.minutes >= COMPLETE_MINUTES) complete++;
  const each = new Map(db.prepare(`SELECT station_id AS id, COUNT(*) AS days FROM station_sales_days
    WHERE day >= ? AND day < ? AND minutes >= ? AND NOT outdated GROUP BY station_id`).all(today - YEAR_DAYS, today, COMPLETE_MINUTES).map((r) => [r.id, r.days]));
  const recent = days.slice(0, 2);
  const sum = (key) => recent.reduce((all, d) => all + d[key], 0);
  return { complete, of: YEAR_DAYS, hubs: STATIONS.map(({ id, short }) => ({ name: short, complete: each.get(id) ?? 0 })), recent: sum('of') ? Math.round(sum('watched') / sum('of') * 100) : 100, rebuilding: rebuild.size, days };
}
