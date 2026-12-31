import { DECRYPTORS, INVENTED_ME } from './invention.js';
import { noteTick } from './step-jobs.js';
import { iskTyped, keepApart, MAX_RUNS, NOWHERE, NOWHERE_TO_REACT as NOWHERE_TO_COPY, placeNamed, plain, QueueError, createStock, systemFinder } from './queue.js';

const BLUEPRINT_CATEGORY = 9;
const isBlueprint = (data, typeId) => data.types.get(typeId)?.categoryId === BLUEPRINT_CATEGORY;

const parsed = ({ done, ticked, ...job }) => ({ ...job, ticked: JSON.parse(ticked), location: job.location || null, copy_location: job.copy_location || null, done: JSON.parse(done) });
export const queuedInventions = (db, userId) => db.prepare('SELECT * FROM invention_queue WHERE user_id = ? ORDER BY id').all(userId).map(parsed);

const isFinished = (job) => job.done.includes('invent');
export const unfinishedInventions = (db, userId) => queuedInventions(db, userId).filter((j) => !isFinished(j)).length;

/** The blueprints that can be invented from each blueprint or relic: Map(source type -> [blueprint type]) */
export function inventedFrom(data) {
  const targets = new Map();
  for (const [blueprintId, options] of data.inventions) {
    if (!data.recipes.has(blueprintId)) continue;
    for (const { sourceId } of options) targets.set(sourceId, [...targets.get(sourceId) ?? [], blueprintId]);
  }
  return targets;
}

/**
 * Adds a job that invents this blueprint. sourceId: what to invent it from, or left out for one they have. itemId: the blueprint
 * they picked for that. A job from a copy has as many attempts as it has runs. Others have as many as one success takes on average, with untrained skills.
 * @param holdings { blueprints, assets } they can use
 * @param places   Map(location -> name) of the places they have something
 * @param defaults from defaultPlaces()
 * @param setup    the id of the industry setup those are from
 */
export function addInvention(db, data, userId, { blueprints, assets }, { blueprintId, sourceId, itemId }, { places, defaults, setup = null, now }) {
  const print = itemId === undefined ? null : blueprints.find((b) => b.item_id === itemId);
  if (print === undefined) throw new QueueError('You can’t see this blueprint, or it is gone.');
  const options = data.recipes.has(blueprintId) ? data.inventions.get(blueprintId) ?? [] : [];
  const from = print?.type_id ?? sourceId;
  const have = (typeId) => blueprints.some((b) => b.type_id === typeId && b.runs === -1) ? 2 : [...blueprints, ...assets].some((b) => b.type_id === typeId) ? 1 : 0;
  const option = from !== undefined ? options.find((o) => o.sourceId === from)
    : [...options].sort((a, b) => have(b.sourceId) - have(a.sourceId) || b.probability - a.probability)[0];
  if (!option?.probability) throw new QueueError('This blueprint can’t be invented from that.');
  const own = print ?? blueprints.find((b) => b.type_id === option.sourceId && b.runs === -1);
  const runs = print && print.runs !== -1 ? print.runs : Math.ceil(1 / option.probability);
  db.prepare('INSERT INTO invention_queue (user_id, blueprint_id, source_id, runs, location, copy_location, added_at, setup) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, blueprintId, option.sourceId, runs, defaults.invent ?? places.get(own?.location) ?? null, defaults.copy, now, setup);
  return { name: data.types.get(blueprintId).name, runs };
}

/** runs: how many attempts. decryptor: its type, 0 for none, or null for the best one. location, copyLocation: where to invent and to copy, as typed. The rest is as in the build queue. */
export function changeInvention(db, data, userId, id, places, { runs, decryptor, sourceId, location, copyLocation, shipping, useStock, step, isDone }) {
  const job = queuedInventions(db, userId).find((j) => j.id === id);
  if (!job) throw new QueueError('This job is no longer in the queue.');
  const changes = {};
  if (runs !== undefined) {
    if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) throw new QueueError(`Attempts must be a whole number from 1 to ${MAX_RUNS}.`);
    changes.runs = runs;
  }
  if (decryptor !== undefined) {
    if (decryptor !== null && decryptor !== 0 && !DECRYPTORS.some((d) => d.id === decryptor)) throw new QueueError('There is no such decryptor.');
    changes.decryptor = decryptor;
  }
  if (sourceId !== undefined) {
    if (!data.inventions.get(job.blueprint_id)?.some((o) => o.sourceId === sourceId)) throw new QueueError('This blueprint can’t be invented from that.');
    changes.source_id = sourceId;
  }
  // Emptied by hand, so Settings doesn't fill it in again
  if (location !== undefined) changes.location = placeNamed(location, places) ?? '';
  if (copyLocation !== undefined) changes.copy_location = placeNamed(copyLocation, places) ?? '';
  if (shipping !== undefined) changes.shipping = iskTyped(shipping);
  if (useStock !== undefined) changes.use_stock = useStock ? 1 : 0;
  if (step !== undefined) {
    if (!['blueprint', 'buy', 'copy', 'move', 'invent'].includes(step)) throw new QueueError('There is no such step.');
    changes.done = JSON.stringify([...job.done.filter((s) => s !== step), ...(isDone ? [step] : [])]);
    changes.ticked = JSON.stringify(noteTick(job.ticked, step, isDone));
  }
  for (const [column, value] of Object.entries(changes)) db.prepare(`UPDATE invention_queue SET ${column} = ? WHERE id = ?`).run(value, id);
}

/** Moves a job to another industry setup, like changeJobSetup() for the build queue. originalAt: gives where the original to copy is */
export function changeInventionSetup(db, userId, id, setup, defaults, originalAt) {
  const job = queuedInventions(db, userId).find((j) => j.id === id);
  if (!job) throw new QueueError('This job is no longer in the queue.');
  db.prepare('UPDATE invention_queue SET setup = ?, location = ?, copy_location = ? WHERE id = ?').run(setup, defaults.invent ?? originalAt(job.source_id) ?? null, defaults.copy, id);
}

export const removeInvention = (db, userId, id) => db.prepare('DELETE FROM invention_queue WHERE user_id = ? AND id = ?').run(userId, id);

/** Fills in the places from Settings for jobs that never got any, like placesToFill() for the build queue. */
export function inventionPlacesToFill(db, userId, defaultsFor) {
  const rows = db.prepare('SELECT * FROM invention_queue WHERE user_id = ?').all(userId).filter((j) => !JSON.parse(j.done).includes('invent'))
    .map((j) => { const { invent, copy } = defaultsFor(j.setup); return { id: j.id, location: j.location ?? invent, copyLocation: j.copy_location ?? copy, was: j }; })
    .filter((j) => j.location !== j.was.location || j.copyLocation !== j.was.copy_location);
  return rows.length === 0 ? null : () => { for (const j of rows) db.prepare('UPDATE invention_queue SET location = ?, copy_location = ? WHERE id = ?').run(j.location, j.copyLocation, j.id); };
}

/**
 * The runs of the copies someone has, by place. Building with copies takes from the runs in prints, which doesn't know places, so
 * both are kept up to date here.
 * @param rows [{ typeId, location, runs, coming }]. coming: still being copied, so prints doesn't have them
 */
function createCopies(rows, prints) {
  const pool = rows.map((r) => ({ ...r }));
  const usable = (row) => row.coming ? row.runs : Math.min(row.runs, prints.get(row.typeId)?.copyRuns ?? 0);
  return {
    /** Takes up to this many runs out. at: only from that place, or undefined for anywhere */
    take(typeId, needed, at) {
      let taken = 0;
      for (const row of pool) {
        if (row.typeId !== typeId || (at !== undefined && row.location !== at)) continue;
        const runs = Math.min(usable(row), needed - taken);
        row.runs -= runs;
        if (!row.coming) prints.get(typeId).copyRuns -= runs;
        taken += runs;
      }
      return taken;
    },
    left(typeId) {
      const runs = pool.filter((r) => r.typeId === typeId).reduce((sum, r) => sum + r.runs, 0), coming = pool.filter((r) => r.typeId === typeId && r.coming).reduce((sum, r) => sum + r.runs, 0);
      return Math.min(runs, coming + (prints.get(typeId)?.copyRuns ?? 0));
    },
  };
}

/**
 * Plans every queued invention, oldest first: what to buy, how much to copy, what goes where, what it costs, and what comes out on
 * average. What one job uses, the next can't. As in planQueue(), jobs whose materials were bought come first.
 * @param calculatorIn gives a calculator with these settings changed: buildSystemId and scienceSystemId, for the job fees
 * @param productIn    the same for the calculator that knows what it costs to build with what is invented, by a job's setup
 * @param setupValues  gives the settings of a job's industry setup, by its id
 * @param stock, prints, taken  what planQueue() hands to reserve. All that is used is taken out.
 * @param places       Map(location -> name) of the places they have something
 * @param blueprints   the ones they can use
 * @param copying      [{ typeId, location, runs }], what is being copied right now
 */
export function planInventions(data, calculatorIn, productIn, queue, { stock, prints, taken, places, blueprints, copying, setupValues = () => ({}) }) {
  const named = new Map([...places].map(([id, name]) => [plain(name), id]));
  const systemOf = systemFinder(data), calculators = new Map(), products = new Map();
  const calculatorFor = (setup, system) => {
    const key = `${setup}/${system?.id}`;
    if (!calculators.has(key)) calculators.set(key, calculatorIn({ ...setupValues(setup), ...(system && { buildSystemId: system.id, scienceSystemId: system.id }) }));
    return calculators.get(key);
  };
  const productFor = (setup) => {
    if (!products.has(setup)) products.set(setup, productIn(setupValues(setup)));
    return products.get(setup);
  };
  const copies = createCopies([...blueprints.filter((b) => b.runs !== -1 && !taken.has(b.item_id)).map((b) => ({ typeId: b.type_id, location: b.location, runs: b.runs })),
    ...copying.map((c) => ({ ...c, coming: true }))], prints);
  const name = (id) => data.types.get(id)?.name ?? `Type ${id}`;

  const planOne = (j) => {
    const finished = isFinished(j), useStock = Boolean(j.use_stock), takes = useStock && !finished;
    const recipe = data.recipes.get(j.blueprint_id), options = data.inventions.get(j.blueprint_id);
    const option = options.find((o) => o.sourceId === j.source_id), { sourceId } = option, relic = !isBlueprint(data, sourceId);
    const apart = !relic && j.location !== null && j.copy_location !== null && plain(j.location) !== plain(j.copy_location);
    const placeId = (location, nowhere) => named.get(plain(location)) ?? nowhere;
    const at = j.location === null ? undefined : placeId(j.location, NOWHERE), copyAt = apart ? placeId(j.copy_location, NOWHERE_TO_COPY) : at;
    const copiesAt = j.copy_location ?? j.location, known = (id) => id > 0 ? id : null;
    const system = j.location === null ? undefined : systemOf(j.location), copySystem = copiesAt === null ? undefined : systemOf(copiesAt);
    const calculator = calculatorFor(j.setup, system), copier = calculatorFor(j.setup, copySystem), product = productFor(j.setup);

    // Copies first, because they decide how much there is to copy.
    const here = relic || !takes ? 0 : copies.take(sourceId, j.runs, at);
    const there = apart && takes ? copies.take(sourceId, j.runs - here, copyAt) : 0;
    const short = relic ? 0 : j.runs - here - there;
    // Copied for a job that takes nothing from the hangars, so the others can't use those either
    if (!useStock && !finished && !relic && j.done.includes('copy')) copies.take(sourceId, j.runs, j.done.includes('move') || !apart ? at : copyAt);
    const originals = blueprints.filter((b) => b.type_id === sourceId && b.runs === -1);
    const original = originals.find((b) => copyAt === undefined || b.location === copyAt) ?? originals[0];
    const source = relic ? 'relic' : calculator.blueprintSource(sourceId);
    // What nobody sells as an original can only be used up as copies.
    const toCopy = original || source === 'market' ? short : 0;
    const lacking = short && !original ? [{ step: 'blueprint', use: 'invent', name: name(sourceId), source, runs: j.runs, copyRuns: here + there }] : [];

    const materialsWith = (decryptor) => [...option.materials.map((m) => [m.typeID, m.quantity]), ...(decryptor ? [[decryptor.id, 1]] : []), ...(relic ? [[sourceId, 1]] : [])]
      .map(([typeId, each]) => ({ typeId, name: name(typeId), quantity: each * j.runs }));
    /** What the job costs and what comes out of it, with one decryptor or none */
    const withDecryptor = (decryptor) => {
      const { chance, skills } = calculator.inventionChance(option, decryptor);
      const materials = materialsWith(decryptor), runs = option.runs + (decryptor?.runs ?? 0), me = INVENTED_ME + (decryptor?.me ?? 0);
      const missing = materials.filter((m) => calculator.materialPrice(m.typeId) === null).map((m) => m.name);
      const costs = { materials: materials.reduce((sum, m) => sum + m.quantity * (calculator.materialPrice(m.typeId, m.quantity) ?? 0), 0),
        copying: toCopy * copier.copyingFee(sourceId), invention: j.runs * calculator.inventionFee(j.blueprint_id), shipping: j.shipping };
      const total = missing.length ? null : Object.values(costs).reduce((sum, n) => sum + n, 0);
      // On average, so this isn't a whole number
      const copiesOut = j.runs * chance;
      // Every copy is a job of its own, but the materials are bought for all of them.
      const result = product.evaluateWith(recipe, { me, ready: true }, runs, runs * Math.max(1, copiesOut)), units = copiesOut * result.units;
      const buildCost = total === null || result.buildCost === null || !units ? null : result.buildCost + total / units;
      const { profit } = product.profitAt(result.jita, buildCost);
      return { decryptor, chance, skills, runs, me, materials, missing, costs, total, result, copiesOut, units, buildCost, profit, perRun: total === null || !copiesOut ? null : total / (copiesOut * runs) };
    };
    const all = [null, ...DECRYPTORS].map(withDecryptor);
    const lowest = (key) => all.filter((w) => w[key] !== null).sort((a, b) => a[key] - b[key]);
    const ways = lowest('buildCost');
    const best = ways[0] ?? lowest('perRun')[0] ?? all[0];
    const way = j.decryptor === null ? best : all.find((w) => (w.decryptor?.id ?? 0) === j.decryptor);

    const buying = way.materials.map((m) => {
      const { held, elsewhere } = (takes ? stock : createStock()).take(m.typeId, m.quantity, at);
      const buy = m.quantity - held, { each, ...supply } = calculator.supply(m.typeId, buy || m.quantity), volume = data.types.get(m.typeId)?.volume ?? null;
      return { typeId: m.typeId, name: m.name, needed: m.quantity, held, elsewhere, buy, volume: !buy ? 0 : volume === null ? null : volume * buy, ...supply, each, total: each === null ? null : each * buy, toReact: 0 };
    });
    const time = (each, n) => each ? each * n : null;
    const planned = { id: j.id, setup: j.setup ?? null, blueprintId: j.blueprint_id, name: name(j.blueprint_id), productId: recipe.productId, product: name(recipe.productId), finished, done: j.done, ticked: j.ticked ?? {}, useStock,
      location: j.location, builtAt: known(at), placeKnown: at !== NOWHERE, copyLocation: j.copy_location, copiesAt, copyAt: known(copyAt), copyPlaceKnown: copyAt !== NOWHERE_TO_COPY, apart, systemKnown: Boolean(system), copySystemKnown: Boolean(copySystem),
      facilities: { invention: calculator.facilities.invention, copying: copier.facilities.copying },
      sourceId, source: name(sourceId), relic, sources: options.map((o) => ({ typeId: o.sourceId, name: name(o.sourceId) })),
      decryptor: way.decryptor?.id ?? 0, decryptorName: way.decryptor?.name ?? null, chosen: j.decryptor, best: best.decryptor?.name ?? null,
      decryptors: DECRYPTORS.map((d) => ({ id: d.id, name: d.name })),
      ways: ways.map((w) => ({ decryptor: w.decryptor?.name ?? null, chance: w.chance, runs: w.runs, me: w.me, buildCost: w.buildCost, profit: w.profit, jobProfit: w.profit === null ? null : w.profit * w.units })),
      attempts: j.runs, chance: way.chance, atLeastOne: 1 - (1 - way.chance) ** j.runs, copiesOut: way.copiesOut, runsEach: way.runs, me: way.me, units: way.units, skills: way.skills,
      // here and moving: runs of copies where it is invented, and those still to be brought there. elsewhere: at places this job doesn't use
      copies: relic ? null : { here, there, toCopy, moving: apart ? there + toCopy : 0, elsewhere: finished ? 0 : copies.left(sourceId), perCopy: data.recipes.get(sourceId)?.maxRuns ?? null },
      original: original ? { location: original.location, there: copyAt === undefined || original.location === copyAt, me: original.me } : null,
      lacking, buying, costs: way.costs, total: way.total, missing: way.missing, result: way.result, buildCost: way.buildCost,
      copySeconds: time(option.copyTime, toCopy), seconds: time(option.time, j.runs),
      // The same shape as a build, for stepChecks()
      makes: [], moves: [], reactAt: null, reactsAt: null, build: { typeId: j.blueprint_id, runs: j.runs, materials: way.materials } };
    if (!useStock) keepApart(planned, stock);
    return planned;
  };
  const planned = queue.filter((j) => data.recipes.has(j.blueprint_id) && data.inventions.get(j.blueprint_id)?.some((o) => o.sourceId === j.source_id));
  const first = (j) => j.done.includes('buy') || !j.use_stock;
  const plans = new Map([...planned.filter(first), ...planned.filter((j) => !first(j))].map((j) => [j, planOne(j)]));
  return planned.map((j) => plans.get(j));
}

/**
 * Adds the copies to invent from to the check of a job's materials, counted in runs, and says how many of those to be moved are ready.
 * @param check from stepChecks()
 */
export function withCopies(job, check, jobs, blueprints) {
  if (!check || job.relic) return check;
  const all = blueprints.filter((b) => b.type_id === job.sourceId && b.runs !== -1).map((b) => ({ location: b.location, owner: b.owner, hangar: b.hangar ?? null, units: b.runs,
    containerId: b.container_id, container: b.container_type_id ? b.container_name ?? 'Container' : null, problem: null })).sort((a, b) => b.units - a.units);
  const where = all.filter((w) => w.location === job.builtAt);
  const there = where.reduce((sum, w) => sum + w.units, 0);
  const others = there < job.attempts ? [] : jobs.filter((j) => j !== job && !j.finished && j.sourceId === job.sourceId && j.builtAt === job.builtAt).map((j) => ({ name: j.name, units: j.attempts }));
  const copies = { typeId: job.sourceId, name: job.source, copies: true, needed: job.attempts, there, where, elsewhere: there < job.attempts ? all.filter((w) => w.location !== job.builtAt) : [], shared: job.attempts + others.reduce((sum, o) => sum + o.units, 0) > there ? others : [] };
  return { ...check, ready: check.ready + (there >= job.attempts ? 1 : 0), materials: [copies, ...check.materials] };
}

/** How many runs of copies lie where they are copied, ready to be moved to where a job invents */
export const readyToMove = (job, blueprints) => job.copyAt === null ? 0
  : blueprints.filter((b) => b.type_id === job.sourceId && b.runs !== -1 && b.location === job.copyAt).reduce((sum, b) => sum + b.runs, 0);

/** The copies to invent from that lie where a job copies or invents, or anywhere while no place is filled in: [{ location, copies, runs }] */
export function copiesThere(job, blueprints) {
  if (job.relic) return [];
  const here = blueprints.filter((b) => b.type_id === job.sourceId && b.runs !== -1 && (job.copiesAt === null || job.location === null || [job.builtAt, job.copyAt].includes(b.location)));
  return [...Map.groupBy(here, (b) => b.location)].map(([location, copies]) => ({ location, copies: copies.length, runs: copies.reduce((sum, b) => sum + b.runs, 0) }));
}
