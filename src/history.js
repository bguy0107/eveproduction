import { Worker } from 'node:worker_threads';
import { transaction } from './db.js';
import { THE_FORGE } from './market.js';
import { atMost } from './patience.js';
import { buildableTypes, isListed } from './inventory.js';

const DAY_MS = 24 * 3600_000;
// EVE publishes each finished day at about 11:05 UTC on the next one.
const PUBLISHED_AT_MS = 11 * 3600_000 + 5 * 60_000;
// EVE allows about 100 history requests a minute. Staying well under leaves room for retries.
const REQUEST_GAP_MS = 1000;
// How long a page waits for newer days when older ones can be shown.
const PATIENCE_MS = 5000;

// Slow sellers don't trade every day. A price this many days old still counts as the price at that time.
const LAST_TRADE_DAYS = 14;
// What an item usually trades for is the middle price of the days traded in this many days, if there are enough.
export const USUAL_DAYS = 30;
export const USUAL_MIN_TRADES = 5;
// A day further from the usual price than this many times is taken for a stray sale.
export const STRAY_FACTOR = 2;

// EVE Ref's newest files are still being filled in. EVE's own API covers those days.
export const ARCHIVE_SETTLE_DAYS = 2;
const FILES_PER_SAVE = 10;

/** The spans people can compare, in days. */
export const PERIODS = [1, 3, 7, 30, 60, 90, 180, 365, 730, 1095];

// Days are stored as whole numbers counted from 1970, which keeps three years of rows small.
export const toDay = (date) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
export const toDate = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** The newest day EVE had published at a given moment. */
export const lastPublishedDay = (now) => Math.floor((now - PUBLISHED_AT_MS) / DAY_MS) - 1;
/** When EVE publishes a day. */
export const publishedAt = (day) => (day + 1) * DAY_MS + PUBLISHED_AT_MS;

const rowWriter = (db) => {
  const add = db.prepare('INSERT OR REPLACE INTO history_days VALUES (?, ?, ?, ?, ?, ?)');
  return (r) => add.run(r.typeId, r.day, r.average, r.highest, r.lowest, r.volume);
};

/** Saves one item's history from EVE's own API, which goes back a little over a year. */
export function saveHistory(db, typeId, rows, now, refreshAfter) {
  const days = rows.map((r) => ({ ...r, typeId, day: toDay(r.date) }));
  const to = lastPublishedDay(now);
  // Missing days before the first row may only mean that EVE's list starts there.
  const from = days.length ? Math.min(...days.map((d) => d.day)) : to + 1;
  transaction(db, () => {
    days.forEach(rowWriter(db));
    db.prepare(`INSERT INTO history_types VALUES (?, ?, ?, ?) ON CONFLICT (type_id) DO UPDATE SET
      refresh_after = excluded.refresh_after, covered_from = MIN(covered_from, excluded.covered_from),
      covered_to = excluded.covered_to`).run(typeId, refreshAfter, from, to);
  });
}

/**
 * How items traded over the last `period` days: average price, sales per day, and how the price moved.
 * Over a week, that is the last 7 days against the period's average. Up to a week, it is the period against
 * the same number of days before it, because 7 days can't be compared with themselves. A day nobody traded counts as zero sales; a day we have no data for isn't counted.
 * end: the last of those days, when that isn't the newest one EVE has published
 */
export function compare(db, typeIds, period, now, end = lastPublishedDay(now)) {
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

/** How many of each item sell a day in The Forge, as the Margin Finder counts it: type -> number, or null while nothing is known */
export function dailySales(db, typeIds, period, now) {
  const published = lastPublishedDay(now);
  const end = Math.min(db.prepare('SELECT MAX(day) AS day FROM history_files').get().day ?? published, published);
  // Items read from EVE itself can have newer days than the archives.
  const newer = new Set(db.prepare('SELECT type_id FROM history_types WHERE covered_to >= ?').all(end).map((r) => r.type_id));
  const sold = [...compare(db, typeIds.filter((id) => !newer.has(id)), period, now, end), ...compare(db, typeIds.filter((id) => newer.has(id)), period, now)];
  return new Map(sold.map(([id, { dailyVolume }]) => [id, dailyVolume]));
}

// An asking price this many times the usual price isn't what the item is worth. Often it is a lone order with a typo.
export const STRAY_ASK_FACTOR = 10;
// The pages about what to build and invent are stricter, because their best profits are at the top: the few sellers left often ask several times what anyone pays.
export const BUILD_ASK_FACTOR = 3;

export const median = (numbers) => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Reads the days an item was traded, newest first, and the newest day we know about. Remembers its answers, so make
 * one per page and share it.
 */
export function tradeReader(db, now) {
  const published = lastPublishedDay(now);
  const archivedTo = db.prepare('SELECT MAX(day) AS day FROM history_files').get().day;
  const coveredTo = db.prepare('SELECT covered_to AS day FROM history_types WHERE type_id = ?');
  const trades = db.prepare(`SELECT day, average FROM history_days
    WHERE type_id = ? AND day > ? AND day <= ? AND volume > 0 ORDER BY day DESC`);
  const known = new Map();
  const remember = (key, read) => {
    if (!known.has(key)) known.set(key, read());
    return known.get(key);
  };
  return {
    /** Null when our newest day is too old to say anything about now. */
    newestDay(typeId) {
      return remember(typeId, () => {
        const day = Math.min(published, Math.max(coveredTo.get(typeId)?.day ?? 0, archivedTo ?? 0));
        return day < published - LAST_TRADE_DAYS ? null : day;
      });
    },
    /** The month of trades up to a day, or null when that is too few to know the usual price. */
    month(typeId, to) {
      return remember(`${typeId}/${to}`, () => {
        const rows = trades.all(typeId, to - USUAL_DAYS, to);
        return rows.length < USUAL_MIN_TRADES ? null : rows;
      });
    },
  };
}

/** The usual price of items whose Jita asking price is more than `factor` times what people pay. The rest are left out. */
export function overpriced(db, typeIds, now, jitaPrices, read = tradeReader(db, now), factor = STRAY_ASK_FACTOR) {
  const out = new Map();
  for (const typeId of new Set(typeIds)) {
    const ask = jitaPrices.get(typeId)?.sell;
    const day = ask ? read.newestDay(typeId) : null;
    const rows = day && read.month(typeId, day);
    if (!rows) continue;
    const usual = median(rows.map((r) => r.average));
    if (ask > usual * factor) out.set(typeId, usual);
  }
  return out;
}

/**
 * How much each item's price moved over the last `period` days, in percent. Items without a dependable price at both
 * ends are left out.
 *
 * One day's average can be nonsense: someone sells a single item to a 0.01 ISK buy order, and an item worth millions
 * seems to have lost everything. So a day only counts when it is close to what the item usually trades for around
 * then. A real crash or spike is told from a stray sale by the last three days traded all being close to today's Jita
 * price. From 3 days up, each end is the middle one of three such days.
 */
export function priceChanges(db, typeIds, period, now, jitaPrices = new Map(), read = tradeReader(db, now)) {
  const between = (rows, after, upTo) => rows.filter((r) => r.day > after && r.day <= upTo);
  const near = (price, usual) => price >= usual / STRAY_FACTOR && price <= usual * STRAY_FACTOR;
  const samples = Math.min(period, 3);

  const out = new Map();
  for (const typeId of new Set(typeIds)) {
    // Counts back from the newest day we have, so an item whose update is still queued doesn't look unchanged.
    const end = read.newestDay(typeId);
    if (end === null) continue;
    const start = end - period;
    /** The price on `day`, from trades after `after`, or null when too little was traded to tell. */
    const priceOn = (day, after, known) => {
      const around = read.month(typeId, Math.min(end, day + USUAL_DAYS / 2));
      if (!around) return null;
      const usual = [median(around.map((r) => r.average))];
      if (known && around.slice(0, 3).every((r) => near(r.average, known))) usual.push(known);
      const steady = between(around, after, day).filter((r) => usual.some((u) => near(r.average, u))).slice(0, samples);
      return steady.length ? median(steady.map((r) => r.average)) : null;
    };
    const latest = priceOn(end, start, jitaPrices.get(typeId)?.sell);
    const before = latest && priceOn(start, start - LAST_TRADE_DAYS);
    if (latest && before) out.set(typeId, (latest / before - 1) * 100);
  }
  return out;
}

// How many items are looked up in one go. Other requests wait meanwhile, so this is kept short.
const TYPES_PER_READ = 200;

/** Goes through the items in portions, and lets other requests in between. */
export async function inPortions(typeIds, read, size = TYPES_PER_READ) {
  const out = new Map();
  for (let i = 0; i < typeIds.length; i += size) {
    if (i) await new Promise((r) => setImmediate(r));
    for (const [id, value] of read(typeIds.slice(i, i + size))) out.set(id, value);
  }
  return out;
}

/**
 * Reads how everything that can be built, or everything on the market, has traded. Most of it is only known from the archives, which change about
 * once a day, so that part is worked out once and shared by everyone until they do.
 */
export function createSharedTrades(db) {
  const kept = new Map(); // what was worked out -> { version, promise }
  function once(key, version, work) {
    const known = kept.get(key);
    if (known && known.version.every((v, i) => v === version[i])) return known.promise;
    const entry = { version, promise: work() };
    kept.set(key, entry);
    entry.promise.catch(() => { if (kept.get(key) === entry) kept.delete(key); });
    return entry.promise;
  }
  const archives = () => db.prepare('SELECT MAX(day) AS newest, COUNT(*) AS files, TOTAL(total) AS size FROM history_files').get();

  return {
    /**
     * Same answers as compare(). Items only known from the archives count back from the newest day those have.
     * everything: covers all items the market trades, instead of only those that can be built
     */
    async compare(data, period, now, { everything = false } = {}) {
      const { newest, files, size } = archives();
      const published = lastPublishedDay(now);
      const end = Math.min(newest ?? published, published);
      const types = everything ? tradedTypes(data) : buildableTypes(data);
      const archived = await once(`${everything ? 'all' : 'buildable'}/${period}`, [data, end, files, size], () =>
        inPortions(types, (ids) => compare(db, ids, period, now, end)));
      // Items read from EVE itself are few, and can have newer days.
      const newer = new Set(db.prepare('SELECT type_id FROM history_types WHERE covered_to >= ?').all(end).map((r) => r.type_id));
      return new Map([...archived, ...compare(db, types.filter((id) => newer.has(id)), period, now)]);
    },
    /** Same answers as overpriced(). */
    async overpriced(data, prices, now, factor = STRAY_ASK_FACTOR) {
      const { files, size } = archives();
      return once(`usual/${factor}`, [data, prices, lastPublishedDay(now), files, size], () => {
        const read = tradeReader(db, now);
        return inPortions(buildableTypes(data), (ids) => overpriced(db, ids, now, prices, read, factor));
      });
    },
  };
}

/**
 * The periods worth offering: those that start on a day we have prices for, for at least half of the items. Newer
 * items never have older prices, so asking for all of them would hide a period forever.
 */
export function availablePeriods(db, typeIds, now) {
  const oldest = db.prepare(`SELECT (SELECT MIN(day) FROM history_days WHERE type_id = value) AS day FROM json_each(?)`)
    .all(JSON.stringify([...new Set(typeIds)])).map((r) => r.day).filter((day) => day !== null);
  const end = lastPublishedDay(now);
  return PERIODS.filter((period) => oldest.length && oldest.filter((day) => day <= end - period).length >= oldest.length / 2);
}

/** The period to show: the one asked for if it is on offer, else the longest shorter one, else the shortest. */
export const closestPeriod = (available, wanted) =>
  available.findLast((p) => p <= wanted) ?? available[0] ?? wanted;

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

/** What people here could build and what they hold. Buildable items go first, because What To Build shows those too. */
export function typesToFollow(db, data) {
  const fromBlueprints = db.prepare('SELECT DISTINCT type_id FROM blueprints').all()
    .map((b) => data.recipes.get(b.type_id)?.productId).filter(Boolean);
  const held = db.prepare('SELECT DISTINCT type_id FROM assets').all()
    .map((a) => a.type_id);
  const buildable = (id) => data.recipeByProduct.has(id);
  return [...new Set([...fromBlueprints, ...held.filter(buildable), ...held])].filter((id) => followed(data, id));
}

/** Everything the market trades, except blueprints, which only sell as originals at a fixed price. */
export const tradedTypes = (data) => [...data.types.keys()].filter((id) => followed(data, id));

// ---- Older history, from EVE Ref's daily archives ----

/** Which archived days still have to be read, newest first. totals: { 'YYYY-MM-DD': rows in that file } */
export function missingDays(db, totals, historyDays, now) {
  const have = new Map(db.prepare('SELECT day, total FROM history_files WHERE all_items = 1').all().map((r) => [r.day, r.total]));
  const newest = lastPublishedDay(now);
  const settled = newest - ARCHIVE_SETTLE_DAYS;
  // The price at the start of the longest period needs the days before it too
  const oldest = newest - historyDays - USUAL_DAYS;
  return Object.entries(totals)
    .map(([date, total]) => ({ date, day: toDay(date), total }))
    // EVE Ref completes past files later on. A changed total means there is more to read.
    .filter((f) => f.day <= settled && f.day > oldest && have.get(f.day) !== f.total)
    .sort((a, b) => b.day - a.day);
}

// How many rows are written in one go. The web server can't write meanwhile, so this is kept short.
const ROWS_PER_WRITE = 500;
const WRITE_GAP_MS = 20;

/** Writes rows in small portions, sorted the way their table is stored. For most that is by item. */
export async function writeSlowly(db, rows, write, gapMs = WRITE_GAP_MS, order = (a, b) => a.typeId - b.typeId || a.day - b.day) {
  rows.sort(order);
  for (let i = 0; i < rows.length; i += ROWS_PER_WRITE) {
    transaction(db, () => rows.slice(i, i + ROWS_PER_WRITE).forEach(write));
    await new Promise((r) => setTimeout(r, gapMs));
  }
}

/**
 * Saves archive files: [{ day, total, rows }]. Each item's days are stored together, so writing several files at once
 * takes hardly more disk work than writing one. A day only counts as read at the very end, so if this is cut short,
 * those files are simply read again.
 */
export async function saveArchives(db, files, gapMs) {
  await writeSlowly(db, files.flatMap((f) => f.rows), rowWriter(db), gapMs);
  transaction(db, () => {
    const add = db.prepare('INSERT OR REPLACE INTO history_files VALUES (?, ?, 1)');
    for (const { day, total } of files) add.run(day, total);
  });
}

// What the worker keeps at most, in MB. It never needs half of it, but without a limit it lets a lot of garbage pile up.
const WORKER_MEMORY = 400;

/** Downloads, unpacks and saves in a worker, because each of those would hold up the web pages. */
export function createArchiveReader({ contact, dbFile }) {
  const worker = new Worker(new URL('./archive-worker.js', import.meta.url),
    { workerData: { contact, dbFile }, resourceLimits: { maxOldGenerationSizeMb: WORKER_MEMORY } });
  let crash = null; // a worker that crashed never answers again
  worker.on('error', (err) => { crash = err; });
  const ask = (message) => new Promise((resolve, reject) => {
    if (crash) return reject(crash);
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
    read: (file, typeIds) => ask({ kind: 'read', file, typeIds }),
    save: () => ask({ kind: 'save' }),
    readPrices: (file, typeIds) => ask({ kind: 'readPrices', file, typeIds }),
    savePrices: () => ask({ kind: 'savePrices' }),
    listReplay: (day) => ask({ kind: 'listReplay', day }),
    readReplay: (file, cores) => ask({ kind: 'readReplay', file, cores }),
    saveReplay: () => ask({ kind: 'saveReplay' }),
    readHubs: (file, typeIds, regionIds) => ask({ kind: 'readHubs', file, typeIds, regionIds }),
    saveHubs: () => ask({ kind: 'saveHubs' }),
    readCopies: () => ask({ kind: 'readCopies' }),
    close: () => worker.terminate(),
  };
}

/**
 * Fills in the days we don't have yet. Safe to stop and run again. The reader keeps what it has read until it is told
 * to save, which happens every `filesPerSave` files.
 */
export async function importArchives(db, { typeIds, historyDays, contact, dbFile, now = Date.now, gapMs = 250,
  filesPerSave = FILES_PER_SAVE, reader = createArchiveReader({ contact, dbFile }), log = console.log, onDay = () => {} }) {
  try {
    const files = missingDays(db, await reader.totals(), historyDays, now());
    if (files.length > 3) log(`Reading ${files.length} days of older market history. This runs in the background.`);
    let unsaved = 0;
    const save = async () => {
      if (unsaved) await reader.save();
      unsaved = 0;
    };
    try {
      for (const [i, file] of files.entries()) {
        await reader.read(file, typeIds);
        unsaved++;
        if (unsaved === filesPerSave) await save();
        onDay(files.length - i - 1);
        if ((i + 1) % 100 === 0) log(`Older market history: ${i + 1} of ${files.length} days, back to ${file.date}.`);
        await new Promise((r) => setTimeout(r, gapMs));
      }
    } finally {
      await save(); // a failed download doesn't undo the ones before it
    }
    return files.length;
  } finally {
    await reader.close();
  }
}

/** How far back the stored archives go, for telling people while they are still being read. */
export function archiveProgress(db, historyDays, now) {
  const { days, oldest } = db.prepare('SELECT COUNT(*) AS days, MIN(day) AS oldest FROM history_files WHERE day > ? AND all_items = 1')
    .get(lastPublishedDay(now) - historyDays);
  return { days, oldest: oldest === null ? null : toDate(oldest) };
}
