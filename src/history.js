import { Worker } from 'node:worker_threads';
import { transaction } from './db.js';
import { THE_FORGE } from './market.js';
import { atMost } from './patience.js';
import { isListed } from './inventory.js';

const DAY_MS = 24 * 3600_000;
// EVE publishes each finished day at about 11:05 UTC on the next one.
const PUBLISHED_AT_MS = 11 * 3600_000 + 5 * 60_000;
// EVE allows about 100 history requests a minute. Staying well under leaves room for retries.
const REQUEST_GAP_MS = 1000;
// How long a page waits for newer days when older ones can be shown.
const PATIENCE_MS = 5000;

// Slow sellers don't trade every day. A price this many days old still counts as the price at that time.
const LAST_TRADE_DAYS = 14;

// EVE Ref's newest files are still being filled in. EVE's own API covers those days.
const ARCHIVE_SETTLE_DAYS = 2;

/** The spans people can compare, in days. */
export const PERIODS = [1, 3, 7, 30, 60, 90, 180, 365, 730, 1095];

// Days are stored as whole numbers counted from 1970, which keeps three years of rows small.
export const toDay = (date) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
export const toDate = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** The newest day EVE had published at a given moment. */
export const lastPublishedDay = (now) => Math.floor((now - PUBLISHED_AT_MS) / DAY_MS) - 1;

const addRows = (db, rows) => {
  const add = db.prepare('INSERT OR REPLACE INTO history_days VALUES (?, ?, ?, ?, ?, ?)');
  for (const r of rows) add.run(r.typeId, r.day, r.average, r.highest, r.lowest, r.volume);
};

/** Saves one item's history from EVE's own API, which goes back a little over a year. */
export function saveHistory(db, typeId, rows, now, refreshAfter) {
  const days = rows.map((r) => ({ ...r, typeId, day: toDay(r.date) }));
  const to = lastPublishedDay(now);
  // Missing days before the first row may only mean that EVE's list starts there.
  const from = days.length ? Math.min(...days.map((d) => d.day)) : to + 1;
  transaction(db, () => {
    addRows(db, days);
    db.prepare(`INSERT INTO history_types VALUES (?, ?, ?, ?) ON CONFLICT (type_id) DO UPDATE SET
      refresh_after = excluded.refresh_after, covered_from = MIN(covered_from, excluded.covered_from),
      covered_to = excluded.covered_to`).run(typeId, refreshAfter, from, to);
  });
}

/**
 * How items traded over the last `period` days: average price, sales per day, and how the price moved.
 * Over a week, that is the last 7 days against the period's average. Up to a week, it is the period against
 * the same number of days before it, because 7 days can't be compared with themselves. A day nobody traded counts as zero sales; a day we have no data for isn't counted.
 */
export function compare(db, typeIds, period, now) {
  const end = lastPublishedDay(now);
  const start = end - period + 1;
  const ids = JSON.stringify([...typeIds]);
  const archived = db.prepare('SELECT day FROM history_files WHERE day BETWEEN ? AND ? ORDER BY day').all(start, end)
    .map((r) => r.day);
  const archivedUpTo = new Array(period + 1).fill(0); // archivedUpTo[n]: archived days among the first n
  const has = new Set(archived);
  for (let i = 0; i < period; i++) archivedUpTo[i + 1] = archivedUpTo[i] + (has.has(start + i) ? 1 : 0);

  const covered = new Map(db.prepare(`SELECT type_id, covered_from AS "from", covered_to AS "to" FROM history_types
    WHERE type_id IN (SELECT value FROM json_each(?))`).all(ids).map((r) => [r.type_id, r]));
  const coveredDays = (typeId) => {
    const own = covered.get(typeId);
    const from = own ? Math.max(own.from, start) : 0;
    const to = own ? Math.min(own.to, end) : -1;
    if (to < from) return archivedUpTo[period];
    return (to - from + 1) + archivedUpTo[from - start] + (archivedUpTo[period] - archivedUpTo[to - start + 1]);
  };

  const short = period <= 7;
  // The two spans whose prices are compared: [first day, last day]
  const latest = short ? [start, end] : [end - 6, end];
  const base = short ? [start - period, start - 1] : [start, end];
  const within = 'day BETWEEN ? AND ?';
  const traded = new Map(db.prepare(`SELECT type_id, SUM(volume) FILTER (WHERE day >= ?) AS volume,
      SUM(average * volume) FILTER (WHERE day >= ?) / SUM(volume) FILTER (WHERE day >= ?) AS average,
      MIN(lowest) FILTER (WHERE day >= ?) AS lowest, MAX(highest) FILTER (WHERE day >= ?) AS highest,
      SUM(average * volume) FILTER (WHERE ${within}) / SUM(volume) FILTER (WHERE ${within}) AS recent,
      SUM(average * volume) FILTER (WHERE ${within}) / SUM(volume) FILTER (WHERE ${within}) AS base
    FROM history_days WHERE type_id IN (SELECT value FROM json_each(?)) AND day BETWEEN ? AND ? AND volume > 0
    GROUP BY type_id`)
    .all(start, start, start, start, start, ...latest, ...latest, ...base, ...base, ids, Math.min(start, base[0]), end).map((r) => [r.type_id, r]));

  const out = new Map();
  for (const typeId of typeIds) {
    const days = coveredDays(typeId);
    const t = traded.get(typeId);
    out.set(typeId, {
      period, days,
      dailyVolume: days ? (t?.volume ?? 0) / days : null,
      average: t?.average ?? null, lowest: t?.lowest ?? null, highest: t?.highest ?? null,
      recent: t?.recent ?? null,
      changePct: t?.recent && t.base ? (t.recent / t.base - 1) * 100 : null,
    });
  }
  return out;
}

/**
 * How much each item's price moved over the last `period` days, in percent: the latest daily average against the one
 * from `period` days earlier. Items that haven't traded since then, or have no price from back then, are left out.
 */
export function priceChanges(db, typeIds, period, now) {
  const published = lastPublishedDay(now);
  const archivedTo = db.prepare('SELECT MAX(day) AS day FROM history_files').get().day;
  const coveredTo = db.prepare('SELECT covered_to AS day FROM history_types WHERE type_id = ?');
  const lastTrade = db.prepare(`SELECT average FROM history_days
    WHERE type_id = ? AND day > ? AND day <= ? AND volume > 0 ORDER BY day DESC LIMIT 1`);
  const out = new Map();
  for (const typeId of new Set(typeIds)) {
    // Counts back from the newest day we have, so an item whose update is still queued doesn't look unchanged.
    const end = Math.min(published, Math.max(coveredTo.get(typeId)?.day ?? 0, archivedTo ?? 0));
    if (end < published - LAST_TRADE_DAYS) continue;
    const start = end - period;
    const latest = lastTrade.get(typeId, start, end)?.average;
    const before = lastTrade.get(typeId, start - LAST_TRADE_DAYS, start)?.average;
    if (latest && before) out.set(typeId, (latest / before - 1) * 100);
  }
  return out;
}

/** How many of these items are sold on the market but haven't had their history downloaded yet. */
export function historyPending(db, data, typeIds) {
  const known = new Set(db.prepare('SELECT type_id FROM history_types').all().map((r) => r.type_id));
  return [...new Set(typeIds)].filter((id) => followed(data, id) && !known.has(id)).length;
}

export function createHistory({ db, esi, now = Date.now, gapMs = REQUEST_GAP_MS, patienceMs = PATIENCE_MS }) {
  const waiting = [];         // { typeId, resolve, reject }
  const inFlight = new Map(); // type -> promise, so nobody asks twice
  let working = false;

  const isFresh = (typeId) =>
    db.prepare('SELECT refresh_after FROM history_types WHERE type_id = ?').get(typeId)?.refresh_after > now();

  async function download(typeId) {
    let rows = [];
    let expires = 0;
    try {
      ({ data: rows, expires } = await esi.request(`/markets/${THE_FORGE}/history?type_id=${typeId}`));
    } catch (err) {
      // Items that can't be traded on the market have no history.
      if (err.status !== 404 && err.status !== 400) throw err;
      expires = now() + DAY_MS;
    }
    saveHistory(db, typeId, rows, now(), Math.max(expires, now() + 3600_000));
  }

  async function work() {
    if (working) return;
    working = true;
    while (waiting.length) {
      const { typeId, resolve, reject } = waiting.shift();
      await download(typeId).then(resolve, reject);
      inFlight.delete(typeId);
      await new Promise((r) => setTimeout(r, gapMs));
    }
    working = false;
  }

  /** Queues a download. Urgent ones, for someone looking at the item, go first. */
  function fetchType(typeId, urgent = false) {
    if (inFlight.has(typeId)) {
      const at = waiting.findIndex((w) => w.typeId === typeId);
      if (urgent && at > 0) waiting.unshift(...waiting.splice(at, 1));
      return inFlight.get(typeId);
    }
    const promise = new Promise((resolve, reject) => {
      waiting[urgent ? 'unshift' : 'push']({ typeId, resolve, reject });
    });
    inFlight.set(typeId, promise);
    work();
    return promise;
  }

  return {
    /** Everything known about one item, after downloading what is missing or out of date. */
    async item(typeId) {
      const rows = () => db.prepare(`SELECT day, average, highest, lowest, volume FROM history_days
        WHERE type_id = ? AND day > ? ORDER BY day`).all(typeId, lastPublishedDay(now()) - PERIODS.at(-1));
      if (!isFresh(typeId)) {
        try {
          const download = fetchType(typeId, true);
          await (rows().length ? atMost(patienceMs, download) : download);
        } catch (err) {
          if (!rows().length) throw err; // older history is better than none
        }
      }
      return {
        lastDay: toDate(lastPublishedDay(now())),
        days: rows().map(({ day, ...r }) => ({ date: toDate(day), ...r })),
        periods: PERIODS.map((p) => compare(db, [typeId], p, now()).get(typeId)),
      };
    },

    /** Refreshes the given items that are due, one after another. */
    async refresh(typeIds) {
      const due = [...new Set(typeIds)].filter((id) => !isFresh(id));
      const results = await Promise.allSettled(due.map((id) => fetchType(id)));
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length) throw new Error(`${failed.length} of ${due.length} items failed: ${failed[0].reason.message}`);
      return due.length;
    },
  };
}

const followed = (data, typeId) => isListed(data.types.get(typeId)) && Boolean(data.types.get(typeId).marketGroupId);

/** What people here could build and what they hold. Buildable items go first, because "What to build" needs those. */
export function typesToFollow(db, data) {
  const fromBlueprints = db.prepare('SELECT DISTINCT type_id FROM blueprints').all()
    .map((b) => data.recipes.get(b.type_id)?.productId).filter(Boolean);
  const held = db.prepare('SELECT DISTINCT type_id FROM assets').all()
    .map((a) => a.type_id);
  const buildable = (id) => data.recipeByProduct.has(id);
  return [...new Set([...fromBlueprints, ...held.filter(buildable), ...held])].filter((id) => followed(data, id));
}

// ---- Older history, from EVE Ref's daily archives ----

/** Which archived days still have to be read, newest first. totals: { 'YYYY-MM-DD': rows in that file } */
export function missingDays(db, totals, historyDays, now) {
  const have = new Map(db.prepare('SELECT day, total FROM history_files').all().map((r) => [r.day, r.total]));
  const newest = lastPublishedDay(now);
  const settled = newest - ARCHIVE_SETTLE_DAYS;
  return Object.entries(totals)
    .map(([date, total]) => ({ date, day: toDay(date), total }))
    // EVE Ref completes past files later on. A changed total means there is more to read.
    .filter((f) => f.day <= settled && f.day > newest - historyDays && have.get(f.day) !== f.total)
    .sort((a, b) => b.day - a.day);
}

export function saveArchive(db, { day, total }, rows) {
  transaction(db, () => {
    addRows(db, rows);
    db.prepare('INSERT OR REPLACE INTO history_files VALUES (?, ?)').run(day, total);
  });
}

/** Unpacking is heavy, so it happens in a worker and the web pages stay quick. */
function createArchiveReader(contact) {
  const worker = new Worker(new URL('./archive-worker.js', import.meta.url), { workerData: { contact } });
  const ask = (message) => new Promise((resolve, reject) => {
    const done = (settle, value) => {
      worker.off('message', onMessage);
      worker.off('error', onError);
      settle(value);
    };
    const onMessage = (m) => (m.error ? done(reject, new Error(m.error)) : done(resolve, m.result));
    const onError = (err) => done(reject, err);
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.postMessage(message);
  });
  return {
    totals: () => ask({ kind: 'totals' }),
    day: (date, typeIds) => ask({ kind: 'day', date, typeIds }),
    close: () => worker.terminate(),
  };
}

/** Fills in the days we don't have yet, one file at a time. Safe to stop and run again. */
export async function importArchives(db, { typeIds, historyDays, contact, now = Date.now, gapMs = 250,
  reader = createArchiveReader(contact), log = console.log }) {
  try {
    const files = missingDays(db, await reader.totals(), historyDays, now());
    if (files.length > 3) log(`Reading ${files.length} days of older market history. This runs in the background.`);
    for (const [i, file] of files.entries()) {
      saveArchive(db, file, await reader.day(file.date, typeIds));
      if ((i + 1) % 100 === 0) log(`Older market history: ${i + 1} of ${files.length} days, back to ${file.date}.`);
      await new Promise((r) => setTimeout(r, gapMs));
    }
    return files.length;
  } finally {
    await reader.close();
  }
}

/** How far back the stored archives go, for telling people while they are still being read. */
export function archiveProgress(db, historyDays, now) {
  const { days, oldest } = db.prepare('SELECT COUNT(*) AS days, MIN(day) AS oldest FROM history_files WHERE day > ?')
    .get(lastPublishedDay(now) - historyDays);
  return { days, oldest: oldest === null ? null : toDate(oldest) };
}
