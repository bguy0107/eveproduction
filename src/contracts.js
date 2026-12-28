import { transaction } from './db.js';
import { CHARACTER_CONTRACTS_SCOPE, CORPORATION_CONTRACTS_SCOPE } from './sso.js';
import { isListed } from './inventory.js';
import { createReader, noteRead } from './reads.js';

export const CONTRACTS = { table: 'contract_reads', noun: 'contracts', role: 'Director',
  characterScope: CHARACTER_CONTRACTS_SCOPE, corporationScope: CORPORATION_CONTRACTS_SCOPE };

// Always in this order, so the same contract is always saved as the same text.
const FIELDS = ['contract_id', 'type', 'status', 'availability', 'title', 'for_corporation', 'issuer_id', 'issuer_corporation_id',
  'assignee_id', 'acceptor_id', 'start_location_id', 'end_location_id', 'price', 'reward', 'collateral', 'buyout', 'volume',
  'days_to_complete', 'date_issued', 'date_expired', 'date_accepted', 'date_completed'];

// EVE allows 600 tokens in 15 minutes for all contract requests of a character, and as many again for its corporation.
// An answer costs 2 and a refusal 5. Details stop well short of that, so there is always room for the list itself.
const WINDOW_MS = 15 * 60_000;
const DETAIL_TOKENS = 400;
const ANSWER = 2, REFUSAL = 5;
const AT_ONCE = 5;

const RETRY_ITEMS_MS = 24 * 3600_000;
// How long EVE repeats the same answer about bids
const BIDS_MS = { char: 5 * 60_000, corp: 3600_000 };

const dropOrphans = (db) => {
  for (const table of ['contract_details', 'contract_items', 'contract_bids']) {
    db.exec(`DELETE FROM ${table} WHERE contract_id NOT IN (SELECT contract_id FROM contracts)`);
  }
};

export function dropContracts(db, owner) {
  db.prepare('DELETE FROM contracts WHERE owner = ?').run(owner);
  db.prepare('DELETE FROM contract_reads WHERE owner = ?').run(owner);
  dropOrphans(db);
}

/** Replaces an owner's contracts. Says whether that changed anything. */
export function saveContracts(db, owner, contracts) {
  const rows = new Map(contracts.map((c) => [c.contract_id, JSON.stringify(c, FIELDS)]));
  return transaction(db, () => {
    const before = new Map(db.prepare('SELECT contract_id, data FROM contracts WHERE owner = ?').all(owner).map((r) => [r.contract_id, r.data]));
    if (before.size === rows.size && [...rows].every(([id, data]) => before.get(id) === data)) return false;
    db.prepare('DELETE FROM contracts WHERE owner = ?').run(owner);
    const add = db.prepare('INSERT INTO contracts VALUES (?, ?, ?)');
    for (const [id, data] of rows) add.run(owner, id, data);
    dropOrphans(db);
    return true;
  });
}

/** items: what EVE lists, or null when it won't say */
export function saveContractItems(db, contractId, items) {
  transaction(db, () => {
    db.prepare('DELETE FROM contract_items WHERE contract_id = ?').run(contractId);
    const add = db.prepare('INSERT OR REPLACE INTO contract_items VALUES (?, ?, ?, ?, ?, ?)');
    for (const i of items ?? []) add.run(contractId, i.record_id, i.type_id, i.quantity, i.is_included ? 1 : 0, i.raw_quantity ?? null);
    db.prepare(`INSERT INTO contract_details VALUES (?, ?, ?, NULL)
      ON CONFLICT (contract_id) DO UPDATE SET items_at = excluded.items_at, items_known = excluded.items_known`)
      .run(contractId, Date.now(), items ? 1 : 0);
  });
}

/** Says whether there are new bids. */
export function saveContractBids(db, contractId, bids) {
  return transaction(db, () => {
    const add = db.prepare('INSERT OR IGNORE INTO contract_bids VALUES (?, ?, ?, ?, ?)');
    let added = 0;
    for (const b of bids) added += Number(add.run(contractId, b.bid_id, b.bidder_id, b.amount, Date.parse(b.date_bid)).changes);
    db.prepare(`INSERT INTO contract_details VALUES (?, NULL, 0, ?)
      ON CONFLICT (contract_id) DO UPDATE SET bids_at = excluded.bids_at`).run(contractId, Date.now());
    return added > 0;
  });
}

/** Reads contracts from EVE, then what is in them and the bids on auctions. What is in a contract never changes, so that is read once. */
export function createContractSync({ db, esi, accounts, names, log = console.log }) {
  const spent = new Map(); // allowance -> [{ at, tokens }]
  const left = (allowance) => {
    const recent = (spent.get(allowance) ?? []).filter((s) => s.at > Date.now() - WINDOW_MS);
    spent.set(allowance, recent);
    return DETAIL_TOKENS - recent.reduce((sum, s) => sum + s.tokens, 0);
  };
  const spend = (allowance, tokens) => spent.get(allowance).push({ at: Date.now(), tokens });

  /** The details still to be read, the most useful ones first. */
  function missing(owner, contracts) {
    const now = Date.now();
    const detail = db.prepare('SELECT * FROM contract_details WHERE contract_id = ?');
    const every = BIDS_MS[owner.split(':')[0]];
    const open = (c) => ['outstanding', 'in_progress'].includes(c.status);
    return [...contracts].sort((a, b) => open(b) - open(a) || Date.parse(b.date_issued) - Date.parse(a.date_issued)).flatMap((c) => {
      const known = detail.get(c.contract_id);
      const items = !known?.items_at || (!known.items_known && known.items_at < now - RETRY_ITEMS_MS);
      // The last look comes after EVE has stopped repeating an answer from before the end.
      const bids = c.type === 'auction' && (!known?.bids_at ||
        (known.bids_at <= now - every && known.bids_at < Date.parse(c.date_expired) + every));
      return [items && { id: c.contract_id, what: 'items' }, bids && { id: c.contract_id, what: 'bids' }].filter(Boolean);
    });
  }

  /** Says whether it learned anything. When the allowance is used up, the rest waits for the next run. */
  async function readDetails(owner, path, contracts, token, allowance) {
    const queue = missing(owner, contracts);
    let changed = false, stopped = false;
    const worker = async () => {
      while (queue.length && !stopped && left(allowance) >= REFUSAL) {
        const { id, what } = queue.shift();
        const url = `${path}/contracts/${id}/${what}`;
        spend(allowance, ANSWER);
        try {
          if (what === 'items') {
            saveContractItems(db, id, (await esi.request(url, { token })).data);
            changed = true;
          } else {
            const { data } = path.startsWith('/corporations/') ? await esi.all(url, { token }) : await esi.request(url, { token });
            if (saveContractBids(db, id, data)) changed = true;
          }
        } catch (err) {
          spend(allowance, REFUSAL - ANSWER);
          if (![403, 404].includes(err.status)) {
            stopped = true;
            log(`Contract details failed for ${owner}: ${err.message}`);
          } else if (what === 'items') {
            saveContractItems(db, id, null);
            changed = true;
          } else {
            saveContractBids(db, id, []);
          }
        }
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    return changed;
  }

  async function nameEverything(owner, contracts, token) {
    try {
      await names.locations(contracts.flatMap((c) => [c.start_location_id, c.end_location_id]).filter(Boolean), token);
      const bidders = db.prepare(`SELECT DISTINCT bidder_id AS id FROM contract_bids
        WHERE contract_id IN (SELECT contract_id FROM contracts WHERE owner = ?)`).all(owner).map((b) => b.id);
      await names.characters([...bidders, ...contracts.flatMap((c) =>
        [c.issuer_id, c.issuer_corporation_id, c.assignee_id, c.acceptor_id])].filter(Boolean));
    } catch (err) {
      log(`Could not look up names for the contracts of ${owner}: ${err.message}`); // the contracts matter more
    }
  }

  const sync = createReader({ db, accounts, log, kind: CONTRACTS, async read(owner, path, token, characterId) {
    const { data } = await esi.all(`${path}/contracts`, { token, concurrency: 5 });
    const changed = saveContracts(db, owner, data);
    await nameEverything(owner, data, token);
    // Shows the list now, because the details can take a while.
    noteRead(db, CONTRACTS, owner, changed);
    if (await readDetails(owner, path, data, token, `${characterId}/${owner.split(':')[0]}`)) {
      await nameEverything(owner, data, token); // whoever placed a bid
      noteRead(db, CONTRACTS, owner, true);
    }
  } });
  return { sync };
}

/** Milliseconds until each open contract of these owners expires. Open ones wait for someone to accept them. */
export const openContracts = (db, owners, now) => db.prepare(`SELECT data ->> '$.date_expired' AS expires FROM contracts
  WHERE owner IN (${owners.map(() => '?').join()}) AND data ->> '$.status' = 'outstanding' GROUP BY contract_id`).all(...owners)
  .map((c) => Date.parse(c.expires) - now).filter((ms) => ms > 0);

/** One row per contract these owners take part in, with the names of everyone and every place in it. */
function readContracts(db, { systems }, owners, onlyId = null) {
  const personName = db.prepare('SELECT name FROM character_names WHERE id = ?');
  const placeName = db.prepare('SELECT name FROM locations WHERE id = ?');
  const remember = (look) => {
    const known = new Map();
    return (id) => {
      if (!id) return null;
      if (!known.has(id)) known.set(id, look(id));
      return known.get(id);
    };
  };
  const person = remember((id) => personName.get(id)?.name ?? 'Unknown name');
  const place = remember((id) => placeName.get(id)?.name ?? systems.get(id)?.name ?? 'Unknown location');
  const time = (text) => text ? Date.parse(text) : null;

  const rows = db.prepare(`SELECT contracts.*, items_at, items_known FROM contracts LEFT JOIN contract_details USING (contract_id)
    WHERE owner IN (${owners.map(() => '?').join()}) AND (? IS NULL OR contract_id = ?) ORDER BY owner`).all(...owners, onlyId, onlyId);
  // Characters and their corporation can be in the same contract.
  return [...Map.groupBy(rows, (r) => r.contract_id).values()].map((same) => {
    const c = JSON.parse(same[0].data);
    const accepted = time(c.date_accepted);
    return {
      id: c.contract_id, owners: same.map((r) => r.owner), type: c.type, status: c.status, availability: c.availability, title: c.title?.trim() || null,
      issuer: person(c.issuer_id), issuerCorporation: person(c.issuer_corporation_id), forCorporation: c.for_corporation,
      assignee: person(c.assignee_id), acceptor: person(c.acceptor_id),
      from: place(c.start_location_id), to: place(c.end_location_id),
      price: c.price ?? null, reward: c.reward ?? null, collateral: c.collateral ?? null, buyout: c.buyout ?? null, volume: c.volume ?? null,
      days: c.days_to_complete ?? null, issuedAt: time(c.date_issued), expiresAt: time(c.date_expired), acceptedAt: accepted,
      dueAt: c.type === 'courier' && accepted && c.days_to_complete ? accepted + c.days_to_complete * 86_400_000 : null,
      completedAt: time(c.date_completed),
      itemsState: !same[0].items_at ? 'pending' : same[0].items_known ? 'known' : 'hidden',
    };
  });
}

/** The same kind of thing on several lines of a contract, or in several stacks, is one row here. jitaPrice(typeId) -> { jita, estimate } */
export function describeItems(items, types, jitaPrice) {
  const rows = Map.groupBy(items, (i) => `${i.type_id}/${i.included}/${i.raw_quantity === -2}`);
  return [...rows.values()].map((same) => {
    const [{ type_id: typeId, included, raw_quantity: raw }] = same;
    const type = types.get(typeId);
    const quantity = same.reduce((sum, i) => sum + i.quantity, 0);
    const copy = raw === -2;
    // The market only sells originals, so a copy has no price.
    const { jita, estimate } = copy ? { jita: null, estimate: false } : jitaPrice(typeId);
    return { typeId, name: type?.name ?? `Type ${typeId}`, group: type?.group ?? null, hasPage: isListed(type), blueprint: type?.categoryId === 9, copy,
      included: Boolean(included), quantity, jita, estimate, worth: jita === null ? null : jita * quantity };
  }).sort((a, b) => (b.worth ?? -1) - (a.worth ?? -1) || a.name.localeCompare(b.name));
}

/** What a list of items is worth in Jita, and how many kinds of items that leaves out. */
export function worthOf(items) {
  const priced = items.filter((i) => i.worth !== null);
  return { worth: priced.length ? priced.reduce((sum, i) => sum + i.worth, 0) : null, unpriced: items.length - priced.length };
}

/** The list of contracts, each with a summary of what is in it. */
export function contractRows(db, data, owners, jitaPrice) {
  const inOwners = `contract_id IN (SELECT contract_id FROM contracts WHERE owner IN (${owners.map(() => '?').join()}))`;
  const items = Map.groupBy(db.prepare(`SELECT * FROM contract_items WHERE ${inOwners}`).all(...owners), (i) => i.contract_id);
  const bids = new Map(db.prepare(`SELECT contract_id, COUNT(*) AS count, MAX(amount) AS highest FROM contract_bids
    WHERE ${inOwners} GROUP BY contract_id`).all(...owners).map((b) => [b.contract_id, b]));
  return readContracts(db, data, owners).map((c) => {
    const all = describeItems(items.get(c.id) ?? [], data.types, jitaPrice);
    const given = all.filter((i) => i.included);
    // Someone who only asks for items offers none.
    const [first] = given.length ? given : all;
    return { ...c, name: first?.name ?? '', first: first && { typeId: first.typeId, blueprint: first.blueprint, copy: first.copy, quantity: first.quantity },
      kinds: given.length || all.length, wants: all.length - given.length, onlyWants: all.length > 0 && !given.length,
      itemNames: all.map((i) => i.name).join(' '), ...worthOf(given), bids: bids.get(c.id)?.count ?? 0, highestBid: bids.get(c.id)?.highest ?? null };
  });
}

/** Everything about one contract, or null if none of these owners is in it. */
export function contractDetails(db, data, owners, id, jitaPrice) {
  const [contract] = readContracts(db, data, owners, id);
  if (!contract) return null;
  const items = describeItems(db.prepare('SELECT * FROM contract_items WHERE contract_id = ?').all(id), data.types, jitaPrice);
  return {
    ...contract, items, given: worthOf(items.filter((i) => i.included)), wanted: worthOf(items.filter((i) => !i.included)),
    bids: db.prepare(`SELECT amount, placed_at AS at, name AS bidder FROM contract_bids
      LEFT JOIN character_names ON character_names.id = bidder_id WHERE contract_id = ? ORDER BY amount DESC`).all(id),
  };
}
