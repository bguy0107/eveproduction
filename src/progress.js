import { getMeta, setMeta } from './db.js';

// Loads shorter than this are over before a warning could be read.
const WORTH_TELLING_MS = 10_000;
// The time left follows the pace of this many latest steps, because long loads slow down as they go.
// Older history is saved ten days at a time, so one step in ten is slow. Counting whole tens keeps the pace steady.
const RECENT_STEPS = 101;
const MIN_STEPS = 21;

/** Follows the loads people should know about, and estimates when each will be done. */
export function createProgress({ db, now = Date.now }) {
  const running = new Set();
  const lastTook = (name) => Number(getMeta(db, `took:${name}`)) || null;

  /**
   * Notes that a load has begun. names are the parts it consists of: how long each took last time gives a first
   * estimate. A load that counts its steps gets a better one from those.
   */
  function start(kind, names = [kind]) {
    const before = names.map(lastTook);
    const load = { kind, startedAt: now(), left: null, recent: [],
      expectedMs: before.length && !before.includes(null) ? before.reduce((a, b) => a + b, 0) : null };
    running.add(load);
    return {
      /** Counts one step as done, with `left` more to go. */
      step(left) {
        load.left = left;
        load.recent.push(now());
        if (load.recent.length > RECENT_STEPS) load.recent.shift();
      },
      end: () => running.delete(load),
    };
  }

  /** Remembers how long something took, for the next estimate. */
  const took = (name, ms) => setMeta(db, `took:${name}`, Math.round(ms));

  function msLeft(load) {
    const { recent, left, expectedMs, startedAt } = load;
    if (recent.length >= MIN_STEPS) {
      const pace = (recent.at(-1) - recent[0]) / (recent.length - 1);
      // The step under way counts down too, but never below nothing.
      return left * pace - Math.min(now() - recent.at(-1), left ? pace : 0);
    }
    const rest = expectedMs === null ? 0 : startedAt + expectedMs - now();
    return rest > 0 ? rest : null; // running over, so the last time says nothing any more
  }

  /** The loads worth warning about, one per kind: [{ kind, msLeft }]. msLeft is null when there is no telling. */
  function current() {
    const kinds = new Map();
    for (const load of running) {
      const left = msLeft(load);
      if (now() - load.startedAt + (left ?? 0) < WORTH_TELLING_MS) continue;
      const other = kinds.get(load.kind);
      kinds.set(load.kind, other === null || left === null ? null : Math.max(other ?? 0, Math.round(left)));
    }
    return [...kinds].map(([kind, ms]) => ({ kind, msLeft: ms }));
  }

  return { start, took, current };
}
