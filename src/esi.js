const BASE = 'https://esi.evetech.net';
// Pins the API's behaviour to this date, so later changes can't break the app.
// Move it forward deliberately, after reading the ESI changelog.
const COMPATIBILITY_DATE = '2026-11-19';
const MAX_ATTEMPTS = 5;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class EsiError extends Error {
  constructor(status, path, detail) {
    super(`EVE API answered ${status} for ${path}${detail ? `: ${detail}` : ''}`);
    this.status = status;
  }
}

export const userAgent = (contact) =>
  `EVE-Production-Manager/0.1${contact ? ` (${contact.replace(/[^\x20-\x7e]/g, '')})` : ''}`;

/**
 * Requests that share an allowance at EVE: the same kind of request, by the same character. The ids in the
 * path don't matter, so /markets/10000002/history counts as /markets/{id}/history.
 */
const allowanceOf = (path, token) => `${path.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/{id}')} ${token ?? ''}`;

export function createEsi({ contact, fetch = globalThis.fetch, wait = sleep }) {
  // 429 means one allowance is used up, so only requests that share it wait.
  const pauses = new Map(); // allowance -> time it ends
  // 420 means too many errors overall. EVE then refuses everything, so every request waits.
  let allPausedUntil = 0;

  function pausedUntil(allowance) {
    const until = pauses.get(allowance) ?? 0;
    if (until <= Date.now()) pauses.delete(allowance);
    return Math.max(until, allPausedUntil);
  }

  /** once: gives up at the first problem, for things that are no use when they happen late. */
  async function request(path, { token, method = 'GET', body, once = false } = {}) {
    const maxAttempts = once ? 1 : MAX_ATTEMPTS;
    const allowance = allowanceOf(path, token);
    for (let attempt = 1; ; attempt++) {
      const pause = pausedUntil(allowance) - Date.now();
      if (pause > 0 && once) throw new EsiError(429, path, 'too many requests');
      if (pause > 0) await wait(pause);

      let res;
      try {
        res = await fetch(BASE + path, {
          method,
          headers: {
            Accept: 'application/json',
            'User-Agent': userAgent(contact),
            'X-Compatibility-Date': COMPATIBILITY_DATE,
            ...(token && { Authorization: `Bearer ${token}` }),
            ...(body && { 'Content-Type': 'application/json' }),
          },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(once ? 10_000 : 30_000),
        });
      } catch (err) {
        if (attempt >= maxAttempts) {
          throw new Error(`Could not reach the EVE API for ${path}: ${err.cause?.message ?? err.message}`);
        }
        await wait(1000 * 2 ** attempt);
        continue;
      }

      if (res.ok) {
        return {
          data: res.status === 204 ? null : await res.json(),
          pages: Number(res.headers.get('x-pages')) || 1,
          expires: Date.parse(res.headers.get('expires') ?? '') || 0,
          // How long EVE keeps giving this same answer, by its own clock. Zero when it doesn't say.
          freshFor: Math.max(0, Date.parse(res.headers.get('expires') ?? '') - Date.parse(res.headers.get('date') ?? '')) || 0,
        };
      }

      const throttled = res.status === 429 || res.status === 420;
      if (throttled) {
        const seconds =
          Number(res.headers.get('retry-after')) ||
          Number(res.headers.get('x-esi-error-limit-reset')) || 60;
        const until = Date.now() + seconds * 1000;
        if (res.status === 420) allPausedUntil = Math.max(allPausedUntil, until);
        else pauses.set(allowance, Math.max(pauses.get(allowance) ?? 0, until));
      }
      if (attempt < maxAttempts && (throttled || res.status >= 500)) {
        await res.body?.cancel();
        if (!throttled) await wait(1000 * 2 ** attempt);
        continue;
      }
      const text = await res.text().catch(() => '');
      let detail = text.slice(0, 200);
      try { detail = JSON.parse(text).error ?? detail; } catch { /* not JSON */ }
      throw new EsiError(res.status, path, detail);
    }
  }

  /** Reads every page of a list. Calls onPage(rows, pages) for each, in no fixed order. */
  async function eachPage(path, { token, concurrency = 10 } = {}, onPage) {
    const url = (page) => `${path}${path.includes('?') ? '&' : '?'}page=${page}`;
    const first = await request(url(1), { token });
    onPage(first.data, first.pages);
    let next = 2;
    const worker = async () => {
      while (next <= first.pages) {
        const page = next++;
        try {
          onPage((await request(url(page), { token })).data, first.pages);
        } catch (err) {
          // The list got shorter while we were reading it.
          if (err.status === 404) continue;
          throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, first.pages - 1) }, worker));
    return { expires: first.expires, freshFor: first.freshFor };
  }

  async function all(path, options) {
    const rows = [];
    const { expires, freshFor } = await eachPage(path, options, (page) => { for (const r of page) rows.push(r); });
    return { data: rows, expires, freshFor };
  }

  return { request, eachPage, all };
}
