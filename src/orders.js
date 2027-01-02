import { transaction } from './db.js';
import { CHARACTER_ORDERS_SCOPE, CORPORATION_ORDERS_SCOPE, SKILLS_SCOPE, STANDINGS_SCOPE, STRUCTURE_MARKETS_SCOPE } from './sso.js';
import { isListed } from './inventory.js';
import { FIRST_STRUCTURE_ID } from './names.js';
import { createReader, noteRead } from './reads.js';
import { saveStandings, saveSkills } from './fees.js';
import { cheaperBuild, tradeMargin } from './margins.js';
import { dailySales } from './history.js';
import { regionDailySales } from './hubs.js';
import { reaching } from './reach.js';
import { recentSales } from './station-sales.js';
import { JITA, STATIONS } from './stations.js';

export const ORDERS = { table: 'order_reads', noun: 'market orders', role: 'Accountant, Trader or Director',
  characterScope: CHARACTER_ORDERS_SCOPE, corporationScope: CORPORATION_ORDERS_SCOPE };

// Always in this order, so the same order is always saved as the same text.
const FIELDS = ['order_id', 'type_id', 'is_buy_order', 'is_corporation', 'issued_by', 'price', 'volume_remain', 'volume_total', 'min_volume',
  'range', 'escrow', 'region_id', 'location_id', 'issued', 'duration'];

const MINUTE = 60_000;
// EVE says how long it keeps giving the same answer, 5 minutes for markets and 20 for someone's own orders. This is for when it doesn't.
const USUAL_WAIT_MS = 5 * MINUTE;
const nextRead = (freshFor) => Date.now() + (freshFor || USUAL_WAIT_MS) + 1000;
const REFUSED_RETRY_MS = 60 * MINUTE;
// Older prices than this say too little about who is the cheapest now.
const STALE_MS = 120 * MINUTE;
// After this many checks in a row with the same result, an item is checked less and less often.
const QUIET_CHECKS = 2;
const LONGEST_WAIT_MS = 60 * MINUTE;
// EVE allows 12,000 tokens in 15 minutes for region markets, 2 for each answer. The Jita prices need some of those too.
const WINDOW_MS = 15 * MINUTE;
const ITEMS_PER_WINDOW = 2400;
const AT_ONCE = 10;
// An order missing from its market this long after it was placed has sold out or was cancelled.
const SETTLED_MS = 10 * MINUTE;

// The units ahead of an order are few when they are at most 10% of what sells in a day (also the ones that squeeze a margin), or at most 10% of the order and half a day of sales.
// Written as how many times they have to fit, because 0.1 can't be counted with exactly.
const DAY_SHARE = 10;
const ORDER_SHARE = 10;
const LONGEST_DAY_SHARE = 2;
const SALES_DAYS = 30;
const TOP_ORDERS = 5; // shown with the caution sign

// How often others change their prices, told by this many of the best-priced orders on one side. These set the flame and the ice cube.
const WATCHED_ORDERS = 10;
const BUSY_CHANGES = 3; // a flame from this many changes...
const BUSY_MS = 4 * 60 * MINUTE; // ...in this time
const STILL_MS = 24 * 60 * MINUTE; // an ice cube without any change in this time

// Everyone can have 5 orders, and each level of these skills adds more: Trade, Retail, Wholesale and Tycoon.
const BASE_ORDERS = 5;
const ORDERS_PER_LEVEL = new Map([[3443, 4], [3444, 8], [16596, 16], [18580, 32]]);
const PROFILE_WAIT_MS = 60 * MINUTE;

/** How many market orders someone with these skills can have. The active level is lower than the trained one without a subscription. */
export const orderLimit = (skills) => skills.reduce((sum, s) => sum + (ORDERS_PER_LEVEL.get(s.skill_id) ?? 0) * s.active_skill_level, BASE_ORDERS);

const marks = (list) => list.map(() => '?').join();

const dropUnusedBooks = (db) => db.exec(`DELETE FROM market_books WHERE (location_id, type_id) NOT IN
  (SELECT data ->> '$.location_id', data ->> '$.type_id' FROM market_orders);
  DELETE FROM opened_orders WHERE order_id NOT IN (SELECT order_id FROM market_orders)`);

export function dropOrders(db, owner) {
  db.prepare('DELETE FROM market_orders WHERE owner = ?').run(owner);
  db.prepare('DELETE FROM order_reads WHERE owner = ?').run(owner);
  dropUnusedBooks(db);
}

/** Replaces an owner's open orders. New ones and those with another price are compared again right away. */
export function saveOrders(db, owner, orders) {
  const rows = new Map(orders.map((o) => [o.order_id, JSON.stringify(o, FIELDS)]));
  transaction(db, () => {
    const before = db.prepare('SELECT order_id, data FROM market_orders WHERE owner = ?').all(owner);
    const same = before.length === rows.size && before.every((r) => rows.get(r.order_id) === r.data);
    if (!same) {
      db.prepare('DELETE FROM market_orders WHERE owner = ?').run(owner);
      const add = db.prepare('INSERT INTO market_orders VALUES (?, ?, ?)');
      for (const [id, data] of rows) add.run(owner, id, data);
      dropUnusedBooks(db);
      const old = new Map(before.map((r) => [r.order_id, JSON.parse(r.data)]));
      const checkNow = db.prepare('UPDATE market_books SET due_at = 0, status = NULL, quiet = 0 WHERE location_id = ? AND type_id = ?');
      for (const o of orders) if (old.get(o.order_id)?.price !== o.price) checkNow.run(o.location_id, o.type_id);
    }
    noteRead(db, ORDERS, owner, !same);
  });
}

/**
 * Someone opened the market for this order in the game, probably to change it. So what is known about it no longer counts,
 * and its item is checked again in 5 minutes, when EVE's answer is sure to be newer than this.
 */
export function orderOpened(db, orderId, owners, now = Date.now()) {
  const row = db.prepare(`SELECT data FROM market_orders WHERE order_id = ? AND owner IN (${marks(owners)})`).get(orderId, ...owners);
  if (!row) return;
  const { locationId, typeId } = describeOrder(JSON.parse(row.data));
  transaction(db, () => {
    db.prepare('INSERT OR REPLACE INTO opened_orders VALUES (?, ?)').run(orderId, now);
    db.prepare('UPDATE market_books SET due_at = ?, status = NULL, quiet = 0 WHERE location_id = ? AND type_id = ? AND orders IS NOT NULL')
      .run(now + USUAL_WAIT_MS, locationId, typeId);
  });
}

/** An order from EVE, in this app's words. */
function describeOrder(o) {
  const issuedAt = Date.parse(o.issued); // EVE sets this again whenever the order is modified
  return { id: o.order_id, typeId: o.type_id, buy: Boolean(o.is_buy_order), forCorporation: Boolean(o.is_corporation),
    issuerId: o.issued_by ?? null, price: o.price, left: o.volume_remain, total: o.volume_total, min: o.min_volume ?? 1, range: o.range,
    locationId: o.location_id, regionId: o.region_id, issuedAt, expiresAt: issuedAt + o.duration * 86_400_000 };
}

/** How long to leave an item alone after this many checks in a row without a change: 5 minutes at first, then twice as long each time, up to an hour. */
export const quietWait = (quiet) => Math.min(LONGEST_WAIT_MS, USUAL_WAIT_MS * 2 ** Math.max(0, quiet - QUIET_CHECKS));

/**
 * Saves every order for an item at one place, with the buy orders that reach it from nearby, and decides when to look again.
 * orders: null when EVE won't show that market, dueAt: when EVE may have something newer
 */
export function saveBook(db, locationId, typeId, orders, { at = Date.now(), dueAt = at + USUAL_WAIT_MS } = {}) {
  const book = orders?.map((o) => ({ id: o.order_id, buy: Boolean(o.is_buy_order), price: o.price, left: o.volume_remain, min: o.min_volume ?? 1,
    ...(o.issued && { issuedAt: Date.parse(o.issued) }), ...(o.location_id && o.location_id !== locationId && { near: o.system_id }) })) ?? null; // near: the system it is in, when that isn't this place
  // Each order against all others, whoever's they are, because people see different ones as their own.
  const followed = new Set();
  const status = db.prepare(`SELECT DISTINCT order_id, data FROM market_orders WHERE data ->> '$.location_id' = ? AND data ->> '$.type_id' = ? ORDER BY order_id`)
    .all(locationId, typeId).map((r) => {
      const order = describeOrder(JSON.parse(r.data));
      followed.add(order.id);
      return `${order.id} ${compareOrder(order, { read_at: at, orders: book }, new Set([order.id]), at).state}`;
    }).filter((s) => !s.endsWith('gone')).join();
  // EVE made this answer 5 minutes before it can have a newer one. An answer from before an order was opened says nothing new about it.
  const madeAt = dueAt - USUAL_WAIT_MS;
  const ordersHere = `order_id IN (SELECT order_id FROM market_orders WHERE data ->> '$.location_id' = ? AND data ->> '$.type_id' = ?)`;
  db.prepare(`DELETE FROM opened_orders WHERE opened_at <= ? AND ${ordersHere}`).run(madeAt, locationId, typeId);
  const { openedAt } = db.prepare(`SELECT max(opened_at) AS openedAt FROM opened_orders WHERE ${ordersHere}`).get(locationId, typeId);
  if (openedAt) dueAt = Math.max(dueAt, openedAt + USUAL_WAIT_MS);
  const before = db.prepare('SELECT status, quiet, changes FROM market_books WHERE location_id = ? AND type_id = ?').get(locationId, typeId);
  const quiet = before?.status === status ? before.quiet + 1 : 0;
  db.prepare('INSERT OR REPLACE INTO market_books VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(locationId, typeId, at, book && JSON.stringify(book), quiet > QUIET_CHECKS ? Math.max(dueAt, at + quietWait(quiet)) : dueAt, status, quiet,
      book && JSON.stringify(recentChanges(book, followed, before?.changes ? JSON.parse(before.changes) : null, at)));
}

/**
 * When the best-priced orders on each side were placed or got their price: { buy: [[order id, time], …], sell: … }. EVE only tells the last change of
 * each order, so earlier ones that were seen before are kept for a day, also those of orders that are gone since.
 * followed: Set(ids of orders of people here), which are left out
 */
function recentChanges(book, followed, before, now) {
  const side = (buy) => {
    const top = book.filter((o) => o.buy === buy && (!buy || o.min <= 1) && !followed.has(o.id) && o.issuedAt)
      .sort((a, b) => (buy ? b.price - a.price : a.price - b.price) || a.id - b.id).slice(0, WATCHED_ORDERS).map((o) => [o.id, o.issuedAt]);
    const current = new Set(top.map(String));
    const earlier = (before?.[buy ? 'buy' : 'sell'] ?? []).filter((c) => c[1] > now - STILL_MS && !followed.has(c[0]) && !current.has(String(c)));
    return [...top, ...earlier];
  };
  return { buy: side(true), sell: side(false) };
}

/**
 * How often others change their orders on one side of a market: { sign, recent, day, latest }, or null without orders of others there.
 * sign: busy when they change all the time, still when they don't, null in between. latest: when the last change was
 */
export function activityOf(changes, readAt, mine) {
  const times = (changes ?? []).filter(([id]) => !mine.has(id)).map(([, at]) => at);
  if (!times.length) return null;
  const within = (ms) => times.filter((at) => at > readAt - ms).length;
  const recent = within(BUSY_MS), day = within(STILL_MS);
  return { sign: recent >= BUSY_CHANGES ? 'busy' : day ? null : 'still', recent, day, latest: Math.max(...times) };
}

/** Reads open market orders from EVE, then every other order for the same items at the same places. */
export function createOrderSync({ db, esi, accounts, names, log = console.log }) {
  const listDue = new Map(); // `${owner}/${character that reads it}` -> when EVE may have a newer list
  const asked = []; // when each item was asked for, for the last 15 minutes
  let pausedUntil = 0; // after a failure

  const profileDue = new Map(); // `${character}/${what}` -> when to read that again

  /** Reads how many orders each character can have, and what their trading fees come from. */
  async function readProfiles(userId) {
    const rows = db.prepare('SELECT id, scopes FROM characters WHERE refresh_token IS NOT NULL AND (? IS NULL OR user_id = ?)').all(userId, userId);
    const read = async ({ id, scopes }, what, scope, save) => {
      const key = `${id}/${what}`;
      if (!scopes.split(' ').includes(scope) || profileDue.get(key) > Date.now()) return;
      profileDue.set(key, Date.now() + USUAL_WAIT_MS); // in case it fails
      try {
        save((await esi.request(`/characters/${id}/${what}`, { token: await accounts.accessToken(id) })).data);
        profileDue.set(key, Date.now() + PROFILE_WAIT_MS);
      } catch (err) {
        log(`Reading the ${what} of character ${id} failed: ${err.message}`); // what was known stays
      }
    };
    for (const row of rows) {
      await read(row, 'skills', SKILLS_SCOPE, ({ skills }) => {
        db.prepare('UPDATE characters SET order_limit = ? WHERE id = ?').run(orderLimit(skills), row.id);
        saveSkills(db, row.id, skills);
      });
      await read(row, 'standings', STANDINGS_SCOPE, (standings) => saveStandings(db, row.id, standings));
    }
  }

  const readLists = createReader({ db, accounts, log, kind: ORDERS, async read(owner, path, token, characterId) {
    const key = `${owner}/${characterId}`;
    if (listDue.get(key) > Date.now()) return;
    listDue.set(key, Date.now() + USUAL_WAIT_MS); // in case it fails
    // Only the list for a corporation comes in pages.
    const { data, freshFor } = path.startsWith('/corporations/') ? await esi.all(`${path}/orders`, { token, concurrency: 5 }) : await esi.request(`${path}/orders`, { token });
    listDue.set(key, nextRead(freshFor));
    try {
      await names.locations(data.map((o) => o.location_id), token);
      await names.characters(data.map((o) => o.issued_by).filter(Boolean));
    } catch (err) {
      log(`Could not look up names for the market orders of ${owner}: ${err.message}`); // the orders matter more
    }
    saveOrders(db, owner, data);
  } });

  const ownersOf = (userId) => [...accounts.userCharacters(userId).map((c) => `char:${c.id}`), ...accounts.visibleCorporations(userId).map((c) => `corp:${c.id}`)];

  /** The items and places whose prices are due, the ones waiting longest first. A structure's are due together, because it is read as a whole. */
  function dueBooks(userId) {
    const now = Date.now();
    const owners = userId === null ? null : ownersOf(userId);
    return db.prepare(`SELECT data ->> '$.location_id' AS location, data ->> '$.type_id' AS type, data ->> '$.region_id' AS region,
        json_group_array(DISTINCT owner) AS owners, coalesce(due_at, 0) AS dueAt
      FROM market_orders LEFT JOIN market_books ON location_id = data ->> '$.location_id' AND type_id = data ->> '$.type_id'
      ${owners ? `WHERE owner IN (${marks(owners)})` : ''} GROUP BY location, type ORDER BY dueAt`).all(...owners ?? [])
      .filter((b, i, all) => b.dueAt <= now || (b.location >= FIRST_STRUCTURE_ID && all.some((a) => a.location === b.location && a.dueAt <= now)))
      .map((b) => ({ ...b, owners: JSON.parse(b.owners) }));
  }

  /** The orders at a station, with the buy orders nearby that reach it. Any order there tells which system it is in. */
  function ordersAt(orders, location) {
    const reaches = reaching(db, orders.find((o) => o.location_id === location)?.system_id);
    return orders.filter((o) => o.location_id === location || reaches(o));
  }

  /** Stations: EVE gives everyone the orders for one item in a whole region. */
  async function readStations(books) {
    while (asked[0] < Date.now() - WINDOW_MS) asked.shift();
    const queue = [...Map.groupBy(books, (b) => `${b.region}/${b.type}`).values()].slice(0, Math.max(0, ITEMS_PER_WINDOW - asked.length));
    const read = [];
    let failed = null;
    const worker = async () => {
      while (queue.length && !failed) {
        const same = queue.shift();
        const [{ region, type }] = same;
        try {
          asked.push(Date.now());
          const { data, freshFor } = await esi.all(`/markets/${region}/orders?order_type=all&type_id=${type}`);
          for (const b of same) read.push([b.location, type, ordersAt(data, b.location), { at: Date.now(), dueAt: nextRead(freshFor) }]);
        } catch (err) {
          failed = err;
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    // All at once, so an open page changes once and not for every item.
    transaction(db, () => { for (const book of read) saveBook(db, ...book); });
    if (!failed) return;
    pausedUntil = Date.now() + MINUTE;
    log(`Comparing market orders failed: ${failed.message}`);
  }

  /** Characters whose login may show the market of a structure, because these orders are theirs or their corporation's. */
  const visitors = (owners) => db.prepare(`SELECT id, scopes FROM characters WHERE refresh_token IS NOT NULL
    AND ('char:' || id IN (${marks(owners)}) OR (is_director = 1 AND 'corp:' || corporation_id IN (${marks(owners)}))) ORDER BY id`)
    .all(...owners, ...owners).filter((c) => c.scopes.split(' ').includes(STRUCTURE_MARKETS_SCOPE));

  /** Structures: only for characters who can use that market, and only everything in it at once. */
  async function readStructure(location, books) {
    const wanted = new Map(books.map((b) => [b.type, []]));
    const save = (orders, dueAt) => transaction(db, () => { for (const type of wanted.keys()) saveBook(db, location, type, orders?.get(type) ?? null, { dueAt }); });
    for (const { id } of visitors([...new Set(books.flatMap((b) => b.owners))])) {
      try {
        const token = await accounts.accessToken(id);
        for (const list of wanted.values()) list.length = 0;
        const { freshFor } = await esi.eachPage(`/markets/structures/${location}`, { token, concurrency: 5 }, (orders) => {
          for (const o of orders) wanted.get(o.type_id)?.push(o);
        });
        return save(wanted, nextRead(freshFor));
      } catch (err) {
        if (![401, 403, 404].includes(err.status)) {
          pausedUntil = Date.now() + MINUTE;
          log(`Reading the market of structure ${location} failed: ${err.message}`);
          return; // what was known stays until the next try
        }
      }
    }
    save(null, Date.now() + REFUSED_RETRY_MS);
  }

  async function compareAll(userId) {
    if (pausedUntil > Date.now()) return;
    const books = dueBooks(userId);
    await readStations(books.filter((b) => b.location < FIRST_STRUCTURE_ID));
    for (const [location, there] of Map.groupBy(books.filter((b) => b.location >= FIRST_STRUCTURE_ID), (b) => b.location)) {
      await readStructure(location, there);
    }
  }

  /** Makes quiet items due again for someone who is looking. Says whether there were any. evenOpened: also those that wait because someone may be changing an order */
  function wake(userId, { evenOpened = false } = {}) {
    const owners = ownersOf(userId);
    return db.prepare(`UPDATE market_books SET due_at = 0 WHERE due_at > ? AND read_at < ? AND orders IS NOT NULL AND (location_id, type_id) IN
      (SELECT data ->> '$.location_id', data ->> '$.type_id' FROM market_orders WHERE owner IN (${marks(owners)}))
      ${evenOpened ? '' : `AND (location_id, type_id) NOT IN
        (SELECT data ->> '$.location_id', data ->> '$.type_id' FROM market_orders JOIN opened_orders USING (order_id))`}`)
      .run(Date.now(), Date.now() - USUAL_WAIT_MS, ...owners).changes > 0;
  }

  /** sync asks only for what is due, so it can run often. opened is for when someone opens the page: they shouldn't look at old prices. */
  return { async opened(userId) {
    if (wake(userId)) await compareAll(userId);
  }, async sync(userId = null) {
    // Someone who signs in again or asks for updates doesn't have to wait after an earlier refusal.
    if (userId !== null) for (const { id } of accounts.userCharacters(userId)) {
      for (const key of listDue.keys()) if (key.endsWith(`/${id}`)) listDue.delete(key);
      for (const what of ['skills', 'standings']) profileDue.delete(`${id}/${what}`);
    }
    await readLists(userId);
    await readProfiles(userId);
    if (userId !== null) wake(userId, { evenOpened: true });
    await compareAll(userId);
    return pausedUntil <= Date.now(); // whether EVE answered
  } };
}

/**
 * How an order compares with the others for the same item at the same place, and with buy orders that reach it from nearby.
 * order: { id, buy, price, left, min, issuedAt }, book: { read_at, orders } or undefined, mine: Set(ids of this person's own orders)
 * state: best, tied, beaten, gone (not on the market any more), pending (not compared yet) or hidden (EVE won't show this market)
 * rivalIn: the system of the best other order when that only reaches the place from nearby
 */
export function compareOrder(order, book, mine, now) {
  const nothing = { rival: null, rivalIn: null, ahead: 0, unitsAhead: 0, top: null, market: null, marketAfter: () => null, price: order.price, left: order.left, modifiedAt: order.issuedAt };
  if (book && !book.orders) return { ...nothing, state: 'hidden' };
  const listed = book?.orders.find((o) => o.id === order.id);
  // Checked before the age of the prices, because an order that left never comes back.
  if (book && !listed && book.read_at > order.issuedAt + SETTLED_MS) return { ...nothing, state: 'gone' };
  if (!book || book.read_at < now - STALE_MS) return { ...nothing, state: 'pending' };
  // The market is up to 15 minutes fresher than EVE's list of someone's own orders.
  const { price, left } = listed ?? order;
  // An order that only takes large amounts doesn't compete for smaller sales.
  const competing = book.orders.filter((o) => o.buy === order.buy && (!o.buy || o.min <= Math.max(1, order.min)));
  const rivals = competing.filter((o) => !mine.has(o.id));
  const better = rivals.filter((o) => order.buy ? o.price > price : o.price < price);
  const rival = rivals.length ? rivals.reduce((best, o) => (order.buy ? o.price > best : o.price < best) ? o.price : best, rivals[0].price) : null;
  const first = rivals.filter((o) => o.price === rival);
  return { state: better.length ? 'beaten' : rival === price ? 'tied' : 'best', rival, rivalIn: first.length && first.every((o) => o.near) ? first[0].near : null, ahead: better.length,
    unitsAhead: better.reduce((sum, o) => sum + o.left, 0),
    top: better.length ? topOrders(listed ? competing : [...competing, { ...order, price, left }]) : null, market: bestPrices(book.orders),
    marketAfter: (daily) => afterSmallOrders(book.orders, mine, daily), price, left,
    modifiedAt: Math.max(order.issuedAt, listed?.issuedAt ?? 0) };
}

/** The highest buy order that reaches a station and the lowest sell order there for an item, whoever's they are, or null without one of them. Like on the Margin Finder, buy orders with a minimum amount don't count. */
function bestPrices(orders) {
  const buys = orders.filter((o) => o.buy && o.min <= 1), sells = orders.filter((o) => !o.buy);
  if (!buys.length || !sells.length) return null;
  return { buy: buys.reduce((best, o) => Math.max(best, o.price), 0), sell: sells.reduce((best, o) => Math.min(best, o.price), Infinity) };
}

/**
 * The best prices once the small orders in front have sold: { buy, sell, front: { buy: { orders, units }, sell: { orders, units } } }, or null when there
 * are none, or when nobody knows how many sell in a day. On each side, the orders in front are small while they are few together next to a day of sales.
 * mine: Set(ids of someone's own orders), which are never passed over, because they don't go away by waiting
 */
function afterSmallOrders(orders, mine, daily) {
  if (!daily) return null;
  const after = (side, better) => {
    const sorted = side.sort((a, b) => better(a, b) || a.id - b.id);
    let units = 0;
    const next = sorted.find((o) => mine.has(o.id) || (units += o.left) * DAY_SHARE > daily);
    // When all of them are small, there is no price to expect after them.
    const passed = next ? sorted.filter((o) => better(o, next) < 0) : [];
    return { price: (next ?? sorted[0])?.price, orders: passed.length, units: passed.reduce((sum, o) => sum + o.left, 0) };
  };
  const buy = after(orders.filter((o) => o.buy && o.min <= 1), (a, b) => b.price - a.price);
  const sell = after(orders.filter((o) => !o.buy), (a, b) => a.price - b.price);
  if (!buy.price || !sell.price || !(buy.orders + sell.orders)) return null;
  const count = ({ orders, units }) => ({ orders, units });
  return { buy: buy.price, sell: sell.price, front: { buy: count(buy), sell: count(sell) } };
}

/** The best-priced of these orders, best first: [{ id, left }]. At the same price, the older order goes first. */
const topOrders = (orders) => [...orders].sort((a, b) => (a.buy ? b.price - a.price : a.price - b.price) || a.id - b.id)
  .slice(0, TOP_ORDERS).map(({ id, left }) => ({ id, left }));

/**
 * Whether so few units are ahead of an order that it is better to wait than to change its price: null when they aren't, or when
 * nobody knows how many sell in a day. reason: day when they are few next to a day of sales, order when they are few next to the order
 */
export function fewAhead(units, left, daily) {
  if (daily === null || !units) return null;
  if (units * DAY_SHARE <= daily) return { reason: 'day', daily };
  return units * ORDER_SHARE <= left && units * LONGEST_DAY_SHARE <= daily ? { reason: 'order', daily } : null;
}

/**
 * Of several orders for one item at one place, only the one with the best price is listed, whether or not others beat it.
 * The sell orders and the buy orders each count on their own. Orders that can't be compared all stay. also: { orders, ids, left, isk } is what the order that stays stands for besides itself
 */
export function leaveOutCovered(orders) {
  const groups = Map.groupBy(orders, (o) => `${o.locationId}/${o.typeId}/${o.buy}`);
  return [...groups.values()].flatMap((same) => {
    const [first, ...others] = [...same].sort((a, b) => (a.buy ? b.price - a.price : a.price - b.price) || a.issuedAt - b.issuedAt);
    if (!['best', 'tied', 'beaten'].includes(first.state)) return same;
    return [{ ...first, also: { orders: others.length, ids: others.map((o) => o.id), left: others.reduce((sum, o) => sum + o.left, 0), isk: others.reduce((sum, o) => sum + o.left * o.price, 0) } }];
  });
}

/**
 * The open orders of these owners, each compared with the others at the same place.
 * visible: every owner this person can see. Their orders don't compete with each other.
 */
export function openOrders(db, owners, visible, now) {
  const mine = new Set(db.prepare(`SELECT order_id FROM market_orders WHERE owner IN (${marks(visible)})`).all(...visible).map((r) => r.order_id));
  const readBook = db.prepare('SELECT read_at, orders, due_at, changes FROM market_books WHERE location_id = ? AND type_id = ?');
  // A structure's market is read as a whole, as soon as one of its items is due.
  const structureDue = new Map(db.prepare('SELECT location_id AS id, min(coalesce(due_at, 0)) AS at FROM market_books WHERE location_id >= ? GROUP BY location_id')
    .all(FIRST_STRUCTURE_ID).map((r) => [r.id, r.at]));
  const books = new Map();
  const bookOf = (location, type) => {
    const key = `${location}/${type}`;
    if (!books.has(key)) {
      const row = readBook.get(location, type);
      books.set(key, row && { read_at: row.read_at, due_at: row.due_at, orders: JSON.parse(row.orders), changes: JSON.parse(row.changes) });
    }
    return books.get(key);
  };
  const rows = db.prepare(`SELECT * FROM market_orders WHERE owner IN (${marks(owners)}) ORDER BY owner`).all(...owners);
  // An order placed for a corporation can be in the lists of both, and is the corporation's.
  return [...new Map(rows.map((r) => [r.order_id, r])).values()].map((r) => {
    const order = { owner: r.owner, ...describeOrder(JSON.parse(r.data)) };
    const book = bookOf(order.locationId, order.typeId);
    // 0: as soon as possible
    const compared = compareOrder(order, book, mine, now);
    const activity = ['best', 'tied', 'beaten'].includes(compared.state) ? activityOf(book.changes?.[order.buy ? 'buy' : 'sell'], Math.min(book.read_at, now), mine) : null;
    return { ...order, ...compared, activity, nextAt: book ? structureDue.get(order.locationId) ?? book.due_at ?? 0 : 0 };
  }).filter((o) => o.expiresAt > now && o.state !== 'gone'); // EVE can go on listing those for 20 minutes
}

/** Whether a character placed an order, for itself or for a corporation. */
const placedBy = (characterId) => (o) => o.owner === `char:${characterId}` || o.issuerId === characterId;

/**
 * The same for every owner someone can see, or only the orders that one character placed, without the ones that another of these orders
 * already covers. state can also be opened: waiting for prices from after someone opened its market
 * smallAhead: as from fewAhead(), when a single small order is ahead of an order, so it may not need a new price
 * marketAfter: as from afterSmallOrders(), the best prices once the small orders in front have sold
 */
export function comparedOrders(db, visible, now, characterId = null) {
  const opened = new Set(db.prepare('SELECT order_id FROM opened_orders').all().map((r) => r.order_id));
  const orders = openOrders(db, visible, visible, now);
  const listed = leaveOutCovered(characterId === null ? orders : orders.filter(placedBy(characterId)))
    .map((o) => opened.has(o.id) && o.state !== 'hidden' ? { ...o, state: 'opened' } : o);
  const sales = new Map([...Map.groupBy(listed, (o) => o.regionId)].map(([regionId, there]) => {
    const types = [...new Set(there.map((o) => o.typeId))];
    return [regionId, regionId === JITA.regionId ? dailySales(db, types, SALES_DAYS, now) : regionDailySales(db, regionId, types, SALES_DAYS)];
  }));
  return listed.map(({ regionId, top, marketAfter, ...o }) => {
    const daily = sales.get(regionId)?.get(o.typeId) ?? null;
    const few = o.state === 'beaten' && o.ahead === 1 ? fewAhead(o.unitsAhead, o.left, daily) : null;
    return { ...o, daily, marketAfter: marketAfter(daily), smallAhead: few && { ...few, units: o.unitsAhead, top } };
  });
}

/**
 * How many orders each of these characters has open, out of how many they can have, and what is left of them at their own prices.
 * Those they placed for a corporation count too.
 * limit: null when the app can't tell yet, needsLogin: whether that is because the login is from before it could read skills
 */
export function orderCounts(db, characters, visible, now) {
  const orders = openOrders(db, visible, visible, now);
  return characters.map((c) => {
    const theirs = orders.filter(placedBy(c.id));
    const worth = (buy) => theirs.filter((o) => o.buy === buy).reduce((isk, o) => isk + o.left * o.price, 0);
    return { id: c.id, name: c.name, open: theirs.length, buying: worth(true), selling: worth(false),
      limit: c.order_limit, needsLogin: c.order_limit === null && !(c.refresh_token && c.scopes.split(' ').includes(SKILLS_SCOPE)) };
  });
}

/** The items these owners have an order for anywhere, to buy or to sell, without orders that are gone from the market since the list was read. */
export const itemsOnMarket = (db, visible, now) => new Set(openOrders(db, visible, visible, now).filter((o) => o.state !== 'gone').map((o) => o.typeId));

/** The items these orders buy or sell at one station. */
export const itemsOrdered = (orders, stationId) => new Set(orders.filter((o) => o.locationId === stationId).map((o) => o.typeId));

/** The margin in percent between a buy and a sell price, or null without them */
export const marginOf = (market, fees) => market && tradeMargin(market, fees).margin;

/** What the page lists for one character, with names and what is left of trading each item there. feesAt(locationId): the fees that character pays, calculator: for build costs */
export function orderRows(db, { types, systems, recipeByProduct }, visible, now, characterId, feesAt, calculator) {
  const placeName = db.prepare('SELECT name FROM locations WHERE id = ?');
  const personName = db.prepare('SELECT name FROM character_names WHERE id = ?');
  return comparedOrders(db, visible, now, characterId).map(({ locationId, issuerId, rivalIn, ...o }) => {
    const type = types.get(o.typeId);
    const fees = feesAt(locationId);
    const station = STATIONS.find((s) => s.id === locationId);
    // stationSales: null outside the trade hubs, whose orders are the only ones the app follows
    return { ...o, locationId, rivalIn: rivalIn && (systems.get(rivalIn)?.name ?? 'a system nearby'), stationSales: station ? recentSales(db, station, o.typeId, now, SALES_DAYS) : null, margin: marginOf(o.market, fees), marginAfter: marginOf(o.marketAfter, fees), build: o.market && cheaperBuild(recipeByProduct.get(o.typeId), calculator, o.market.buy), name: type?.name ?? `Type ${o.typeId}`, group: type?.group ?? null, hasPage: isListed(type), blueprint: type?.categoryId === 9,
      location: placeName.get(locationId)?.name ?? systems.get(locationId)?.name ?? null, issuer: issuerId && (personName.get(issuerId)?.name ?? null) };
  });
}
