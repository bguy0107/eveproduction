import { transaction } from './db.js';
import { CHARACTER_WALLET_SCOPE, CORPORATION_WALLETS_SCOPE } from './sso.js';
import { addPoints, HOUR, KEPT_FOR_GRAPHS_MS, pointTimes } from './totals.js';
import { createReader, noteRead } from './reads.js';

export const WALLETS = { table: 'wallet_reads', noun: 'wallets', role: 'Accountant or Director',
  characterScope: CHARACTER_WALLET_SCOPE, corporationScope: CORPORATION_WALLETS_SCOPE };

// Of 2,500 lines each. EVE allows 300 tokens in 15 minutes for a corporation's wallets, 2 for each answer.
const JOURNAL_PAGES = 15;
const JOURNAL_RETRY_MS = HOUR;
const JOURNAL_AGAIN_MS = 6 * HOUR;

export function dropWallets(db, owner) {
  db.prepare('DELETE FROM wallets WHERE owner = ?').run(owner);
  db.prepare('DELETE FROM wallet_reads WHERE owner = ?').run(owner);
}

/** wallets: [{ division, balance }]. A character has one, with division 1. */
export function saveWallets(db, owner, wallets) {
  transaction(db, () => {
    const before = new Map(db.prepare('SELECT division, balance FROM wallets WHERE owner = ?').all(owner).map((w) => [w.division, w.balance]));
    const same = before.size === wallets.length && wallets.every((w) => before.get(w.division) === w.balance);
    if (!same) {
      db.prepare('DELETE FROM wallets WHERE owner = ?').run(owner);
      const add = db.prepare('INSERT INTO wallets VALUES (?, ?, ?)');
      for (const w of wallets) add.run(owner, w.division, w.balance);
    }
    noteRead(db, WALLETS, owner, !same);
  });
}

/**
 * What a wallet held at each of these times, oldest first, from its journal. journal: { rows, from }, from being how far back
 * it is complete. Times before that give null.
 */
export function balancesAt(times, { rows, from }, balanceNow) {
  const lines = rows.filter((r) => typeof r.balance === 'number')
    .map((r) => ({ at: Date.parse(r.date), id: r.id, balance: r.balance, before: r.balance - (r.amount ?? 0) }))
    .sort((a, b) => a.at - b.at || a.id - b.id);
  let next = 0;
  return times.map((t) => {
    while (next < lines.length && lines[next].at <= t) next++;
    if (next > 0) return lines[next - 1].balance;
    if (t < from) return null;
    return lines.length ? lines[0].before : balanceNow; // nothing moved in a wallet without lines
  });
}

/** Reads wallet balances. EVE also keeps a month of every wallet's journal, which fills in the hours the app didn't see. */
export function createWalletSync({ db, esi, accounts, log = console.log }) {
  const journalAfter = new Map(); // owner -> when its journal may be read again

  async function readJournal(path, token, since) {
    const rows = [];
    for (let page = 1; ; page++) {
      const { data, pages } = await esi.request(`${path}?page=${page}`, { token });
      rows.push(...data);
      const newestFirst = data.length > 1 && data[0].id > data.at(-1).id;
      if (page >= pages || (newestFirst && Date.parse(data.at(-1).date) < since)) return { rows, from: since };
      if (page >= JOURNAL_PAGES) return { rows, from: Math.min(...rows.map((r) => Date.parse(r.date))) };
    }
  }

  /** Adds the total for each past hour that has none. */
  async function fillHistory(owner, path, token, wallets) {
    const now = Date.now();
    if (journalAfter.get(owner) > now) return;
    const known = pointTimes(db, owner, 'wallet');
    const missing = [];
    // The journal can be an hour old itself, so the last hour isn't filled in.
    for (let t = now - KEPT_FOR_GRAPHS_MS; t <= now - HOUR; t += HOUR) {
      if (!known.some((at) => Math.abs(at - t) < 0.75 * HOUR)) missing.push(t);
    }
    if (!missing.length) return;
    journalAfter.set(owner, now + JOURNAL_RETRY_MS);
    try {
      const each = [];
      for (const w of wallets) {
        const journal = await readJournal(path.startsWith('/corporations/') ? `${path}/wallets/${w.division}/journal` : `${path}/wallet/journal`, token, missing[0]);
        each.push(balancesAt(missing, journal, w.balance));
      }
      addPoints(db, owner, 'wallet', missing.map((at, i) => {
        const parts = each.map((list) => list[i]);
        return { at, value: parts.includes(null) ? null : parts.reduce((a, b) => a + b, 0) };
      }).filter((p) => p.value !== null));
      journalAfter.set(owner, now + JOURNAL_AGAIN_MS);
    } catch (err) {
      log(`Reading the wallet journal of ${owner} failed: ${err.message}`); // the balances matter more
    }
  }

  const sync = createReader({ db, accounts, log, kind: WALLETS, async read(owner, path, token) {
    const wallets = path.startsWith('/corporations/')
      ? (await esi.request(`${path}/wallets`, { token })).data
      : [{ division: 1, balance: (await esi.request(`${path}/wallet`, { token })).data }];
    saveWallets(db, owner, wallets);
    await fillHistory(owner, path, token, wallets);
  } });
  return { sync };
}
