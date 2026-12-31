import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Downloaded market data older than this is deleted, unless the settings ask for more: five years.
export const KEEP_DAYS = 1825;

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const minutes = (value, fallback, min) => {
  const n = Number(value);
  return (Number.isFinite(n) && n > 0 ? Math.max(n, min) : fallback) * 60_000;
};

export function loadConfig({ demo = false } = {}) {
  const envFile = path.join(ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const env = process.env;

  const port = Number(env.PORT) || 3000;
  const config = {
    demo,
    port,
    baseUrl: (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
    clientId: env.EVE_CLIENT_ID || '',
    clientSecret: env.EVE_CLIENT_SECRET || '',
    appSecret: env.APP_SECRET || '',
    contact: env.ESI_CONTACT || '',
    janiceKey: (env.JANICE_API_KEY || '').trim(),
    allowedCorporations: (env.ALLOWED_CORPORATION_IDS || '')
      .split(',').map((s) => Number(s.trim())).filter(Boolean),
    // Orders are cached for 5 minutes and assets for an hour on EVE's side, so
    // polling faster than that would only repeat the same answer.
    marketRefreshMs: minutes(env.MARKET_REFRESH_MINUTES, 30, 5),
    assetRefreshMs: minutes(env.ASSET_REFRESH_MINUTES, 60, 60),
    // How far back to fill in market history from EVE Ref's archives. 0 turns that off.
    historyDays: demo ? 0 : Math.min(Math.max(Number(env.HISTORY_DAYS ?? 1095) || 0, 0), 3650),
    // Loading reads a few weeks more than asked for, and those must not be deleted and read again every day.
    historyKeepDays: Math.max(KEEP_DAYS, (Number(env.HISTORY_DAYS) || 0) + 60),
    // How far back to fill in the sales in the regions of the other trade hubs. The same as for The Forge.
    hubDays: demo ? 14 : Math.min(Math.max(Number(env.HISTORY_DAYS ?? 1095) || 0, 0), 3650),
    // How many days of prices and estimated sales at the trade hubs to keep. The setting's name is from when that was Jita alone.
    jitaKeepDays: Math.max(Math.floor(Number(env.JITA_HISTORY_DAYS)) || 0, 0) || KEEP_DAYS,
    // How many past days of estimated sales at the trade hubs to have. Null, for those who don't load history, only fills in what was missed
    // since the app first ran.
    jitaFillDays: /^\d+$/.test(env.JITA_FILL_DAYS?.trim() ?? '') ? Number(env.JITA_FILL_DAYS)
      : Number(env.HISTORY_DAYS ?? 1095) > 0 ? 365 : null,
    dbFile: path.join(ROOT, 'data', demo ? 'demo.sqlite' : 'app.sqlite'),
  };

  if (!demo) {
    const missing = [
      ['EVE_CLIENT_ID', config.clientId],
      ['EVE_CLIENT_SECRET', config.clientSecret],
      ['APP_SECRET', config.appSecret],
    ].filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) {
      throw new Error(
        `Missing settings in .env: ${missing.join(', ')}.\n` +
        'See the README for setup, or run "npm run demo" to try the app without an EVE login.',
      );
    }
    if (config.appSecret.length < 32) throw new Error('APP_SECRET must be at least 32 characters.');
  }
  return config;
}
