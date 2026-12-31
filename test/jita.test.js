import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { saveHistory, toDate, toDay } from '../src/history.js';
import { dropOldJitaDays, importJitaDays, jitaChanges, jitaItem, missingJitaDays, parseOrders, saveJitaDays } from '../src/jita-history.js';
import { createSalesTracker, loadReading, nextEstimateAt, saveSales } from '../src/jita-sales.js';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const END = toDay('2026-12-26');
const HALF_HOUR = 30 * 60_000;
const JITA = 60003760;

test('only Jita 4-4 orders count, and reading stops after The Forge', async () => {
  const read = [];
  function* lines() {
    for (const line of ['type_id,region_id,is_buy_order,location_id,min_volume,order_id,price,volume_remain,volume_total,issued,duration',
      `34,10000001,false,${JITA},1,1,1,5`, `34,10000002,false,${JITA},1,2,4.5,5`, `34,10000002,false,${JITA},1,3,4.2,5`,
      '34,10000002,false,60003761,1,4,2,5', `34,10000002,true,${JITA},1,5,3.9,5`, `34,10000002,true,${JITA},1000,6,4.1,5000`,
      `35,10000002,true,${JITA},1,7,16,5`, `36,10000002,true,${JITA},1,8,70,5`, '34,10000003,false,1,1,9,1,1', 'never read']) {
      read.push(line);
      yield line;
    }
  }
  assert.deepEqual(await parseOrders(lines(), new Set([34, 35])), [{ typeId: 34, sell: 4.2, buy: 3.9 }, { typeId: 35, sell: null, buy: 16 }]);
  assert.ok(!read.includes('never read'));
  await assert.rejects(parseOrders(['a,b'], new Set()), /layout/);
  await assert.rejects(parseOrders([], new Set()), /without Jita/);
});

test('missing days are filled in, and a day without files or a failure is tried again', async () => {
  const db = openDb(':memory:');
  const run = (answer) => {
    let unsaved = [];
    const asked = [];
    const reader = { close: async () => {}, saveJita: async () => { await saveJitaDays(db, unsaved, 0); unsaved = []; },
      readJita: async ({ day, date }) => { asked.push(date); if (!answer(date)) return false; unsaved.push({ day, rows: [{ typeId: 1, sell: 10, buy: 9 }] }); return true; } };
    return importJitaDays(db, { typeIds: [1], wanted: 4, now: () => NOW, gapMs: 0, reader, log: () => {} }).then((n) => [n, asked]);
  };
  await assert.rejects(run((date) => { if (date === toDate(END - 2)) throw new Error('down'); return date !== toDate(END); }), /down/);
  assert.deepEqual(await run(() => true), [3, [END, END - 2, END - 3].map(toDate)]);
  assert.deepEqual(await run(() => true), [0, []]);
  // The last orders of a day take a few minutes to be published
  assert.equal(missingJitaDays(db, 1, Date.parse('2026-12-28T00:10:00Z')).length, 0);
  assert.equal(missingJitaDays(db, 1, Date.parse('2026-12-28T00:40:00Z'))[0].date, '2026-12-27');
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

const order = (order_id, volume_remain, extra) => ({ order_id, volume_remain, volume_total: 100, type_id: 1, location_id: JITA,
  issued: new Date(NOW - 24 * 3600_000).toISOString(), duration: 90, ...extra });

/** Feeds readings half an hour apart, and gives what each one found for item 1. */
function readings(...lists) {
  const tracker = createSalesTracker();
  return lists.map((orders, n) => {
    const r = tracker.start(NOW + n * HALF_HOUR);
    r.add(orders);
    const found = r.finish();
    return found && (found.sold.get(1) ?? { low: 0, high: 0 });
  });
}
const others = Array.from({ length: 50 }, (_, i) => order(1000 + i, 5, { type_id: 2 }));

test('units that left an order sold, and an order that is gone may have', () => {
  assert.deepEqual(readings([order(1, 100), order(2, 40), ...others], [order(1, 70), ...others], [order(1, 70), ...others], others),
    [null, { low: 30, high: 30 }, { low: 0, high: 40 }, { low: 0, high: 0 }]);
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
  const restart = () => { tracker = createSalesTracker({ last: loadReading(db) }); };
  const read = (minutes, orders) => {
    const r = tracker.start(NOW + minutes * 60_000);
    r.add(orders);
    const found = r.finish();
    saveSales(db, found, tracker.last());
    return found && { ...found.sold.get(1) };
  };
  const big = 7_300_000_001; // order ids don't fit in 32 bits
  restart();
  assert.equal(read(0, [order(big, 100), order(2, 40), ...others]), null);
  restart();
  assert.deepEqual(read(30, [order(big, 70), ...others]), { low: 30, high: 30 });
  assert.deepEqual(loadReading(db), tracker.last());
  // Restarted at once: EVE still sends the same list, which doesn't confirm that order 2 is gone
  restart();
  assert.deepEqual(read(32, [order(big, 70), ...others]), {});
  restart();
  assert.deepEqual(read(62, [order(big, 70), ...others]), { low: 0, high: 40 });
  assert.equal(db.prepare('SELECT SUM(minutes) AS m FROM jita_sales_days').get().m, 62);
  // Off for too long
  restart();
  assert.equal(read(62 + 121, [order(big, 10), ...others]), null);
  assert.equal(db.prepare('SELECT SUM(minutes) AS m FROM jita_sales_days').get().m, 62);
  // Part of the list was left out, so the reading before it is kept
  read(190, others.slice(0, 20));
  assert.equal(loadReading(db).at, NOW + 183 * 60_000);
});

test('estimates are kept below what the whole region sold, and only full days show', () => {
  const db = openDb(':memory:');
  const at = (day, hours) => (day * 24 + hours) * 3600_000;
  const sold = new Map([[1, { low: 10, high: 90 }]]);
  for (let hour = 0; hour < 24; hour++) saveSales(db, { from: at(END, hour), to: at(END, hour + 1), sold: hour < 2 ? sold : new Map() });
  saveSales(db, { from: at(END - 1, 0), to: at(END - 1, 5), sold });
  const month = () => jitaItem(db, 1, NOW).periods.find((p) => p.period === 30);
  assert.deepEqual([month().low, month().high, month().salesDays], [20, 180, 1]);
  saveHistory(db, 1, [{ date: toDate(END), average: 1, highest: 1, lowest: 1, volume: 150 }], NOW, 0);
  assert.deepEqual([month().low, month().high], [20, 150]);
});

test('the expected date of the next estimate follows from what was watched', () => {
  const at = (text) => Date.parse(`2026-12-${text}:00Z`);
  const next = (now, ...watched) => {
    const db = openDb(':memory:');
    for (const [from, to] of watched) saveSales(db, { from: at(from), to: at(to), sold: new Map() }, { at: at(to), orders: new Map([[1, { typeId: 1, left: 1, endsAt: 0, missing: false }]]) });
    return new Date(nextEstimateAt(db, at(now))).toISOString().slice(0, 16);
  };
  assert.equal(next('30T02:00'), '2026-12-31T11:05'); // just installed, with enough of the day left
  assert.equal(next('30T07:00'), '2027-01-01T11:05');
  assert.equal(next('30T07:00', ['29T01:00', '29T22:00']), '2026-12-30T11:05'); // yesterday is only waiting for EVE
  assert.equal(next('30T12:00', ['29T01:00', '29T22:00'], ['30T00:00', '30T11:45']), '2026-12-31T11:05');
  assert.equal(next('30T12:00', ['30T00:00', '30T06:00']), '2027-01-01T11:05'); // off for six hours
  assert.equal(next('30T09:00', ['30T00:00', '30T06:00']), '2026-12-31T11:05'); // off for three
  // Every day gets one when missed hours are filled in
  const db = openDb(':memory:');
  assert.equal(nextEstimateAt(db, at('30T07:00'), true), at('31T11:05'));
  saveSales(db, { from: at('29T20:00'), to: at('29T22:00'), sold: new Map() });
  assert.equal(nextEstimateAt(db, at('30T07:00'), true), at('30T11:05'));
  assert.equal(nextEstimateAt(db, at('30T12:00'), true), at('31T11:05'));
});

test('nothing is deleted unless a limit is set', async () => {
  const db = openDb(':memory:');
  await saveJitaDays(db, [END, END - 400].map((day) => ({ day, rows: [{ typeId: 70_000, sell: 1, buy: 1 }] })), 0);
  const left = () => ['jita_days', 'jita_files'].map((t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n);
  await dropOldJitaDays(db, Infinity, NOW, 0);
  assert.deepEqual(left(), [2, 2]);
  await dropOldJitaDays(db, 365, NOW, 0);
  assert.deepEqual(left(), [1, 1]);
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
