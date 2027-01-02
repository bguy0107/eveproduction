import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { createVault } from '../src/secrets.js';
import { createEsi } from '../src/esi.js';
import { createAccounts } from '../src/accounts.js';
import { createSync } from '../src/sync.js';
import { ASSET_JOB, createServer, PRICE_JOB } from '../src/server.js';
import { createSchedule } from '../src/schedule.js';
import { createProgress } from '../src/progress.js';
import { loadStaticData } from '../src/sde.js';
import { seedSampleMarket, seedSampleOrders } from '../src/demo.js';
import { createJobSync } from '../src/jobs.js';
import { createContractSync } from '../src/contracts.js';
import { lastPublishedDay } from '../src/history.js';
import { comparedOrders, compareOrder, createOrderSync, fewAhead, leaveOutCovered, orderCounts, orderLimit, orderOpened, quietWait, saveBook, saveOrders } from '../src/orders.js';
import { balancesAt, createWalletSync } from '../src/wallets.js';
import { addPoints, overTime, recordTotals } from '../src/totals.js';
import { tradingProfits } from '../src/trading.js';
import { saveTransactions } from '../src/wallets.js';
import { createCourier } from '../src/courier.js';
import { createNames } from '../src/names.js';
import { createBlueprintOffers } from '../src/blueprint-sales.js';
import { saveCopies } from '../src/blueprint-copies.js';
import { createPlanetSync, extractorWaits, roman, saveColonies } from '../src/planets.js';
import { createOrderBook, loadMarket, savePrices } from '../src/market.js';
import { reaching } from '../src/reach.js';
import { tradingFees } from '../src/fees.js';
import { CORPORATION_SCOPES, LoginExpiredError, loginScopes, PERSONAL_SCOPES } from '../src/sso.js';

const HOME = 98_000_001, OTHER = 98_000_002, STATION = 60003760, STRUCTURE = 1_030_000_000_001;
const CEO = 4;
const JOBS_FROM = Date.now();
const PEOPLE = {
  4: { name: 'Boss', corp: HOME, roles: [] },
  1: { name: 'Director', corp: HOME, roles: ['Director'] },
  2: { name: 'Member', corp: HOME, roles: [] },
  3: { name: 'Stranger', corp: OTHER, roles: ['Director'] },
};

function fakeEve(path, init) {
  const url = new URL(path);
  const route = url.pathname;
  const body = init.body && JSON.parse(init.body);
  const token = init.headers.Authorization;
  const page = Number(url.searchParams.get('page') ?? 1);
  const json = (data, headers = {}, status = 200) => new Response(JSON.stringify(data), { status, headers });
  if (route === '/characters/affiliation') {
    return json(body.map((id) => ({ character_id: id, corporation_id: PEOPLE[id].corp })));
  }
  let m;
  if ((m = /^\/corporations\/(\d+)$/.exec(route))) return json({ name: `Corp ${m[1]}`, ceo_id: CEO });
  if ((m = /^\/characters\/(\d+)\/skills$/.exec(route))) return json({ skills: [[3443, 5, 5], [3444, 5, 3], [16596, 0, 0], [3300, 5, 5], [16622, 5, 5], [3446, 5, 5]]
    .map(([skill_id, trained_skill_level, active_skill_level]) => ({ skill_id, trained_skill_level, active_skill_level })) });
  if (/^\/characters\/\d+\/standings$/.test(route)) return json([]);
  if ((m = /^\/characters\/(\d+)\/roles$/.exec(route))) return json({ roles: PEOPLE[m[1]].roles });
  if ((m = /^\/characters\/(\d+)\/assets$/.exec(route))) {
    assert.equal(token, `Bearer access-${m[1]}`);
    const base = Number(m[1]) * 1000;
    // Tritanium in a container in a structure, split over two pages
    return page === 1
      ? json([{ item_id: base + 1, type_id: 34, quantity: 500, location_id: base + 2 }], { 'x-pages': '2' })
      : json([{ item_id: base + 2, type_id: 17366, quantity: 1, location_id: STRUCTURE },
              { item_id: base + 3, type_id: 587, quantity: 2, location_id: STATION }], { 'x-pages': '2' });
  }
  if ((m = /^\/corporations\/(\d+)\/assets$/.exec(route))) {
    if (PEOPLE[token.split('-')[1]].refused) return json({ error: 'Character does not have required role(s)' }, {}, 403);
    return json([{ item_id: 9001, type_id: 34, quantity: 1_000_000, location_id: STATION }]);
  }
  if (/^\/corporations\/\d+\/divisions$/.test(route)) {
    if (PEOPLE[token.split('-')[1]].refused) return json({ error: 'Character does not have required role(s)' }, {}, 403);
    return json({ hangar: [{ division: 1 }, { division: 3, name: ' Market ' }, { division: 7, name: 'Moon & goo' }], wallet: [{ division: 1, name: 'Master' }] });
  }
  if ((m = /^\/characters\/(\d+)\/assets\/names$/.exec(route))) {
    return json(body.map((item_id) => ({ item_id, name: m[1] === '1' ? 'BPO box' : 'None' })));
  }
  if (/\/blueprints$/.test(route)) {
    if (route.startsWith('/corporations/')) {
      return json([{ item_id: 7002, type_id: 691, quantity: -2, runs: 20, material_efficiency: 5, time_efficiency: 10, location_id: STATION }]);
    }
    // In use in a job, so not among the assets, but in the same container
    return json([{ item_id: 7001, type_id: 691, quantity: -1, runs: -1, material_efficiency: 9, time_efficiency: 18,
      location_id: Number(route.split('/')[2]) * 1000 + 2 }]);
  }
  if ((m = /^\/(characters|corporations)\/(\d+)\/industry\/jobs$/.exec(route))) {
    const own = m[1] === 'characters';
    if (!own && PEOPLE[token.split('-')[1]].refused) return json({ error: 'Character does not have required role(s)' }, {}, 403);
    const hour = 3600_000, at = (ms) => new Date(JOBS_FROM + ms).toISOString();
    const job = { status: 'active', facility_id: STATION, installer_id: 2, start_date: at(-hour), end_date: at(hour) };
    return json(own ? [
      { ...job, job_id: 1, activity_id: 1, blueprint_type_id: 691, product_type_id: 587, runs: 3, installer_id: Number(m[2]) },
      { ...job, job_id: 2, activity_id: 5, blueprint_type_id: 691, product_type_id: 691, runs: 2, licensed_runs: 10, end_date: at(-1000) },
      { ...job, job_id: 3, activity_id: 1, blueprint_type_id: 691, runs: 1, status: 'delivered' },
    ] : page === 1 ? [{ ...job, job_id: 11, activity_id: 11, blueprint_type_id: 46166, product_type_id: 16670, runs: 5, facility_id: STRUCTURE }]
      : [{ ...job, job_id: 12, activity_id: 4, blueprint_type_id: 691, runs: 1, status: 'paused' }], { 'x-pages': own ? '1' : '2' });
  }
  if ((m = /^\/(characters|corporations)\/(\d+)\/contracts(?:\/(\d+)\/(items|bids))?$/.exec(route))) {
    const own = m[1] === 'characters', day = 86_400_000, at = (days) => new Date(JOBS_FROM + days * day).toISOString();
    if (!own && PEOPLE[token.split('-')[1]].refused) return json({ error: 'Forbidden' }, {}, 403);
    if (m[4] === 'bids') return json([{ bid_id: 1, bidder_id: 3, amount: 7e6, date_bid: at(-1) }, { bid_id: 2, bidder_id: 2, amount: 9e6, date_bid: at(-0.5) }]);
    if (m[4] === 'items') {
      if (m[3] === '23') return json({ error: 'Contract not found!' }, {}, 404);
      return json([{ record_id: 1, type_id: 587, quantity: 2, is_singleton: false, is_included: true },
        { record_id: 2, type_id: 587, quantity: 1, is_singleton: false, is_included: true },
        { record_id: 3, type_id: 691, quantity: 1, raw_quantity: -2, is_singleton: true, is_included: true },
        { record_id: 4, type_id: 34, quantity: 100, is_singleton: false, is_included: false }]);
    }
    const c = { availability: 'personal', for_corporation: !own, issuer_id: 1, issuer_corporation_id: HOME, assignee_id: 2, acceptor_id: 0,
      start_location_id: STATION, end_location_id: STATION, date_issued: at(-2), date_expired: at(5), status: 'outstanding', price: 5e6 };
    return json(own ? [{ ...c, contract_id: 21, type: 'item_exchange' }, { ...c, contract_id: 22, type: 'auction', availability: 'public', assignee_id: 0 }]
      : [{ ...c, contract_id: 21, type: 'item_exchange' }, { ...c, contract_id: 23, type: 'courier', status: 'in_progress', acceptor_id: 3, days_to_complete: 3, date_accepted: at(-1), end_location_id: STRUCTURE }]);
  }
  if ((m = /^\/(characters|corporations)\/(\d+)\/orders$/.exec(route))) {
    const own = m[1] === 'characters';
    if (!own && PEOPLE[token.split('-')[1]].refused) return json({ error: 'Forbidden' }, {}, 403);
    if (own && m[2] !== '1') return json([]);
    const o = { region_id: 10000002, location_id: STATION, range: 'region', duration: 90, issued: new Date(JOBS_FROM - 86_400_000).toISOString(),
      volume_remain: 5, volume_total: 10, is_corporation: false };
    const shared = { ...o, order_id: 34, type_id: 11545, price: 40_000 };
    return json(own ? [{ ...o, order_id: 31, type_id: 587, price: 700_000 }, { ...o, order_id: 32, type_id: 34, price: 4, is_buy_order: true, min_volume: 1 },
      { ...o, order_id: 33, type_id: 34, price: 5, location_id: STRUCTURE }, { ...shared, is_corporation: true }]
      : [{ ...shared, issued_by: 1 }, { ...o, order_id: 35, type_id: 587, price: 690_000, issued_by: 2 }]);
  }
  if ((m = /^\/(characters|corporations)\/\d+\/wallets?(?:\/(\d))?\/transactions$/.exec(route))) {
    // 5 transactions in answers of 2, newest first
    const before = Number(url.searchParams.get('from_id') ?? 1e9);
    return json(m[2] === '2' ? [] : [105, 104, 103, 102, 101].filter((id) => id < before).slice(0, 2).map((transaction_id) => ({ transaction_id, date: new Date(JOBS_FROM - 3600_000).toISOString(),
      location_id: STATION, type_id: 587, unit_price: 700_000, quantity: 3, client_id: 3, is_buy: transaction_id === 101, journal_ref_id: transaction_id === 102 ? -1 : 9, ...(!m[2] && { is_personal: true }) })));
  }
  if ((m = /^\/characters\/(\d+)\/wallet(\/journal)?$/.exec(route))) {
    return json(m[2] ? [{ id: 1, ref_type: 'player_donation', description: 'Gift', date: new Date(JOBS_FROM - 30 * 3600_000).toISOString(), amount: 40, balance: 100 }] : 100);
  }
  if ((m = /^\/corporations\/(\d+)\/wallets(?:\/(\d)\/journal)?$/.exec(route))) {
    if (PEOPLE[token.split('-')[1]].refused) return json({ error: 'Forbidden' }, {}, 403);
    if (!m[2]) return json([{ division: 1, balance: 5000 }, { division: 2, balance: 1000 }]);
    if (m[2] === '2') return json([]);
    const line = (id, hoursAgo, amount, balance) => ({ id, ref_type: 'market_escrow', description: 'Escrow', date: new Date(JOBS_FROM - hoursAgo * 3600_000).toISOString(), amount, balance });
    return json(page === 1 ? [line(9, 10, 1000, 5000)] : [line(8, 50, -500, 4000)], { 'x-pages': '2' });
  }
  if ((m = /^\/characters\/(\d+)\/planets(?:\/(\d+))?$/.exec(route))) {
    assert.equal(token, `Bearer access-${m[1]}`);
    const at = (hours) => new Date(JOBS_FROM + hours * 3600_000).toISOString();
    const colony = { owner_id: Number(m[1]), last_update: at(-9), upgrade_level: 4, num_pins: 4 };
    if (!m[2]) return json(m[1] !== '1' ? [] : [{ ...colony, planet_id: 40009235, solar_system_id: 30000144, planet_type: 'temperate' },
      { ...colony, planet_id: 40178432, solar_system_id: 30002813, planet_type: 'lava' }, { ...colony, planet_id: 5, solar_system_id: 30002813, planet_type: 'gas' }]);
    if (m[2] === '5') return json({ error: 'Colony not found' }, {}, 404);
    const pin = (pin_id, more) => ({ pin_id, type_id: 1, latitude: 1, longitude: 1, ...more });
    return json({ links: [], routes: [], pins: m[2] === '40178432' ? [pin(1, { schematic_id: 126 })] : [
      pin(4, { type_id: 2254 }), pin(3, { extractor_details: { heads: [] } }),
      pin(1, { install_time: at(-9), expiry_time: at(15), extractor_details: { product_type_id: 2268, heads: [] } }),
      pin(2, { install_time: at(-9), expiry_time: at(-1), extractor_details: { product_type_id: 2073, heads: [] } })] });
  }
  if (route === '/markets/10000002/orders') {
    const sell = (order_id, price, location_id = STATION) => ({ order_id, price, location_id, is_buy_order: false, volume_remain: 7, min_volume: 1 });
    const buy = (order_id, price, min_volume = 1) => ({ ...sell(order_id, price), is_buy_order: true, min_volume });
    return json({ 587: [sell(31, 695_000), sell(35, 690_000), sell(90, 698_000), sell(91, 1, STATION + 1)],
      34: [buy(32, 4), buy(92, 9, 1000), buy(93, 4.1), buy(94, 4.2), sell(95, 5)], 11545: [sell(34, 40_000), sell(96, 40_000)] }[url.searchParams.get('type_id')]);
  }
  if (route === `/markets/structures/${STRUCTURE}`) {
    if (PEOPLE[token.split('-')[1]].noDocking) return json({ error: 'Forbidden' }, {}, 403);
    return json(page === 1 ? [{ order_id: 33, type_id: 34, price: 5, is_buy_order: false, volume_remain: 5 }]
      : [{ order_id: 97, type_id: 34, price: 4.9, is_buy_order: false, volume_remain: 8 }, { order_id: 98, type_id: 35, price: 1, is_buy_order: false, volume_remain: 8 }], { 'x-pages': '2' });
  }
  if (route === '/universe/names') return json(body.map((id) => ({ id, name: PEOPLE[id]?.name ?? 'Jita 4-4' })));
  if (route.startsWith('/universe/structures/')) return json({ error: 'Forbidden' }, {}, 403);
  return json({ error: `no fake for ${route}` }, {}, 404);
}

async function startApp(t, overrides = {}, eve = fakeEve, courier = createCourier({ janiceKey: '' })) {
  const db = openDb(':memory:');
  const activity = { count: 0, seen: () => { activity.count++; } };
  seedSampleMarket(db);
  const esi = createEsi({ contact: '', fetch: async (...a) => eve(...a), wait: async () => {} });
  const sso = {
    authorizeUrl: async (state, scopes) => `https://login.example/?state=${state}&scope=${encodeURIComponent(scopes.join(' '))}`,
    exchange: async (code) => {
      const [id, kind, ownerHash = 'same'] = code.split('-');
      return { characterId: Number(id), name: PEOPLE[id].name, ownerHash,
        scopes: kind === 'oldcorp' ? [...PERSONAL_SCOPES, ...CORPORATION_SCOPES] : kind === 'old' ? PERSONAL_SCOPES : loginScopes(kind === 'corp'),
        accessToken: `access-${id}`, refreshToken: `refresh-${id}`, expiresAt: Date.now() + 1e6 };
    },
    refresh: async () => { throw new LoginExpiredError('EVE login expired. Sign in again.'); },
    ...overrides,
  };
  const accounts = createAccounts({ db, sso, esi, vault: createVault('x'.repeat(32)), patienceMs: 100 });
  const progress = createProgress({ db });
  const names = createNames({ db, esi });
  const jobs = createJobSync({ db, esi, accounts, names, log: () => {} });
  const contracts = createContractSync({ db, esi, accounts, names, log: () => {} });
  const orders = createOrderSync({ db, esi, accounts, names, log: () => {} });
  const wallets = createWalletSync({ db, esi, accounts, log: () => {} });
  const planets = createPlanetSync({ db, esi, accounts, log: () => {} });
  const sync = createSync({ db, esi, accounts, names, progress, minIntervalMs: 3600_000, log: () => {} });
  const data = loadStaticData(db);
  const schedule = createSchedule();
  const server = createServer({ db, config: { baseUrl: 'http://localhost', demo: false }, activity, esi, sso, accounts, sync, jobs, contracts, orders, wallets, planets, blueprintOffers: createBlueprintOffers({ db, esi, names }), courier, schedule, progress, getStaticData: () => data })
    .listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;

  function browser() {
    const jar = {};
    const send = async (path, options = {}) => {
      const res = await fetch(base + path, { redirect: 'manual', ...options,
        // Node 22's fetch can fail a few seconds later on a connection that is kept open.
        headers: { connection: 'close', cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '),
          'X-Requested-With': 'eveproduction', 'Content-Type': 'application/json', ...options.headers } });
      for (const c of res.headers.getSetCookie()) {
        const [k, v] = c.split(';')[0].split('=');
        if (v) jar[k] = v; else delete jar[k];
      }
      return res;
    };
    return {
      jar, send,
      get: async (path) => (await send(`/api${path}`)).json(),
      async signIn(code) {
        const start = await send(`/auth/login${code.includes('corp') ? '?corp=1' : ''}`);
        const state = new URL(start.headers.get('location')).searchParams.get('state');
        const res = await send(`/auth/callback?code=${code}&state=${state}`);
        await sync.syncDue();
        await jobs.sync();
        await contracts.sync();
        await orders.sync();
        await wallets.sync();
        await planets.sync();
        return res.headers.get('location');
      },
    };
  }
  return { db, data, sync, jobs, contracts, orders, wallets, planets, accounts, schedule, progress, activity, browser };
}

/** Settings with something else in their first industry setup */
const withSetup = (settings, changes) => ({ ...settings, setups: settings.setups.map((s, i) => i ? s : { ...s, ...changes }) });

test('signing in reads all pages of assets and finds the build costs', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  assert.equal(await pilot.signIn('1-basic'), '/');
  const { rows, locations } = await pilot.get('/items');
  assert.equal(rows.find((r) => r.typeId === 34).quantity, 500);
  const rifter = rows.find((r) => r.typeId === 587);
  assert.equal(rifter.me, 9);
  assert.ok(rifter.buildCost > 0);
  // The container's contents are listed under the structure, which may have no readable name
  assert.deepEqual(locations.map((l) => l.id).sort((a, b) => a - b), [STATION, STRUCTURE]);
  assert.equal((await pilot.get(`/items?location=${STRUCTURE}`)).rows.length, 1);
  assert.equal((await pilot.get('/blueprints')).rows[0].name, 'Rifter');
  // Everything else that can be built is listed too
  assert.deepEqual((await pilot.get('/blueprints')).rows.map((r) => [r.typeId, r.owned]).sort((a, b) => a[0] - b[0]),
    [[587, true], [11371, false], [11545, false], [16670, false]]);
  // Tokens are never stored readable
  const stored = db.prepare('SELECT refresh_token, access_token FROM characters').get();
  assert.ok(!JSON.stringify(stored).includes('refresh-1') && !JSON.stringify(stored).includes('access-1'));
});

test('each asset has one row that lists its locations, with the value change for the chosen period', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const add = db.prepare("INSERT INTO assets VALUES ('char:1', ?, ?, ?, ?, 0, 0, NULL, NULL, NULL)");
  add.run(1, 34, 70, STATION);
  add.run(2, 34, 30, STATION);
  add.run(3, 691, 1, STATION); // a blueprint, which has its own page
  const { rows, historyPending } = await pilot.get('/items');
  const tritanium = rows.filter((r) => r.typeId === 34);
  assert.equal(tritanium.length, 1);
  assert.equal(tritanium[0].quantity, 600);
  assert.deepEqual(tritanium[0].places, [{ id: STRUCTURE, quantity: 500 }, { id: STATION, quantity: 100 }]);
  assert.deepEqual((await pilot.get(`/items?location=${STATION}`)).rows.find((r) => r.typeId === 34).places,
    [{ id: STATION, quantity: 100 }]);
  assert.equal(tritanium[0].kind, null);
  assert.equal(tritanium[0].jita, 4.2);
  assert.ok(!rows.some((r) => r.typeId === 691));
  assert.equal(historyPending, 0);
  const change = async (period) => (await pilot.get(`/items?period=${period}`)).rows.find((r) => r.typeId === 34).changePct;
  assert.equal(await change(7), tritanium[0].changePct);
  assert.notEqual(await change(90), tritanium[0].changePct);
  db.prepare("DELETE FROM history_days WHERE day < unixepoch() / 86400 - 100").run();
  const long = await pilot.get('/items?period=1095');
  assert.equal(long.period, 90); // the longest there is data for
  assert.deepEqual(long.periods, [1, 3, 7, 30, 60, 90]);
  assert.equal((await pilot.get('/blueprints?period=365')).period, 90);
  assert.equal(await change(8), tritanium[0].changePct); // not a period on offer, so the usual week
});

test('every item has a page, with a cost breakdown when it can be built', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const rifter = await pilot.get('/items/587');
  assert.equal(rifter.name, 'Rifter');
  assert.equal(rifter.kind, 'manufacturing');
  assert.equal(rifter.materials.find((m) => m.typeId === 34).held, 500);
  const units = rifter.materials.reduce((sum, m) => sum + m.quantity, 0);
  assert.ok(Math.abs(rifter.materialVolume - units * 0.01) < 1e-6);
  const { changes, trade, station, materialsAt, materialFee, standingsKnown, salesTax, brokerFee, ...tritanium } = await pilot.get('/items/34');
  assert.deepEqual(changes.map((c) => [c.period, typeof c.changePct]), [[3, 'number'], [7, 'number'], [30, 'number'], [90, 'number']]);
  assert.deepEqual(tritanium,
    { kind: null, name: 'Tritanium', onMarket: true, held: 500, sell: 4.2, buy: 3.9, estimate: false, jita: 4.2, sales: null });
  // Blueprints and items that don't exist have none
  for (const id of [691, 999_999]) {
    assert.equal((await pilot.send(`/api/items/${id}`)).status, 404);
    assert.equal((await pilot.send(`/api/history/${id}`)).status, 404);
  }
  // At another trade hub, the page shows that station and its own region
  const amarr = await pilot.get('/history/34?station=60008494');
  assert.equal(amarr.periods.length, amarr.station.periods.length);
  assert.equal(amarr.periods[0].highest, null);
  assert.ok(amarr.station.nextSalesAt === null || amarr.station.nextSalesAt > 0);
});

test('the Margin Finder lists what sells in Jita by what is left after fees', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const { rows, period, salesTax, brokerFee } = await pilot.get('/margins');
  assert.deepEqual([period, salesTax, brokerFee], [30, 3.375, 1.5]);
  assert.deepEqual(rows.map((r) => r.margin), rows.map((r) => r.margin).sort((a, b) => b - a));
  // Not only what can be built or is owned
  assert.ok(rows.some((r) => r.typeId === 20172));
  const rifter = rows.find((r) => r.typeId === 587);
  assert.ok(Math.abs(rifter.profit - (720_000 * (1 - 0.04875) - 610_000 * 1.015)) < 1e-6);
  assert.ok(Math.abs(rifter.margin - rifter.profit / (610_000 * 1.015) * 100) < 1e-9);
  // Each item's page shows the same, whether it can be built or not
  for (const id of [587, 34]) {
    const { buy, sell, profit, margin } = rows.find((r) => r.typeId === id);
    assert.deepEqual((await pilot.get(`/items/${id}`)).trade, { buy, sell, profit, margin });
  }

  // Needs both kinds of orders, and at least one sold a day
  db.prepare('UPDATE prices SET buy = NULL WHERE type_id = 34').run();
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('prices_at', '1')").run();
  assert.deepEqual((await pilot.get('/items/34')).trade, { buy: null, sell: 4.2 });
  const sold = (n) => db.prepare('UPDATE history_days SET volume = 0 WHERE type_id = 587').run() &&
    db.prepare('UPDATE history_days SET volume = ? WHERE type_id = 587 AND day = (SELECT MAX(day) FROM history_days)').run(n);
  const listed = async () => (await pilot.get('/margins')).rows.map((r) => r.typeId);
  sold(29);
  assert.ok(!(await listed()).some((id) => [34, 587].includes(id)));
  sold(30);
  assert.ok((await listed()).includes(587));

  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ characterFees: false, salesTax: 0, brokerFee: 0 }) });
  const free = (await pilot.get('/margins')).rows.find((r) => r.typeId === 587);
  assert.ok(Math.abs(free.margin - 110_000 / 610_000 * 100) < 1e-9);
});

test('Market Signals lists what is near its yearly low or high, and the menu counts it', async (t) => {
  const { db, browser } = await startApp(t);
  assert.equal((await browser().send('/api/signals')).status, 401);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const { rows } = await pilot.get('/signals');
  assert.ok(rows.length && rows.every((r) => ['low', 'high'].includes(r.status) && r.offPct <= 3 && r.dailyVolume >= 1));
  assert.equal((await pilot.get('/me')).signals, rows.length);
  // Another station, which the menu counts once it is someone's default
  const amarr = await pilot.get('/signals?station=60008494');
  assert.deepEqual([amarr.rows, amarr.archive], [[], { days: 90, wanted: 365 }]);
  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ sellStation: '60008494' }) });
  assert.equal((await pilot.get('/me')).signals, 0);
  assert.equal((await pilot.send('/api/signals?station=1')).status, 400);
  const [{ typeId, lastDay, lastVolume, sell }] = rows;
  assert.equal(lastVolume, db.prepare("SELECT volume FROM history_days WHERE type_id = ? AND day = unixepoch(?) / 86400").get(typeId, lastDay).volume);
  assert.equal(sell, db.prepare('SELECT sell FROM prices WHERE type_id = ?').get(typeId).sell);
});

test('the Margin Finder shows another trade hub with its own prices, sales and broker fee', async (t) => {
  const AMARR = 60008494, DOMAIN = 10000043;
  const asked = [];
  const { db, browser } = await startApp(t, {}, (path, init) => {
    const { pathname, search } = new URL(path);
    if (pathname.endsWith(`/${DOMAIN}/orders`) && search.includes('type_id=587')) {
      asked.push(pathname);
      return new Response(JSON.stringify([[1, AMARR, 7], [2, STATION, 90]].map(([order_id, location_id, volume_remain]) => ({ order_id, location_id, volume_remain, price: 5, is_buy_order: true, min_volume: 1 }))));
    }
    if (pathname === '/characters/1/standings') return new Response(JSON.stringify([{ from_type: 'faction', from_id: 500001, standing: 5 },
      { from_type: 'faction', from_id: 500003, standing: 10 }, { from_type: 'npc_corp', from_id: 1000086, standing: 5 }]));
    return fakeEve(path, init);
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  const jita = await pilot.get('/margins');
  const amarr = await pilot.get(`/margins?station=${AMARR}&period=7`);
  assert.deepEqual([jita.station, jita.salesTax, jita.brokerFee], [STATION, 3.375, 1.35]);
  assert.deepEqual([amarr.station, amarr.salesTax, amarr.brokerFee, amarr.standingsKnown, amarr.period], [AMARR, 3.375, 1.1, true, 7]);
  const { sell, buy } = db.prepare('SELECT sell, buy FROM hub_prices WHERE station_id = ? AND type_id = 587').get(AMARR);
  const { sold } = db.prepare('SELECT SUM(volume) AS sold FROM hub_sales WHERE region_id = ? AND type_id = 587 AND day > (SELECT MAX(day) FROM hub_files) - 7').get(DOMAIN);
  const rifter = amarr.rows.find((r) => r.typeId === 587);
  assert.deepEqual([rifter.sell, rifter.buy, rifter.dailyVolume], [sell, buy, sold / 7]);
  assert.ok(Math.abs(rifter.profit - (sell * (1 - 0.04475) - buy * 1.011)) < 1e-6);
  assert.deepEqual(amarr.periods, [1, 3, 7, 30, 60, 90]);

  // Building always counts with Jita's prices
  db.prepare('UPDATE hub_prices SET buy = 100000000 WHERE station_id = ? AND type_id = 587').run(AMARR);
  const { build } = (await pilot.get(`/margins?station=${AMARR}`)).rows.find((r) => r.typeId === 587);
  assert.equal(build.cost, (await pilot.get('/items/587')).buildCost);

  assert.deepEqual((await pilot.get(`/items/587/top-orders?station=${AMARR}`)).orders, [{ units: 7, counted: true }]);
  assert.deepEqual(asked, [`/markets/${DOMAIN}/orders`]);
  assert.equal((await pilot.send('/api/margins?station=60000001')).status, 400);
  assert.deepEqual((await pilot.get('/me')).stations.map((s) => s.short), ['Jita 4-4', 'Amarr', 'Dodixie', 'Rens', 'Hek']);

  // A database from before the app kept these standings
  db.exec('UPDATE characters SET hub_standings = NULL');
  const without = await pilot.get(`/margins?station=${AMARR}`);
  assert.deepEqual([without.brokerFee, without.standingsKnown], [1.5, false]);
});

test('What To Build sells at one trade hub and buys materials at another', async (t) => {
  const AMARR = 60008494, HEK = 60005686;
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ characterFees: false, salesTax: 4, brokerFee: 2 }) });
  const rifter = async (query = '') => { const d = await pilot.get(`/blueprints${query}`); return { ...d, ...d.rows.find((r) => r.typeId === 587) }; };
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.abs(b), `${a} is not ${b}`);
  const sells = (station, type) => db.prepare('SELECT sell FROM hub_prices WHERE station_id = ? AND type_id = ?').get(station, type).sell;

  const jita = await rifter(), split = await rifter(`?station=${AMARR}&materials=60003760&period=7`);
  assert.deepEqual([jita.station, jita.materialsAt, jita.jita], [STATION, STATION, 720_000]);
  assert.deepEqual([split.station, split.materialsAt, split.period, split.jita], [AMARR, STATION, 7, sells(AMARR, 587)]);
  assert.equal(split.buildCost, jita.buildCost);
  near(split.profit, sells(AMARR, 587) * 0.94 - jita.buildCost);
  const { sold } = db.prepare('SELECT SUM(volume) AS sold FROM hub_sales WHERE region_id = 10000043 AND type_id = 587 AND day > (SELECT MAX(day) FROM hub_files) - 7').get();
  near(split.dailyVolume, sold / 7);

  // Materials come from where things are sold, unless another place is picked
  const amarr = await rifter(`?station=${AMARR}`), hek = await rifter(`?materials=${HEK}`);
  assert.deepEqual([amarr.materialsAt, hek.station, hek.materialsAt, hek.jita], [AMARR, STATION, HEK, 720_000]);
  assert.ok(amarr.buildCost > jita.buildCost && hek.buildCost > jita.buildCost && amarr.buildCost !== hek.buildCost);
  assert.deepEqual(amarr.borrowed, []);

  // The price change is the one at the station, and unknown without its prices, whatever the region did
  assert.equal(typeof split.changePct, 'number');
  db.prepare('UPDATE station_days SET sell = 2 * sell WHERE station_id = ? AND type_id = 587 AND day > (SELECT MAX(day) FROM station_files) - 7').run(AMARR);
  db.prepare('DELETE FROM station_files WHERE station_id = ? AND day = (SELECT MIN(day) FROM station_files WHERE station_id = ?)').run(AMARR, AMARR);
  const moved = await rifter(`?station=${AMARR}&period=7`);
  near(1 + moved.changePct / 100, 2 * (1 + split.changePct / 100));
  db.prepare('DELETE FROM station_files WHERE station_id = ?').run(AMARR);
  const bare = await pilot.get(`/blueprints?station=${AMARR}&period=7`);
  assert.deepEqual([bare.priceDays, bare.rows.some((r) => r.changePct !== null)], [{ days: 0, known: false }, false]);

  // A material nobody sells there counts at the Jita price, and the row says which
  db.prepare('UPDATE hub_prices SET sell = NULL WHERE station_id = ? AND type_id = 34').run(AMARR);
  const lacking = await rifter(`?station=${AMARR}`);
  assert.deepEqual(lacking.borrowed, ['Tritanium']);
  assert.ok(lacking.buildCost < amarr.buildCost && lacking.buildCost > jita.buildCost);
  // Items that didn't sell in the region are left out
  db.exec('DELETE FROM hub_sales WHERE region_id = 10000042 AND type_id = 587');
  assert.ok(!(await pilot.get(`/blueprints?station=${HEK}`)).rows.some((r) => r.typeId === 587));
  assert.equal((await pilot.send('/api/blueprints?materials=1')).status, 400);
});

test('an item page and the Build Queue sell at one trade hub and buy materials at another', async (t) => {
  const AMARR = 60008494, HEK = 60005686;
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ characterFees: false, salesTax: 4, brokerFee: 2 }) });
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.abs(b), `${a} is not ${b}`);
  const at = (station, type) => db.prepare('SELECT sell, buy FROM hub_prices WHERE station_id = ? AND type_id = ?').get(station, type);
  const rifter = (query = '') => pilot.get(`/items/587${query}`);
  const each = (materials, type) => materials.find((m) => m.typeId === type).each;

  const jita = await rifter(), split = await rifter(`?station=${AMARR}&materials=${HEK}`);
  assert.deepEqual([jita.station, jita.materialsAt, jita.jita, jita.sales, jita.borrowed], [STATION, STATION, 720_000, null, []]);
  const { sell, buy } = at(AMARR, 587);
  assert.deepEqual([split.station, split.materialsAt, split.jita, split.trade.sell, split.trade.buy], [AMARR, HEK, sell, sell, buy]);
  near(split.trade.profit, sell * 0.94 - buy * 1.02);
  near(split.profit, sell * 0.94 - split.buildCost);
  assert.equal(each(split.materials, 34), at(HEK, 34).sell);
  assert.ok(split.sales.dailyVolume > 0);
  assert.deepEqual(split.changes, jita.changes); // those are Jita's
  // The same numbers as on What To Build
  const row = (await pilot.get(`/blueprints?station=${AMARR}&materials=${HEK}`)).rows.find((r) => r.typeId === 587);
  assert.deepEqual([row.buildCost, row.jita, row.profit, row.dailyVolume], [split.buildCost, split.jita, split.profit, split.sales.dailyVolume]);
  // Something that can't be built has the prices of the station too
  assert.equal((await pilot.get(`/items/34?station=${AMARR}`)).sell, at(AMARR, 34).sell);

  assert.equal((await pilot.send('/api/queue', { method: 'POST', body: JSON.stringify({ blueprintId: 691 }) })).status, 200);
  const queue = (query) => pilot.get(`/queue?${query.slice(1)}`);
  const home = await queue(''), far = await queue(`&station=${AMARR}&materials=${HEK}`);
  assert.deepEqual([home.station, home.borrowed, home.jobs[0].jita], [STATION, [], 720_000]);
  assert.deepEqual([far.station, far.materialsAt, far.jobs[0].jita, far.borrowed], [AMARR, HEK, sell, []]);
  assert.deepEqual([each(far.jobs[0].buying, 34), each(far.shopping, 34)], [at(HEK, 34).sell, at(HEK, 34).sell]);
  near(far.jobs[0].profit, sell * 0.94 - far.jobs[0].buildCost);
  assert.equal(far.jobs[0].dailyVolume, split.sales.dailyVolume);

  // What nobody trades there counts at the Jita price, and both pages say so
  db.prepare('UPDATE hub_prices SET sell = NULL WHERE station_id = ? AND type_id = 34').run(HEK);
  assert.deepEqual((await rifter(`?materials=${HEK}`)).borrowed, [{ typeId: 34, name: 'Tritanium' }]);
  const lacking = await queue(`&materials=${HEK}`);
  assert.deepEqual([lacking.borrowed, each(lacking.shopping, 34)], [[34], each(home.shopping, 34)]);
  for (const path of ['items/587', 'queue']) assert.equal((await pilot.send(`/api/${path}?station=1`)).status, 400);
});

test('the default stations are a setting, and materials follow the one to sell at unless another is picked', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const save = async (body) => (await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify(body) })).status;
  const defaults = async () => (await pilot.get('/me')).defaultStations;
  assert.deepEqual(await defaults(), { station: '60003760', materials: '60003760' });
  assert.equal(await save({ sellStation: '60008494' }), 200);
  assert.deepEqual(await defaults(), { station: '60008494', materials: '60008494' });
  assert.equal(await save({ sellStation: '60008494', materialsStation: '60005686' }), 200);
  assert.deepEqual(await defaults(), { station: '60008494', materials: '60005686' });
  assert.equal((await pilot.get('/settings')).materialsStation, '60005686');
  for (const wrong of [{ sellStation: 'same' }, { sellStation: '1' }, { materialsStation: 60005686 }]) assert.equal(await save(wrong), 400);
});

test('trading fees follow skills and unmodified standings', () => {
  const fees = (accounting, brokerRelations, faction, owner) => Object.values(tradingFees({ accounting, brokerRelations, faction, owner }));
  assert.deepEqual(fees(0, 0, 0, 0), [7.5, 3]);
  assert.deepEqual(fees(5, 5, 0, 0), [3.375, 1.5]);
  assert.deepEqual(fees(5, 5, 10, 10), [3.375, 1]);
  assert.deepEqual(fees(4, 3, 2.5, -5), [4.2, 2.125]); // a bad standing raises it
  assert.deepEqual(fees(4, 3, null, null), [4.2, 2.1]); // not read yet
});

test('profits count with the fees of the character someone trades with', async (t) => {
  const { db, orders, browser } = await startApp(t, {}, (path, init) => {
    const { pathname } = new URL(path);
    const json = (data) => new Response(JSON.stringify(data));
    // The second character trained higher than its clone state allows
    if (pathname === '/characters/2/skills') return json({ skills: [{ skill_id: 16622, trained_skill_level: 5, active_skill_level: 3 }] });
    if (pathname === '/characters/1/standings') return json([{ from_type: 'faction', from_id: 500001, standing: 5 }, { from_type: 'npc_corp', from_id: 1000035, standing: 2.5 },
      { from_type: 'agent', from_id: 1000035, standing: -10 }, { from_type: 'npc_corp', from_id: 1000125, standing: 9 }]);
    return fakeEve(path, init);
  });
  const pilot = browser();
  await pilot.signIn('1-old');
  const as = async (id, path = '/me') => (await pilot.send(`/api${path}`, { headers: { 'X-Character': String(id) } })).json();
  const fees = async (...args) => { const { salesTax, brokerFee, characterId } = (await as(...args)).fees; return [characterId, salesTax, brokerFee]; };
  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ salesTax: 6, brokerFee: 2 }) });
  // This login is from before the app could read either
  assert.deepEqual((await as(1)).characters[0].fees, { known: false, needsLogin: true });
  assert.deepEqual(await fees(1), [1, 6, 2]);

  await pilot.signIn('1-basic');
  await pilot.signIn('2-basic'); // to the same account
  assert.deepEqual(await fees(1), [1, 3.375, 1.3]);
  assert.deepEqual(await fees(2), [2, 5.025, 3]);
  assert.deepEqual(await fees(''), [1, 3.375, 1.3]); // nobody picked
  assert.deepEqual(await fees(3), [1, 3.375, 1.3]); // not theirs
  const [first, second] = [await as(1, '/margins'), await as(2, '/margins')].map((m) => m.rows.find((r) => r.typeId === 587).profit);
  assert.ok(Math.abs(first - (720_000 * (1 - 0.04675) - 610_000 * 1.013)) < 1e-6);
  assert.ok(Math.abs(second - (720_000 * (1 - 0.08025) - 610_000 * 1.03)) < 1e-6);
  const item = await as(2, '/items/587'), [row] = (await as(2, '/blueprints')).rows.filter((r) => r.productId === 587 || r.typeId === 587);
  assert.ok(Math.abs(item.profit - (item.jita * (1 - 0.08025) - item.buildCost)) < 1e-6);
  assert.ok(Math.abs(row.profit - item.profit) < 1e-6);
  const { sold } = await as(2, '/dashboard');
  assert.deepEqual([sold.salesTax, sold.brokerFee], [5.025, 3]);

  // Skills known, standings not
  db.exec('UPDATE characters SET state_standing = NULL, navy_standing = NULL WHERE id = 1');
  assert.deepEqual(await fees(1), [1, 3.375, 1.5]);
  await orders.sync(); // read once an hour
  assert.deepEqual(await fees(1), [1, 3.375, 1.5]);

  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ characterFees: false, salesTax: 6, brokerFee: 2 }) });
  assert.deepEqual(await fees(1), [1, 6, 2]);
  const saved = await as(1, '/settings');
  assert.deepEqual([saved.characterFees, saved.salesTax, saved.brokerFee], [false, 6, 2]);
});

test('trading starts as the default character, until another is picked over it', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  await pilot.signIn('2-basic');
  const save = async (tradeCharacter) => (await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ tradeCharacter }) })).status;
  const trading = async (picked = '', instead = '') => (await (await pilot.send('/api/me', { headers: { 'X-Character': picked, 'X-Character-Instead': instead } })).json()).fees.characterId;
  assert.deepEqual([await trading(), await trading('2'), await trading('2', 'none')], [1, 2, 2]);
  assert.equal(await save('2'), 200);
  assert.equal((await pilot.get('/me')).fees.defaultCharacter, '2');
  assert.deepEqual([await trading(), await trading('1'), await trading('1', '2'), await trading('3', '2')], [2, 2, 1, 2]); // the second was picked before there was a default
  for (const wrong of ['3', 'x', 2.5, null]) assert.equal(await save(wrong), 400);
  await pilot.send('/api/characters/2', { method: 'DELETE' });
  assert.equal((await pilot.get('/settings')).tradeCharacter, 'none');
  assert.equal(await trading(), 1);
});

test('Recommended Jobs only counts the blueprints of whoever is picked', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const { rows, inventionSkill } = await pilot.get('/invention');
  assert.equal(inventionSkill, 4);
  assert.deepEqual(rows.map((r) => [r.job, r.name, r.source]), [['invent', 'Wolf', 'Rifter Blueprint']]);
  assert.equal((await pilot.send('/api/invention?owner=char:999')).status, 403);
});

test('T2 BPC Stock lists the Tech II copies on the Assets page of whoever is picked', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  assert.deepEqual((await pilot.get('/bpc-stock')).rows, []); // only Rifter blueprints
  db.exec("INSERT INTO blueprints (owner, item_id, type_id, quantity, runs, me, te, root_location_id) SELECT owner, 7100 + n.runs, 11372, -2, n.runs, 2, 4, root_location_id FROM blueprints, (SELECT 3 AS runs UNION SELECT 4) n WHERE item_id = 7002");
  const { rows } = await pilot.get('/bpc-stock');
  const same = (await pilot.get('/blueprint-places')).rows.filter((r) => r.typeId === 11372);
  assert.deepEqual(rows.map((r) => [r.itemId, r.name, r.count, r.runs, r.units, r.place, r.owner]), same.map((r) => [r.itemId, 'Wolf', 2, 7, 7, r.place, r.owner]));
  assert.ok(Math.abs(rows[0].totalProfit - rows[0].profit * 7) < 1e-3);
  assert.equal((await pilot.send('/api/bpc-stock?owner=char:999')).status, 403);
});

test('inventing counts with the skills of the character someone trades with', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-old');
  assert.equal((await pilot.get('/invention')).inventor, null); // this login can't read skills
  await pilot.signIn('1-basic');
  assert.equal(JSON.parse(db.prepare('SELECT skill_levels AS levels FROM characters WHERE id = 1').get().levels)[16622], 5);
  assert.equal((await pilot.get('/invention')).inventor, 'Director');
  const before = (await pilot.get('/me')).fees.skillsVersion;
  db.exec("UPDATE characters SET skill_levels = '{}' WHERE id = 1");
  assert.notEqual((await pilot.get('/me')).fees.skillsVersion, before);
  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ characterInvention: false }) });
  assert.equal((await pilot.get('/invention')).inventor, null);
});

test('an item page lists the skills to invent its blueprint, with the levels of the character', async (t) => {
  const { db, data, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const skillsOf = async (typeId) => (await pilot.get(`/items/${typeId}`)).inventionSkills;
  assert.equal(await skillsOf(11371), null); // the sample blueprints don't say
  data.inventions.get(11372)[0].skills = [{ id: 21791, name: 'Minmatar Encryption Methods', level: 1, perLevel: 1 / 40 }, { id: 22242, name: 'Capital Ship Construction', level: 1, perLevel: 0 }];
  db.exec(`UPDATE characters SET skill_levels = '{"21791":4}' WHERE id = 1`);
  const known = await skillsOf(11371);
  assert.deepEqual([known.character, known.known, known.skills.map((s) => [s.name, s.needed, s.level])],
    ['Director', true, [['Minmatar Encryption Methods', 1, 4], ['Capital Ship Construction', 1, 0]]]);
  db.exec('UPDATE characters SET skill_levels = NULL WHERE id = 1');
  assert.deepEqual((await skillsOf(11371)).skills.map((s) => s.level), [null, null]);
  assert.equal(await skillsOf(587), null); // Tech I isn't invented
});

test('What To Build and Recommended Jobs say what an original to buy costs', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const wolf = async () => (await pilot.get('/blueprints')).rows.find((r) => r.typeId === 11371);
  assert.equal((await wolf()).original, null); // they have the original to invent it from
  assert.deepEqual((await pilot.get('/invention?buy=1')).rows.map((r) => r.buyOriginal), [false]);
  db.exec('DELETE FROM blueprints');
  assert.deepEqual((await wolf()).original, { name: 'Rifter Blueprint', price: 2_800_000, invent: true });
  assert.deepEqual((await pilot.get('/blueprints')).rows.find((r) => r.typeId === 587).original, { name: 'Rifter Blueprint', price: 2_800_000, invent: false });
  assert.deepEqual((await pilot.get('/invention')).rows, []);
  assert.deepEqual((await pilot.get('/invention?buy=1')).rows.map((r) => [r.name, r.buyOriginal, r.originalPrice]), [['Wolf', true, 2_800_000]]);
});

test('the Margin Finder warns when building costs less than the highest buy order', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const { buildCost } = await pilot.get('/items/587');
  let version = 0;
  const buildAt = async (buy) => {
    db.prepare('UPDATE prices SET buy = ? WHERE type_id = 587').run(buy);
    db.prepare("INSERT OR REPLACE INTO meta VALUES ('prices_at', ?)").run(String(++version));
    return (await pilot.get('/margins')).rows.find((r) => r.typeId === 587).build;
  };
  const { blueprintId, ...build } = await buildAt(buildCost + 1);
  assert.deepEqual(build, { cost: buildCost, blueprint: 'owned', owned: true, original: db.prepare('SELECT 1 FROM blueprints WHERE type_id = ? AND runs = -1').get(blueprintId) !== undefined,
    count: db.prepare('SELECT COUNT(*) AS n FROM blueprints WHERE type_id = ?').get(blueprintId).n, queued: 0 });
  // The button on the wrench adds the best blueprint they have
  assert.equal((await pilot.send('/api/queue?owner=all', { method: 'POST', body: JSON.stringify({ blueprintId, best: {} }) })).status, 200);
  assert.equal((await buildAt(buildCost + 1)).queued, 1);
  assert.equal((await pilot.get('/queue')).jobs[0].name, 'Rifter');
  assert.equal(await buildAt(buildCost), null);
  assert.equal((await pilot.get('/margins')).rows.find((r) => r.typeId === 20172).build, null); // can't be built
  // Without a price for a material there is no telling
  db.prepare('UPDATE prices SET sell = NULL WHERE type_id = 36').run();
  assert.equal(await buildAt(buildCost * 2), null);
});

test('open tabs can tell which version of the pages the server has', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const { pagesVersion } = await pilot.get('/me');
  assert.ok(pagesVersion);
  assert.equal((await pilot.get('/me')).pagesVersion, pagesVersion);
});

test('the size of the ten best buy and sell orders in Jita 4-4 leaves out the largest', async (t) => {
  let down = false, listed;
  const order = (order_id, price, volume_remain, more = {}) => ({ order_id, price, volume_remain, location_id: STATION, is_buy_order: true, min_volume: 1, ...more });
  const { browser } = await startApp(t, {}, (path, init) => {
    if (!path.includes('type_id=587')) return fakeEve(path, init);
    return down ? new Response('{}', { status: 403 }) : new Response(JSON.stringify([...listed,
      order(50, 99, 1, { min_volume: 100 }), order(51, 99, 1, { location_id: STATION + 1 })]));
  });
  t.mock.method(console, 'error', () => {});
  const pilot = browser();
  await pilot.signIn('1-basic');
  const read = async (units) => {
    listed = units.map((n, i) => order(i + 1, 100 - i, n)).reverse();
    const { average, orders } = await pilot.get('/items/587/top-orders');
    return [average, orders.map((o) => o.counted ? o.units : -o.units)];
  };
  // The 11th best price doesn't count at all
  assert.deepEqual(await read([900, 1, 2, 800, 3, 4, 700, 5, 6, 7, 5000]), [4, [-900, 1, 2, -800, 3, 4, -700, 5, 6, 7]]);
  assert.deepEqual(await read([5, 5, 5, 5, 5, 5, 5, 5, 5, 5]), [5, [-5, -5, -5, 5, 5, 5, 5, 5, 5, 5]]);
  assert.deepEqual(await read([10, 20, 90, 30]), [20, [10, 20, -90, 30]]);
  assert.deepEqual(await read([1, 60, 2, 50, 3, 40]), [2, [1, -60, 2, -50, 3, -40]]);
  assert.deepEqual(await read([10, 90]), [50, [10, 90]]);
  assert.deepEqual(await read([]), [null, []]);
  // The lowest sell price at that station, with everything for sale at it
  assert.equal((await pilot.get('/items/587/top-orders')).lowestSell, null);
  listed = [[60003760, 12, 5], [60003760, 11, 2], [60003760, 11, 3], [60008494, 9, 1]].map(([location_id, price, n], i) => ({ ...order(i + 1, price, n), is_buy_order: false, location_id }));
  assert.deepEqual(await pilot.get('/items/587/top-orders'), { average: null, orders: [], sell: { average: 2.5, orders: [{ units: 2, counted: true }, { units: 3, counted: true }, { units: 5, counted: false }] }, lowestSell: { price: 11, units: 5 }, highestBuy: null });
  // Everything at the highest buy price, without orders for a large minimum amount
  listed = [order(1, 90, 5), order(2, 98, 3), order(3, 98, 4)];
  assert.deepEqual((await pilot.get('/items/587/top-orders')).highestBuy, { price: 98, units: 7 });
  listed.push(order(4, 99, 6, { location_id: STATION + 2, system_id: 30000142, range: 'solarsystem' })); // reaches it from the same system
  assert.deepEqual((await pilot.get('/items/587/top-orders')).highestBuy, { price: 99, units: 6 });
  // The size counts orders from nearby, but none below half the best price, such as huge ones for 0.01 ISK. Multifrequency XL, as it was when that went wrong
  const near = { location_id: STATION + 2, system_id: 30000142, range: '1' };
  listed = [order(1, 863, 10), order(2, 863, 10, near), order(3, 862, 26, near), order(4, 862, 67), order(5, 862, 5), order(6, 862, 6, near), order(7, 855, 50, near), order(8, 431, 100), order(9, 0.05, 1e7), order(10, 0.01, 1e5)];
  const size = ({ average, orders }) => [average, orders.map((o) => o.counted ? o.units : -o.units)];
  assert.deepEqual(size(await pilot.get('/items/587/top-orders')), [7.75, [10, 10, -26, -67, 5, 6, -50]]);
  listed = [order(1, 100, 5), order(2, 200, 7), order(3, 201, 900)].map((o) => ({ ...o, is_buy_order: false }));
  assert.deepEqual(size((await pilot.get('/items/587/top-orders')).sell), [6, [5, 7]]);
  // Sell orders count the same way, from the lowest price up
  listed = [900, 1, 2, 800, 3, 4, 700, 5, 6, 7, 5000].map((n, i) => ({ ...order(i + 1, 100 + i, n), is_buy_order: false })).reverse();
  const { sell } = await pilot.get('/items/587/top-orders');
  assert.deepEqual([sell.average, sell.orders.map((o) => o.counted ? o.units : -o.units)], [4, [-900, 1, 2, -800, 3, 4, -700, 5, 6, 7]]);
  assert.equal((await pilot.send('/api/items/11372/top-orders')).status, 404); // not on the market
  down = true;
  assert.equal((await pilot.send('/api/items/587/top-orders')).status, 503);
});

test('the margins of a few items come from the orders right now, or from older prices while EVE does not answer', async (t) => {
  let down = false;
  const order = (order_id, is_buy_order, price, more = {}) => ({ order_id, type_id: 587, is_buy_order, price, location_id: 60003760, volume_remain: 1, volume_total: 1, min_volume: 1, range: 'region', duration: 90, issued: '2026-01-01T00:00:00Z', ...more });
  const listed = [order(1, true, 100), order(2, true, 90), order(3, true, 140, { min_volume: 50 }), order(4, true, 150, { location_id: 60008494 }), order(5, false, 200), order(6, false, 210)];
  const { db, browser } = await startApp(t, {}, (path, init) => {
    const { searchParams, pathname } = new URL(path);
    if (!searchParams.get('type_id') || !pathname.startsWith('/markets/')) return fakeEve(path, init);
    return new Response(JSON.stringify(down ? { error: 'down' } : searchParams.get('type_id') === '587' ? listed : []), { status: down ? 400 : 200 });
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  const { salesTax, brokerFee } = (await pilot.get('/dashboard')).sold;
  const { station, rows } = await pilot.get('/margins/now?types=587,34,587,11372,x');
  assert.equal(station, 60003760);
  const cost = 100 * (1 + brokerFee / 100);
  assert.deepEqual(rows[0], { typeId: 587, live: true, buy: 100, sell: 200, margin: (200 * (1 - (salesTax + brokerFee) / 100) - cost) / cost * 100 });
  assert.deepEqual(rows.slice(1), [{ typeId: 34, live: true, buy: null, sell: null, margin: null }]); // 11372 isn't on the market
  assert.equal((await pilot.send('/api/margins/now?types=587&station=1')).status, 400);
  // A buy order next door counts when its range reaches the station, and the Margin Finder and the item's page agree.
  db.exec('DELETE FROM stargates; INSERT INTO stargates VALUES (30000142, 30000144), (30000144, 30000142), (30000144, 30000145)');
  const near = (id, price, system_id, range) => order(id, true, price, { location_id: id * 1000, system_id, range });
  listed.push(near(10, 120, 30000144, '1'), near(11, 121, 30000144, 'solarsystem'), near(12, 122, 30000144, 'station'), near(13, 123, 30000145, 'region'), near(14, 124, 30000142, 'station'));
  const bestBuy = async () => (await pilot.get('/margins/now?types=587')).rows[0].buy;
  assert.equal(await bestBuy(), 120);
  listed.push(near(15, 125, 30000142, 'solarsystem'));
  assert.equal(await bestBuy(), 125);
  down = true;
  const [older] = (await pilot.get('/margins/now?types=34')).rows;
  assert.equal(older.live, false);
  assert.ok(older.sell > 0);
  const { book, near: nearby, add } = createOrderBook(60003760, { steps: true, reaches: reaching(db, 30000142) });
  add(listed);
  assert.equal(book.get(587).buy, 100); // other pages go on with the station itself
  savePrices(db, book, { near: nearby });
  assert.equal((await pilot.get('/items/587')).trade.buy, 125);
  assert.equal((await pilot.get('/margins')).rows.find((r) => r.typeId === 587).buy, 125);
  savePrices(db, book);
  assert.equal((await pilot.get('/items/587')).trade.buy, 100);
});

test('the Margin Finder only marks the orders of the character someone trades with', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  await pilot.signIn('2-old'); // the same person's second character
  const ordered = async (id) => (await (await pilot.send('/api/margins', { headers: { 'X-Character': String(id) } })).json()).rows.filter((r) => r.ordered).map((r) => r.typeId).sort((a, b) => a - b);
  assert.deepEqual([await ordered(1), await ordered(2)], [[34, 587, 11545], [587]]);
});

test('the Margin Finder marks what someone already has an order for', async (t) => {
  const { db, browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-basic');
  await member.signIn('2-basic');
  const ordered = async (who, station = STATION) => (await who.get(`/margins?station=${station}`)).rows.filter((r) => r.ordered).map((r) => r.typeId).sort((a, b) => a - b);
  assert.deepEqual(await ordered(director), [34, 587, 11545]); // whether they buy or sell it
  assert.deepEqual(await ordered(member), []); // someone else's personal order
  const version = async () => (await director.get('/me')).marginsVersion;
  const before = await version();
  db.prepare("DELETE FROM market_orders WHERE data ->> '$.type_id' = 587").run();
  assert.deepEqual(await ordered(director), [34, 11545]);
  const without = await version();
  assert.notEqual(without, before); // so an open page shows it again
  // It doesn't matter where the order is
  db.prepare("UPDATE market_orders SET data = json_set(data, '$.location_id', 60008494) WHERE data ->> '$.type_id' = 11545").run();
  assert.deepEqual(await ordered(director), [34, 11545]);
  assert.ok((await ordered(director, 60008494)).includes(11545));
});

test('the market window opens in the game of the person who asks', async (t) => {
  const opened = [];
  let status = 204;
  const { browser } = await startApp(t, {}, (path, init) => {
    const url = new URL(path);
    if (url.pathname !== '/ui/openwindow/marketdetails') return fakeEve(path, init);
    opened.push([init.method, url.search, init.headers.Authorization]);
    return new Response(status === 204 ? null : '{}', { status });
  });
  t.mock.method(console, 'error', () => {});
  const director = browser(), member = browser();
  await director.signIn('1-basic');
  await member.signIn('2-old');
  const open = (who, characterId, typeId = 587) => who.send(`/api/items/${typeId}/open-market`, { method: 'POST', body: JSON.stringify({ characterId }) });
  assert.equal((await open(director, 1)).status, 200);
  assert.deepEqual(opened, [['POST', '?type_id=587', 'Bearer access-1']]);

  assert.equal((await open(director, 2)).status, 403); // someone else's character
  assert.equal((await open(director, 1, 11372)).status, 404); // not on the market
  const refused = await open(member, 2); // signed in before the app asked for this
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /Sign in with Member again/);
  assert.equal(opened.length, 1);
  assert.equal((await director.get('/me')).characters[0].opensWindows, true);
  assert.equal((await member.get('/me')).characters[0].opensWindows, false);

  // A window that opens minutes later is no use, so it asks only once
  status = 502;
  assert.equal((await open(director, 1)).status, 503);
  assert.equal(opened.length, 2);
  status = 403;
  assert.equal((await open(director, 1)).status, 409);
});

test('an order waits for newer prices after its market is opened in the game', async (t) => {
  let status = 204, fresh = 300_000;
  const asked = [];
  const { db, orders, browser } = await startApp(t, {}, async (path, init) => {
    const url = new URL(path);
    if (url.pathname === '/ui/openwindow/marketdetails') return new Response(status === 204 ? null : '{}', { status });
    const res = await fakeEve(path, init);
    if (url.searchParams.get('type_id') !== '587' || !url.pathname.endsWith('/orders')) return res;
    asked.push(url.pathname);
    const list = await res.json();
    list.find((o) => o.order_id === 35).volume_remain = 50; // not a small order, which wouldn't count
    return new Response(JSON.stringify(list), { status: res.status, headers: { ...Object.fromEntries(res.headers), date: new Date().toUTCString(), expires: new Date(Date.now() + fresh).toUTCString() } });
  });
  t.mock.method(console, 'error', () => {});
  const pilot = browser(), other = browser();
  await pilot.signIn('1-basic');
  await other.signIn('2-old');
  const open = (who, characterId, orderId) => who.send('/api/items/587/open-market', { method: 'POST', body: JSON.stringify({ characterId, orderId }) });
  const state = async () => (await pilot.get('/orders')).rows.find((r) => r.id === 31).state;
  const book = () => db.prepare('SELECT due_at, quiet FROM market_books WHERE type_id = 587').get();
  const beaten = (await pilot.get('/me')).beatenMargins.length;
  assert.equal(await state(), 'beaten');

  status = 502;
  await open(pilot, 1, 31);
  assert.equal(await state(), 'beaten'); // nothing opened
  status = 204;
  orderOpened(db, 31, ['char:2']); // not theirs
  assert.equal(await state(), 'beaten');

  db.exec('UPDATE market_books SET quiet = 6, due_at = due_at + 3000000');
  const before = await pilot.get('/me');
  await open(pilot, 1, 31);
  assert.equal(await state(), 'opened');
  assert.equal(book().quiet, 0);
  assert.ok(Math.abs(book().due_at - Date.now() - 300_000) < 5000);
  const after = await pilot.get('/me');
  assert.equal(after.beatenMargins.length, beaten - 1);
  assert.notEqual(after.ordersVersion, before.ordersVersion);

  // Opening the page doesn't check too early. The button does, but EVE may still give an answer from before.
  db.exec('UPDATE market_books SET read_at = read_at - 360000');
  asked.length = 0;
  await pilot.get('/orders?opened=1');
  assert.equal(asked.length, 0);
  fresh = 60_000;
  await pilot.send('/api/orders/refresh', { method: 'POST' });
  assert.deepEqual([asked.length, await state()], [1, 'opened']);
  assert.ok(book().due_at > Date.now() + 290_000);

  fresh = 300_000;
  db.exec('UPDATE market_books SET due_at = 1 WHERE type_id = 587; UPDATE opened_orders SET opened_at = opened_at - 300000');
  await orders.sync();
  assert.equal(await state(), 'beaten');
  assert.equal(db.prepare('SELECT count(*) AS n FROM opened_orders').get().n, 0);
});

test('someone without a blueprint is shown where it is sold, closest to Jita first', async (t) => {
  let asked = 0;
  let down = false;
  const { db, browser } = await startApp(t, {}, (path, init) => {
    const url = new URL(path);
    const m = /^\/markets\/(\d+)\/orders$/.exec(url.pathname);
    if (!m) return fakeEve(path, init);
    asked++;
    if (down) return new Response('{}', { status: 403 });
    const order = (location_id, system_id, price, volume_remain, duration = 365) => ({ location_id, system_id, price, volume_remain, duration });
    return new Response(JSON.stringify(url.searchParams.get('type_id') !== '17322' && url.searchParams.get('type_id') !== '691' ? []
      : m[1] === '10000002' ? [order(STATION, 30000142, 900, 1), order(STATION, 30000142, 700, 2), order(STATION, 30000142, 1, 9, 90)]
      : m[1] === '10000043' ? [order(STRUCTURE, 30000144, 500, 4)] : []));
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  assert.deepEqual((await pilot.get('/items/11545')).buyBlueprint, { typeId: 17322, name: 'Sample Armor Plate Blueprint', invent: false });
  const offers = await pilot.get('/items/11545/blueprint-offers');
  assert.deepEqual(offers.map((o) => [o.place, o.structure, o.system, o.region, o.price, o.quantity, o.jumps, o.safeJumps]),
    [['Jita 4-4', false, 'Jita', 'The Forge', 700, 3, 0, 0], [null, true, 'Perimeter', 'Domain', 500, 4, 1, 1]]);
  const before = asked;
  await pilot.get('/items/11545/blueprint-offers');
  assert.equal(asked, before); // remembered

  // The pilot has a Rifter blueprint, which the Wolf is invented from
  for (const id of [587, 11371]) {
    assert.equal((await pilot.get(`/items/${id}`)).buyBlueprint, null);
    assert.equal((await pilot.send(`/api/items/${id}/blueprint-offers`)).status, 404);
  }
  db.exec('DELETE FROM blueprints');
  assert.deepEqual((await pilot.get('/items/11371')).buyBlueprint, { typeId: 691, name: 'Rifter Blueprint', invent: true });
  t.mock.method(console, 'error', () => {});
  down = true;
  assert.equal((await pilot.send('/api/items/11371/blueprint-offers')).status, 503);
  down = false;
  assert.equal((await pilot.get('/items/11371/blueprint-offers')).length, 2); // a failure isn't remembered
});

test('someone without a blueprint is shown the copies in public contracts', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  assert.equal((await pilot.get('/items/11545')).copies, null); // not read yet
  const copy = { typeId: 17322, price: 100, runs: 5, copies: 2, me: 3, te: 2, locationId: STATION, systemId: 30000142, regionId: 10000002, expiresAt: Date.now() + 1e6 };
  saveCopies(db, { readAt: 5, rows: [{ ...copy, contractId: 1 }, { ...copy, contractId: 2 }, { ...copy, contractId: 3, expiresAt: 1 },
    { ...copy, contractId: 4, price: 8, runs: 1, copies: 1, locationId: STRUCTURE, systemId: null }, { ...copy, contractId: 5, typeId: 691 }] });
  const { copies } = await pilot.get('/items/11545');
  assert.equal(copies.readAt, 5);
  assert.deepEqual(loadMarket(db).copies.get(17322), { perRun: 8, me: 3 });
  // Where the structure is isn't known, so it comes last although it is cheaper
  assert.deepEqual(copies.offers.map((o) => [o.structure, o.system, o.jumps, o.runs, o.copies, o.perRun, o.contracts]),
    [[false, 'Jita', 0, 5, 2, 10, 2], [true, null, null, 1, 1, 8, 1]]);
  assert.equal((await pilot.get('/items/587')).copies, null); // they have this blueprint
  assert.equal((await pilot.get('/items/11371')).copies, null); // and can invent this one from it
  db.exec('UPDATE blueprints SET runs = 5 WHERE type_id = 691'); // a copy runs out, so it isn't enough
  assert.deepEqual((await pilot.get('/items/11371')).copies.offers, []);
  assert.deepEqual((await pilot.get('/items/11371')).buyBlueprint, { typeId: 691, name: 'Rifter Blueprint', invent: true });
});

test('an item shows where its blueprints are, only to people who can see them', async (t) => {
  const { db, browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  const prints = async (who, query = '') => (await who.get(`/items/587${query}`)).blueprints;
  const own = { itemId: 7001, typeId: 691, queued: 0, owner: 'char:1', location: STRUCTURE, original: true, me: 9, te: 18, count: 1, runs: 0,
    container: { name: 'BPO box', type: 'Container' }, place: `Unknown location ${STRUCTURE}` };
  const corporations = { itemId: 7002, typeId: 691, queued: 0, owner: `corp:${HOME}`, location: STATION, original: false, me: 5, te: 10, count: 1, runs: 20, container: null, place: 'Jita 4-4' };
  assert.deepEqual(await prints(director), [own, corporations]);
  assert.deepEqual(await prints(director, `?owner=corp:${HOME}`), [corporations]);
  assert.deepEqual((await prints(member)).map((b) => [b.owner, b.container.name]), [['char:2', null]]); // nobody named it

  // Two more copies in the same place count as one row, and rows from before locations were kept use the assets
  db.exec(`INSERT INTO blueprints SELECT owner, item_id + 1, type_id, quantity, runs, me, te, root_location_id, NULL, NULL, NULL FROM blueprints WHERE item_id = 7002`);
  db.exec('UPDATE blueprints SET root_location_id = NULL WHERE item_id = 7001');
  let rows = await prints(director);
  assert.equal(rows[0].place, 'Unknown location');
  assert.deepEqual([rows[1].count, rows[1].runs], [2, 40]);
  db.prepare("INSERT INTO assets VALUES ('char:1', 7001, 691, 1, ?, 0, 0, NULL, NULL, NULL)").run(STATION);
  rows = await prints(director);
  assert.equal(rows[0].place, 'Jita 4-4');
});

test('hangars show by the name the corporation gave them, once a login covers that', async (t) => {
  let down = false;
  const { db, sync, browser } = await startApp(t, {}, (path, init) => down && path.includes('/divisions') ? new Response('{"error":"no"}', { status: 403 }) : fakeEve(path, init));
  const director = browser();
  const names = async () => (await director.get('/me')).corporations.map((c) => c.hangarNames);
  await director.signIn('1-oldcorp');
  assert.deepEqual(await names(), [null]);
  await director.signIn('1-corp');
  assert.deepEqual(await names(), [{ 3: 'Market', 7: 'Moon & goo' }]);
  // An outage keeps the names, and doesn't get in the way of the assets
  down = true;
  db.exec('UPDATE corporations SET hangars_at = 0, sync_after = 0');
  await sync.syncDue();
  assert.deepEqual(await names(), [{ 3: 'Market', 7: 'Moon & goo' }]);
  assert.equal(db.prepare('SELECT sync_error AS e FROM corporations').get().e, null);
});

test('container names survive an item EVE has no name for, and an outage', async (t) => {
  let down = false;
  const boxes = [1101, 1102, 1103, 1104, 1105];
  const { db, sync, browser } = await startApp(t, {}, (path, init) => {
    const route = new URL(path).pathname;
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status });
    if (route === '/characters/1/assets/names') {
      const ids = JSON.parse(init.body);
      if (down) return json({ error: 'no' }, 403);
      return ids.includes(1103) ? json({ error: 'Invalid IDs in the request' }, 404)
        : json(ids.map((item_id) => ({ item_id, name: `Box ${item_id}` })));
    }
    if (route === '/characters/1/assets') return json(boxes.map((item_id) => ({ item_id, type_id: 17366, quantity: 1, location_id: STATION })));
    if (route === '/characters/1/blueprints') {
      return json(boxes.map((location_id, i) => ({ item_id: 7100 + i, type_id: 691, quantity: -1, runs: -1,
        material_efficiency: 10, time_efficiency: 20, location_id })));
    }
    return fakeEve(path, init);
  });
  await browser().signIn('1-basic');
  const names = () => db.prepare('SELECT container_name AS name FROM blueprints ORDER BY container_id').all().map((r) => r.name);
  const expected = ['Box 1101', 'Box 1102', null, 'Box 1104', 'Box 1105'];
  assert.deepEqual(names(), expected);
  down = true;
  db.exec('UPDATE characters SET sync_after = 0');
  await sync.syncDue();
  assert.deepEqual(names(), expected);
  assert.equal(db.prepare('SELECT sync_error AS e FROM characters').get().e, null);
});

test('people outside the first corporation are refused', async (t) => {
  const { browser } = await startApp(t);
  await browser().signIn('1-basic');
  const stranger = browser();
  assert.equal(await stranger.signIn('3-basic'), '/?error=corporation');
  assert.equal((await stranger.send('/api/me')).status, 401);
});

test('corporation assets are only for directors and people they approve', async (t) => {
  const { browser } = await startApp(t);
  const director = browser(), member = browser();
  assert.equal(await director.signIn('1-corp'), '/#characters');
  await member.signIn('2-basic');
  const corp = `corp:${HOME}`;
  const mine = await director.get(`/items?owner=${corp}`);
  assert.equal(mine.rows.find((r) => r.typeId === 34).quantity, 1_000_000);

  assert.equal((await member.send(`/api/items?owner=${corp}`)).status, 403);
  assert.equal((await member.get('/items')).rows.find((r) => r.typeId === 34).quantity, 500);
  const viewer = `/api/corporations/${HOME}/viewers/2`;
  const approve = { method: 'PUT', body: '{"approved":true}' };
  assert.equal((await member.send(viewer, approve)).status, 403);

  assert.equal((await director.send(viewer, approve)).status, 200);
  assert.equal((await member.send(`/api/items?owner=${corp}`)).status, 200);
  await director.send(viewer, { method: 'PUT', body: '{"approved":false}' });
  assert.equal((await member.send(`/api/items?owner=${corp}`)).status, 403);
});

test('a member without the Director role is told so', async (t) => {
  const { browser } = await startApp(t);
  const member = browser();
  await member.signIn('2-corp');
  const me = await member.get('/me');
  assert.equal(me.characters[0].missingDirector, true);
  assert.deepEqual(me.corporations, []);
});

test('a CEO can connect corporation assets even when EVE lists no roles', async (t) => {
  const { browser } = await startApp(t);
  const boss = browser();
  await boss.signIn('4-corp');
  const me = await boss.get('/me');
  assert.equal(me.characters[0].missingDirector, false);
  assert.ok(me.corporations[0].syncedAt);
  assert.equal((await boss.get(`/items?owner=corp:${HOME}`)).rows[0].quantity, 1_000_000);
});

test('connecting the corporation after a plain sign-in does not claim the role is missing before asking EVE', async (t) => {
  const { db, browser, sync } = await startApp(t);
  const director = browser();
  await director.signIn('1-basic');
  db.prepare("UPDATE characters SET scopes = ?, sync_after = 0, roles_checked_at = NULL").run([...PERSONAL_SCOPES, ...CORPORATION_SCOPES].join(' '));
  const before = (await director.get('/me')).characters[0];
  assert.equal(before.missingDirector, false);
  assert.equal(before.checkingRoles, true);
  await sync.syncDue();
  assert.equal((await director.get('/me')).corporations.length, 1);
});

test('"Check for updates" notices a new Director role without waiting for the next asset sync', async (t) => {
  const { browser } = await startApp(t);
  const member = browser();
  await member.signIn('2-corp');
  assert.equal((await member.get('/me')).characters[0].missingDirector, true);
  PEOPLE[2].roles = ['Director'];
  t.after(() => { PEOPLE[2].roles = []; });
  await member.send('/api/sync', { method: 'POST' });
  assert.ok((await member.get('/me')).corporations[0].syncedAt);
});

test('if EVE refuses one director, another one is used, and a refusal is explained', async (t) => {
  const { db, browser, sync } = await startApp(t);
  const director = browser(), boss = browser();
  PEOPLE[1].refused = true;
  t.after(() => { delete PEOPLE[1].refused; });
  await director.signIn('1-corp');
  assert.match((await director.get('/me')).corporations[0].error, /Check that Director has the Director role/);
  await boss.signIn('4-corp');
  const corp = (await director.get('/me')).corporations[0];
  assert.equal(corp.error, null);
  assert.ok(corp.syncedAt);
});

test('leaving the corporation ends access and approval', async (t) => {
  const { db, browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  await director.send(`/api/corporations/${HOME}/viewers/2`, { method: 'PUT', body: '{"approved":true}' });
  PEOPLE[2].corp = OTHER;
  t.after(() => { PEOPLE[2].corp = HOME; });
  db.prepare('UPDATE characters SET corp_checked_at = 0').run();
  assert.equal((await member.send('/api/me')).status, 403);
  assert.equal(db.prepare('SELECT count(*) AS n FROM corporation_viewers').get().n, 0);
});

test('a plain sign-in keeps corporation access from an earlier one', async (t) => {
  const { browser } = await startApp(t);
  await browser().signIn('1-corp');
  const again = browser();
  await again.signIn('1-basic');
  assert.equal((await again.get('/me')).corporations[0].director, true);
});

test('a sold character does not bring its old account along', async (t) => {
  const { browser } = await startApp(t);
  const seller = browser(), buyer = browser();
  await seller.signIn('1-basic-seller');
  await seller.signIn('2-basic');
  await buyer.signIn('1-basic-buyer');
  assert.deepEqual((await buyer.get('/me')).characters.map((c) => c.id), [1]);
  assert.deepEqual((await seller.get('/me')).characters.map((c) => c.id), [2]);
});

test('sign-in needs the state from the same browser', async (t) => {
  const { browser } = await startApp(t);
  const attacker = browser(), victim = browser();
  const start = await attacker.send('/auth/login');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const res = await victim.send(`/auth/callback?code=1-basic&state=${state}`);
  assert.equal(res.headers.get('location'), '/?error=login');
  assert.equal(victim.jar.session, undefined);
});

test('changes need the app header, and bad settings are refused', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const save = (body, headers) => pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify(body), headers });
  assert.equal((await save({ runs: 5 }, { 'X-Requested-With': '' })).status, 403);
  assert.equal((await save({ runs: 0 })).status, 400);
  assert.equal((await save({ buildSystem: 'Nowhere' })).status, 400);
  assert.equal((await save({ buildSystem: 'perimeter', productPrice: 'buy' })).status, 200);
  const saved = await pilot.get('/settings');
  assert.equal(saved.setups[0].buildSystem, 'Perimeter');
  assert.equal((await pilot.get('/items')).rows.find((r) => r.typeId === 587).jita, 610_000);
});

test('an expired EVE login asks to sign in again and keeps the old assets', async (t) => {
  const { db, sync, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  db.prepare('UPDATE characters SET access_expires_at = 0, sync_after = 0').run();
  await sync.syncDue();
  assert.equal((await pilot.get('/me')).characters[0].needsLogin, true);
  assert.ok((await pilot.get('/items')).rows.length);
});

test('pages can count down to the next price and asset refresh', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { db, schedule, browser } = await startApp(t);
  const director = browser();
  await director.signIn('1-corp');
  let me = await director.get('/me');
  assert.equal(me.pricesIn, null); // nothing scheduled, as with sample data
  assert.equal(me.characters[0].refreshIn, null);

  const minute = 60_000;
  await schedule.repeat(PRICE_JOB, 30 * minute, async () => {});
  await schedule.repeat(ASSET_JOB, 5 * minute, async () => {});
  db.prepare('UPDATE characters SET sync_after = ?').run(Date.now() + 12 * minute);
  db.prepare('UPDATE corporations SET sync_after = ?').run(Date.now() - minute);
  me = await director.get('/me');
  assert.equal(me.pricesIn, 30 * minute);
  // Due in 12 minutes, and looked at every 5, so it is read after 15.
  assert.equal(me.characters[0].refreshIn, 15 * minute);
  assert.equal(me.corporations[0].refreshIn, 5 * minute);

  db.prepare('UPDATE characters SET refresh_token = NULL').run();
  me = await director.get('/me');
  assert.equal(me.characters[0].refreshIn, null);
  assert.equal(me.corporations[0].refreshIn, null);
});

test('a failed job counts down to its retry, and a running one is due now', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
  t.mock.method(console, 'error', () => {});
  const schedule = createSchedule();
  let finish;
  const run = schedule.repeat('Job', 600_000, () => new Promise((resolve, reject) => { finish = reject; }));
  t.mock.timers.setTime(1e12 + 5000);
  assert.equal(schedule.msUntil('Job'), 0);
  finish(new Error('EVE is down'));
  await run;
  assert.equal(schedule.msUntil('Job'), 60_000);
  assert.equal(schedule.msUntil('Other'), null);
});

test('the EVE client waits when told to slow down and retries server errors', async () => {
  const answers = [new Response('{}', { status: 429, headers: { 'retry-after': '7' } }),
    new Response('oops', { status: 502 }), new Response('[1]')];
  const waits = [];
  const esi = createEsi({ contact: 'me', fetch: async () => answers.shift(), wait: async (ms) => { waits.push(ms); } });
  assert.deepEqual((await esi.request('/x')).data, [1]);
  assert.ok(waits[0] > 6000 && waits[0] <= 7000);
});

test('one used-up allowance does not hold up other requests', async () => {
  const refused = new Set(['/characters/1/assets']);
  let waits = [];
  const esi = createEsi({ contact: '', wait: async (ms) => { waits.push(ms); refused.clear(); },
    fetch: async (url) => (refused.has(new URL(url).pathname)
      ? new Response('{}', { status: 429, headers: { 'retry-after': '600' } }) : new Response('[]')) });
  await esi.request('/characters/1/assets?page=1', { token: 'a' });
  assert.equal(waits.length, 1);

  waits = [];
  await esi.request('/markets/10000002/history?type_id=34');
  await esi.request('/characters/1/blueprints', { token: 'a' });
  await esi.request('/characters/2/assets', { token: 'b' });
  assert.deepEqual(waits, []);
  await esi.request('/characters/1/assets?page=2', { token: 'a' });
  assert.ok(waits[0] > 590_000);
});

test('too many errors overall hold up every request', async () => {
  const answers = [new Response('{}', { status: 420, headers: { 'x-esi-error-limit-reset': '30' } })];
  const waits = [];
  const esi = createEsi({ contact: '', fetch: async () => answers.shift() ?? new Response('[]'),
    wait: async (ms) => { waits.push(ms); } });
  await esi.request('/x');
  await esi.request('/y');
  assert.equal(waits.length, 2);
  assert.ok(waits.every((ms) => ms > 29_000 && ms <= 30_000));
});

test('pages stay quick while EVE is slow, and share one corporation check', async (t) => {
  let checks = 0;
  let answer = null;
  const { db, browser } = await startApp(t, {}, (path, init) => {
    if (!answer || !path.endsWith('/characters/affiliation')) return fakeEve(path, init);
    checks++;
    return answer;
  });
  const member = browser();
  await browser().signIn('1-basic');
  await member.signIn('2-basic');

  let settle;
  answer = new Promise((resolve) => { settle = resolve; });
  db.prepare('UPDATE characters SET corp_checked_at = 0').run();
  const pages = await Promise.all(['/api/me', '/api/items', '/api/blueprints'].map((p) => member.send(p)));
  assert.deepEqual(pages.map((r) => r.status), [200, 200, 200]);
  assert.equal(checks, 1);

  // The late answer still counts
  settle(new Response(JSON.stringify([{ character_id: 2, corporation_id: OTHER }])));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal((await member.send('/api/me')).status, 403);
});

test('a failed corporation check is not repeated on every page', async (t) => {
  let checks = 0;
  let down = false;
  const { db, browser } = await startApp(t, {}, (path, init) => {
    if (!down) return fakeEve(path, init);
    checks++;
    return new Response('{}', { status: 503 });
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  t.mock.method(console, 'warn', () => {});
  down = true;
  db.prepare('UPDATE characters SET corp_checked_at = 0').run();
  for (let i = 0; i < 4; i++) assert.equal((await pilot.send('/api/me')).status, 200);
  assert.equal(checks, 5); // one check, with its retries
});

test('pages are told about a slow asset refresh while it runs, with an estimate from the last one', async (t) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let hold = false;
  const { db, sync, progress, browser } = await startApp(t, {}, async (path, init) => {
    if (hold && /\/assets/.test(path)) await held;
    return fakeEve(path, init);
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  assert.deepEqual((await pilot.get('/me')).loads, []);
  progress.took('char:1', 30_000);
  db.exec('UPDATE characters SET sync_after = 0');
  hold = true;
  const running = sync.syncDue();
  const [load] = (await pilot.get('/me')).loads;
  assert.equal(load.kind, 'assets');
  assert.ok(load.msLeft > 25_000 && load.msLeft <= 30_000);
  release();
  await running;
  assert.deepEqual((await pilot.get('/me')).loads, []);
});

test('the jobs page lists personal and corporation jobs with their status', async (t) => {
  const { browser } = await startApp(t);
  const director = browser();
  await director.signIn('1-corp');
  const { rows, problems } = await director.get('/jobs');
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(byId), ['1', '2', '11', '12']); // not the delivered one
  assert.deepEqual([byId[1].name, byId[1].activity, byId[1].status, byId[1].units, byId[1].location],
    ['Rifter', 'manufacturing', 'active', 3, 'Jita 4-4']);
  // Its time is up, though EVE still calls it active
  assert.deepEqual([byId[2].status, byId[2].name, byId[2].hasPage, byId[2].runsPerCopy], ['ready', 'Rifter Blueprint', false, 10]);
  assert.deepEqual([byId[11].owner, byId[11].activity, byId[11].units, byId[11].installer, byId[11].location],
    [`corp:${HOME}`, 'reaction', 50_000, 'Member', null]);
  assert.deepEqual([byId[12].status, byId[12].activity, byId[12].name], ['paused', 'material', 'Rifter Blueprint']);
  assert.deepEqual(problems, { logins: [], waiting: [], errors: [], reading: [] });
  assert.deepEqual((await director.get('/jobs?owner=char:1')).rows.map((r) => r.id), [1, 2]);
  // For the count in the menu: one is ready, two will be, and the paused one doesn't count
  const { jobWaits } = await director.get('/me');
  assert.deepEqual([jobWaits.length, jobWaits.filter((ms) => ms === 0).length], [3, 1]);
});

test('the jobs page counts the slots of each character, with the jobs they started for their corporation', async (t) => {
  const { db, browser } = await startApp(t);
  const director = browser(), member = browser();
  await member.signIn('2-basic');
  const slotsOf = async (who) => (await who.get('/jobs')).slots.map((c) => [c.name, c.jobsKnown, c.corporationUnread, c.needsLogin, ...Object.values(c.slots).map((s) => [s.total, s.jobs.length])]);
  // Nobody has connected the corporation. Without any of the skills there is one slot of each kind.
  assert.deepEqual(await slotsOf(member), [['Member', true, true, false, [1, 1], [1, 1], [1, 0]]]);
  const before = (await member.get('/me')).jobsVersion;
  await director.signIn('1-corp');
  // Both corporation jobs, a reaction and a paused research job, are the member's, who can't see them in the list.
  assert.deepEqual(await slotsOf(member), [['Member', true, false, false, [1, 1], [1, 2], [1, 1]]]);
  assert.notEqual((await member.get('/me')).jobsVersion, before);
  const levels = { 3387: 5, 24625: 4, 3406: 5, 24624: 5, 45748: 3 };
  db.prepare('UPDATE characters SET skill_levels = ? WHERE id = 2').run(JSON.stringify(levels));
  assert.deepEqual((await slotsOf(member))[0].slice(4), [[10, 1], [11, 2], [4, 1]]);
  // The same job under both owners takes one slot
  db.exec(`INSERT INTO jobs SELECT 'char:2', job_id, activity_id, blueprint_type_id, product_type_id, runs, licensed_runs, probability, status, starts_at, ends_at, location_id, installer_id
    FROM jobs WHERE job_id = 11`);
  assert.deepEqual((await slotsOf(member))[0].slice(4), [[10, 1], [11, 2], [4, 1]]);
  db.exec("UPDATE characters SET skill_levels = NULL, scopes = '' WHERE id = 2; DELETE FROM job_reads WHERE owner = 'char:2'");
  assert.deepEqual((await slotsOf(member))[0].slice(1, 5), [false, false, true, [null, 1]]);
});

test('corporation jobs are only for directors and people they approve', async (t) => {
  const { browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  const corp = `/api/jobs?owner=corp:${HOME}`;
  assert.equal((await member.send(corp)).status, 403);
  assert.ok((await member.get('/jobs')).rows.every((r) => r.owner === 'char:2'));
  assert.ok(!(await member.get('/me')).jobsVersion.includes('corp:'));
  await director.send(`/api/corporations/${HOME}/viewers/2`, { method: 'PUT', body: '{"approved":true}' });
  assert.equal((await (await member.send(corp)).json()).rows.length, 2);
});

test('logins from before the app read jobs keep working, and are asked to sign in again', async (t) => {
  const { browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-oldcorp');
  await member.signIn('2-basic');
  await director.send(`/api/corporations/${HOME}/viewers/2`, { method: 'PUT', body: '{"approved":true}' });
  const me = await director.get('/me');
  assert.ok(me.corporations[0].syncedAt);
  assert.equal(me.corporations[0].error, null);
  const { rows, problems } = await director.get('/jobs');
  assert.deepEqual(rows, []);
  assert.deepEqual(problems.logins, [{ name: 'Director', expired: false, own: true, corporation: `Corp ${HOME}`, corp: true }]);
  assert.deepEqual((await member.get('/jobs')).problems.waiting, [`Corp ${HOME}`]);

  await director.signIn('1-corp');
  assert.equal((await director.get('/jobs')).rows.length, 4);
  assert.deepEqual((await member.get('/jobs')).problems.waiting, []);
});

test('a refused job list is explained and the last known jobs stay', async (t) => {
  const { jobs, browser } = await startApp(t);
  const director = browser();
  await director.signIn('1-corp');
  PEOPLE[1].refused = true;
  t.after(() => { delete PEOPLE[1].refused; });
  await jobs.sync();
  const { rows, problems } = await director.get('/jobs');
  assert.equal(rows.length, 4);
  assert.match(problems.errors[0].error, /Factory Manager or Director/);
  assert.ok(problems.errors[0].readAt);
});

test('pages only hear about new jobs when something changed, and removing a character removes its jobs', async (t) => {
  const { db, jobs, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  await pilot.signIn('2-basic');
  const version = async () => (await pilot.get('/me')).jobsVersion;
  const before = await version();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await jobs.sync();
  assert.equal(await version(), before);
  db.prepare('DELETE FROM jobs WHERE job_id = 1').run();
  await jobs.sync();
  assert.notEqual(await version(), before);
  await pilot.send('/api/characters/2', { method: 'DELETE' });
  assert.equal(db.prepare("SELECT count(*) AS n FROM jobs WHERE owner = 'char:2'").get().n, 0);
});

test('the contracts page lists personal and corporation contracts with what is in them', async (t) => {
  const { db, browser } = await startApp(t);
  const director = browser();
  await director.signIn('1-corp');
  const { rows, problems } = await director.get('/contracts');
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(byId), ['21', '22', '23']);
  assert.deepEqual(byId[21].owners, ['char:1', `corp:${HOME}`]); // in both, but one row
  // The same item on two lines is one kind, and the copy has no price
  assert.deepEqual([byId[21].name, byId[21].first.quantity, byId[21].kinds, byId[21].wants, byId[21].worth, byId[21].unpriced],
    ['Rifter', 3, 2, 1, 3 * 720_000, 1]);
  assert.deepEqual([byId[22].bids, byId[22].highestBid, byId[22].assignee], [2, 9e6, null]);
  assert.deepEqual([byId[23].itemsState, byId[23].acceptor, byId[23].from, byId[23].to, byId[23].dueAt - byId[23].acceptedAt],
    ['hidden', 'Stranger', 'Jita 4-4', 'Unknown location', 3 * 86_400_000]);
  assert.deepEqual(problems, { logins: [], waiting: [], errors: [], reading: [] });

  // For the count in the menu: one is in two lists but counts once, one is in progress, and expired ones don't count
  const open = async () => (await director.get('/me')).openContracts.length;
  assert.equal(await open(), 2);
  db.exec("UPDATE contracts SET data = json_set(data, '$.date_expired', '2020-01-01T00:00:00Z') WHERE contract_id = 21");
  assert.equal(await open(), 1);

  const auction = await director.get('/contracts/22');
  assert.deepEqual(auction.bids.map((b) => [b.bidder, b.amount]), [['Member', 9e6], ['Stranger', 7e6]]);
  assert.deepEqual(auction.items.map((i) => [i.name, i.included, i.copy, i.hasPage]),
    [['Rifter', true, false, true], ['Tritanium', false, false, true], ['Rifter Blueprint', true, true, false]]);
  assert.equal(auction.wanted.worth, 420);
});

test('corporation contracts are only for directors and people they approve', async (t) => {
  const { browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  assert.equal((await member.send(`/api/contracts?owner=corp:${HOME}`)).status, 403);
  assert.deepEqual((await member.get('/contracts')).rows.map((r) => r.id), [21, 22]);
  assert.equal((await member.send('/api/contracts/23')).status, 404);
  assert.ok(!(await member.get('/me')).contractsVersion.includes('corp:'));
  assert.equal((await member.get('/me')).openContracts.length, 2);
  await director.send(`/api/corporations/${HOME}/viewers/2`, { method: 'PUT', body: '{"approved":true}' });
  assert.equal((await member.send('/api/contracts/23')).status, 200);
});

test('logins from before the app read contracts are asked to sign in again, and a refusal keeps the last known ones', async (t) => {
  const { contracts, browser } = await startApp(t);
  const director = browser();
  await director.signIn('1-oldcorp');
  const before = await director.get('/contracts');
  assert.deepEqual([before.rows, before.problems.logins.length], [[], 1]);
  await director.signIn('1-corp');
  PEOPLE[1].refused = true;
  t.after(() => { delete PEOPLE[1].refused; });
  await contracts.sync();
  const { rows, problems } = await director.get('/contracts');
  assert.equal(rows.length, 3);
  assert.match(problems.errors[0].error, /corporation’s contracts/);
});

test('contents are read once, within what EVE allows, and go when the character does', async (t) => {
  const asked = [];
  const { db, contracts, browser } = await startApp(t, {}, (path, init) => {
    const route = new URL(path).pathname;
    if (route === '/characters/1/contracts') {
      return new Response(JSON.stringify(Array.from({ length: 300 }, (_, i) => ({ contract_id: 1000 + i, type: 'item_exchange', status: 'finished',
        availability: 'public', for_corporation: false, issuer_id: 1, issuer_corporation_id: HOME, assignee_id: 0, acceptor_id: 2,
        date_issued: new Date(JOBS_FROM - i * 1000).toISOString(), date_expired: new Date(JOBS_FROM).toISOString() }))));
    }
    if (/\/contracts\/\d+\/items$/.test(route)) asked.push(route);
    return fakeEve(path, init);
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  const first = asked.length;
  assert.ok(first >= 190 && first <= 200, `${first} requests`);
  const { rows } = await pilot.get('/contracts');
  assert.equal(rows.length, 300);
  assert.equal(rows.filter((r) => r.itemsState === 'pending').length, 300 - first);
  assert.equal(rows.find((r) => r.id === 1000).itemsState, 'known'); // the newest come first
  const version = async () => (await pilot.get('/me')).contractsVersion;
  const before = await version();
  await contracts.sync(); // nothing is left to spend yet
  assert.equal(new Set(asked).size, asked.length);
  assert.ok(asked.length <= 200);
  assert.equal(await version(), before);
  await pilot.signIn('2-basic');
  await pilot.send('/api/characters/1', { method: 'DELETE' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM contract_items WHERE contract_id >= 1000').get().n, 0);
});

const forgetSales = (db) => db.exec('DELETE FROM history_files; DELETE FROM history_types; DELETE FROM history_days; DELETE FROM hub_files; DELETE FROM hub_sales');
const states = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.state]));

test('market orders are compared with the others at the same station', async (t) => {
  const { db, browser } = await startApp(t);
  forgetSales(db);
  const director = browser();
  await director.signIn('1-corp');
  const { rows, problems } = await director.get('/orders');
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  // 31: the corporation's own lower price, and a lower one at another station, don't count. 34 is in both lists.
  // 35 is someone else's order for the corporation, so it isn't listed.
  assert.deepEqual(states(rows), { 31: 'best', 32: 'beaten', 33: 'beaten', 34: 'tied' });
  assert.deepEqual([byId[32].rival, byId[32].ahead, byId[32].unitsAhead], [4.2, 2, 14]); // not the one with a large minimum
  assert.deepEqual([byId[33].rival, byId[33].ahead], [4.9, 1]);
  assert.deepEqual([byId[33].locationId, byId[31].locationId], [STRUCTURE, STATION]);
  assert.deepEqual([byId[34].owner, byId[34].issuer], [`corp:${HOME}`, 'Director']);
  assert.deepEqual(problems, { logins: [], waiting: [], errors: [], reading: [] });
  assert.deepEqual([byId[32].smallAhead, byId[33].smallAhead], [null, null]); // nobody knows how much sells
  assert.equal((await director.get('/me')).beatenMargins.length, 2);
  const rifter = byId[31];
  assert.deepEqual([rifter.price, rifter.left, rifter.rival, rifter.location], [695_000, 7, 698_000, 'Jita 4-4']); // fresher than the own list
});

test('Market Orders and its count in the menu follow the character someone trades with', async (t) => {
  const { db, browser } = await startApp(t);
  forgetSales(db);
  const pilot = browser();
  await pilot.signIn('1-corp');
  await pilot.signIn('2-old'); // the same person's second character
  const as = async (id, path) => (await pilot.send(`/api${path}`, { headers: { 'X-Character': String(id) } })).json();
  const first = await as(1, '/orders'), second = await as(2, '/orders');
  assert.deepEqual([first, second].map((o) => o.rows.map((r) => r.id).sort()), [[31, 32, 33, 34], [35]]);
  assert.deepEqual([first, second].map((o) => o.counts.map((c) => [c.name, c.open])), [[['Director', 4]], [['Member', 1]]]);
  assert.deepEqual([first, second].map((o) => o.problems.logins.map((l) => l.name)), [[], ['Member']]);
  const menus = [await as(1, '/me'), await as(2, '/me')];
  assert.deepEqual(menus.map((m) => m.beatenMargins.length), [2, 0]);
  assert.notEqual(menus[0].ordersVersion, menus[1].ordersVersion);
  assert.equal(menus[0].dashboardVersion, menus[1].dashboardVersion); // covers all their orders
  assert.notEqual(menus[0].marginsVersion, menus[1].marginsVersion);
  // Without a pick, their default counts
  await pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify({ tradeCharacter: '2' }) });
  assert.deepEqual((await pilot.get('/orders')).rows.map((r) => r.id), [35]);
});

test('corporation orders are only for directors and people they approve', async (t) => {
  const { browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  assert.deepEqual((await member.get('/orders')).rows, []);
  await director.send(`/api/corporations/${HOME}/viewers/2`, { method: 'PUT', body: '{"approved":true}' });
  assert.deepEqual((await member.get('/orders')).rows.map((r) => r.id), [35]); // the one they placed
});

test('a structure that refuses is not compared, and old logins are asked to sign in again', async (t) => {
  const { db, orders, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-oldcorp');
  const before = await pilot.get('/orders');
  assert.deepEqual([before.rows, before.problems.logins.length], [[], 1]);
  PEOPLE[1].noDocking = true;
  t.after(() => { delete PEOPLE[1].noDocking; });
  await pilot.signIn('1-corp');
  assert.equal(states((await pilot.get('/orders')).rows)[33], 'hidden');
  const version = async () => (await pilot.get('/me')).ordersVersion;
  const known = await version();
  await orders.sync();
  assert.equal(await version(), known);
  delete PEOPLE[1].noDocking;
  db.exec('UPDATE market_books SET read_at = 1, due_at = 1');
  assert.equal(states((await pilot.get('/orders')).rows)[31], 'pending'); // too old to say anything
  await orders.sync();
  assert.equal(states((await pilot.get('/orders')).rows)[33], 'beaten');
  assert.notEqual(await version(), known);
  await pilot.signIn('2-basic');
  await pilot.send('/api/characters/1', { method: 'DELETE' });
  assert.equal(db.prepare("SELECT count(*) AS n FROM market_orders WHERE owner = 'char:1'").get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM market_books WHERE location_id = ?').get(STRUCTURE).n, 0);
});

test('an order that left the market leaves the page while EVE still lists it', async (t) => {
  const { db, browser } = await startApp(t);
  forgetSales(db);
  const pilot = browser();
  await pilot.signIn('1-corp');
  assert.ok((await pilot.get('/orders')).rows.some((r) => r.id === 32));
  db.exec("UPDATE market_books SET orders = '[]' WHERE type_id = 34 AND location_id = 60003760");
  assert.deepEqual((await pilot.get('/orders')).rows.map((r) => r.id).sort(), [31, 33, 34]);
  assert.equal((await pilot.get('/me')).beatenMargins.length, 1);
});

test('an order that left the market is not called the best, unless it is too new to be there', () => {
  const now = Date.now(), book = { read_at: now, orders: [] };
  const order = { id: 1, buy: false, price: 5, left: 1, min: 1, issuedAt: now - 3600_000 };
  assert.equal(compareOrder(order, book, new Set([1]), now).state, 'gone');
  assert.equal(compareOrder(order, book, new Set([1]), now + 2 * 3600_000).state, 'gone'); // also when the prices are old
  const fresh = compareOrder({ ...order, issuedAt: now - 60_000 }, book, new Set([1]), now);
  assert.deepEqual([fresh.state, fresh.rival], ['best', null]);
});

test('an order says when it was last modified, from the market when that is newer', () => {
  const now = Date.now(), mine = new Set([1]);
  const order = { id: 1, buy: false, price: 5, left: 1, min: 1, issuedAt: now - 3600_000 };
  const modified = (more) => compareOrder(order, { read_at: now, orders: [{ id: 1, buy: false, price: 5, left: 1, min: 1, ...more }] }, mine, now).modifiedAt;
  assert.equal(modified({ issuedAt: now - 60_000 }), now - 60_000);
  assert.equal(modified({ issuedAt: now - 7200_000 }), order.issuedAt);
  assert.equal(modified({}), order.issuedAt); // saved before the market's date was kept
  assert.equal(compareOrder(order, undefined, mine, now).modifiedAt, order.issuedAt);
});

test('market orders are read again as soon as EVE may have something newer, and not before', async (t) => {
  const asked = [];
  let fresh = 300_000;
  const { db, orders, browser } = await startApp(t, {}, async (path, init) => {
    const res = await fakeEve(path, init);
    if (!/orders|structures/.test(path)) return res;
    asked.push(new URL(path).pathname);
    const date = Date.now() + 7200_000; // EVE's clock is 2 hours ahead of the server's
    return new Response(await res.text(), { status: res.status, headers: { ...Object.fromEntries(res.headers), date: new Date(date).toUTCString(), expires: new Date(date + fresh).toUTCString() } });
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  const due = db.prepare('SELECT due_at - read_at AS wait FROM market_books').all().map((b) => b.wait);
  assert.ok(due.length === 4 && due.every((ms) => ms > 299_000 && ms < 303_000), due.join());
  asked.length = 0;
  await orders.sync();
  assert.deepEqual(asked, []);
  db.exec('UPDATE market_books SET due_at = 1 WHERE type_id = 587');
  await orders.sync();
  assert.deepEqual(asked, ['/markets/10000002/orders']); // one item, and not the list of own orders
});

test('items whose status stays the same are checked less often, until something changes or someone looks', async (t) => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 60].map((n) => quietWait(n) / 60_000), [5, 5, 5, 10, 20, 40, 60, 60]);
  let undercut = false, repriced = false;
  const asked = [];
  const { db, orders, browser } = await startApp(t, {}, async (path, init) => {
    const url = new URL(path), res = await fakeEve(path, init);
    const rifters = url.searchParams.get('type_id') === '587' && res.ok;
    if (rifters) asked.push(url.pathname);
    const own = url.pathname === '/characters/1/orders';
    if (!rifters && !own) return res;
    const list = (await res.json()).filter((o) => o.order_id !== 35); // which would undercut it from the start
    if (rifters && undercut) list.push({ order_id: 99, price: 5, location_id: STATION, is_buy_order: false, volume_remain: 1 });
    if (own && repriced) list.find((o) => o.order_id === 31).price = 4;
    return new Response(JSON.stringify(list));
  });
  const pilot = browser();
  await pilot.signIn('1-basic');
  const minutes = () => Math.round(db.prepare('SELECT (due_at - read_at) / 60000.0 AS m FROM market_books WHERE type_id = 587').get().m);
  const check = async () => {
    db.exec('UPDATE market_books SET due_at = 1 WHERE type_id = 587');
    await orders.sync();
    return minutes();
  };
  // The page says when, and in a structure everything is due with the first item
  const next = async (id) => (await pilot.get('/orders')).rows.find((r) => r.id === id).nextAt;
  assert.equal(await next(31), db.prepare('SELECT due_at FROM market_books WHERE type_id = 587').get().due_at);
  db.prepare("INSERT INTO market_books VALUES (?, 35, 1, '[]', 5, NULL, 0, NULL)").run(STRUCTURE);
  assert.equal(await next(33), 5);
  db.exec('DELETE FROM market_books WHERE type_id = 35');
  const known = (await pilot.get('/me')).ordersVersion;
  db.exec('UPDATE market_books SET due_at = due_at + 1 WHERE type_id = 587');
  assert.notEqual((await pilot.get('/me')).ordersVersion, known); // so an open page shows the new time
  const waits = [minutes()];
  for (let i = 0; i < 7; i++) waits.push(await check());
  assert.deepEqual(waits, [5, 5, 5, 10, 20, 40, 60, 60]);
  undercut = true;
  assert.equal(await check(), 5);
  for (let i = 0; i < 3; i++) await check();
  assert.equal(minutes(), 10);

  // Opening the page looks again, but not at what was just read
  asked.length = 0;
  await pilot.get('/orders?opened=1');
  assert.equal(asked.length, 0);
  db.exec('UPDATE market_books SET read_at = read_at - 360000');
  await pilot.get('/orders');
  assert.equal(asked.length, 0);
  await pilot.get('/orders?opened=1');
  assert.equal(asked.length, 1);
  assert.equal(minutes(), 20); // still quiet

  // The button does the same, and reads the list of own orders too
  await pilot.send('/api/orders/refresh', { method: 'POST' });
  assert.equal(asked.length, 1);
  db.exec('UPDATE market_books SET read_at = read_at - 360000');
  assert.equal((await pilot.send('/api/orders/refresh', { method: 'POST' })).status, 200);
  assert.deepEqual([asked.length, minutes()], [2, 40]);
  repriced = true;
  await pilot.send('/api/orders/refresh', { method: 'POST' });
  assert.equal(minutes(), 5);
});

test('market orders come with the margin between the best orders at their station, after fees', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const byId = async () => Object.fromEntries((await pilot.get('/orders')).rows.map((r) => [r.id, r]));
  const { fees } = await pilot.get('/me');
  const rows = await byId();
  assert.deepEqual(rows[32].market, { buy: 4.2, sell: 5 }); // not the buy order with a large minimum
  const cost = 4.2 * (1 + fees.brokerFee / 100);
  assert.ok(Math.abs(rows[32].margin - ((5 * (1 - (fees.salesTax + fees.brokerFee) / 100) - cost) / cost) * 100) < 1e-9);
  assert.deepEqual([rows[31].market, rows[31].margin], [null, null]); // nobody buys it there
  // The menu counts by these, because the browser knows the minimum
  forgetSales(db);
  assert.deepEqual((await pilot.get('/me')).beatenMargins, [rows[32].margin, rows[33].margin]);

  // In a structure the standings with Jita's owner don't count
  db.exec('UPDATE characters SET state_standing = 10, navy_standing = 10');
  db.prepare('UPDATE market_books SET orders = ? WHERE location_id = ?').run(JSON.stringify([{ id: 33, buy: false, price: 5, left: 5, min: 1 }, { id: 97, buy: true, price: 4.2, left: 5, min: 1 }]), STRUCTURE);
  const after = await byId();
  assert.ok(after[32].margin > rows[32].margin && after[33].margin < after[32].margin);
});

test('buy orders from the same system or one jump away compete when their range reaches the station', async (t) => {
  let nearby = [];
  const { db, browser } = await startApp(t, {}, async (path, init) => {
    const { searchParams, pathname } = new URL(path);
    if (!pathname.endsWith('/markets/10000002/orders') || searchParams.get('type_id') !== '34') return fakeEve(path, init);
    const orders = await (await fakeEve(path, init)).json();
    return new Response(JSON.stringify([...orders.map((o) => ({ ...o, system_id: 30000142, range: 'region' })), ...nearby]), { status: 200 });
  });
  db.exec('DELETE FROM stargates; INSERT INTO stargates VALUES (30000142, 30000144), (30000144, 30000142), (30000144, 30000145)');
  db.exec("INSERT OR REPLACE INTO systems (id, name, security) VALUES (30000144, 'Perimeter', 1)");
  const pilot = browser();
  const near = (order_id, price, system_id, range, more) => ({ order_id, price, system_id, range, location_id: 1_040_000_000_000 + order_id, is_buy_order: true, volume_remain: 6, min_volume: 1, ...more });
  const see = async (...orders) => {
    nearby = orders;
    db.exec('DELETE FROM market_books');
    await pilot.send('/api/orders/refresh', { method: 'POST' });
    const o = (await pilot.get('/orders')).rows.find((r) => r.id === 32);
    return [o.state, o.rival, o.rivalIn, o.ahead, o.market.buy, o.market.sell];
  };
  await pilot.signIn('1-corp');
  const alone = await see();
  assert.deepEqual(alone, ['beaten', 4.2, null, 2, 4.2, 5]);
  assert.deepEqual(await see(near(201, 4.5, 30000144, '1')), ['beaten', 4.5, 'Perimeter', 3, 4.5, 5]);
  assert.deepEqual((await see(near(201, 4.5, 30000144, 'region')))[1], 4.5);
  assert.deepEqual((await see(near(201, 4.5, 30000142, 'solarsystem')))[1], 4.5);
  assert.deepEqual(await see(near(201, 4.2, 30000144, '5')), ['beaten', 4.2, null, 3, 4.2, 5]); // also at the station for that price
  // Out of reach, too far away, only for large amounts, or a sell order
  assert.deepEqual(await see(near(201, 4.5, 30000144, 'station'), near(202, 4.5, 30000144, 'solarsystem'), near(203, 4.5, 30000142, 'station'), near(204, 4.5, 30000145, 'region'),
    near(205, 4.5, 30000144, '1', { min_volume: 1000 }), near(206, 1, 30000144, 'region', { is_buy_order: false })), alone);
});

test('few units ahead are judged by what sells in a day and by the size of the order', () => {
  const reason = (...numbers) => fewAhead(...numbers)?.reason ?? null; // units ahead, units in the order, sold per day
  assert.equal(reason(90, 500, 1000), 'day');
  assert.equal(reason(100, 500, 1000), 'day'); // exactly 10%
  assert.equal(reason(101, 500, 1000), null);
  assert.equal(reason(360, 500, 1000), null);
  assert.equal(reason(1, 20, 5), 'order');
  assert.equal(reason(4, 20, 5), null);
  assert.equal(reason(5, 1000, 10), 'order'); // exactly half a day
  assert.equal(reason(6, 1000, 10), null);
  assert.deepEqual([reason(1, 1000, 0), reason(1, 1000, null)], [null, null]); // nothing sells, or nobody knows
});

test('the caution sign is for a single small order ahead, next to the sales of its region', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const now = Date.now(), typeId = 587, day = lastPublishedDay(now) - 1;
  const mine = { order_id: 900, type_id: typeId, is_buy_order: false, price: 100, volume_remain: 500, volume_total: 500, issued: new Date(now - 7200_000).toISOString(), duration: 90 };
  const other = (order_id, price, volume_remain) => ({ ...mine, order_id, price, volume_remain });
  const compared = (regionId, others, owner = 'char:1') => {
    saveOrders(db, owner, [{ ...mine, region_id: regionId, location_id: 777 }]);
    saveBook(db, 777, typeId, [mine, ...others]);
    return comparedOrders(db, [owner], now).find((o) => o.id === 900);
  };
  const small = [other(1, 97, 90)];
  const row = db.prepare('INSERT OR REPLACE INTO hub_sales VALUES (?, ?, ?, ?, 1)'), file = db.prepare('INSERT OR REPLACE INTO hub_files VALUES (?, ?, 1)');
  forgetSales(db);
  for (const d of [day, day - 1]) file.run(10000043, d);
  row.run(10000043, day, typeId, 2000); // 1,000 a day over two days
  db.prepare('INSERT INTO history_files VALUES (?, 1, 1)').run(day);
  db.prepare('INSERT INTO history_days VALUES (?, ?, 1, 1, 1, 1000)').run(typeId, day);

  for (const region of [10000043, 10000002]) {
    assert.deepEqual(compared(region, small).smallAhead, { reason: 'day', daily: 1000, units: 90, top: [{ id: 1, left: 90 }, { id: 900, left: 500 }] });
    assert.equal(compared(region, [other(1, 97, 360)]).smallAhead, null);
    assert.equal(compared(region, [other(1, 97, 5), other(2, 98, 5)]).smallAhead, null); // two are too many, however small
  }
  // Those at the same price or behind don't count
  assert.equal(compared(10000043, [...small, other(4, 100, 9000), other(5, 101, 9000)]).smallAhead.units, 90);
  assert.equal(compared(10000001, small).smallAhead, null); // no sales figures for that region
  assert.equal((await pilot.get('/me')).beatenMargins.length, 1);
  compared(10000043, small);
  assert.equal((await pilot.get('/me')).beatenMargins.length, 0);
});

test('the margin is also worked out without the small orders in front', async (t) => {
  const { db } = await startApp(t);
  forgetSales(db);
  const now = Date.now(), typeId = 587, day = lastPublishedDay(now);
  db.prepare('INSERT INTO history_files VALUES (?, 1, 1)').run(day);
  const sold = (units) => db.prepare('INSERT OR REPLACE INTO history_days VALUES (?, ?, 1, 1, 1, ?)').run(typeId, day, units);
  sold(1000);
  const listing = (order_id, is_buy_order, price, volume_remain, min_volume = 1) => ({ order_id, type_id: typeId, is_buy_order, price, volume_remain, volume_total: 900, min_volume,
    region_id: 10000002, location_id: 777, issued: new Date(now - 7200_000).toISOString(), duration: 90 });
  const after = (sells, buys, own = 1) => {
    const book = [...sells.map(([price, left], i) => listing(i + 1, false, price, left)), ...buys.map(([price, left, min], i) => listing(i + 11, true, price, left, min))];
    saveOrders(db, 'char:1', [book.find((o) => o.order_id === own)]);
    saveBook(db, 777, typeId, book.reverse());
    return comparedOrders(db, ['char:1'], now)[0].marketAfter;
  };
  const deep = [[100, 500]], none = { orders: 0, units: 0 };
  assert.deepEqual(after([[104, 30], [105, 40], [120, 800]], deep, 3), { buy: 100, sell: 120, front: { sell: { orders: 2, units: 70 }, buy: none } });
  assert.deepEqual(after([[104, 30], [105, 80], [120, 800]], deep, 3).sell, 105); // 110 together is more than 10%
  assert.equal(after([[104, 800], [120, 800]], deep, 2), null);
  assert.equal(after([[104, 30], [120, 800]], deep, 1), null); // their own order doesn't go away
  assert.equal(after([[104, 30], [104, 800]], deep, 2), null); // nor does the price
  assert.equal(after([[104, 30], [105, 30]], deep, 11), null); // nothing to expect after them
  assert.deepEqual(after([[120, 800]], [[110, 5], [109, 900, 50], [100, 500]]), { buy: 100, sell: 120, front: { sell: none, buy: { orders: 1, units: 5 } } });
  sold(0);
  assert.equal(after([[104, 30], [120, 800]], deep, 2), null);
});

test('a flame shows when others keep changing their orders, and an ice cube when nobody does', async (t) => {
  const { db } = await startApp(t);
  const now = Date.now(), typeId = 587, minute = 60_000;
  const listing = (order_id, price, minutesAgo, more = {}) => ({ order_id, type_id: typeId, is_buy_order: false, price, volume_remain: 5, volume_total: 5,
    region_id: 10000002, location_id: 777, issued: new Date(now - minutesAgo * minute).toISOString(), duration: 90, ...more });
  const mine = listing(900, 100, 5);
  saveOrders(db, 'char:1', [mine]);
  const after = (others, at = now) => {
    saveBook(db, 777, typeId, [mine, ...others], { at });
    const { sign, recent, day } = comparedOrders(db, ['char:1'], at).find((o) => o.id === 900).activity ?? {};
    return [sign, recent, day];
  };
  const fresh = () => db.exec('DELETE FROM market_books');
  assert.deepEqual(after([listing(1, 90, 10), listing(2, 91, 20), listing(3, 92, 239)]), ['busy', 3, 3]); // not their own order
  fresh();
  assert.deepEqual(after([listing(1, 90, 10), listing(2, 91, 20), listing(3, 92, 241)]), [null, 2, 3]);
  fresh();
  assert.deepEqual(after([listing(1, 90, 1441), listing(2, 91, 5000)]), ['still', 0, 0]);
  fresh();
  // Only the ten best on the same side count
  const old = Array.from({ length: 10 }, (_, i) => listing(i + 1, 80 + i, 5000));
  assert.deepEqual(after([...old, listing(11, 95, 1), listing(12, 10, 1, { is_buy_order: true })]), ['still', 0, 0]);
  fresh();
  assert.deepEqual(after([]), [undefined, undefined, undefined]); // nobody else sells it
  // One order that changes again and again counts each time, also after it is gone
  after([listing(1, 90, 0)]);
  after([listing(1, 89, -10)], now + 10 * minute);
  assert.deepEqual(after([listing(1, 88, -20)], now + 20 * minute), ['busy', 3, 3]);
  assert.deepEqual(after([listing(2, 95, 5000)], now + 30 * minute), ['busy', 3, 3]);
  assert.deepEqual(after([listing(2, 95, 5000)], now + 270 * minute), [null, 0, 3]);
});

test('market orders come with what sell orders at their own station sell per day', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const sales = async () => Object.fromEntries((await pilot.get('/orders')).rows.map((r) => [r.id, r.stationSales]));
  forgetSales(db);
  db.exec('DELETE FROM station_sales; DELETE FROM station_sales_days');
  assert.deepEqual([(await sales())[32].salesDays, (await sales())[32].bySell], [0, null]);
  const end = lastPublishedDay(Date.now()), day = db.prepare('INSERT INTO station_sales_days VALUES (?, ?, ?, 0, ?)'), sold = db.prepare('INSERT INTO station_sales VALUES (?, 34, ?, ?, ?, ?, ?)');
  const add = (ago, minutes, outdated, ...units) => { day.run(STATION, end - ago, minutes, outdated); if (units.length) sold.run(STATION, end - ago, ...units); };
  add(0, 1440, 0, 100, 200, 40, 60);
  add(1, 1440, 0); // nothing sold
  add(2, 600, 0, 9000, 9000, 0, 0); // not watched for long enough
  add(3, 1440, 1, 9000, 9000, 0, 0); // from before the app told sell and buy orders apart
  add(30, 1440, 0, 9000, 9000, 0, 0); // too long ago
  const { 32: jita, 33: structure } = await sales();
  assert.deepEqual([jita.salesDays, jita.bySell, jita.byBuy], [2, { low: 30, high: 70 }, { low: 20, high: 30 }]);
  assert.equal(structure, null); // only the trade hubs have them
});

test('the Margin Finder and What To Build come with what each item sells per day at the station itself', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const at = async (path) => { const { atStation, rows } = await pilot.get(path); return [atStation.days, atStation.salesDays, rows.find((r) => r.typeId === 587).stationSold]; };
  db.exec('DELETE FROM station_sales; DELETE FROM station_sales_days');
  for (const path of ['/margins', '/blueprints']) assert.deepEqual((await at(path)).slice(1), [0, null], path);
  const end = lastPublishedDay(Date.now()), day = db.prepare('INSERT INTO station_sales_days VALUES (?, ?, 1440, 0, 0)'), sold = db.prepare('INSERT INTO station_sales VALUES (?, 587, ?, ?, ?, ?, ?)');
  day.run(STATION, end);
  sold.run(STATION, end, 3, 3, 1, 1);
  for (const path of ['/margins', '/blueprints']) assert.deepEqual((await at(path)).slice(1), [1, [2, 2, 1, 1]], path);
  // The popup of the Margin Finder takes the latest day alone
  const latest = async (station = STATION) => { const { sales } = await pilot.get(`/items/587/latest-sales?station=${station}`); return sales && [sales.day, sales.bySell, sales.byBuy]; };
  const date = (d) => new Date(d * 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(await latest(), [date(end), { low: 2, high: 2 }, { low: 1, high: 1 }]);
  // A day that is added counts right away
  day.run(STATION, end - 1);
  sold.run(STATION, end - 1, 9, 9, 4, 4);
  assert.deepEqual(await latest(), [date(end), { low: 2, high: 2 }, { low: 1, high: 1 }]);
  db.prepare('UPDATE station_sales_days SET minutes = 600 WHERE day = ?').run(end); // not watched for long enough
  assert.deepEqual(await latest(), [date(end - 1), { low: 5, high: 5 }, { low: 4, high: 4 }]);
  assert.equal(await latest(60008494), null);
  db.prepare('UPDATE station_sales_days SET minutes = 1440 WHERE day = ?').run(end);
  db.prepare('DELETE FROM station_sales WHERE day = ?').run(end - 1);
  for (const path of ['/margins', '/blueprints']) assert.deepEqual((await at(path)).slice(1), [2, [1, 1, 0.5, 0.5]], path);
  const AMARR = 60008494;
  // Only the station that is picked counts, and never more than 30 days
  assert.deepEqual((await pilot.get(`/margins?station=${AMARR}`)).atStation.salesDays, 0);
  assert.ok((await at('/margins?period=365'))[0] <= 30);
});

test('What To Build and Recommended Jobs add the best blueprint someone has to the queue', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const add = async (body, query = '') => { const res = await pilot.send(`/api/queue${query}`, { method: 'POST', body: JSON.stringify(body) }); return [res.status, await res.json()]; };
  const queued = async (typeId) => (await pilot.get('/blueprints')).rows.find((r) => r.typeId === typeId).queued;
  const print = (await pilot.get('/blueprints')).rows.find((r) => r.typeId === 587).blueprintId;
  assert.equal(await queued(587), 0);
  assert.equal((await add({ blueprintId: print, best: {} }))[0], 200);
  assert.equal(await queued(587), 1);
  assert.equal((await pilot.get('/queue')).jobs[0].copyRuns, null); // the original goes before the copy
  // One kind only, as on Recommended Jobs
  assert.deepEqual(await add({ blueprintId: print, best: { original: false, me: 5 } }), [200, { name: 'Rifter', runs: 20 }]);
  assert.equal((await add({ blueprintId: print, best: { original: false, me: 5 } }))[0], 400); // the only copy is taken
  assert.equal((await add({ blueprintId: print, best: { original: false, me: 9 } }))[0], 400); // none like that
  assert.equal((await add({ blueprintId: print, best: {} }, '?owner=char:999'))[0], 403);
  assert.equal(await queued(587), 2);
  // Without the blueprint, getting it becomes the first step
  assert.equal(await queued(11371), 0);
  assert.equal((await add({ blueprintId: 11372 }))[0], 200);
  assert.equal(await queued(11371), 1);
  db.exec("INSERT INTO blueprints (owner, item_id, type_id, quantity, runs, me, te, root_location_id) SELECT owner, 7100, 11372, -2, 3, 2, 4, root_location_id FROM blueprints WHERE item_id = 7002");
  const wolf = async () => (await pilot.get('/invention')).rows.find((r) => r.job === 'build');
  assert.equal((await wolf()).queued, 0);
  assert.equal((await add({ blueprintId: 11372, best: { original: false, me: 2 } }))[0], 200);
  assert.equal((await wolf()).queued, 1);
});

test('market orders show when building costs less than the highest buy order, as on the Margin Finder', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const { buildCost } = await pilot.get('/items/587');
  const buildAt = async (buy) => {
    const book = [{ id: 31, buy: false, price: 695_000, left: 7, min: 1 }, ...(buy ? [{ id: 97, buy: true, price: buy, left: 5, min: 1 }] : [])];
    db.prepare('UPDATE market_books SET orders = ? WHERE type_id = 587').run(JSON.stringify(book));
    return (await pilot.get('/orders')).rows.find((r) => r.id === 31).build;
  };
  const { cost, blueprintId, queued } = await buildAt(buildCost + 1);
  assert.deepEqual([cost, queued], [buildCost, 0]);
  assert.equal(await buildAt(buildCost), null);
  assert.equal(await buildAt(null), null); // nobody buys it there
  assert.equal((await pilot.get('/orders')).rows.find((r) => r.id === 32).build, null); // can't be built
  // Without a blueprint, the button on the wrench adds the item with getting one as the first step.
  db.prepare('DELETE FROM blueprints WHERE type_id = ?').run(blueprintId);
  assert.equal((await pilot.send('/api/queue', { method: 'POST', body: JSON.stringify({ blueprintId }) })).status, 200);
  const build = await buildAt(buildCost * 2);
  assert.deepEqual([build.owned, build.count, build.queued], [false, 0, 1]);
});

test('open orders are counted out of what the skills of a character allow', async (t) => {
  const all = (level) => [3443, 3444, 16596, 18580].map((skill_id) => ({ skill_id, active_skill_level: level }));
  assert.deepEqual([[], all(1), all(5)].map(orderLimit), [5, 65, 305]);
  const { db, orders, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-old');
  assert.deepEqual((await pilot.get('/orders')).counts, [{ id: 1, name: 'Director', open: 0, buying: 0, selling: 0, limit: null, needsLogin: true }]);
  const before = (await pilot.get('/me')).ordersVersion;
  await pilot.signIn('1-corp');
  // 31, 32 and 33, and 34 for the corporation, which is in both lists
  // Their worth is by the market, which is fresher than the list of their orders: 7 units at 4, and 7 at 695,000, 5 at 5 and 7 at 40,000
  assert.deepEqual((await pilot.get('/orders')).counts, [{ id: 1, name: 'Director', open: 4, buying: 28, selling: 5_145_025, limit: 49, needsLogin: false }]);
  assert.notEqual((await pilot.get('/me')).ordersVersion, before);
  // Only in the corporation's list, and still theirs
  db.exec("DELETE FROM market_orders WHERE owner = 'char:1'");
  assert.equal(orderCounts(db, db.prepare('SELECT * FROM characters').all(), ['char:1', `corp:${HOME}`], Date.now())[0].open, 1);
  db.exec('UPDATE characters SET order_limit = NULL');
  await orders.sync();
  assert.equal((await pilot.get('/orders')).counts[0].limit, null); // read once an hour
  await pilot.send('/api/orders/refresh', { method: 'POST' });
  assert.equal((await pilot.get('/orders')).counts[0].limit, 49);
});

test('with several orders for one item, the best one covers the others of its kind at that station', () => {
  const order = (id, buy, price, state, more) => ({ id, buy, price, state, left: 1, typeId: 1, locationId: 1, issuedAt: id, ...more });
  const kept = (...orders) => leaveOutCovered(orders).map((o) => o.id);
  assert.deepEqual(kept(order(1, false, 9, 'beaten'), order(2, false, 5, 'best'), order(3, false, 6, 'best')), [2]);
  assert.deepEqual(kept(order(1, true, 3, 'beaten'), order(2, true, 4, 'best')), [2]);
  assert.deepEqual(kept(order(1, true, 3, 'beaten'), order(2, false, 5, 'best')), [1, 2]); // a buy and a sell order
  assert.deepEqual(kept(order(1, false, 9, 'beaten'), order(2, false, 5, 'best', { locationId: 2 })), [1, 2]);
  assert.deepEqual(kept(order(1, false, 9, 'beaten'), order(2, false, 8, 'beaten')), [2]);
  assert.deepEqual(kept(order(1, true, 9, 'beaten'), order(2, true, 8, 'beaten')), [1]);
  assert.deepEqual(kept(order(1, false, 9, 'beaten'), order(2, false, 5, 'tied')), [2]);
  assert.deepEqual(kept(order(1, false, 9, 'hidden'), order(2, false, 5, 'hidden')), [1, 2]);
  assert.deepEqual(leaveOutCovered([order(1, false, 9, 'beaten', { left: 4 }), order(2, false, 8, 'beaten'), order(3, false, 10, 'beaten', { left: 2 })])[0].also,
    { orders: 2, ids: [1, 3], left: 6, isk: 56 });
});

test('Ready To Sell lists the structures with items in the chosen corporation hangar', async (t) => {
  const OFFICE = 27, CAN = 17366;
  const eve = (path, init) => {
    if (new URL(path).pathname !== `/corporations/${HOME}/assets`) return fakeEve(path, init);
    const item = (item_id, type_id, quantity, location_id, location_flag, is_singleton = false) =>
      ({ item_id, type_id, quantity, location_id, location_flag, is_singleton });
    return new Response(JSON.stringify([
      item(1, OFFICE, 1, STATION, 'OfficeFolder', true), item(2, OFFICE, 1, STRUCTURE, 'OfficeFolder', true),
      item(3, 587, 2, 1, 'CorpSAG3'), item(4, 587, 1, 1, 'CorpSAG3'), item(5, 34, 100, 1, 'CorpSAG2'),
      // A container in use in the other structure, with something in it, and an empty one here in another hangar
      item(6, CAN, 1, 2, 'CorpSAG3', true), item(7, 34, 1000, 6, 'Unlocked'), item(8, CAN, 1, 1, 'CorpSAG4', true),
      item(7002, 691, 1, 2, 'CorpSAG3', true),
      item(9, 34, 5, STATION, 'CorpDeliveries'),
    ]));
  };
  const { db, browser } = await startApp(t, {}, eve);
  db.prepare("INSERT INTO types VALUES (?, 'Can', 'Audit Log Secure Container', 2, 1, 1000, 1, NULL)").run(CAN);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  assert.deepEqual([(await director.get('/shipping')).hangar, (await director.get('/me')).structuresToShip], ['none', 0]);
  // The container in hangar 4 stays there, so nothing in it has to be shipped
  assert.deepEqual((await director.get('/settings')).hangarCounts, { 2: 1, 3: 2 });

  const save = async (who, shipHangar) => (await who.send('/api/settings', { method: 'PUT', body: JSON.stringify({ shipHangar }) })).status;
  assert.equal(await save(director, '8'), 400);
  assert.equal(await save(director, '3'), 200);
  assert.equal((await director.get('/me')).structuresToShip, 2);
  const { structures, reading } = await director.get('/shipping');
  assert.equal(reading, false);
  const [ships, box] = structures;
  assert.deepEqual([ships.location, ships.items.map((i) => [i.typeId, i.quantity]), ships.volume], [STATION, [[587, 3]], 7500]);
  assert.equal(ships.worth, 3 * ships.items[0].jita);
  // A blueprint copy has no market price
  assert.deepEqual([box.location, box.items.map((i) => [i.typeId, i.quantity, i.copy]), box.unpriced], [STRUCTURE, [[34, 1000, false], [691, 1, true]], 1]);

  // Others only see it once a director approves them, and have a setting of their own
  assert.equal(await save(member, '2'), 200);
  assert.deepEqual([(await member.get('/me')).structuresToShip, (await member.get('/shipping')).structures], [0, []]);
  await director.send(`/api/corporations/${HOME}/viewers/2`, { method: 'PUT', body: '{"approved":true}' });
  assert.deepEqual([(await member.get('/me')).structuresToShip, (await member.get('/shipping')).structures.length], [1, 1]);

  // Read by a version that didn't keep the hangar
  db.exec('UPDATE assets SET hangar = NULL');
  assert.deepEqual([(await director.get('/shipping')).reading, (await director.get('/me')).structuresToShip], [true, 0]);
});

test('a database from before hangars were kept reads corporation assets again', (t) => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'eve-')), 'app.db');
  t.after(() => rmSync(path.dirname(file), { recursive: true }));
  let db = openDb(file);
  db.exec(`DROP INDEX assets_hangar; ALTER TABLE assets DROP COLUMN hangar; ALTER TABLE assets DROP COLUMN assembled;
    ALTER TABLE assets DROP COLUMN container_id; ALTER TABLE assets DROP COLUMN container_type_id; ALTER TABLE assets DROP COLUMN container_name;
    INSERT INTO assets VALUES ('corp:1', 1, 34, 5, 60003760); INSERT INTO corporations (id, name, sync_after) VALUES (1, 'Corp', 99)`);
  db.close();
  db = openDb(file);
  assert.equal(db.prepare('SELECT sync_after FROM corporations').get().sync_after, 0);
  assert.equal(db.prepare('SELECT hangar FROM assets').get().hangar, null);
  // New rows are saved by position, so the added columns must end up in the same order as in a new database
  assert.deepEqual(db.prepare("SELECT name FROM pragma_table_info('assets')").all().map((c) => c.name),
    openDb(':memory:').prepare("SELECT name FROM pragma_table_info('assets')").all().map((c) => c.name));
  db.prepare('UPDATE corporations SET sync_after = 99').run();
  db.close();
  db = openDb(file);
  assert.equal(db.prepare('SELECT sync_after FROM corporations').get().sync_after, 99);
  db.close();
});

test('the shipping calculator checks the systems, and keeps the volume when PushX refuses', async (t) => {
  const none = (await startApp(t)).browser();
  await none.signIn('2-basic');
  assert.deepEqual(await none.get('/courier'), { ready: false });

  let refuse = false;
  const quoted = [];
  const courier = createCourier({ janiceKey: 'k', fetch: async (url, init) => {
    if (init.method === 'POST') {
      return new Response(JSON.stringify({ failures: '', totalPackagedVolume: 2500, immediatePrices: { totalSellPrice: 720_000 },
        items: init.body === 'junk' ? [] : [{ amount: 1, totalPackagedVolume: 2500, itemType: { eid: 587, name: 'Rifter' }, immediatePrices: { sellPrice: 720_000, sellPriceTotal: 720_000 } }] }));
    }
    quoted.push(new URL(url).searchParams.get('startSystemName'));
    return new Response(JSON.stringify(refuse ? { PriceError: 'Too far.' } : { PriceNormal: 5e6, PriceRush: 0, IssueToCorp: 'Push Industries' }));
  } });
  const { browser } = await startApp(t, {}, fakeEve, courier);
  const ask = async (who, body) => {
    const res = await who.send('/api/courier', { method: 'POST', body: JSON.stringify(body) });
    return { status: res.status, ...await res.json() };
  };
  assert.equal((await ask(browser(), { items: 'Rifter', from: 'Jita', to: 'Tama' })).status, 401);
  const pilot = browser();
  await pilot.signIn('2-basic');
  const good = await ask(pilot, { items: 'Rifter\t1\n'.repeat(5000), from: ' jita', to: 'TAMA' });
  assert.deepEqual([good.status, good.from, good.to, good.volume, good.collateral, good.quote.normal.reward, good.quote.rush], [200, 'Jita', 'Tama', 2500, 720_000, 5e6, null]);
  assert.match((await ask(pilot, { items: 'Rifter', from: 'Jita', to: 'Nowhere' })).error, /no system called “Nowhere”/);
  assert.equal((await ask(pilot, { items: 'junk', from: 'Jita', to: 'Tama' })).status, 400);
  assert.deepEqual(quoted, ['Jita']);
  refuse = true;
  const refused = await ask(pilot, { items: 'Rifter', from: 'Jita', to: 'Tama' });
  assert.deepEqual([refused.status, refused.volume, refused.quote, refused.quoteError], [200, 2500, null, 'PushX can’t take this: Too far.']);
});

const card = (c) => c && [c.value, ...c.changes.map((x) => x.isk)];

test('the dashboard keeps corporation and personal totals apart, with wallet changes from before the app read them', async (t) => {
  const { db, data, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const corporation = await pilot.get('/dashboard?whose=corporation'), personal = await pilot.get('/dashboard?whose=personal');
  // The second division has no journal lines, so it always held 1,000.
  assert.deepEqual(card(corporation.wallet), [6000, 1000, 500]);
  assert.deepEqual(card(personal.wallet), [100, 0, 40]);
  assert.deepEqual(card((await pilot.get('/dashboard')).wallet), [6100, 1000, 540]);
  // Order 34 is in both lists and is the corporation's. Order 31 is for sale at 695,000, which the market knows before EVE's list of own orders.
  assert.deepEqual([corporation.orders.selling, corporation.orders.buying], [7 * 690_000 + 7 * 40_000, 0]);
  assert.deepEqual([personal.orders.selling, personal.orders.buying], [7 * 695_000 + 5 * 5, 7 * 4]);
  assert.equal(corporation.assets.value, 1_000_000 * 4.2);
  assert.equal(corporation.assets.changes[0].isk, null);
  assert.ok(corporation.assets.changes[0].from > Date.now());
  recordTotals(db, data, loadMarket(db));
  recordTotals(db, data, loadMarket(db)); // not again within the hour
  assert.deepEqual({ ...db.prepare("SELECT count(*) AS n, max(value) AS value FROM value_points WHERE owner = ? AND kind = 'assets'").get(`corp:${HOME}`) }, { n: 1, value: 4_200_000 });
});

test('the total on the dashboard equals the one on the Assets page', async (t) => {
  const { browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const { rows } = await pilot.get('/items');
  const worth = rows.reduce((sum, r) => sum + r.quantity * (r.usualPrice ?? r.sell ?? (r.estimate ? r.jita : 0)), 0);
  assert.ok(worth > 0 && Math.abs((await pilot.get('/dashboard')).assets.value - worth) < 1);
});

test('corporation wallets are only for directors and people they approve, and old logins are asked to sign in again', async (t) => {
  const { db, browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-oldcorp');
  assert.equal((await director.get('/dashboard')).wallet, null);
  assert.deepEqual((await director.get('/dashboard?whose=corporation')).problems.wallets.logins.map((l) => [l.name, l.own, l.corporation]), [['Director', false, `Corp ${HOME}`]]);
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  assert.equal((await member.get('/dashboard?whose=corporation')).wallet, null);
  assert.equal((await member.get('/dashboard')).wallet.value, 100);
  await director.send(`/api/corporations/${HOME}/viewers/2`, { method: 'PUT', body: '{"approved":true}' });
  assert.equal((await member.get('/dashboard?whose=corporation')).wallet.value, 6000);
  await member.send('/api/characters/2', { method: 'DELETE' });
  for (const table of ['wallets', 'wallet_reads', 'wallet_journal', 'wallet_transactions', 'value_points']) assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE owner = 'char:2'`).get().n, 0);
});

test('totals over time: a character added later is no profit, and a gap in the notes gives no change', () => {
  const db = openDb(':memory:'), H = 3600_000, now = Date.now();
  const hours = (from, to, value) => Array.from({ length: from - to + 1 }, (_, i) => ({ at: now - (from - i) * H, value }));
  addPoints(db, 'char:1', 'wallet', [...hours(170, 100, 50), ...hours(10, 1, 80)]);
  addPoints(db, 'char:2', 'wallet', hours(5, 1, 1000));
  const total = overTime(db, new Map([['wallet', new Map([['char:1', 90], ['char:2', 1010]])]]), now);
  assert.equal(total.value, 1100);
  assert.deepEqual(total.changes.map((c) => c.isk), [null, 50]); // the app was off a day ago
  assert.equal(total.changes[0].from, null);
  assert.equal(total.points[0].value, 1050);
  assert.deepEqual(total.joined.map((j) => j.owner), ['char:2']);
  assert.equal(overTime(db, new Map([['wallet', new Map()]]), now), null);
});

test('a wallet journal tells the balance at any time it covers', () => {
  const lines = [{ id: 3, at: 3000, amount: 5, balance: 25 }, { id: 2, at: 2000, amount: -1, balance: 19 }, { id: 1, at: 2000, amount: 10, balance: 20 }];
  assert.deepEqual(balancesAt([1000, 2000, 2500, 3000], lines, 25), [10, 19, 19, 25]);
  assert.deepEqual(balancesAt([1000], [], 7), [7]);
});

test('wallet journals and transactions are kept, and later reads only ask for what is new', async (t) => {
  let extra = false, broken = true;
  const asked = [];
  const eve = async (path, init) => {
    const { pathname, search, searchParams } = new URL(path);
    if (!/wallets\/1\/(journal|transactions)/.test(pathname)) return fakeEve(path, init);
    asked.push(pathname.split('/').at(-1) + search);
    // The second page fails the first time, after the first one was read.
    if (broken && searchParams.get('page') === '2') return new Response('{"error":"down"}', { status: 400 });
    const line = (id) => ({ id, date: new Date(JOBS_FROM - (100 - id) * 60_000).toISOString(), ref_type: 'market_transaction', description: `Line ${id}`, amount: 1, balance: id });
    if (pathname.endsWith('/journal')) {
      const lines = extra ? [6, 5, 4, 3, 2, 1] : [4, 3, 2, 1];
      const page = Number(searchParams.get('page'));
      return new Response(JSON.stringify(lines.slice(page * 2 - 2, page * 2).map(line)), { headers: { 'x-pages': String(lines.length / 2) } });
    }
    return fakeEve(path, init);
  };
  const { db, wallets, accounts, browser } = await startApp(t, {}, eve);
  const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table} WHERE owner = 'corp:${HOME}' AND division = 1`).get().n;
  const pilot = browser();
  await pilot.signIn('1-corp');
  assert.deepEqual([count('wallet_journal'), (await pilot.get('/dashboard?whose=corporation')).wallet.value], [0, 6000]); // not half of it
  broken = false;
  /** As after a restart, when nothing is known about when to read again */
  const readAgain = async () => {
    asked.length = 0;
    await createWalletSync({ db, accounts, esi: createEsi({ contact: '', wait: async () => {}, fetch: eve }), log: () => {} }).sync();
  };
  await readAgain();
  assert.deepEqual([count('wallet_journal'), count('wallet_transactions')], [4, 5]);
  assert.deepEqual(asked, ['journal?page=1', 'journal?page=2', 'transactions', 'transactions?from_id=104', 'transactions?from_id=102', 'transactions?from_id=101']);
  extra = true;
  await readAgain();
  assert.equal(count('wallet_journal'), 6);
  assert.deepEqual(asked, ['journal?page=1', 'journal?page=2', 'transactions']);
  const { journal_id, buy, personal } = db.prepare(`SELECT * FROM wallet_transactions WHERE owner = 'corp:${HOME}' AND id = 102`).get();
  assert.deepEqual([journal_id, buy, personal], [null, 0, null]);
  asked.length = 0;
  await wallets.sync();
  assert.deepEqual(asked, []); // the app itself waits after a failure
});

test('a wallet total is noted for the moment the wallet was read', async (t) => {
  const { db, data, browser } = await startApp(t);
  await browser().signIn('1-basic');
  const newest = () => db.prepare("SELECT max(at) AS at FROM value_points WHERE owner = 'char:1' AND kind = 'wallet'").get().at;
  const readAt = Date.now() - 20 * 60_000;
  db.prepare('UPDATE wallet_reads SET read_at = ?').run(readAt);
  recordTotals(db, data, loadMarket(db));
  assert.equal(newest(), readAt);
  db.prepare('UPDATE wallet_reads SET read_at = ?').run(readAt + 60_000);
  recordTotals(db, data, loadMarket(db));
  assert.equal(newest(), readAt); // too soon for another
});

test('dashboard graphs cover the time frame asked for, or what is on record of it', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const D = 86_400_000;
  const month = (await pilot.get('/dashboard?whose=corporation&days=30')).wallet;
  assert.ok(Date.now() - month.points[0].at > 29 * D); // from the journal
  assert.ok(month.points.slice(1, -1).every((p) => p.at % D === 0) && [31, 32].includes(month.points.length), String(month.points.length));
  assert.equal(month.points[0].value, 5500);
  const year = (await pilot.get('/dashboard?whose=corporation&days=365')).wallet;
  assert.equal(year.points[0].at, year.start);
  assert.ok(year.points.length <= 32 && Date.now() - year.start < 31 * D);
  db.prepare("DELETE FROM value_points WHERE owner = 'char:1'").run();
  const hour = 3600_000, now = Date.now();
  addPoints(db, 'char:1', 'wallet', Array.from({ length: 365 * 24 }, (_, i) => ({ at: now - (i + 1) * hour, value: i })));
  const own = (await pilot.get('/dashboard?whose=personal&days=365')).wallet;
  assert.ok([366, 367].includes(own.points.length), String(own.points.length));
  assert.ok(own.points[0].value > 364 * 24 - 3);
  assert.deepEqual((await pilot.get('/dashboard?whose=personal&days=5')).wallet.points.length, 8); // unknown, so a week
});

test('a sale is set against the oldest unit, bought or built, and units that are neither are left out', () => {
  const e = (typeId, at, kind, quantity, price) => ({ typeId, at, kind, quantity, price });
  const events = [e(1, 1, 'buy', 10, 100), e(1, 2, 'sell', 4, 150), e(1, 3, 'build', 5, 50), e(1, 3, 'buy', 10, 120), e(1, 5, 'sell', 12, 200), e(2, 5, 'sell', 3, 1e6),
    e(3, 5, 'sell', 1, 50), e(3, 6, 'buy', 1, 10), e(4, 1, 'buy', 1, 10), e(4, 6, 'sell', 5, 5), e(5, 1, 'build', 1, null), e(5, 6, 'sell', 1, 90)];
  const { bought, built } = tradingProfits(events, { since: 4, salesTax: 4, brokerFee: 1 });
  // Item 1: 6 of the first purchase were left, then the 5 built ones, then 1 of the second purchase.
  assert.deepEqual(bought.map((i) => [i.typeId, i.units, i.paid, i.received]), [[1, 7, 720, 1400], [4, 1, 10, 5]]);
  assert.deepEqual(built.map((i) => [i.typeId, i.units, i.paid, i.received]), [[1, 5, 250, 1000]]);
  assert.ok(Math.abs(bought[0].profit - (1400 * 0.95 - 720 * 1.01)) < 1e-9);
  assert.ok(Math.abs(built[0].profit - (1000 * 0.95 - 250)) < 1e-9 && Math.abs(built[0].margin - 280) < 1e-9);
});

test('the dashboard lists what was traded and what was built, apart for the corporation and the person', async (t) => {
  const { db, jobs, browser } = await startApp(t, {}, (path, init) => {
    const { pathname, search } = new URL(path);
    if (!pathname.endsWith('/industry/jobs')) return fakeEve(path, init);
    assert.match(search, /include_completed=true/);
    const at = (days) => new Date(JOBS_FROM + days * 86_400_000).toISOString();
    const job = { job_id: 71, activity_id: 1, blueprint_type_id: 17322, product_type_id: 11545, runs: 4, status: 'delivered', facility_id: STATION, installer_id: 1, start_date: at(-3), end_date: at(-2), completed_date: at(-1) };
    return new Response(JSON.stringify(pathname.startsWith('/corporations/') ? [job] : pathname.includes('/characters/1/') ? [job, { ...job, job_id: 72, runs: 1 }, { ...job, job_id: 73, activity_id: 5 , product_type_id: 17322 }] : []));
  });
  const pilot = browser(), member = browser();
  await pilot.signIn('1-corp');
  await member.signIn('2-basic');
  db.exec('DELETE FROM wallet_transactions');
  const trade = (transaction_id, is_buy, unit_price, more = {}) => ({ transaction_id, date: new Date(Date.now() - (100 - transaction_id) * 60_000).toISOString(), type_id: 587, quantity: 2,
    unit_price, is_buy, client_id: 3, location_id: STATION, journal_ref_id: -1, ...more });
  saveTransactions(db, `corp:${HOME}`, 1, [trade(1, true, 100)]);
  saveTransactions(db, `corp:${HOME}`, 2, [trade(2, false, 300), trade(5, false, 1e6, { type_id: 11545, quantity: 10 })]); // from another wallet
  // Done for the corporation, so already in its list, and then a loss
  saveTransactions(db, 'char:1', 1, [trade(1, true, 100, { is_personal: false }), trade(2, false, 300, { is_personal: false }), trade(3, true, 100, { type_id: 34, is_personal: true }), trade(4, false, 90, { type_id: 34, is_personal: true })]);
  const sold = async (who, whose) => (await who.get(`/dashboard?whose=${whose}`)).sold;
  const names = (list) => list.map((r) => [r.name, r.units]);
  const corporation = await sold(pilot, 'corporation');
  assert.deepEqual(names(corporation.bought), [['Rifter', 2]]);
  assert.ok(Math.abs(corporation.bought[0].profit - (600 * (1 - 0.03375 - 0.015) - 200 * 1.015)) < 1e-6);
  // Any order counts, also a personal one while the page shows the corporation's totals, until it is gone from the market.
  const ordered = async () => (await sold(pilot, 'corporation')).bought.map((r) => r.ordered);
  const order = { order_id: 900, type_id: 587, is_buy_order: true, price: 90, volume_remain: 5, volume_total: 5, range: 'station', region_id: 10000002, location_id: STATION, issued: new Date(Date.now() - 3600_000).toISOString(), duration: 90 };
  for (const owner of ['char:1', `corp:${HOME}`]) saveOrders(db, owner, []);
  assert.deepEqual(await ordered(), [false]);
  saveOrders(db, 'char:1', [{ ...order, type_id: 34 }]);
  assert.deepEqual(await ordered(), [false]);
  saveOrders(db, 'char:2', [order]); // someone else's
  assert.deepEqual(await ordered(), [false]);
  saveOrders(db, 'char:1', [order]);
  assert.deepEqual(await ordered(), [true]);
  saveBook(db, STATION, 587, []);
  assert.deepEqual(await ordered(), [false]);
  // 4 were built, though 10 were sold, at the cost on Build Ledger
  assert.deepEqual(names(corporation.built), [['Sample Armor Plate', 4]]);
  const real = await pilot.get('/build-ledger');
  assert.deepEqual(real.rows.map((r) => [r.id, r.owner, r.units, r.sold, r.name]).sort((x, y) => x[0] - y[0]), [[71, `corp:${HOME}`, 4, 4, 'Sample Armor Plate'], [72, 'char:1', 1, 1, 'Sample Armor Plate']]);
  assert.ok(real.rows[0].cost > 0 && Math.abs(corporation.built[0].paid - real.rows.find((r) => r.id === 71).cost) < 1e-6);
  assert.deepEqual((await pilot.get('/build-ledger?owner=char:1')).rows.map((r) => r.id), [72]);
  assert.deepEqual((await member.get('/build-ledger')).rows, []);
  const personal = await sold(pilot, 'personal'), all = await sold(pilot, 'all');
  assert.deepEqual([names(personal.bought), names(personal.built)], [[['Tritanium', 2]], []]); // losses are listed too
  assert.ok(personal.bought[0].profit < 0);
  assert.deepEqual([names(all.bought), names(all.built)], [[['Rifter', 2], ['Tritanium', 2]], [['Sample Armor Plate', 5]]]); // job 71 counts once
  assert.deepEqual(await sold(member, 'corporation'), { days: 30, since: null, salesTax: 3.375, brokerFee: 1.5, bought: [], built: [] }); // no owners at all
  assert.deepEqual((await pilot.get('/jobs')).rows, []);
  await jobs.sync();
  await pilot.signIn('2-basic');
  await pilot.send('/api/characters/1', { method: 'DELETE' });
  assert.deepEqual(db.prepare('SELECT DISTINCT owner FROM finished_jobs').all().map((r) => r.owner), [`corp:${HOME}`]);
});

test('net worth adds up wallets, orders and assets, from when all of them are on record', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser();
  await pilot.signIn('1-corp');
  const get = async () => { const { worth, wallet, orders, assets } = await pilot.get('/dashboard?whose=corporation'); return { worth, wallet, orders, assets }; };
  const before = await get();
  assert.equal(before.worth.value, before.wallet.value + before.orders.value + before.assets.value);
  assert.deepEqual([before.worth.missing, before.worth.changes[0].isk, before.wallet.changes[0].isk], [[], null, 1000]); // only wallets go back
  const hour = 3600_000, now = Date.now();
  const hours = (n, value) => Array.from({ length: n }, (_, i) => ({ at: now - (i + 1) * hour, value }));
  addPoints(db, `corp:${HOME}`, 'orders', hours(200, 10));
  addPoints(db, `corp:${HOME}`, 'assets', hours(40, 20));
  const { worth, wallet, orders, assets } = await get();
  assert.ok(Math.abs(worth.changes[0].isk - wallet.changes[0].isk - orders.changes[0].isk - assets.changes[0].isk) < 1e-6);
  assert.equal(worth.changes[1].isk, null); // a week ago, assets weren't known
  assert.equal(worth.start, now - 40 * hour);
  assert.equal(worth.points[0].value, 5000 + 10 + 20);
  db.exec('DELETE FROM wallet_reads');
  assert.deepEqual((await get()).worth.missing, ['wallet']);
});

test('blueprints go into the build queue of whoever adds them, and each copy only once', async (t) => {
  const { db, browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  const send = async (who, method, path, body) => { const res = await who.send(`/api${path}`, { method, body: body && JSON.stringify(body) }); return [res.status, await res.json()]; };

  const { rows } = await director.get('/blueprint-places');
  assert.deepEqual(rows.map((r) => [r.itemId, r.name, r.product, r.original, r.queued]).sort((a, b) => a[0] - b[0]), [[7001, 'Rifter Blueprint', 'Rifter', true, 0], [7002, 'Rifter Blueprint', 'Rifter', false, 0]]);
  assert.deepEqual(await send(director, 'POST', '/queue', { itemId: 7002 }), [200, { name: 'Rifter', runs: 20 }]);
  assert.equal((await send(director, 'POST', '/queue', { itemId: 7002 }))[0], 400); // the only copy is taken
  assert.equal((await send(member, 'POST', '/queue', { itemId: 7002 }))[0], 400); // not theirs to see
  assert.equal((await send(director, 'POST', '/queue', { blueprintId: 34 }))[0], 400);
  assert.equal((await director.get('/blueprint-places')).rows.find((r) => r.itemId === 7002).queued, 1);
  assert.equal((await director.get('/me')).queuedJobs, 1);
  assert.deepEqual((await member.get('/queue')).jobs, []);

  let [job] = (await director.get('/queue')).jobs;
  assert.deepEqual([job.name, job.build.runs, job.print, job.copyRuns, job.gone], ['Rifter', 20, { me: 5, te: 10 }, 20, false]);
  // It is built where the blueprint is, until they fill in something else
  assert.equal(job.location, 'Jita 4-4');
  // A new job doesn't use what they have, until they tick the box
  assert.deepEqual([job.useStock, job.buying.find((b) => b.typeId === 34).buy > 0], [false, true]);
  const useStock = async (on) => { assert.equal((await send(director, 'PUT', `/queue/${job.id}`, { useStock: on }))[0], 200); return (await director.get('/queue')).jobs[0]; };
  const without = await useStock(false);
  assert.deepEqual([without.useStock, without.buying.find((b) => b.typeId === 34).buy > 0], [false, true]);
  // The corporation has a million Tritanium, which covers it
  job = await useStock(true);
  assert.deepEqual([job.useStock, job.buying.find((b) => b.typeId === 34).buy], [true, 0]);
  assert.ok(job.profit !== undefined && job.total > 0);

  assert.equal((await send(director, 'PUT', `/queue/${job.id}`, { runs: 21 }))[0], 400);
  const buildAt = async (location) => { const [status] = await send(director, 'PUT', `/queue/${job.id}`, { location }); return [status, ...(await director.get('/queue')).jobs.map((j) => [j.location, j.placeKnown, j.buying.find((b) => b.typeId === 34).held])]; };
  assert.deepEqual(await buildAt(' unknown LOCATION '), [200, [`Unknown location ${STRUCTURE}`, true, 500]]); // part of the name of one place
  assert.deepEqual(await buildAt('Amarr'), [200, ['Amarr', false, 0]]);
  assert.deepEqual(await buildAt('o'), [200, [`Unknown location ${STRUCTURE}`, true, 500]]);
  assert.deepEqual((await buildAt(5))[0], 400);
  assert.deepEqual((await buildAt(''))[1].slice(0, 2), [null, true]);
  // Both places start with those from Settings
  const settings = await director.get('/settings');
  assert.deepEqual([settings.buildPlace, settings.reactPlace, settings.places.includes('Jita 4-4')], ['', '', true]);
  assert.equal((await send(director, 'PUT', '/settings', withSetup(settings, { reactPlace: 5 })))[0], 400);
  assert.equal((await send(director, 'PUT', '/settings', withSetup(settings, { buildPlace: 'Amarr Factory', reactPlace: 'unknown' })))[0], 200);
  assert.equal((await director.get('/settings')).reactPlace, `Unknown location ${STRUCTURE}`);
  const placesOf = async () => (await director.get('/queue')).jobs.map((j) => [j.location, j.reactLocation]);
  assert.deepEqual(await placesOf(), [[null, `Unknown location ${STRUCTURE}`]]); // Build at was emptied by hand, React at never filled in
  await send(director, 'POST', '/queue', { blueprintId: 11372 });
  assert.deepEqual((await placesOf())[1], ['Amarr Factory', `Unknown location ${STRUCTURE}`]);
  const next = (await director.get('/queue')).jobs[1];
  await send(director, 'PUT', `/queue/${next.id}`, { reactLocation: 'Amarr' });
  // It is invented where it is built unless Settings has a place for that. Both that and where ore is reprocessed can be changed, or emptied.
  const others = async () => (({ inventLocation, inventAt, refineLocation }) => [inventLocation, inventAt, refineLocation])((await director.get('/queue')).jobs[1]);
  assert.deepEqual(await others(), ['Amarr Factory', null, null]);
  assert.equal((await send(director, 'PUT', `/queue/${next.id}`, { inventLocation: 'Jita 4-4', refineLocation: 'Tama Refinery' }))[0], 200);
  assert.deepEqual(await others(), ['Jita 4-4', job.builtAt, 'Tama Refinery']);
  await send(director, 'PUT', `/queue/${next.id}`, { inventLocation: '' });
  assert.equal((await others())[0], null);
  await send(director, 'PUT', '/settings', withSetup(settings, { buildPlace: '', reactPlace: '' }));
  assert.deepEqual((await placesOf())[1], ['Amarr Factory', 'Amarr']);
  await send(director, 'DELETE', `/queue/${next.id}`);
  // Filling in a place where the materials aren't takes the tick for buying off
  assert.equal((await send(director, 'PUT', `/queue/${job.id}`, { step: 'buy', isDone: true }))[0], 200);
  db.exec('UPDATE build_queue SET location = NULL');
  await send(director, 'PUT', '/settings', withSetup(settings, { buildPlace: 'Amarr Factory' }));
  const filled = await director.get('/queue');
  assert.deepEqual([filled.unticked, filled.jobs[0].location, filled.jobs[0].done], [[job.name], 'Amarr Factory', []]);
  assert.deepEqual((await director.get('/queue')).unticked, []);
  await send(director, 'PUT', '/settings', withSetup(settings, { buildPlace: '' }));
  await send(director, 'PUT', `/queue/${job.id}`, { location: '' });
  assert.equal((await send(director, 'PUT', `/queue/${job.id}`, { step: 'move/build', isDone: true }))[0], 200);
  assert.equal((await send(director, 'PUT', `/queue/${job.id}`, { reactLocation: '', step: 'move/build', isDone: false }))[0], 200);
  // The last step looks at what is in the hangars where it is built
  assert.equal((await director.get('/queue')).jobs[0].final, null); // nowhere yet
  await buildAt('unknown');
  const { final } = await useStock(false), tritanium = final.materials.find((m) => m.typeId === 34);
  assert.deepEqual([final.ready, final.together, tritanium.there], [0, false, 500]);
  assert.deepEqual(tritanium.where.map((w) => [w.owner, w.units, w.container]), [['char:1', 500, 'BPO box']]);
  await buildAt('');
  // Buying is ticked until there is more to buy, going by the page as someone has it
  const put = (what) => send(director, 'PUT', `/queue/${job.id}`, what);
  const ticks = async () => (await director.get('/queue')).jobs[0].done;
  const { runs } = (await director.get('/queue')).jobs[0].build;
  await put({ step: 'buy', isDone: true });
  assert.deepEqual((await put({ runs: runs - 1 }))[1].unticked, []);
  assert.deepEqual(await ticks(), ['buy']);
  assert.deepEqual((await put({ runs }))[1].unticked, [job.name]);
  assert.deepEqual(await ticks(), []);
  await useStock(true);
  const ship = async (shipping) => { const [status] = await send(director, 'PUT', `/queue/${job.id}`, { shipping }); return [status, (await director.get('/queue')).jobs[0]]; };
  const free = (await ship(''))[1];
  for (const [typed, amount] of [['25,000,000', 25e6], ['25m', 25e6], ['1.5 B', 1.5e9], ['750k ISK', 750e3], ['12', 12], [' ', 0]]) {
    const [status, shipped] = await ship(typed);
    assert.deepEqual([status, shipped.costs.shipping], [200, amount], typed);
    assert.ok(Math.abs(shipped.total - free.total - amount) < 0.01);
    assert.ok(Math.abs((free.profit - shipped.profit) * shipped.units - amount) < 0.01);
  }
  for (const wrong of ['1,5m', '-5', 'lots', '9999b', 'm', 5, null]) assert.equal((await ship(wrong))[0], 400, String(wrong));
  assert.equal((await send(member, 'PUT', `/queue/${job.id}`, { runs: 2 }))[0], 400);
  assert.equal((await send(director, 'PUT', `/queue/${job.id}`, { runs: 2, step: 'build', isDone: true }))[0], 200);
  [job] = (await director.get('/queue')).jobs;
  assert.deepEqual([job.build.runs, job.finished], [2, true]);
  assert.equal((await director.get('/me')).queuedJobs, 0);
  assert.deepEqual((await director.get('/queue')).shopping, []);

  db.exec('DELETE FROM blueprints WHERE item_id = 7002');
  assert.equal((await director.get('/queue')).jobs[0].gone, true);
  await send(member, 'DELETE', `/queue/${job.id}`);
  assert.equal((await director.get('/queue')).jobs.length, 1);
  await send(director, 'DELETE', `/queue/${job.id}`);
  assert.equal((await director.get('/queue')).jobs.length, 0);
});

test('the invention queue starts with the stations from Settings, and each job can change them', async (t) => {
  const { db, browser } = await startApp(t);
  const pilot = browser(), other = browser();
  await pilot.signIn('1-corp');
  await other.signIn('2-basic');
  const send = async (who, method, path, body) => { const res = await who.send(`/api${path}`, { method, body: body && JSON.stringify(body) }); return [res.status, await res.json()]; };
  const row = (await pilot.get('/blueprint-places')).rows.find((r) => r.itemId === 7002);
  assert.deepEqual(row.invents, [{ blueprintId: 11372, name: 'Wolf' }]);
  assert.equal((await pilot.get('/items/11371')).canInvent, true);
  const { queueVersion } = await pilot.get('/me'), settings = await pilot.get('/settings');
  const [, { setups: [saved] }] = await send(pilot, 'PUT', '/settings', withSetup(settings, { inventPlace: 'unknown', copyPlace: 'Jita' }));
  assert.deepEqual([saved.buildPlace, saved.reactPlace, saved.inventPlace, saved.copyPlace], ['', '', `Unknown location ${STRUCTURE}`, 'Jita 4-4']);
  assert.deepEqual(await send(pilot, 'POST', '/invention-queue', { blueprintId: 11372, itemId: 7002 }), [200, { name: 'Wolf Blueprint', runs: 20 }]);
  assert.equal((await send(other, 'POST', '/invention-queue', { blueprintId: 11372, itemId: 7002 }))[0], 400);
  assert.equal((await send(pilot, 'POST', '/invention-queue', { blueprintId: 34 }))[0], 400);
  const me = await pilot.get('/me');
  assert.equal(me.queuedInventions, 1);
  assert.notEqual(me.queueVersion, queueVersion);
  assert.deepEqual((await other.get('/invention-queue')).jobs, []);

  const jobs = async () => (await pilot.get('/invention-queue')).jobs;
  const [job] = await jobs();
  assert.deepEqual([job.location, job.copyLocation, job.apart, job.copies.there, job.copies.toCopy], [`Unknown location ${STRUCTURE}`, 'Jita 4-4', true, 20, 0]);
  assert.deepEqual([job.final.materials.length, job.readyToMove], [3, 20]);
  assert.ok(job.total > 0 && job.profit !== undefined);
  const put = (what) => send(pilot, 'PUT', `/invention-queue/${job.id}`, what);
  assert.deepEqual(await put({ location: 'Jita', copyLocation: '' }), [200, { ok: true, unticked: [] }]);
  assert.deepEqual((await jobs()).map((j) => [j.location, j.copyLocation, j.apart, j.copies.here]), [['Jita 4-4', null, false, 20]]);
  // More attempts take the tick for buying off
  await put({ step: 'buy', isDone: true });
  assert.deepEqual((await put({ runs: 25 }))[1].unticked, ['Wolf Blueprint']);
  assert.equal((await put({ runs: 0 }))[0], 400);
  assert.equal((await send(other, 'PUT', `/invention-queue/${job.id}`, { runs: 2 }))[0], 400);
  await send(pilot, 'POST', '/queue', { blueprintId: 11372 });
  assert.equal((await jobs())[0].alsoBuilt, true);

  await put({ step: 'invent', isDone: true });
  assert.deepEqual((await jobs()).map((j) => [j.finished, j.copyId]), [[true, null]]);
  db.exec("INSERT INTO blueprints (owner, item_id, type_id, quantity, runs, me, te) VALUES ('char:1', 7100, 11372, -2, 1, 2, 4)");
  assert.deepEqual([(await jobs())[0].copyId, (await pilot.get('/me')).queuedInventions], [7100, 0]);
  await send(other, 'DELETE', `/invention-queue/${job.id}`);
  assert.equal((await jobs()).length, 1);
  await send(pilot, 'DELETE', `/invention-queue/${job.id}`);
  assert.equal((await jobs()).length, 0);
});

test('everyone has a Wish List of their own, for items and blueprints', async (t) => {
  const { browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  const send = async (who, method, path, body) => { const res = await who.send(`/api${path}`, { method, body: body && JSON.stringify(body) }); return [res.status, await res.json()]; };
  const list = async (who) => (await who.get('/wishlist')).rows;
  const before = (await director.get('/me')).wishlistVersion;

  assert.deepEqual(await send(director, 'POST', '/wishlist', { typeId: 34 }), [200, { name: 'Tritanium', quantity: 1 }]);
  assert.deepEqual(await send(director, 'POST', '/wishlist', { typeId: 34 }), [200, { name: 'Tritanium', quantity: 2 }]);
  assert.deepEqual(await send(director, 'POST', '/wishlist', { typeId: 691 }), [200, { name: 'Rifter Blueprint', quantity: 1 }]);
  for (const typeId of [999_999, '34', null, undefined]) assert.equal((await send(director, 'POST', '/wishlist', { typeId }))[0], 400);

  const me = await director.get('/me');
  assert.equal(me.wishes, 2);
  assert.notEqual(me.wishlistVersion, before);
  assert.deepEqual([await list(member), (await member.get('/me')).wishes], [[], 0]);
  const rows = new Map((await list(director)).map((r) => [r.typeId, r]));
  // The blueprint leads to what it makes. They have an original and a copy of it.
  assert.deepEqual([rows.get(691).blueprint, rows.get(691).pageId, rows.get(691).held], [true, 587, 2]);
  assert.deepEqual(rows.get(691).places.sort((a, b) => a.copies - b.copies), [{ units: 1, copies: 0, name: `Unknown location ${STRUCTURE}` }, { units: 1, copies: 1, name: 'Jita 4-4' }]);
  const { each, total, quantity, blueprint, pageId, held, places } = rows.get(34);
  assert.ok(places.length > 1 && places[0].name === 'Jita 4-4'); // the most first
  assert.equal(places.reduce((sum, p) => sum + p.units, 0), held);
  assert.ok(each > 0);
  assert.deepEqual([quantity, total, blueprint, pageId], [2, each * 2, false, 34]);

  assert.equal((await send(director, 'PUT', '/wishlist/34', { quantity: 5000 }))[0], 200);
  assert.equal((await list(director)).find((r) => r.typeId === 34).quantity, 5000);
  for (const wrong of [0, -1, 1.5, '5', null, 2e9]) assert.equal((await send(director, 'PUT', '/wishlist/34', { quantity: wrong }))[0], 400, String(wrong));
  assert.equal((await send(member, 'PUT', '/wishlist/34', { quantity: 1 }))[0], 400);
  await send(member, 'DELETE', '/wishlist/34');
  assert.equal((await list(director)).length, 2);
  await send(director, 'DELETE', '/wishlist/34');
  assert.deepEqual((await list(director)).map((r) => r.typeId), [691]);
  await send(director, 'POST', '/wishlist', { typeId: 34 });
  await send(member, 'DELETE', '/wishlist');
  assert.equal((await list(director)).length, 2);
  assert.equal((await send(director, 'DELETE', '/wishlist'))[0], 200);
  assert.deepEqual([await list(director), (await director.get('/me')).wishes], [[], 0]);
});

test('everyone has Bookmarks of their own, last added first', async (t) => {
  const { browser } = await startApp(t);
  const director = browser(), member = browser();
  await director.signIn('1-corp');
  await member.signIn('2-basic');
  const send = async (who, method, path, body) => { const res = await who.send(`/api${path}`, { method, body: body && JSON.stringify(body) }); return [res.status, await res.json()]; };
  const list = async (who) => (await who.get('/me')).bookmarks;
  const before = (await director.get('/me')).bookmarksVersion;

  assert.deepEqual(await send(director, 'POST', '/bookmarks', { typeId: 691 }), [200, { name: 'Rifter Blueprint' }]);
  assert.deepEqual(await send(director, 'POST', '/bookmarks', { typeId: 34 }), [200, { name: 'Tritanium' }]);
  assert.equal((await send(director, 'POST', '/bookmarks', { typeId: 691 }))[0], 200); // once more changes nothing
  for (const typeId of [999_999, '34', null, undefined]) assert.equal((await send(director, 'POST', '/bookmarks', { typeId }))[0], 400);
  assert.deepEqual([await list(director), await list(member)], [[34, 691], []]);
  assert.notEqual((await director.get('/me')).bookmarksVersion, before);

  const { rows } = await director.get('/bookmarks');
  // The blueprint leads to what it makes. They have an original and a copy of it.
  assert.deepEqual(rows.map((r) => [r.typeId, r.name, r.blueprint, r.pageId]), [[34, 'Tritanium', false, 34], [691, 'Rifter Blueprint', true, 587]]);
  assert.equal(rows[1].held, 2);
  // The same numbers as Market Research has
  const found = (await director.get('/search?q=tritanium')).rows.find((r) => r.typeId === 34);
  for (const key of ['sell', 'buy', 'average', 'held', 'changes']) assert.deepEqual(rows[0][key], found[key], key);
  assert.ok(rows[0].held > 0 && rows[0].sell > 0);
  assert.deepEqual((await member.get('/bookmarks')).rows, []);

  await send(member, 'DELETE', '/bookmarks/691');
  assert.deepEqual(await list(director), [34, 691]);
  await send(director, 'DELETE', '/bookmarks/691');
  assert.deepEqual(await list(director), [34]);
});

test('Market Research finds everything in the game by name, best match first', async (t) => {
  const { data, browser } = await startApp(t);
  const pilot = browser();
  assert.equal((await pilot.send('/api/search?q=wolf')).status, 401);
  await pilot.signIn('1-basic');
  const add = (id, name, more) => data.types.set(id, { id, name, group: 'Things', categoryId: 6, marketGroupId: 1, volume: 1, published: true, ...more });
  add(1, 'Dire Wolf'); add(2, 'Wolf Festive SKIN', { categoryId: 91 }); add(3, 'Wolf Test Hull', { published: false }); add(4, 'Wolfsbane');
  add(5, "Guristas 'Wolf' Relic", { marketGroupId: null }); add(6, 'Wolf Station', { categoryId: 3 }); add(7, 'Werewolf');
  const find = async (q) => (await pilot.get(`/search?q=${encodeURIComponent(q)}`)).rows;
  assert.deepEqual((await find(' WOLF ')).map((r) => r.name),
    ['Wolf', 'Wolfsbane', 'Wolf Blueprint', 'Wolf Festive SKIN', 'Dire Wolf', 'Werewolf', "Guristas 'Wolf' Relic"]);
  // Words count in any order, with any apostrophe
  assert.deepEqual((await find('relic ’wolf’')).map((r) => r.typeId), [5]);
  const [wolf, , blueprint] = await find('wolf');
  assert.deepEqual([wolf.sell, wolf.buy, wolf.pageId], [34_000_000, 31_000_000, 11371]);
  assert.deepEqual([blueprint.typeId, blueprint.pageId, blueprint.product], [11372, 11371, 'Wolf']);
  assert.deepEqual([await find('w'), await find(''), await find('no such thing')], [[], [], []]);
  for (const { pageId } of await find('wolf')) assert.equal((await pilot.send(`/api/items/${pageId}`)).status, 200);

  for (let i = 0; i < 60; i++) add(100 + i, `Widget ${i}`);
  const { rows, total } = await pilot.get('/search?q=widget');
  assert.deepEqual([rows.length, total, rows[2].name], [50, 60, 'Widget 2']);
});

test('Market Research shows what someone has of each match, and how its price moved in Jita or in the region of another hub', async (t) => {
  const AMARR = 60008494, DOMAIN = 10000043;
  const { db, browser } = await startApp(t);
  const pilot = browser(), stranger = browser();
  await pilot.signIn('1-corp');
  const rifter = async (query = '', who = pilot) => (await who.get(`/search?q=rifter${query}`)).rows.find((r) => r.typeId === 587);
  const jita = await rifter();
  assert.deepEqual([jita.held, jita.sell], [2, 720_000]);
  assert.deepEqual(jita.changes, (await pilot.get('/items/587')).changes.filter((c) => [7, 30, 90].includes(c.period)));
  assert.equal((await pilot.get('/search?q=tritanium')).rows[0].held, 1_000_500); // with the corporation's
  assert.equal((await pilot.get('/search?q=rifter blueprint')).rows[0].held, 2); // an original and a copy
  await stranger.signIn('2-basic');
  assert.equal((await stranger.get('/search?q=tritanium')).rows[0].held, 500);

  const { newest } = db.prepare('SELECT MAX(day) AS newest FROM hub_files WHERE region_id = ?').get(DOMAIN);
  const price = (daysAgo, average) => db.prepare('INSERT OR REPLACE INTO hub_sales VALUES (?, ?, 587, 5, ?)').run(DOMAIN, newest - daysAgo, average);
  db.prepare('DELETE FROM hub_sales WHERE region_id = ? AND type_id = 587').run(DOMAIN);
  [[0, 120], [1, 0.01], [2, 120], [6, 100], [7, 100], [8, 100], [87, 60], [88, 60], [89, 60], [30, 50]].forEach((p) => price(...p));
  const amarr = await rifter(`&station=${AMARR}`);
  assert.equal(amarr.sell, db.prepare('SELECT sell FROM hub_prices WHERE station_id = ? AND type_id = 587').get(AMARR).sell);
  // One stray sale doesn't count, and a single day a month ago is too little
  assert.deepEqual(amarr.changes.map((c) => [c.period, c.changePct && Math.round(c.changePct)]), [[7, 20], [30, null], [90, 100]]);
  assert.equal((await pilot.send('/api/search?q=rifter&station=1')).status, 400);

  // A lone order with too many zeros doesn't make anyone rich
  db.prepare('UPDATE prices SET sell = 9e9 WHERE type_id = 587').run();
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('prices_at', '1')").run();
  const { usualPrice } = await rifter();
  assert.ok(usualPrice < 1e6);
  // What To Build doesn't count with one several times the usual price either, at any station
  const built = async (query = '') => (await pilot.get(`/blueprints${query}`)).rows.find((r) => r.typeId === 587);
  db.prepare('UPDATE prices SET sell = ? WHERE type_id = 587').run(5 * usualPrice);
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('prices_at', '2')").run();
  const dear = await built();
  assert.deepEqual([(await rifter()).usualPrice, dear.usualPrice, dear.jita], [null, usualPrice, 5 * usualPrice]);
  assert.ok(dear.profit < usualPrice);
  // The Build Queue earns the same
  await pilot.send('/api/queue', { method: 'POST', body: JSON.stringify({ blueprintId: dear.blueprintId }) });
  const [queued] = (await pilot.get('/queue')).jobs;
  assert.deepEqual([queued.name, queued.usualPrice], ['Rifter', usualPrice]);
});

test('Planetary Industry lists the colonies of someone\'s own characters, with when each extractor stops', async (t) => {
  const { db, planets, browser } = await startApp(t);
  const pilot = browser(), director = browser();
  await director.signIn('4-corp');
  await pilot.signIn('1-basic');
  const { rows, problems } = await pilot.get('/planets');
  assert.deepEqual(rows.map((r) => [r.name, r.kind, r.level, r.factories, r.extractors.length]), [['Perimeter IV', 'temperate', 4, 0, 3], ['Tama I', 'lava', 4, 1, 0]]);
  const hour = 3600_000;
  assert.deepEqual(rows[0].extractors.map((x) => [x.name, x.endsAt]), [['Aqueous Liquids', JOBS_FROM + 15 * hour], ['Microorganisms', JOBS_FROM - hour], [null, null]]);
  assert.deepEqual([problems.logins, problems.errors, problems.reading], [[], [], []]);
  // The menu counts characters from when their first extractor stops. One here never ran.
  assert.deepEqual([(await pilot.get('/me')).extractorWaits, (await director.get('/me')).extractorWaits], [[0], []]);
  // Not even a director sees those of a corpmate
  assert.deepEqual((await director.get('/planets')).rows, []);

  // Pages only hear about it when something changed
  const { planetsVersion } = await pilot.get('/me');
  await new Promise((done) => { setTimeout(done, 5); });
  await planets.sync();
  assert.equal((await pilot.get('/me')).planetsVersion, planetsVersion);
  await pilot.send('/api/characters/1', { method: 'DELETE' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM colonies').get().n + db.prepare("SELECT count(*) AS n FROM planet_reads WHERE owner = 'char:1'").get().n, 0);
});

test('logins from before the app read colonies are asked to sign in again, and a refusal keeps the last known ones', async (t) => {
  let refuse = false;
  const { planets, browser } = await startApp(t, {}, (path, init) => refuse && path.includes('/planets') ? new Response('{"error":"Forbidden"}', { status: 403 }) : fakeEve(path, init));
  const old = browser(), pilot = browser();
  await old.signIn('2-old');
  const { rows, problems } = await old.get('/planets');
  assert.deepEqual([rows, problems.logins.map((l) => [l.name, l.own, l.corporation])], [[], [['Member', true, null]]]);
  await pilot.signIn('1-basic');
  refuse = true;
  await planets.sync();
  const after = await pilot.get('/planets');
  assert.equal(after.rows.length, 2);
  assert.equal(after.problems.errors[0].name, 'Director');
});

test('planets are numbered in Roman numerals', () => {
  assert.deepEqual([1, 4, 8, 9, 14, 19, 26].map(roman), ['I', 'IV', 'VIII', 'IX', 'XIV', 'XIX', 'XXVI']);
});

test('the wait for a character is until the first of its extractors stops, on any planet', async (t) => {
  const { db, data } = await startApp(t);
  const now = Date.now();
  const colony = (planet_id, ...minutes) => ({ planet_id, solar_system_id: 1, planet_type: 'gas', upgrade_level: 1, last_update: new Date(now).toISOString(),
    pins: minutes.map((m, i) => ({ pin_id: i, type_id: 1, extractor_details: { heads: [] }, expiry_time: new Date(now + m * 60_000).toISOString() })) });
  saveColonies(db, 'char:1', [colony(1, 30, 20), colony(2, 10)]);
  saveColonies(db, 'char:2', [colony(3)]); // only factories
  saveColonies(db, 'char:3', [colony(4, 90, -5)]);
  assert.deepEqual(extractorWaits(db, data.types, ['char:1', 'char:2', 'char:3', 'char:4'], now), [600_000, 0]);
});

test('the Build Queue offers compressed ore for the minerals it still has to buy, at the yield from Settings', async (t) => {
  const { db, browser } = await startApp(t);
  seedSampleOrders(db);
  const pilot = browser();
  await pilot.signIn('1-basic');
  db.prepare('UPDATE characters SET skill_levels = NULL').run();
  await pilot.send('/api/queue', { method: 'POST', body: JSON.stringify({ blueprintId: 691 }) });
  const settings = (more) => pilot.send('/api/settings', { method: 'PUT', body: JSON.stringify(more) });
  assert.equal((await settings({ oreRig: 't9' })).status, 400);
  assert.equal((await settings({ oreStructure: 'tatara', oreRig: 't2', oreSecurity: 'null', oreTax: 0, oreSkill: 5 })).status, 200);
  const { shopping, ore } = await pilot.get('/queue');
  assert.ok(ore.saved > 0 && ore.ores.length > 0);
  assert.ok(shopping.every((b) => !b.gives)); // nobody asked to use it yet
  assert.equal(ore.refiner, null);
  const minerals = shopping.filter((b) => ore.replaces.includes(b.typeId)).reduce((sum, b) => sum + b.total, 0);
  assert.ok(Math.abs(ore.before - minerals) < 0.01); // both count the full amount
  assert.ok(Math.abs(ore.yields[0] - 0.53 * 1.12 * 1.055 * 1.15 * 1.1 * 1.1) < 1e-9);
  for (const id of ore.replaces) {
    const got = ore.ores.reduce((sum, o) => sum + (o.gives.find((g) => g.typeId === id)?.units ?? 0), 0) + (ore.minerals.find((b) => b.typeId === id)?.buy ?? 0);
    assert.ok(got >= shopping.find((b) => b.typeId === id).buy);
  }
  // Ore nobody sells at the hub someone buys at doesn't count, though Jita has it
  db.prepare('UPDATE hub_prices SET sell = NULL WHERE type_id > 62000').run();
  assert.deepEqual((await pilot.get('/queue?station=60008494')).ore.ores, []);
});

test('a job or the whole queue can use compressed ore, which changes what to buy and the cost', async (t) => {
  const { db, browser } = await startApp(t);
  seedSampleOrders(db);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const add = () => pilot.send('/api/queue', { method: 'POST', body: JSON.stringify({ blueprintId: 691 }) });
  const put = async (path, body) => (await pilot.send(`/api${path}`, { method: 'PUT', body: JSON.stringify(body) })).status;
  await put('/settings', { characterOre: false, oreStructure: 'tatara', oreRig: 't2', oreSecurity: 'null', oreTax: 1, oreSkill: 5 });
  await add(); await add();
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
  const before = await pilot.get('/queue'), [one, two] = before.jobs;
  assert.deepEqual([one.useOre, two.useOre, before.oreUsed], [false, false, false]);

  // One job by itself: the other one still buys minerals, and they share a list
  assert.equal(await put(`/queue/${one.id}`, { useOre: true }), 200);
  let now = await pilot.get('/queue');
  assert.deepEqual(now.jobs.map((j) => j.useOre), [true, false]);
  near(now.jobs[0].total, one.total - now.jobs[0].oreSaved);
  assert.ok(now.jobs[0].oreSaved > 0 && now.jobs[0].profit > one.profit);
  near(now.jobs[1].total, two.total);
  assert.ok(now.shopping.some((b) => b.gives));
  /** Whether the list covers every mineral of the list without ore */
  const covers = (list) => { for (const b of before.shopping) assert.ok(list.reduce((sum, x) => sum + (x.typeId === b.typeId ? x.buy : x.gives?.find((g) => g.typeId === b.typeId)?.units ?? 0), 0) >= b.buy, b.name); };
  covers(now.shopping);
  assert.ok(now.shopping.find((b) => b.typeId === 34).buy >= two.buying.find((b) => b.typeId === 34).buy);
  const sum = (list) => list.reduce((n, b) => n + b.total, 0);
  near(sum(now.shopping) + now.ore.tax, sum(before.shopping) - now.ore.saved);

  // The whole queue overrides each job, both ways, and a new job goes along
  assert.equal(await put('/queue', { useOre: true }), 200);
  await add();
  now = await pilot.get('/queue');
  assert.deepEqual(now.jobs.map((j) => j.useOre), [true, true, true]);
  covers(now.shopping);
  assert.equal(await put('/queue', { useOre: 'yes' }), 400);

  // Once bought, a job keeps what it saved, whatever ore costs later, and the box no longer changes it
  const { oreSaved, total } = now.jobs[0];
  assert.equal(await put(`/queue/${one.id}`, { step: 'buy', isDone: true, oreSaved: 1e15 }), 200);
  assert.equal(await put(`/queue/${one.id}`, { useOre: false }), 400);
  assert.equal(await put('/queue', { useOre: false }), 200);
  now = await pilot.get('/queue');
  assert.deepEqual(now.jobs.map((j) => j.useOre), [true, false, false]);
  near(now.jobs[0].oreSaved, oreSaved);
  near(now.jobs[0].total, total);
  assert.ok(now.shopping.every((b) => !b.gives));
  assert.equal(await put(`/queue/${one.id}`, { step: 'reprocess', isDone: true }), 200);
  await put(`/queue/${one.id}`, { step: 'buy', isDone: false });
  assert.deepEqual((await pilot.get('/queue')).jobs[0].done, []); // there may be other ore to buy now
});

test('each queued job counts with its own industry setup, and moves to the stations of another one', async (t) => {
  const { db, browser } = await startApp(t);
  seedSampleOrders(db);
  const pilot = browser(), other = browser();
  await pilot.signIn('1-corp');
  await other.signIn('2-basic');
  const send = async (method, path, body, who = pilot) => { const res = await who.send(`/api${path}`, { method, body: body && JSON.stringify(body) }); return [res.status, await res.json()]; };
  await send('POST', '/queue', { blueprintId: 11372 });
  await send('POST', '/invention-queue', { blueprintId: 11372, itemId: 7002 });
  // From before there were setups
  db.prepare('UPDATE build_queue SET setup = NULL').run();
  const settings = await pilot.get('/settings'), [main] = settings.setups;
  assert.deepEqual([settings.setups.length, main.id, main.name, main.buildSystem, settings.defaultSetup], [1, 1, 'Main setup', 'Perimeter', 1]);
  assert.equal((await pilot.get('/me')).setup, null);

  const jita = { ...main, name: 'Jita', buildPlace: 'Perimeter - Factory', copyPlace: '' };
  const second = { ...main, id: -1, name: 'Second', buildPlace: 'Tama - Factory', structure: 'raitaru', rig: 't2', facilityTax: 5, reactPlace: 'Tama - Refinery', copyPlace: 'Tama - Lab', orePlace: 'Tama - Refinery',
    scienceStructure: 'azbel', scienceSystem: 'tama', scienceTax: 1, oreStructure: 'tatara', oreRig: 't2', oreSecurity: 'low', oreTax: 0 };
  const save = (setups, defaultSetup) => send('PUT', '/settings', { ...settings, setups, defaultSetup });
  assert.match((await save([jita, { ...second, name: 'JITA' }], 1))[1].error, /same name/);
  assert.match((await save([jita, { ...second, buildSystem: 'Nowhere' }], 1))[1].error, /“Second”.*Nowhere/);
  assert.match((await save([jita, { ...second, facilityTax: 99 }], 1))[1].error, /“Second”.*facilityTax/);
  assert.equal((await save([jita, { ...second, name: ' ' }], 1))[0], 400);
  assert.equal((await save([], 1))[0], 400);
  const [status, saved] = await save([jita, second], -1);
  assert.deepEqual([status, saved.setups.map((s) => s.id), saved.defaultSetup, saved.setups[1].scienceSystem], [200, [1, 2], 2, 'Tama']);
  assert.equal((await pilot.get('/me')).setup, 'Second');
  // Everything that isn't a queued job goes by the default
  assert.equal((await pilot.get('/settings')).facilityTax, 5);

  // Jobs from before keep the setup that was the default then, and new ones get the new default
  await send('POST', '/queue', { blueprintId: 11372 });
  const jobs = async (queue = 'queue') => (await pilot.get(`/${queue}`)).jobs;
  let [one, two] = await jobs();
  assert.deepEqual([one.setup, two.setup, two.location, two.reactLocation, two.refineLocation], [1, 2, 'Tama - Factory', 'Tama - Refinery', 'Tama - Refinery']);
  assert.ok(two.build.fee > one.build.fee); // 5% tax
  assert.ok(two.build.materials.reduce((sum, m) => sum + m.quantity, 0) < one.build.materials.reduce((sum, m) => sum + m.quantity, 0)); // the rig

  // Another setup makes it the same job as one that started there
  assert.deepEqual(await send('PUT', `/queue/${one.id}`, { setup: 2 }), [200, { ok: true, unticked: [] }]);
  [one, two] = await jobs();
  assert.deepEqual([one.setup, one.location, one.reactLocation, one.build.fee], [2, two.location, two.reactLocation, two.build.fee]);
  assert.equal((await send('PUT', `/queue/${one.id}`, { setup: 3 }))[0], 400);
  assert.equal((await send('PUT', `/queue/${one.id}`, { setup: 1 }, other))[0], 400);

  const [before] = await jobs('invention-queue');
  assert.equal(before.setup, 1);
  assert.equal((await send('PUT', `/invention-queue/${before.id}`, { setup: 2 }))[0], 200);
  const [after] = await jobs('invention-queue');
  assert.deepEqual([after.setup, after.copyLocation, after.facilities.copying.system], [2, 'Tama - Lab', 'Tama']);
  assert.notEqual(after.costs.invention, before.costs.invention);

  // The jobs of a removed setup go to the default, and keep their places. A new one never gets its number.
  assert.equal((await save([jita], 1))[0], 200);
  assert.deepEqual((await jobs()).map((j) => [j.setup, j.location]), [[1, 'Tama - Factory'], [1, 'Tama - Factory']]);
  assert.deepEqual((await jobs('invention-queue')).map((j) => j.setup), [1]);
});

test('ore is reprocessed where the setup of each job says, on one shopping list', async (t) => {
  const { db, browser } = await startApp(t);
  seedSampleOrders(db);
  const pilot = browser();
  await pilot.signIn('1-basic');
  const put = async (path, body) => (await pilot.send(`/api${path}`, { method: 'PUT', body: JSON.stringify(body) })).status;
  const settings = await pilot.get('/settings'), good = { ...settings.setups[0], oreStructure: 'tatara', oreRig: 't2', oreSecurity: 'null', oreTax: 1 };
  assert.equal(await put('/settings', { ...settings, characterOre: false, oreSkill: 5, setups: [good, { ...good, id: -1, name: 'Athanor', oreStructure: 'athanor', oreTax: 2 }] }), 200);
  for (let i = 0; i < 2; i++) await pilot.send('/api/queue', { method: 'POST', body: JSON.stringify({ blueprintId: 691 }) });
  const before = await pilot.get('/queue');
  await put(`/queue/${before.jobs[1].id}`, { setup: 2 });
  await put('/queue', { useOre: true });
  const { jobs, shopping, ore } = await pilot.get('/queue'), near = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);
  assert.ok(jobs[0].withOre.ore.yields[0] > jobs[1].withOre.ore.yields[0]);
  assert.deepEqual(ore.yields, [jobs[1].withOre.ore.yields[0], jobs[0].withOre.ore.yields[1]]);
  assert.equal(new Set(shopping.map((b) => b.typeId)).size, shopping.length); // one line for each item
  const sum = (list) => list.reduce((n, b) => n + b.total, 0);
  near(sum(shopping) + ore.tax, sum(before.shopping) - ore.saved);
  for (const b of before.shopping) assert.ok(shopping.reduce((n, x) => n + (x.typeId === b.typeId ? x.buy : x.gives?.find((g) => g.typeId === b.typeId)?.units ?? 0), 0) >= b.buy, b.name);
});

test('only requests after someone did something count as use of the app, not those of a tab that is just open', async (t) => {
  const { browser, activity } = await startApp(t);
  const pilot = browser();
  assert.equal((await pilot.send('/api/me', { headers: { 'X-Active': '1' } })).status, 401);
  await pilot.signIn('1-basic');
  await pilot.get('/me');
  assert.equal(activity.count, 0);
  await pilot.send('/api/me', { headers: { 'X-Active': '1' } });
  assert.equal(activity.count, 1);
});
