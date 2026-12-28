/** Waits for a promise, but no longer than `ms`. The work itself carries on. */
export async function atMost(ms, promise) {
  let timer;
  const timeUp = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
  try {
    return await Promise.race([promise, timeUp]);
  } finally {
    clearTimeout(timer);
  }
}

/** Makes a function that runs a task under a name. Asking for one that is already running shares that run. */
export function sharedRuns() {
  const running = new Map();
  return (name, task) => {
    if (!running.has(name)) running.set(name, task().finally(() => running.delete(name)));
    return running.get(name);
  };
}
