import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connect, openDb } from '../src/db.js';
import { archiveProgress, BUILD_ASK_FACTOR, availablePeriods, closestPeriod, compare, createSharedTrades, createHistory, historyPending, importArchives, lastPublishedDay, missingDays, overpriced, PERIODS, priceChanges, saveArchives, saveHistory, toDate, toDay,
  typesToFollow } from '../src/history.js';
import { parseArchive } from '../src/archive.js';
import { EsiError } from '../src/esi.js';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const END = toDay('2026-12-26');
const daysAgo = (n, extra) => ({ date: toDate(END - n), average: 100, highest: 110, lowest: 90, volume: 30, ...extra });
const saveArchive = (db, file, rows) => saveArchives(db, [{ ...file, rows }], 0);
const archiveRow = (typeId, day, extra) => ({ typeId, day, average: 50, highest: 60, lowest: 40, volume: 10, ...extra });

test('a day counts as published from 11:05 UTC the next day', () => {
  assert.equal(toDate(lastPublishedDay(NOW)), '2026-12-26');
  assert.equal(toDate(lastPublishedDay(Date.parse('2026-12-27T11:00:00Z'))), '2026-12-25');
});

test('a day without trades is zero sales, but a day without data is not counted', async () => {
  const db = openDb(':memory:');
  saveHistory(db, 1, [daysAgo(39), daysAgo(9)], NOW, 0);
  const month = compare(db, [1], 30, NOW).get(1);
  assert.equal(month.days, 30);
  assert.equal(month.dailyVolume, 1);
  const quarter = compare(db, [1], 90, NOW).get(1);
  assert.equal(quarter.days, 40);
  assert.equal(quarter.dailyVolume, 1.5);
  // Archives add the days before that, whether or not this item traded on them
  for (let d = END - 59; d <= END - 40; d++) await saveArchive(db, { day: d, total: 5 }, d === END - 59 ? [archiveRow(1, d)] : []);
  await saveArchive(db, { day: END - 5, total: 5 }, []);
  assert.equal(compare(db, [1], 60, NOW).get(1).days, 60);
  assert.equal(compare(db, [1], 60, NOW).get(1).dailyVolume, 70 / 60);
  assert.equal(compare(db, [2], 60, NOW).get(2).days, 21);
  assert.equal(compare(db, [2], 60, NOW).get(2).dailyVolume, 0);
});

test('nothing on record gives no sales figure instead of zero', () => {
  assert.equal(compare(openDb(':memory:'), [1], 30, NOW).get(1).dailyVolume, null);
});

test('prices are weighted by volume, and the last week is compared with the period', () => {
  const db = openDb(':memory:');
  saveHistory(db, 1, [daysAgo(20, { average: 100, volume: 30 }), daysAgo(6, { average: 200, volume: 10 }), daysAgo(7, { average: 125, volume: 0 })], NOW, 0);
  const r = compare(db, [1], 30, NOW).get(1);
  assert.equal(r.average, 125);
  assert.equal(r.recent, 200);
  assert.equal(Math.round(r.changePct), 60);
});

test('periods up to a week are compared with the same number of days before them', () => {
  const db = openDb(':memory:');
  saveHistory(db, 1, [0, 1, 2, 3, 4, 5].map((n) => daysAgo(n, { average: [150, 100, 110, 100, 100, 100][n], highest: 200 + n, volume: 10 })), NOW, 0);
  const at = (p) => compare(db, [1], p, NOW).get(1);
  assert.equal(Math.round(at(1).changePct), 50);
  assert.equal(at(1).average, 150);
  assert.equal(at(1).highest, 200);
  assert.equal(at(1).dailyVolume, 10);
  assert.equal(Math.round(at(3).changePct), 20);
  assert.equal(at(3).average, 120);
  assert.equal(at(7).changePct, null); // nothing on record in the week before
});

function setup(answer) {
  const db = openDb(':memory:');
  const asked = [];
  let time = NOW;
  const esi = { request: async (path) => { const id = Number(path.split('=')[1]); asked.push(id); return answer(id); } };
  return { db, asked, history: createHistory({ db, esi, now: () => time, gapMs: 0, patienceMs: 20 }), later: (ms) => { time += ms; } };
}

test('each item is downloaded once until EVE has new data', async () => {
  const { asked, history, later } = setup(() => ({ data: [daysAgo(0)], expires: NOW + 23 * 3600_000 }));
  await history.refresh([1, 2, 2]);
  await history.refresh([1, 2]);
  assert.equal((await history.item(1)).days.length, 1);
  assert.deepEqual(asked, [1, 2]);
  later(24 * 3600_000);
  await history.refresh([1, 2]);
  assert.deepEqual(asked, [1, 2, 1, 2]);
});

test('an item someone opens jumps the queue and is not asked for twice', async () => {
  const { asked, history } = setup(() => ({ data: [], expires: 0 }));
  const all = history.refresh([1, 2, 3, 4]);
  await history.item(4);
  assert.deepEqual(asked.slice(0, 2), [1, 4]);
  await all;
  assert.deepEqual([...asked].sort(), [1, 2, 3, 4]);
});

test('untradeable items are remembered, and old history survives an outage', async () => {
  let down = false;
  const { history, later } = setup((id) => {
    if (down) throw new EsiError(503, '/x');
    if (id === 9) throw new EsiError(404, '/x');
    return { data: [daysAgo(0)], expires: 0 };
  });
  assert.deepEqual((await history.item(9)).days, []);
  await history.item(1);
  down = true;
  later(48 * 3600_000);
  assert.equal((await history.item(1)).days.length, 1);
  await assert.rejects(history.item(2));
  await assert.rejects(history.refresh([1, 2]), /2 of 2 items failed/);
});

test('stored history is shown without waiting long for EVE', async () => {
  let answer;
  let slow = false;
  const { history, later } = setup(() => (slow ? new Promise((resolve) => { answer = resolve; })
    : { data: [daysAgo(1)], expires: 0 }));
  await history.item(1);
  slow = true;
  later(48 * 3600_000);
  assert.equal((await history.item(1)).days.length, 1);
  // The download carries on, and its answer is kept
  answer({ data: [daysAgo(1), daysAgo(0)], expires: 0 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await history.item(1)).days.length, 2);
});

test('archives keep only The Forge and buildable items, whatever the column order', async () => {
  const lines = ['type_id,region_id,date,volume,order_count,average,highest,lowest', '1,10000002,2024-02-29,7,2,5.5,6,5',
    '2,10000002,2024-02-29,7,2,5.5,6,5', '1,10000043,2024-02-29,7,2,5.5,6,5'];
  assert.deepEqual(await parseArchive(lines, 10000002, new Set([1])),
    [{ typeId: 1, day: toDay('2024-02-29'), average: 5.5, highest: 6, lowest: 5, volume: 7 }]);
  await assert.rejects(parseArchive(['a,b'], 1, new Set()), /layout/);
  await assert.rejects(parseArchive([], 1, new Set()), /empty/);
});

test('archives are read newest first, resume after a failure, and are read again when they grow', async () => {
  const db = openDb(':memory:');
  // The newest files are still being filled in, so they are left for later
  const totals = { [toDate(END)]: 3, [toDate(END - 1)]: 3, [toDate(END - 2)]: 3, [toDate(END - 3)]: 3, [toDate(END - 4)]: 3, [toDate(END - 500)]: 3 };
  let asked = [];
  let broken = toDate(END - 3);
  const reader = () => {
    let unsaved = [];
    return { totals: async () => totals, close: async () => {},
      read: async ({ date, day, total }) => { asked.push(date); if (date === broken) throw new Error('down'); unsaved.push({ day, total, rows: [archiveRow(1, day)] }); },
      save: async () => { await saveArchives(db, unsaved, 0); unsaved = []; } };
  };
  const run = () => importArchives(db, { typeIds: [1], historyDays: 90, now: () => NOW, gapMs: 0, reader: reader(), log: () => {} });
  await assert.rejects(run(), /down/);
  broken = null;
  assert.equal(await run(), 2);
  assert.deepEqual(asked, [END - 2, END - 3, END - 3, END - 4].map(toDate));
  assert.equal(await run(), 0);
  asked = [];
  totals[toDate(END - 2)] = 4;
  await run();
  assert.deepEqual(asked, [toDate(END - 2)]);
  assert.equal(missingDays(db, totals, 1000, NOW).length, 1);
});

test('the pages can read and write while archives are being saved', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'history-'));
  const db = openDb(path.join(dir, 'app.sqlite'));
  const importer = connect(path.join(dir, 'app.sqlite'));
  t.after(() => { importer.close(); db.close(); rmSync(dir, { recursive: true }); });
  const rows = Array.from({ length: 3000 }, (_, i) => archiveRow(i, END - 20));
  let saving = true;
  let turns = 0;
  const saved = saveArchives(importer, [{ day: END - 20, total: 3000, rows }], 1).finally(() => { saving = false; });
  while (saving) {
    saveHistory(db, 9000 + turns++, [daysAgo(0)], NOW, 0);
    // A day only counts once all of it is there
    if (saving) assert.equal(archiveProgress(db, 90, NOW).days, 0);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await saved;
  assert.ok(turns > 3);
  assert.equal(archiveProgress(db, 90, NOW).days, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM history_days WHERE day = ?').get(END - 20).n, 3000);
});

const traded = (averages) => averages.map((average, n) => daysAgo(n, { average })).filter((d) => d.average);
const changeOf = (db, id, period, now = NOW, jita) => {
  const c = priceChanges(db, [id], period, now, new Map([[id, { sell: jita ?? null }]])).get(id);
  return c === undefined ? null : Math.round(c);
};

test('the value change compares the price now with the price when the period started', () => {
  const db = openDb(':memory:');
  saveHistory(db, 1, traded([120, 125, 119, 110, 110, 110, 110, 100, 101, 99, 100]), NOW, 0);
  assert.equal(changeOf(db, 1, 7), 20);
  assert.equal(changeOf(db, 1, 1), -4);
  assert.equal(changeOf(db, 1, 30), null); // no price from back then
  // A slow seller: earlier sales count for the start, but no sale since then means no answer
  saveHistory(db, 2, [4, 15, 16, 17, 18].map((n) => daysAgo(n, { average: n === 4 ? 150 : 100 })), NOW, 0);
  assert.equal(changeOf(db, 2, 7), 50);
  assert.equal(changeOf(db, 2, 3), null);
  // Not updated today yet, so it counts back from the last day it has
  assert.equal(changeOf(db, 1, 1, NOW + 24 * 3600_000), -4);
  assert.equal(changeOf(db, 1, 1, NOW + 60 * 24 * 3600_000), null);
  assert.equal(changeOf(db, 3, 7), null);
});

test('a stray sale at a silly price does not count as a loss or a gain', () => {
  const db = openDb(':memory:');
  const usual = Array(20).fill(2_100_000);
  const withStray = (at, average) => traded(usual.with(at, average));
  saveHistory(db, 1, withStray(0, 0.01), NOW, 0);
  saveHistory(db, 2, withStray(7, 9e12), NOW, 0);
  for (const period of [3, 7]) for (const id of [1, 2]) assert.equal(changeOf(db, id, period), 0);
  assert.equal(changeOf(db, 1, 1), null); // the only day there is, and it can't be trusted
  // Too few sales to know what is usual
  saveHistory(db, 3, traded([0.01, 0, 0, 0, 0, 0, 0, 2_100_000]), NOW, 0);
  assert.equal(changeOf(db, 3, 7), null);
});

test('a real crash is told from a stray sale by the Jita price', () => {
  const db = openDb(':memory:');
  saveHistory(db, 1, traded([20, 20, 21, 100, 100, 100, 100, 100, 100, 100, 100, 100]), NOW, 0);
  assert.equal(changeOf(db, 1, 7, NOW, 22), -80);
  assert.equal(changeOf(db, 1, 7, NOW, 105), 0);
  // Mostly sold to junk buy orders: one sale at the asking price isn't a rise
  saveHistory(db, 2, traded([5_000_000, ...Array(15).fill(1000)]), NOW, 0);
  assert.equal(changeOf(db, 2, 7, NOW, 5_000_000), 0);
});

test('an asking price far above what people pay is not used as the value', () => {
  const db = openDb(':memory:');
  for (const id of [1, 2]) saveHistory(db, id, traded(Array(10).fill(id === 1 ? 343 : 100)), NOW, 0);
  saveHistory(db, 3, traded([5]), NOW, 0); // too few sales to know better
  const asks = new Map([[1, { sell: 435_000 }], [2, { sell: 900 }], [3, { sell: 435_000 }], [4, { sell: 1 }]]);
  assert.deepEqual([...overpriced(db, [1, 1, 2, 3, 4, 5], NOW, asks)], [[1, 343]]);
  assert.equal(overpriced(db, [1], NOW, new Map([[1, { sell: 343 * 3.1 }]])).size, 0);
  assert.deepEqual([...overpriced(db, [1], NOW, new Map([[1, { sell: 343 * 3.1 }]]), undefined, BUILD_ASK_FACTOR)], [[1, 343]]);
  assert.equal(overpriced(db, [1], NOW, new Map([[1, { sell: 343 * 3 }]]), undefined, BUILD_ASK_FACTOR).size, 0);
  assert.equal(overpriced(db, [1], NOW + 60 * 24 * 3600_000, asks).size, 0);
});

test('a period is on offer once half of the items have prices from back then', () => {
  const db = openDb(':memory:');
  assert.deepEqual(availablePeriods(db, [1, 2], NOW), []);
  const since = (n) => Array.from({ length: n + 1 }, (_, i) => daysAgo(i));
  saveHistory(db, 1, since(1095), NOW, 0);
  saveHistory(db, 2, since(89), NOW, 0);
  saveHistory(db, 3, since(7), NOW, 0);
  assert.deepEqual(availablePeriods(db, [1], NOW), PERIODS);
  assert.deepEqual(availablePeriods(db, [1, 2, 3, 4], NOW), [1, 3, 7, 30, 60]); // 4 never traded
  assert.deepEqual(availablePeriods(db, [2], NOW + 24 * 3600_000), [1, 3, 7, 30, 60, 90]); // appears by itself a day later
  assert.equal(closestPeriod([1, 3, 7], 1095), 7);
  assert.equal(closestPeriod([1, 3, 7], 3), 3);
  assert.equal(closestPeriod([3, 7], 1), 3);
  assert.equal(closestPeriod([], 30), 30);
});

test('the archives reach far enough back for the longest period to have a starting price', async () => {
  const db = openDb(':memory:');
  const totals = Object.fromEntries(Array.from({ length: 1300 }, (_, i) => [toDate(END - i), 1]));
  let unsaved = [];
  const reader = { totals: async () => totals, close: async () => {}, read: async ({ day, total }) => { unsaved.push({ day, total, rows: [archiveRow(1, day)] }); },
    save: async () => { await saveArchives(db, unsaved, 0); unsaved = []; } };
  await importArchives(db, { typeIds: [1], historyDays: 1095, now: () => NOW, gapMs: 0, reader, log: () => {} });
  assert.equal(changeOf(db, 1, 1095), 0);
  assert.equal(availablePeriods(db, [1], NOW).at(-1), 1095);
});

test('files read before every item was kept are read again', async () => {
  const db = openDb(':memory:');
  const totals = { [toDate(END - 5)]: 3 };
  db.prepare('INSERT INTO history_files (day, total) VALUES (?, 3)').run(END - 5);
  assert.equal(missingDays(db, totals, 90, NOW).length, 1);
  assert.equal(archiveProgress(db, 90, NOW).days, 0);
  await saveArchive(db, { day: END - 5, total: 3 }, []);
  assert.equal(missingDays(db, totals, 90, NOW).length, 0);
});

test('follows blueprint products first, then buildable items, then everything else people hold', () => {
  const db = openDb(':memory:');
  db.exec(`INSERT INTO blueprints VALUES ('char:1', 1, 50, -1, -1, 0, 0, NULL, NULL, NULL, NULL);
    INSERT INTO assets (owner, item_id, type_id, quantity, root_location_id) VALUES ('char:1', 2, 10, 1, 1), ('char:1', 3, 11, 1, 1), ('char:1', 4, 12, 1, 1),
    ('char:1', 5, 9, 1, 1), ('char:1', 6, 50, 1, 1);`);
  const type = { marketGroupId: 1 };
  const data = { types: new Map([[9, type], [10, type], [11, type], [12, {}], [20, type], [50, { ...type, categoryId: 9 }]]),
    recipes: new Map([[50, { productId: 20 }]]), recipeByProduct: new Map([[10, {}], [12, {}], [20, {}]]) };
  assert.deepEqual(typesToFollow(db, data), [20, 10, 11, 9]);
  saveHistory(db, 10, [], NOW, 0);
  assert.equal(historyPending(db, data, [9, 10, 10, 11, 12, 50]), 2);
});

test('buildable items only known from the archives count back from the newest archived day, until that changes', async () => {
  const db = openDb(':memory:');
  const data = { recipeByProduct: new Map([[1, {}], [2, {}], [3, {}]]), types: new Map([1, 2].map((id) => [id, { marketGroupId: 5 }])) };
  const trades = createSharedTrades(db);
  assert.equal((await trades.compare(data, 1, NOW)).get(1).dailyVolume, null);
  saveHistory(db, 1, [daysAgo(1), daysAgo(0, { volume: 7 })], NOW, 0);
  await saveArchive(db, { day: END - 2, total: 5 }, [archiveRow(2, END - 2)]);
  const latest = await trades.compare(data, 1, NOW);
  assert.deepEqual([...latest.keys()], [1, 2]); // 3 isn't traded
  assert.equal(latest.get(1).dailyVolume, 7);
  assert.equal(latest.get(2).dailyVolume, 10);
  await saveArchive(db, { day: END - 1, total: 5 }, [archiveRow(2, END - 1, { volume: 20 })]);
  assert.equal((await trades.compare(data, 1, NOW)).get(2).dailyVolume, 20);
  assert.equal((await trades.compare(data, 3, NOW)).get(2).dailyVolume, 15);
});
