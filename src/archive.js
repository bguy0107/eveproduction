import { toDay } from './history.js';

const COLUMNS = ['date', 'region_id', 'type_id', 'average', 'highest', 'lowest', 'volume'];

/** Picks one region's rows for the given items out of an EVE Ref market history file. */
export async function parseArchive(lines, regionId, typeIds) {
  let at = null;
  const rows = [];
  for await (const line of lines) {
    if (!line) continue;
    const cells = line.split(',');
    if (!at) {
      at = COLUMNS.map((name) => cells.indexOf(name));
      if (at.includes(-1)) throw new Error(`EVE Ref changed its file layout: ${line.slice(0, 200)}`);
      continue;
    }
    const [date, region, typeId, average, highest, lowest, volume] = at.map((i) => cells[i]);
    if (Number(region) !== regionId || !typeIds.has(Number(typeId))) continue;
    const row = { typeId: Number(typeId), day: toDay(date), average: Number(average), highest: Number(highest),
      lowest: Number(lowest), volume: Number(volume) };
    if (Object.values(row).every(Number.isFinite)) rows.push(row);
  }
  if (!at) throw new Error('EVE Ref sent an empty file');
  return rows;
}
