import { parentPort, workerData } from 'node:worker_threads';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import unbzip2 from 'unbzip2-stream';
import { userAgent } from './esi.js';
import { THE_FORGE } from './market.js';
import { parseArchive } from './archive.js';
import { connect } from './db.js';
import { saveArchives } from './history.js';

const BASE = 'https://data.everef.net/market-history';

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': userAgent(workerData.contact) }, signal: AbortSignal.timeout(120_000),
      });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      problem = `answered ${res.status}`;
      if (res.status < 500 && res.status !== 429) attempt = Infinity;
    } catch (err) {
      problem = err.cause?.message ?? err.message;
    }
    if (attempt >= 4) throw new Error(`EVE Ref ${problem} for ${url}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
  }
}

let db;
let unsaved = []; // files read since the last save

const jobs = {
  totals: async () => JSON.parse(await get(`${BASE}/totals.json`)),
  read: async ({ file: { date, day, total }, typeIds }) => {
    const packed = await get(`${BASE}/${date.slice(0, 4)}/market-history-${date}.csv.bz2`);
    const text = Readable.from([packed]).pipe(unbzip2());
    const problem = new Promise((_, reject) => text.on('error', reject));
    const rows = await Promise.race([parseArchive(createInterface({ input: text }), THE_FORGE, new Set(typeIds)), problem]);
    unsaved.push({ day, total, rows });
  },
  save: async () => {
    db ??= connect(workerData.dbFile);
    await saveArchives(db, unsaved);
    unsaved = [];
  },
};

parentPort.on('message', async (message) => {
  try {
    parentPort.postMessage({ result: await jobs[message.kind](message) });
  } catch (err) {
    parentPort.postMessage({ error: err.message });
  }
});
