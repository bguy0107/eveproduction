import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { getMeta, setMeta, transaction } from './db.js';
import { userAgent } from './esi.js';
import { jumpsFrom } from './jumps.js';

const LATEST_URL = 'https://sde.evetech.net/tranquility/latest/';
// Raise this when more of the data is kept, so databases that lack it download it again.
const FORMAT = 3;
const TABLES = ['types', 'groups', 'blueprints', 'mapSolarSystems', 'mapStargates'];
const JITA = 30000142;
const HIGH_SECURITY = 0.45; // shown as 0.5 in the game

const get = async (url, contact, timeout) => {
  const res = await fetch(url, {
    headers: { 'User-Agent': userAgent(contact) }, signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`Static data download failed (${res.status}) for ${url}`);
  return res;
};

async function readTable(url, contact) {
  const res = await get(url, contact, 300_000);
  const rows = [];
  for await (const line of createInterface({ input: Readable.fromWeb(res.body), crlfDelay: Infinity })) {
    if (line.trim()) rows.push(JSON.parse(line));
  }
  if (!rows.length) throw new Error(`Static data table at ${url} was empty`);
  return rows;
}

/** Downloads EVE's static data if a table we use has changed. Returns true if it did. */
export async function updateStaticData(db, { contact, log = console.log }) {
  const index = await (await get(LATEST_URL, contact, 30_000)).json();
  const tables = Object.fromEntries(TABLES.map((name) => {
    if (!index.tables?.[name]) throw new Error(`Static data has no "${name}" table any more`);
    return [name, index.tables[name]];
  }));
  const version = [`format=${FORMAT}`, ...TABLES.map((name) => `${name}=${tables[name].version}`)].join(';');
  if (getMeta(db, 'sde_version') === version) return false;

  log(`Downloading EVE static data, release ${index.release}…`);
  const [types, groups, blueprints, systems, stargates] = await Promise.all(
    TABLES.map((name) => readTable(new URL(tables[name].jsonl.url, LATEST_URL), contact)),
  );
  storeStaticData(db, { types, groups, blueprints, systems, stargates });
  setMeta(db, 'sde_version', version);
  log(`Static data ready: ${types.length} types, ${blueprints.length} blueprints.`);
  return true;
}

export function storeStaticData(db, { types, groups, blueprints, systems, stargates }) {
  const groupById = new Map(groups.map((g) => [g.groupID, g]));
  transaction(db, () => {
    db.exec('DELETE FROM types; DELETE FROM systems; DELETE FROM stargates; DELETE FROM blueprint_defs;');
    const addType = db.prepare('INSERT INTO types VALUES (?, ?, ?, ?, ?, ?)');
    for (const t of types) {
      const group = groupById.get(t.groupID);
      addType.run(t.typeID, t.name?.en ?? `Type ${t.typeID}`, group?.name?.en ?? null,
        group?.categoryID ?? null, t.marketGroupID ?? null, t.packagedVolume ?? t.volume ?? 0);
    }
    const addSystem = db.prepare('INSERT INTO systems VALUES (?, ?, ?)');
    for (const s of systems) addSystem.run(s.solarSystemID, s.name?.en ?? String(s.name), s.securityStatus ?? 0);
    const addGate = db.prepare('INSERT OR IGNORE INTO stargates VALUES (?, ?)');
    for (const g of stargates) addGate.run(g.solarSystemID, g.destination.solarSystemID);

    // Test and retired blueprints are left out, so they can't stand in for the real one.
    const published = new Set(types.filter((t) => t.published).map((t) => t.typeID));
    const addBlueprint = db.prepare('INSERT INTO blueprint_defs VALUES (?, ?)');
    for (const b of blueprints) {
      if (!published.has(b.blueprintTypeID)) continue;
      addBlueprint.run(b.blueprintTypeID, JSON.stringify({
        maxRuns: b.maxProductionLimit, activities: b.activities,
      }));
    }
  });
}

/** Loads the static data into memory, indexed for the cost calculator. */
export function loadStaticData(db) {
  const types = new Map(db.prepare('SELECT * FROM types').all().map((t) => [t.id, {
    id: t.id, name: t.name, group: t.group_name, categoryId: t.category_id, marketGroupId: t.market_group_id,
    volume: t.volume, // m³ when packaged. Null until static data that includes it is downloaded.
  }]));
  const systems = new Map(db.prepare('SELECT * FROM systems').all().map((s) => [s.id, s]));
  const gates = new Map();
  for (const { from_id: from, to_id: to } of db.prepare('SELECT * FROM stargates').all()) {
    if (!gates.has(from)) gates.set(from, []);
    gates.get(from).push(to);
  }
  // Missing where no stargates lead, such as in wormholes. The second only passes through high security systems.
  const jitaJumps = jumpsFrom(gates, JITA);
  const jitaSafeJumps = jumpsFrom(gates, JITA, (id) => systems.get(id)?.security >= HIGH_SECURITY);
  const recipes = new Map();         // blueprint type -> recipe
  const recipeByProduct = new Map(); // product type -> recipe
  const inventions = new Map();      // invented blueprint type -> ways to invent it

  for (const { id, data } of db.prepare('SELECT * FROM blueprint_defs').all()) {
    const { maxRuns, activities } = JSON.parse(data);
    for (const kind of ['manufacturing', 'reaction']) {
      const activity = activities[kind];
      const product = activity?.products?.[0];
      if (!product || !activity.materials?.length || !types.has(product.typeID)) continue;
      const recipe = {
        blueprintId: id, kind, productId: product.typeID, productQuantity: product.quantity,
        time: activity.time, maxRuns, materials: activity.materials,
      };
      recipes.set(id, recipe);
      const current = recipeByProduct.get(product.typeID);
      // A few items have two blueprints; the one players can buy wins.
      const sold = (r) => (types.get(r.blueprintId)?.marketGroupId ? 1 : 0);
      if (!current || sold(recipe) > sold(current)) recipeByProduct.set(product.typeID, recipe);
    }
    for (const product of activities.invention?.products ?? []) {
      const options = inventions.get(product.typeID) ?? [];
      options.push({
        sourceId: id, runs: product.quantity, probability: product.probability ?? 0,
        materials: activities.invention.materials ?? [],
      });
      inventions.set(product.typeID, options);
    }
  }
  return { types, systems, jitaJumps, jitaSafeJumps, recipes, recipeByProduct, inventions };
}
