const BLUEPRINT_CATEGORY = 9;
const MOST_UNITS = 1_000_000_000;

/** A change to the Wish List that can't be made, with a reason for the person who asked. */
export class WishError extends Error {}

/** What someone wants to buy, last added first. */
export const wishes = (db, userId) => db.prepare('SELECT type_id, quantity, added_at FROM wish_list WHERE user_id = ? ORDER BY added_at DESC, type_id').all(userId);

/** Adds one unit of an item or blueprint, on top of what is already on the list. */
export function addWish(db, data, userId, typeId, now) {
  const type = Number.isInteger(typeId) && data.types.get(typeId);
  if (!type) throw new WishError('EVE has no such item.');
  const { quantity } = db.prepare(`INSERT INTO wish_list (user_id, type_id, quantity, added_at) VALUES (?, ?, 1, ?)
    ON CONFLICT (user_id, type_id) DO UPDATE SET quantity = min(quantity + 1, ${MOST_UNITS}) RETURNING quantity`).get(userId, typeId, now);
  return { name: type.name, quantity };
}

export function changeWish(db, userId, typeId, quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MOST_UNITS) throw new WishError('Fill in a whole number from 1 to 1,000,000,000.');
  const { changes } = db.prepare('UPDATE wish_list SET quantity = ? WHERE user_id = ? AND type_id = ?').run(quantity, userId, typeId);
  if (!changes) throw new WishError('This is no longer on your Wish List.');
}

export const removeWish = (db, userId, typeId) => db.prepare('DELETE FROM wish_list WHERE user_id = ? AND type_id = ?').run(userId, typeId);
export const clearWishes = (db, userId) => db.prepare('DELETE FROM wish_list WHERE user_id = ?').run(userId);

/**
 * One row per thing on the list, with what it costs and where this person has it already: places, the most first. copies is how many of
 * those units are blueprint copies.
 * @param averages Map(type -> average price across EVE), for what nobody sells in Jita
 */
export function wishRows(data, calculator, averages, holdings, list) {
  const wanted = new Set(list.map((w) => w.type_id)), held = new Map(); // type -> Map(location -> { location, units, copies })
  const count = (typeId, location, units, copies = 0) => {
    if (!wanted.has(typeId)) return;
    if (!held.has(typeId)) held.set(typeId, new Map());
    const places = held.get(typeId), here = places.get(location) ?? { location, units: 0, copies: 0 };
    places.set(location, { location, units: here.units + units, copies: here.copies + copies });
  };
  const isBlueprint = (typeId) => data.types.get(typeId)?.categoryId === BLUEPRINT_CATEGORY;
  // Blueprints are among the assets too, so each is counted from one of the two.
  for (const a of holdings.assets) if (!isBlueprint(a.type_id)) count(a.type_id, a.location, a.quantity);
  for (const b of holdings.blueprints) count(b.type_id, b.location, Math.max(1, b.quantity), b.runs === -1 ? 0 : Math.max(1, b.quantity));
  return list.filter((w) => data.types.has(w.type_id)).map(({ type_id: typeId, quantity, added_at: addedAt }) => {
    const type = data.types.get(typeId), blueprint = isBlueprint(typeId);
    // A blueprint has no page of its own, so it leads to the one of what it makes.
    const pageId = blueprint ? data.recipes.get(typeId)?.productId ?? null : typeId;
    const places = [...held.get(typeId)?.values() ?? []].sort((a, b) => b.units - a.units);
    const { each: price, short } = calculator.supply(typeId, quantity), each = price ?? averages.get(typeId) ?? null;
    return {
      typeId, name: type.name, group: type.group, blueprint, pageId, quantity, addedAt, places, held: places.reduce((sum, p) => sum + p.units, 0), onMarket: Boolean(type.marketGroupId),
      each, estimate: price === null && each !== null, total: each === null ? null : each * quantity, short,
      volume: type.volume === null ? null : type.volume * quantity,
    };
  });
}
