import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { seedSampleMarket } from '../src/demo.js';
import { loadStaticData } from '../src/sde.js';
import { loadMarket } from '../src/market.js';
import { createCalculator, readSettings } from '../src/costs.js';
import { saveJobs } from '../src/jobs.js';
import { saveAssets } from '../src/sync.js';
import { saveTransactions } from '../src/wallets.js';
import { matchBuilds, realBuilds } from '../src/build-ledger.js';

const DAY = 86_400_000, NOW = Date.now(), STATION = 60003760, STRUCTURE = 1_030_000_000_001;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b)), `${a} is not ${b}`);

const buy = (key, at, quantity, price) => ({ kind: 'buy', key, at, quantity, price });
const sell = (key, at, quantity, price) => ({ kind: 'sell', key, at, quantity, price });
const job = (id, at, finishedAt, uses, makes, fee = 0) => ({ kind: 'job', id, at, finishedAt, fee, feeKnown: true,
  uses: uses.map(([key, quantity, fallback = null]) => ({ key, quantity, fallback })), makes: { key: makes[0], quantity: makes[1] } });

test('a job uses the oldest materials that were there when it started, and a sale the oldest units', () => {
  const jobs = matchBuilds([sell('ship', 9, 3, 100), job(1, 3, 4, [['ore', 15]], ['ship', 2], 10), job(2, 5, 6, [['ore', 10, 9]], ['ship', 2]),
    buy('ore', 1, 10, 1), buy('ore', 2, 10, 2), buy('ore', 7, 50, 1000)]);
  const one = jobs.get(1), two = jobs.get(2);
  assert.deepEqual([one.cost, one.recorded, one.each, one.sold, one.received], [10 + 10 + 10, 30, 15, 2, 200]);
  // 5 were left, and the purchase after it started can't have gone in
  assert.deepEqual([two.cost, two.recorded, two.uses[0].found, two.sold], [5 * 2 + 5 * 9, 10, 5, 1]);
});

test('parts cost what making them did, running jobs use materials up, and an unknown price makes the cost unknown', () => {
  const jobs = matchBuilds([buy('ore', 1, 10, 3), job(1, 2, 3, [['ore', 4]], ['part', 4], 8), job(2, 4, null, [['ore', 6]], ['part', 6]),
    job(3, 5, 6, [['part', 2], ['ore', 1, 50]], ['ship', 1]), job(4, 6, 7, [['gas', 1]], ['bomb', 1])]);
  assert.deepEqual([...jobs.keys()], [1, 3, 4]);
  assert.deepEqual([jobs.get(1).each, jobs.get(1).used, jobs.get(3).cost, jobs.get(3).recorded], [5, 2, 60, 10]);
  assert.deepEqual([jobs.get(4).cost, jobs.get(4).each], [null, null]);
});

test('the next copies that work pay for failed inventions', () => {
  const invent = (id, at, quantity) => ({ ...job(id, at, at + 1, [], ['copy', quantity], 100), pool: true });
  const jobs = matchBuilds([invent(1, 1, 0), invent(2, 3, 10), invent(3, 5, 10), job(4, 7, 8, [['copy', 10]], ['ship', 10]), job(5, 9, 10, [['copy', 10]], ['ship', 10])]);
  assert.deepEqual([jobs.get(4).cost, jobs.get(5).cost], [200, 100]);
});

function setup() {
  const db = openDb(':memory:');
  seedSampleMarket(db);
  const data = loadStaticData(db), market = loadMarket(db), settings = readSettings({ structure: 'raitaru', includeInvention: true });
  const calculatorWith = (changes) => createCalculator(data, market, { ...settings, ...changes });
  const read = (owners) => realBuilds(db, data, owners, NOW, { market, settings, owned: new Map(), calculator: calculatorWith({}), stationCalculator: calculatorWith({ structure: 'station' }) });
  const at = (days) => new Date(NOW + days * DAY).toISOString();
  let id = 1;
  const trade = (days, type_id, quantity, unit_price, is_buy = true) => ({ transaction_id: id++, date: at(days), type_id, quantity, unit_price, is_buy, client_id: 9, location_id: STATION, journal_ref_id: -1 });
  const finished = (job_id, blueprint_id, start, end, more) => ({ job_id, activity_id: 1, blueprint_id, blueprint_type_id: 691, product_type_id: 587, runs: 1, status: 'delivered',
    installer_id: 1, facility_id: STATION, start_date: at(start), end_date: at(end), completed_date: at(end), cost: 1000, ...more });
  const print = (item_id, type_id, runs, material_efficiency) => ({ item_id, type_id, quantity: runs === -1 ? -1 : -2, runs, material_efficiency, time_efficiency: 0, location_id: STATION });
  return { db, read, trade, finished, print };
}

test('a build costs what was paid, for the ME of its blueprint, also after a copy is used up', () => {
  const { db, read, trade, finished, print } = setup();
  saveAssets(db, 'corp:1', [], [print(50, 691, 1, 5)]);
  saveAssets(db, 'corp:1', [], []);
  // The character buys, and the corporation builds and sells
  saveTransactions(db, 'char:1', 1, [trade(-9, 34, 1e6, 2), trade(-9, 35, 1e6, 3), trade(-9, 36, 1e6, 5), trade(-9, 37, 100, 7), trade(-1, 34, 1e6, 900)]);
  saveTransactions(db, 'corp:1', 1, [trade(-2, 587, 1, 1e6, false)]);
  saveJobs(db, 'corp:1', [finished(1, 50, -5, -4)]);
  saveJobs(db, 'char:1', [finished(1, 50, -5, -4), finished(2, 51, -5, -4, { facility_id: STRUCTURE })]);
  const { rows } = read(['char:1', 'corp:1']);
  assert.deepEqual(rows.map((r) => [r.id, r.owner, r.me, r.meKnown]).sort((a, b) => a[0] - b[0]), [[1, 'corp:1', 5, true], [2, 'char:1', 10, false]]);
  const one = rows.find((r) => r.id === 1), two = rows.find((r) => r.id === 2);
  assert.deepEqual(one.uses.filter((u) => !u.copy).map((u) => u.quantity), [30400, 5700, 2375, 475]);
  assert.equal(two.uses[0].quantity, Math.ceil(32000 * 0.9 * 0.99)); // the structure from Settings only counts in structures
  const [isogen] = db.prepare('SELECT sell FROM station_days WHERE station_id = 60003760 AND type_id = 37 AND day = ?').all(Math.floor((NOW - 5 * DAY) / DAY));
  assert.equal(one.uses[3].found + two.uses[3].found, 100); // of the last mineral only 100 were bought
  const paid = 30400 * 2 + 5700 * 3 + 2375 * 5, isogenCost = one.uses[3].found * 7 + (475 - one.uses[3].found) * isogen.sell;
  near(one.cost, 1000 + paid + isogenCost);
  near(one.recordedPct, (1000 + paid + one.uses[3].found * 7) / one.cost * 100);
  near(one.profit, 1e6 * (1 - 0.03375 - 0.015) - one.cost);
  assert.deepEqual([one.sold, two.sold, two.profit], [1, 0, null]);
});

test('a Tech II build pays for the invention of its copy, and originals for nothing', () => {
  const { db, read, trade, finished, print } = setup();
  saveAssets(db, 'char:1', [], [print(60, 11372, 1, 2), print(61, 691, -1, 10)]);
  saveTransactions(db, 'char:1', 1, [trade(-20, 20172, 100, 10), trade(-20, 20410, 100, 20)]);
  saveJobs(db, 'char:1', [
    finished(1, 61, -19, -18, { activity_id: 5, product_type_id: 691, runs: 1, licensed_runs: 4, cost: 400 }),
    finished(2, 70, -17, -16, { activity_id: 8, product_type_id: 11372, runs: 2, successful_runs: 0, cost: 50 }),
    finished(3, 70, -15, -14, { activity_id: 8, product_type_id: 11372, runs: 2, successful_runs: 1, cost: 50 }),
    finished(4, 60, -13, -12, { blueprint_type_id: 11372, product_type_id: 11371 }),
    finished(5, 61, -13, -12),
  ]);
  const { rows } = read(['char:1']);
  const copies = (id) => rows.find((r) => r.id === id).uses.filter((u) => u.copy);
  assert.deepEqual(rows.map((r) => r.id).sort(), [4, 5]);
  // 4 attempts, each with 2 of both datacores and a copied run
  assert.deepEqual(copies(4), [{ typeId: 11372, copy: true, quantity: 1, found: 1, cost: 4 * (2 * 10 + 2 * 20) + 100 + 400 }]);
  assert.deepEqual(copies(5), []);
});
