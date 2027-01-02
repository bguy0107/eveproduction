/*
 * Buy orders have a range: someone can sell to them from a station a few jumps away. Those placed close by compete with the ones at the station itself.
 * EVE never lets an order reach into another region. Sell orders have no range.
 */

/** Tells which buy orders from EVE reach the stations of a system from elsewhere, among those placed in that system or one jump away. */
export function reaching(db, systemId) {
  const near = new Set(db.prepare('SELECT to_id FROM stargates WHERE from_id = ?').all(systemId ?? null).map((r) => r.to_id));
  return ({ is_buy_order: buy, system_id: from, range }) => {
    const jumps = !buy || !from ? null : from === systemId ? 0 : near.has(from) ? 1 : null;
    if (jumps === null) return false;
    return range === 'region' || (range === 'solarsystem' ? jumps === 0 : Number(range) >= jumps); // or "station", which isn't a number
  };
}

/** Saves the best buy orders from nearby that beat the ones at a station, from a book of createOrderBook(). Goes inside the transaction that saves its prices, so the two always match. */
export function saveNearBuys(db, stationId, book, near = new Map()) {
  db.prepare('DELETE FROM near_buys WHERE station_id = ?').run(stationId);
  const add = db.prepare('INSERT INTO near_buys VALUES (?, ?, ?)');
  for (const [typeId, price] of near) if (book.has(typeId) && price > (book.get(typeId).buy ?? 0)) add.run(stationId, typeId, price);
}

/** The best prices at a station, type -> { buy, sell }, with the buy orders that reach it from nearby */
export function withNearBuys(db, stationId, prices) {
  const all = new Map(prices);
  for (const { type_id: id, price } of db.prepare('SELECT type_id, price FROM near_buys WHERE station_id = ?').all(stationId)) {
    if (all.has(id)) all.set(id, { ...all.get(id), buy: Math.max(all.get(id).buy ?? 0, price) });
  }
  return all;
}
