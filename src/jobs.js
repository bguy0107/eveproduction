import { transaction } from './db.js';
import { CHARACTER_JOBS_SCOPE, CORPORATION_JOBS_SCOPE } from './sso.js';
import { isListed } from './inventory.js';
import { createReader, noteRead } from './reads.js';

export const JOBS = { table: 'job_reads', noun: 'jobs', role: 'Factory Manager or Director',
  characterScope: CHARACTER_JOBS_SCOPE, corporationScope: CORPORATION_JOBS_SCOPE };

// EVE's numbers for what a job does. Reactions have had two.
export const ACTIVITIES = {
  1: 'manufacturing', 3: 'time', 4: 'material', 5: 'copying', 7: 'reverse', 8: 'invention', 9: 'reaction', 11: 'reaction',
};
const OPEN = ['active', 'paused', 'ready'];

/** Adds the delivered jobs in a list to those kept. */
export function saveFinishedJobs(db, owner, jobs) {
  const add = db.prepare(`INSERT INTO finished_jobs (owner, job_id, activity_id, blueprint_id, blueprint_type_id, product_type_id, runs, successful_runs,
    cost, installer_id, location_id, started_at, finished_at, licensed_runs, me)
    VALUES (${Array(14).fill('?').join()}, (SELECT me FROM known_blueprints WHERE item_id = ?)) ON CONFLICT DO NOTHING`);
  for (const j of jobs.filter((job) => job.status === 'delivered')) {
    add.run(owner, j.job_id, j.activity_id, j.blueprint_id ?? null, j.blueprint_type_id, j.product_type_id ?? null, j.runs, j.successful_runs ?? null,
      j.cost ?? null, j.installer_id ?? null, j.facility_id ?? null, Date.parse(j.start_date), Date.parse(j.completed_date ?? j.end_date),
      j.licensed_runs ?? null, j.blueprint_id ?? null);
  }
}

/** Replaces an owner's open jobs, notes when that changed anything, and adds the delivered ones to those kept. */
export function saveJobs(db, owner, jobs) {
  const rows = jobs.filter((j) => OPEN.includes(j.status)).sort((a, b) => a.job_id - b.job_id).map((j) => [
    owner, j.job_id, j.activity_id, j.blueprint_type_id, j.product_type_id ?? null, j.runs, j.licensed_runs ?? null,
    j.probability ?? null, j.status, Date.parse(j.start_date), Date.parse(j.end_date), j.facility_id, j.installer_id]);
  transaction(db, () => {
    const before = db.prepare('SELECT * FROM jobs WHERE owner = ? ORDER BY job_id').all(owner).map((r) => Object.values(r));
    const same = JSON.stringify(before) === JSON.stringify(rows);
    if (!same) {
      db.prepare('DELETE FROM jobs WHERE owner = ?').run(owner);
      const add = db.prepare('INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const row of rows) add.run(...row);
    }
    saveFinishedJobs(db, owner, jobs);
    noteRead(db, JOBS, owner, !same);
  });
}

/** Reads industry jobs from EVE. Its answers are up to 5 minutes old, much fresher than those about assets. */
export function createJobSync({ db, esi, accounts, names, log = console.log }) {
  const sync = createReader({ db, accounts, log, kind: JOBS, async read(owner, path, token) {
    // Only the list for a corporation comes in pages.
    const { data: jobs } = path.startsWith('/corporations/')
      ? await esi.all(`${path}/industry/jobs?include_completed=true`, { token, concurrency: 5 }) : await esi.request(`${path}/industry/jobs?include_completed=true`, { token });
    const open = jobs.filter((j) => OPEN.includes(j.status));
    try {
      await names.locations(open.map((j) => j.facility_id), token);
      await names.characters(open.map((j) => j.installer_id));
    } catch (err) {
      log(`Could not look up names for the jobs of ${owner}: ${err.message}`); // the jobs matter more
    }
    saveJobs(db, owner, jobs);
  } });
  return { sync };
}

/** Milliseconds until each of these owners' jobs can be delivered, zero for the ones that already can. Paused ones are left out. */
export const jobWaits = (db, owners, now) => db.prepare(`SELECT status, ends_at FROM jobs
  WHERE owner IN (${owners.map(() => '?').join()}) AND status <> 'paused' GROUP BY job_id`).all(...owners)
  .map((j) => j.status === 'ready' ? 0 : Math.max(0, j.ends_at - now));

/** The jobs of these owners that are running, paused, or waiting to be delivered. */
export function jobRows(db, { types, recipes, systems }, owners, now) {
  const rows = db.prepare(`SELECT jobs.*, locations.name AS location, character_names.name AS installer FROM jobs
    LEFT JOIN locations ON locations.id = location_id LEFT JOIN character_names ON character_names.id = installer_id
    WHERE owner IN (${owners.map(() => '?').join()}) ORDER BY owner`).all(...owners);
  // Should EVE list a job under both its character and corporation, it is still one job, and the corporation's.
  return [...new Map(rows.map((j) => [j.job_id, j])).values()].map((j) => {
    const activity = ACTIVITIES[j.activity_id] ?? 'other';
    // Research and copying work on the blueprint itself.
    const typeId = j.product_type_id ?? j.blueprint_type_id;
    const type = types.get(typeId);
    const recipe = ['manufacturing', 'reaction'].includes(activity) && recipes.get(j.blueprint_type_id);
    return {
      id: j.job_id, owner: j.owner, activity, typeId, name: type?.name ?? `Type ${typeId}`,
      hasPage: isListed(type), runs: j.runs,
      units: recipe && recipe.productId === typeId ? j.runs * recipe.productQuantity : null,
      runsPerCopy: activity === 'copying' ? j.licensed_runs : null,
      chance: activity === 'invention' ? j.probability : null,
      // EVE can go on calling a finished job active until someone delivers it.
      status: j.status === 'active' && j.ends_at <= now ? 'ready' : j.status,
      startsAt: j.starts_at, endsAt: j.ends_at,
      locationId: j.location_id, location: j.location ?? systems.get(j.location_id)?.name ?? null, installer: j.installer,
    };
  });
}
