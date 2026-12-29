import { toDay } from './history.js';

const COLUMNS = ['date', 'region_id', 'type_id', 'average', 'highest', 'lowest', 'volume'];

/** The rows of an EVE Ref market history file for the given regions and items. */
async function* readRows(lines, regionIds, typeIds) {
  let at = null;
  for await (const line of lines) {
    if (!line) continue;
    const cells = line.split(',');
    if (!at) {
      at = COLUMNS.map((name) => cells.indexOf(name));
      if (at.includes(-1)) throw new Error(`EVE Ref changed its file layout: ${line.slice(0, 200)}`);
      continue;
    }
    const [date, region, typeId, average, highest, lowest, volume] = at.map((i) => cells[i]);
    if (!regionIds.has(Number(region)) || !typeIds.has(Number(typeId))) continue;
    const row = { regionId: Number(region), typeId: Number(typeId), day: toDay(date), average: Number(average), highest: Number(highest),
      lowest: Number(lowest), volume: Number(volume) };
    if (Object.values(row).every(Number.isFinite)) yield row;
  }
  if (!at) throw new Error('EVE Ref sent an empty file');
}

/** Picks one region's rows for the given items out of such a file. */
export async function parseArchive(lines, regionId, typeIds) {
  const rows = [];
  for await (const { regionId: _, ...row } of readRows(lines, new Set([regionId]), typeIds)) rows.push(row);
  return rows;
}

/** Picks how many were sold in several regions, and at what average price. */
export async function parseSales(lines, regionIds, typeIds) {
  const rows = [];
  for await (const { regionId, typeId, day, volume, average } of readRows(lines, regionIds, typeIds)) rows.push({ regionId, typeId, day, volume, average });
  return rows;
}
