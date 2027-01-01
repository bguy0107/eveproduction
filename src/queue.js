import { DECRYPTORS, INVENTED_ME } from './invention.js';
import { samePrints } from './inventory.js';
import { noteTick } from './step-jobs.js';

const SHIP_CATEGORY = 6;
const BLUEPRINT_CATEGORY = 9;
export const MAX_RUNS = 10_000;

/** A change to the queue that can't be made, with a reason for the person who asked. */
export class QueueError extends Error {}

const parsed = ({ choices, done, ticked, ...job }) => ({ ...job, ticked: JSON.parse(ticked), location: job.location || null, react_location: job.react_location || null, invent_location: job.invent_location || null, refine_location: job.refine_location || null, choices: JSON.parse(choices), done: JSON.parse(done) });
export const queuedJobs = (db, userId) => db.prepare('SELECT * FROM build_queue WHERE user_id = ? ORDER BY id').all(userId).map(parsed);

/** Someone ticked the last step, so the job needs nothing any more. */
const isFinished = (job) => job.done.includes('build');
const hasBought = (job) => job.done.includes('buy');
export const unfinishedJobs = (db, userId) => queuedJobs(db, userId).filter((j) => !isFinished(j)).length;

/**
 * The best of these blueprints that isn't in the queue yet: an original, or else the copy with the highest ME and then the most runs.
 * only: { original, me } when just those will do. Undefined when there is none.
 */
export function bestToQueue(db, userId, blueprints, blueprintId, only = {}) {
  const taken = new Set(queuedJobs(db, userId).filter((j) => !isFinished(j)).map((j) => j.item_id));
  const mine = blueprints.filter((b) => b.type_id === blueprintId && (only.original === undefined || (b.runs === -1) === only.original) && (only.me === undefined || b.me === only.me));
  if (!mine.length) throw new QueueError('You can’t see this blueprint, or it is gone.');
  // An original can be used again and again.
  const free = mine.filter((b) => b.runs === -1 || !taken.has(b.item_id));
  if (!free.length) throw new QueueError('Every one of these copies is in the build queue already.');
  return free.sort((a, b) => (b.runs === -1) - (a.runs === -1) || b.me - a.me || b.runs - a.runs || b.te - a.te)[0].item_id;
}

/** Tells how many unfinished jobs there are with one of these blueprints, or for a blueprint someone still has to get. */
export function queuedCounter(db, userId, blueprints) {
  const jobs = Map.groupBy(queuedJobs(db, userId).filter((j) => !isFinished(j)), (j) => j.blueprint_id);
  const prints = new Map(blueprints.map((b) => [b.item_id, b]));
  return {
    of: (blueprintId, only = {}) => (jobs.get(blueprintId) ?? []).filter((j) => {
      const b = prints.get(j.item_id);
      return b && (only.original === undefined || (b.runs === -1) === only.original) && (only.me === undefined || b.me === only.me);
    }).length,
    toGet: (blueprintId) => jobs.get(blueprintId)?.length ?? 0,
  };
}

/**
 * Adds a job for one of these blueprints. itemId: a blueprint they have. A job uses up a copy, so of the same copies in
 * the same place, the one with the most runs that isn't queued yet is taken. blueprintId: one they still have to get.
 * The job starts with the places from Settings, or is built where the blueprint is without one there. They can fill in others.
 * @param places Map(location -> name) of the places they have something
 * @param defaults from defaultPlaces()
 * The settings are those of the default setup, which the job gets.
 */
export function addToQueue(db, data, userId, blueprints, { itemId, blueprintId }, { settings, places, defaults, now }) {
  let print = null;
  if (itemId !== undefined) {
    const asked = blueprints.find((b) => b.item_id === itemId);
    if (!asked) throw new QueueError('You can’t see this blueprint, or it is gone.');
    const taken = new Set(queuedJobs(db, userId).filter((j) => !isFinished(j)).map((j) => j.item_id));
    print = asked.runs === -1 ? asked : blueprints.filter((b) => samePrints(b) === samePrints(asked) && !taken.has(b.item_id))
      .sort((a, b) => b.runs - a.runs)[0];
    if (!print) throw new QueueError('Every one of these copies is in the build queue already.');
  }
  const id = print?.type_id ?? blueprintId;
  const recipe = data.recipes.get(id);
  if (!recipe) throw new QueueError('Nothing can be built with this blueprint.');
  const invented = data.inventions.get(id);
  const copyRuns = print && print.runs !== -1 ? print.runs : null;
  // What one invented copy makes, or the job size from the settings
  const runs = copyRuns ?? (print || !invented ? Math.min(settings.runs, recipe.maxRuns || Infinity) : Math.max(...invented.map((o) => o.runs)));
  // It goes along when the rest of the queue uses ore, so the box for the whole queue stays ticked.
  const others = queuedJobs(db, userId).filter((j) => !isFinished(j));
  // A new job leaves what is in the hangars alone until they tick the box. The column's own default is only for jobs from before there was one.
  db.prepare('INSERT INTO build_queue (user_id, blueprint_id, item_id, me, te, copy_runs, runs, location, react_location, added_at, use_stock, use_ore, setup, invent_location, refine_location) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)')
    .run(userId, id, print?.item_id ?? null, print?.me ?? null, print?.te ?? null, copyRuns, runs, (recipe.kind === 'reaction' ? defaults.react : defaults.build) ?? places.get(print?.location) ?? null, defaults.react, now, others.length && others.every((j) => j.use_ore) ? 1 : 0, settings.defaultSetup, recipe.kind === 'reaction' ? null : defaults.invent, defaults.refine);
  return { name: data.types.get(recipe.productId).name, runs };
}

const MAX_PLACE = 200;
export const NOWHERE = -1, NOWHERE_TO_REACT = -2, NOWHERE_TO_INVENT = -3; // stand for places where someone has nothing
export const plain = (name) => name.trim().toLowerCase();

/**
 * The full name of the place someone means, when what they typed is part of the name of one place they have something. A place
 * where they have nothing yet is kept as they typed it.
 */
export function placeNamed(typed, places) {
  if (typeof typed !== 'string' || typed.length > MAX_PLACE) throw new QueueError('That isn’t the name of a place.');
  const asked = plain(typed), names = [...places.values()];
  if (!asked) return null;
  const same = names.find((n) => plain(n) === asked);
  if (same) return same;
  const partly = names.filter((n) => plain(n).includes(asked));
  if (partly.length > 1) throw new QueueError(`You have things at ${partly.length} places with “${typed.trim()}” in the name. Fill in more of it, or pick one from the list.`);
  return partly[0] ?? typed.trim();
}

const MOST_SHIPPING = 1e12;

/** An amount of ISK as people type it: 25000000, 25,000,000, 25m or 1.5b. Empty is nothing. */
export function iskTyped(typed) {
  const text = typeof typed === 'string' ? typed.toLowerCase().replace(/isk|\s/g, '') : null;
  if (text === '') return 0;
  const [, digits, unit] = /^((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)([kmb]?)$/.exec(text ?? '') ?? [];
  if (!digits) throw new QueueError('Fill in the shipping cost as an amount of ISK, like 25,000,000 or 25m.');
  const amount = Math.round(Number(digits.replaceAll(',', '')) * { '': 1, k: 1e3, m: 1e6, b: 1e9 }[unit]);
  if (amount > MOST_SHIPPING) throw new QueueError('The shipping cost can’t be more than 1,000b ISK.');
  return amount;
}

/** shipping: what shipping for the whole job costs, as typed. location: the place to build at, as typed, or empty for anywhere. reactLocation: the same for its reactions, or empty for where it is built. inventLocation: for inventing and copying its blueprint. refineLocation: where its ore is reprocessed. useStock: whether it uses what is in the hangars. runs: how many to build. part and choice: whether to 'build' or 'buy' a part, or null for what is best. step and isDone: ticks a step. useOre: whether it buys compressed ore when that is cheaper than minerals. oreSaved: what that saves, for when its materials are ticked as bought. */
export function changeJob(db, userId, id, places, { shipping, location, reactLocation, inventLocation, refineLocation, useStock, useOre, oreSaved = null, runs, part, choice, step, isDone }) {
  const job = queuedJobs(db, userId).find((j) => j.id === id);
  if (!job) throw new QueueError('This job is no longer in the queue.');
  if (runs !== undefined) {
    const most = job.copy_runs ?? MAX_RUNS;
    if (!Number.isInteger(runs) || runs < 1 || runs > most) throw new QueueError(`Runs must be a whole number from 1 to ${most}.`);
    job.runs = runs;
  }
  if (shipping !== undefined) job.shipping = iskTyped(shipping);
  if (location !== undefined) job.location = placeNamed(location, places);
  if (reactLocation !== undefined) job.react_location = placeNamed(reactLocation, places);
  if (inventLocation !== undefined) job.invent_location = placeNamed(inventLocation, places);
  if (refineLocation !== undefined) job.refine_location = placeNamed(refineLocation, places);
  if (useStock !== undefined) job.use_stock = useStock ? 1 : 0;
  if (useOre !== undefined) {
    if (hasBought(job)) throw new QueueError('The materials for this job are ticked as bought. Untick that step first.');
    job.use_ore = useOre ? 1 : 0;
  }
  if (part !== undefined) {
    if (!Number.isInteger(part) || ![null, 'build', 'buy'].includes(choice)) throw new QueueError('That choice isn’t possible.');
    if (choice) job.choices[part] = choice; else delete job.choices[part];
  }
  if (step !== undefined) {
    if (!/^(blueprint|buy|reprocess|build|make\/\d+|move\/(build|react))$/.test(step)) throw new QueueError('There is no such step.');
    job.done = job.done.filter((s) => s !== step);
    if (isDone) job.done.push(step);
    job.ticked = noteTick(job.ticked, step, isDone);
    if (step === 'buy') {
      job.ore_saved = isDone && job.use_ore ? oreSaved : null;
      if (!isDone) job.done = job.done.filter((s) => s !== 'reprocess'); // there is other ore to buy now
    }
  }
  // Emptied by hand, so Settings doesn't fill it in again
  if (location !== undefined) db.prepare('UPDATE build_queue SET location = ? WHERE id = ?').run(job.location ?? '', id);
  if (reactLocation !== undefined) db.prepare('UPDATE build_queue SET react_location = ? WHERE id = ?').run(job.react_location ?? '', id);
  if (inventLocation !== undefined) db.prepare('UPDATE build_queue SET invent_location = ? WHERE id = ?').run(job.invent_location ?? '', id);
  if (refineLocation !== undefined) db.prepare('UPDATE build_queue SET refine_location = ? WHERE id = ?').run(job.refine_location ?? '', id);
  db.prepare('UPDATE build_queue SET shipping = ?, use_stock = ?, use_ore = ?, ore_saved = ?, runs = ?, choices = ?, done = ?, ticked = ? WHERE id = ?').run(job.shipping, job.use_stock, job.use_ore, job.ore_saved, job.runs, JSON.stringify(job.choices), JSON.stringify(job.done), JSON.stringify(job.ticked), id);
}

/** Turns compressed ore on or off for every job, whatever each was set to, except those whose materials are bought or that are finished. */
export function useOreInAll(db, userId, on) {
  const change = db.prepare('UPDATE build_queue SET use_ore = ? WHERE id = ?');
  for (const j of queuedJobs(db, userId)) if (!isFinished(j) && !hasBought(j)) change.run(on ? 1 : 0, j.id);
}

/** Moves a job to another industry setup, and to the places of that one. defaults: those, from defaultPlaces(). printAt: where its blueprint is, for a setup without a place to build */
export function changeJobSetup(db, data, userId, id, setup, defaults, printAt) {
  const job = queuedJobs(db, userId).find((j) => j.id === id);
  if (!job) throw new QueueError('This job is no longer in the queue.');
  const isReaction = data.recipes.get(job.blueprint_id)?.kind === 'reaction';
  db.prepare('UPDATE build_queue SET setup = ?, location = ?, react_location = ?, invent_location = ?, refine_location = ? WHERE id = ?')
    .run(setup, (isReaction ? defaults.react : defaults.build) ?? printAt(job.item_id) ?? null, defaults.react, isReaction ? null : defaults.invent, defaults.refine, id);
}

export const removeJob = (db, userId, id) => db.prepare('DELETE FROM build_queue WHERE user_id = ? AND id = ?').run(userId, id);

/**
 * What someone has, by place: Map(type -> Map(location -> units)).
 */
export function createStock() {
  const units = new Map();
  return {
    /** How many there are at a place, or anywhere */
    count(typeId, at) {
      const places = units.get(typeId);
      return !places ? 0 : at !== undefined ? places.get(at) ?? 0 : [...places.values()].reduce((sum, n) => sum + n, 0);
    },
    add(typeId, location, quantity) {
      if (!units.has(typeId)) units.set(typeId, new Map());
      const places = units.get(typeId);
      places.set(location, (places.get(location) ?? 0) + quantity);
    },
    /**
     * Takes up to this many out, so nothing counts them again. at: only from that place, or undefined for anywhere. Returns how
     * many there were, and where there are more, the most first.
     */
    take(typeId, needed, at) {
      const places = units.get(typeId) ?? new Map();
      let held = 0;
      for (const [location, here] of places) {
        if (at !== undefined && location !== at) continue;
        const taken = Math.min(here, needed - held);
        places.set(location, here - taken);
        held += taken;
      }
      return { held, elsewhere: at === undefined ? [] : this.left(typeId).filter((e) => e.location !== at) };
    },
    /** Where there are any, the most first */
    left: (typeId) => [...units.get(typeId) ?? []].filter(([, n]) => n > 0).map(([location, n]) => ({ location, units: n })).sort((a, b) => b.units - a.units),
  };
}

/** The blueprints to make parts with: the best original, or else all copies together, at the lowest ME among them. */
export function usablePrints(blueprints) {
  const prints = new Map();
  for (const b of blueprints) {
    const p = prints.get(b.type_id) ?? { original: null, copyRuns: 0, me: Infinity, te: Infinity, places: new Set() };
    p.places.add(b.location);
    if (b.runs === -1) {
      if (!p.original || b.me > p.original.me) p.original = { me: b.me, te: b.te };
    } else {
      p.copyRuns += b.runs;
      p.me = Math.min(p.me, b.me);
      p.te = Math.min(p.te, b.te);
    }
    prints.set(b.type_id, p);
  }
  return prints;
}

/** Everything that can go into an item, however deep, with each thing before what it is made of. */
function consumersFirst(data, productId) {
  const seen = new Set(), order = [];
  const visit = (typeId) => {
    if (seen.has(typeId)) return;
    seen.add(typeId);
    for (const m of data.recipeByProduct.get(typeId)?.materials ?? []) visit(m.typeID);
    order.push(typeId);
  };
  visit(productId);
  return order.reverse();
}

/** How many attempts it takes on average to invent enough for a job, and whether they have copies with enough runs for them. */
function inventing(data, { chance, runs: runsEach, sourceId }, runs, prints) {
  const copies = Math.ceil(runs / runsEach), attempts = Math.ceil(copies / chance);
  const fromCopy = data.types.get(sourceId)?.categoryId === BLUEPRINT_CATEGORY;
  return { copies, attempts, fromCopy, readyCopies: fromCopy && prints.get(sourceId)?.copyRuns >= attempts };
}

/** The same job without the cost of copying the Tech I blueprint, if they have enough copies of it. */
function withOwnCopies(data, calculator, recipe, runs, print, result, prints) {
  return !result.blueprint.unknown && inventing(data, result.blueprint, runs, prints).readyCopies
    ? calculator.evaluateWith(recipe, { ...print, copied: true }, runs) : result;
}

/** The cheapest way to invent a blueprint for a job of this size, over every source and decryptor. */
function bestInvention(data, calculator, recipe, runs, prints) {
  let best = null;
  for (const option of data.inventions.get(recipe.blueprintId)) {
    for (const decryptor of [null, ...DECRYPTORS]) {
      const me = INVENTED_ME + (decryptor?.me ?? 0);
      const print = { me, inventFrom: option.sourceId, decryptor };
      const result = withOwnCopies(data, calculator, recipe, runs, print, calculator.evaluateWith(recipe, print, runs), prints);
      if (result.blueprint.unknown) continue;
      const cost = result.materialTotal + result.blueprint.perRun * runs;
      if (!best || cost < best.cost) best = { cost, result, option, decryptor };
    }
  }
  return best;
}

const NO_PRICE = 1e15; // stands for the price of what nobody sells, so it is only bought when there is no other way
const BULK_RUNS = 1000;
const MAX_ROUNDS = 50;

/**
 * Works out one job: what to get, make and build, in order, and what that costs.
 *
 * Parts are made or bought so that the whole job costs the least. Only whole runs can be made, and what is left over from the
 * last one counts as a cost, because it isn't sure to be used or sold. Parts whose blueprint someone doesn't have are bought,
 * unless they choose otherwise.
 *
 * @param job    { print: { me, te } or null when they still have to get it, blueprintId, runs, choices, shipping, at, reactAt, reactPlace }. at is the place
 *               that has to have the materials, or undefined for anywhere. reactAt is where the reactions that make parts are run, when
 *               that is another place. What they take has to be there, and what goes between the two places is listed in moves.
 *               reactPlace: where they are run in any case, or undefined while that isn't known.
 * @param stock  from createStock(). What the job uses is taken out, so the next one can't count it again.
 * @param prints from usablePrints(). The runs of copies are taken out too.
 * @param buyReactions buys every part that comes from a reaction, whatever it costs or was chosen for it
 * @param optimal chooses as if they had every blueprint and none of the materials. What they have is still used.
 */
function planJob(data, calculator, job, stock, prints, { buyReactions, optimal }) {
  const recipe = data.recipes.get(job.blueprintId);
  const { runs, choices, at, reactAt } = job;
  // Amounts are kept for each side: [where it is built, where the reactions are run]. The second is only used when that is another place.
  const apart = reactAt !== undefined, sides = [at, reactAt];
  const sideOf = (kind) => apart && kind === 'reaction' ? 1 : 0;
  const sum = ([a, b]) => a + b;
  /** How much of what is wanted on each side is in the hangars. A part can also come from the side it is made on, which is moved. */
  function fromHangars(typeId, wanted, countOn) {
    const counts = [countOn(typeId, 0), apart ? countOn(typeId, 1) : 0];
    const here = [Math.min(wanted[0], counts[0]), Math.min(wanted[1], counts[1])], rest = [wanted[0] - here[0], wanted[1] - here[1]];
    const part = apart && data.recipeByProduct.get(typeId);
    if (!part) return { taken: here, moved: 0, rest };
    const from = sideOf(part.kind), to = 1 - from, moved = Math.min(rest[to], counts[from] - here[from]);
    here[from] += moved;
    rest[to] -= moved;
    return { taken: here, moved, rest };
  }
  const name = (id) => data.types.get(id)?.name ?? `Type ${id}`;
  /** m³ of what has to be bought, with ships packaged. Null when EVE's data doesn't tell. */
  const volume = (id, units) => {
    const each = data.types.get(id)?.volume ?? null;
    return !units ? 0 : each === null ? null : each * units;
  };
  /** What this many cost to buy, all of them together, or null without a price */
  const priceFor = (typeId, units) => { const each = calculator.materialPrice(typeId, units || 1); return each === null ? null : each * units; };
  const time = (r, n, te = 0) => r.time ? r.time * n * (1 - te / 100) : null;

  const printFor = (blueprintId, needed) => {
    const p = prints.get(blueprintId);
    if (p?.original) return { ...p.original, ready: true };
    return p?.copyRuns >= needed ? { me: p.me, te: p.te, ready: true } : null;
  };

  /** What it takes to make a part, or null if it can't be made. */
  function making(typeId, need) {
    const part = data.recipeByProduct.get(typeId);
    if (!part) return null;
    const partRuns = Math.ceil(need / part.productQuantity);
    const print = printFor(part.blueprintId, partRuns);
    let result = calculator.evaluateWith(part, print, partRuns);
    if (result.blueprint.source === 'invention' && !result.blueprint.unknown) {
      result = withOwnCopies(data, calculator, part, partRuns, { me: result.me, inventFrom: result.blueprint.sourceId }, result, prints);
    }
    return result.blueprint.source === 'none' ? null : { recipe: part, runs: partRuns, print, result };
  }

  /**
   * Decides which parts to make and which to buy, so that the whole job costs the least. Parts share what is made in whole runs, so
   * they can't be judged one by one: this starts from a few plans and changes one part or two at a time for as long as that helps.
   * values: what one of each part they have counts as, from unitCosts of a plan without them. Returns the cost of what goes into the job, and a row for each part that can be made:
   * { typeId, need, made, built, best, mustBuy, buy, make }. make: what making it adds to the job, which is less when
   * something it takes is made anyway.
   */
  function chooseParts(materials, { ignorePrints, ignoreStock, values = new Map() }) {
    const order = consumersFirst(data, recipe.productId).filter((id) => id !== recipe.productId);
    const known = new Map();
    const makingOf = (typeId, need) => {
      const part = data.recipeByProduct.get(typeId);
      if (!part) return null;
      const key = `${typeId}/${Math.ceil(need / part.productQuantity)}`;
      if (!known.has(key)) {
        const made = making(typeId, need);
        const { jobFee, blueprint: print } = made?.result ?? {};
        known.set(key, made && { ...made, fixed: jobFee + (print.unknown ? NO_PRICE : print.perRun * made.runs), units: made.runs * part.productQuantity });
      }
      return known.get(key);
    };
    const prices = new Map(), held = new Map();
    const priceOf = (typeId) => {
      if (!prices.has(typeId)) prices.set(typeId, calculator.materialPrice(typeId) ?? NO_PRICE);
      return prices.get(typeId);
    };
    /** What this many cost to buy. priceOf() is for one of them, so for more this can be a higher price each. */
    const buyAll = (typeId, units) => !units ? 0 : priceOf(typeId) === NO_PRICE ? units * NO_PRICE : priceFor(typeId, units);
    const heldOn = (typeId, side) => {
      const key = side ? -typeId : typeId;
      if (!held.has(key)) held.set(key, ignoreStock ? 0 : stock.count(typeId, sides[side]));
      return held.get(key);
    };
    const mustBuy = (made) => buyReactions && made.recipe.kind === 'reaction';
    const mayMake = (typeId, made) => Boolean(made.print) || ignorePrints || priceOf(typeId) === NO_PRICE;
    const fixed = (typeId, made) => mustBuy(made) ? 'buy' : choices[typeId];

    /** What everything costs when these parts are made. except: { typeId, as }, to make one part anyway or leave its own cost out. bought: gets how many of each thing are bought */
    function costOf(makes, except, rows, bought) {
      const wanted = new Map();
      const add = (id, n, side) => { if (!wanted.has(id)) wanted.set(id, [0, 0]); wanted.get(id)[side] += n; };
      for (const m of materials) if (m.typeId !== recipe.productId) add(m.typeId, m.quantity, 0);
      let cost = 0;
      for (const typeId of order) {
        const wants = wanted.get(typeId);
        if (!wants) continue;
        wanted.delete(typeId);
        const need = sum(fromHangars(typeId, wants, heldOn).rest), have = sum(wants) - need;
        // What they have counts at what it would cost to buy on top of the rest.
        if (have) cost += Math.min(buyAll(typeId, have + need) - buyAll(typeId, need), have * (values.get(typeId) ?? Infinity));
        const made = need ? makingOf(typeId, need) : null;
        const special = except?.typeId === typeId ? except.as : null;
        const built = made && (special ? special === 'build' : (fixed(typeId, made) ?? (makes.has(typeId) && mayMake(typeId, made) ? 'build' : 'buy')) === 'build');
        if (made) rows?.set(typeId, { need, made, built });
        if (built) {
          cost += made.fixed;
          for (const m of made.result.materials) add(m.typeId, m.quantity, sideOf(made.recipe.kind));
        } else if (special !== 'free' && need) {
          cost += buyAll(typeId, need);
          bought?.set(typeId, need);
        }
      }
      // Only recipes that need each other leave something here.
      for (const [typeId, wants] of wanted) cost += buyAll(typeId, sum(wants));
      return cost;
    }

    // By the best price of everything, because how much is needed isn't known yet. improve() counts with the real amounts.
    // What is worth making in large amounts, which is where parts start that nothing needs yet
    const inBulk = new Set(), unitCosts = new Map();
    function unitCost(typeId, path = new Set()) {
      if (unitCosts.has(typeId)) return unitCosts.get(typeId);
      const buy = priceOf(typeId);
      const made = path.has(typeId) ? null : makingOf(typeId, BULK_RUNS * (data.recipeByProduct.get(typeId)?.productQuantity ?? 0));
      let each = buy;
      if (made && !mustBuy(made)) {
        const inside = new Set(path).add(typeId);
        const make = made.result.materials.reduce((sum, m) => sum + m.quantity * unitCost(m.typeId, inside), made.fixed) / made.units;
        const allowed = ignorePrints || buy === NO_PRICE || printFor(made.recipe.blueprintId, 1);
        if (make < buy && allowed) { inBulk.add(typeId); each = make; }
      }
      unitCosts.set(typeId, each);
      return each;
    }
    for (const typeId of order) unitCost(typeId);

    const nothing = new Set();
    const rowsOf = (makes) => { const rows = new Map(); costOf(makes, null, rows); return rows; };
    /** The same plan with some parts changed. others: what to make of the parts that nothing needs in it yet */
    const changed = (rows, others, ...typeIds) => {
      const makes = new Set([...others].filter((id) => !rows.has(id)));
      for (const [id, r] of rows) if (r.built !== typeIds.includes(id)) makes.add(id);
      return makes;
    };
    function improve(makes, inPairs = false) {
      let cost = costOf(makes);
      for (let round = 0; round < MAX_ROUNDS; round++) {
        let better = false;
        const attempt = (rows, ...typeIds) => {
          for (const others of [inBulk, nothing]) {
            const next = changed(rows, others, ...typeIds), nextCost = costOf(next);
            if (nextCost >= cost - 0.01) continue;
            makes = next; cost = nextCost; better = true;
            return true;
          }
          return false;
        };
        const free = () => { const rows = rowsOf(makes); return [rows, [...rows].filter(([id, r]) => !fixed(id, r.made) && (r.built || mayMake(id, r.made))).map(([id]) => id)]; };
        let [rows, ids] = free();
        for (const id of ids) if (rows.has(id) && attempt(rows, id)) rows = rowsOf(makes);
        if (better) continue;
        if (!inPairs) break;
        // Two parts that share a run can be worth making together when neither is alone.
        pairs: for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (attempt(rows, ids[i], ids[j])) break pairs;
        if (!better) break;
      }
      return { makes, cost };
    }
    /** What is worth making when each part is judged by itself, with whole runs for just that part */
    function byThemselves() {
      const alone = new Map();
      const costAlone = (typeId, need, path) => {
        const key = `${typeId}/${need}`;
        if (alone.has(key)) return alone.get(key).cost;
        const buy = buyAll(typeId, need), made = path.has(typeId) ? null : makingOf(typeId, need);
        let make = Infinity;
        if (made && !mustBuy(made) && mayMake(typeId, made)) {
          const inside = new Set(path).add(typeId);
          make = made.result.materials.reduce((sum, m) => sum + costAlone(m.typeId, m.quantity, inside), made.fixed);
        }
        alone.set(key, { cost: Math.min(make, buy), worthIt: make < buy });
        return Math.min(make, buy);
      };
      const makes = new Set();
      // Each part only shows how much is needed of it once the ones before it are decided.
      for (const typeId of order) {
        const row = rowsOf(makes).get(typeId);
        if (!row) continue;
        costAlone(typeId, row.need, new Set());
        if (alone.get(`${typeId}/${row.need}`).worthIt) makes.add(typeId);
      }
      return makes;
    }
    const components = new Set([...inBulk].filter((id) => data.recipeByProduct.get(id).kind !== 'reaction'));
    const [start] = [inBulk, new Set(order), nothing, components, byThemselves()].map((plan) => improve(plan)).sort((a, b) => a.cost - b.cost);
    const { makes, cost } = improve(start.makes, true);
    const rows = [...rowsOf(makes)].map(([typeId, { need, made, built }], _, all) => {
      const buy = priceFor(typeId, need);
      const adds = Math.min(...[inBulk, nothing].map((others) => {
        const plan = changed(new Map(all), others);
        return costOf(plan, { typeId, as: 'build' }) - costOf(plan, { typeId, as: 'free' });
      }));
      const make = adds < NO_PRICE / 2 ? adds : null;
      const best = fixed(typeId, made) ? !mustBuy(made) && make !== null && mayMake(typeId, made) && (buy === null || make < buy) : built;
      return { typeId, need, made, built, best: best ? 'build' : 'buy', mustBuy: mustBuy(made), buy, make };
    });
    // What one of each part comes to in this plan, with what is left over spread over the ones it needs
    const partCosts = new Map(), final = new Map(), bought = new Map();
    costOf(makes, null, final, bought);
    const partCost = (typeId) => partCosts.get(typeId) ?? (bought.has(typeId) ? buyAll(typeId, bought.get(typeId)) / bought.get(typeId) : priceOf(typeId));
    for (const typeId of order.toReversed()) {
      const row = final.get(typeId);
      if (row?.built) partCosts.set(typeId, row.made.result.materials.reduce((sum, m) => sum + m.quantity * partCost(m.typeId), row.made.fixed) / row.need);
    }
    return { cost, rows, unitCosts: partCosts };
  }

  const demand = new Map();
  const want = (typeId, quantity, side) => { if (!demand.has(typeId)) demand.set(typeId, [0, 0]); demand.get(typeId)[side] += quantity; };
  const buying = [], makes = [];
  const moves = [[], []]; // what has to go to each side from the other
  // copying, invention and contracts are for the blueprints, on average. contracts: copies bought there
  const costs = { materials: 0, fees: 0, copying: 0, invention: 0, contracts: 0, shipping: job.shipping };
  const payPrint = ({ source, perRun, copyingPerRun = 0 }, n) => {
    costs.copying += copyingPerRun * n;
    costs[source === 'contract' ? 'contracts' : 'invention'] += (perRun - copyingPerRun) * n;
  };
  let heldCost = 0; // what the parts and materials they have count as
  const missing = [];
  // The blueprints it takes that they don't have. step: the one that is done once they do. copyRuns: too few for this
  const lacking = [];

  function obtain(typeId, canMake = true) {
    const wants = demand.get(typeId);
    if (!wants) return;
    demand.delete(typeId);
    const needed = sum(wants), { taken, moved, rest: short } = fromHangars(typeId, wants, (id, side) => stock.count(id, sides[side]));
    taken.forEach((units, side) => units && stock.take(typeId, units, sides[side]));
    // What is left at one of the two places only helps the other one, or a side that takes none of it.
    const elsewhere = at === undefined ? [] : stock.left(typeId).filter(({ location }) =>
      location === at ? short[1] > 0 : location !== reactAt || short[0] > 0 || !wants[1]);
    const rest = sum(short), held = needed - rest;
    const { each, ...supply } = calculator.supply(typeId, rest || needed);
    const made = rest && canMake && built.has(typeId) ? making(typeId, rest) : null;
    const make = Boolean(made);
    // What they have already counts at what it costs to buy on top of the rest or, when that is less, to make for this job.
    const bought = make ? 0 : rest, unknown = each === null && !values.has(typeId);
    const heldValue = !held || unknown ? 0 : Math.min(each === null ? Infinity : priceFor(typeId, needed) - priceFor(typeId, rest), held * (values.get(typeId) ?? Infinity));
    if ((held && unknown) || (bought && each === null)) missing.push(name(typeId));
    else {
      costs.materials += heldValue + bought * (each ?? 0);
      heldCost += heldValue;
    }
    const from = sideOf(data.recipeByProduct.get(typeId)?.kind), carried = moved + (make ? short[1 - from] : 0);
    if (carried) moves[1 - from].push({ typeId, name: name(typeId), quantity: carried, volume: volume(typeId, carried) });
    if (!make) return buying.push({ typeId, name: name(typeId), needed, held, heldCost: heldValue, elsewhere, buy: rest, volume: volume(typeId, rest), ...supply, each, total: each === null ? null : each * rest,
      // The part of it that has to be where the reactions are run
      toReact: short[1] });

    const own = prints.get(made.recipe.blueprintId);
    if (made.print && !own.original) own.copyRuns -= made.runs;
    if (!made.print) lacking.push({ step: `make/${typeId}`, use: 'part', name: name(made.recipe.blueprintId), source: made.result.blueprint.source, me: made.recipe.kind === 'reaction' ? null : made.result.me, runs: made.runs, copyRuns: own?.copyRuns ?? 0 });
    costs.fees += made.result.jobFee;
    payPrint(made.result.blueprint, made.runs);
    if (made.result.blueprint.source === 'invention' && !made.result.blueprint.unknown) {
      const { attempts, readyCopies } = inventing(data, made.result.blueprint, made.runs, prints);
      if (readyCopies) prints.get(made.result.blueprint.sourceId).copyRuns -= attempts;
    }
    if (made.result.blueprint.unknown) missing.push(`a blueprint for ${name(typeId)}`);
    const side = sideOf(made.recipe.kind);
    for (const m of made.result.materials) want(m.typeId, m.quantity, side);
    const units = made.runs * made.recipe.productQuantity;
    const madeAt = made.recipe.kind === 'reaction' ? job.reactPlace : at, printThere = Boolean(made.print) && madeAt !== undefined && own.places.has(madeAt);
    makes.push({ step: `make/${typeId}`, typeId, name: name(typeId), kind: made.recipe.kind, runs: made.runs, units, needed: rest, held, elsewhere, spare: units - rest,
      me: made.result.me, fee: made.result.jobFee, seconds: time(made.recipe, made.runs, made.print?.te), blueprint: Boolean(made.print), blueprintSource: made.result.blueprint.source, blueprintId: made.recipe.blueprintId,
      // Whether its blueprint is where this is made, or else where it is. printMoves: it has to be moved, because where this is made is known.
      printThere, printAt: made.print && !printThere ? [...own.places].find((p) => p !== null) ?? null : null, printMoves: Boolean(made.print) && !printThere && madeAt !== undefined,
      blueprintName: name(made.recipe.blueprintId), materials: made.result.materials.map((m) => ({ typeId: m.typeId, name: name(m.typeId), quantity: m.quantity })) });
  }

  // The blueprint first, because its ME decides how much is needed.
  let result = calculator.evaluateWith(recipe, job.print && { ...job.print, ready: true }, runs);
  let blueprint = null;
  if (!job.print) {
    const { source } = result.blueprint;
    const invention = source === 'invention' ? bestInvention(data, calculator, recipe, runs, prints) : null;
    blueprint = { source, typeId: recipe.blueprintId, name: name(recipe.blueprintId) };
    lacking.push({ step: 'blueprint', use: 'build', name: blueprint.name, source, me: recipe.kind === 'reaction' ? null : result.me, runs, copyRuns: 0 });
    if (invention) {
      ({ result } = invention);
      const { option, decryptor } = invention, { chance, perCopy, runs: runsEach } = result.blueprint;
      const { copies, attempts, fromCopy, readyCopies } = inventing(data, result.blueprint, runs, prints);
      const own = prints.get(option.sourceId);
      if (fromCopy && !readyCopies && !own?.original) lacking.push({ step: 'blueprint', use: 'invent', name: name(option.sourceId), source: calculator.blueprintSource(option.sourceId), runs: attempts, copyRuns: own?.copyRuns ?? 0 });
      if (readyCopies) own.copyRuns -= attempts;
      Object.assign(blueprint, { chance, perCopy, copies, attempts, runsEach, me: result.me, decryptor: decryptor?.name ?? null,
        from: name(option.sourceId), fromId: option.sourceId, relic: !fromCopy, readyCopies, original: Boolean(own?.original) });
      const extra = [...option.materials.map((m) => [m.typeID, m.quantity]), ...(decryptor ? [[decryptor.id, 1]] : []), ...(fromCopy ? [] : [[option.sourceId, 1]])];
      // Their cost is part of the average cost of a copy, so they don't count as materials.
      for (const [typeId, quantity] of extra) {
        const needed = quantity * attempts, { held, elsewhere } = stock.take(typeId, needed, job.inventAt ?? at), { each, ...supply } = calculator.supply(typeId, needed - held || needed);
        buying.push({ typeId, name: name(typeId), needed, held, heldCost: priceFor(typeId, needed) - priceFor(typeId, needed - held), elsewhere, buy: needed - held, volume: volume(typeId, needed - held), ...supply, each, total: each === null ? null : each * (needed - held), toReact: 0, forInvention: true, inventPlace: job.inventPlace ?? null });
      }
    }
    if (result.blueprint.unknown) missing.push('the blueprint copy');
    payPrint(result.blueprint, runs);
  }

  costs.fees += result.jobFee;
  for (const m of result.materials) want(m.typeId, m.quantity, 0);
  demand.delete(recipe.productId);
  // The plan without anything from the hangars tells what the parts they have would cost to make.
  const usesStock = consumersFirst(data, recipe.productId).some((id) => sides.slice(0, apart ? 2 : 1).some((side) => stock.count(id, side) > 0));
  const without = optimal || usesStock ? chooseParts(result.materials, { ignorePrints: optimal, ignoreStock: true }) : null;
  const values = without?.unitCosts ?? new Map();
  const choice = optimal ? without : chooseParts(result.materials, { ignorePrints: false, ignoreStock: false, values });
  const built = new Set(choice.rows.filter((r) => r.built).map((r) => r.typeId));
  const parts = choice.rows.map(({ typeId, need, made, best, mustBuy, buy, make }) => ({ typeId, name: name(typeId), kind: made.recipe.kind, needed: need, atJita: calculator.supply(typeId, need).atJita, buy, make, best,
    chosen: choices[typeId] ?? null, does: built.has(typeId) ? 'build' : 'buy', mustBuy, blueprintId: made.recipe.blueprintId, blueprint: Boolean(made.print), blueprintSource: made.result.blueprint.source }));
  // What having every blueprint would save, to show whether they are worth getting
  const withAll = optimal ? null : chooseParts(result.materials, { ignorePrints: true, ignoreStock: false, values });
  const saves = withAll ? choice.cost - withAll.cost : 0;
  const spent = () => Object.values(costs).reduce((sum, n) => sum + n, 0), before = spent();
  for (const typeId of consumersFirst(data, recipe.productId)) obtain(typeId);
  // Only recipes that need each other leave something here.
  for (const typeId of [...demand.keys()]) obtain(typeId, false);
  // Having a few of a part doesn't always save a run. What they have never counts for more than what it saves this job.
  const over = without && !missing.length ? Math.min(heldCost, Math.max(0, spent() - before - without.cost)) : 0;
  if (over) {
    costs.materials -= over;
    for (const b of buying) if (!b.forInvention) b.heldCost *= 1 - over / heldCost;
  }

  // Parts at the same level don't need each other, so they can be made at the same time.
  const levels = new Map();
  for (const m of makes.toReversed()) {
    m.level = 1 + Math.max(0, ...m.materials.map((x) => levels.get(x.typeId) ?? 0));
    levels.set(m.typeId, m.level);
  }
  // With reactions in another place, everything there is done in one go: first what the reactions take, then all of them, then the rest.
  const feeds = new Set();
  for (const m of makes.toReversed().sort((a, b) => b.level - a.level)) if (m.kind === 'reaction' || feeds.has(m.typeId)) for (const x of m.materials) feeds.add(x.typeId);
  for (const m of makes) m.phase = !apart ? 0 : m.kind === 'reaction' ? 1 : feeds.has(m.typeId) ? 0 : 2;
  // Of the reactions that can be run together, those that use the fewest units go first. stepChecks() gives them the materials in this order.
  const uses = (m) => m.kind === 'reaction' ? m.materials.reduce((sum, x) => sum + x.quantity, 0) : 0;
  makes.sort((a, b) => a.phase - b.phase || a.level - b.level || b.kind.localeCompare(a.kind) || uses(a) - uses(b) || a.name.localeCompare(b.name));

  const total = missing.length ? null : spent();
  // Bought only because the blueprint isn't there. What making them would save shows whether it is worth getting.
  for (const p of parts) p.worthPrint = p.does === 'buy' && !p.mustBuy && !p.chosen && !p.blueprint && p.make !== null && p.buy !== null && p.make < p.buy;
  const allBought = result.missing.length || result.blueprint.unknown ? null : result.total;
  return {
    result, blueprint, buying: buying.sort((a, b) => (b.total ?? Infinity) - (a.total ?? Infinity) || a.name.localeCompare(b.name)), parts, makes, costs, total, missing,
    moves: ['build', 'react'].map((to, side) => ({ step: `move/${to}`, to, materials: moves[side].sort((a, b) => a.name.localeCompare(b.name)) })).filter((m) => m.materials.length),
    lacking,
    withBlueprints: saves > 1 ? { count: withAll.rows.filter((r) => r.built && !r.made.print).length, saves } : { count: 0, saves: 0 },
    saved: total === null || allBought === null ? null : allBought + costs.shipping - total,
    build: { typeId: recipe.productId, kind: recipe.kind, runs, units: result.units, volume: volume(recipe.productId, result.units), me: result.me, fee: result.jobFee, seconds: time(recipe, runs, job.print?.te),
      materials: result.materials.map((m) => ({ typeId: m.typeId, name: name(m.typeId), quantity: m.quantity })) },
  };
}

// Reactions only run where security shows as 0.4 or less.
const HIGH_SECURITY = 0.45;

/**
 * Finds the system a place is in by its name. EVE starts the name of every station and structure with it, like
 * "Jita IV - Moon 4 - …" or "Perimeter - …". Returns undefined for a name that starts with anything else.
 */
export function systemFinder(data) {
  const systems = new Map([...data.systems.values()].map((s) => [plain(s.name), s]));
  return (place) => {
    const words = plain(place).split(/\s+/);
    // The longest first, because the name of a system can be more than one word.
    for (let n = words.length; n > 0; n--) {
      const system = systems.get(words.slice(0, n).join(' '));
      if (system) return system;
    }
  };
}

/**
 * Where new jobs are built and their reactions are run: the places from Settings. Without one there, it is the only place where
 * they have something in the system from Settings. Null when there are none or more.
 */
export function defaultPlaces(data, settings, places) {
  const systemOf = systemFinder(data);
  const onlyIn = (systemId) => { const names = [...new Set(places.values())].filter((name) => systemOf(name)?.id === systemId); return names.length === 1 ? names[0] : null; };
  const build = settings.buildPlace || onlyIn(settings.buildSystemId);
  return { build,
    // Without a place or system of their own, inventions go where things are built, and copying where they are invented.
    invent: settings.inventPlace || (settings.scienceStructure === 'same' ? build : onlyIn(settings.scienceSystemId)), copy: settings.copyPlace || null, refine: settings.orePlace || null,
    react: settings.reactPlace || (data.systems.get(settings.reactionSystemId)?.security < HIGH_SECURITY ? onlyIn(settings.reactionSystemId) : null) };
}

/** Fills in the places from Settings for jobs that never got any. defaultsFor: gives those of a job's setup, from defaultPlaces(). Returns what does that, or null when there is nothing to fill in. */
export function placesToFill(db, data, userId, defaultsFor) {
  const rows = db.prepare('SELECT * FROM build_queue WHERE user_id = ?').all(userId).filter((j) => !JSON.parse(j.done).includes('build')).map((j) => {
    const isReaction = data.recipes.get(j.blueprint_id)?.kind === 'reaction', { build, react, invent, refine } = defaultsFor(j.setup);
    return { id: j.id, location: j.location ?? (isReaction ? react : build), reactLocation: j.react_location ?? (isReaction ? null : react),
      inventLocation: j.invent_location ?? (isReaction ? null : invent), refineLocation: j.refine_location ?? refine, was: j };
  }).filter((j) => j.location !== j.was.location || j.reactLocation !== j.was.react_location || j.inventLocation !== j.was.invent_location || j.refineLocation !== j.was.refine_location);
  return rows.length === 0 ? null : () => { for (const j of rows) db.prepare('UPDATE build_queue SET location = ?, react_location = ?, invent_location = ?, refine_location = ? WHERE id = ?').run(j.location, j.reactLocation, j.inventLocation, j.refineLocation, j.id); };
}

/** The steps of a planned job that aren't ticked yet, with the place each is done and where what comes out of it ends up. */
function openSteps(job) {
  if (job.finished) return [];
  return [...job.makes, ...job.moves, job.build].filter((what) => !what.step || !job.done.includes(what.step)).map((what) => {
    const reacts = what !== job.build && (what.kind === 'reaction' || what.to === 'build');
    const place = reacts ? job.reactAt : job.builtAt;
    return { what, place, known: (reacts ? job.reactsAt : job.location) !== null,
      leaves: what.to ? { place: what.to === 'build' ? job.builtAt : job.reactAt, items: what.materials } : what === job.build ? null : { place, items: [{ typeId: what.typeId, quantity: what.units }] } };
  });
}

/** What these steps of a job take at a place, less what they still bring there and what is on its list to buy for there */
function stillTakes(job, steps, typeId, place) {
  let units = 0;
  for (const s of steps) {
    if (s.place === place) for (const m of s.what.materials) if (m.typeId === typeId) units += m.quantity;
    if (s.leaves?.place === place) for (const i of s.leaves.items) if (i.typeId === typeId) units -= i.quantity;
  }
  if (!job.done.includes('buy')) for (const b of job.buying) if (b.typeId === typeId && !b.forInvention) units -= !job.apart ? b.buy : place === job.reactAt ? b.toReact : b.buy - b.toReact;
  return Math.max(0, units);
}

/**
 * Takes out what was bought or made for a job, so the others can't use it either: what its open steps still take.
 * @param job  planned as if there is nothing in the hangars
 * @param only whether to take something of this type, or left out for everything
 * @returns [{ typeId, location, units }], what was taken from where
 */
export function keepApart(job, stock, only = () => true) {
  const steps = openSteps(job), kept = [];
  for (const place of new Set(steps.map((s) => s.place))) {
    if (place === null && job.location !== null) continue; // they have nothing there
    for (const typeId of new Set(steps.filter((s) => s.place === place).flatMap((s) => s.what.materials.map((m) => m.typeId)))) {
      if (!only(typeId)) continue;
      const before = stock.left(typeId);
      stock.take(typeId, stillTakes(job, steps, typeId, place), place ?? undefined);
      const after = new Map(stock.left(typeId).map((e) => [e.location, e.units]));
      for (const { location, units } of before) if (units > (after.get(location) ?? 0)) kept.push({ typeId, location, units: units - (after.get(location) ?? 0) });
    }
  }
  return kept;
}

/**
 * Plans every queued job, oldest first. They share what someone has: what one job uses, the next can't. Jobs whose materials were
 * bought come before the others in that, or another job would use those while the shopping list leaves out what is then missing.
 * What a job made in the steps that are ticked is only for that job, for as far as its other steps still take it.
 * A job with use_stock off counts nothing it has. What was bought or made for it is kept apart, before the others get anything.
 * Job fees are those of the system a job is built in, and for the reactions that make its parts, of the system those are run in.
 * Without a place for reactions they are run where the job is built, or if they can't be, in the reaction system of the settings.
 * @param calculatorIn gives a calculator with these settings changed: buildSystemId and reactionSystemId. It has buildComponents
 *                   off, because the plan decides that itself, and includeInvention on. scienceAt: the system to copy and invent in
 * @param stock      from createStock(), what they have or are making, which is used up here
 * @param places     Map(location -> name) of the places they have something
 * @param everything all blueprints they can see, to find the queued ones in
 * @param usable     the blueprints to make parts with
 * @param buyReactions buys the parts that come from reactions. A queued reaction itself is still run.
 * @param optimal chooses what is cheapest whether or not they have the blueprints and materials
 * @param setupValues gives the settings of a job's industry setup, by its id
 * @param reserve plans what else uses their things, such as the invention queue. It comes after the jobs whose materials were bought and
 *                before the others, and gets { stock, prints, taken }: what is left, and the item ids of the blueprints queued here
 */
export function planQueue(data, calculatorIn, queue, { stock, places, everything, usable, buyReactions = false, optimal = false, setupValues = () => ({}), reserve = () => {} }) {
  const named = new Map([...places].map(([id, name]) => [plain(name), id]));
  const systemOf = systemFinder(data), calculators = new Map();
  const calculatorFor = (setup, system, reactSystem, inventSystem) => {
    const key = `${setup}/${system?.id}/${reactSystem?.id}/${inventSystem?.id}`;
    if (!calculators.has(key)) calculators.set(key, calculatorIn({ ...setupValues(setup), ...(system && { buildSystemId: system.id }), ...(reactSystem && { reactionSystemId: reactSystem.id }), ...(inventSystem && { scienceAt: inventSystem.id }) }));
    return calculators.get(key);
  };
  const items = new Map(everything.map((b) => [b.item_id, b]));
  const taken = new Set(queue.filter((j) => !isFinished(j)).map((j) => j.item_id));
  const prints = usablePrints(usable.filter((b) => b.runs === -1 || !taken.has(b.item_id)));
  /** bare: as if there is nothing in the hangars, and without using anything up */
  const planOne = (j, bare = false) => {
    const live = items.get(j.item_id);
    const print = j.item_id === null ? null : { me: live?.me ?? j.me, te: live?.te ?? j.te };
    const finished = isFinished(j);
    const isReaction = data.recipes.get(j.blueprint_id).kind === 'reaction';
    // A queued reaction is run where it is built, and so are those for its parts.
    const reactLocation = isReaction ? null : j.react_location ?? null;
    const apart = j.location !== null && reactLocation !== null && plain(j.location) !== plain(reactLocation);
    const placeId = (location, nowhere) => named.get(plain(location)) ?? nowhere;
    const job = { blueprintId: j.blueprint_id, runs: j.runs, choices: j.choices, shipping: j.shipping, print,
      // A place where they have nothing doesn't count as anywhere.
      at: j.location === null ? undefined : placeId(j.location, NOWHERE), reactAt: apart ? placeId(reactLocation, NOWHERE_TO_REACT) : undefined };
    const system = j.location === null ? undefined : systemOf(j.location);
    const reactsAt = reactLocation ?? j.location, reactSystem = reactsAt === null ? undefined : systemOf(reactsAt);
    const canReact = !(reactSystem?.security >= HIGH_SECURITY);
    // Its blueprint is copied and invented there. Without a place for that, it is done where the job is built.
    const inventLocation = isReaction ? null : j.invent_location ?? null, inventSystem = inventLocation === null ? undefined : systemOf(inventLocation);
    if (inventLocation !== null) Object.assign(job, { inventAt: placeId(inventLocation, NOWHERE_TO_INVENT), inventPlace: inventLocation });
    const calculator = calculatorFor(j.setup, system, canReact ? reactSystem : undefined, inventSystem);
    const known = (id) => id > 0 ? id : null;
    // Without a place for them, reactions are run where the job is built, if they can be.
    const reactsKnown = reactsAt !== null && (canReact || reactLocation !== null);
    job.reactPlace = reactsKnown ? job.reactAt ?? placeId(reactsAt, NOWHERE) : undefined;
    // A finished job takes nothing away from the others.
    const plan = planJob(data, calculator, job, bare || finished || !j.use_stock ? createStock() : stock, bare || finished ? structuredClone(prints) : prints, { buyReactions, optimal });
    const planned = { id: j.id, setup: j.setup ?? null, useStock: Boolean(j.use_stock), useOre: Boolean(j.use_ore), oreSaved: j.ore_saved ?? 0, printThere: Boolean(live) && (job.at === undefined || live.location === job.at), printPlace: live?.location ?? null, blueprintId: j.blueprint_id, finished, done: j.done, ticked: j.ticked ?? {}, copyRuns: j.copy_runs, mostRuns: j.copy_runs ?? MAX_RUNS, print, location: j.location, builtAt: known(job.at),
      // Where the reactions for its parts are run. reactsAt is null while that isn't known.
      reactLocation, reactsAt: reactsKnown ? reactsAt : null, reactAt: reactsAt === null ? null : known(placeId(reactsAt, NOWHERE)), canReact, reactSystemKnown: Boolean(reactSystem) && canReact, apart, placeKnown: job.at !== NOWHERE,
      inventLocation, inventAt: known(job.inventAt ?? job.at), inventSystemKnown: Boolean(inventSystem), refineLocation: j.refine_location ?? null,
      facilities: calculator.facilities, systemKnown: Boolean(system), noReactions: isReaction && Boolean(system) && !canReact,
      printAt: live && job.at !== undefined && live.location !== job.at ? live.location : null, gone: j.item_id !== null && !live, ...plan };
    if (!planned.useStock && !bare) keepApart(planned, stock);
    return planned;
  };
  const planned = queue.filter((j) => data.recipes.has(j.blueprint_id));
  const first = (j) => j.done.includes('buy') || !j.use_stock;
  const order = [...planned.filter(first), ...planned.filter((j) => !first(j))], own = new Map();
  for (const j of order) {
    const made = new Set(j.done.filter((s) => s.startsWith('make/')).map((s) => Number(s.slice(5))));
    if (made.size && !isFinished(j)) own.set(j, keepApart(planOne(j, true), stock, (typeId) => made.has(typeId)));
  }
  const inTurn = (j) => {
    for (const { typeId, location, units } of own.get(j) ?? []) stock.add(typeId, location, units);
    return planOne(j);
  };
  const plans = new Map(planned.filter(first).map((j) => [j, inTurn(j)]));
  reserve({ stock, prints, taken });
  for (const j of planned) if (!plans.has(j)) plans.set(j, inTurn(j));
  return planned.map((j) => plans.get(j));
}

/**
 * The jobs whose materials were ticked as bought and that have more to buy of something than before a change.
 * @param before, after the plans from planQueue(), with the same things in the hangars
 */
export function needMore(before, after) {
  const toBuy = (job) => {
    const units = new Map();
    for (const b of job.buying) units.set(b.typeId, (units.get(b.typeId) ?? 0) + b.buy);
    return units;
  };
  const earlier = new Map(before.map((j) => [j.id, toBuy(j)]));
  return after.filter((j) => !j.finished && j.done.includes('buy') && earlier.has(j.id)
    && [...toBuy(j)].some(([typeId, units]) => units > (earlier.get(j.id).get(typeId) ?? 0)));
}

/**
 * Gives out what lies at each place to the reactions one by one. Within a job each takes all it needs, even if that isn't enough to run it.
 * From one job to the next, what a job still has to buy isn't taken from what is there. What a job made in the steps that are ticked is
 * kept for it from the start.
 * @returns Map(step -> Map(typeId -> { where: what the ones before it leave, before: [{ name, job, units }] })). job: null for the same job
 */
function reactionTurns(data, jobs, steps, whereIs) {
  const turns = new Map(), gone = new Map(); // gone: what the jobs before took, by the stack from whereIs()
  // The same order as in planQueue()
  const first = (j) => j.done.includes('buy') || !j.useStock, order = [...jobs.filter(first), ...jobs.filter((j) => !first(j))];
  const nameOf = (j) => data.types.get(j.build.typeId).name;
  const own = new Map(order.map((j) => [j, new Set(j.done.filter((s) => s.startsWith('make/')).map((s) => Number(s.slice(5))))]));
  const isLeft = (stack) => stack.units - (gone.get(stack) ?? []).reduce((sum, t) => sum + t.units, 0);
  for (const job of order) for (const typeId of own.get(job)) for (const place of new Set(steps.get(job).filter((s) => s.known).map((s) => s.place))) {
    let rest = stillTakes(job, steps.get(job), typeId, place);
    for (const stack of whereIs(typeId, place).filter((s) => !s.problem)) {
      const units = Math.min(rest, isLeft(stack));
      if (units) gone.set(stack, [...gone.get(stack) ?? [], { name: nameOf(job), units, job: nameOf(job), keptFor: job }]);
      rest -= units;
    }
  }
  for (const job of order) {
    const open = steps.get(job), took = []; // what the reactions of this job take
    for (const step of open) {
      if (step.what.to || step.what.kind !== 'reaction' || !step.known) continue;
      const mine = new Map();
      for (const { typeId } of step.what.materials) {
        const stacks = whereIs(typeId, step.place), before = new Map();
        const add = ({ name, units }, jobName) => { const key = `${name}/${jobName}`; before.set(key, { name, job: jobName, units: units + (before.get(key)?.units ?? 0) }); };
        const where = stacks.map((stack) => {
          const earlier = (gone.get(stack) ?? []).filter((t) => t.keptFor !== job), here = took.filter((t) => t.stack === stack);
          for (const t of earlier) add(t, t.job);
          for (const t of here) add(t, null);
          return { ...stack, stack, units: stack.units - [...earlier, ...here].reduce((sum, t) => sum + t.units, 0) };
        }).filter((w) => w.units > 0);
        mine.set(typeId, { where, before: [...before.values()] });
      }
      // It takes from a hangar or container that has everything, if there is one.
      const placeOf = (w) => [w.owner, w.hangar, w.containerId].join('/'), full = new Map();
      for (const { typeId, quantity } of step.what.materials) for (const w of mine.get(typeId).where) if (!w.problem && w.units >= quantity) full.set(placeOf(w), (full.get(placeOf(w)) ?? 0) + 1);
      const from = [...full].find(([, n]) => n === step.what.materials.length)?.[0];
      for (const { typeId, quantity } of step.what.materials) {
        let rest = quantity;
        for (const w of mine.get(typeId).where.filter((x) => !x.problem).sort((a, b) => (placeOf(b) === from) - (placeOf(a) === from))) {
          const units = Math.min(rest, w.units);
          if (units) took.push({ stack: w.stack, typeId, place: step.place, name: step.what.name, units });
          rest -= units;
        }
      }
      for (const m of mine.values()) for (const w of m.where) delete w.stack;
      turns.set(step, mine);
    }
    for (const list of Map.groupBy(took, (t) => `${t.place}/${t.typeId}`).values()) {
      if (own.get(job).has(list[0].typeId)) continue; // already kept for it
      let rest = stillTakes(job, open, list[0].typeId, list[0].place);
      for (const { stack, name, units } of list) {
        const taken = Math.min(rest, units);
        if (taken) gone.set(stack, [...gone.get(stack) ?? [], { name, units: taken, job: nameOf(job) }]);
        rest -= taken;
      }
    }
  }
  return turns;
}

/** The types of everything the steps of these jobs take */
export const materialsOf = (jobs) => [...new Set(jobs.flatMap((j) => [...j.makes, ...j.moves, j.build]).flatMap((s) => s.materials.map((m) => m.typeId)))];

/**
 * Checks whether what each step takes is at the place it is done, and in which hangars. This only goes by what lies there now, not
 * by what is still being made. Moving things between the two places of a job is a step too, done where they come from.
 * Reactions take turns: each only has what the ones before it leave, in the order of the job, and those of jobs that come first.
 * @param jobs   from planQueue()
 * @param stacks from stacksOf(), for the types in materialsOf()
 * @returns Map(one of a job's makes or moves, or its build -> { ready, together, materials }), without steps that are done, and
 *          those whose place isn't filled in. A material there isn't enough of says in elsewhere at which other places there is some.
 *          before: which reactions take some of it first, already left out of there
 */
export function stepChecks(data, jobs, stacks) {
  const lying = Map.groupBy(stacks, (s) => `${s.location}/${s.type_id}`), wheres = new Map();
  const placesOf = Map.groupBy(stacks, (s) => s.type_id);
  /** What there is of something at a place, by hangar and container, with why a job can't use it */
  const whereIs = (typeId, place) => {
    const key = `${place}/${typeId}`;
    if (!wheres.has(key)) wheres.set(key, (lying.get(key) ?? []).map((s) => ({
      owner: s.owner, hangar: s.hangar, units: s.quantity, containerId: s.container_id,
      container: s.container_type_id && (s.container_name ?? data.types.get(s.container_type_id)?.name ?? 'Container'),
      // EVE only takes materials that are packaged and in a hangar, or in a container there.
      problem: data.types.get(s.container_type_id)?.categoryId === SHIP_CATEGORY ? 'ship' : s.assembled ? 'assembled' : s.owner.startsWith('corp:') && s.hangar === 0 ? 'loose' : null,
    })).sort((a, b) => Boolean(a.problem) - Boolean(b.problem) || b.units - a.units));
    return wheres.get(key);
  };
  const notAt = (typeId, place) => [...new Set((placesOf.get(typeId) ?? []).map((s) => s.location))].filter((l) => l !== place)
    .flatMap((location) => whereIs(typeId, location).map((w) => ({ ...w, location })));

  const steps = new Map(jobs.map((job) => [job, openSteps(job)]));
  const checks = new Map();
  const isReaction = (step) => !step.what.to && step.what.kind === 'reaction';
  const turns = reactionTurns(data, jobs, steps, whereIs);
  for (const [job, open] of steps) for (const step of open.filter((s) => s.known)) {
    const { what, place } = step;
    const inOne = new Map();
    const materials = what.materials.map(({ typeId, name, quantity: needed }) => {
      const { where, before } = turns.get(step)?.get(typeId) ?? { where: whereIs(typeId, place), before: [] };
      const there = where.reduce((sum, w) => sum + (w.problem ? 0 : w.units), 0);
      for (const w of where) if (!w.problem && w.units >= needed) {
        const key = [w.owner, w.hangar, w.containerId].join('/');
        inOne.set(key, (inOne.get(key) ?? 0) + 1);
      }
      // Enough for this step, but not once something else has taken its share. name: null for another step of this job
      // Reactions don't count against each other, because they take turns. What they make still does.
      const besides = (j) => isReaction(step) ? steps.get(j).map((s) => isReaction(s) ? { ...s, what: { ...s.what, materials: [] } } : s) : steps.get(j).filter((s) => s !== step);
      const others = there < needed ? [] : jobs.map((j) => ({ name: j === job ? null : data.types.get(j.build.typeId).name, units: stillTakes(j, besides(j), typeId, place) })).filter((o) => o.units > 0);
      return { typeId, name, needed, there, before, where, elsewhere: there < needed ? notAt(typeId, place) : [], shared: needed + others.reduce((sum, o) => sum + o.units, 0) > there ? others : [] };
    });
    // One job in EVE takes everything from one hangar or container.
    checks.set(what, { ready: materials.filter((m) => m.there >= m.needed).length, together: [...inOne.values()].includes(materials.length), materials });
  }
  return checks;
}

/** Everything the unfinished jobs still have to buy, added up. The price is for all of it together, so it can be more than those of the jobs. */
export function shoppingList(jobs, calculator) {
  const items = new Map();
  for (const j of jobs) {
    if (j.finished || j.done.includes('buy')) continue;
    for (const b of j.buying.filter((x) => x.buy > 0)) {
      const sum = items.get(b.typeId) ?? { typeId: b.typeId, name: b.name, buy: 0, volume: 0 };
      sum.buy += b.buy;
      sum.volume = sum.volume === null || b.volume === null ? null : sum.volume + b.volume;
      items.set(b.typeId, sum);
    }
  }
  return [...items.values()].map((i) => ({ ...i, ...calculator.supply(i.typeId, i.buy) })).map((i) => ({ ...i, total: i.each === null ? null : i.each * i.buy }))
    .sort((a, b) => (b.total ?? Infinity) - (a.total ?? Infinity) || a.name.localeCompare(b.name));
}
