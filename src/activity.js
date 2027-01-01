const IDLE_MS = 30 * 60_000;

/** Knows whether someone is using the app, so that large loads can take more of the server while nobody is. A start counts as use, because it often follows an update. */
export function createActivity({ now = Date.now, idleMs = IDLE_MS } = {}) {
  let last = now();
  return {
    seen: () => { last = now(); },
    idle: () => now() - last >= idleMs,
  };
}
