/**
 * When the ticked steps of the build and invention queues are done, from the jobs that run in the game.
 *
 * EVE doesn't say which queue a job belongs to, so it goes by what it makes and where. Until EVE lists the job, which can take a few
 * minutes, there is an estimate from the moment someone ticked the step.
 */
import { ACTIVITIES } from './jobs.js';

const MAKING = ['manufacturing', 'reaction'];

/** Notes in a job's ticked when a step was ticked: { step: ms }. Unticking takes it out. */
export function noteTick(ticked, step, isDone, now = Date.now()) {
  const { [step]: _, ...rest } = ticked;
  return isDone ? { ...rest, [step]: now } : rest;
}

/** What to look for, for each ticked step of a queued build that is a job in the game. runs: null when the plan no longer tells how many it was */
export function buildAsks(data, job) {
  const asks = [], ask = (step, what) => job.done.includes(step) && asks.push({ step, tickedAt: job.ticked[step] ?? null, seconds: null, runs: null, ...what });
  // null for anywhere, and undefined for a place where they have nothing, so no jobs either
  const buildsAt = job.location === null ? null : job.builtAt ?? undefined, reactsAt = job.reactsAt === null ? null : job.reactAt ?? undefined;
  if (job.blueprint?.source === 'invention') ask('blueprint', { activity: 'invention', typeId: job.blueprintId, name: job.blueprint.name, place: job.inventLocation === null ? null : job.inventAt ?? undefined });
  for (const step of job.done.filter((s) => s.startsWith('make/'))) {
    const typeId = Number(step.slice(5)), line = job.makes.find((m) => m.step === step), activity = data.recipeByProduct.get(typeId)?.kind;
    // What is being made already counts as something they have, for a job that uses that. Then the plan has less left to make, or nothing.
    ask(step, { activity, typeId, name: data.types.get(typeId)?.name ?? `Type ${typeId}`, place: activity === 'reaction' ? reactsAt : buildsAt, runs: line && !job.useStock ? line.runs : null, seconds: line?.seconds ?? null });
  }
  ask('build', { activity: job.build.kind, typeId: job.build.typeId, name: data.types.get(job.build.typeId)?.name, place: buildsAt, runs: job.build.runs, seconds: job.build.seconds });
  return asks;
}

/** The same for a queued invention. Copying counts in runs of copies. */
export function inventionAsks(job) {
  const asks = [], ask = (step, what) => job.done.includes(step) && asks.push({ step, tickedAt: job.ticked[step] ?? null, ...what });
  if (!job.relic) ask('copy', { activity: 'copying', typeId: job.sourceId, name: job.source, place: job.copiesAt === null ? null : job.copyAt ?? undefined, runs: null, seconds: job.copySeconds });
  ask('invent', { activity: 'invention', typeId: job.blueprintId, name: job.name, place: job.location === null ? null : job.builtAt ?? undefined, runs: job.attempts, seconds: job.seconds });
  return asks;
}

/** The delivered jobs of these owners, in the shape of jobRows() */
export const deliveredJobs = (db, owners, since) => [...new Map(db.prepare(`SELECT * FROM finished_jobs WHERE finished_at >= ? AND owner IN (${owners.map(() => '?').join()})`).all(since, ...owners)
  .map((j) => [j.job_id, { id: j.job_id, activity: ACTIVITIES[j.activity_id], typeId: j.product_type_id ?? j.blueprint_type_id, runs: j.runs, runsPerCopy: j.licensed_runs, status: 'delivered',
    startsAt: j.started_at, endsAt: j.finished_at, locationId: j.location_id }])).values()];

/**
 * Finds the jobs of each ticked step. A job belongs to one step at most: the one that was ticked closest to when it started.
 * @param asks from buildAsks() and inventionAsks(), of everything in both queues
 * @param jobs from jobRows() and deliveredJobs()
 * @returns Map(ask -> { state, endsAt, runs, of }), without steps there is nothing to say about. state: 'running', 'paused', 'ready' to deliver,
 *          'delivered', or 'estimate' when no job was found. endsAt: when the last one ends. runs, of: when fewer runs were started than it takes
 */
export function findStepJobs(asks, jobs, now) {
  const runsOf = (j) => j.activity === 'copying' ? j.runs * (j.runsPerCopy ?? 1) : j.runs;
  const fits = (a, j) => j.activity === a.activity && j.typeId === a.typeId && (a.place === null || j.locationId === a.place)
    // What was delivered before someone ticked the step was for something else.
    && (j.status !== 'delivered' || (a.tickedAt !== null && j.endsAt >= a.tickedAt));
  const found = new Map(asks.map((a) => [a, []])), covered = (a) => found.get(a).reduce((sum, j) => sum + runsOf(j), 0);
  const pairs = asks.flatMap((ask) => jobs.filter((j) => fits(ask, j)).map((job) => ({ ask, job, apart: Math.abs(job.startsAt - (ask.tickedAt ?? 0)) }))).sort((a, b) => a.apart - b.apart || a.job.id - b.job.id);
  const taken = new Set();
  for (const { ask, job } of pairs) {
    if (taken.has(job.id) || (ask.runs !== null && covered(ask) >= ask.runs)) continue;
    found.get(ask).push(job);
    taken.add(job.id);
  }
  const finishes = new Map();
  for (const [ask, mine] of found) {
    const open = mine.filter((j) => j.status !== 'delivered'), runs = covered(ask), part = ask.runs !== null && runs < ask.runs ? { runs, of: ask.runs } : {};
    const state = ['paused', 'active'].find((s) => open.some((j) => j.status === s)) ?? (open.length ? 'ready' : 'delivered');
    if (mine.length) finishes.set(ask, { state: state === 'active' ? 'running' : state, endsAt: Math.max(...(open.length ? open : mine).map((j) => j.endsAt)), ...part });
    else if (ask.tickedAt !== null && ask.seconds && ask.tickedAt + ask.seconds * 1000 > now) finishes.set(ask, { state: 'estimate', endsAt: ask.tickedAt + ask.seconds * 1000 });
  }
  return finishes;
}
