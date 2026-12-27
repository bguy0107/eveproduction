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
