import { getMeta, transaction } from './db.js';
import { overpriced, tradeReader } from './history.js';
import { isListed, readOwned } from './inventory.js';
import { openOrders } from './orders.js';

/*
 * What people's assets, market orders and wallets add up to, now and over time. EVE doesn't tell what assets and orders were
 * worth earlier, so the app notes the total of each character and corporation every hour.
 */

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;
/** How far back graphs reach, with a day to spare. */
export const KEPT_FOR_GRAPHS_MS = 8 * DAY;
const GRAPH_DAYS = 7;
// Data that should have been read again this long ago says nothing about now.
const OVERDUE_MS = 2 * HOUR;
/** Days to compare with -> how far from that moment a noted total may be */
const COMPARED = new Map([[1, 3 * HOUR], [7, 12 * HOUR]]);

const isCharacter = (owner) => owner.startsWith('char:');
const sum = (list) => list.reduce((a, b) => a + b, 0);

/** What an owner's assets sell for in Jita, counted like the Assets page does. trades: a tradeReader */
export function assetValue(db, data, market, owner, now, trades = tradeReader(db, now)) {
  const held = readOwned(db, [owner]).assets.filter((a) => isListed(data.types.get(a.type_id)));
  const usual = overpriced(db, held.map((a) => a.type_id), now, market.prices, trades);
  return sum(held.map((a) => a.quantity *
    (usual.get(a.type_id) ?? market.prices.get(a.type_id)?.sell ?? market.averages.get(a.type_id) ?? 0)));
}

/** What is left in an owner's open orders. A character's list also has the ones placed for its corporation, which aren't its own. */
export function orderValue(db, owner, now) {
  const orders = openOrders(db, [owner], [owner], now).filter((o) => !isCharacter(owner) || !o.forCorporation);
  const worth = (buy) => sum(orders.filter((o) => o.buy === buy).map((o) => o.left * o.price));
  return { selling: worth(false), buying: worth(true) };
}

export const walletValue = (db, owner) =>
  db.prepare('SELECT coalesce(sum(balance), 0) AS isk FROM wallets WHERE owner = ?').get(owner).isk;

/** When an owner's assets were read, and when they are due again */
const assetRead = (db, owner) => db.prepare(`SELECT synced_at AS at, sync_after AS due
  FROM ${isCharacter(owner) ? 'characters' : 'corporations'} WHERE id = ?`).get(Number(owner.split(':')[1]));
const readAt = (db, table, owner) => db.prepare(`SELECT read_at FROM ${table} WHERE owner = ?`).get(owner)?.read_at ?? null;

// ---- Totals over time ----

export const pointTimes = (db, owner, kind) =>
  db.prepare('SELECT at FROM value_points WHERE owner = ? AND kind = ? AND at > ? ORDER BY at').all(owner, kind, Date.now() - KEPT_FOR_GRAPHS_MS - DAY).map((p) => p.at);

export function addPoints(db, owner, kind, points) {
  const add = db.prepare('INSERT OR IGNORE INTO value_points VALUES (?, ?, ?, ?)');
  transaction(db, () => { for (const p of points) add.run(owner, kind, p.at, p.value); });
}

export const dropPoints = (db, owner) => db.prepare('DELETE FROM value_points WHERE owner = ?').run(owner);

/** Notes the totals of everyone that weren't noted in the last hour, leaving out those the app hasn't been able to read lately. */
export function recordTotals(db, data, market, { now = Date.now(), maxPriceAgeMs = 3 * HOUR } = {}) {
  const last = db.prepare('SELECT max(at) AS at FROM value_points WHERE owner = ? AND kind = ?');
  const due = (owner, kind) => (last.get(owner, kind).at ?? 0) <= now - HOUR;
  const fresh = (at) => at !== null && at > now - OVERDUE_MS;
  const pricesKnown = Number(getMeta(db, 'prices_at')) > now - maxPriceAgeMs;
  const trades = tradeReader(db, now);
  const owners = db.prepare("SELECT 'char:' || id AS owner FROM characters UNION ALL SELECT 'corp:' || id FROM corporations").all();
  for (const { owner } of owners) {
    const assets = assetRead(db, owner);
    if (pricesKnown && assets.at !== null && fresh(assets.due) && due(owner, 'assets')) {
      addPoints(db, owner, 'assets', [{ at: now, value: assetValue(db, data, market, owner, now, trades) }]);
    }
    if (fresh(readAt(db, 'order_reads', owner)) && due(owner, 'orders')) {
      const { selling, buying } = orderValue(db, owner, now);
      addPoints(db, owner, 'orders', [{ at: now, value: selling + buying }]);
    }
    // Wallets are only read once an hour, so their total belongs to that moment. Reads that follow each other closely give one point.
    const walletAt = readAt(db, 'wallet_reads', owner);
    if (walletAt !== null && walletAt > (last.get(owner, 'wallet').at ?? 0) + HOUR / 2) {
      addPoints(db, owner, 'wallet', [{ at: walletAt, value: walletValue(db, owner) }]);
    }
  }
}

/**
 * The total of several owners now, how it changed, and an hourly line of the last week.
 * current: Map(owner -> value now)
 * Someone who was added later counts with their first known total before that, so adding a character doesn't look like a profit.
 */
export function overTime(db, kind, current, now) {
  if (!current.size) return null;
  const value = sum([...current.values()]);
  const read = db.prepare('SELECT at, value FROM value_points WHERE owner = ? AND kind = ? AND at > ? AND at <= ? ORDER BY at');
  const lines = [...current].map(([owner, isk]) => ({ owner, isk, points: read.all(owner, kind, now - KEPT_FOR_GRAPHS_MS, now) }));
  const known = lines.filter((l) => l.points.length);
  const first = known.length ? Math.min(...known.map((l) => l.points[0].at)) : now;
  const noted = known.flatMap((l) => l.points.map((p) => p.at)).sort((a, b) => a - b);
  const totalAt = (t) => sum(lines.map((l) => (l.points.findLast((p) => p.at <= t) ?? l.points[0] ?? { value: l.isk }).value));
  const near = (t, within) => noted.some((at) => Math.abs(at - t) <= within);

  const changes = [...COMPARED].map(([days, within]) => {
    const then = now - days * DAY;
    if (!near(then, within)) return { days, isk: null, pct: null, from: first > then ? first + days * DAY : null };
    const before = totalAt(then);
    return { days, isk: value - before, pct: before > 0 ? (value - before) / before * 100 : null };
  });
  const points = [];
  for (let h = GRAPH_DAYS * 24; h > 0; h--) {
    const t = now - h * HOUR;
    if (near(t, 1.5 * HOUR)) points.push({ at: t, value: totalAt(t) });
  }
  points.push({ at: now, value });
  const joined = lines.map((l) => ({ owner: l.owner, at: l.points[0]?.at ?? now }))
    .filter((l) => known.length && l.at > Math.max(first, now - GRAPH_DAYS * DAY) + 3 * HOUR);
  return { value, changes, points, joined };
}

/** The three cards of the Dashboard. Each is null while nothing of it has been read. */
export function dashboard(db, data, market, owners, now) {
  const trades = tradeReader(db, now);
  const each = (isRead, value) => new Map(owners.filter(isRead).map((o) => [o, value(o)]));
  const orders = each((o) => readAt(db, 'order_reads', o) !== null, (o) => orderValue(db, o, now));
  const total = (key) => sum([...orders.values()].map((o) => o[key]));
  const orderTotals = overTime(db, 'orders', new Map([...orders].map(([o, v]) => [o, v.selling + v.buying])), now);
  return {
    assets: overTime(db, 'assets', each((o) => assetRead(db, o)?.at, (o) => assetValue(db, data, market, o, now, trades)), now),
    orders: orderTotals && { ...orderTotals, selling: total('selling'), buying: total('buying') },
    wallet: overTime(db, 'wallet', each((o) => readAt(db, 'wallet_reads', o) !== null, (o) => walletValue(db, o)), now),
  };
}
