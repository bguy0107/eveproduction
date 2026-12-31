import { ACTIVITIES } from './jobs.js';
import { SKILLS_SCOPE } from './sso.js';

/*
 * How many jobs a character can have at once, by EVE's rules: one of each kind, and one more for each level of two skills.
 * A job keeps its slot until it is delivered, whether it was started for the character or for its corporation.
 */
const SKILLS = {
  manufacturing: [3387, 24625], // Mass Production, Advanced Mass Production
  science: [3406, 24624], // Laboratory Operation, Advanced Laboratory Operation
  reaction: [45748, 45749], // Mass Reactions, Advanced Mass Reactions
};
const KINDS = Object.keys(SKILLS);
const kindOf = (activityId) => {
  const activity = ACTIVITIES[activityId];
  return !activity || KINDS.includes(activity) ? activity : 'science';
};

const isNpcCorporation = (id) => id >= 1_000_000 && id < 2_000_000; // these have no jobs

/**
 * The job slots of these characters. For each kind: total, null while the skills aren't known, and the jobs in them.
 * jobsKnown: whether the character's own jobs were ever read. corporationUnread: whether it can have jobs for its corporation that the app can't see
 */
export function jobSlots(db, characters) {
  const wasRead = db.prepare('SELECT 1 FROM job_reads WHERE owner = ? AND read_at IS NOT NULL');
  // Should EVE list a job under both its character and corporation, it still takes one slot.
  const jobsOf = db.prepare('SELECT activity_id, status, ends_at FROM jobs WHERE installer_id = ? GROUP BY job_id ORDER BY ends_at, job_id');
  return characters.map((c) => {
    const levels = c.skill_levels ? JSON.parse(c.skill_levels) : null;
    const jobs = jobsOf.all(c.id);
    return {
      id: c.id, name: c.name, jobsKnown: Boolean(wasRead.get(`char:${c.id}`)),
      corporationUnread: Boolean(c.corporation_id) && !isNpcCorporation(c.corporation_id) && !wasRead.get(`corp:${c.corporation_id}`),
      needsLogin: !levels && !(c.refresh_token && c.scopes.split(' ').includes(SKILLS_SCOPE)),
      slots: Object.fromEntries(KINDS.map((kind) => [kind, {
        total: levels && SKILLS[kind].reduce((sum, id) => sum + (levels[id] ?? 0), 1),
        jobs: jobs.filter((j) => kindOf(j.activity_id) === kind).map((j) => ({ status: j.status, endsAt: j.ends_at })),
      }])),
    };
  });
}
