import { setMeta } from './db.js';
import { THE_FORGE } from './market.js';
import { FIRST_STRUCTURE_ID } from './names.js';
import { sharedRuns } from './patience.js';

// NPCs sell each ordinary blueprint original in at least one of these, so finding none means it isn't sold.
const REGIONS = new Map([[THE_FORGE, 'The Forge'], [10000043, 'Domain'], [10000032, 'Sinq Laison'], [10000033, 'The Citadel'],
  [10000042, 'Metropolis'], [10000016, 'Lonetrek'], [10000030, 'Heimatar'], [10000038, 'The Bleak Lands'],
  // These have the originals of the mining ships, and of some modules and structures
  [10000057, 'Outer Ring'], [10000020, 'Tash-Murkon'], [10000028, 'Molden Heath'], [10000049, 'Khanid'], [10000052, 'Kador'],
  [10000065, 'Kor-Azor'], [10001000, 'Yasna Zakh']]);
const RECHECK_MS = 7 * 24 * 3600_000;
const KEEP_OFFERS_MS = 30 * 60_000;
// Players can place an order for 90 days at most. The ones that last longer are NPCs selling at their fixed price.
const LONGEST_PLAYER_ORDER = 90;

const sellOrders = async (esi, region, typeId) =>
  (await esi.request(`/markets/${region}/orders?order_type=sell&type_id=${typeId}`)).data;

/**
 * Finds out which blueprints are really for sale. Being listed in EVE's market tree isn't enough: some only exist as
 * copies found in space, such as the Triglavian ones. Invented blueprints don't need to be sold. Asks once a week.
 */
export async function updateBlueprintSales(db, esi, data, now = Date.now()) {
  const checked = new Map(db.prepare('SELECT type_id, checked_at FROM blueprint_sales').all().map((r) => [r.type_id, r.checked_at]));
  const inJita = new Set(db.prepare('SELECT type_id FROM prices WHERE sell IS NOT NULL').all().map((r) => r.type_id));
  const save = db.prepare('INSERT OR REPLACE INTO blueprint_sales VALUES (?, ?, ?)');
  const due = [...data.recipes.keys()].filter((id) => data.types.get(id)?.marketGroupId && !data.inventions.has(id) &&
    (checked.get(id) ?? 0) <= now - RECHECK_MS);
  for (const id of due) {
    let onSale = inJita.has(id);
    for (const region of onSale ? [] : REGIONS.keys()) {
      const orders = await sellOrders(esi, region, id);
      if (orders.length) { onSale = true; break; }
    }
    save.run(id, onSale ? 1 : 0, now);
  }
  if (due.length) setMeta(db, 'blueprint_sales_at', now);
  return due.length;
}

/** Tells whether NPCs sell a blueprint as an original. unsold: Set(blueprint types nobody sells) */
export const isForSale = (data, unsold = new Set()) => (typeId) => data.recipes.has(typeId) && Boolean(data.types.get(typeId)?.marketGroupId) && !unsold.has(typeId);

/**
 * Which blueprint someone without one for this item could buy: its own, or the original it is invented from. Null when
 * they have it, or the original to invent it from, or when neither is sold on the market.
 * mine: { any, originals }, Sets of the blueprint types they have, unsold: Set(blueprint types nobody sells)
 */
export function blueprintToBuy(data, productId, mine, unsold = new Set()) {
  const id = data.recipeByProduct.get(productId)?.blueprintId;
  if (!id || mine.any.has(id)) return null;
  const sold = isForSale(data, unsold);
  const inventedFrom = data.inventions.get(id)?.map((i) => i.sourceId);
  if (!inventedFrom) return sold(id) ? { typeId: id, invent: false } : null;
  if (inventedFrom.some((source) => mine.originals.has(source))) return null;
  const source = inventedFrom.find(sold);
  return source ? { typeId: source, invent: true } : null;
}

/** Finds out where NPCs sell a blueprint original, leaving out players who sell it on, and remembers it for a while. */
export function createBlueprintOffers({ db, esi, names, now = Date.now }) {
  const kept = new Map(); // blueprint type -> { at, offers }
  const once = sharedRuns();

  async function read(typeId) {
    const orders = (await Promise.all([...REGIONS].map(async ([id, region]) =>
      (await sellOrders(esi, id, typeId)).filter((o) => o.duration > LONGEST_PLAYER_ORDER).map((o) => ({ ...o, region }))))).flat();
    // Structures are left without a name, because only people who can dock there may read it.
    await names.locations(orders.map((o) => o.location_id).filter((id) => id < FIRST_STRUCTURE_ID));
    const nameOf = db.prepare('SELECT name FROM locations WHERE id = ?');
    // The cheapest order at each place, with everything on sale there
    return [...Map.groupBy(orders, (o) => o.location_id)].map(([location, there]) => ({
      place: nameOf.get(location)?.name ?? null, structure: location >= FIRST_STRUCTURE_ID,
      systemId: there[0].system_id, region: there[0].region,
      price: Math.min(...there.map((o) => o.price)), quantity: there.reduce((sum, o) => sum + o.volume_remain, 0),
    })).sort((a, b) => a.price - b.price);
  }

  return (typeId) => once(typeId, async () => {
    for (const [id, k] of kept) if (k.at <= now() - KEEP_OFFERS_MS) kept.delete(id);
    if (!kept.has(typeId)) kept.set(typeId, { offers: await read(typeId), at: now() });
    return kept.get(typeId).offers;
  });
}
