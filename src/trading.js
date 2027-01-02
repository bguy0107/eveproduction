import { DAY } from './totals.js';

/** Sales count for this long, against what came in up to a year ago. */
export const TRADING_DAYS = 30;
const STOCK_DAYS = 365;

/**
 * What each item earned that was sold, apart for units that were bought on the market and units that were built. Units leave in
 * the order they came in, however they came in. Units that are on record as neither are left out.
 * events: oldest first, [{ kind: 'buy' | 'build' | 'sell', typeId, at, quantity, price }], price being what one cost or sold for,
 * or null when that isn't known. since: sales from then on count. Fees are in percent.
 */
export function tradingProfits(events, { since, salesTax, brokerFee }) {
  const stock = new Map(); // item -> units that aren't sold yet, oldest first
  const sold = { buy: new Map(), build: new Map() };
  for (const { kind, typeId, at, quantity, price } of events) {
    const held = stock.get(typeId) ?? [];
    stock.set(typeId, held);
    if (kind !== 'sell') { held.push({ kind, left: quantity, price }); continue; }
    let left = quantity;
    while (left > 0 && held.length) {
      const [oldest] = held;
      const units = Math.min(left, oldest.left);
      if (at >= since && oldest.price !== null) {
        const item = sold[oldest.kind].get(typeId) ?? { typeId, units: 0, paid: 0, received: 0 };
        sold[oldest.kind].set(typeId, item);
        item.units += units;
        item.paid += units * oldest.price;
        item.received += units * price;
      }
      left -= units;
      oldest.left -= units;
      if (!oldest.left) held.shift();
    }
  }
  /** buyFee: the broker fee on what was paid, which building doesn't have */
  const ranked = (items, buyFee) => [...items.values()].map((i) => {
    const fees = i.received * (salesTax + brokerFee) / 100 + i.paid * buyFee / 100;
    const profit = i.received - i.paid - fees;
    const spent = i.paid * (1 + buyFee / 100);
    return { ...i, fees, profit, margin: spent > 0 ? profit / spent * 100 : null };
  }).sort((a, b) => b.profit - a.profit);
  return { bought: ranked(sold.buy, brokerFee), built: ranked(sold.build, 0) };
}

/**
 * What these owners together earned by item, the most first: bought, with every traded item, and built, with only the best ones that made a profit.
 * buildCosts: Map(job -> what one unit it made really cost, or null), see realBuilds()
 * since: from when sales are on record, null when there are no transactions at all
 */
export function topSold(db, { recipes }, owners, now, buildCosts, fees, count = 10) {
  const marks = owners.map(() => '?').join();
  const from = now - TRADING_DAYS * DAY, stockFrom = now - STOCK_DAYS * DAY;
  // What a character traded for its corporation is in the corporation's own list.
  const mine = `owner IN (${marks}) AND coalesce(personal, 1) = 1`;
  const first = db.prepare(`SELECT min(at) AS at FROM wallet_transactions WHERE ${mine}`).get(...owners).at;
  const trades = db.prepare(`SELECT type_id AS typeId, at, iif(buy, 'buy', 'sell') AS kind, quantity, unit_price AS price FROM wallet_transactions
    WHERE ${mine} AND at > ? AND type_id IN (SELECT type_id FROM wallet_transactions WHERE ${mine} AND buy = 0 AND at >= ?)
    ORDER BY id`).all(...owners, stockFrom, ...owners, from);
  const wanted = new Set(trades.map((t) => t.typeId));
  // Should EVE list a job under both its character and corporation, it is the corporation's.
  const jobs = db.prepare(`SELECT job_id AS id, blueprint_type_id AS blueprintId, product_type_id AS typeId, runs, finished_at AS at FROM finished_jobs
    WHERE owner IN (${marks}) AND finished_at > ? AND (owner LIKE 'corp:%' OR job_id NOT IN (SELECT job_id FROM finished_jobs WHERE owner LIKE 'corp:%'))`)
    .all(...owners, stockFrom);
  // Copying, research and invention don't make what the recipe of their blueprint does.
  const builds = jobs.filter((j) => wanted.has(j.typeId) && recipes.get(j.blueprintId)?.productId === j.typeId).map(({ id, blueprintId, typeId, runs, at }) => {
    const recipe = recipes.get(blueprintId);
    return { kind: 'build', typeId, at, quantity: runs * recipe.productQuantity, price: buildCosts.get(id) ?? null };
  });
  const events = [...trades, ...builds].sort((a, b) => a.at - b.at || (a.kind === 'sell') - (b.kind === 'sell'));
  const { bought, built } = tradingProfits(events, { since: from, ...fees });
  return { days: TRADING_DAYS, since: first && Math.max(first, from), ...fees, bought, built: built.filter((i) => i.profit > 0).slice(0, count) };
}
