import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { toDay } from '../src/history.js';
import { createSignals, yearRange } from '../src/signals.js';

const END = toDay('2026-12-25');
const NOW = Date.parse('2026-12-27T12:00:00Z');
/** A year of days, oldest first. price and volume get how many days before the end it is. */
const year = (price, volume = () => 5, length = 365) => Array.from({ length }, (_, i) => length - 1 - i)
  .map((ago) => ({ day: END - ago, average: price(ago), volume: volume(ago) })).filter((d) => d.volume > 0);

test('the price now is compared with the lowest and highest of the year', () => {
  const range = yearRange(year((ago) => ago < 10 ? 108 : ago > 200 && ago < 220 ? 100 : 200, (ago) => ago ? 5 : 35), END);
  assert.deepEqual([range.price, range.low, range.high, range.lastVolume, range.dailyVolume], [108, 100, 200, 35, 6]);
  assert.ok(Math.abs(range.aboveLowPct - 8) < 1e-9 && Math.abs(range.belowHighPct - 46) < 1e-9);
  // No sales on the newest day, so the last day it did sell counts
  const quiet = yearRange(year(() => 100, (ago) => ago ? 5 + ago : 0), END);
  assert.deepEqual([quiet.lastVolume, quiet.lastDay], [6, END - 1]);
});

test('a single stray sale is neither a low nor the price now', () => {
  assert.equal(yearRange(year((ago) => ago === 100 ? 0.01 : 100), END).low, 100);
  assert.equal(yearRange(year((ago) => ago === 0 ? 0.01 : 100), END).price, 100);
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
  trade(1, year((ago) => ago < 5 ? 109 : ago === 200 || ago === 201 || ago === 202 ? 100 : 150));
  trade(2, year((ago) => ago < 5 ? 111 : ago === 200 || ago === 201 || ago === 202 ? 100 : 150));
  trade(3, year(() => 100)); // not on the market any more
  file.run(END);
  const type = (id, more) => [id, { id, name: `Item ${id}`, marketGroupId: 1, published: 1, ...more }];
  const data = { types: new Map([type(1), type(2), type(3, { marketGroupId: null })]) };
  const signals = createSignals(db);
  assert.equal(signals.count({ types: new Map() }, NOW).count, null);
  assert.equal(signals.count(data, NOW).count, null); // started
  assert.deepEqual([...(await signals.rows(data, NOW)).keys()], [1]);
  assert.deepEqual(signals.count(data, NOW), { count: 1, at: NOW });

  trade(2, [1, 2, 3].map((n) => ({ day: END + n, average: 105, volume: 5 })));
  for (const n of [1, 2, 3]) file.run(END + n);
  const later = NOW + 3 * 86_400_000;
  assert.equal(signals.count(data, later).count, 1); // still the old answer, while it reads
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(signals.count(data, later + 1), { count: 2, at: later });
});
