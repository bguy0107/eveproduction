import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { saveHistory, toDate, toDay } from '../src/history.js';
import { createStationPrices, importPriceDays, jitaChanges, missingPriceDays, parseOrders, savePriceDays, stationItem } from '../src/station-history.js';
import { createSalesTracker, loadReading, nextEstimateAt, saveSales, watchedDays } from '../src/station-sales.js';
import { saveHubSales } from '../src/hubs.js';
import { HUBS, JITA as JITA_44, STATIONS } from '../src/stations.js';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const END = toDay('2026-12-26');
const HALF_HOUR = 30 * 60_000;
const JITA = 60003760;
const [AMARR] = HUBS;
const jitaItem = (db, ...rest) => stationItem(db, JITA_44, ...rest);
/** Saves days of prices in Jita: [{ day, rows }] */
const saveJitaDays = (db, files, gapMs) => savePriceDays(db, files.map(({ day, rows }) => ({ day, stationIds: [JITA], rows: rows.map((row) => ({ stationId: JITA, ...row })) })), gapMs);

test('only orders at the stations count, also when lines come in pieces, and reading stops after their last region', async () => {
  const lines = ['type_id,region_id,is_buy_order,location_id,min_volume,order_id,price,volume_remain,volume_total,issued,duration',
    `34,10000001,false,${JITA + 1},1,1,1,5`, `34,10000002,false,${JITA},1,2,4.5,5`, `34,10000002,false,${JITA},1,3,4.2,5`,
    '34,10000002,false,60003761,1,4,2,5', `34,10000002,true,${JITA},1,5,3.9,5`, `34,10000002,true,${JITA},1000,6,4.1,5000`,
    `35,10000002,true,${JITA},1,7,16,5`, `36,10000002,true,${JITA},1,8,70,5`, `34,10000043,false,${AMARR.id},1,9,5,1`].map((l) => `${l}\n`).join('');
  const read = [];
  function* texts() {
    for (let i = 0; i < lines.length; i += 50) yield Buffer.from(lines.slice(i, i + 50));
    for (let n = 0; n < 4; n++) { read.push(n); yield '34,10000099,false,1,1,9,1,1\n'.repeat(500); }
  }
  assert.deepEqual(await parseOrders(texts(), [JITA_44, AMARR], new Set([34, 35])), [{ stationId: JITA, typeId: 34, sell: 4.2, buy: 3.9 },
    { stationId: JITA, typeId: 35, sell: null, buy: 16 }, { stationId: AMARR.id, typeId: 34, sell: 5, buy: null }]);
  assert.deepEqual(read, [0]);
  await assert.rejects(parseOrders(['a,b\n'], STATIONS, new Set()), /layout/);
  await assert.rejects(parseOrders([lines], STATIONS, new Set()), /without some of the trade hubs/);
});

test('missing days are filled in, and a day without files or a failure is tried again', async () => {
  const db = openDb(':memory:');
  const run = (answer) => {
    let unsaved = [];
    const asked = [];
    const reader = { close: async () => {}, savePrices: async () => { await savePriceDays(db, unsaved, 0); unsaved = []; },
      readPrices: async ({ day, date, stationIds }) => { asked.push(date); if (!answer(date)) return false; unsaved.push({ day, stationIds, rows: [{ stationId: JITA, typeId: 1, sell: 10, buy: 9 }] }); return true; } };
    return importPriceDays(db, { typeIds: [1], wanted: 4, now: () => NOW, gapMs: 0, reader, log: () => {} }).then((n) => [n, asked]);
  };
  await assert.rejects(run((date) => { if (date === toDate(END - 2)) throw new Error('down'); return date !== toDate(END); }), /down/);
  assert.deepEqual(await run(() => true), [3, [END, END - 2, END - 3].map(toDate)]);
  assert.deepEqual(await run(() => true), [0, []]);
  // Only the hubs that lack a day are read
  db.prepare('DELETE FROM station_files WHERE station_id = ? AND day = ?').run(AMARR.id, END - 1);
  assert.deepEqual(missingPriceDays(db, 4, NOW), [{ day: END - 1, date: toDate(END - 1), stationIds: [AMARR.id] }]);
  // The last orders of a day take a few minutes to be published
  assert.equal(missingPriceDays(db, 1, Date.parse('2026-12-28T00:10:00Z')).length, 0);
  assert.equal(missingPriceDays(db, 1, Date.parse('2026-12-28T00:40:00Z'))[0].date, '2026-12-27');
});

test('a period shows the middle price, and says how much of it is known', async () => {
  const db = openDb(':memory:');
  const sells = [10, 11, 900, null];
  await saveJitaDays(db, sells.map((sell, n) => ({ day: END - n, rows: [{ typeId: 1, sell, buy: 8 }] })), 0);
  const item = jitaItem(db, 1, NOW, 90);
  const week = item.periods.find((p) => p.period === 7);
  assert.deepEqual([week.days, week.sell, week.buy, week.low], [4, 11, 8, null]);
  assert.equal(item.loading, true);
  assert.deepEqual(item.days.at(-1), { date: toDate(END), sell: 10, buy: 8 });
  assert.equal(jitaItem(db, 1, NOW, 4).loading, false);
  assert.equal(jitaItem(db, 1, NOW, 0).loading, false);
});

const order = (order_id, volume_remain, extra) => ({ order_id, volume_remain, volume_total: 100, type_id: 1, location_id: JITA, price: 10, is_buy_order: false, min_volume: 1,
  issued: new Date(NOW - 24 * 3600_000).toISOString(), duration: 90, ...extra });

/** Feeds readings half an hour apart, and gives what each one found for item 1. */
function readings(...lists) {
  const tracker = createSalesTracker();
  return lists.map((orders, n) => {
    const r = tracker.start(NOW + n * HALF_HOUR);
    r.add(orders);
    const found = r.finish();
    const { low, high } = found?.sold.get(1) ?? { low: 0, high: 0 };
    return found && { low, high };
  });
}
const others = Array.from({ length: 50 }, (_, i) => order(1000 + i, 5, { type_id: 2 }));

test('units that left an order sold, and an order that is gone may have', () => {
  assert.deepEqual(readings([order(1, 100), order(2, 40), ...others], [order(1, 70), ...others], [order(1, 70), ...others], others),
    [null, { low: 30, high: 30 }, { low: 0, high: 40 }, { low: 0, high: 0 }]);
});

test('an order that is gone only counts when it was within 0.5% of the best price, and buy orders are told apart', () => {
  const tracker = createSalesTracker();
  const read = (n, orders) => { const reading = tracker.start(NOW + n * HALF_HOUR); reading.add([...orders, ...others]); return reading.finish()?.sold.get(1); };
  const buy = (id, left, price, more) => order(id, left, { price, is_buy_order: true, ...more });
  const stay = [order(1, 1, { price: 100 }), buy(2, 1, 90), buy(3, 5000, 95, { min_volume: 1000 })]; // one that needs a large amount sets no price
  read(0, [...stay, order(4, 10, { price: 100.5 }), order(5, 20, { price: 100.6 }), buy(6, 40, 89.6), buy(7, 80, 89.5), buy(8, 100, 90)]);
  assert.deepEqual(read(1, [...stay, buy(8, 97, 90)]), { low: 3, high: 3, buyLow: 3, buyHigh: 3 });
  assert.deepEqual(read(2, [...stay, buy(8, 97, 90)]), { low: 0, high: 50, buyLow: 0, buyHigh: 40 });
});

test('an order that is missed once, expired, or in another station is not a sale', () => {
  const ending = order(3, 50, { issued: new Date(NOW - 24 * 3600_000 + HALF_HOUR).toISOString(), duration: 1 });
  const elsewhere = (left) => order(4, left, { location_id: 1 });
  assert.deepEqual(readings([order(1, 100), ending, elsewhere(90), ...others], [elsewhere(10), ...others], [order(1, 95), ...others], [order(1, 95), ...others]),
    [null, { low: 0, high: 0 }, { low: 5, high: 5 }, { low: 0, high: 0 }]);
});

test('a new order that has already sold some counts, but an older one seen for the first time does not', () => {
  const fresh = order(5, 80, { issued: new Date(NOW + 60_000).toISOString() });
  assert.deepEqual(readings(others, [fresh, order(6, 10), ...others])[1], { low: 20, high: 20 });
});

test('a list with many orders left out, a failed reading and a long gap are not taken for sales', () => {
  assert.deepEqual(readings([order(1, 100), ...others], others.slice(0, 20), [order(1, 50), ...others], [order(1, 40), ...others]),
    [null, null, { low: 50, high: 50 }, { low: 10, high: 10 }]);
  const tracker = createSalesTracker();
  const read = (at, orders, finish = true) => { const r = tracker.start(NOW + at); r.add(orders); return finish ? r.finish() : null; };
  read(0, [order(1, 100), ...others]);
  read(HALF_HOUR, [], false);
  assert.equal(read(2 * HALF_HOUR, [order(1, 90), ...others]).sold.get(1).low, 10);
  assert.equal(read(10 * HALF_HOUR, [order(1, 50), ...others]), null);
});

test('after a restart the estimate goes on from the reading before it', () => {
  const db = openDb(':memory:');
  let tracker;
  const restart = () => { tracker = createSalesTracker({ last: loadReading(db, JITA) }); };
  const read = (minutes, orders) => {
    const r = tracker.start(NOW + minutes * 60_000);
    r.add(orders);
    const found = r.finish();
    saveSales(db, JITA, found, tracker.last());
    const item = found?.sold.get(1);
    return found && (item ? { low: item.low, high: item.high } : {});
  };
  const big = 7_300_000_001; // order ids don't fit in 32 bits
  restart();
  assert.equal(read(0, [order(big, 100), order(2, 40), ...others]), null);
  restart();
  assert.deepEqual(read(30, [order(big, 70), ...others]), { low: 30, high: 30 });
  assert.deepEqual(loadReading(db, JITA), tracker.last());
  // Restarted at once: EVE still sends the same list, which doesn't confirm that order 2 is gone
  restart();
  assert.deepEqual(read(32, [order(big, 70), ...others]), {});
  restart();
  assert.deepEqual(read(62, [order(big, 70), ...others]), { low: 0, high: 40 });
  assert.equal(db.prepare('SELECT SUM(minutes) AS m FROM station_sales_days').get().m, 62);
  // Off for too long
  restart();
  assert.equal(read(62 + 121, [order(big, 10), ...others]), null);
  assert.equal(db.prepare('SELECT SUM(minutes) AS m FROM station_sales_days').get().m, 62);
  // Part of the list was left out, so the reading before it is kept
  read(190, others.slice(0, 20));
  assert.equal(loadReading(db, JITA).at, NOW + 183 * 60_000);
});

test('estimates are kept below what the whole region sold, and only full days show', () => {
  const db = openDb(':memory:');
  const at = (day, hours) => (day * 24 + hours) * 3600_000;
  const sold = new Map([[1, { low: 10, high: 90 }]]);
  for (let hour = 0; hour < 24; hour++) saveSales(db, JITA, { from: at(END, hour), to: at(END, hour + 1), sold: hour < 2 ? sold : new Map() });
  saveSales(db, JITA, { from: at(END - 1, 0), to: at(END - 1, 5), sold });
  const month = () => jitaItem(db, 1, NOW).periods.find((p) => p.period === 30);
  assert.deepEqual([month().low, month().high, month().salesDays], [20, 180, 1]);
  saveHistory(db, 1, [{ date: toDate(END), average: 1, highest: 1, lowest: 1, volume: 150 }], NOW, 0);
  assert.deepEqual([month().low, month().high], [20, 150]);
});

test('sales at another hub are kept below those of its own region, and end where those do', async () => {
  const db = openDb(':memory:');
  const at = (day, hours) => (day * 24 + hours) * 3600_000;
  for (const day of [END - 3, END - 2, END - 1]) saveSales(db, AMARR.id, { from: at(day, 0), to: at(day, 24), sold: new Map([[1, { low: 10, high: 90, buyLow: 4, buyHigh: 44 }]]) });
  await saveHubSales(db, [{ day: END - 3, total: 1, rows: [{ regionId: AMARR.regionId, typeId: 1, day: END - 3, volume: 50, average: 2 }] }, { day: END - 2, total: 1, rows: [] }], 0);
  const { days, periods } = stationItem(db, AMARR, 1, NOW);
  assert.deepEqual(days.map((d) => [d.date, d.low, d.high, d.bySell, d.byBuy]), [[toDate(END - 3), 10, 50, { low: 6, high: 26 }, { low: 4, high: 24 }],
    [toDate(END - 2), 10, 10, { low: 6, high: 6 }, { low: 4, high: 4 }]]);
  assert.deepEqual([periods[1].low, periods[1].high, periods[1].byBuy], [10, 30, { low: 4, high: 14 }]);
  assert.equal(jitaItem(db, 1, NOW).days.length, 0);
  // Its region's sales come two days later than those of The Forge
  assert.equal(new Date(nextEstimateAt(db, AMARR, at(END, 2), true)).toISOString().slice(0, 16), '2026-12-27T11:05'.replace('27', '26'));
});

test('the expected date of the next estimate follows from what was watched', () => {
  const at = (text) => Date.parse(`2026-12-${text}:00Z`);
  const next = (now, ...watched) => {
    const db = openDb(':memory:');
    for (const [from, to] of watched) saveSales(db, JITA, { from: at(from), to: at(to), sold: new Map() }, { at: at(to), orders: new Map([[1, { typeId: 1, left: 1, endsAt: 0, price: 1, buy: false, bulk: false, missing: false, near: false }]]) });
    return new Date(nextEstimateAt(db, JITA_44, at(now))).toISOString().slice(0, 16);
  };
  assert.equal(next('30T02:00'), '2026-12-31T11:05'); // just installed, with enough of the day left
  assert.equal(next('30T07:00'), '2027-01-01T11:05');
  assert.equal(next('30T07:00', ['29T01:00', '29T22:00']), '2026-12-30T11:05'); // yesterday is only waiting for EVE
  assert.equal(next('30T12:00', ['29T01:00', '29T22:00'], ['30T00:00', '30T11:45']), '2026-12-31T11:05');
  assert.equal(next('30T12:00', ['30T00:00', '30T06:00']), '2027-01-01T11:05'); // off for six hours
  assert.equal(next('30T09:00', ['30T00:00', '30T06:00']), '2026-12-31T11:05'); // off for three
  // Every day gets one when missed hours are filled in
  const db = openDb(':memory:');
  assert.equal(nextEstimateAt(db, JITA_44, at('30T07:00'), true), at('31T11:05'));
  saveSales(db, JITA, { from: at('29T20:00'), to: at('29T22:00'), sold: new Map() });
  assert.equal(nextEstimateAt(db, JITA_44, at('30T07:00'), true), at('30T11:05'));
  assert.equal(nextEstimateAt(db, JITA_44, at('30T12:00'), true), at('31T11:05'));
});

/** The changes over 3, 7 and 30 days, given the daily sell prices, newest first. */
async function changes(sells, sellNow, paid) {
  const db = openDb(':memory:');
  await saveJitaDays(db, sells.map((sell, n) => ({ day: END - n, rows: [{ typeId: 1, sell, buy: null }] })), 0);
  if (paid) saveHistory(db, 1, sells.map((_, n) => ({ date: toDate(END - n), average: paid, highest: paid, lowest: paid, volume: 9 })), NOW, 0);
  return jitaChanges(db, 1, [3, 7, 30], sellNow, NOW).map((c) => c.changePct === null ? null : Math.round(c.changePct));
}
const month = (sell) => Array.from({ length: 40 }, () => sell);

test('changes compare the Jita price now with the ones 3, 7 and 30 days ago', async () => {
  // The price at the end of the 24th is the closest to three days before noon on the 27th
  const sells = month(100);
  sells[3 - 1] = 80;
  sells[3] = 80;
  sells[7 - 1] = 125;
  sells[7] = 125;
  assert.deepEqual(await changes(sells, 100), [25, -20, 0]);
});

test('a silly asking price does not count, but a price that really moved does', async () => {
  const gap = month(100);
  gap[2] = gap[3] = 9000;
  gap[30] = null;
  assert.deepEqual(await changes(gap, 100), [0, 0, 0]); // the day next to it is used
  assert.deepEqual(await changes(month(100), 9000), [null, null, null]);
  assert.deepEqual(await changes(month(435_000), 435_000, 343), [null, null, null]); // the only order, for weeks
  assert.deepEqual(await changes([300, 300, 300, 300, 300, ...month(100)], 300), [0, 200, 200]);
  assert.deepEqual(await changes(month(100), undefined), [null, null, null]);
  assert.deepEqual(await changes([], 100), [null, null, null]);
});

test('an older database keeps its Jita prices and estimates, which count as outdated until they are loaded again', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'eve-')), 'app.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE jita_days (type_id INTEGER, day INTEGER, sell REAL, buy REAL, PRIMARY KEY (type_id, day)) WITHOUT ROWID;
    CREATE TABLE jita_files (day INTEGER PRIMARY KEY);
    CREATE TABLE jita_sales (type_id INTEGER, day INTEGER, low REAL, high REAL, PRIMARY KEY (type_id, day)) WITHOUT ROWID;
    CREATE TABLE jita_sales_days (day INTEGER PRIMARY KEY, minutes REAL, filled INTEGER);
    CREATE TABLE jita_reading (id INTEGER PRIMARY KEY, at INTEGER, orders BLOB);
    INSERT INTO jita_days VALUES (1, ${END}, 10, 9); INSERT INTO jita_files VALUES (${END});
    INSERT INTO jita_sales VALUES (1, ${END}, 5, 8); INSERT INTO jita_sales_days VALUES (${END}, 1440, 1);`);
  old.close();
  for (let n = 0; n < 2; n++) { // the second time there is nothing left to move
    const db = openDb(file);
    const [day] = jitaItem(db, 1, NOW).days;
    assert.deepEqual([day.sell, day.low, day.high, day.bySell], [10, 5, 8, null]);
    assert.equal(watchedDays(db, END, END).get(END).minutes, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'jita_%'").get().n, 0);
    db.close();
  }
});

test('What To Build compares prices at the station itself, and only with enough days to go by', async () => {
  const db = openDb(':memory:');
  const files = (from, to, rows) => Array.from({ length: to - from + 1 }, (_, i) => ({ day: from + i, rows: rows(from + i) }));
  const recent = (day) => day > END - 7;
  await saveJitaDays(db, files(END - 29, END, (day) => [
    { typeId: 1, sell: day === END - 10 ? 1e9 : recent(day) ? 130 : 100, buy: 50 }, // with one typo
    { typeId: 2, sell: recent(day) ? null : 100, buy: recent(day) ? 20 : 10 }, // nobody sells it anymore
    ...(day > END - 10 ? [{ typeId: 3, sell: 5, buy: 4 }] : []), // new
  ]), 0);
  const over = createStationPrices(db);
  const month = await over(JITA_44, 30, 'sell');
  const average = (22 * 100 + 7 * 130) / 29;
  assert.deepEqual([month.days, month.known, [...month.prices.keys()]], [30, true, [1]]);
  assert.ok(Math.abs(month.prices.get(1).average - average) < 1e-9 && Math.abs(month.prices.get(1).changePct - (130 / average - 1) * 100) < 1e-9);
  assert.deepEqual([...(await over(JITA_44, 30, 'buy')).prices].map(([id, p]) => [id, Math.round(p.changePct)]), [[1, 0], [2, 62]]);
  // A week is compared with the week before it
  assert.equal(Math.round((await over(JITA_44, 7, 'sell')).prices.get(1).changePct), 30);
  assert.equal((await over(JITA_44, 1, 'sell')).prices.get(3).changePct, 0);
  // Neither a longer period nor another station has the days for it
  assert.deepEqual(await over(JITA_44, 90, 'sell'), { days: 30, known: false, prices: new Map() });
  assert.deepEqual(await over(AMARR, 30, 'sell'), { days: 0, known: false, prices: new Map() });
  // Days that come in later count
  await saveJitaDays(db, files(END - 89, END - 30, () => [{ typeId: 1, sell: 65, buy: 50 }]), 0);
  assert.equal((await over(JITA_44, 90, 'sell')).known, true);
});
