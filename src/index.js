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

let staticData = loadStaticData(db);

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

const server = createServer({ db, config, sso, accounts, sync, getStaticData: () => staticData })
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
