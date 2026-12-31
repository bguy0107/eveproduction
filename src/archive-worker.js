import { parentPort, workerData } from 'node:worker_threads';
import { PassThrough, Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { userAgent } from './esi.js';
import { THE_FORGE } from './market.js';
import { parseArchive, parseSales } from './archive.js';
import { parseContracts, saveCopies } from './blueprint-copies.js';
import { connect } from './db.js';
import { saveArchives } from './history.js';
import { saveHubSales } from './hubs.js';
import { parseOrders, savePriceDays, stationOrders } from './station-history.js';
import { createReplay, saveReplay } from './sales-gaps.js';
import { STATIONS } from './stations.js';
import { unbunzip } from './unpack.js';
import { toDate } from './history.js';

const HISTORY = 'https://data.everef.net/market-history';
const CONTRACTS = 'https://data.everef.net/public-contracts/public-contracts-latest.v2.tar.bz2';
const ORDERS = 'https://data.everef.net/market-orders/history';

/** Fetches a file and hands the answer to `use`. Tries again when either of them fails. */
async function get(url, use) {
  for (let attempt = 1; ; attempt++) {
    const stop = new AbortController();
    let problem;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': userAgent(workerData.contact) },
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]),
      });
      if (res.ok) return await use(res);
      problem = Object.assign(new Error(`EVE Ref answered ${res.status} for ${url}`), { status: res.status });
      if (res.status < 500 && res.status !== 429) attempt = Infinity;
    } catch (err) {
      problem = new Error(`${err.cause?.message ?? err.message} (${url})`);
    } finally {
      stop.abort(); // `use` may not have needed all of it
    }
    if (attempt >= 4) throw problem;
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
  }
}

/** Unpacks a file while it downloads, and gives it to `parse`. */
const unpack = (url, parse, cores) => get(url, (res) => unbunzip(Readable.fromWeb(res.body), parse, { cores }));
const getLines = (url, parse) => unpack(url, (input) => parse(createInterface({ input })));
const getHistory = (date, parse) => getLines(`${HISTORY}/${date.slice(0, 4)}/market-history-${date}.csv.bz2`, parse);

let db;
const connection = () => (db ??= connect(workerData.dbFile));
let unsaved = []; // files read since the last save
let replay = null; // the day whose sales at the trade hubs are being worked out

const DAY_MS = 24 * 3600_000;

/** EVE Ref's copies of all market orders on a day, oldest first: [{ url, at }]. None when it has no such day. */
async function orderFiles(date) {
  const folder = `${ORDERS}/${date.slice(0, 4)}/${date}`;
  let list;
  try {
    list = await get(`${folder}/index.json`, (res) => res.json());
  } catch (err) {
    if (err.status === 404) return [];
    throw err;
  }
  return list.files.map(({ name }) => /^market-orders-(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)\.v3\.csv\.bz2$/.exec(name)).filter(Boolean)
    .map(([name, day, h, m, s]) => ({ url: `${folder}/${name}`, at: Date.parse(`${day}T${h}:${m}:${s}Z`) })).sort((a, b) => a.at - b.at);
}

const jobs = {
  totals: () => get(`${HISTORY}/totals.json`, (res) => res.json()),
  read: async ({ file: { date, day, total }, typeIds }) => {
    const rows = await getHistory(date, (lines) => parseArchive(lines, THE_FORGE, new Set(typeIds)));
    unsaved.push({ day, total, rows });
  },
  save: async () => {
    await saveArchives(connection(), unsaved);
    unsaved = [];
  },
  /** Reads the last orders of a day at the hubs that lack it. Answers false when EVE Ref has none. */
  readPrices: async ({ file: { date, day, stationIds }, typeIds }) => {
    const last = (await orderFiles(date)).at(-1);
    if (!last) return false;
    const stations = STATIONS.filter((s) => stationIds.includes(s.id));
    unsaved.push({ day, stationIds, rows: await unpack(last.url, (texts) => parseOrders(texts, stations, new Set(typeIds))) });
    return true;
  },
  savePrices: async () => {
    await savePriceDays(connection(), unsaved);
    unsaved = [];
  },
  /** Begins working out a day's sales, and answers the files to read for it, in that order. */
  listReplay: async ({ day }) => {
    replay = createReplay(day);
    const [before, files] = [await orderFiles(toDate(day - 1)), await orderFiles(toDate(day))];
    return files.length ? [...before.slice(-2), ...files] : [];
  },
  readReplay: async ({ file: { url, at }, cores }) => unpack(url, (texts) => replay.add(at, stationOrders(texts, STATIONS)), cores),
  saveReplay: async () => {
    await saveReplay(connection(), replay.result());
    replay = null;
  },
  readHubs: async ({ file: { date, day, total }, typeIds, regionIds }) => {
    unsaved.push({ day, total, rows: await getHistory(date, (lines) => parseSales(lines, new Set(regionIds), new Set(typeIds))) });
  },
  saveHubs: async () => {
    await saveHubSales(connection(), unsaved);
    unsaved = [];
  },
  /** Reads every public contract, and keeps the ones that sell blueprint copies. Answers how many that are. */
  readCopies: async () => {
    const found = await unpack(CONTRACTS, (input) => parseContracts(input.pipe(new PassThrough())));
    saveCopies(connection(), found);
    return found.rows.length;
  },
};

parentPort.on('message', async (message) => {
  try {
    parentPort.postMessage({ result: await jobs[message.kind](message) });
  } catch (err) {
    parentPort.postMessage({ error: err.message });
  }
});
