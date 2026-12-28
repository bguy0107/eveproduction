import { transaction } from './db.js';
import { CHARACTER_JOBS_SCOPE, CORPORATION_JOBS_SCOPE } from './sso.js';
import { isListed } from './inventory.js';
import { sharedRuns } from './patience.js';

// EVE's numbers for what a job does. Reactions have had two.
const ACTIVITIES = {
  1: 'manufacturing', 3: 'time', 4: 'material', 5: 'copying', 7: 'reverse', 8: 'invention', 9: 'reaction', 11: 'reaction',
};
const OPEN = ['active', 'paused', 'ready'];

const canRead = (row, scope) => Boolean(row.refresh_token) && row.scopes.split(' ').includes(scope);

/** Replaces an owner's jobs, and notes when that changed anything. */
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
    const now = Date.now();
    db.prepare(`INSERT INTO job_reads VALUES (?, ?, ?, NULL) ON CONFLICT (owner) DO UPDATE SET read_at = excluded.read_at,
      changed_at = CASE WHEN ? AND read_at IS NOT NULL THEN changed_at ELSE excluded.changed_at END, error = NULL`)
      .run(owner, now, now, same ? 1 : 0);
  });
}

/** Reads industry jobs from EVE. Its answers are up to 5 minutes old, much fresher than those about assets. */
export function createJobSync({ db, esi, accounts, names, log = console.log }) {
  const once = sharedRuns();

  const failed = (owner, message) => db.prepare(`INSERT INTO job_reads VALUES (?, NULL, NULL, ?)
    ON CONFLICT (owner) DO UPDATE SET error = excluded.error`).run(owner, message);

  async function store(owner, jobs, token) {
    try {
      await names.locations(jobs.map((j) => j.facility_id), token);
      await names.characters(jobs.map((j) => j.installer_id));
    } catch (err) {
      log(`Could not look up names for the jobs of ${owner}: ${err.message}`); // the jobs matter more
    }
    saveJobs(db, owner, jobs);
  }

  const readCharacter = (row) => once(`char:${row.id}`, async () => {
    try {
      const token = await accounts.accessToken(row.id);
      const { data } = await esi.request(`/characters/${row.id}/industry/jobs`, { token });
      await store(`char:${row.id}`, data, token);
    } catch (err) {
      log(`Reading jobs failed for character ${row.id}: ${err.message}`);
      failed(`char:${row.id}`, err.message);
    }
  });

  const readCorporation = (corporationId, readers) => once(`corp:${corporationId}`, async () => {
    let problem;
    for (const reader of readers) {
      try {
        const token = await accounts.accessToken(reader.id);
        const { data } = await esi.all(`/corporations/${corporationId}/industry/jobs`, { token, concurrency: 5 });
        return await store(`corp:${corporationId}`, data, token);
      } catch (err) {
        log(`Reading jobs failed for corporation ${corporationId} with character ${reader.id}: ${err.message}`);
        problem = err.status === 403
          ? `EVE refused to give ${reader.name} the corporation’s jobs. Check that ${reader.name} has the Factory Manager or Director role in game.`
          : err.message;
      }
    }
    failed(`corp:${corporationId}`, problem);
  });

  /** Reads the jobs of one user's characters and the corporations they direct, or everyone's. */
  async function sync(userId = null) {
    const rows = db.prepare('SELECT * FROM characters WHERE ? IS NULL OR user_id = ? ORDER BY id').all(userId, userId);
    for (const row of rows.filter((r) => canRead(r, CHARACTER_JOBS_SCOPE))) await readCharacter(row);
    const readers = rows.filter((r) => r.is_director && canRead(r, CORPORATION_JOBS_SCOPE));
    for (const [corporationId, directors] of Map.groupBy(readers, (r) => r.corporation_id)) {
      await readCorporation(corporationId, directors);
    }
  }

  return { sync };
}

const readOf = (db, owner) => db.prepare('SELECT * FROM job_reads WHERE owner = ?').get(owner);

/** Changes when any of these owners' jobs do. */
export const jobsVersion = (db, owners) => owners.map((o) => `${o}@${readOf(db, o)?.changed_at ?? ''}`).join();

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
      location: j.location ?? systems.get(j.location_id)?.name ?? null, installer: j.installer,
    };
  });
}

/** What stands in the way of seeing all jobs: logins from before the app read jobs, expired ones, and refusals. */
export function jobProblems(db, accounts, userId) {
  const characters = accounts.userCharacters(userId);
  const corporations = accounts.visibleCorporations(userId);
  const directorsOf = (id) => db.prepare('SELECT * FROM characters WHERE corporation_id = ? AND is_director = 1').all(id);
  const unread = corporations.filter((c) => !directorsOf(c.id).some((d) => canRead(d, CORPORATION_JOBS_SCOPE)));

  const logins = characters.map((c) => ({
    name: c.name, expired: !c.refresh_token, own: !canRead(c, CHARACTER_JOBS_SCOPE),
    corporation: c.is_director ? unread.find((u) => u.id === c.corporation_id)?.name ?? null : null,
    // A plain login would not replace one that covers the corporation.
    corp: Boolean(c.is_director) || accounts.wantsCorporation(c),
  })).filter((l) => l.own || l.corporation);
  const readable = [
    ...characters.filter((c) => canRead(c, CHARACTER_JOBS_SCOPE)).map((c) => ({ owner: `char:${c.id}`, name: c.name })),
    ...corporations.filter((c) => !unread.includes(c)).map((c) => ({ owner: `corp:${c.id}`, name: c.name })),
  ].map((o) => ({ name: o.name, read: readOf(db, o.owner) }));
  return {
    logins,
    // Someone else has to sign in again for these.
    waiting: unread.filter((c) => !c.director).map((c) => c.name),
    errors: readable.filter((o) => o.read?.error).map((o) => ({ name: o.name, error: o.read.error, readAt: o.read.read_at })),
    reading: readable.filter((o) => !o.read).map((o) => o.name),
  };
}
