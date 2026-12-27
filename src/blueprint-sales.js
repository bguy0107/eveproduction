import { setMeta } from './db.js';
import { THE_FORGE } from './market.js';

// The Forge, Domain, Sinq Laison, The Citadel, Metropolis, Lonetrek, Heimatar and The Bleak Lands. NPCs sell each
// ordinary blueprint original in at least one of these, so finding none means it isn't sold.
const REGIONS = [THE_FORGE, 10000043, 10000032, 10000033, 10000042, 10000016, 10000030, 10000038];
const RECHECK_MS = 7 * 24 * 3600_000;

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
    for (const region of onSale ? [] : REGIONS) {
      const { data: orders } = await esi.request(`/markets/${region}/orders?order_type=sell&type_id=${id}`);
      if (orders.length) { onSale = true; break; }
    }
    save.run(id, onSale ? 1 : 0, now);
  }
  if (due.length) setMeta(db, 'blueprint_sales_at', now);
  return due.length;
}
