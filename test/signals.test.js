import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { toDay } from '../src/history.js';
import { HUBS, JITA } from '../src/stations.js';
import { createSignals, hubYear, signalOf, withoutOdd, yearRange } from '../src/signals.js';

const END = toDay('2026-12-25');
const NOW = Date.parse('2026-12-27T12:00:00Z');
/** A year of days, oldest first. price and volume get how many days before the end it is. */
const year = (price, volume = () => 5, length = 365) => Array.from({ length }, (_, i) => length - 1 - i)
  .map((ago) => ({ day: END - ago, average: price(ago), volume: volume(ago) })).filter((d) => d.volume > 0);

test('the year has a lowest, a highest and a latest price', () => {
  const range = yearRange(year((ago) => ago < 10 ? 108 : ago > 200 && ago < 220 ? 100 : 200, (ago) => ago ? 5 : 35), END);
  assert.deepEqual([range.price, range.low, range.high, range.lastVolume, range.dailyVolume], [108, 100, 200, 35, 6]);
  // No sales on the newest day, so the last day it did sell counts
  const quiet = yearRange(year(() => 100, (ago) => ago ? 5 + ago : 0), END);
  assert.deepEqual([quiet.lastVolume, quiet.lastDay], [6, END - 1]);
});

test('the Jita price now makes a yearly low or high', () => {
  const status = (sell, price, low = 100, high = 200) => signalOf({ price, low, high }, sell)?.status ?? null;
  assert.deepEqual(signalOf({ price: 130, low: 100, high: 200 }, 102).status, 'low');
  assert.ok(Math.abs(signalOf({ price: 130, low: 100, high: 200 }, 102).offPct - 2) < 1e-9);
  assert.deepEqual([103, 104, 60].map((sell) => status(sell, 100)), ['low', null, 'low']);
  assert.deepEqual([193, 194, 206, 207].map((sell) => status(sell, 181)), [null, 'high', 'high', null]);
  assert.equal(status(198, 179), null); // asked, but not paid
  assert.equal(status(undefined, 100), null);
  // Steady: near both
  assert.equal(status(101, 105, 100, 112), null);
  assert.equal(status(101, 105, 100, 113), 'low');
});

test('a single stray sale is neither a low nor the price now', () => {
  assert.equal(yearRange(year((ago) => ago === 100 ? 0.01 : 100), END).low, 100);
  assert.equal(yearRange(year((ago) => ago === 0 ? 0.01 : 100), END).price, 100);
});

test('days of odd sales in a row are left out, but lasting drops and rises stay', () => {
  const range = (price) => yearRange(year(price), END);
  // A pile sold to a silly buy order for four days, and a few absurd prices
  assert.deepEqual((({ low, high }) => [low, high])(range((ago) => ago >= 100 && ago < 104 ? 0.01 : ago >= 50 && ago < 54 ? 9000 : 100)), [100, 100]);
  // A step down and up again, weeks apart, keeps every day
  const steps = year((ago) => ago > 60 && ago < 120 ? 20 : 100);
  assert.equal(withoutOdd(steps).length, steps.length);
  assert.equal(range((ago) => ago > 60 && ago < 120 ? 20 : 100).low, 20);
  assert.equal(range((ago) => ago < 6 ? 300 : 100).high, 300); // new, but for more than half of the last nine days
  assert.deepEqual([range((ago) => ago < 3 ? 300 : 100)].map((r) => [r.price, r.high, r.newPrice]), [[100, 100, 300]]); // too new to tell
});

test('rare sellers and items without a full year are left out', () => {
  assert.equal(yearRange(year(() => 100, (ago) => ago % 2 ? 1 : 0), END), null); // half a unit a day
  assert.equal(yearRange(year(() => 100, (ago) => ago % 3 ? 0 : 1000), END), null); // many, but on few days
  assert.ok(yearRange(year(() => 100, () => 1), END));
  assert.equal(yearRange(year(() => 100, () => 5, 300), END), null); // new
  assert.equal(yearRange(year(() => 100, (ago) => ago < 7 ? 0 : 50), END), null); // stopped selling
});

test('the list is worked out in the background, and again when a day is added', async () => {
  const db = openDb(':memory:');
  const add = db.prepare('INSERT OR REPLACE INTO history_days VALUES (?, ?, ?, ?, ?, ?)');
  const file = db.prepare('INSERT INTO history_files VALUES (?, 1, 1)');
  const trade = (id, days) => days.forEach((d) => add.run(id, d.day, d.average, d.average, d.average, d.volume));
  trade(1, year((ago) => ago < 5 ? 130 : ago === 200 || ago === 201 || ago === 202 ? 100 : 150));
  trade(2, year((ago) => ago < 5 ? 130 : ago === 200 || ago === 201 || ago === 202 ? 100 : 150));
  trade(4, year((ago) => ago < 3 ? 300 : ago % 100 ? 100 : 90));
  trade(3, year(() => 100)); // not on the market any more
  file.run(END);
  const type = (id, more) => [id, { id, name: `Item ${id}`, marketGroupId: 1, published: 1, ...more }];
  const data = { types: new Map([type(1), type(2), type(4), type(3, { marketGroupId: null })]) };
  const signals = createSignals(db);
  const prices = new Map([[1, { sell: 102 }], [2, { sell: 167 }], [3, { sell: 100 }]]);
  assert.equal(signals.count(JITA, { types: new Map() }, prices, NOW).count, null);
  assert.equal(signals.count(JITA, data, prices, NOW).count, null); // started
  assert.deepEqual([...(await signals.rows(JITA, data, prices, NOW)).keys()], [1]);
  assert.deepEqual(signals.count(JITA, data, prices, NOW), { count: 1, at: NOW });

  // Three days at a new price count once today's price agrees
  const risen = async (sell) => (await signals.rows(JITA, data, new Map([[4, { sell }]]), NOW)).get(4);
  assert.deepEqual((({ status, price, high }) => [status, price, high])(await risen(305)), ['high', 300, 300]);
  assert.equal((await risen(109)), undefined);
  // New prices count at once
  assert.equal(signals.count(JITA, data, new Map([[1, { sell: 120 }]]), NOW).count, 0);

  trade(2, [1, 2, 3].map((n) => ({ day: END + n, average: 165, volume: 5 })));
  for (const n of [1, 2, 3]) file.run(END + n);
  const later = NOW + 3 * 86_400_000;
  assert.equal(signals.count(JITA, data, prices, later).count, 1); // still the old answer, while it reads
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(signals.count(JITA, data, prices, later + 1), { count: 2, at: later });
});

test('another trade hub has the lows and highs of its own region', async () => {
  const db = openDb(':memory:');
  const [amarr, dodixie] = HUBS;
  const add = db.prepare('INSERT INTO hub_sales (region_id, day, type_id, volume, average) VALUES (?, ?, 1, ?, ?)');
  const file = db.prepare('INSERT INTO hub_files (region_id, day, total) VALUES (?, ?, 1)');
  for (const d of year((ago) => ago > 100 ? 100 : 150)) { add.run(amarr.regionId, d.day, d.volume, d.average); file.run(amarr.regionId, d.day); }
  for (const d of year(() => 100, () => 5, 90)) { add.run(dodixie.regionId, d.day, d.volume, d.average); file.run(dodixie.regionId, d.day); }
  const data = { types: new Map([[1, { id: 1, name: 'Item', marketGroupId: 1, published: 1 }]]) };
  const signals = createSignals(db), prices = new Map([[1, { sell: 101 }]]);
  const { status, low, high, lastDay } = (await signals.rows(amarr, data, prices, NOW)).get(1);
  assert.deepEqual([status, low, high, lastDay], ['low', 100, 150, END]);
  assert.equal((await signals.rows(dodixie, data, prices, NOW)).size, 0); // 90 days are no year
  assert.equal((await signals.rows(JITA, data, prices, NOW)).size, 0);
  assert.deepEqual([hubYear(db, amarr.regionId), hubYear(db, dodixie.regionId)].map((y) => y.days), [365, 90]);
  assert.equal(signals.count(amarr, data, prices, NOW).count, 1);
});
