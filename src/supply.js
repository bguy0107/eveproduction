import { STRAY_ASK_FACTOR } from './history.js';

/*
 * What is for sale at a station at each price, to tell what a whole amount costs instead of only the first few units.
 */

/** Saves a station's sell orders from an order book made with { steps: true }. Goes inside the transaction that saves its prices, so the two always match. */
export function saveSellOrders(db, stationId, book) {
  db.prepare('DELETE FROM sell_orders WHERE station_id = ?').run(stationId);
  const add = db.prepare('INSERT INTO sell_orders VALUES (?, ?, ?)');
  for (const [typeId, { asks }] of book) {
    if (!asks?.length) continue;
    const steps = [];
    for (const [price, units] of asks.sort((a, b) => a[0] - b[0])) {
      if (steps.at(-2) === price) steps[steps.length - 1] += units;
      else steps.push(price, units);
    }
    add.run(stationId, typeId, JSON.stringify(steps));
  }
}

/**
 * @param rows     Map(type -> [price, units, price, units, …], cheapest first, or that as JSON), which is only read once someone asks
 * @param averages Map(type -> average price across EVE). Orders for more than STRAY_ASK_FACTOR times that are left out, because nobody
 *                 would buy from them to complete a list. The cheapest price always stays.
 */
export function createSupply(rows, averages = new Map()) {
  const read = new Map();
  function stepsOf(typeId) {
    if (read.has(typeId)) return read.get(typeId);
    const row = rows.get(typeId), flat = typeof row === 'string' ? JSON.parse(row) : row ?? [];
    const most = (averages.get(typeId) || Infinity) * STRAY_ASK_FACTOR;
    const steps = [];
    let upTo = 0, cost = 0;
    for (let i = 0; i < flat.length; i += 2) {
      const price = flat[i], units = flat[i + 1];
      if (i && price > most) break;
      steps.push({ price, units, upTo: upTo += units, cost: cost += price * units });
    }
    const found = steps.length ? steps : null;
    read.set(typeId, found);
    return found;
  }
  return {
    /** What is for sale: [{ price, units }], cheapest first. Null when no orders are known. */
    steps: (typeId) => stepsOf(typeId)?.map(({ price, units }) => ({ price, units })) ?? null,
    /** What this many cost, how many of them there are, and the dearest price it takes: { total, filled, last }. Null when no orders are known. */
    fill(typeId, units) {
      const steps = stepsOf(typeId);
      if (!steps) return null;
      let low = 0, high = steps.length - 1;
      if (units > steps[high].upTo) return { total: steps[high].cost, filled: steps[high].upTo, last: steps[high].price };
      while (low < high) {
        const middle = (low + high) >> 1;
        if (steps[middle].upTo >= units) high = middle; else low = middle + 1;
      }
      const before = steps[low - 1];
      return { total: (before?.cost ?? 0) + (units - (before?.upTo ?? 0)) * steps[low].price, filled: units, last: steps[low].price };
    },
  };
}

/** What is for sale at a station */
export const sellSupply = (db, stationId, averages) =>
  createSupply(new Map(db.prepare('SELECT type_id, steps FROM sell_orders WHERE station_id = ?').all(stationId).map((r) => [r.type_id, r.steps])), averages);
