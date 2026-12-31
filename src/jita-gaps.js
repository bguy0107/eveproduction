import { transaction } from './db.js';
import { createArchiveReader, toDate } from './history.js';
import { addSold, createSalesTracker, DAY_MINUTES, MAX_GAP_MS, watchedDays } from './jita-sales.js';

const DAY_MS = 24 * 3600_000;
// EVE Ref needs a few minutes to publish the last orders of a day.
const SETTLE_MS = 30 * 60_000;
// Shorter gaps are bridged without losing anything, so a day below this has a real one.
const COMPLETE_MINUTES = 23 * 60;
// EVE Ref has a copy every 30 minutes, but sometimes skips a few.
const REPLAY_GAP_MS = 2.5 * 3600_000;
// One day is a download of about 350 MB. After a longer outage than this, only the newest days are filled in.
const MOST_DAYS = 365;
const FILES_A_DAY = 50;
const MAX_FAILURES = 3;
const SHOWN_DAYS = 7;
const YEAR_DAYS = 365;

/**
 * The days whose sales weren't watched all the way, newest first. `wanted` is how many past days to have. When it is
 * null, that is every day since the app first watched, because each one is a large download.
 */
export function daysToFill(db, wanted, now) {
  const newest = Math.floor((now - SETTLE_MS) / DAY_MS) - 1;
  const { first } = db.prepare('SELECT MIN(day) AS first FROM jita_sales_days').get();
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
export function createReplay(day) {
  const tracker = createSalesTracker({ maxGapMs: REPLAY_GAP_MS });
  const sold = new Map();
  let minutes = 0;
  return {
    /** Reads one copy. The orders are taken one by one, because a list of them all needs a lot of memory. */
    async add(at, orders) {
      const reading = tracker.start(at);
      let count = 0;
      for await (const order of orders) {
        reading.add([order]);
        count++;
      }
      if (!count) throw new Error('EVE Ref sent an order file without Jita');
      const found = reading.finish();
      if (!found || found.to < day * DAY_MS) return;
      minutes += (found.to - found.from) / 60_000;
      for (const [typeId, { low, high }] of found.sold) addSold(sold, typeId, low, high);
    },
    result: () => ({ day, sold, minutes: Math.min(minutes, DAY_MINUTES) }),
  };
}

/** Replaces what was counted for a day, unless that covers more of it. Either way the day isn't tried again. */
export function saveReplay(db, { day, sold, minutes }) {
  // Finding these goes through the whole table, so it is done before anything is locked.
  const old = db.prepare('SELECT type_id FROM jita_sales WHERE day = ?').all(day);
  transaction(db, () => {
    const before = db.prepare('SELECT minutes FROM jita_sales_days WHERE day = ?').get(day)?.minutes ?? 0;
    const better = minutes > before;
    db.prepare('INSERT OR REPLACE INTO jita_sales_days (day, minutes, filled) VALUES (?, ?, 1)').run(day, better ? minutes : before);
    if (!better) return;
    const drop = db.prepare('DELETE FROM jita_sales WHERE type_id = ? AND day = ?');
    for (const { type_id: id } of old) drop.run(id, day);
    const add = db.prepare('INSERT OR REPLACE INTO jita_sales VALUES (?, ?, ?, ?)');
    for (const [typeId, { low, high }] of sold) add.run(typeId, day, low, high);
  });
}

/** Fills in missed days from EVE Ref's copies of the orders, one day at a time. */
export function createGapFiller({ db, wanted, contact, dbFile, now = Date.now, log = console.log, gapMs = 250,
  openReader = () => createArchiveReader({ contact, dbFile }) }) {
  let filling = null;
  const failed = new Set();

  async function fillDay(reader, day, onFile) {
    const files = await reader.listReplay(day);
    // Without the end of the day, it is too early. A day further back won't get any better.
    const ended = files.length && files.at(-1).at >= (day + 1) * DAY_MS - 3600_000;
    if (!ended && day >= Math.floor(now() / DAY_MS) - 2) {
      log(`EVE Ref doesn't have all Jita orders of ${toDate(day)} yet.`);
      return false;
    }
    let failures = 0;
    for (const [i, file] of files.entries()) {
      try {
        await reader.readReplay(file);
        failures = 0;
      } catch (err) {
        // The files around one that can't be read make up for it.
        if (++failures === MAX_FAILURES) throw err;
      }
      onFile(files.length - i - 1);
      await new Promise((r) => setTimeout(r, gapMs));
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
      if (count) log(`Filling in Jita sales for ${count} day${count > 1 ? 's' : ''} that weren't watched all the way.`);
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
 * How complete the readings of the Jita orders are: { percent, recent, rebuilding, days }. percent covers the past
 * 365 days and today so far, recent only yesterday and today, and rebuilding is how many finished days still have hours to fill in.
 * Null when they were never read. pending: the days still to be filled in; filling: the one under way.
 */
export function orderIntegrity(db, now, { pending = [], filling = null, fills = true } = {}) {
  const today = Math.floor(now / DAY_MS);
  const { first } = db.prepare('SELECT MIN(day) AS first FROM jita_sales_days').get();
  const readAt = db.prepare('SELECT at FROM jita_reading').get()?.at ?? 0;
  if (first === null && !readAt) return null;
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
  let had = days[0].watched, gaps = 0;
  for (let day = today - YEAR_DAYS; day < today; day++) {
    const minutes = Math.min(known.get(day)?.minutes ?? 0, DAY_MINUTES);
    had += minutes;
    if (minutes < COMPLETE_MINUTES) gaps++;
  }
  const year = Math.round(had / (YEAR_DAYS * DAY_MINUTES + days[0].of) * 100);
  const recent = days.slice(0, 2);
  const sum = (key) => recent.reduce((all, d) => all + d[key], 0);
  return { percent: gaps ? Math.min(year, 99) : year, recent: sum('of') ? Math.round(sum('watched') / sum('of') * 100) : 100, rebuilding: rebuild.size, days };
}
