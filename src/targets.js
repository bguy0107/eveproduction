import { transaction } from './db.js';
import { isListed } from './inventory.js';
import { jobRows } from './jobs.js';
import { openOrders } from './orders.js';
import { addToQueue, isFinished, MAX_RUNS, QueueError, queuedJobs } from './queue.js';
import { ownedUnits } from './search.js';

const MOST_UNITS = 1_000_000_000;
// Each blueprint copy takes a job of its own, and a queue of hundreds is no use to anyone.
const MOST_JOBS = 20;

/** A change to the stock targets that can't be made, with a reason for the person who asked. */
export class TargetError extends Error {}

/** Whether someone can set a target for an item: only for what can be built, because the rest can't be queued. */
export const canTarget = (data, typeId) => data.recipeByProduct.has(typeId) && isListed(data.types.get(typeId));

const checkQuantity = (quantity) => {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MOST_UNITS) throw new TargetError('Fill in a whole number from 1 to 1,000,000,000.');
};

/** Starts keeping an item in stock. One that has a target already keeps it, and added says so. */
export function addTarget(db, data, userId, { typeId, quantity = 1 }, now) {
  if (!Number.isInteger(typeId) || !data.types.has(typeId)) throw new TargetError('EVE has no such item.');
  const { name } = data.types.get(typeId);
  if (!canTarget(data, typeId)) throw new TargetError(`${name} can’t be built, so it can’t have a stock target.`);
  checkQuantity(quantity);
  const added = db.prepare('INSERT INTO stock_targets (user_id, type_id, quantity, added_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING').run(userId, typeId, quantity, now).changes > 0;
  return { name, added, target: db.prepare('SELECT quantity FROM stock_targets WHERE user_id = ? AND type_id = ?').get(userId, typeId).quantity };
}

export function changeTarget(db, userId, typeId, quantity) {
  checkQuantity(quantity);
  const { changes } = db.prepare('UPDATE stock_targets SET quantity = ? WHERE user_id = ? AND type_id = ?').run(quantity, userId, typeId);
  if (!changes) throw new TargetError('This no longer has a stock target.');
}

export const removeTarget = (db, userId, typeId) => db.prepare('DELETE FROM stock_targets WHERE user_id = ? AND type_id = ?').run(userId, typeId);

/**
 * One row per target, with how many units there are in the assets, left in sell orders, being built, and planned in this person's
 * Build Queue. short is how many are missing after all of those, and runs what it takes to build them.
 * @param owners everyone whose things count
 */
export function targetRows(db, data, userId, owners, now) {
  const targets = db.prepare('SELECT type_id AS typeId, quantity AS target, added_at AS addedAt FROM stock_targets WHERE user_id = ? ORDER BY added_at DESC, type_id').all(userId)
    .filter((t) => canTarget(data, t.typeId));
  if (!targets.length) return [];
  const add = (counts, typeId, units) => counts.set(typeId, (counts.get(typeId) ?? 0) + units);
  const stock = ownedUnits(db, owners, targets.map((t) => ({ typeId: t.typeId, blueprint: false })));
  const selling = new Map(), building = new Map(), queued = new Map();
  for (const o of openOrders(db, owners, owners, now)) if (!o.buy) add(selling, o.typeId, o.left);
  for (const j of jobRows(db, data, owners, now)) if (j.units) add(building, j.typeId, j.units);
  for (const j of queuedJobs(db, userId)) {
    const recipe = data.recipes.get(j.blueprint_id);
    if (recipe && !isFinished(j)) add(queued, recipe.productId, j.runs * recipe.productQuantity);
  }
  return targets.map(({ typeId, target, addedAt }) => {
    const [inStock, onMarket, inJobs, inQueue] = [stock, selling, building, queued].map((counts) => counts.get(typeId) ?? 0);
    const short = Math.max(0, target - inStock - onMarket - inJobs - inQueue);
    const { name, group } = data.types.get(typeId);
    return { typeId, name, group, target, addedAt, stock: inStock, selling: onMarket, building: inJobs, queued: inQueue, short,
      runs: Math.ceil(short / data.recipeByProduct.get(typeId).productQuantity) };
  });
}

/**
 * Adds what is short of one target, or of all, to the Build Queue. An item is built with the best original someone has, or else with
 * their copies, the highest ME first, a job for each. What those don't cover becomes a job that starts with getting a blueprint.
 * Returns { names, jobs, left }, where left is how many items are still short because that took too many jobs or runs.
 * @param how as for addToQueue
 */
export function queueShort(db, data, userId, owners, blueprints, typeId, how) {
  const short = targetRows(db, data, userId, owners, how.now).filter((r) => r.short && (typeId === undefined || r.typeId === typeId));
  if (!short.length) throw new TargetError(typeId === undefined ? 'Nothing is short any more.' : 'This isn’t short any more.');
  // A copy that is being built with is still in EVE's list of blueprints, and is gone afterwards.
  const inUse = new Set(db.prepare(`SELECT blueprint_id AS id FROM jobs WHERE blueprint_id IS NOT NULL AND owner IN (${owners.map(() => '?').join()})`).all(...owners).map((j) => j.id));
  const names = [];
  let jobs = 0, left = 0;
  transaction(db, () => {
    for (const row of short) {
      const { blueprintId } = data.recipeByProduct.get(row.typeId);
      const prints = blueprints.filter((b) => b.type_id === blueprintId).sort((a, b) => b.me - a.me || b.runs - a.runs);
      const original = prints.find((b) => b.runs === -1);
      const before = jobs;
      let runs = row.runs;
      const add = (what) => {
        runs -= addToQueue(db, data, userId, blueprints, what, { ...how, runs, inUse }).runs;
        jobs += 1;
      };
      if (!original) {
        const taken = new Set(queuedJobs(db, userId).filter((j) => !isFinished(j)).map((j) => j.item_id));
        for (const copy of prints.filter((b) => !taken.has(b.item_id) && !inUse.has(b.item_id))) {
          if (runs > 0 && jobs < MOST_JOBS) add({ itemId: copy.item_id });
        }
      }
      if (runs > 0 && jobs < MOST_JOBS) add(original ? { itemId: original.item_id } : { blueprintId });
      if (jobs > before) names.push(row.name);
      if (runs > 0) left += 1;
    }
  });
  return { names, jobs, left };
}
