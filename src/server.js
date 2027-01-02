import express from 'express';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { ROOT } from './config.js';
import { getMeta, transaction } from './db.js';
import { copiesForSale } from './blueprint-copies.js';
import { blueprintToBuy } from './blueprint-sales.js';
import { loadMarket, pricesNow, topOrders } from './market.js';
import { createCalculator, readSettings, setupOf, setupValues } from './costs.js';
import { bestBlueprints, blueprintPlaces, blueprintRows, buildableTypes, isListed, itemRows, readOwned, saleFigures, stacksOf } from './inventory.js';
import {
  archiveProgress, availablePeriods, BUILD_ASK_FACTOR, closestPeriod, compare, createSharedTrades, historyPending, overpriced, PERIODS, priceChanges, toDate, tradeReader, typesToFollow,
} from './history.js';
import { createStationPrices, jitaChanges, PRICE_DAYS, stationItem } from './station-history.js';
import { orderIntegrity } from './sales-gaps.js';
import { createStationSales, latestSales, nextEstimateAt } from './station-sales.js';
import { NotAllowedError } from './accounts.js';
import { LoginExpiredError, loginScopes } from './sso.js';
import { characterFees } from './fees.js';
import { createHubTrades, hubPrices, hubPricesAt, materialPricesAt, regionItem } from './hubs.js';
import { ELSEWHERE, JITA, STATIONS } from './stations.js';
import { sellSupply } from './supply.js';
import { marginRows, tradeMargin } from './margins.js';
import { createSignals, hubYear, MIN_SOLD, NEAR_PCT, SALES_DAYS, STEADY_PCT } from './signals.js';
import { ownedUnits, searchItems, SHORTEST_SEARCH } from './search.js';
import { copyStock, inventionJobs, techTwoCopies } from './invention.js';
import { addInvention, changeInvention, changeInventionSetup, copiesThere, inventedFrom, inventionPlacesToFill, planInventions, queuedInventions, readyToMove, removeInvention, unfinishedInventions, withCopies } from './invention-queue.js';
import { bestRefiner, onTopOf, oreInstead, withOreAt } from './ore.js';
import { addToQueue, bestToQueue, changeJob, changeJobSetup, createStock, defaultPlaces, materialsOf, needMore, placeNamed, placesToFill, plain, planQueue, QueueError, queuedCounter, queuedJobs, removeJob, shoppingList, stepChecks, unfinishedJobs, useOreInAll } from './queue.js';
import { addBookmark, BookmarkError, bookmarkRows, bookmarks, removeBookmark } from './bookmarks.js';
import { addWish, changeWish, clearWishes, removeWish, WishError, wishes, wishRows } from './wishlist.js';
import { JOBS, jobRows, jobWaits } from './jobs.js';
import { buildAsks, deliveredJobs, findStepJobs, inventionAsks } from './step-jobs.js';
import { jobSlots } from './slots.js';
import { contractDetails, contractRows, CONTRACTS, openContracts } from './contracts.js';
import { comparedOrders, itemsOnMarket, itemsOrdered, marginOf, orderCounts, orderOpened, orderRows, ORDERS } from './orders.js';
import { WALLETS } from './wallets.js';
import { colonyRows, extractorWaits, PLANETS } from './planets.js';
import { topSold } from './trading.js';
import { withNearBuys } from './reach.js';
import { BUILD_DAYS, realBuilds } from './build-ledger.js';
import { dashboard, GRAPH_DAYS, HOUR } from './totals.js';
import { readProblems, readsVersion } from './reads.js';
import { atMost } from './patience.js';
import { sha256 } from './secrets.js';
import { CourierError } from './courier.js';
import { hangarCounts, hangarsUnread, structuresToShip } from './shipping.js';

// How long opening Market Orders may wait for fresher prices. Later ones show up by themselves.
const OPENING_PATIENCE_MS = 2500;
const MARGINS_AT_ONCE = 20; // the Dashboard asks for more in several goes

// Lower ids are solar systems and the like, where nothing can be built.
const FIRST_STATION = 60_000_000;

const SESSION_COOKIE = 'session';
const STATE_COOKIE = 'login_state';

// The price changes shown next to an item's name, in days
const HEADLINE_PERIODS = [3, 7, 30, 90];
// And those on Market Research
const RESEARCH_PERIODS = [7, 30, 90];

// The background jobs whose next run the pages count down to
export const PRICE_JOB = 'Jita price update';
export const ASSET_JOB = 'Asset sync';
export const INDUSTRY_JOB = 'Industry job sync';
export const CONTRACT_JOB = 'Contract sync';
export const ORDER_JOB = 'Market order sync';
export const WALLET_JOB = 'Wallet sync';
export const PLANET_JOB = 'Planet sync';

const cookie = (req, name) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function createServer({ db, config, activity = null, gaps = null, esi, sso, accounts, sync, jobs, contracts, orders, wallets, planets, history, blueprintOffers, courier, schedule, progress, getStaticData }) {
  const app = express();
  app.disable('x-powered-by');
  const cookieOptions = {
    httpOnly: true, sameSite: 'lax', secure: config.baseUrl.startsWith('https://'), path: '/',
  };

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' https://images.evetech.net; frame-ancestors 'none'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });
  const pages = path.join(ROOT, 'public');
  app.use(express.static(pages));
  // Changes with an update, so tabs that were open meanwhile can tell that they run the old pages.
  const pagesVersion = sha256(readdirSync(pages).sort().map((file) => readFileSync(path.join(pages, file), 'utf8')).join('\n'));
  app.use('/api/courier', express.json({ limit: '200kb' })); // a full freighter is a long list
  app.use(express.json({ limit: '20kb' }));

  /** Reads what is due for one person. Assets come first, because reading assets finds out who is a director. */
  async function readAll(userId) {
    await sync.syncDue(userId);
    await jobs.sync(userId);
    await contracts.sync(userId);
    await orders.sync(userId);
    await wallets.sync(userId);
    await planets.sync(userId);
  }

  app.get('/healthz', (req, res) => res.send('ok'));

  // ---- Signing in ----

  if (config.demo) {
    app.get('/auth/login', (req, res) => {
      const { id, maxAge } = accounts.createSession(1);
      res.cookie(SESSION_COOKIE, id, { ...cookieOptions, maxAge }).redirect('/');
    });
  } else {
    app.get('/auth/login', async (req, res) => {
      const user = accounts.sessionUser(cookie(req, SESSION_COOKIE));
      const corp = req.query.corp === '1';
      const state = accounts.createState({ linkUserId: user?.id ?? null, corp });
      const url = await sso.authorizeUrl(state, loginScopes(corp));
      res.cookie(STATE_COOKIE, state, { ...cookieOptions, maxAge: 10 * 60_000 }).redirect(url);
    });

    app.get('/auth/callback', async (req, res) => {
      const { code, state } = req.query;
      const expected = cookie(req, STATE_COOKIE);
      res.clearCookie(STATE_COOKIE, cookieOptions);
      const saved = typeof state === 'string' && state === expected ? accounts.takeState(state) : null;
      if (!saved || typeof code !== 'string') return res.redirect('/?error=login');
      try {
        // Only add to an account if that account is still the one signed in here.
        const current = accounts.sessionUser(cookie(req, SESSION_COOKIE));
        const link = saved.link_user_id && saved.link_user_id === current?.id ? current.id : null;
        const userId = await accounts.completeLogin(await sso.exchange(code), link);
        const { id, maxAge } = accounts.createSession(userId);
        if (current) accounts.endSession(cookie(req, SESSION_COOKIE));
        res.cookie(SESSION_COOKIE, id, { ...cookieOptions, maxAge });
        readAll(userId).catch((err) => console.error('Sync failed:', err.message));
        res.redirect(saved.corp || link ? '/#characters' : '/');
      } catch (err) {
        console.error('Sign-in failed:', err.message);
        res.redirect(err instanceof NotAllowedError ? '/?error=corporation' : '/?error=login');
      }
    });
  }

  // ---- API, for signed-in people only ----

  const api = express.Router();
  app.use('/api', api);

  api.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Other sites can't send this header, so they can't act for a signed-in person.
    if (req.method !== 'GET' && req.get('X-Requested-With') !== 'eveproduction') {
      throw new HttpError(403, 'Request refused.');
    }
    req.user = accounts.sessionUser(cookie(req, SESSION_COOKIE));
    if (!req.user) throw new HttpError(401, 'Sign in first.');
    if (!config.demo) {
      await accounts.refreshMembership(req.user.id);
      if (!accounts.userHasAccess(req.user.id)) {
        throw new HttpError(403, 'None of your characters is in a corporation that can use this app.');
      }
    }
    if (req.get('X-Active')) activity?.seen(); // not for a tab that is only open and asks for news
    next();
  });

  // Prices are read once per refresh, not once per request.
  let marketCache = null;
  const market = () => {
    const version = `${getMeta(db, 'prices_at')}/${getMeta(db, 'industry_at')}/${getMeta(db, 'blueprint_sales_at')}/${getMeta(db, 'copies_read_at')}`;
    if (marketCache?.version !== version) marketCache = { version, ...loadMarket(db) };
    return marketCache;
  };
  // The same for what is for sale at the other trade hubs.
  const supplies = new Map();
  function supplyAt({ id }) {
    const { version, averages } = market(), key = `${hubPricesAt(db, id)}/${version}`;
    if (supplies.get(id)?.key !== key) supplies.set(id, { key, supply: sellSupply(db, id, averages) });
    return supplies.get(id).supply;
  }
  // And their best prices
  const hubBest = new Map();
  function bestPricesAt(station) {
    if (station === JITA) return market().prices;
    const readAt = hubPricesAt(db, station.id);
    if (hubBest.get(station.id)?.readAt !== readAt) hubBest.set(station.id, { readAt, prices: hubPrices(db, station.id) });
    return hubBest.get(station.id).prices;
  }
  const staticData = () => {
    const data = getStaticData();
    if (!data?.types.size) throw new HttpError(503, 'Still downloading EVE data. Try again in a minute.');
    return data;
  };
  // Saved settings may name a system that no longer exists; fall back rather than fail.
  const settingsOf = (user, systems) => {
    try { return readSettings(JSON.parse(user.settings), systems); } catch { return readSettings(); }
  };

  /** The id of the character someone set as their default, or 'none', also when it isn't theirs any more. */
  function defaultCharacter(req) {
    const { tradeCharacter } = settingsOf(req.user, null);
    return accounts.userCharacters(req.user.id).some((c) => String(c.id) === tradeCharacter) ? tradeCharacter : 'none';
  }

  /**
   * The character a person trades with: the one picked on the page, which it sends along, or else their default, or else
   * the first that can open windows in the game.
   */
  function tradingCharacter(req) {
    const characters = accounts.userCharacters(req.user.id);
    const usual = defaultCharacter(req);
    // A pick only counts until the default is changed, so the page says which one it was picked over.
    const picked = (req.get('X-Character-Instead') || 'none') === usual && characters.find((c) => c.id === Number(req.get('X-Character')));
    return picked || characters.find((c) => String(c.id) === usual)
      || characters.find((c) => config.demo || accounts.canOpenWindows(c)) || characters[0];
  }

  /** The station someone trades at: ?station= or another key, or Jita. */
  function stationOf(req, key = 'station') {
    if (!req.query[key]) return JITA;
    const station = STATIONS.find((s) => s.id === Number(req.query[key]));
    if (!station) throw new HttpError(400, 'The app doesn’t have prices for this station.');
    return station;
  }

  /** Someone's settings with the fees at that station and the invention skills of that character in them, unless they prefer to fill those in or its skills aren't known yet. */
  function pricingOf(req, systems, station = JITA) {
    const settings = settingsOf(req.user, systems);
    const character = tradingCharacter(req);
    const fees = character && settings.characterFees ? characterFees(character, station) : null;
    return { ...settings, ...(fees?.known && { salesTax: fees.salesTax, brokerFee: fees.brokerFee }),
      ...(settings.characterInvention && character?.skill_levels && { skillLevels: JSON.parse(character.skill_levels), inventor: character.name }) };
  }

  const corporationOwners = (userId) => accounts.visibleCorporations(userId).map((c) => `corp:${c.id}`);
  const characterOwners = (userId) => accounts.userCharacters(userId).map((c) => `char:${c.id}`);
  const visibleOwners = (userId) => [...characterOwners(userId), ...corporationOwners(userId)];

  /** Turns ?owner= into the owners it covers, refusing any this user may not see. */
  function ownersFor(req) {
    const visible = visibleOwners(req.user.id);
    const owner = req.query.owner || 'all';
    if (owner === 'all') return visible;
    if (!visible.includes(owner)) throw new HttpError(403, 'You can’t see what they own.');
    return [owner];
  }

  /** Which periods this server has the data for, the one to show, and how far loading older data has got. */
  function periodsFor(req, data, fallback) {
    const wanted = PERIODS.includes(Number(req.query.period)) ? Number(req.query.period) : fallback;
    const periods = availablePeriods(db, typesToFollow(db, data), Date.now());
    return {
      periods, period: closestPeriod(periods, wanted),
      archive: config.historyDays ? { ...archiveProgress(db, config.historyDays, Date.now()), wanted: config.historyDays } : null,
    };
  }

  function context(req) {
    const data = staticData();
    const prices = market();
    const holdings = readOwned(db, ownersFor(req));
    const owned = bestBlueprints(holdings.blueprints);
    const settings = pricingOf(req, data.systems);
    return { data, prices, holdings, owned, settings, calculator: createCalculator(data, prices, settings, owned) };
  }

  /** Adds what the button on the wrench needs to items that are cheaper to build: the blueprints for it that someone has, and how many are in the build queue. */
  function withPrints(req, { blueprints }, rows) {
    const queued = queuedCounter(db, req.user.id, blueprints), prints = Map.groupBy(blueprints, (b) => b.type_id);
    return rows.map((r) => {
      if (!r.build) return r;
      const id = r.build.blueprintId, mine = prints.get(id) ?? [];
      return { ...r, build: { ...r.build, owned: mine.length > 0, original: mine.some((b) => b.runs === -1), count: mine.length, queued: mine.length ? queued.of(id) : queued.toGet(id) } };
    });
  }

  /** For long lists, which shrink to about a sixth. */
  async function sendPacked(req, res, body) {
    res.vary('Accept-Encoding');
    if (!req.acceptsEncodings('gzip')) return res.json(body);
    res.type('json').set('Content-Encoding', 'gzip').send(await promisify(gzip)(JSON.stringify(body), { level: 1 }));
  }

  const sharedTrades = createSharedTrades(db);
  const stationSales = createStationSales(db), stationPrices = createStationPrices(db);
  const STATION_SALES_DAYS = 30; // as on Market Orders
  /** Adds what each item sells per day at the station itself. atStation tells over how many days, and stationSold is null while there are none. */
  async function withStationSales(station, period, rows) {
    const days = Math.min(period || STATION_SALES_DAYS, STATION_SALES_DAYS);
    const { salesDays, share, sold } = await stationSales(station, rows.map((r) => r.typeId), days);
    return { atStation: { days, salesDays, share }, rows: rows.map((r) => ({ ...r, stationSold: sold.get(r.typeId) ?? null })) };
  }
  const hubTrades = createHubTrades(db);
  const signals = createSignals(db);
  const placeName = (data, id, name) => name ?? data.systems.get(id)?.name ?? (id ? `Unknown location ${id}` : 'Unknown location');

  /** What orders cost whoever asks, for each place: locationId -> fees */
  function feesAt(req) {
    const fees = new Map();
    return (id) => {
      if (!fees.has(id)) fees.set(id, pricingOf(req, null, STATIONS.find((s) => s.id === id) ?? ELSEWHERE));
      return fees.get(id);
    };
  }

  api.get('/me', (req, res) => {
    const corporations = accounts.visibleCorporations(req.user.id);
    const visible = visibleOwners(req.user.id);
    const compared = comparedOrders(db, visible, Date.now());
    // Market Orders and its count in the menu are about the character someone trades with.
    const trader = tradingCharacter(req);
    const traded = comparedOrders(db, visible, Date.now(), trader.id);
    const orderFees = feesAt(req);
    // Not every change in a market matters, only those in how these orders compare.
    const versionOf = (list) => sha256(JSON.stringify(list.map((o) => [o.id, o.state, o.price, o.left, o.rival, o.ahead, o.smallAhead, o.also])));
    const { characterFees: fromCharacter, salesTax, brokerFee, skillLevels = null, sellStation, materialsStation, ...usual } = pricingOf(req, null);
    // The count in the menu is about the station someone sells at by default.
    const home = STATIONS.find((s) => String(s.id) === sellStation);
    const listed = signals.count(home, getStaticData(), bestPricesAt(home), Date.now());
    res.json({
      now: Date.now(),
      // What counts on every page. The characters below say what theirs come from.
      fees: { characterId: trader.id, defaultCharacter: defaultCharacter(req), fromCharacter, salesTax, brokerFee, skillsVersion: sha256(JSON.stringify(skillLevels)) },
      pagesVersion,
      // The name of the default industry setup, when there are more to tell apart
      setup: usual.setups.length > 1 ? setupOf(usual).name : null,
      demo: config.demo,
      sampleMarket: getMeta(db, 'sample_market') === '1',
      pricesAt: Number(getMeta(db, 'prices_at')) || null,
      stations: STATIONS.map((s) => ({ id: s.id, name: s.name, short: s.short, region: s.region,
        pricesAt: s === JITA ? Number(getMeta(db, 'prices_at')) || null : hubPricesAt(db, s.id) })),
      // Where the pages about building start, until someone picks another station there
      defaultStations: { station: sellStation, materials: materialsStation === 'same' ? sellStation : materialsStation },
      pricesIn: schedule.msUntil(PRICE_JOB),
      jobsIn: schedule.msUntil(INDUSTRY_JOB),
      jobWaits: jobWaits(db, visibleOwners(req.user.id), Date.now()),
      // Slots also depend on skills, and on corporation jobs that someone started but may not see in the list.
      jobsVersion: `${readsVersion(db, JOBS, visible)}/${sha256(JSON.stringify(jobSlots(db, accounts.userCharacters(req.user.id))))}`,
      queuedJobs: unfinishedJobs(db, req.user.id),
      queuedInventions: unfinishedInventions(db, req.user.id),
      // Of both queues, because they share what someone has
      queueVersion: sha256(JSON.stringify([getMeta(db, 'prices_at'), queuedJobs(db, req.user.id), queuedInventions(db, req.user.id), readsVersion(db, JOBS, visible),
        ...accounts.userCharacters(req.user.id).map((c) => c.synced_at), ...corporations.map((c) => c.synced_at)])),
      bookmarks: bookmarks(db, req.user.id),
      bookmarksVersion: sha256(JSON.stringify([getMeta(db, 'prices_at'), bookmarks(db, req.user.id),
        ...accounts.userCharacters(req.user.id).map((c) => c.synced_at), ...corporations.map((c) => c.synced_at)])),
      wishes: wishes(db, req.user.id).length,
      wishlistVersion: sha256(JSON.stringify([getMeta(db, 'prices_at'), wishes(db, req.user.id),
        ...accounts.userCharacters(req.user.id).map((c) => c.synced_at), ...corporations.map((c) => c.synced_at)])),
      openContracts: openContracts(db, visibleOwners(req.user.id), Date.now()),
      contractsIn: schedule.msUntil(CONTRACT_JOB),
      contractsVersion: readsVersion(db, CONTRACTS, visibleOwners(req.user.id)),
      // Not those with a caution sign: the single small order ahead of them may sell out by itself.
      // The margin of each, or null, because the browser remembers which margins get a stop sign and don't count either.
      beatenMargins: traded.filter((o) => o.state === 'beaten' && !o.smallAhead).map((o) => marginOf(o.market, orderFees(o.locationId))),
      ordersIn: schedule.msUntil(ORDER_JOB),
      // The page also shows when each item is checked next.
      ordersVersion: sha256(JSON.stringify([versionOf(traded), traded.map((o) => o.nextAt), orderCounts(db, [trader], visible, Date.now())])),
      marginsVersion: [getMeta(db, 'prices_at'), ...STATIONS.map((s) => [...itemsOrdered(compared, s.id)].sort((a, b) => a - b))].join('/'),
      // Null until it was worked out for the first time
      signals: listed.count,
      signalsVersion: signals.version(),
      planetsIn: schedule.msUntil(PLANET_JOB),
      extractorWaits: extractorWaits(db, getStaticData()?.types ?? new Map(), characterOwners(req.user.id), Date.now()),
      planetsVersion: readsVersion(db, PLANETS, characterOwners(req.user.id)),
      walletsIn: schedule.msUntil(WALLET_JOB),
      // The graphs move on every hour, also when nothing else changed.
      dashboardVersion: [getMeta(db, 'prices_at'), ...accounts.userCharacters(req.user.id).map((c) => c.synced_at), ...corporations.map((c) => c.synced_at),
        versionOf(compared), readsVersion(db, WALLETS, visible), readsVersion(db, JOBS, visible), db.prepare('SELECT max(rowid) AS n FROM wallet_transactions').get().n, Math.floor(Date.now() / HOUR)].join('/'),
      structuresToShip: hangarCounts(db, corporationOwners(req.user.id)).get(settingsOf(req.user, null).shipHangar) ?? 0,
      loads: progress.current(),
      hubOrders: config.demo ? null : orderIntegrity(db, Date.now(), { pending: gaps?.pending(), filling: gaps?.filling(), fills: Boolean(gaps) }),
      ready: Boolean(getStaticData()?.types.size && getMeta(db, 'prices_at') && getMeta(db, 'industry_at')),
      characters: accounts.userCharacters(req.user.id).map((c) => ({
        id: c.id, name: c.name, corporationId: c.corporation_id,
        corporation: db.prepare('SELECT name FROM corporations WHERE id = ?').get(c.corporation_id)?.name ?? null,
        syncedAt: c.synced_at, error: c.sync_error,
        refreshIn: c.refresh_token ? schedule.msUntil(ASSET_JOB, c.sync_after) : null,
        fees: characterFees(c),
        opensWindows: config.demo || accounts.canOpenWindows(c),
        // A plain login would not replace one that covers the corporation.
        corpLogin: Boolean(c.is_director) || accounts.wantsCorporation(c),
        needsLogin: !c.refresh_token && !config.demo, director: Boolean(c.is_director),
        // Corporation access was granted in the login, but the character lacks the role in game.
        missingDirector: accounts.wantsCorporation(c) && !c.is_director && c.roles_checked_at !== null,
        checkingRoles: accounts.wantsCorporation(c) && c.roles_checked_at === null && Boolean(c.refresh_token) && !c.sync_error,
        reading: c.sync_after === 0 && Boolean(c.refresh_token) && !c.sync_error,
      })),
      corporations: corporations.map((c) => ({
        id: c.id, name: c.name, syncedAt: c.synced_at, error: c.sync_error, director: Boolean(c.director),
        // null while they were never read, which takes a login that covers it
        hangarNames: c.hangar_names && JSON.parse(c.hangar_names),
        // Without a director who is still signed in to EVE, nothing reads it.
        refreshIn: accounts.hasReader(c.id) ? schedule.msUntil(ASSET_JOB, c.sync_after) : null,
        members: c.director ? accounts.corporationMembers(c.id) : undefined,
      })),
    });
  });

  api.get('/items', (req, res) => {
    const { data, prices, holdings, calculator } = context(req);
    const location = Number(req.query.location) || null;
    const held = holdings.assets.map((a) => a.type_id);
    const span = periodsFor(req, data, 7);
    const now = Date.now();
    const trades = tradeReader(db, now);
    res.json({
      facilities: calculator.facilities,
      locations: holdings.locations
        .map((l) => ({ id: l.id, name: placeName(data, l.id, l.name) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      ...span,
      historyPending: historyPending(db, data, held),
      rows: itemRows(data, calculator, holdings.assets,
        { location, changes: priceChanges(db, held, span.period, now, prices.prices, trades),
          usualPrices: overpriced(db, held, now, prices.prices, trades) }),
    });
  });

  /** How the items that can be built have sold and at what price, for the pages about blueprints. factor: how many times the usual price an asking price may be before that counts instead */
  async function salesFor({ data, prices, owned }, period, factor) {
    const now = Date.now();
    const traded = await sharedTrades.compare(data, period, now);
    // A blueprint someone owns may be for something the market doesn't trade.
    const others = [...owned.keys()].map((id) => data.recipes.get(id)?.productId).filter((id) => id && !traded.has(id));
    for (const [id, t] of compare(db, others, period, now)) traded.set(id, t);
    return { traded, usualPrices: await sharedTrades.overpriced(data, prices.prices, now, factor) };
  }

  /** The same for a trade hub besides Jita, by the sales in its region. */
  async function hubSales({ data, owned }, { regionId }, prices, period, factor) {
    const known = await hubTrades.traded(regionId, period), usualPrices = await hubTrades.overpriced(regionId, prices, factor);
    if (!hubTrades.span(regionId).periods.length) return { traded: known, usualPrices }; // nothing is known yet, so nothing is left out
    const makes = new Set([...buildableTypes(data), ...[...owned.keys()].map((id) => data.recipes.get(id)?.productId).filter(Boolean)]);
    const traded = new Map([...makes].map((id) => [id, known.get(id) ?? { dailyVolume: 0 }]));
    // Those that rarely trade there have no usual price of that region, but may have one in The Forge.
    const others = [...makes].filter((id) => known.get(id)?.dailyVolume >= 1 && !usualPrices.has(id) && prices.get(id)?.sell);
    for (const [id, usual] of overpriced(db, others, Date.now(), prices, undefined, factor)) usualPrices.set(id, usual);
    return { traded, usualPrices };
  }

  /** A station someone picked, with its prices and what their character pays there: { station, prices, salesTax, brokerFee, standingsKnown } */
  function tradingAt(req, data, settings, key = 'station') {
    const station = stationOf(req, key);
    const character = tradingCharacter(req);
    const { salesTax, brokerFee } = station === JITA ? settings : pricingOf(req, data.systems, station);
    return { station, prices: station === JITA ? market().prices : hubPrices(db, station.id), salesTax, brokerFee,
      standingsKnown: Boolean(character) && (characterFees(character, station).faction ?? null) !== null };
  }

  /**
   * What someone's items cost to build with materials from the station they picked and sell for at another, or the same one.
   * calculatorWith makes a calculator like that with other settings, and supply tells what is for sale where materials come from.
   */
  function placesFor(req, { data, prices: jita, owned, settings }) {
    const { station, prices, ...fees } = tradingAt(req, data, settings);
    // Whoever sells at a hub is taken to live there, so materials come from the same place unless they pick another.
    const from = tradingAt(req, data, settings, req.query.materials ? 'materials' : 'station');
    const nearby = from.station === JITA ? jita : { ...jita, ...materialPricesAt(from.prices, supplyAt(from.station), jita, settings.materialPrice) };
    const calculatorWith = (changes) => createCalculator(data, nearby, { ...settings, brokerFee: from.brokerFee, ...changes }, owned, { prices, ...fees });
    return { station, prices, fees, calculatorWith, supply: nearby.supply,
      picked: { station: station.id, materialsAt: from.station.id, ...fees, materialFee: settings.materialPrice === 'buy' ? from.brokerFee : null } };
  }

  /** As periodsFor, for a trade hub besides Jita. */
  function hubPeriodsFor(req, { regionId }) {
    const { periods, archive } = hubTrades.span(regionId, config.hubDays);
    return { periods, period: closestPeriod(periods, PERIODS.includes(Number(req.query.period)) ? Number(req.query.period) : 30), archive };
  }

  /** How many of one item are sold a day in the region of a trade hub besides Jita, or null while nothing is known. */
  async function regionSales(req, station, typeId) {
    const { periods, period } = hubPeriodsFor(req, station);
    return periods.length ? { period, dailyVolume: (await hubTrades.traded(station.regionId, period)).get(typeId)?.dailyVolume ?? 0 } : null;
  }

  api.get('/blueprints', async (req, res) => {
    const asked = context(req);
    const { data, holdings, owned } = asked;
    const { station, prices, picked, calculatorWith } = placesFor(req, asked);
    const calculator = calculatorWith({});
    const span = station === JITA ? periodsFor(req, data, 30) : hubPeriodsFor(req, station);
    const sales = station === JITA ? await salesFor(asked, span.period, BUILD_ASK_FACTOR) : await hubSales(asked, station, prices, span.period, BUILD_ASK_FACTOR);
    const { prices: moved, ...priceDays } = await stationPrices(station, span.period, asked.settings.productPrice);
    const mine = usableBlueprints(req), { unsold } = market(), queued = queuedCounter(db, req.user.id, holdings.blueprints);
    const toBuy = (typeId) => {
      const found = blueprintToBuy(data, typeId, mine, unsold), type = data.types.get(found?.typeId);
      return found && { name: type.name, price: type.basePrice ?? null, invent: found.invent };
    };
    await sendPacked(req, res, {
      ...picked, facilities: calculator.facilities, ...span, productPrice: asked.settings.productPrice, priceDays,
      ...await withStationSales(station, span.period, blueprintRows(data, calculator, owned, holdings.assets, holdings.blueprints, sales, toBuy)
        // How the price moved is for the station itself, and the sales in the region only decide which items are left out.
        .map((r) => ({ ...r, changePct: null, periodAverage: null, ...(moved.has(r.typeId) && { changePct: moved.get(r.typeId).changePct, periodAverage: moved.get(r.typeId).average }),
          queued: r.owned ? queued.of(r.blueprintId) : queued.toGet(r.blueprintId) }))),
    });
  });

  api.get('/invention', async (req, res) => {
    const asked = context(req);
    const { data, holdings, settings, calculator } = asked;
    const span = periodsFor(req, data, 30), mine = usableBlueprints(req), queued = queuedCounter(db, req.user.id, holdings.blueprints);
    await sendPacked(req, res, {
      facilities: calculator.facilities, inventionSkill: settings.inventionSkill, inventor: settings.inventor ?? null,
      ...span,
      rows: inventionJobs(data, calculator, settings, holdings.blueprints, await salesFor(asked, span.period),
        req.query.buy === '1' ? { originals: mine.originals, unsold: market().unsold } : null, mine.any)
        .map((r) => r.job === 'build' ? { ...r, queued: queued.of(r.blueprintId, r) } : r),
    });
  });

  /** The margins of a few items at a station by the orders there right now. Prices from before stand in, with live: false, while EVE doesn't answer. */
  api.get('/margins/now', async (req, res) => {
    const data = staticData();
    const { station, prices, salesTax, brokerFee } = tradingAt(req, data, pricingOf(req, data.systems));
    const typeIds = [...new Set(String(req.query.types ?? '').split(',').map(Number))].filter((id) => data.types.get(id)?.marketGroupId).slice(0, MARGINS_AT_ONCE);
    res.json({ station: station.id, rows: await Promise.all(typeIds.map(async (typeId) => {
      let live = true;
      const { buy, sell } = await pricesNow(db, esi, typeId, station).catch((err) => {
        console.error(`Orders failed for type ${typeId}: ${err.message}`);
        live = false;
        return { buy: null, sell: null, ...withNearBuys(db, station.id, prices).get(typeId) };
      });
      return { typeId, live, buy, sell, margin: marginOf(buy && sell ? { buy, sell } : null, { salesTax, brokerFee }) };
    })) });
  });

  api.get('/margins', async (req, res) => {
    const { data, holdings, settings, calculator } = context(req);
    // The calculator goes on with Jita's prices and fees, because that is where materials are bought.
    const { station, prices, ...fees } = tradingAt(req, data, settings);
    const visible = visibleOwners(req.user.id);
    const ordered = itemsOrdered(comparedOrders(db, visible, Date.now()), station.id);
    const send = async (span, traded) => sendPacked(req, res, {
      ...span, station: station.id, ...fees, ...await withStationSales(station, span.period, withPrints(req, holdings, marginRows(data, withNearBuys(db, station.id, prices), traded, fees, calculator, ordered))),
    });
    if (station === JITA) {
      const span = periodsFor(req, data, 30);
      return send(span, await sharedTrades.compare(data, span.period, Date.now(), { everything: true }));
    }
    const span = hubPeriodsFor(req, station);
    await send(span, await hubTrades.traded(station.regionId, span.period));
  });

  api.get('/signals', async (req, res) => {
    const data = staticData(), station = stationOf(req);
    const now = Date.now(), days = Math.min(config.historyDays, 365);
    const found = await signals.rows(station, data, bestPricesAt(station), now);
    await sendPacked(req, res, {
      nearPct: NEAR_PCT, steadyPct: STEADY_PCT, minSold: MIN_SOLD, salesDays: SALES_DAYS,
      // How much of the year there is. For Jita null when this server doesn't load it for the whole market
      archive: station !== JITA ? hubYear(db, station.regionId) : days ? { ...archiveProgress(db, days, now), wanted: days } : null,
      // Whether this server ever gets a whole year
      fillsYear: station === JITA || config.hubDays >= 365,
      rows: [...found].map(([typeId, { lastDay, ...signal }]) => {
        const { name, group } = data.types.get(typeId);
        return { typeId, name, group, ...signal, lastDay: toDate(lastDay) };
      }),
    });
  });

  api.get('/jobs', (req, res) => {
    res.json({
      rows: jobRows(db, staticData(), ownersFor(req), Date.now()),
      slots: jobSlots(db, accounts.userCharacters(req.user.id)),
      problems: config.demo ? null : readProblems(db, JOBS, accounts, req.user.id),
    });
  });

  api.get('/planets', (req, res) => {
    res.json({
      rows: colonyRows(db, staticData(), characterOwners(req.user.id)),
      problems: config.demo ? null : readProblems(db, PLANETS, accounts, req.user.id, 'personal'),
    });
  });

  api.get('/contracts', (req, res) => {
    const { data, calculator } = context(req);
    res.json({
      rows: contractRows(db, data, ownersFor(req), calculator.jitaPrice),
      problems: config.demo ? null : readProblems(db, CONTRACTS, accounts, req.user.id),
    });
  });

  api.get('/orders', async (req, res) => {
    // Items that haven't changed for a while are checked less often, so someone who opens the page may need fresher prices.
    if (req.query.opened && !config.demo) {
      await atMost(OPENING_PATIENCE_MS, orders.opened(req.user.id).catch((err) => console.error(`Comparing market orders failed: ${err.message}`)));
    }
    const { data, holdings, calculator } = context(req);
    const trader = tradingCharacter(req), visible = visibleOwners(req.user.id);
    res.json({
      rows: withPrints(req, holdings, orderRows(db, data, visible, Date.now(), trader.id, feesAt(req), calculator)),
      counts: orderCounts(db, [trader], visible, Date.now()),
      // EVE lists what a character placed for a corporation among its own orders too.
      problems: config.demo ? null : readProblems(db, ORDERS, accounts, req.user.id, 'personal', trader.id),
    });
  });

  /** What everyone whose things this person can see built, with what it really cost and earned. */
  function buildsOf(req) {
    const data = staticData(), owners = visibleOwners(req.user.id);
    const settings = pricingOf(req, data.systems), owned = bestBlueprints(readOwned(db, owners).blueprints);
    const calculatorWith = (changes) => createCalculator(data, market(), { ...settings, ...changes }, owned);
    return realBuilds(db, data, owners, Date.now(), { market: market(), settings, owned,
      calculator: calculatorWith({}), stationCalculator: calculatorWith({ structure: 'station', rig: 'none' }) });
  }

  api.get('/build-ledger', async (req, res) => {
    const { types } = staticData(), owners = ownersFor(req);
    const { rows, ...more } = buildsOf(req);
    const { salesTax, brokerFee, productPrice } = pricingOf(req, null);
    const name = (id) => types.get(id)?.name ?? `Type ${id}`;
    const problems = (kind) => config.demo ? null : readProblems(db, kind, accounts, req.user.id);
    await sendPacked(req, res, { ...more, days: BUILD_DAYS, salesTax, brokerFee: productPrice === 'sell' ? brokerFee : 0,
      rows: rows.filter((r) => owners.includes(r.owner)).map((r) => ({ ...r, name: name(r.typeId), hasPage: isListed(types.get(r.typeId)),
        uses: r.uses.map((u) => ({ ...u, name: name(u.typeId) })) })),
      problems: { jobs: problems(JOBS), wallets: problems(WALLETS) } });
  });

  api.get('/dashboard', (req, res) => {
    const whose = ['corporation', 'personal'].includes(req.query.whose) ? req.query.whose : 'all';
    const owners = visibleOwners(req.user.id).filter((o) => whose === 'all' || o.startsWith('corp:') === (whose === 'corporation'));
    const days = GRAPH_DAYS.find((d) => d === Number(req.query.days)) ?? 7;
    const problems = (kind) => config.demo ? null : readProblems(db, kind, accounts, req.user.id, whose);
    const data = staticData();
    const settings = pricingOf(req, data.systems);
    const { salesTax, brokerFee } = settings;
    // Materials count whoever bought them, also when the page only shows what the corporation built.
    const buildCosts = new Map(buildsOf(req).rows.map((b) => [b.id, b.each]));
    const sold = topSold(db, data, owners, Date.now(), buildCosts, { salesTax, brokerFee });
    // Orders count whoever of this person's owners placed them, whichever totals the page shows.
    const ordered = itemsOnMarket(db, visibleOwners(req.user.id), Date.now());
    for (const list of ['bought', 'built']) {
      sold[list] = sold[list].map((r) => {
        const type = data.types.get(r.typeId);
        return { ...r, name: type?.name ?? `Type ${r.typeId}`, hasPage: isListed(type), blueprint: type?.categoryId === 9, ordered: ordered.has(r.typeId) };
      });
    }
    res.json({ ...dashboard(db, data, market(), owners, Date.now(), days), sold, problems: { wallets: problems(WALLETS), orders: problems(ORDERS) } });
  });

  // Everything older than EVE's own 5 minutes, and the list of own orders. Asking for more would get the same answers.
  api.post('/orders/refresh', async (req, res) => {
    if (!config.demo && !await orders.sync(req.user.id)) throw new HttpError(503, 'EVE’s market isn’t available right now. Try again in a few minutes.');
    res.json({ ok: true });
  });

  api.get('/contracts/:id', (req, res) => {
    const { data, calculator } = context(req);
    const contract = contractDetails(db, data, visibleOwners(req.user.id), Number(req.params.id), calculator.jitaPrice);
    if (!contract) throw new HttpError(404, 'You can’t see this contract, or EVE no longer lists it.');
    res.json(contract);
  });

  api.get('/shipping', (req, res) => {
    const { data, settings, calculator } = context(req);
    const owners = corporationOwners(req.user.id);
    res.json({
      hangar: settings.shipHangar,
      reading: hangarsUnread(db, owners),
      structures: structuresToShip(db, data, owners, settings.shipHangar, calculator.jitaPrice)
        .map((s) => ({ ...s, name: placeName(data, s.location, s.name) })),
    });
  });

  /** The types of the blueprints this person can use, no matter whose assets the page shows. any includes copies. */
  const usableBlueprints = (req) => {
    const { blueprints } = readOwned(db, visibleOwners(req.user.id));
    return { any: new Set(blueprints.map((b) => b.type_id)),
      originals: new Set(blueprints.filter((b) => b.runs === -1).map((b) => b.type_id)) };
  };

  /**
   * Adds the system and its distance from Jita to offers, and puts the closest first. Offers at the same distance keep
   * their order. EVE Ref doesn't know the systems of player structures, so those come last.
   * mapped is false while the map hasn't been downloaded. jumps is the shortest way, safeJumps the shortest through high security space only.
   */
  const byDistance = (data, offers) => offers.map(({ systemId, ...offer }) => {
    const system = data.systems.get(systemId);
    return { ...offer, system: system?.name ?? null, security: system?.security ?? null,
      mapped: Boolean(data.jitaJumps), jumps: data.jitaJumps?.get(systemId) ?? null, safeJumps: data.jitaSafeJumps.get(systemId) ?? null };
  }).sort((a, b) => (a.jumps ?? Infinity) === (b.jumps ?? Infinity) ? 0 : (a.jumps ?? Infinity) - (b.jumps ?? Infinity));

  /** Copies of an item's blueprint in public contracts, unless this person has it or the original to invent it from. Null while they haven't been read. */
  function blueprintCopies(data, blueprintId, mine) {
    const inventable = data.inventions.get(blueprintId)?.some((i) => mine.originals.has(i.sourceId));
    const copies = mine.any.has(blueprintId) || inventable ? null : copiesForSale(db, blueprintId);
    return copies && { ...copies, offers: byDistance(data, copies.offers) };
  }

  /** Where blueprints are, with the names of those places and how many this person has in the build queue. */
  function placedPrints(req, data, blueprints, productId) {
    const locationName = db.prepare('SELECT name FROM locations WHERE id = ?');
    const queued = new Set(queuedJobs(db, req.user.id).filter((j) => !j.done.includes('build')).map((j) => j.item_id));
    return blueprintPlaces(data, blueprints, productId, queued).map(({ containerTypeId, containerName, ...b }) => ({ ...b,
      container: containerTypeId && { name: containerName, type: data.types.get(containerTypeId)?.name ?? 'Container' },
      place: placeName(data, b.location, locationName.get(b.location)?.name) }));
  }

  api.get('/blueprint-places', async (req, res) => {
    const data = staticData();
    const { blueprints } = readOwned(db, ownersFor(req));
    const targets = inventedFrom(data);
    await sendPacked(req, res, { rows: placedPrints(req, data, blueprints).map((b) => {
      const productId = data.recipes.get(b.typeId)?.productId ?? null;
      return { ...b, invents: (targets.get(b.typeId) ?? []).map((id) => ({ blueprintId: id, name: data.types.get(data.recipes.get(id).productId).name })), name: data.types.get(b.typeId)?.name ?? `Type ${b.typeId}`, productId, product: productId && data.types.get(productId).name,
        hasPage: productId !== null && data.recipeByProduct.has(productId) };
    }) });
  });

  api.get('/bpc-stock', async (req, res) => {
    const asked = context(req);
    const { data, holdings } = asked;
    const { station, prices, picked, calculatorWith } = placesFor(req, asked);
    const calculator = calculatorWith({});
    const span = station === JITA ? periodsFor(req, data, 30) : hubPeriodsFor(req, station);
    const sales = station === JITA ? await salesFor(asked, span.period) : await hubSales(asked, station, prices, span.period);
    const copies = techTwoCopies(data, holdings.blueprints);
    const stock = copyStock(data, calculator, copies, sales);
    await sendPacked(req, res, {
      ...picked, facilities: calculator.facilities, ...span,
      rows: placedPrints(req, data, copies).map(({ typeId: blueprintId, ...b }) => ({ ...b, blueprintId, ...stock.get(b.itemId) })),
    });
  });

  // ---- Build queue ----

  /** Runs a change to the queue, and passes on why it can't be made. */
  const changeQueue = (change) => {
    try { return change(); } catch (err) { throw err instanceof QueueError ? new HttpError(400, err.message) : err; }
  };

  /** The stations and structures where this person has anything or runs a job, by name, and all blueprints they can use. */
  function buildPlaces(req, data) {
    const owners = visibleOwners(req.user.id);
    const { blueprints, locations } = readOwned(db, owners);
    const nameOf = db.prepare('SELECT name FROM locations WHERE id = ?');
    const ids = new Set([...locations.map((l) => l.id), ...blueprints.map((b) => b.location), ...jobRows(db, data, owners, Date.now()).map((j) => j.locationId)]);
    return { blueprints, places: new Map([...ids].filter((id) => id >= FIRST_STATION).map((id) => [id, placeName(data, id, nameOf.get(id)?.name)])) };
  }

  /** Plans both queues the way someone has the page set: whose things count, where they buy, and the boxes at the top. They share what someone has. */
  function planFor(req, asked, { calculatorWith }) {
    const { data, holdings, settings } = asked, valuesOf = (setup) => setupValues(settings, setup);
    // The plan itself decides which parts to make.
    const calculatorIn = (systems) => calculatorWith({ buildComponents: false, includeInvention: true, ...systems });
    const stock = createStock();
    for (const a of holdings.assets) stock.add(a.type_id, a.location, a.quantity);
    // What is being made right now will be there in time.
    const running = jobRows(db, data, ownersFor(req), Date.now());
    for (const j of running) if (j.units) stock.add(j.typeId, j.locationId, j.units);
    const copying = running.filter((j) => j.activity === 'copying' && j.runsPerCopy).map((j) => ({ typeId: j.typeId, location: j.locationId, runs: j.runs * j.runsPerCopy }));
    const queue = queuedJobs(db, req.user.id);
    const { places, blueprints } = buildPlaces(req, data);
    let inventions = [];
    const planned = planQueue(data, calculatorIn, queue, { stock, places, setupValues: valuesOf, buyReactions: req.query.reactions === 'buy', optimal: req.query.optimal === '1', usable: holdings.blueprints, everything: blueprints,
      reserve: (left) => { inventions = planInventions(data, calculatorIn, calculatorWith, queuedInventions(db, req.user.id), { ...left, setupValues: valuesOf, places, blueprints: holdings.blueprints, copying }); } });
    return { planned, inventions, places, calculator: calculatorIn({}) };
  }

  /**
   * Runs a change to either queue. More to buy than when someone ticked that step would stay off the shopping list, so the tick
   * comes off. Returns the names of the jobs that happened to.
   */
  function untickBought(req, change, asked = null, bases = null) {
    if (![...queuedJobs(db, req.user.id), ...queuedInventions(db, req.user.id)].some((j) => j.done.includes('buy'))) { change(); return []; }
    asked ??= context(req);
    bases ??= placesFor(req, asked);
    const before = planFor(req, asked, bases);
    change();
    const after = planFor(req, asked, bases), untick = { step: 'buy', isDone: false };
    const builds = needMore(before.planned, after.planned), inventions = needMore(before.inventions, after.inventions);
    for (const j of builds) changeJob(db, req.user.id, j.id, new Map(), untick);
    for (const j of inventions) changeInvention(db, asked.data, req.user.id, j.id, new Map(), untick);
    return [...builds, ...inventions].map((j) => asked.data.types.get(j.build.typeId).name);
  }

  /** The industry setup with the structure, rig and tax of the place a job's ore is reprocessed at: one that has this place, or else the job's own */
  function refinedIn(settings, job) {
    const own = setupOf(settings, job.setup), at = job.refineLocation;
    return at === null ? own : [own, ...settings.setups].find((s) => s.orePlace && plain(s.orePlace) === plain(at)) ?? own;
  }

  /** Gives what puts compressed ore on a shopping list: (the jobs that may use it, the list of all jobs) -> { shopping, ore }. Each job's ore is reprocessed at its own place. */
  function oreFor(req, { data, prices: jita, settings }, { supply: forSale }, calculator) {
    const { supply } = calculator;
    const characters = accounts.userCharacters(req.user.id);
    /** What is for sale where materials come from. Hauling ore from Jita as well isn't what someone means who buys somewhere else. */
    const steps = (typeId) => {
      const { each, atJita } = supply(typeId);
      if (each === null || atJita) return [];
      return settings.materialPrice === 'sell' ? forSale.steps(typeId) ?? [] : [{ price: each, units: Infinity }];
    };
    return (jobs, shopping) => withOreAt([...Map.groupBy(jobs, (j) => refinedIn(settings, j).id)].map(([setup, theirs]) => {
      const there = { ...settings, ...setupValues(settings, setup) }, refiner = bestRefiner(data, there, characters);
      return { forOre: shoppingList(theirs, calculator), instead: (list, others) => oreInstead(data, there, refiner, list, onTopOf(others, { steps, supply }), jita.adjusted) };
    }), shopping, supply);
  }

  /** Gives the places jobs start with in an industry setup, the default one without an id */
  const placesFromSettings = (req, data, places) => {
    const settings = settingsOf(req.user, data.systems), known = new Map();
    return (id) => {
      const setup = setupOf(settings, id);
      if (!known.has(setup.id)) known.set(setup.id, defaultPlaces(data, setup, places));
      return known.get(setup.id);
    };
  };
  /** The id of a setup that is still in someone's settings */
  function setupAsked(settings, id) {
    if (!settings.setups.some((s) => s.id === id)) throw new HttpError(400, 'This industry setup is no longer in your settings.');
    return id;
  }
  const setupNames = (settings) => settings.setups.map(({ id, name }) => ({ id, name }));

  /** What counts at Jita prices, all of it or a part, anywhere on a queue's page */
  const atJita = (jobs, shopping) => [...new Set([...shopping, ...jobs.flatMap((j) => [...j.buying, ...j.parts ?? []])].filter((b) => b.atJita > 0).map((b) => b.typeId))];

  /** When the ticked steps of the jobs in both queues are done: gives [{ step, name, state, endsAt, runs, of }] for one of these jobs */
  function finishesOf(req, data, planned, inventions) {
    const asks = new Map([...planned.map((j) => [j, buildAsks(data, j)]), ...inventions.map((j) => [j, inventionAsks(j)])]), all = [...asks.values()].flat();
    // Of everyone whose jobs this person can see, whatever is picked at the top
    const owners = visibleOwners(req.user.id), now = Date.now(), ticks = all.map((a) => a.tickedAt).filter(Boolean);
    const found = !all.length ? new Map() : findStepJobs(all, [...jobRows(db, data, owners, now), ...(ticks.length ? deliveredJobs(db, owners, Math.min(...ticks)) : [])], now);
    return (job) => asks.get(job).filter((a) => found.has(a)).map((a) => ({ step: a.step, name: a.name, ...found.get(a) }));
  }

  api.get('/queue', async (req, res) => {
    const asked = context(req);
    const { data, settings } = asked, bases = placesFor(req, asked);
    const fillIn = placesToFill(db, data, req.user.id, placesFromSettings(req, data, buildPlaces(req, data).places));
    const unticked = fillIn ? untickBought(req, fillIn, asked, bases) : [];
    const { station, prices, picked } = bases;
    const { planned, inventions, places, calculator } = planFor(req, asked, bases);
    const sales = !planned.length ? null : station === JITA ? await salesFor(asked, 30) : await hubSales(asked, station, prices, hubPeriodsFor(req, station).period);
    const checks = stepChecks(data, [...planned, ...inventions], stacksOf(db, ownersFor(req), materialsOf(planned))), withChecks = (steps) => steps.map((s) => ({ ...s, check: checks.get(s) ?? null }));
    const mix = oreFor(req, asked, bases, calculator), usesOre = (j) => j.useOre && !j.finished && !j.done.includes('buy');
    const finishes = finishesOf(req, data, planned, inventions);
    const jobs = planned.map((plan) => {
      const { result, ...job } = plan;
      // For this job by itself. Once its materials are bought, it keeps what ore saved then.
      const own = usesOre(job) ? mix([job], shoppingList([job], calculator)) : null, setup = setupOf(settings, job.setup);
      if (own) job.oreSaved = own.ore?.ores.length ? own.ore.saved : 0;
      if (job.total !== null) job.total -= job.oreSaved;
      const buildCost = job.total === null ? null : job.total / result.units;
      const { name, jita, estimate, usualPrice, profit, margin, dailyVolume } = saleFigures(data,
        { ...result, buildCost, ...calculator.profitAt(result.jita, buildCost) }, calculator, sales);
      return { ...job, finishes: finishes(plan), setup: setup.id, withOre: own, final: checks.get(job.build) ?? null, makes: withChecks(job.makes), moves: withChecks(job.moves), typeId: result.productId, name, units: result.units, buildCost, jita, estimate, usualPrice, profit, margin, dailyVolume };
    });
    const shopping = shoppingList(jobs, calculator);
    // Without any job that uses ore, this only tells what it would save.
    const forOre = jobs.filter(usesOre), mixed = mix(forOre.length ? forOre : jobs, shopping);
    await sendPacked(req, res, { ...picked, borrowed: atJita(jobs, shopping), unticked, jobs, shopping: forOre.length ? mixed.shopping : shopping, ore: mixed.ore, oreUsed: forOre.length > 0, setups: setupNames(settings), places: Object.fromEntries(places), facilities: calculator.facilities });
  });

  api.post('/queue', (req, res) => {
    const data = staticData();
    const { blueprintId, best } = req.body ?? {};
    const { places, blueprints } = buildPlaces(req, data);
    res.json(changeQueue(() => addToQueue(db, data, req.user.id, blueprints, { blueprintId,
      itemId: best ? bestToQueue(db, req.user.id, readOwned(db, ownersFor(req)).blueprints, blueprintId, best) : req.body?.itemId }, { settings: settingsOf(req.user, data.systems), places, defaults: placesFromSettings(req, data, places)(), now: Date.now() })));
  });

  /** What ore saves a job right now, to keep once its materials are ticked as bought. From then on it has them, so it can't be worked out any more. */
  function oreSavedOn(req, id) {
    const asked = context(req), bases = placesFor(req, asked), { planned, calculator } = planFor(req, asked, bases), job = planned.find((j) => j.id === id);
    if (!job?.useOre) return null;
    if (job.done.includes('buy')) return job.oreSaved;
    const { ore } = oreFor(req, asked, bases, calculator)([job], shoppingList([job], calculator));
    return ore?.ores.length ? ore.saved : null;
  }

  api.put('/queue', (req, res) => {
    const { useOre } = req.body ?? {};
    if (typeof useOre !== 'boolean') throw new HttpError(400, 'That isn’t something to change for the whole queue.');
    useOreInAll(db, req.user.id, useOre);
    res.json({ ok: true });
  });

  api.put('/queue/:id', (req, res) => {
    const { oreSaved, setup, ...what } = req.body ?? {}, id = Number(req.params.id), data = staticData(), { places, blueprints } = buildPlaces(req, data);
    if (setup !== undefined) {
      const asked = setupAsked(settingsOf(req.user, data.systems), setup), printAt = (itemId) => places.get(blueprints.find((b) => b.item_id === itemId)?.location);
      const move = () => changeQueue(() => changeJobSetup(db, data, req.user.id, id, asked, placesFromSettings(req, data, places)(asked), printAt));
      return res.json({ ok: true, unticked: untickBought(req, move) });
    }
    if (what.step === 'buy' && what.isDone) what.oreSaved = oreSavedOn(req, id);
    const change = () => changeQueue(() => changeJob(db, req.user.id, id, places, what));
    const matters = ['runs', 'part', 'location', 'reactLocation', 'inventLocation', 'useStock'].some((key) => what[key] !== undefined);
    res.json({ ok: true, unticked: matters ? untickBought(req, change) : (change(), []) });
  });

  api.delete('/queue/:id', (req, res) => {
    removeJob(db, req.user.id, Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Invention queue ----

  api.get('/invention-queue', async (req, res) => {
    const asked = context(req);
    const { data, settings, holdings: { blueprints } } = asked, bases = placesFor(req, asked);
    const fillIn = inventionPlacesToFill(db, req.user.id, placesFromSettings(req, data, buildPlaces(req, data).places));
    const unticked = fillIn ? untickBought(req, fillIn, asked, bases) : [];
    const { station, prices, picked } = bases;
    const { planned, inventions, places, calculator } = planFor(req, asked, bases);
    const sales = !inventions.length ? null : station === JITA ? await salesFor(asked, 30) : await hubSales(asked, station, prices, hubPeriodsFor(req, station).period);
    const checks = stepChecks(data, [...inventions, ...planned], stacksOf(db, ownersFor(req), materialsOf(inventions)));
    const queued = new Set(queuedJobs(db, req.user.id).map((j) => j.item_id));
    const finishes = finishesOf(req, data, planned, inventions);
    const jobs = inventions.map((plan) => {
      const { result, build, makes, moves, reactAt, reactsAt, ...job } = plan;
      const { jita, estimate, usualPrice, profit, margin, dailyVolume } = saleFigures(data,
        { ...result, buildCost: job.buildCost, ...calculator.profitAt(result.jita, job.buildCost) }, calculator, sales);
      return { ...job, finishes: finishes(plan), setup: setupOf(settings, job.setup).id, final: withCopies(plan, checks.get(build) ?? null, inventions, blueprints), readyToMove: readyToMove(plan, blueprints), copiesThere: copiesThere(plan, blueprints), jita, estimate, usualPrice, profit, margin, dailyVolume,
        // A build job for the same blueprint has inventing it as its first step, with a shopping list of its own.
        alsoBuilt: planned.some((j) => !j.finished && !j.done.includes('blueprint') && j.blueprintId === job.blueprintId && j.blueprint?.source === 'invention'),
        // One of the copies this job may have made, to build with
        copyId: job.finished ? blueprints.find((b) => b.type_id === job.blueprintId && b.runs !== -1 && !queued.has(b.item_id))?.item_id ?? null : null };
    });
    const shopping = shoppingList(jobs, calculator);
    await sendPacked(req, res, { ...picked, borrowed: atJita(jobs, shopping), unticked, jobs, shopping, setups: setupNames(settings), places: Object.fromEntries(places), facilities: calculator.facilities,
      inventionSkill: settings.inventionSkill, inventor: settings.inventor ?? null });
  });

  api.post('/invention-queue', (req, res) => {
    const data = staticData(), { blueprintId, sourceId, itemId } = req.body ?? {};
    const { places } = buildPlaces(req, data);
    res.json(changeQueue(() => addInvention(db, data, req.user.id, readOwned(db, visibleOwners(req.user.id)), { blueprintId, sourceId, itemId },
      { places, defaults: placesFromSettings(req, data, places)(), setup: settingsOf(req.user, data.systems).defaultSetup, now: Date.now() })));
  });

  api.put('/invention-queue/:id', (req, res) => {
    const data = staticData(), { setup, ...what } = req.body ?? {}, { places, blueprints } = buildPlaces(req, data);
    if (setup !== undefined) {
      const asked = setupAsked(settingsOf(req.user, data.systems), setup), originalAt = (typeId) => places.get(blueprints.find((b) => b.type_id === typeId && b.runs === -1)?.location);
      const move = () => changeQueue(() => changeInventionSetup(db, req.user.id, Number(req.params.id), asked, placesFromSettings(req, data, places)(asked), originalAt));
      return res.json({ ok: true, unticked: untickBought(req, move) });
    }
    const change = () => changeQueue(() => changeInvention(db, data, req.user.id, Number(req.params.id), places, what));
    const matters = ['runs', 'decryptor', 'sourceId', 'location', 'copyLocation', 'useStock'].some((key) => what[key] !== undefined);
    res.json({ ok: true, unticked: matters ? untickBought(req, change) : (change(), []) });
  });

  api.delete('/invention-queue/:id', (req, res) => {
    removeInvention(db, req.user.id, Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Wish List ----

  /** Runs a change to the Wish List, and passes on why it can't be made. */
  const changeWishes = (change) => {
    try { return change(); } catch (err) { throw err instanceof WishError ? new HttpError(400, err.message) : err; }
  };

  api.get('/wishlist', (req, res) => {
    const { data, prices, holdings, calculator } = context(req);
    const nameOf = db.prepare('SELECT name FROM locations WHERE id = ?');
    const rows = wishRows(data, calculator, prices.averages, holdings, wishes(db, req.user.id));
    res.json({ rows: rows.map((r) => ({ ...r, places: r.places.map(({ location, ...p }) => ({ ...p, name: placeName(data, location, nameOf.get(location)?.name) })) })) });
  });

  api.post('/wishlist', (req, res) => {
    res.json(changeWishes(() => addWish(db, staticData(), req.user.id, req.body?.typeId, Date.now())));
  });

  api.put('/wishlist/:typeId', (req, res) => {
    changeWishes(() => changeWish(db, req.user.id, Number(req.params.typeId), req.body?.quantity));
    res.json({ ok: true });
  });

  api.delete('/wishlist', (req, res) => {
    clearWishes(db, req.user.id);
    res.json({ ok: true });
  });

  api.delete('/wishlist/:typeId', (req, res) => {
    removeWish(db, req.user.id, Number(req.params.typeId));
    res.json({ ok: true });
  });

  // ---- Bookmarks ----

  api.get('/bookmarks', async (req, res) => {
    await sendPacked(req, res, { rows: await pricedRows(req, bookmarkRows(db, staticData(), req.user.id), JITA) });
  });

  api.post('/bookmarks', (req, res) => {
    try { res.json(addBookmark(db, staticData(), req.user.id, req.body?.typeId, Date.now())); } catch (err) { throw err instanceof BookmarkError ? new HttpError(400, err.message) : err; }
  });

  api.delete('/bookmarks/:typeId', (req, res) => {
    removeBookmark(db, req.user.id, Number(req.params.typeId));
    res.json({ ok: true });
  });

  /**
   * The skills someone needs to invent a blueprint, with the levels of the character they trade with. level is null while
   * those aren't known. Null for blueprints that aren't invented.
   */
  function skillsToInvent(req, data, blueprintId, sourceId) {
    const ways = data.inventions.get(blueprintId) ?? [];
    const { skills } = ways.find((w) => w.sourceId === sourceId) ?? ways[0] ?? {};
    if (!skills?.length) return null;
    const character = tradingCharacter(req);
    const levels = character?.skill_levels ? JSON.parse(character.skill_levels) : null;
    return { character: character?.name ?? null, known: Boolean(levels),
      skills: skills.map(({ id, name, level: needed, perLevel }) => ({ typeId: id, name, needed, level: levels && (levels[id] ?? 0), perLevel })) };
  }

  /** Adds to items and blueprints what someone has of them, and their prices at a station. */
  async function pricedRows(req, rows, station) {
    const now = Date.now(), jita = market();
    const prices = station === JITA ? jita.prices : hubPrices(db, station.id);
    const held = ownedUnits(db, visibleOwners(req.user.id), rows);
    const usualPrices = station === JITA ? overpriced(db, [...held.keys()], now, prices) : await hubTrades.overpriced(station.regionId, prices);
    // Jita's are those next to the name on an item's page. The app has no older prices of the other stations, only of sales in their regions.
    const regional = station === JITA ? null : hubTrades.changes(station.regionId, rows.map((r) => r.typeId), RESEARCH_PERIODS);
    return rows.map((r) => {
      const { sell = null, buy = null } = prices.get(r.typeId) ?? {};
      return { ...r, sell, buy, average: jita.averages.get(r.typeId) ?? null, held: held.get(r.typeId) ?? 0, usualPrice: usualPrices.get(r.typeId) ?? null,
        changes: regional ? regional.get(r.typeId) : jitaChanges(db, r.typeId, RESEARCH_PERIODS, sell, now) };
    });
  }

  /** Items and blueprints by name with what someone has of them, for the Market Research page. Prices are those at the station they picked. */
  api.get('/search', async (req, res) => {
    const { rows, total } = searchItems(staticData(), String(req.query.q ?? ''));
    const station = stationOf(req);
    await sendPacked(req, res, { total, shortest: SHORTEST_SEARCH, station: station.id, rows: await pricedRows(req, rows, station) });
  });

  api.get('/items/:typeId', async (req, res) => {
    const asked = context(req);
    const { data, holdings } = asked;
    const { station, prices, fees, picked, calculatorWith } = placesFor(req, asked);
    const calculator = calculatorWith({});
    const typeId = Number(req.params.typeId);
    const recipe = data.recipeByProduct.get(typeId);
    if (!recipe && !isListed(data.types.get(typeId))) throw new HttpError(404, 'There is no page for this item.');
    const result = recipe && calculator.evaluate(recipe);
    const stock = new Map();
    for (const a of holdings.assets) stock.set(a.type_id, (stock.get(a.type_id) ?? 0) + a.quantity);
    const name = (id) => data.types.get(id)?.name ?? `Type ${id}`;
    const onMarket = Boolean(data.types.get(typeId)?.marketGroupId);
    const changes = jitaChanges(db, typeId, HEADLINE_PERIODS, asked.prices.prices.get(typeId)?.sell, Date.now());
    const { buy = null, sell = null } = withNearBuys(db, station.id, prices).get(typeId) ?? {};
    // As in the Margin Finder. The margin is missing when either kind of order is.
    const trade = { buy, sell, ...(buy && sell && tradeMargin({ buy, sell }, fees)) };
    // The page has a history of its own for Jita.
    const shared = { ...picked, name: name(typeId), onMarket, changes, trade, held: stock.get(typeId) ?? 0, sales: station === JITA ? null : await regionSales(req, station, typeId) };
    if (!result || result.blueprint.source === 'none') {
      return res.json({ kind: null, ...shared, ...calculator.jitaPrice(typeId) });
    }
    const mine = usableBlueprints(req);
    const toBuy = blueprintToBuy(data, typeId, mine, market().unsold);
    const volumes = result.materials.map((m) => data.types.get(m.typeId)?.volume ?? null);
    res.json({
      ...result, ...shared, ...Object.fromEntries(['borrowed', 'short'].map((key) => [key, result[key].map((id) => ({ typeId: id, name: name(id) }))])),
      facility: calculator.facilities[result.kind],
      materialVolume: volumes.includes(null) ? null : result.materials.reduce((sum, m, i) => sum + m.quantity * volumes[i], 0),
      blueprints: placedPrints(req, data, holdings.blueprints, typeId),
      buyBlueprint: toBuy && { typeId: toBuy.typeId, name: name(toBuy.typeId), invent: toBuy.invent },
      copies: blueprintCopies(data, recipe.blueprintId, mine),
      canInvent: data.inventions.has(recipe.blueprintId),
      inventionSkills: skillsToInvent(req, data, recipe.blueprintId, result.blueprint.sourceId),
      materials: result.materials.map((m) => ({ ...m, name: name(m.typeId), held: stock.get(m.typeId) ?? 0 })),
    });
  });

  /** Shows an item's market window in the game, on the screen of one of this person's characters. orderId: the order they may change there */
  api.post('/items/:typeId/open-market', async (req, res) => {
    const type = staticData().types.get(Number(req.params.typeId));
    if (!type?.marketGroupId) throw new HttpError(404, 'This item isn’t on the market.');
    const character = accounts.userCharacters(req.user.id).find((c) => c.id === req.body?.characterId);
    if (!character) throw new HttpError(403, 'That isn’t one of your characters.');
    if (config.demo) throw new HttpError(400, 'Sample pilots aren’t in the game, so there is no window to open.');
    const signInAgain = `Sign in with ${character.name} again, so the app can open windows in the game.`;
    if (!accounts.canOpenWindows(character)) throw new HttpError(409, signInAgain);
    try {
      const token = await accounts.accessToken(character.id);
      await esi.request(`/ui/openwindow/marketdetails?type_id=${Number(req.params.typeId)}`, { method: 'POST', token, once: true });
    } catch (err) {
      console.error(`Opening the market window failed for character ${character.id}: ${err.message}`);
      if (err instanceof LoginExpiredError || [401, 403].includes(err.status)) throw new HttpError(409, signInAgain);
      throw new HttpError(503, `EVE didn’t open the window. Check that ${character.name} is logged in to the game, then try again.`);
    }
    if (Number.isInteger(req.body.orderId)) orderOpened(db, req.body.orderId, visibleOwners(req.user.id));
    res.json({ ok: true });
  });

  api.get('/items/:typeId/latest-sales', (req, res) => {
    res.json({ sales: latestSales(db, stationOf(req), Number(req.params.typeId), Date.now()) });
  });

  api.get('/items/:typeId/top-orders', async (req, res) => {
    const typeId = Number(req.params.typeId);
    const station = stationOf(req);
    if (!staticData().types.get(typeId)?.marketGroupId) throw new HttpError(404, 'This item isn’t on the market.');
    try {
      res.json(await topOrders(db, esi, typeId, station));
    } catch (err) {
      console.error(`Orders failed for type ${typeId}: ${err.message}`);
      throw new HttpError(503, 'EVE’s market isn’t available right now. Try again in a few minutes.');
    }
  });

  api.get('/items/:typeId/blueprint-offers', async (req, res) => {
    const data = staticData();
    const toBuy = blueprintToBuy(data, Number(req.params.typeId), usableBlueprints(req), market().unsold);
    if (!toBuy) throw new HttpError(404, 'There is no blueprint to buy for this item.');
    try {
      res.json(byDistance(data, await blueprintOffers(toBuy.typeId)));
    } catch (err) {
      console.error(`Blueprint offers failed for type ${toBuy.typeId}: ${err.message}`);
      throw new HttpError(503, 'EVE’s market isn’t available right now. Try again in a few minutes.');
    }
  });

  api.get('/history/:typeId', async (req, res) => {
    const typeId = Number(req.params.typeId);
    const { types, recipeByProduct } = staticData();
    if (!recipeByProduct.has(typeId) && !isListed(types.get(typeId))) throw new HttpError(404, 'There is no page for this item.');
    try {
      const station = stationOf(req);
      const region = station === JITA ? await history.item(typeId) : regionItem(db, station, typeId, Date.now());
      const filling = config.historyDays ? Math.min(PRICE_DAYS, config.jitaKeepDays) : 0;
      // The demo reads the orders only once, so it never gets to an estimate.
      const nextSalesAt = config.demo ? null : nextEstimateAt(db, station, Date.now(), Boolean(gaps));
      res.json({ ...region, station: { ...stationItem(db, station, typeId, Date.now(), filling), nextSalesAt, fillingSales: Boolean(gaps?.pending().length) } });
    } catch (err) {
      console.error(`Market history failed for type ${typeId}: ${err.message}`);
      throw new HttpError(503, 'EVE’s market history isn’t available right now. Try again in a few minutes.');
    }
  });

  function systemNamed(typed) {
    const system = [...staticData().systems.values()].find((s) => s.name.toLowerCase() === typed.toLowerCase());
    if (!system) throw new HttpError(400, `There is no system called “${typed}”.`);
    return system;
  }

  api.get('/courier', (req, res) => res.json({ ready: courier.ready }));

  api.post('/courier', async (req, res) => {
    const { types } = staticData();
    const typed = (key) => String(req.body?.[key] ?? '').trim();
    if (!courier.ready) throw new HttpError(400, 'This server has no Janice API key yet.');
    if (!typed('items')) throw new HttpError(400, 'Paste the items to ship first.');
    if (!typed('from') || !typed('to')) throw new HttpError(400, 'Fill in the pickup and the drop-off system.');
    const from = systemNamed(typed('from')).name, to = systemNamed(typed('to')).name;
    // What a service answers is worth showing, and none of these is this server's own fault.
    const explain = (err) => { throw err instanceof CourierError ? new HttpError(503, err.message) : err; };
    const cargo = await courier.appraise(typed('items'), types).catch(explain);
    if (!cargo.items.length) throw new HttpError(400, 'Janice didn’t recognize any of these items.');
    let quote = null, quoteError = null;
    try { quote = await courier.quote({ from, to, ...cargo }); } catch (err) {
      if (!(err instanceof CourierError)) throw err;
      quoteError = err.message; // the volume and collateral are still useful
    }
    res.json({ from, to, ...cargo, quote, quoteError });
  });

  api.get('/settings', (req, res) => {
    const data = staticData(), { systems } = data;
    const settings = settingsOf(req.user, systems), { places } = buildPlaces(req, data);
    res.json({
      ...settings,
      setups: settings.setups.map((setup) => setupForPage(data, setup, places)),
      places: [...new Set(places.values())].sort((a, b) => a.localeCompare(b)),
      tradeCharacter: defaultCharacter(req),
      // Helps to recognize a hangar, also when its name isn't known
      hangarCounts: Object.fromEntries(hangarCounts(db, corporationOwners(req.user.id))),
    });
  });

  const SYSTEMS_TYPED = ['build', 'reaction', 'science'], PLACES_TYPED = ['buildPlace', 'reactPlace', 'inventPlace', 'copyPlace', 'orePlace'];
  /** An industry setup with the names of its systems, and what jobs get while it has no place filled in */
  const setupForPage = (data, setup, places) => ({ ...setup, ...Object.fromEntries(SYSTEMS_TYPED.map((kind) => [`${kind}System`, data.systems.get(setup[`${kind}SystemId`])?.name])),
    onlyPlaces: defaultPlaces(data, { ...setup, buildPlace: '', reactPlace: '', inventPlace: '', copyPlace: '' }, places) });

  /** Turns the names of systems and places someone typed into the ids and full names to save */
  function readTyped(input, places) {
    const out = { ...input };
    for (const kind of SYSTEMS_TYPED) {
      const typed = String(out[`${kind}System`] ?? '').trim();
      if (typed) out[`${kind}SystemId`] = systemNamed(typed).id;
    }
    for (const key of PLACES_TYPED) if (out[key] !== undefined) out[key] = changeQueue(() => placeNamed(out[key], places)) ?? '';
    return out;
  }

  api.put('/settings', (req, res) => {
    const data = staticData(), { systems } = data, { places } = buildPlaces(req, data), before = settingsOf(req.user, systems);
    const input = readTyped(req.body ?? {}, places);
    if (Array.isArray(input.setups)) {
      // The page numbers new setups below 0. They get a number that no setup has or had until now, so no job is taken for one of theirs.
      let last = Math.max(...before.setups.map((s) => s.id));
      input.setups = input.setups.map((setup) => {
        const id = before.setups.some((s) => s.id === setup?.id) ? setup.id : ++last;
        if (setup?.id === req.body.defaultSetup) input.defaultSetup = id;
        try { return { ...readTyped(setup ?? {}, places), id }; } catch (err) {
          throw err instanceof HttpError ? new HttpError(err.status, `In the industry setup “${setup?.name}”: ${err.message}`) : err;
        }
      });
    }
    let settings;
    try { settings = readSettings(input, systems); } catch (err) { throw new HttpError(400, err.message); }
    if (settings.tradeCharacter !== 'none' && !accounts.userCharacters(req.user.id).some((c) => String(c.id) === settings.tradeCharacter)) {
      throw new HttpError(400, 'That isn’t one of your characters.');
    }
    transaction(db, () => {
      db.prepare('UPDATE users SET settings = ? WHERE id = ?').run(JSON.stringify(settings), req.user.id);
      const ids = settings.setups.map((s) => s.id);
      for (const table of ['build_queue', 'invention_queue']) {
        // Jobs from before there were setups stay with the one that was the default until now, and those of a removed one go to the new default.
        db.prepare(`UPDATE ${table} SET setup = ? WHERE user_id = ? AND setup IS NULL`).run(before.defaultSetup, req.user.id);
        db.prepare(`UPDATE ${table} SET setup = ? WHERE user_id = ? AND setup NOT IN (${ids.map(() => '?').join(', ')})`).run(settings.defaultSetup, req.user.id, ...ids);
      }
    });
    res.json({ ok: true, setups: settings.setups.map((setup) => setupForPage(data, setup, places)), defaultSetup: settings.defaultSetup });
  });

  api.get('/systems', (req, res) => {
    const q = String(req.query.q ?? '').toLowerCase();
    if (q.length < 2) return res.json([]);
    res.json([...staticData().systems.values()]
      .filter((s) => s.name.toLowerCase().startsWith(q)).slice(0, 12).map((s) => s.name));
  });

  api.post('/sync', async (req, res) => {
    if (!config.demo) await readAll(req.user.id);
    res.json({ ok: true });
  });

  api.put('/corporations/:id/viewers/:characterId', (req, res) => {
    const corporationId = Number(req.params.id);
    if (!accounts.isDirector(req.user.id, corporationId)) throw new HttpError(403, 'Only a director can change this.');
    accounts.setViewer(corporationId, Number(req.params.characterId), req.body?.approved === true);
    res.json({ ok: true });
  });

  api.delete('/characters/:id', (req, res) => {
    if (config.demo) throw new HttpError(400, 'Not available with sample data.');
    accounts.removeCharacter(req.user.id, Number(req.params.id));
    res.json({ ok: true });
  });

  api.post('/logout', (req, res) => {
    accounts.endSession(cookie(req, SESSION_COOKIE));
    res.clearCookie(SESSION_COOKIE, cookieOptions).json({ ok: true });
  });

  app.use((err, req, res, next) => {
    const status = err.status >= 400 && err.status < 500 || err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (res.headersSent) return next(err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : err.message });
  });

  return app;
}
