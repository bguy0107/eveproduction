import { transaction } from './db.js';
import { isListed } from './inventory.js';
import { createReader, noteRead } from './reads.js';
import { CHARACTER_PLANETS_SCOPE } from './sso.js';

// Only characters have colonies, so there is no scope for corporations.
export const PLANETS = { table: 'planet_reads', noun: 'colonies', characterScope: CHARACTER_PLANETS_SCOPE };

// What EVE calls each kind of planet, and the item that has its picture
const KINDS = { temperate: 11, ice: 12, gas: 13, oceanic: 2014, lava: 2015, barren: 2016, storm: 2017, plasma: 2063 };

/** Replaces a character's colonies, and notes when that changed anything. colonies: what EVE lists, each with the pins of its layout */
export function saveColonies(db, owner, colonies) {
  const rows = colonies.map((c) => [owner, c.planet_id, JSON.stringify({
    systemId: c.solar_system_id, kind: c.planet_type, level: c.upgrade_level, updatedAt: Date.parse(c.last_update),
    pins: c.pins.map((p) => ({ id: p.pin_id, typeId: p.type_id, startsAt: Date.parse(p.install_time) || null, endsAt: Date.parse(p.expiry_time) || null,
      extractor: Boolean(p.extractor_details), productId: p.extractor_details?.product_type_id ?? null,
      schematicId: p.factory_details?.schematic_id ?? p.schematic_id ?? null })).sort((a, b) => a.id - b.id),
  })]).sort((a, b) => a[1] - b[1]);
  transaction(db, () => {
    const before = db.prepare('SELECT * FROM colonies WHERE owner = ? ORDER BY planet_id').all(owner).map((r) => Object.values(r));
    const same = JSON.stringify(before) === JSON.stringify(rows);
    if (!same) {
      db.prepare('DELETE FROM colonies WHERE owner = ?').run(owner);
      const add = db.prepare('INSERT INTO colonies VALUES (?, ?, ?)');
      for (const row of rows) add.run(...row);
    }
    noteRead(db, PLANETS, owner, !same);
  });
}

export function dropColonies(db, owner) {
  for (const table of ['colonies', 'planet_reads']) db.prepare(`DELETE FROM ${table} WHERE owner = ?`).run(owner);
}

/** Reads planetary colonies from EVE. Its answers are up to 10 minutes old. */
export function createPlanetSync({ db, esi, accounts, log = console.log }) {
  const sync = createReader({ db, accounts, log, kind: PLANETS, async read(owner, path, token) {
    const { data: listed } = await esi.request(`${path}/planets`, { token });
    const colonies = [];
    for (const colony of listed) {
      try {
        const { data } = await esi.request(`${path}/planets/${colony.planet_id}`, { token });
        colonies.push({ ...colony, pins: data.pins });
      } catch (err) {
        if (err.status !== 404) throw err; // abandoned since EVE made the list
      }
    }
    saveColonies(db, owner, colonies);
  } });
  return { sync };
}

const ROMAN = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
/** A number the way planets are numbered: 9 is IX. */
export function roman(n) {
  let text = '';
  for (const [value, letters] of ROMAN) for (; n >= value; n -= value) text += letters;
  return text;
}

/** The colonies of these characters, with when each extractor stops. */
export function colonyRows(db, { types, systems }, owners) {
  const planet = db.prepare('SELECT * FROM planets WHERE id = ?');
  return db.prepare(`SELECT * FROM colonies WHERE owner IN (${owners.map(() => '?').join()}) ORDER BY owner, planet_id`).all(...owners).map((row) => {
    const c = JSON.parse(row.data);
    const system = systems.get(c.systemId);
    const systemName = system?.name ?? `System ${c.systemId}`;
    const known = planet.get(row.planet_id);
    const isA = (pin, group) => types.get(pin.typeId)?.group === group;
    return {
      owner: row.owner, planetId: row.planet_id,
      // Without its number until the static data with the planets is downloaded
      name: known ? known.name ?? `${systemName} ${roman(known.number)}` : `Planet in ${systemName}`,
      security: system?.security ?? null, kind: c.kind, typeId: KINDS[c.kind] ?? null, level: c.level, updatedAt: c.updatedAt,
      factories: c.pins.filter((p) => p.schematicId || isA(p, 'Processors')).length,
      extractors: c.pins.filter((p) => p.extractor || isA(p, 'Extractor Control Units')).map((p) => {
        const product = types.get(p.productId);
        return { id: p.id, typeId: p.productId, name: p.productId ? product?.name ?? `Type ${p.productId}` : null, hasPage: isListed(product),
          startsAt: p.startsAt, endsAt: p.endsAt }; // endsAt is null for one that was never started
      }),
    };
  });
}
