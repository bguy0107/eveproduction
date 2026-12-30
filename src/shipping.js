import { describeItems, worthOf } from './contracts.js';

/** The groups of the containers people keep things in, as a list for SQL */
export const CONTAINER_GROUPS = "('Cargo Container', 'Secure Cargo Container', 'Audit Log Secure Container', 'Freight Container')";

/*
 * What is waiting in one corporation hangar, by structure. Offices are only what the hangars are in, and an unpacked
 * container usually stays when its contents leave, so neither counts as something to ship.
 */
const TO_SHIP = `FROM assets a LEFT JOIN types t ON t.id = a.type_id
  WHERE a.type_id <> 27 AND NOT (a.assembled = 1 AND COALESCE(t.group_name, '') IN ${CONTAINER_GROUPS})`;

const list = (owners) => owners.map(() => '?').join();

/** Map(hangar, as in the settings -> in how many structures it has something in it) */
export const hangarCounts = (db, owners) => new Map(db.prepare(`SELECT a.hangar, COUNT(DISTINCT a.root_location_id) AS count
  ${TO_SHIP} AND a.hangar BETWEEN 1 AND 7 AND a.owner IN (${list(owners)}) GROUP BY a.hangar`).all(...owners)
  .map((h) => [String(h.hangar), h.count]));

/** Whether some assets were last read before the app kept which hangar they are in. */
export const hangarsUnread = (db, owners) => Boolean(db.prepare(
  `SELECT 1 FROM assets WHERE hangar IS NULL AND owner IN (${list(owners)}) LIMIT 1`).get(...owners));

/** One entry per structure, the most valuable first, with everything in that hangar. */
export function structuresToShip(db, { types }, owners, hangar, jitaPrice) {
  const stacks = db.prepare(`SELECT a.owner, a.type_id, a.quantity, a.root_location_id AS location, l.name AS place, b.runs
    ${TO_SHIP.replace(' WHERE', ` LEFT JOIN locations l ON l.id = a.root_location_id
      LEFT JOIN blueprints b ON b.owner = a.owner AND b.item_id = a.item_id WHERE`)}
    AND a.hangar = ? AND a.owner IN (${list(owners)})`).all(Number(hangar) || -1, ...owners);
  return [...Map.groupBy(stacks, (s) => s.location).values()].map((here) => {
    const items = describeItems(here.map((s) => ({ ...s, included: 1, raw_quantity: s.runs > 0 ? -2 : null })), types, jitaPrice)
      .map((i) => {
        const each = types.get(i.typeId)?.volume ?? null;
        return { ...i, volume: each === null ? null : each * i.quantity };
      });
    return {
      location: here[0].location, name: here[0].place, owners: [...new Set(here.map((s) => s.owner))], items, ...worthOf(items),
      volume: items.reduce((sum, i) => sum + (i.volume ?? 0), 0), volumeUnknown: items.filter((i) => i.volume === null).length,
    };
  }).sort((a, b) => (b.worth ?? -1) - (a.worth ?? -1));
}
