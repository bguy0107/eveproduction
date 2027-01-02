import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { dropOldHubSales } from '../src/cleanup.js';
import { openDb } from '../src/db.js';
import { parseSales } from '../src/archive.js';
import { toDate, toDay } from '../src/history.js';
import { createHubTrades, hubPrices, hubPricesAt, importHubSales, missingHubDays, saveHubSales, updateHubPrices } from '../src/hubs.js';
import { HUBS } from '../src/stations.js';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const SETTLED = toDay('2026-12-24'); // EVE Ref is still filling in the two days after it
const [AMARR] = HUBS;
const order = (station, order_id, price, more) => ({ order_id, type_id: 34, location_id: station.id, price, volume_remain: 5, min_volume: 1, is_buy_order: false, ...more });

test('a hub that fails keeps its prices, and only that one is tried again', async () => {
  const db = openDb(':memory:');
  let down = null, now = NOW;
  const asked = [];
  const esi = { eachPage: async (path, options, onPage) => {
    const hub = HUBS.find((h) => path === `/markets/${h.regionId}/orders?order_type=all`);
    asked.push(hub.short);
    if (hub.short === down) throw new Error('down');
    onPage([order(hub, 1, 9), order(hub, 2, 8), order(hub, 3, 7, { is_buy_order: true }), order({ id: 1 }, 4, 1)]);
  } };
  const all = HUBS.map((h) => h.short);
  assert.equal(await updateHubPrices(db, esi, { now: () => now }), 4);
  assert.deepEqual({ ...hubPrices(db, AMARR.id).get(34) }, { type_id: 34, sell: 8, buy: 7 }); // only the station's own orders
  down = 'Rens';
  now += 1800_000;
  await assert.rejects(updateHubPrices(db, esi, { freshMs: 900_000, now: () => now }), /^Error: Rens: down$/);
  const rens = HUBS.find((h) => h.short === 'Rens');
  assert.deepEqual([hubPricesAt(db, AMARR.id), hubPricesAt(db, rens.id), hubPrices(db, rens.id).size], [now, NOW, 1]);
  assert.deepEqual(asked, [...all, ...all]);
  down = null;
  assert.equal(await updateHubPrices(db, esi, { freshMs: 900_000, now: () => now }), 1);
  assert.equal(asked.at(-1), 'Rens');
});

test('sales are kept for the regions of the hubs only', async () => {
  const lines = ['date,region_id,type_id,average,highest,lowest,volume', '2026-12-24,10000002,34,5,6,4,100', '2026-12-24,10000043,34,5,6,4,7',
    '2026-12-24,10000043,99,5,6,4,7', '2026-12-24,10000030,34,5,6,4,3'];
  assert.deepEqual(await parseSales(lines, new Set(HUBS.map((h) => h.regionId)), new Set([34])),
    [{ regionId: 10000043, typeId: 34, day: SETTLED, volume: 7, average: 5 }, { regionId: 10000030, typeId: 34, day: SETTLED, volume: 3, average: 5 }]);
});

test('a database without average prices at the hubs reads those sales again', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubs-')), file = path.join(dir, 'app.sqlite');
  t.after(() => rmSync(dir, { recursive: true }));
  let db = openDb(file);
  db.exec('ALTER TABLE hub_sales DROP COLUMN average; INSERT INTO hub_files VALUES (10000043, 1, 1)');
  db.close();
  db = openDb(file);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hub_files').get().n, 0);
  db.exec('INSERT INTO hub_files VALUES (10000043, 1, 1)');
  db.close();
  db = openDb(file);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hub_files').get().n, 1); // only once
  db.close();
});

test('sales that were kept by day are moved to be kept by item', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hubs-')), file = path.join(dir, 'app.sqlite');
  t.after(() => rmSync(dir, { recursive: true }));
  let db = openDb(file);
  db.exec(`DROP TABLE hub_sales; CREATE TABLE hub_sales (region_id INTEGER, day INTEGER, type_id INTEGER, volume INTEGER NOT NULL, average REAL,
    PRIMARY KEY (region_id, day, type_id)) WITHOUT ROWID; INSERT INTO hub_sales VALUES (10000043, 7, 34, 5, 1.5), (10000043, 8, 34, 6, 2.5);
    INSERT INTO hub_files VALUES (10000043, 7, 1)`);
  db.close();
  for (let n = 0; n < 2; n++) {
    db = openDb(file);
    assert.deepEqual(db.prepare('SELECT * FROM hub_sales').all().map((r) => ({ ...r })), [{ region_id: 10000043, type_id: 34, day: 7, volume: 5, average: 1.5 },
      { region_id: 10000043, type_id: 34, day: 8, volume: 6, average: 2.5 }]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hub_files').get().n, 1);
    db.close();
  }
});

test('a usual price is known for items traded on enough days, and tells which asking prices are far above it', async () => {
  const db = openDb(':memory:');
  const rows = (typeId, days, average) => Array.from({ length: days }, (_, i) => ({ regionId: AMARR.regionId, typeId, day: SETTLED - i, volume: 1, average }));
  await saveHubSales(db, [{ day: SETTLED, total: 1, rows: [...rows(1, 5, 100), ...rows(2, 4, 100), ...rows(3, 5, 100)] }], 0);
  const prices = new Map([[1, { sell: 1001 }], [2, { sell: 1001 }], [3, { sell: 1000 }]]);
  assert.deepEqual([...await createHubTrades(db).overpriced(AMARR.regionId, prices)], [[1, 100]]);
  assert.deepEqual([...await createHubTrades(db).overpriced(AMARR.regionId, new Map([[1, { sell: 301 }]]), 3)], [[1, 100]]);
});

test('hub sales fill in, resume after a failure, and old days go', async () => {
  const db = openDb(':memory:');
  const totals = Object.fromEntries([-2, -1, 0, 1, 2, 3, 4, 5].map((n) => [toDate(SETTLED - n), 3]));
  let asked = [], broken = toDate(SETTLED - 1);
  const run = (now = NOW) => {
    let unsaved = [];
    const reader = { totals: async () => totals, close: async () => {}, saveHubs: async () => { await saveHubSales(db, unsaved, 0); unsaved = []; },
      readHubs: async ({ date, day, total }) => { asked.push(date); if (date === broken) throw new Error('down');
        unsaved.push({ day, total, rows: [{ regionId: AMARR.regionId, typeId: 34, day, volume: 10, average: day === SETTLED ? 6 : 5 }, ...(day === SETTLED ? [{ regionId: AMARR.regionId, typeId: 35, day, volume: 9, average: 1 }] : [])] }); } };
    return importHubSales(db, { typeIds: [34, 35], wanted: 4, now: () => now, gapMs: 0, reader });
  };
  await assert.rejects(run(), /down/);
  const trades = createHubTrades(db);
  assert.deepEqual(trades.span(AMARR.regionId, 4), { periods: [1], archive: { days: 1, oldest: toDate(SETTLED), wanted: 4 } });
  broken = null;
  assert.equal(await run(), 3);
  assert.deepEqual(asked, [0, 1, 1, 2, 3].map((n) => toDate(SETTLED - n)));
  assert.deepEqual(trades.span(AMARR.regionId, 4).periods, [1, 3]);
  // A day without sales counts as zero
  assert.deepEqual([...await trades.traded(AMARR.regionId, 3)].map(([id, t]) => [id, t.dailyVolume]), [[34, 10], [35, 3]]);
  // Short periods are compared with the same number of days before
  assert.deepEqual([...await trades.traded(AMARR.regionId, 1)], [[34, { dailyVolume: 10, average: 6, changePct: (6 / 5 - 1) * 100 }], [35, { dailyVolume: 9, average: 1, changePct: null }]]);
  assert.equal(await run(), 0);
  totals[toDate(SETTLED)] = 4; // the file grew
  assert.equal(missingHubDays(db, totals, 4, NOW).length, 1);
  await run(NOW + 86_400_000);
  await dropOldHubSales(db, 4, NOW, 0);
  for (const table of ['hub_sales', 'hub_files']) assert.equal(db.prepare(`SELECT MIN(day) AS day FROM ${table}`).get().day, SETTLED - 1, table);
  assert.deepEqual([...await createHubTrades(openDb(':memory:')).traded(AMARR.regionId, 7)], []);
});
