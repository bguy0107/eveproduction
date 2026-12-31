import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { seedSampleMarket } from '../src/demo.js';
import { readSettings } from '../src/costs.js';
import { saveJobs } from '../src/jobs.js';
import { saveOrders } from '../src/orders.js';
import { changeJob, queuedJobs } from '../src/queue.js';
import { addTarget, changeTarget, queueShort, removeTarget, TargetError, targetRows } from '../src/targets.js';

const RIFTER = 587, RIFTER_BP = 691, WOLF = 11371, WOLF_BP = 11372, COMPOSITE = 16670, STATION = 60003760, NOW = Date.now();
const OWNERS = ['char:1', 'corp:2'];
const at = (hours) => new Date(NOW + hours * 3600_000).toISOString();

function start() {
  const db = openDb(':memory:');
  seedSampleMarket(db);
  db.prepare("INSERT INTO users (id, created_at) VALUES (1, 0), (2, 0)").run();
  const data = loadStaticData(db);
  const rows = () => targetRows(db, data, 1, OWNERS, NOW);
  return { db, data, rows, row: (typeId = RIFTER) => rows().find((r) => r.typeId === typeId),
    keep: (typeId, quantity) => addTarget(db, data, 1, { typeId, quantity }, NOW),
    queue: (blueprints, typeId) => queueShort(db, data, 1, OWNERS, blueprints, typeId, { settings: readSettings({}), places: new Map(), defaults: { build: null, react: null }, now: NOW }),
    queued: () => queuedJobs(db, 1).map((j) => [j.blueprint_id, j.item_id, j.runs]) };
}
let item = 1;
const print = (type_id, runs, me = 0) => ({ item_id: item++, type_id, runs, me, te: 0, quantity: 1, location: STATION, owner: 'char:1' });
const job = (more) => ({ job_id: 1, activity_id: 1, blueprint_type_id: RIFTER_BP, product_type_id: RIFTER, runs: 3, status: 'active', installer_id: 1, facility_id: STATION, start_date: at(-1), end_date: at(1), ...more });

test('only items that can be built get a target, and each person has their own', () => {
  const { db, data, keep, rows } = start();
  assert.deepEqual(keep(RIFTER, 20), { name: 'Rifter', added: true, target: 20 });
  assert.deepEqual(keep(RIFTER, 5), { name: 'Rifter', added: false, target: 20 }); // doesn't overwrite it
  for (const [typeId, quantity] of [[34, 1], [RIFTER_BP, 1], [999_999, 1], ['587', 1], [WOLF, 0], [WOLF, 1.5], [WOLF, 2e9]]) assert.throws(() => keep(typeId, quantity), TargetError);
  assert.deepEqual(targetRows(db, data, 2, OWNERS, NOW), []);
  assert.throws(() => changeTarget(db, 2, RIFTER, 3), TargetError);
  changeTarget(db, 1, RIFTER, 3);
  assert.equal(rows()[0].target, 3);
  removeTarget(db, 2, RIFTER);
  assert.equal(rows().length, 1);
  removeTarget(db, 1, RIFTER);
  assert.deepEqual(rows(), []);
});

test('stock, sell orders, running jobs and the build queue count toward a target, and nothing else does', () => {
  const { db, keep, row, queue } = start();
  keep(RIFTER, 30);
  const asset = db.prepare('INSERT INTO assets (owner, item_id, type_id, quantity) VALUES (?, ?, ?, ?)');
  asset.run('char:1', 1, RIFTER, 2);
  asset.run('corp:2', 2, RIFTER, 3);
  asset.run('char:9', 3, RIFTER, 100); // someone else's
  const order = { type_id: RIFTER, is_buy_order: false, price: 1, volume_remain: 4, volume_total: 10, location_id: STATION, issued: at(-1), duration: 90 };
  saveOrders(db, 'corp:2', [{ ...order, order_id: 1 }]);
  saveOrders(db, 'char:1', [{ ...order, order_id: 1 }, { ...order, order_id: 2, is_buy_order: true }, { ...order, order_id: 3, issued: at(-24 * 100) }]); // the same one, a buy order, and one that ran out
  saveJobs(db, 'char:1', [job(), job({ job_id: 2, runs: 2, end_date: at(-0.5) }), job({ job_id: 3, activity_id: 5, product_type_id: RIFTER_BP, runs: 50 }), job({ job_id: 4, status: 'delivered' })]);
  const { stock, selling, building, queued, short, runs } = row();
  assert.deepEqual({ stock, selling, building, queued, short, runs }, { stock: 5, selling: 4, building: 5, queued: 0, short: 16, runs: 16 });

  assert.deepEqual(queue([print(RIFTER_BP, -1)]), { names: ['Rifter'], jobs: 1, left: 0 });
  assert.deepEqual([row().queued, row().short], [16, 0]);
  assert.throws(() => queue([]), TargetError); // pressing it twice adds nothing
  changeJob(db, 1, queuedJobs(db, 1)[0].id, new Map(), { step: 'build', isDone: true });
  assert.deepEqual([row().queued, row().short], [0, 16]);
});

test('whole runs cover what is short of something made in batches', () => {
  const { keep, row, queue, queued } = start();
  keep(COMPOSITE, 10_001);
  assert.equal(row(COMPOSITE).runs, 2);
  queue([]);
  assert.deepEqual(queued(), [[46166, null, 2]]);
  assert.deepEqual([row(COMPOSITE).queued, row(COMPOSITE).short], [20_000, 0]);
});

test('the best original is used before copies', () => {
  const { keep, queue, queued } = start();
  keep(RIFTER, 40);
  const best = print(RIFTER_BP, -1, 8);
  queue([print(RIFTER_BP, 100, 10), print(RIFTER_BP, -1, 2), best]);
  assert.deepEqual(queued(), [[RIFTER_BP, best.item_id, 40]]);
});

test('copies get a job each, without those in use, and the rest becomes a job without a blueprint', () => {
  const { db, keep, row, queue, queued } = start();
  keep(WOLF, 11);
  const [low, high, busy, again] = [print(WOLF_BP, 4, 2), print(WOLF_BP, 3, 5), print(WOLF_BP, 5, 5), print(WOLF_BP, 2, 2)];
  // Being invented with, so nothing it makes counts
  saveJobs(db, 'char:1', [job({ activity_id: 8, product_type_id: 1, blueprint_type_id: WOLF_BP, blueprint_id: busy.item_id })]);
  assert.deepEqual(queue([low, high, busy, again], WOLF), { names: ['Wolf'], jobs: 4, left: 0 });
  assert.deepEqual(queued(), [[WOLF_BP, high.item_id, 3], [WOLF_BP, low.item_id, 4], [WOLF_BP, again.item_id, 2], [WOLF_BP, null, 2]]);
  assert.equal(row(WOLF).short, 0);
  // A copy that is queued isn't used again, and a job doesn't take more runs than are short.
  changeTarget(db, 1, WOLF, 12);
  const fresh = print(WOLF_BP, 10, 0);
  queue([low, high, again, fresh], WOLF);
  assert.deepEqual(queued().at(-1), [WOLF_BP, fresh.item_id, 1]);
});

test('one press adds at most 20 jobs, and says what is still short', () => {
  const { keep, row, queue } = start();
  keep(WOLF, 30);
  const copies = Array.from({ length: 25 }, () => print(WOLF_BP, 1, 2));
  assert.deepEqual(queue(copies), { names: ['Wolf'], jobs: 20, left: 1 });
  assert.equal(row(WOLF).short, 10);
  assert.deepEqual(queue(copies), { names: ['Wolf'], jobs: 6, left: 0 });
});
