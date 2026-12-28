/** Runs the background jobs, and knows when each one runs next. */
export function createSchedule() {
  const jobs = new Map(); // name -> { intervalMs, nextAt }

  /** Runs a job now and then again after each interval, never overlapping itself. */
  async function repeat(name, intervalMs, job, retryMs = 60_000) {
    // Stays in the past while the job runs.
    jobs.set(name, { intervalMs, nextAt: Date.now() });
    let failed = false;
    try {
      await job();
    } catch (err) {
      failed = true;
      console.error(`${name} failed: ${err.message}`);
    }
    const delay = failed ? Math.min(retryMs, intervalMs) : intervalMs;
    jobs.set(name, { intervalMs, nextAt: Date.now() + delay });
    setTimeout(repeat, delay, name, intervalMs, job, failed ? retryMs * 2 : 60_000);
  }

  /**
   * Milliseconds until the first run of a job at or after a time, or null if the job isn't scheduled.
   * Zero means it is running or about to.
   */
  function msUntil(name, notBefore = 0) {
    const job = jobs.get(name);
    if (!job) return null;
    const runsToSkip = Math.max(0, Math.ceil((notBefore - job.nextAt) / job.intervalMs));
    return Math.max(0, job.nextAt + runsToSkip * job.intervalMs - Date.now());
  }

  return { repeat, msUntil };
}
