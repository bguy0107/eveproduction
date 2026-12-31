import { transaction } from './db.js';
import { HUBS, STATIONS } from './stations.js';

const DAY_MS = 24 * 3600_000;
const TYPES_PER_DELETE = 500;

/** Deletes a table's rows from before a day, a few items at a time so the pages can go on. */
async function dropRows(db, table, before, gapMs, where = '') {
  const last = db.prepare(`SELECT MAX(type_id) AS id FROM ${table} ${where && `WHERE ${where} 1`}`).get().id ?? 0;
  // One item at a time finds its oldest days right away. A range of items would read all their days.
  const drop = db.prepare(`DELETE FROM ${table} WHERE ${where} type_id = ? AND day < ?`);
  for (let id = 0; id <= last; id += TYPES_PER_DELETE) {
    transaction(db, () => { for (let n = id; n < id + TYPES_PER_DELETE; n++) drop.run(n, before); });
    await new Promise((r) => setTimeout(r, gapMs));
  }
}

const firstKept = (keepDays, now) => Math.floor(now / DAY_MS) - keepDays;

/** Deletes prices and estimated sales at the trade hubs from more than `keepDays` days ago. */
export async function dropOldStationDays(db, keepDays, now = Date.now(), gapMs = 20) {
  const before = firstKept(keepDays, now);
  for (const table of ['station_days', 'station_sales']) for (const { id } of STATIONS) await dropRows(db, table, before, gapMs, `station_id = ${id} AND`);
  for (const table of ['station_files', 'station_sales_days']) db.prepare(`DELETE FROM ${table} WHERE day < ?`).run(before);
}

/** Deletes The Forge's sales history from more than `keepDays` days ago. */
export async function dropOldHistory(db, keepDays, now = Date.now(), gapMs = 20) {
  const before = firstKept(keepDays, now);
  // First, because a day that counts as read but has no sales would look like a day without any.
  transaction(db, () => {
    db.prepare('DELETE FROM history_files WHERE day < ?').run(before);
    db.prepare('DELETE FROM history_types WHERE covered_to < ?').run(before);
    db.prepare('UPDATE history_types SET covered_from = ?1 WHERE covered_from < ?1').run(before);
  });
  await dropRows(db, 'history_days', before, gapMs);
}

/** Deletes the sales in the regions of the other trade hubs from more than `keepDays` days ago. */
export async function dropOldHubSales(db, keepDays, now = Date.now(), gapMs = 20) {
  const before = firstKept(keepDays, now);
  db.prepare('DELETE FROM hub_files WHERE day < ?').run(before);
  for (const { regionId } of HUBS) await dropRows(db, 'hub_sales', before, gapMs, `region_id = ${regionId} AND`);
}
