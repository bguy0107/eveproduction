import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { getMeta, setMeta, transaction } from './db.js';
import { userAgent } from './esi.js';
import { jumpsFrom } from './jumps.js';

const LATEST_URL = 'https://sde.evetech.net/tranquility/latest/';
/** The group of booster formulas, which NPCs don't sell although EVE's data has a price for them */
const PLAYERS_ONLY = 'Biochemical Reaction Formulas';
// Raise this when more of the items is kept, so databases that lack it download them again.
const FORMAT = 6; // some databases already say 3
const ORE_SKILL = 790; // the attribute that says which skill reprocesses something
const ASTEROID = 25, MINERALS = 'Mineral';
// Each part is downloaded and stored on its own. The map is small, so it doesn't have to wait for the items.
const PARTS = [
  { tables: ['mapSolarSystems', 'mapStargates'], store: (db, [systems, stargates]) => storeMap(db, { systems, stargates }) },
  { tables: ['types', 'groups', 'blueprints', 'typeMaterials', 'typeDogma'], format: FORMAT,
    // Large, and only one attribute is needed
    pick: { typeDogma: ({ typeID, dogmaAttributes }) => ({ typeID, dogmaAttributes: dogmaAttributes?.filter((a) => a.attributeID === ORE_SKILL) }) },
    store: (db, [types, groups, blueprints, typeMaterials, typeDogma]) => storeItems(db, { types, groups, blueprints, typeMaterials, typeDogma }) },
  // Large, so only what is needed of each planet stays in memory.
  { tables: ['mapPlanets'], pick: { mapPlanets: ({ planetID, celestialIndex, uniqueName }) => ({ planetID, celestialIndex, uniqueName }) }, store: (db, [planets]) => storePlanets(db, planets) },
];
const JITA = 30000142;
const HIGH_SECURITY = 0.45; // shown as 0.5 in the game

const get = async (url, contact, timeout) => {
  const res = await fetch(url, {
    headers: { 'User-Agent': userAgent(contact) }, signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`Static data download failed (${res.status}) for ${url}`);
  return res;
};

async function readTable(url, contact, pick = (row) => row) {
  const res = await get(url, contact, 300_000);
  const rows = [];
  for await (const line of createInterface({ input: Readable.fromWeb(res.body), crlfDelay: Infinity })) {
    if (line.trim()) rows.push(pick(JSON.parse(line)));
  }
  if (!rows.length) throw new Error(`Static data table at ${url} was empty`);
  return rows;
}

/**
 * Downloads the parts of EVE's static data that changed, or that we don't have yet. Calls onStored after each. Returns
 * true if there were any.
 */
export async function updateStaticData(db, { contact, log = console.log, onStored = () => {} }) {
  const index = await (await get(LATEST_URL, contact, 30_000)).json();
  const have = Object.fromEntries((getMeta(db, 'sde_version') ?? '').split(';').map((entry) => entry.split('=')));
  let changed = false;
  for (const { tables, format = 0, pick, store } of PARTS) {
    const latest = tables.map((name) => {
      if (!index.tables?.[name]) throw new Error(`Static data has no "${name}" table any more`);
      return index.tables[name];
    });
    if (Number(have.format ?? 0) >= format && tables.every((name, i) => have[name] === String(latest[i].version))) continue;
    if (!changed) log(`Downloading EVE static data, release ${index.release}…`);
    store(db, await Promise.all(latest.map((table, i) => readTable(new URL(table.jsonl.url, LATEST_URL), contact, pick?.[tables[i]]))));
    tables.forEach((name, i) => { have[name] = latest[i].version; });
    if (format) have.format = format;
    setMeta(db, 'sde_version', Object.entries(have).filter(([name]) => name).map((entry) => entry.join('=')).join(';'));
    changed = true;
    onStored();
  }
  if (changed) log('Static data ready.');
  return changed;
}

export function storeStaticData(db, data) {
  storeMap(db, data);
  storeItems(db, data);
  storePlanets(db, data.planets ?? []);
}

function storePlanets(db, planets) {
  transaction(db, () => {
    db.exec('DELETE FROM planets');
    const add = db.prepare('INSERT INTO planets VALUES (?, ?, ?)');
    for (const p of planets) add.run(p.planetID, p.celestialIndex, p.uniqueName?.en ?? null);
  });
}

function storeMap(db, { systems, stargates }) {
  transaction(db, () => {
    db.exec('DELETE FROM systems; DELETE FROM stargates;');
    const addSystem = db.prepare('INSERT INTO systems VALUES (?, ?, ?)');
    for (const s of systems) addSystem.run(s.solarSystemID, s.name?.en ?? String(s.name), s.securityStatus ?? 0);
    const addGate = db.prepare('INSERT OR IGNORE INTO stargates VALUES (?, ?)');
    for (const g of stargates) addGate.run(g.solarSystemID, g.destination.solarSystemID);
  });
}

function storeItems(db, { types, groups, blueprints, typeMaterials = [], typeDogma = [] }) {
  const groupById = new Map(groups.map((g) => [g.groupID, g]));
  transaction(db, () => {
    db.exec('DELETE FROM types; DELETE FROM blueprint_defs; DELETE FROM ores;');
    const addType = db.prepare('INSERT INTO types (id, name, group_name, category_id, market_group_id, volume, published, base_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const t of types) {
      const group = groupById.get(t.groupID);
      addType.run(t.typeID, t.name?.en ?? `Type ${t.typeID}`, group?.name?.en ?? null,
        group?.categoryID ?? null, t.marketGroupID ?? null, t.packagedVolume ?? t.volume ?? 0, t.published ? 1 : 0, t.basePrice ?? null);
    }

    // Test and retired blueprints are left out, so they can't stand in for the real one.
    const published = new Set(types.filter((t) => t.published).map((t) => t.typeID));
    const addBlueprint = db.prepare('INSERT INTO blueprint_defs VALUES (?, ?)');
    for (const b of blueprints) {
      if (!published.has(b.blueprintTypeID)) continue;
      addBlueprint.run(b.blueprintTypeID, JSON.stringify({
        maxRuns: b.maxProductionLimit, activities: b.activities,
      }));
    }

    const holds = new Map(typeMaterials.map((m) => [m.typeID, m.materials ?? []]));
    const skills = new Map(typeDogma.map((d) => [d.typeID, d.dogmaAttributes?.find((a) => a.attributeID === ORE_SKILL)?.value]));
    const addOre = db.prepare('INSERT INTO ores VALUES (?, ?, ?, ?)');
    for (const t of types) {
      // Only compressed ore is worth hauling. Older kinds are called "Batch Compressed".
      if (!t.published || !t.marketGroupID || !holds.get(t.typeID)?.length || groupById.get(t.groupID)?.categoryID !== ASTEROID || !/^(Batch )?Compressed /.test(t.name?.en)) continue;
      addOre.run(t.typeID, t.portionSize ?? 1, skills.get(t.typeID) ?? null, JSON.stringify(Object.fromEntries(holds.get(t.typeID).map((m) => [m.materialTypeID, m.quantity]))));
    }
  });
}

/**
 * The skills an invention needs, with how much each level adds to the chance. Construction skills are only needed to start
 * it. Null when the static data doesn't say.
 */
const inventionSkills = (types, skills) => skills?.map(({ typeID: id, level }) => {
  const { name = `Type ${id}`, group } = types.get(id) ?? {};
  return { id, name, level, perLevel: name.endsWith('Encryption Methods') ? 1 / 40 : group === 'Science' ? 1 / 30 : 0 };
}) ?? null;

/** Loads the static data into memory, indexed for the cost calculator. */
export function loadStaticData(db) {
  const types = new Map(db.prepare('SELECT * FROM types').all().map((t) => [t.id, {
    id: t.id, name: t.name, group: t.group_name, categoryId: t.category_id, marketGroupId: t.market_group_id,
    volume: t.volume, // m³ when packaged. Null until static data that includes it is downloaded.
    // What NPCs sell a blueprint original for. Null until static data that includes it is downloaded.
    basePrice: t.group_name === PLAYERS_ONLY ? null : t.base_price,
    published: t.published !== 0, // whether it is in the game. Taken to be until static data that says so is downloaded.
  }]));
  const systems = new Map(db.prepare('SELECT * FROM systems').all().map((s) => [s.id, s]));
  const gates = new Map();
  for (const { from_id: from, to_id: to } of db.prepare('SELECT * FROM stargates').all()) {
    if (!gates.has(from)) gates.set(from, []);
    gates.get(from).push(to);
  }
  // Missing where no stargates lead, such as in wormholes. The second only passes through high security systems.
  const jitaJumps = gates.size ? jumpsFrom(gates, JITA) : null; // null until the map has been downloaded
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
        time: activities.invention.time ?? null, copyTime: activities.copying?.time ?? null, // seconds for one attempt, and to copy one run
        materials: activities.invention.materials ?? [], skills: inventionSkills(types, activities.invention.skills),
      });
      inventions.set(product.typeID, options);
    }
  }
  const minerals = new Set([...types.values()].filter((t) => t.group === MINERALS).map((t) => t.id));
  // Compressed ore with minerals in it, which leaves out ice and most moon ore
  const ores = db.prepare('SELECT * FROM ores').all().map((o) => ({ id: o.id, portion: o.portion, skillId: o.skill_id,
    materials: new Map(Object.entries(JSON.parse(o.materials)).map(([id, n]) => [Number(id), n]).filter(([id]) => types.has(id))) }))
    .filter((o) => types.has(o.id) && [...o.materials.keys()].some((id) => minerals.has(id)));
  return { types, minerals, ores, systems, jitaJumps, jitaSafeJumps, recipes, recipeByProduct, inventions };
}
