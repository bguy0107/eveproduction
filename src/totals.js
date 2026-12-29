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
/** The days a graph can cover */
export const GRAPH_DAYS = [1, 3, 7, 30, 90, 180, 365];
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

export const pointTimes = (db, owner, kind, since) =>
  db.prepare('SELECT at FROM value_points WHERE owner = ? AND kind = ? AND at > ? ORDER BY at').all(owner, kind, since).map((p) => p.at);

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

/** Hours between the points of a graph, so that it has at most 400 */
const graphStep = (ms) => [1, 2, 6, 12, 24].find((hours) => ms / (hours * HOUR) <= 400) ?? 24;

/**
 * The total of several owners now, how it changed, and a line of the last days, or of as long as there is something on record.
 * parts: Map(kind -> Map(owner -> value now)), which are added up. The line starts once every kind is on record.
 * Someone who was added later counts with their first known total before that, so adding a character doesn't look like a profit.
 */
export function overTime(db, parts, now, days = 7) {
  const lines = [...parts].flatMap(([kind, current]) => [...current].map(([owner, isk]) => ({ kind, owner, isk })));
  if (!lines.length) return null;
  const value = sum(lines.map((l) => l.isk));
  const upTo = db.prepare('SELECT at, value FROM value_points WHERE owner = ? AND kind = ? AND at <= ? ORDER BY at DESC LIMIT 1');
  const from = db.prepare('SELECT at, value FROM value_points WHERE owner = ? AND kind = ? AND at >= ? AND at <= ? ORDER BY at LIMIT 1');
  for (const l of lines) l.first = from.get(l.owner, l.kind, 0, now);
  const kinds = [...Map.groupBy(lines, (l) => l.kind).values()].map((same) => same.filter((l) => l.first));
  const first = Math.max(...kinds.map((known) => known.length ? Math.min(...known.map((l) => l.first.at)) : now));
  const totalAt = (t) => sum(lines.map((l) => (upTo.get(l.owner, l.kind, t) ?? l.first ?? { value: l.isk }).value));
  /** Whether anyone's total of each kind was noted around then */
  const near = (t, within) => kinds.every((known) => known.some((l) => upTo.get(l.owner, l.kind, t)?.at >= t - within || from.get(l.owner, l.kind, t, now)?.at <= t + within));

  const changes = [...COMPARED].map(([past, within]) => {
    const then = now - past * DAY;
    if (first > then + within || !near(then, within)) return { days: past, isk: null, pct: null, from: first > then ? first + past * DAY : null };
    const before = totalAt(then);
    return { days: past, isk: value - before, pct: before > 0 ? (value - before) / before * 100 : null };
  });
  const start = Math.max(first, now - days * DAY);
  const step = graphStep(now - start) * HOUR;
  const points = [];
  for (let n = Math.floor((now - start) / step); n > 0; n--) {
    const t = now - n * step;
    if (near(t, Math.max(1.5 * HOUR, step / 2))) points.push({ at: t, value: totalAt(t) });
  }
  // The oldest total rarely falls on a whole step.
  if (start === first && start < now && points[0]?.at !== start) points.unshift({ at: start, value: totalAt(start) });
  points.push({ at: now, value });
  const joined = [...Map.groupBy(lines, (l) => l.owner)].map(([owner, own]) => ({ owner, at: Math.max(...own.map((l) => l.first?.at ?? now)) }))
    .filter((l) => first < now && l.at > start + 3 * HOUR);
  return { value, changes, points, start, joined };
}

/** The cards of the Dashboard with a graph. Each is null while nothing of it has been read. worth has all of them added up, and says what is missing. */
export function dashboard(db, data, market, owners, now, days) {
  const trades = tradeReader(db, now);
  const each = (isRead, value) => new Map(owners.filter(isRead).map((o) => [o, value(o)]));
  const orders = each((o) => readAt(db, 'order_reads', o) !== null, (o) => orderValue(db, o, now));
  const total = (key) => sum([...orders.values()].map((o) => o[key]));
  const parts = new Map([
    ['wallet', each((o) => readAt(db, 'wallet_reads', o) !== null, (o) => walletValue(db, o))],
    ['orders', new Map([...orders].map(([o, v]) => [o, v.selling + v.buying]))],
    ['assets', each((o) => assetRead(db, o)?.at, (o) => assetValue(db, data, market, o, now, trades))],
  ]);
  const known = new Map([...parts].filter(([, current]) => current.size));
  const only = (kind) => overTime(db, new Map([[kind, parts.get(kind)]]), now, days);
  const orderTotals = only('orders'), worth = overTime(db, known, now, days);
  return {
    worth: worth && { ...worth, missing: [...parts.keys()].filter((kind) => !known.has(kind)) },
    assets: only('assets'),
    orders: orderTotals && { ...orderTotals, selling: total('selling'), buying: total('buying') },
    wallet: only('wallet'),
  };
}
