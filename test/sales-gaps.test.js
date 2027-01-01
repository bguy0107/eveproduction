import test from 'node:test';
import assert from 'node:assert/strict';
import { availableParallelism } from 'node:os';
import { createActivity } from '../src/activity.js';
import { openDb } from '../src/db.js';
import { toDay } from '../src/history.js';
import { createGapFiller, createReplay, daysToFill, orderIntegrity, saveReplay } from '../src/sales-gaps.js';
import { stationItem } from '../src/station-history.js';
import { JITA, STATIONS } from '../src/stations.js';
import { saveSales } from '../src/station-sales.js';

const HOUR = 3600_000;
const DAY = toDay('2026-12-26');
const at = (day, hours) => (day * 24 + hours) * HOUR;
const order = (order_id, volume_remain, extra) => ({ order_id, volume_remain, volume_total: 100, type_id: 1, location_id: 60003760, price: 10, is_buy_order: false, min_volume: 1,
  issued: '2026-12-01T00:00:00Z', duration: 90, ...extra });
const others = Array.from({ length: 50 }, (_, i) => order(1000 + i, 5, { type_id: 2 }));

const everywhere = (orders) => STATIONS.flatMap(({ id }, n) => orders.map((o) => ({ ...o, order_id: o.order_id + n * 1e6, location_id: id })));
/** Marks hours of a day as watched at every hub. */
const watch = (db, day, from, to, sold = new Map(), last, stations = STATIONS) => {
  for (const { id } of stations) for (let hour = from; hour < to; hour++) saveSales(db, id, { from: at(day, hour), to: at(day, hour + 1), sold: hour === from ? sold : new Map() }, last);
};
const lastRead = (time) => ({ at: time, orders: new Map([[1, { typeId: 1, left: 1, endsAt: 0, price: 1, buy: false, bulk: false, missing: false, near: false }]]) });
const minutesOf = (db, day) => db.prepare('SELECT minutes, filled FROM station_sales_days WHERE station_id = ? AND day = ?').get(JITA.id, day);
/** A day worked out the same at every hub */
const replayed = (day, sold = new Map(), minutes = 1440) => ({ day, hubs: STATIONS.map(({ id }) => ({ stationId: id, sold, minutes, prices: null })) });

test('a day is worked out from the copies of the orders, without what sold the day before', async () => {
  const replay = createReplay(DAY);
  const units = [[-0.75, [order(1, 100), order(2, 7), order(3, 9)]], [-0.25, [order(1, 90), order(3, 9)]]]; // order 2 is first missed the day before
  for (let n = 0; n < 48; n++) units.push([0.25 + n / 2, n < 10 ? [order(1, 80), order(3, 9)] : [order(1, 80)]]);
  for (const [hours, orders] of units) await replay.add(at(DAY, hours), [everywhere([...orders, ...others])]);
  const { hubs } = replay.result();
  assert.deepEqual(hubs.map((s) => s.stationId), STATIONS.map((s) => s.id));
  for (const { sold, minutes, prices } of hubs) {
    assert.equal(minutes, 24 * 60);
    assert.deepEqual(sold.get(1), { low: 10, high: 10 + 7 + 9, buyLow: 0, buyHigh: 0 });
    assert.equal(sold.has(2), false);
    assert.deepEqual(prices.get(1), { sell: 10, buy: null });
  }
  await assert.rejects(replay.add(at(DAY, 24), [others]), /without some of the trade hubs/); // only Jita's
});

test('days with a gap are filled in, but not those before the app first ran unless asked', async () => {
  const db = openDb(':memory:');
  const now = at(DAY + 1, 12);
  assert.deepEqual(daysToFill(db, null, now), []);
  assert.deepEqual(daysToFill(db, 2, now), [DAY, DAY - 1]);
  watch(db, DAY - 3, 14, 24); // the day of the install
  watch(db, DAY - 2, 0, 24);
  watch(db, DAY, 0, 20); // the app was off on the day before
  assert.deepEqual(daysToFill(db, null, now), [DAY, DAY - 1, DAY - 3]);
  assert.deepEqual(daysToFill(db, null, at(DAY + 1, 0.2)), [DAY - 1, DAY - 3]); // the last copies aren't out yet
  await saveReplay(db, replayed(DAY, new Map(), 1000), 0);
  assert.deepEqual(daysToFill(db, null, now), [DAY - 1, DAY - 3]); // not again
  assert.equal(daysToFill(db, null, at(DAY + 500, 12)).length, 365);
  const year = daysToFill(db, 365, now); // goes on with what is left after a restart
  assert.deepEqual([year.length, year[0], year.at(-1)], [363, DAY - 1, DAY - 364]);
});

test('filling in replaces what was counted, unless that covers more', async () => {
  const db = openDb(':memory:');
  watch(db, DAY, 0, 12, new Map([[1, { low: 5, high: 6 }], [2, { low: 1, high: 1 }]]));
  watch(db, DAY - 1, 0, 1, new Map([[1, { low: 3, high: 3 }]]));
  await saveReplay(db, replayed(DAY, new Map([[1, { low: 20, high: 30 }]])), 0);
  const rows = (day) => db.prepare('SELECT type_id, low, high FROM station_sales WHERE station_id = ? AND day = ? ORDER BY type_id').all(JITA.id, day).map((r) => [r.type_id, r.low, r.high]);
  assert.deepEqual(rows(DAY), [[1, 20, 30]]);
  assert.deepEqual(rows(DAY - 1), [[1, 3, 3]]);
  assert.deepEqual({ ...minutesOf(db, DAY) }, { minutes: 1440, filled: 1 });
  await saveReplay(db, replayed(DAY, new Map([[1, { low: 1, high: 1 }]]), 600), 0);
  assert.deepEqual(rows(DAY), [[1, 20, 30]]);
  // Days from before this counted by today's rules are always replaced
  db.prepare('UPDATE station_sales_days SET outdated = 1').run();
  await saveReplay(db, replayed(DAY, new Map([[1, { low: 1, high: 1 }]]), 1400), 0);
  assert.deepEqual(rows(DAY), [[1, 1, 1]]);
  assert.equal(minutesOf(db, DAY).minutes, 1400);
});

test('a copy that cannot be read is skipped, several in a row stop it, and unfinished days wait', async () => {
  const db = openDb(':memory:');
  watch(db, DAY, 0, 5);
  let broken = new Set([3]);
  let hours = 24;
  const run = () => {
    let replay;
    const reader = { close: async () => {}, saveReplay: () => saveReplay(db, replay.result(), 0),
      listReplay: async (day) => { replay = createReplay(day); return Array.from({ length: hours * 2 + 2 }, (_, i) => ({ n: i, at: at(day, i / 2 - 0.75) })); },
      readReplay: async ({ n, at: time }) => { if (broken.has(n)) throw new Error('down'); await replay.add(time, [everywhere(others)]); } };
    return createGapFiller({ db, wanted: null, now: () => at(DAY + 1, 1), log: () => {}, gapMs: 0, openReader: () => reader });
  };
  hours = 20;
  assert.equal(await run().run(), 0);
  hours = 24;
  broken = new Set([3, 4, 5]);
  await assert.rejects(run().run(), /down/);
  assert.equal(minutesOf(db, DAY).filled, 0);
  broken = new Set([3]);
  const filler = run();
  const left = [];
  assert.equal(await filler.run((n) => { assert.equal(filler.filling(), DAY); left.push(n); }), 1);
  assert.equal(left.at(-1), 0);
  assert.deepEqual({ ...minutesOf(db, DAY) }, { minutes: 1440, filled: 1 });
  assert.equal(filler.filling(), null);
});

test('each day takes its own turn, new gaps go first, and a day that fails does not hold up the others', async () => {
  const db = openDb(':memory:');
  watch(db, DAY - 2, 0, 5);
  let time = at(DAY + 1, 1);
  let broken = DAY;
  const order = [];
  const opened = [];
  const reader = { day: null, listReplay: async (day) => { order.push(day); if (day === broken) throw new Error('down'); reader.day = day; return [{ at: at(day, 23.75) }]; },
    readReplay: async () => {}, close: async () => opened.push('closed'), saveReplay: () => saveReplay(db, replayed(reader.day), 0) };
  const filler = createGapFiller({ db, wanted: null, now: () => time, log: () => {}, gapMs: 0, openReader: () => reader });
  await assert.rejects(filler.run(), /down/);
  let turns = 0;
  const inTurn = async (job) => { turns++; await job(); if (turns === 1) time = at(DAY + 2, 1); };
  broken = null;
  assert.equal(await filler.run(undefined, inTurn), 4);
  assert.deepEqual(order, [DAY, DAY - 1, DAY + 1, DAY - 2, DAY]);
  assert.equal(turns, 4);
  assert.equal(opened.length, 5);
  assert.deepEqual(filler.pending(), []);
});

test('the integrity covers yesterday and today, and says what happens to each gap', async () => {
  const db = openDb(':memory:');
  const now = at(DAY + 1, 12);
  assert.equal(orderIntegrity(db, now), null);
  watch(db, DAY - 1, 0, 24);
  watch(db, DAY, 0, 12);
  watch(db, DAY + 1, 0, 11, new Map(), lastRead(at(DAY + 1, 11.5)));
  const states = (options) => orderIntegrity(db, now, options).days.map((d) => d.state);
  const found = orderIntegrity(db, now, { pending: [DAY] });
  assert.equal(found.recent, Math.round((12 + 11) / 35.5 * 100));
  assert.deepEqual([found.complete, found.of], [1, 365]); // days without readings count too
  assert.equal(found.rebuilding, 1);
  assert.equal(orderIntegrity(db, now, { pending: [DAY, DAY - 200] }).rebuilding, 2); // also days too old to be listed
  assert.equal(orderIntegrity(db, now).rebuilding, 1); // just after midnight, before the last copies are out
  assert.equal(orderIntegrity(db, now, { fills: false }).rebuilding, 0);
  assert.deepEqual(found.days[0], { date: '2026-12-27', watched: 660, of: 690, state: 'today' });
  assert.deepEqual(states({ pending: [DAY] }), ['today', 'waiting', 'live']);
  assert.deepEqual(states({ pending: [DAY], filling: DAY }), ['today', 'filling', 'live']);
  assert.deepEqual(states({ fills: false }), ['today', 'incomplete', 'live']);
  await saveReplay(db, replayed(DAY), 0);
  assert.deepEqual(states(), ['today', 'filled', 'live']);
  assert.equal(orderIntegrity(db, now).rebuilding, 0);
  for (let day = DAY - 364; day < DAY; day++) await saveReplay(db, replayed(day), 0);
  assert.equal(orderIntegrity(db, now).complete, 365);
  db.prepare('DELETE FROM station_sales_days WHERE station_id = ? AND day = ?').run(STATIONS[3].id, DAY - 100); // one hub is enough
  assert.equal(orderIntegrity(db, now).complete, 364);
  assert.deepEqual(orderIntegrity(db, now).hubs.map((s) => s.complete), [365, 365, 365, 364, 365]);
  // Nothing was read for hours, so today is falling behind
  const late = orderIntegrity(db, at(DAY + 1, 20));
  assert.deepEqual([late.days[0].of, late.days[0].state], [1200, 'later']);
});

test('a day that was only watched in part says so and has no estimate', () => {
  const db = openDb(':memory:');
  watch(db, DAY, 0, 12, new Map([[1, { low: 5, high: 5 }]]));
  watch(db, DAY - 1, 0, 22, new Map([[1, { low: 5, high: 5 }]]));
  const { days, periods } = stationItem(db, JITA, 1, at(DAY + 1, 12));
  assert.deepEqual(days.map((d) => [d.low, d.share]), [[5, 22 / 24], [undefined, 0.5]]);
  assert.deepEqual([periods[1].salesDays, periods[1].share], [1, 22 / 24]);
});

test('it takes more processor cores while nobody uses the app, and one again as soon as someone does', async () => {
  const db = openDb(':memory:');
  watch(db, DAY, 0, 5);
  let time = 0;
  const activity = createActivity({ now: () => time });
  const cores = [];
  const reader = { close: async () => {}, saveReplay: () => saveReplay(db, replayed(DAY), 0),
    listReplay: async () => [22, 22.5, 23, 23.5].map((hours) => ({ at: at(DAY, hours) })),
    readReplay: async (file, n) => { cores.push(n); time += 15 * 60_000; if (cores.length === 3) activity.seen(); } };
  await createGapFiller({ db, wanted: null, now: () => at(DAY + 1, 1), log: () => {}, gapMs: 0, idle: activity.idle, openReader: () => reader }).run();
  const most = Math.min(availableParallelism(), 4);
  assert.deepEqual(cores, [1, 1, most, 1]);
});
