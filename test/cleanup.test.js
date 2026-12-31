import test from 'node:test';
import assert from 'node:assert/strict';
import { dropOldHistory, dropOldStationDays } from '../src/cleanup.js';
import { KEEP_DAYS, loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { STATIONS } from '../src/stations.js';

const DAY_MS = 24 * 3600_000;
const TODAY = 20_818;
const NOW = TODAY * DAY_MS + DAY_MS / 2;
const FIRST = TODAY - KEEP_DAYS; // the oldest day that stays

const daysIn = (db, table) => db.prepare(`SELECT DISTINCT day FROM ${table} ORDER BY day`).all().map((r) => r.day);

test('market data older than the limit is deleted, and nothing else', async () => {
  const db = openDb(':memory:');
  const days = [FIRST - 400, FIRST - 1, FIRST, TODAY - 1];
  for (const day of days) {
    for (const type of [34, 70_000]) {
      for (const { id } of STATIONS) {
        db.prepare('INSERT INTO station_days VALUES (?, ?, ?, 1, 1)').run(id, type, day);
        db.prepare('INSERT INTO station_sales VALUES (?, ?, ?, 1, 1, 0, 0)').run(id, type, day);
      }
      db.prepare('INSERT INTO history_days VALUES (?, ?, 1, 1, 1, 1)').run(type, day);
    }
    for (const { id } of STATIONS) {
      db.prepare('INSERT INTO station_files VALUES (?, ?)').run(id, day);
      db.prepare('INSERT INTO station_sales_days VALUES (?, ?, 1440, 0, 0)').run(id, day);
    }
    db.prepare('INSERT INTO history_files VALUES (?, 1, 1)').run(day);
  }
  db.prepare('INSERT INTO history_types VALUES (34, 0, ?, ?), (35, 0, ?, ?)').run(FIRST - 400, TODAY - 1, FIRST - 400, FIRST - 300);
  await dropOldStationDays(db, KEEP_DAYS, NOW, 0);
  for (const table of ['station_days', 'station_sales', 'station_files', 'station_sales_days']) assert.deepEqual(daysIn(db, table), days.slice(2), table);
  assert.equal(daysIn(db, 'history_days').length, 4);
  await dropOldHistory(db, KEEP_DAYS, NOW, 0);
  for (const table of ['history_days', 'history_files']) assert.deepEqual(daysIn(db, table), days.slice(2), table);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM history_days').get().n, 4); // both items
  // Deleted days don't count as days without sales
  assert.deepEqual(db.prepare('SELECT type_id, covered_from FROM history_types').all().map((r) => ({ ...r })), [{ type_id: 34, covered_from: FIRST }]);
});

test('the limit is five years, unless the settings ask for something else', () => {
  const saved = { ...process.env };
  const keep = (jita, history) => {
    process.env.JITA_HISTORY_DAYS = jita;
    process.env.HISTORY_DAYS = history;
    const { jitaKeepDays, historyKeepDays } = loadConfig({ demo: true });
    return [jitaKeepDays, historyKeepDays];
  };
  try {
    assert.deepEqual(keep('', '1095'), [1825, 1825]);
    assert.deepEqual(keep('90', '0'), [90, 1825]);
    assert.deepEqual(keep('4000', '3650'), [4000, 3710]); // what is loaded is not deleted again
  } finally {
    process.env = saved;
  }
});
