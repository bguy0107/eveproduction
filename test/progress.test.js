import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { createProgress } from '../src/progress.js';

function setUp() {
  const clock = { at: 1_000_000 };
  return { clock, progress: createProgress({ db: openDb(':memory:'), now: () => clock.at }) };
}

test('the time left follows the recent pace of a load that slows down', () => {
  const { clock, progress } = setUp();
  const load = progress.start('history');
  for (let left = 1099; left >= 1000; left--) { clock.at += 3000; load.step(left); }
  assert.deepEqual(progress.current(), [{ kind: 'history', msLeft: 3_000_000 }]);
  for (let left = 999; left >= 900; left--) { clock.at += 7000; load.step(left); }
  assert.deepEqual(progress.current(), [{ kind: 'history', msLeft: 6_300_000 }]);
  // Counts down between steps, but a step that hangs doesn't use up the time of the others
  clock.at += 2000;
  assert.equal(progress.current()[0].msLeft, 6_298_000);
  clock.at += 60_000;
  assert.equal(progress.current()[0].msLeft, 6_293_000);
  load.end();
  assert.deepEqual(progress.current(), []);
});

test('steps that finish in batches of ten give a steady estimate, once there are enough of them', () => {
  const { clock, progress } = setUp();
  const load = progress.start('history');
  const estimates = [];
  for (let n = 1; n <= 300; n++) {
    clock.at += n % 10 ? 1000 : 21_000; // 3 seconds each on average
    load.step(1000 - n);
    if (n === 20) assert.equal(progress.current()[0].msLeft, null);
    if (n > 101) estimates.push(progress.current()[0].msLeft / (1000 - n));
  }
  assert.ok(estimates.every((ms) => ms === 3000));
});

test('a load without steps is estimated from how long its parts took last time', () => {
  const { clock, progress } = setUp();
  progress.took('char:1', 8000);
  progress.took('corp:2', 12_000);
  const load = progress.start('assets', ['char:1', 'corp:2']);
  assert.deepEqual(progress.current(), [{ kind: 'assets', msLeft: 20_000 }]);
  clock.at += 25_000;
  assert.deepEqual(progress.current(), [{ kind: 'assets', msLeft: null }]);
  load.end();
});

test('short loads give no warning, unless they turn out to be long', () => {
  const { clock, progress } = setUp();
  progress.took('prices', 6000);
  progress.start('prices');
  progress.start('assets', []); // nothing was due
  assert.deepEqual(progress.current(), []);
  clock.at += 10_000;
  assert.deepEqual(progress.current(), [{ kind: 'prices', msLeft: null }, { kind: 'assets', msLeft: null }]);
});

test('two loads of the same kind show as one, until the last is done', () => {
  const { progress } = setUp();
  progress.took('char:1', 20_000);
  progress.took('char:2', 40_000);
  const first = progress.start('assets', ['char:1']);
  const second = progress.start('assets', ['char:2']);
  assert.deepEqual(progress.current(), [{ kind: 'assets', msLeft: 40_000 }]);
  second.end();
  assert.deepEqual(progress.current(), [{ kind: 'assets', msLeft: 20_000 }]);
  first.end();
  assert.deepEqual(progress.current(), []);
});
