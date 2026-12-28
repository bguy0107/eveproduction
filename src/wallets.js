import { transaction } from './db.js';
import { CHARACTER_WALLET_SCOPE, CORPORATION_WALLETS_SCOPE } from './sso.js';
import { addPoints, DAY, HOUR, pointTimes } from './totals.js';
import { createReader, noteRead } from './reads.js';

export const WALLETS = { table: 'wallet_reads', noun: 'wallets', role: 'Accountant or Director',
  characterScope: CHARACTER_WALLET_SCOPE, corporationScope: CORPORATION_WALLETS_SCOPE };

// EVE keeps giving the same journal and transactions for an hour.
const HISTORY_AGAIN_MS = HOUR;
// How far back EVE's journal goes
const JOURNAL_MS = 30 * DAY;
const HISTORY_RETRY_MS = HOUR / 4;

export function dropWallets(db, owner) {
  for (const table of ['wallets', 'wallet_reads', 'wallet_journal', 'wallet_transactions']) db.prepare(`DELETE FROM ${table} WHERE owner = ?`).run(owner);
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

/** Adds journal lines: every time ISK moved, and why. The ones already saved stay as they are. */
export function saveJournal(db, owner, division, lines) {
  const add = db.prepare(`INSERT INTO wallet_journal VALUES (${Array(15).fill('?').join()}) ON CONFLICT DO NOTHING`);
  transaction(db, () => {
    for (const l of lines) {
      add.run(owner, division, l.id, Date.parse(l.date), l.ref_type, l.amount ?? null, l.balance ?? null, l.first_party_id ?? null, l.second_party_id ?? null,
        l.context_id ?? null, l.context_id_type ?? null, l.description ?? null, l.reason || null, l.tax ?? null, l.tax_receiver_id ?? null);
    }
  });
}

/** Adds what was bought and sold on the market. */
export function saveTransactions(db, owner, division, transactions) {
  const add = db.prepare(`INSERT INTO wallet_transactions VALUES (${Array(12).fill('?').join()}) ON CONFLICT DO NOTHING`);
  transaction(db, () => {
    for (const t of transactions) {
      add.run(owner, division, t.transaction_id, Date.parse(t.date), t.type_id, t.quantity, t.unit_price, t.is_buy ? 1 : 0,
        t.is_personal === undefined ? null : t.is_personal ? 1 : 0, t.client_id, t.location_id, t.journal_ref_id > 0 ? t.journal_ref_id : null);
    }
  });
}

/** What a wallet held at each of these times, oldest first. lines: its journal since the first of them, as [{ at, id, amount, balance }] */
export function balancesAt(times, lines, balanceNow) {
  const known = lines.filter((l) => l.balance !== null).sort((a, b) => a.at - b.at || a.id - b.id);
  let next = 0;
  return times.map((t) => {
    while (next < known.length && known[next].at <= t) next++;
    if (next > 0) return known[next - 1].balance;
    return known.length ? known[0].balance - (known[0].amount ?? 0) : balanceNow; // nothing moved in a wallet without lines
  });
}

/**
 * Reads wallet balances, and saves the journal and the market transactions of every wallet. EVE only keeps those for about a month,
 * so what isn't saved in time is lost.
 */
export function createWalletSync({ db, esi, accounts, log = console.log }) {
  const historyAfter = new Map(); // owner -> when its journal and transactions may be read again

  // Both lists are saved only once they are read up to what was saved before, so a failure halfway can't leave a hole that later looks read.

  async function readJournal(path, token, isSaved) {
    const lines = [];
    for (let page = 1; ; page++) {
      let answer;
      try {
        answer = await esi.request(`${path}?page=${page}`, { token });
      } catch (err) {
        if (page > 1 && err.status === 404) return lines; // the list got shorter while reading it
        throw err;
      }
      const { data, pages } = answer;
      for (const l of data) lines.push(l);
      // EVE doesn't promise an order, so only stop early when the newest did come first.
      const newestFirst = data.length > 1 && data[0].id > data.at(-1).id;
      if (page >= pages || (newestFirst && isSaved(data.at(-1).id))) return lines;
    }
  }

  async function readTransactions(path, token, isSaved) {
    const all = new Map();
    for (let before = null; ;) {
      const { data } = await esi.request(`${path}${before === null ? '' : `?from_id=${before}`}`, { token });
      const size = all.size;
      for (const t of data) all.set(t.transaction_id, t);
      if (all.size === size) return [...all.values()]; // nothing older
      const oldest = data.reduce((low, t) => Math.min(low, t.transaction_id), Infinity);
      if (isSaved(oldest)) return [...all.values()];
      before = oldest;
    }
  }

  async function readHistory(owner, path, token, wallets) {
    if (historyAfter.get(owner) > Date.now()) return;
    historyAfter.set(owner, Date.now() + HISTORY_RETRY_MS);
    const saved = (table, division) => {
      const find = db.prepare(`SELECT 1 FROM ${table} WHERE owner = ? AND division = ? AND id = ?`);
      return (id) => Boolean(find.get(owner, division, id));
    };
    try {
      for (const { division } of wallets) {
        const base = path.startsWith('/corporations/') ? `${path}/wallets/${division}` : `${path}/wallet`;
        saveJournal(db, owner, division, await readJournal(`${base}/journal`, token, saved('wallet_journal', division)));
        saveTransactions(db, owner, division, await readTransactions(`${base}/transactions`, token, saved('wallet_transactions', division)));
      }
      fillTotals(owner, wallets);
      historyAfter.set(owner, Date.now() + HISTORY_AGAIN_MS);
    } catch (err) {
      log(`Reading the wallet history of ${owner} failed: ${err.message}`); // the balances matter more
    }
  }

  /** Adds the total for each past hour that has none. */
  function fillTotals(owner, wallets) {
    const now = Date.now();
    const known = pointTimes(db, owner, 'wallet', now - JOURNAL_MS - HOUR);
    const missing = [];
    // The journal can be an hour old itself, so the last hour isn't filled in.
    for (let t = now - JOURNAL_MS; t <= now - HOUR; t += HOUR) {
      if (!known.some((at) => Math.abs(at - t) < 0.75 * HOUR)) missing.push(t);
    }
    if (!missing.length) return;
    const linesSince = db.prepare('SELECT id, at, amount, balance FROM wallet_journal WHERE owner = ? AND division = ? AND at >= ?');
    const each = wallets.map((w) => balancesAt(missing, linesSince.all(owner, w.division, missing[0]), w.balance));
    addPoints(db, owner, 'wallet', missing.map((at, i) => ({ at, value: each.reduce((sum, list) => sum + list[i], 0) })));
  }

  const sync = createReader({ db, accounts, log, kind: WALLETS, async read(owner, path, token) {
    const wallets = path.startsWith('/corporations/')
      ? (await esi.request(`${path}/wallets`, { token })).data
      : [{ division: 1, balance: (await esi.request(`${path}/wallet`, { token })).data }];
    saveWallets(db, owner, wallets);
    await readHistory(owner, path, token, wallets);
  } });
  return { sync };
}
