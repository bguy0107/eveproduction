import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAsks, findStepJobs, inventionAsks, noteTick } from '../src/step-jobs.js';

const HOUR = 3600_000, NOW = 1000 * HOUR, HERE = 1, THERE = 2;
const ask = (more = {}) => ({ step: 'make/9', activity: 'reaction', typeId: 9, name: 'Nine', place: HERE, runs: 10, seconds: 7200, tickedAt: NOW - HOUR, ...more });
let id = 1;
const job = (more = {}) => ({ id: id++, activity: 'reaction', typeId: 9, runs: 10, status: 'active', startsAt: NOW - HOUR, endsAt: NOW + 5 * HOUR, locationId: HERE, ...more });
const find = (asks, jobs, now = NOW) => { const found = findStepJobs(asks, jobs, now); return asks.map((a) => found.get(a)); };

test('a ticked step is done when its job in the game is', () => {
  assert.deepEqual(find([ask()], [job()]), [{ state: 'running', endsAt: NOW + 5 * HOUR }]);
  // Split over more jobs, the last one counts, and it says when some runs weren't started
  assert.deepEqual(find([ask()], [job({ runs: 6 }), job({ runs: 4, endsAt: NOW + 9 * HOUR })]), [{ state: 'running', endsAt: NOW + 9 * HOUR }]);
  assert.deepEqual(find([ask()], [job({ runs: 6 })]), [{ state: 'running', endsAt: NOW + 5 * HOUR, runs: 6, of: 10 }]);
  assert.equal(find([ask()], [job({ status: 'ready', endsAt: NOW - 1 })])[0].state, 'ready');
  assert.equal(find([ask()], [job({ status: 'paused' })])[0].state, 'paused');
  // Another item, place or activity isn't it
  for (const other of [{ typeId: 8 }, { locationId: THERE }, { activity: 'manufacturing' }]) assert.equal(find([ask()], [job(other)])[0].state, 'estimate');
  assert.equal(find([ask({ place: null })], [job({ locationId: THERE })])[0].state, 'running');
});

test('until EVE lists the job there is an estimate from the tick', () => {
  assert.deepEqual(find([ask()], []), [{ state: 'estimate', endsAt: NOW + HOUR }]);
  // Not for one that must be over, that was ticked before this was noted, or that takes an unknown time
  for (const more of [{ tickedAt: NOW - 3 * HOUR }, { tickedAt: null }, { seconds: null }]) assert.deepEqual(find([ask(more)], []), [undefined]);
});

test('a delivered job only counts for a step that was ticked before', () => {
  const delivered = (endsAt) => job({ status: 'delivered', startsAt: endsAt - HOUR, endsAt });
  assert.equal(find([ask()], [delivered(NOW - 60_000)])[0].state, 'delivered');
  assert.equal(find([ask()], [delivered(NOW - 2 * HOUR)])[0].state, 'estimate');
  assert.equal(find([ask()], [delivered(NOW - 60_000), job()])[0].state, 'running');
});

test('steps for the same item each get their own job, by when they were ticked', () => {
  const early = ask({ tickedAt: NOW - 9 * HOUR }), late = ask();
  const first = job({ startsAt: NOW - 9 * HOUR, endsAt: NOW + HOUR }), second = job();
  assert.deepEqual(find([late, early], [first, second]).map((f) => f.endsAt), [second.endsAt, first.endsAt]);
  assert.deepEqual(find([late, early], [second]).map((f) => f?.state), ['running', undefined]);
  // Without knowing how many runs, it takes all of them
  assert.equal(find([ask({ runs: null })], [job(), job({ endsAt: NOW + 7 * HOUR })])[0].endsAt, NOW + 7 * HOUR);
});

test('what to look for comes from the plan and the ticks', () => {
  const data = { recipeByProduct: new Map([[9, { kind: 'reaction' }], [8, { kind: 'manufacturing' }]]), types: new Map([[9, { name: 'Nine' }], [8, { name: 'Eight' }], [7, { name: 'Seven' }]]) };
  const build = { done: ['buy', 'make/9', 'make/8'], ticked: { 'make/9': 5 }, blueprint: null, location: 'Here', builtAt: HERE, reactsAt: 'There', reactAt: null, useStock: false,
    makes: [{ step: 'make/9', runs: 3, seconds: 60 }], build: { kind: 'manufacturing', typeId: 7, runs: 2, seconds: 30 } };
  assert.deepEqual(buildAsks(data, build).map((a) => [a.step, a.activity, a.place, a.runs, a.seconds, a.tickedAt]),
    [['make/9', 'reaction', undefined, 3, 60, 5], ['make/8', 'manufacturing', HERE, null, null, null]]);
  assert.equal(buildAsks(data, { ...build, useStock: true })[0].runs, null);
  assert.deepEqual(buildAsks(data, { ...build, done: ['build'], location: null }).map((a) => [a.step, a.place, a.runs]), [['build', null, 2]]);
  const invention = { done: ['copy', 'invent'], ticked: {}, relic: false, sourceId: 4, source: 'Four', copiesAt: 'Here', copyAt: HERE, copySeconds: 9, blueprintId: 5, name: 'Five', location: null, builtAt: null, attempts: 6, seconds: 8 };
  assert.deepEqual(inventionAsks(invention).map((a) => [a.activity, a.typeId, a.place, a.runs]), [['copying', 4, HERE, null], ['invention', 5, null, 6]]);
  assert.deepEqual([noteTick({ a: 1 }, 'b', true, 2), noteTick({ a: 1, b: 2 }, 'a', false)], [{ a: 1, b: 2 }, { b: 2 }]);
});
