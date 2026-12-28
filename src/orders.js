import { transaction } from './db.js';
import { CHARACTER_ORDERS_SCOPE, CORPORATION_ORDERS_SCOPE, STRUCTURE_MARKETS_SCOPE } from './sso.js';
import { isListed } from './inventory.js';
import { FIRST_STRUCTURE_ID } from './names.js';
import { createReader, noteRead } from './reads.js';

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
const STALE_MS = 60 * MINUTE;
// EVE allows 12,000 tokens in 15 minutes for region markets, 2 for each answer. The Jita prices need some of those too.
const WINDOW_MS = 15 * MINUTE;
const ITEMS_PER_WINDOW = 2400;
const AT_ONCE = 10;
// An order missing from its market this long after it was placed has sold out or was cancelled.
const SETTLED_MS = 10 * MINUTE;

const marks = (list) => list.map(() => '?').join();

const dropUnusedBooks = (db) => db.exec(`DELETE FROM market_books WHERE (location_id, type_id) NOT IN
  (SELECT data ->> '$.location_id', data ->> '$.type_id' FROM market_orders)`);

export function dropOrders(db, owner) {
  db.prepare('DELETE FROM market_orders WHERE owner = ?').run(owner);
  db.prepare('DELETE FROM order_reads WHERE owner = ?').run(owner);
  dropUnusedBooks(db);
}

/** Replaces an owner's open orders. */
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
    }
    noteRead(db, ORDERS, owner, !same);
  });
}

/** Saves every order for an item at one place. orders: null when EVE won't show that market, dueAt: when to read it again */
export function saveBook(db, locationId, typeId, orders, { at = Date.now(), dueAt = at + USUAL_WAIT_MS } = {}) {
  const book = orders?.map((o) => ({ id: o.order_id, buy: Boolean(o.is_buy_order), price: o.price, left: o.volume_remain, min: o.min_volume ?? 1 }));
  db.prepare('INSERT OR REPLACE INTO market_books VALUES (?, ?, ?, ?, ?)').run(locationId, typeId, at, book ? JSON.stringify(book) : null, dueAt);
}

/** Reads open market orders from EVE, then every other order for the same items at the same places. */
export function createOrderSync({ db, esi, accounts, names, log = console.log }) {
  const listDue = new Map(); // `${owner}/${character that reads it}` -> when EVE may have a newer list
  const asked = []; // when each item was asked for, for the last 15 minutes
  let pausedUntil = 0; // after a failure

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

  /** The items and places whose prices are due, the ones waiting longest first. */
  function dueBooks(userId) {
    const now = Date.now();
    const owners = userId === null ? null : [...accounts.userCharacters(userId).map((c) => `char:${c.id}`),
      ...accounts.visibleCorporations(userId).map((c) => `corp:${c.id}`)];
    return db.prepare(`SELECT data ->> '$.location_id' AS location, data ->> '$.type_id' AS type, data ->> '$.region_id' AS region,
        json_group_array(DISTINCT owner) AS owners, coalesce(due_at, 0) AS dueAt
      FROM market_orders LEFT JOIN market_books ON location_id = data ->> '$.location_id' AND type_id = data ->> '$.type_id'
      ${owners ? `WHERE owner IN (${marks(owners)})` : ''} GROUP BY location, type HAVING dueAt <= ? ORDER BY dueAt`).all(...owners ?? [], now)
      .map((b) => ({ ...b, owners: JSON.parse(b.owners) }));
  }

  /** Stations: EVE gives everyone the orders for one item in a whole region. */
  async function readStations(books) {
    while (asked[0] < Date.now() - WINDOW_MS) asked.shift();
    const queue = [...Map.groupBy(books, (b) => `${b.region}/${b.type}`).values()].slice(0, Math.max(0, ITEMS_PER_WINDOW - asked.length));
    let failed = null;
    const worker = async () => {
      while (queue.length && !failed) {
        const same = queue.shift();
        const [{ region, type }] = same;
        try {
          asked.push(Date.now());
          const { data, freshFor } = await esi.all(`/markets/${region}/orders?order_type=all&type_id=${type}`);
          for (const b of same) saveBook(db, b.location, type, data.filter((o) => o.location_id === b.location), { dueAt: nextRead(freshFor) });
        } catch (err) {
          failed = err;
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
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

  /** Asks only for what EVE may have something newer about, so this can run often. */
  return { async sync(userId = null) {
    // Someone who signs in again or asks for updates doesn't have to wait after an earlier refusal.
    if (userId !== null) for (const { id } of accounts.userCharacters(userId)) for (const key of listDue.keys()) if (key.endsWith(`/${id}`)) listDue.delete(key);
    await readLists(userId);
    if (pausedUntil > Date.now()) return;
    const books = dueBooks(userId);
    await readStations(books.filter((b) => b.location < FIRST_STRUCTURE_ID));
    for (const [location, there] of Map.groupBy(books.filter((b) => b.location >= FIRST_STRUCTURE_ID), (b) => b.location)) {
      await readStructure(location, there);
    }
  } };
}

/** Milliseconds until EVE may have newer prices for any of these owners' orders, or null without orders. */
export function untilNewPrices(db, owners, now) {
  const { due } = db.prepare(`SELECT min(coalesce(due_at, 0)) AS due FROM market_orders LEFT JOIN market_books
    ON location_id = data ->> '$.location_id' AND type_id = data ->> '$.type_id' WHERE owner IN (${marks(owners)})`).get(...owners);
  return due === null ? null : Math.max(0, due - now);
}

/**
 * How an order compares with the others for the same item at the same place.
 * order: { id, buy, price, left, min, issuedAt }, book: { read_at, orders } or undefined, mine: Set(ids of this person's own orders)
 * state: best, tied, beaten, gone (not on the market any more), pending (not compared yet) or hidden (EVE won't show this market)
 */
export function compareOrder(order, book, mine, now) {
  const nothing = { rival: null, ahead: 0, unitsAhead: 0, price: order.price, left: order.left };
  if (book && !book.orders) return { ...nothing, state: 'hidden' };
  const listed = book?.orders.find((o) => o.id === order.id);
  // Checked before the age of the prices, because an order that left never comes back.
  if (book && !listed && book.read_at > order.issuedAt + SETTLED_MS) return { ...nothing, state: 'gone' };
  if (!book || book.read_at < now - STALE_MS) return { ...nothing, state: 'pending' };
  // The market is up to 15 minutes fresher than EVE's list of someone's own orders.
  const { price, left } = listed ?? order;
  // An order that only takes large amounts doesn't compete for smaller sales.
  const rivals = book.orders.filter((o) => o.buy === order.buy && !mine.has(o.id) && (!o.buy || o.min <= Math.max(1, order.min)));
  const better = rivals.filter((o) => order.buy ? o.price > price : o.price < price);
  const rival = rivals.length ? rivals.reduce((best, o) => (order.buy ? o.price > best : o.price < best) ? o.price : best, rivals[0].price) : null;
  return { state: better.length ? 'beaten' : rival === price ? 'tied' : 'best', rival, ahead: better.length,
    unitsAhead: better.reduce((sum, o) => sum + o.left, 0), price, left };
}

/**
 * Of several orders for one item at one place, only the one with the best price is listed, whether or not others beat it.
 * The sell orders and the buy orders each count on their own. Orders that can't be compared all stay. also: { orders, isk } is what the order that stays stands for besides itself
 */
export function leaveOutCovered(orders) {
  const groups = Map.groupBy(orders, (o) => `${o.locationId}/${o.typeId}/${o.buy}`);
  return [...groups.values()].flatMap((same) => {
    const [first, ...others] = [...same].sort((a, b) => (a.buy ? b.price - a.price : a.price - b.price) || a.issuedAt - b.issuedAt);
    if (!['best', 'tied', 'beaten'].includes(first.state)) return same;
    return [{ ...first, also: { orders: others.length, isk: others.reduce((sum, o) => sum + o.left * o.price, 0) } }];
  });
}

/**
 * The open orders of these owners, each compared with the others at the same place.
 * visible: every owner this person can see. Their orders don't compete with each other.
 */
export function openOrders(db, owners, visible, now) {
  const mine = new Set(db.prepare(`SELECT order_id FROM market_orders WHERE owner IN (${marks(visible)})`).all(...visible).map((r) => r.order_id));
  const readBook = db.prepare('SELECT read_at, orders FROM market_books WHERE location_id = ? AND type_id = ?');
  const books = new Map();
  const bookOf = (location, type) => {
    const key = `${location}/${type}`;
    if (!books.has(key)) {
      const row = readBook.get(location, type);
      books.set(key, row && { read_at: row.read_at, orders: JSON.parse(row.orders) });
    }
    return books.get(key);
  };
  const rows = db.prepare(`SELECT * FROM market_orders WHERE owner IN (${marks(owners)}) ORDER BY owner`).all(...owners);
  // An order placed for a corporation can be in the lists of both, and is the corporation's.
  return [...new Map(rows.map((r) => [r.order_id, r])).values()].map((r) => {
    const o = JSON.parse(r.data);
    const issuedAt = Date.parse(o.issued);
    const order = { id: o.order_id, owner: r.owner, typeId: o.type_id, buy: Boolean(o.is_buy_order), forCorporation: Boolean(o.is_corporation),
      issuerId: o.issued_by ?? null, price: o.price, left: o.volume_remain, total: o.volume_total, min: o.min_volume ?? 1, range: o.range,
      locationId: o.location_id, issuedAt, expiresAt: issuedAt + o.duration * 86_400_000 };
    return { ...order, ...compareOrder(order, bookOf(o.location_id, o.type_id), mine, now) };
  }).filter((o) => o.expiresAt > now && o.state !== 'gone'); // EVE can go on listing those for 20 minutes
}

/** The same, without the ones that another of these orders already covers. */
export const comparedOrders = (db, owners, visible, now) => leaveOutCovered(openOrders(db, owners, visible, now));

/** What the page lists, with names. */
export function orderRows(db, { types, systems }, owners, visible, now) {
  const placeName = db.prepare('SELECT name FROM locations WHERE id = ?');
  const personName = db.prepare('SELECT name FROM character_names WHERE id = ?');
  return comparedOrders(db, owners, visible, now).map(({ locationId, issuerId, ...o }) => {
    const type = types.get(o.typeId);
    return { ...o, locationId, name: type?.name ?? `Type ${o.typeId}`, group: type?.group ?? null, hasPage: isListed(type), blueprint: type?.categoryId === 9,
      location: placeName.get(locationId)?.name ?? systems.get(locationId)?.name ?? null, issuer: issuerId && (personName.get(issuerId)?.name ?? null) };
  });
}
