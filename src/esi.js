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

export function createEsi({ contact, fetch = globalThis.fetch, wait = sleep }) {
  // When EVE asks us to slow down, every request waits, not only the refused one.
  let pausedUntil = 0;

  async function request(path, { token, method = 'GET', body } = {}) {
    for (let attempt = 1; ; attempt++) {
      const pause = pausedUntil - Date.now();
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
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        if (attempt >= MAX_ATTEMPTS) {
          throw new Error(`Could not reach the EVE API for ${path}: ${err.cause?.message ?? err.message}`);
        }
        await wait(1000 * 2 ** attempt);
        continue;
      }

      if (res.ok) {
        return {
          data: await res.json(),
          pages: Number(res.headers.get('x-pages')) || 1,
          expires: Date.parse(res.headers.get('expires') ?? '') || 0,
        };
      }

      const throttled = res.status === 429 || res.status === 420;
      if (throttled) {
        const seconds =
          Number(res.headers.get('retry-after')) ||
          Number(res.headers.get('x-esi-error-limit-reset')) || 60;
        pausedUntil = Math.max(pausedUntil, Date.now() + seconds * 1000);
      }
      if (attempt < MAX_ATTEMPTS && (throttled || res.status >= 500)) {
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

  /** Reads every page of a list. Calls onPage(rows) for each, in no fixed order. */
  async function eachPage(path, { token, concurrency = 10 } = {}, onPage) {
    const url = (page) => `${path}${path.includes('?') ? '&' : '?'}page=${page}`;
    const first = await request(url(1), { token });
    onPage(first.data);
    let next = 2;
    const worker = async () => {
      while (next <= first.pages) {
        const page = next++;
        try {
          onPage((await request(url(page), { token })).data);
        } catch (err) {
          // The list got shorter while we were reading it.
          if (err.status === 404) continue;
          throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, first.pages - 1) }, worker));
    return { expires: first.expires };
  }

  async function all(path, options) {
    const rows = [];
    const { expires } = await eachPage(path, options, (page) => { for (const r of page) rows.push(r); });
    return { data: rows, expires };
  }

  return { request, eachPage, all };
}
