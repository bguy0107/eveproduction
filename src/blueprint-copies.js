import { getMeta, setMeta, transaction } from './db.js';
import { FIRST_STRUCTURE_ID } from './names.js';

const BLOCK = 512;

/** Reads a tar file as it comes in, and gives every line to onLine(file, line). Stops once onLine answers false. */
export async function readTar(chunks, onLine) {
  let held = Buffer.alloc(0);
  let name = null; // of the file being read, or null in front of a header
  let left = 0;
  let padding = 0;
  let text = '';
  for await (const chunk of chunks) {
    held = held.length ? Buffer.concat([held, chunk]) : chunk;
    for (;;) {
      if (name === null) {
        if (held.length < padding + BLOCK) break;
        const header = held.subarray(padding, padding + BLOCK);
        if (header[0] === 0) return; // empty blocks mark the end
        name = header.toString('latin1', 0, 100).replace(/\0.*$/s, '');
        left = parseInt(header.toString('latin1', 124, 136), 8);
        if (!Number.isInteger(left)) throw new Error('EVE Ref sent a file that can’t be unpacked');
        held = held.subarray(padding + BLOCK);
        padding = (BLOCK - (left % BLOCK)) % BLOCK;
      }
      const part = held.subarray(0, left);
      held = held.subarray(part.length);
      left -= part.length;
      const lines = (text + part.toString('latin1')).split('\n');
      text = left ? lines.pop() : '';
      for (const line of lines) if (line.trim() && onLine(name, line.replace(/\r$/, '')) === false) return;
      if (left) break;
      name = null;
    }
  }
  throw new Error('EVE Ref sent an incomplete file');
}

/** Splits a line of a CSV file. Contract titles are typed by players, so they may hold commas and quotes. */
const cellsOf = (line) => (line.includes('"')
  ? [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => m[1] ?? m[2]) : line.split(','));

const COLUMNS = {
  'contracts.csv': ['contract_id', 'type', 'price', 'reward', 'date_expired', 'start_location_id', 'system_id', 'region_id'],
  'contract_items.csv': ['contract_id', 'type_id', 'is_included', 'is_blueprint_copy', 'quantity', 'runs', 'material_efficiency', 'time_efficiency'],
};

/**
 * Picks the contracts that sell copies of one blueprint, and nothing else, out of EVE Ref's file of all public contracts.
 * Bundles are left out, because their price says nothing about one blueprint. So are contracts that ask for items too.
 */
export async function parseContracts(chunks) {
  const at = {};
  const sales = new Map(); // contract -> what it says about itself
  const contents = new Map(); // contract -> its copies, or null when it holds anything else
  let readAt = null;
  await readTar(chunks, (file, line) => {
    if (file === 'meta.json') readAt = Date.parse(JSON.parse(line).scrape_start) || null;
    const columns = COLUMNS[file];
    // The large files behind these two aren't needed.
    if (!columns) return !(at['contracts.csv'] && at['contract_items.csv']);
    const cells = cellsOf(line);
    if (!at[file]) {
      at[file] = columns.map((name) => cells.indexOf(name));
      if (at[file].includes(-1)) throw new Error(`EVE Ref changed its contract file layout: ${line.slice(0, 200)}`);
      return true;
    }
    const [id, ...rest] = at[file].map((i) => cells[i]);
    if (file === 'contracts.csv') {
      const [type, price, reward, expires, location, system, region] = rest;
      if (type === 'item_exchange' && Number(price) > 0 && !Number(reward)) {
        sales.set(id, { contractId: Number(id), price: Number(price), expiresAt: Date.parse(expires), locationId: Number(location),
          systemId: Number(system) || null, regionId: Number(region) });
      }
      return true;
    }
    const [typeId, included, copy, quantity, runs, me, te] = rest;
    const known = contents.get(id);
    const kind = [typeId, runs, me, te].join();
    if (included !== 'true' || copy !== 'true' || (known !== undefined && known?.kind !== kind)) contents.set(id, null);
    else if (known) known.copies += Number(quantity);
    else contents.set(id, { kind, typeId: Number(typeId), runs: Number(runs), me: Number(me), te: Number(te), copies: Number(quantity) });
    return true;
  });
  if (!sales.size || !contents.size) throw new Error('EVE Ref sent a file without contracts');
  const rows = [];
  for (const [id, sale] of sales) {
    const what = contents.get(id);
    if (!what) continue;
    const { kind, ...row } = { ...sale, ...what };
    if (row.runs > 0 && row.copies > 0 && Object.values(row).every((v) => v === null || Number.isFinite(v))) rows.push(row);
  }
  return { readAt, rows };
}

/** Replaces the stored contracts with the ones just read. */
export function saveCopies(db, { readAt, rows }, now = Date.now()) {
  transaction(db, () => {
    db.exec('DELETE FROM blueprint_copies');
    const add = db.prepare('INSERT INTO blueprint_copies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of rows) {
      add.run(r.contractId, r.typeId, r.price, r.runs, r.copies, r.me, r.te, r.locationId, r.systemId, r.regionId, r.expiresAt);
    }
    setMeta(db, 'copies_read_at', readAt ?? now);
  });
}

/** Looks up the names of the stations and regions with copies. Only people who can dock at a structure may read its name. */
export function namePlaces(db, names) {
  const ids = db.prepare('SELECT location_id AS id FROM blueprint_copies UNION SELECT region_id FROM blueprint_copies').all();
  return names.locations(ids.map((r) => r.id).filter((id) => id < FIRST_STRUCTURE_ID));
}

/** What the cheapest copy of each blueprint costs for one run: Map(blueprint type -> { perRun, me }) */
export function cheapestCopies(db, now = Date.now()) {
  const rows = db.prepare(`SELECT type_id, me, perRun FROM (
      SELECT type_id, me, price / (runs * copies) AS perRun,
        ROW_NUMBER() OVER (PARTITION BY type_id ORDER BY price / (runs * copies), me DESC) AS place
      FROM blueprint_copies WHERE expires_at > ?) WHERE place = 1`).all(now);
  return new Map(rows.map((r) => [r.type_id, { perRun: r.perRun, me: r.me }]));
}

/**
 * The public contracts that sell copies of a blueprint, cheapest per run first. Contracts that offer the same thing at the
 * same place are counted together. Null until the contracts have been read.
 */
export function copiesForSale(db, blueprintId, now = Date.now()) {
  const readAt = getMeta(db, 'copies_read_at');
  if (!readAt) return null;
  const offers = db.prepare(`SELECT place.name AS place, region.name AS region, c.location_id AS location, c.system_id AS systemId,
      c.price, c.runs, c.copies, c.me, c.te, c.price / (c.runs * c.copies) AS perRun, COUNT(*) AS contracts
    FROM blueprint_copies c LEFT JOIN locations place ON place.id = c.location_id LEFT JOIN locations region ON region.id = c.region_id
    WHERE c.type_id = ? AND c.expires_at > ?
    GROUP BY c.location_id, c.price, c.runs, c.copies, c.me, c.te
    ORDER BY perRun, c.me DESC, c.price`).all(blueprintId, now);
  return { readAt: Number(readAt), offers: offers.map(({ location, ...o }) => ({ ...o, structure: location >= FIRST_STRUCTURE_ID })) };
}
