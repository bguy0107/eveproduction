import { loadConfig } from './config.js';
import { getMeta, openDb } from './db.js';
import { createVault } from './secrets.js';
import { createEsi } from './esi.js';
import { createSso } from './sso.js';
import { createAccounts } from './accounts.js';
import { createSync } from './sync.js';
import { createJobSync } from './jobs.js';
import { createContractSync } from './contracts.js';
import { createOrderSync } from './orders.js';
import { createWalletSync } from './wallets.js';
import { createPlanetSync } from './planets.js';
import { recordTotals } from './totals.js';
import { createNames } from './names.js';
import { ASSET_JOB, CONTRACT_JOB, createServer, INDUSTRY_JOB, ORDER_JOB, PLANET_JOB, PRICE_JOB, WALLET_JOB } from './server.js';
import { createCourier } from './courier.js';
import { createActivity } from './activity.js';
import { createSchedule } from './schedule.js';
import { JITA } from './stations.js';
import { createProgress } from './progress.js';
import { loadStaticData, updateStaticData } from './sde.js';
import { loadMarket, updateIndustryData, updateJitaPrices } from './market.js';
import { createBlueprintOffers, updateBlueprintSales } from './blueprint-sales.js';
import { namePlaces } from './blueprint-copies.js';
import { createArchiveReader, createHistory, importArchives, tradedTypes, typesToFollow } from './history.js';
import { createGapFiller } from './sales-gaps.js';
import { importPriceDays, PRICE_DAYS } from './station-history.js';
import { dropOldHistory, dropOldHubSales, dropOldStationDays } from './cleanup.js';
import { importHubSales, updateHubPrices } from './hubs.js';
import { createTrackers, saveSales } from './station-sales.js';
import { seedDemoAccount, seedSampleMarket, seedSampleOrders } from './demo.js';

const demo = process.argv.includes('--demo');

let config;
try {
  config = loadConfig({ demo });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const db = openDb(config.dbFile);
const esi = createEsi({ contact: config.contact });
const sso = createSso(config);
const accounts = createAccounts({
  db, sso, esi, vault: createVault(config.appSecret || 'demo'), allowedCorporations: config.allowedCorporations,
});
const progress = createProgress({ db });
const names = createNames({ db, esi });
const sync = createSync({ db, esi, accounts, names, progress, minIntervalMs: config.assetRefreshMs });
const jobs = createJobSync({ db, esi, accounts, names });
const contracts = createContractSync({ db, esi, accounts, names });
const orders = createOrderSync({ db, esi, accounts, names });
const wallets = createWalletSync({ db, esi, accounts });
const planets = createPlanetSync({ db, esi, accounts });
const history = createHistory({ db, esi });
const blueprintOffers = createBlueprintOffers({ db, esi, names });
const courier = createCourier(config);

let staticData = loadStaticData(db);
// On a first start, jobs that need the item list wait for this.
let staticDataReady;
const whenStaticDataReady = new Promise((resolve) => { staticDataReady = resolve; });
if (staticData.types.size) staticDataReady();

const schedule = createSchedule();
const { repeat } = schedule;

const refreshStaticData = async () => {
  await updateStaticData(db, { contact: config.contact, onStored: () => { staticData = loadStaticData(db); } });
  staticDataReady();
};
const refreshHistory = async () => {
  const count = await history.refresh(typesToFollow(db, staticData));
  if (count) console.log(`Market history updated for ${count} items.`);
};
// Orders are compared with the reading before, also when that was before a restart. It may be a little over two refreshes old.
const trackers = createTrackers(db, Math.max(2 * 3600_000, 2.5 * config.marketRefreshMs));
const sales = trackers.get(JITA.id);
const activity = createActivity();
// The demo reads the orders only once, so there is nothing to keep complete.
const gaps = demo || config.jitaFillDays === 0 ? null : createGapFiller({ db, contact: config.contact, dbFile: config.dbFile, idle: activity.idle,
  wanted: config.jitaFillDays === null ? null : Math.min(config.jitaFillDays, config.jitaKeepDays) });
const readJita = async () => {
  const reading = sales.start();
  const load = progress.start('prices');
  const startedAt = Date.now();
  let read = 0;
  try {
    const count = await updateJitaPrices(db, esi, (pages) => load.step(pages - ++read), reading.add);
    saveSales(db, JITA.id, reading.finish(), sales.last());
    progress.took('prices', Date.now() - startedAt);
    console.log(`Jita prices updated for ${count} items.`);
  } finally {
    load.end();
  }
};
let jitaRead = Promise.resolve();
const refreshPrices = () => (jitaRead = readJita());
/** Starts after Jita, which never waits for this. */
const refreshHubPrices = async () => {
  await jitaRead.catch(() => {});
  const count = await updateHubPrices(db, esi, { freshMs: config.marketRefreshMs / 2, trackers }); // after a failure, only the ones that failed
  if (count) console.log(`Prices updated for ${count} trade hubs besides Jita.`);
};

if (demo) {
  try {
    await Promise.all([refreshStaticData(), refreshPrices(), updateIndustryData(db, esi)]);
    db.prepare("DELETE FROM meta WHERE key = 'sample_market'").run();
  } catch (err) {
    if (!getMeta(db, 'prices_at')) {
      console.warn(`No live EVE data (${err.cause?.message ?? err.message}). Using made-up sample prices.`);
      seedSampleMarket(db);
      seedSampleOrders(db);
    }
  }
  staticData = loadStaticData(db);
  seedDemoAccount(db);
}

const server = createServer({ db, config, activity, gaps, esi, sso, accounts, sync, jobs, contracts, orders, wallets, planets, history, blueprintOffers, courier, schedule, progress, getStaticData: () => staticData })
  .listen(config.port, () => console.log(`Open ${config.baseUrl}${demo ? ' (sample data)' : ''}`));

// Docker sends SIGTERM to stop a container.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close();
    db.close();
    process.exit(0);
  });
}

if (!demo) {
  repeat('Static data update', 24 * 3600_000, refreshStaticData);
  repeat(PRICE_JOB, config.marketRefreshMs, refreshPrices);
  repeat('Trade hub price update', config.marketRefreshMs, refreshHubPrices);
  repeat('Industry cost update', 3600_000, () => updateIndustryData(db, esi));
  // Checks often, but each character or corporation is only read when it is due.
  repeat(ASSET_JOB, 5 * 60_000, () => sync.syncDue());
  // EVE's own answers change at most every 5 minutes, but neither of these needs to be that fresh.
  repeat(INDUSTRY_JOB, 20 * 60_000, () => jobs.sync());
  repeat(CONTRACT_JOB, 15 * 60_000, () => contracts.sync());
  // Each round only asks EVE about the items it may have something newer for. Every item runs out at its own moment, so
  // shorter rounds would make the page change all the time.
  repeat(ORDER_JOB, 60_000, () => orders.sync());
  repeat(WALLET_JOB, 3600_000, () => wallets.sync());
  repeat(PLANET_JOB, 15 * 60_000, () => planets.sync());
  // Looks often, so a total that couldn't be noted is as soon as it can. Each is only noted once an hour.
  repeat('Dashboard history', 5 * 60_000, async () => {
    await whenStaticDataReady;
    recordTotals(db, staticData, loadMarket(db), { maxPriceAgeMs: Math.max(3 * 3600_000, 2 * config.marketRefreshMs) });
  });
}
if (!getMeta(db, 'sample_market')) {
  repeat('Blueprint sales check', 3600_000, async () => {
    await whenStaticDataReady;
    // Most are for sale in Jita, so knowing those first saves asking about each one.
    if (!getMeta(db, 'prices_at')) throw new Error('waiting for Jita prices');
    const count = await updateBlueprintSales(db, esi, staticData);
    if (count) console.log(`Checked which of ${count} blueprints are for sale.`);
  });
}
// Unpacking files is heavy work, so on a small server these loads take turns.
let turn = Promise.resolve();
const takeTurns = (job) => (turn = turn.catch(() => {}).then(job));
if (!getMeta(db, 'sample_market')) {
  repeat('Blueprint copies update', 3600_000, () => takeTurns(async () => {
    const reader = createArchiveReader(config);
    try {
      console.log(`Found ${await reader.readCopies()} public contracts with blueprint copies.`);
    } finally {
      await reader.close();
    }
    await namePlaces(db, names);
  }));
}
if (config.hubDays > 0 && !getMeta(db, 'sample_market')) {
  repeat('Trade hub sales history', 6 * 3600_000, async () => {
    await whenStaticDataReady;
    await takeTurns(async () => {
      const load = progress.start('hubs');
      try {
        const count = await importHubSales(db, { typeIds: tradedTypes(staticData), wanted: config.hubDays, contact: config.contact, dbFile: config.dbFile, onDay: load.step });
        if (count) console.log(`Sales history of the trade hubs is up to date, ${count} days read.`);
      } finally {
        load.end();
      }
    });
  });
}
if (demo && !getMeta(db, 'sample_market')) repeat('Trade hub price update', config.marketRefreshMs, refreshHubPrices);
if (config.historyDays) {
  repeat('Trade hub price history', 6 * 3600_000, async () => {
    await whenStaticDataReady;
    await takeTurns(async () => {
      const load = progress.start('jita');
      try {
        const count = await importPriceDays(db, { typeIds: tradedTypes(staticData), wanted: Math.min(PRICE_DAYS, config.jitaKeepDays),
          contact: config.contact, dbFile: config.dbFile, onDay: load.step });
        if (count) console.log(`Price history of the trade hubs is up to date, ${count} days read.`);
      } finally {
        load.end();
      }
    });
  });
  repeat('Older market history', 6 * 3600_000, async () => {
    await whenStaticDataReady;
    await takeTurns(async () => {
      const load = progress.start('history');
      try {
        const count = await importArchives(db, { typeIds: tradedTypes(staticData), historyDays: config.historyDays,
          contact: config.contact, dbFile: config.dbFile, onDay: load.step });
        if (count) console.log(`Older market history is complete, ${count} days read.`);
      } finally {
        load.end();
      }
    });
  });
}
if (gaps) {
  repeat('Trade hub sales check', 3600_000, async () => {
    if (!gaps.pending().length) return;
    const load = progress.start('sales');
    try {
      const count = await gaps.run(load.step, takeTurns);
      if (count) console.log(`Filled in sales at the trade hubs for ${count} day${count > 1 ? 's' : ''}.`);
    } finally {
      load.end();
    }
  });
}
if (!demo) {
  repeat('Old market data cleanup', 24 * 3600_000, async () => {
    await dropOldStationDays(db, config.jitaKeepDays);
    await dropOldHistory(db, config.historyKeepDays);
    await dropOldHubSales(db, config.historyKeepDays);
  });
}
// Looks for new or outdated items often. Each one is only downloaded once a day.
if (!getMeta(db, 'sample_market')) repeat('Market history update', 5 * 60_000, refreshHistory);
