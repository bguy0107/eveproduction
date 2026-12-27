import { loadConfig } from './config.js';
import { getMeta, openDb } from './db.js';
import { createVault } from './secrets.js';
import { createEsi } from './esi.js';
import { createSso } from './sso.js';
import { createAccounts } from './accounts.js';
import { createSync } from './sync.js';
import { createServer } from './server.js';
import { loadStaticData, updateStaticData } from './sde.js';
import { updateIndustryData, updateJitaPrices } from './market.js';
import { updateBlueprintSales } from './blueprint-sales.js';
import { createHistory, importArchives, typesToFollow } from './history.js';
import { seedDemoAccount, seedSampleMarket } from './demo.js';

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
const sync = createSync({ db, esi, accounts, minIntervalMs: config.assetRefreshMs });
const history = createHistory({ db, esi });

let staticData = loadStaticData(db);
// On a first start, jobs that need the item list wait for this.
let staticDataReady;
const whenStaticDataReady = new Promise((resolve) => { staticDataReady = resolve; });
if (staticData.types.size) staticDataReady();

/** Runs a job now and then again after each interval, never overlapping itself. */
async function repeat(name, intervalMs, job, retryMs = 60_000) {
  let failed = false;
  try {
    await job();
  } catch (err) {
    failed = true;
    console.error(`${name} failed: ${err.message}`);
  }
  setTimeout(repeat, failed ? Math.min(retryMs, intervalMs) : intervalMs,
    name, intervalMs, job, failed ? retryMs * 2 : 60_000);
}

const refreshStaticData = async () => {
  if (await updateStaticData(db, config)) staticData = loadStaticData(db);
  staticDataReady();
};
const refreshHistory = async () => {
  const count = await history.refresh(typesToFollow(db, staticData));
  if (count) console.log(`Market history updated for ${count} items.`);
};
const refreshPrices = async () => {
  const count = await updateJitaPrices(db, esi);
  console.log(`Jita prices updated for ${count} items.`);
};

if (demo) {
  try {
    await Promise.all([refreshStaticData(), refreshPrices(), updateIndustryData(db, esi)]);
    db.prepare("DELETE FROM meta WHERE key = 'sample_market'").run();
  } catch (err) {
    if (!getMeta(db, 'prices_at')) {
      console.warn(`No live EVE data (${err.cause?.message ?? err.message}). Using made-up sample prices.`);
      seedSampleMarket(db);
    }
  }
  staticData = loadStaticData(db);
  seedDemoAccount(db);
}

const server = createServer({ db, config, sso, accounts, sync, history, getStaticData: () => staticData })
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
  repeat('Jita price update', config.marketRefreshMs, refreshPrices);
  repeat('Industry cost update', 3600_000, () => updateIndustryData(db, esi));
  // Checks often, but each character or corporation is only read when it is due.
  repeat('Asset sync', 5 * 60_000, () => sync.syncDue());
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
if (config.historyDays) {
  repeat('Older market history', 6 * 3600_000, async () => {
    await whenStaticDataReady;
    const typeIds = [...staticData.recipeByProduct.keys()];
    const count = await importArchives(db, { typeIds, historyDays: config.historyDays, contact: config.contact });
    if (count) console.log(`Older market history is complete, ${count} days read.`);
  });
}
// Looks for new or outdated items often. Each one is only downloaded once a day.
if (!getMeta(db, 'sample_market')) repeat('Market history update', 5 * 60_000, refreshHistory);
