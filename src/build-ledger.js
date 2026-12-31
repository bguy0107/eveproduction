import { DAY } from './totals.js';
import { JITA } from './stations.js';

/**
 * What finished builds really cost and earned. EVE doesn't say which materials went into which job, so units are taken in
 * the order they came in: each job uses up the oldest materials on record, and each sale sells the oldest unit.
 */

// Builds are listed, and purchases used, for this long.
export const BUILD_DAYS = 365;
// How old a Jita price may be to stand in for the one on the day a job started
const PRICE_DAYS = 7;
const FIRST_STRUCTURE = 1_000_000_000_000;
const BLUEPRINT_CATEGORY = 9;
const COPYING = 5, INVENTION = 8;
const MAKES = [1, 9, 11]; // manufacturing, and the two numbers of reactions

/** Copies count by the run, apart from the originals that are traded under the same type. */
const copyOf = (blueprintId) => `copy/${blueprintId}`;

// What happens first when things have the same time: a job can use what was bought or finished at that moment.
const ORDER = { buy: 0, finish: 1, start: 2, sell: 3 };

/**
 * events, in any order:
 *  { kind: 'buy' | 'sell', key, at, quantity, price }, price being what one cost or brought in after fees
 *  { kind: 'job', id, at, finishedAt, uses: [{ key, quantity, fallback }], fee, feeKnown, makes: { key, quantity }, pool }
 * fallback is what one costs when it isn't on record, or null when nobody knows. finishedAt is empty for jobs that still run: they
 * only use things up. pool: when the job makes nothing, as a failed invention, the next one that makes the same pays for it.
 * Gives Map(job id -> { cost, recorded, each, uses, sold, used, received }) for the finished jobs. cost is null when a
 * price is missing, and recorded is the part of it that comes from purchases, fees and earlier jobs on record.
 */
export function matchBuilds(events) {
  const steps = events.flatMap((e) => e.kind !== 'job' ? [{ step: e.kind, at: e.at, e }]
    : [{ step: 'start', at: e.at, e }, ...(e.finishedAt ? [{ step: 'finish', at: Math.max(e.at, e.finishedAt), e }] : [])])
    .sort((a, b) => a.at - b.at || ORDER[a.step] - ORDER[b.step]);
  const stock = new Map(); // key -> { lots, next }, oldest first
  const jobs = new Map(), failed = new Map();
  const add = (key, lot) => {
    if (!stock.has(key)) stock.set(key, { lots: [], next: 0 });
    stock.get(key).lots.push(lot);
  };
  /** Takes units out of the oldest lots, and says how many there weren't. */
  const take = (key, quantity, each) => {
    const held = stock.get(key);
    let left = quantity;
    while (left > 0 && held && held.next < held.lots.length) {
      const lot = held.lots[held.next], units = Math.min(left, lot.left);
      each(lot, units);
      lot.left -= units;
      left -= units;
      if (!lot.left) held.next++;
    }
    return left;
  };
  const plus = (a, b) => a === null || b === null ? null : a + b;

  for (const { step, e } of steps) {
    if (step === 'buy') add(e.key, { left: e.quantity, each: e.price, recorded: e.price, job: null });
    else if (step === 'sell') {
      take(e.key, e.quantity, ({ job }, units) => {
        if (!job) return;
        job.sold += units;
        job.received += units * e.price;
      });
    } else if (step === 'start') {
      const job = { cost: e.fee, recorded: e.feeKnown ? e.fee : 0, uses: [], sold: 0, used: 0, received: 0 };
      for (const { key, quantity, fallback } of e.uses) {
        const use = { key, quantity, found: 0, cost: 0, recorded: 0 };
        const missing = take(key, quantity, (lot, units) => {
          use.found += units;
          use.cost = plus(use.cost, lot.each === null ? null : lot.each * units);
          use.recorded += lot.recorded * units;
          if (lot.job) lot.job.used += units;
        });
        if (missing > 0) use.cost = plus(use.cost, fallback === null ? null : fallback * missing);
        job.uses.push(use);
        job.cost = plus(job.cost, use.cost);
        job.recorded += use.recorded;
      }
      jobs.set(e.id, job);
    } else {
      const job = jobs.get(e.id), { key, quantity } = e.makes;
      job.done = true;
      let { cost, recorded } = job;
      if (e.pool) {
        const before = failed.get(key) ?? { cost: 0, recorded: 0 };
        cost = plus(cost, before.cost);
        recorded += before.recorded;
        if (quantity) failed.delete(key); else failed.set(key, { cost, recorded });
      }
      job.each = !quantity || cost === null ? null : cost / quantity;
      if (quantity) add(key, { left: quantity, each: job.each, recorded: recorded / quantity, job });
    }
  }
  for (const [id, job] of jobs) if (!job.done) jobs.delete(id);
  return jobs;
}

/** The Jita prices of past days: (type, moment) -> what one cost to buy then, or null when that isn't on record. */
function pastPrices(db, side) {
  const find = db.prepare(`SELECT ${side === 'buy' ? 'buy' : 'sell'} AS price FROM station_days WHERE station_id = ${JITA.id} AND type_id = ? AND day BETWEEN ? AND ? ORDER BY day DESC LIMIT 1`);
  const known = new Map();
  return (typeId, at) => {
    const day = Math.floor(at / DAY), key = `${typeId}/${day}`;
    if (!known.has(key)) known.set(key, find.get(typeId, day - PRICE_DAYS, day)?.price ?? null);
    return known.get(key);
  };
}

/**
 * The finished builds of these owners, newest first. What they bought, built and sold counts together, because materials are often
 * bought by one of them and used by another.
 * calculator: with this person's settings, for how much material a job takes, and for what isn't on record
 * stationCalculator: the same without a structure or rigs, for jobs in stations
 * owned: Map(blueprint type -> the best one they have), for jobs whose own blueprint isn't on record
 */
export function realBuilds(db, data, owners, now, { market, settings, calculator, stationCalculator, owned }) {
  const { recipes, inventions, types } = data;
  const marks = owners.map(() => '?').join(), from = now - BUILD_DAYS * DAY;
  // A purchase with an own buy order takes the broker fee too, and a sale to someone else's doesn't.
  const buyFee = settings.materialPrice === 'buy' ? settings.brokerFee : 0;
  const sellFee = settings.salesTax + (settings.productPrice === 'sell' ? settings.brokerFee : 0);
  const priceThen = pastPrices(db, settings.materialPrice);
  const fallbackFor = (typeId, at) => {
    const then = priceThen(typeId, at);
    return then !== null ? then * (1 + buyFee / 100) : calculator.materialPrice(typeId) ?? market.averages.get(typeId) ?? null;
  };

  // What a character traded for its corporation is in the corporation's own list.
  const trades = db.prepare(`SELECT type_id AS key, at, iif(buy, 'buy', 'sell') AS kind, quantity, unit_price AS price FROM wallet_transactions
    WHERE owner IN (${marks}) AND coalesce(personal, 1) = 1 AND at > ? ORDER BY id`).all(...owners, from)
    .map((t) => ({ ...t, price: t.price * (t.kind === 'buy' ? 1 + buyFee / 100 : 1 - sellFee / 100) }));

  // Should EVE list a job under both its character and corporation, it is the corporation's, which comes last.
  const once = (rows) => [...new Map(rows.map((j) => [j.id, j])).values()];
  const finished = once(db.prepare(`SELECT owner, job_id AS id, activity_id AS activity, blueprint_type_id AS blueprintId, product_type_id AS productId, runs,
      successful_runs AS successes, licensed_runs AS copyRuns, cost AS fee, location_id AS location, started_at AS at, finished_at AS finishedAt,
      coalesce(finished_jobs.me, known_blueprints.me) AS me, original FROM finished_jobs LEFT JOIN known_blueprints ON item_id = blueprint_id
    WHERE owner IN (${marks}) AND finished_at > ? ORDER BY owner`).all(...owners, from));
  const done = new Set(finished.map((j) => j.id));
  // Jobs that still run have used their materials up already.
  const running = once(db.prepare(`SELECT owner, job_id AS id, activity_id AS activity, blueprint_type_id AS blueprintId, product_type_id AS productId, runs,
      location_id AS location, starts_at AS at FROM jobs WHERE owner IN (${marks}) ORDER BY owner`).all(...owners)).filter((j) => !done.has(j.id));

  const builds = new Map(); // job -> what is known about it besides the figures
  const events = [...trades];
  for (const j of [...finished, ...running]) {
    const job = { kind: 'job', id: j.id, at: j.at, finishedAt: j.finishedAt ?? null };
    const fee = (estimate) => ({ fee: j.fee ?? estimate, feeKnown: (j.fee ?? null) !== null });
    if (MAKES.includes(j.activity)) {
      const recipe = recipes.get(j.blueprintId);
      if (!recipe || (j.productId ?? recipe.productId) !== recipe.productId) continue;
      const own = owned.get(j.blueprintId);
      const calc = recipe.kind === 'manufacturing' && j.location < FIRST_STRUCTURE ? stationCalculator : calculator;
      const meKnown = recipe.kind === 'reaction' || (j.me ?? null) !== null;
      const me = j.me ?? calc.evaluateWith(recipe, own, j.runs).me;
      const { materials, jobFee } = calc.evaluateWith(recipe, { me, ready: true }, j.runs);
      const uses = materials.map((m) => ({ key: m.typeId, quantity: m.quantity, fallback: fallbackFor(m.typeId, j.at) }));
      const original = recipe.kind === 'reaction' || ((j.original ?? null) === null ? Boolean(own?.original) : j.original === 1);
      // The runs of a copy cost what inventing or copying it did, or else what getting one costs now.
      if (!original) uses.push({ key: copyOf(j.blueprintId), quantity: j.runs, fallback: calculator.evaluateWith(recipe, null, j.runs).blueprint.perRun });
      const units = j.runs * recipe.productQuantity;
      events.push({ ...job, ...fee(jobFee), uses, makes: { key: recipe.productId, quantity: units } });
      if (j.finishedAt) builds.set(j.id, { owner: j.owner, typeId: recipe.productId, kind: recipe.kind, runs: j.runs, units, me: recipe.kind === 'reaction' ? null : me, meKnown, startedAt: j.at, finishedAt: j.finishedAt, ...fee(jobFee) });
    } else if (j.activity === INVENTION) {
      const way = inventions.get(j.productId)?.find((o) => o.sourceId === j.blueprintId);
      if (!way || !recipes.has(j.productId)) continue;
      const uses = way.materials.map((m) => ({ key: m.typeID, quantity: m.quantity * j.runs, fallback: fallbackFor(m.typeID, j.at) }));
      // Tech III is invented from relics, which are items.
      uses.push(types.get(way.sourceId)?.categoryId === BLUEPRINT_CATEGORY
        ? { key: copyOf(way.sourceId), quantity: j.runs, fallback: calculator.copyingFee(way.sourceId) }
        : { key: way.sourceId, quantity: j.runs, fallback: fallbackFor(way.sourceId, j.at) });
      events.push({ ...job, ...fee(calculator.inventionFee(j.productId) * j.runs), uses, pool: true, makes: { key: copyOf(j.productId), quantity: (j.successes ?? 0) * way.runs } });
    } else if (j.activity === COPYING && j.copyRuns && j.fee !== null && j.finishedAt) {
      events.push({ ...job, ...fee(0), uses: [], makes: { key: copyOf(j.blueprintId), quantity: j.runs * j.copyRuns } });
    }
  }

  const matched = matchBuilds(events);
  const rows = [...builds].map(([id, build]) => {
    const { cost, recorded, each, uses, sold, used, received } = matched.get(id);
    const spent = each === null ? null : each * sold;
    const profit = !sold || spent === null ? null : received - spent;
    return { id, ...build, cost, each, recordedPct: cost > 0 ? recorded / cost * 100 : null, sold, used, received, profit, margin: profit !== null && spent > 0 ? profit / spent * 100 : null,
      uses: uses.map(({ key, quantity, found, cost: paid }) => {
        const copy = typeof key === 'string';
        return { typeId: copy ? Number(key.slice(5)) : key, copy, quantity, found, cost: paid };
      }) };
  }).sort((a, b) => b.finishedAt - a.finishedAt);
  const first = db.prepare(`SELECT min(at) AS at FROM wallet_transactions WHERE owner IN (${marks})`).get(...owners).at;
  return { rows, since: first, buyFee, sellFee };
}
