import { createRemoteJWKSet, jwtVerify } from 'jose';
import { userAgent } from './esi.js';

const METADATA_URL = 'https://login.eveonline.com/.well-known/oauth-authorization-server';
const ISSUERS = ['https://login.eveonline.com', 'https://login.eveonline.com/', 'login.eveonline.com'];

export const PERSONAL_SCOPES = [
  'esi-assets.read_assets.v1',
  'esi-characters.read_blueprints.v1',
  'esi-universe.read_structures.v1',
];
export const CORPORATION_SCOPES = [
  'esi-assets.read_corporation_assets.v1',
  'esi-corporations.read_blueprints.v1',
  'esi-characters.read_corporation_roles.v1',
];

// Kept apart from the scopes above, because logins from before the app read jobs, contracts, market orders, wallets, hangar names, skills, standings or planets, or opened windows, don't have them.
export const CHARACTER_JOBS_SCOPE = 'esi-industry.read_character_jobs.v1';
export const CORPORATION_JOBS_SCOPE = 'esi-industry.read_corporation_jobs.v1';
export const CHARACTER_CONTRACTS_SCOPE = 'esi-contracts.read_character_contracts.v1';
export const CORPORATION_CONTRACTS_SCOPE = 'esi-contracts.read_corporation_contracts.v1';
export const CHARACTER_ORDERS_SCOPE = 'esi-markets.read_character_orders.v1';
export const CORPORATION_ORDERS_SCOPE = 'esi-markets.read_corporation_orders.v1';
export const CHARACTER_WALLET_SCOPE = 'esi-wallet.read_character_wallet.v1';
export const CORPORATION_WALLETS_SCOPE = 'esi-wallet.read_corporation_wallets.v1';
export const DIVISIONS_SCOPE = 'esi-corporations.read_divisions.v1'; // the names a corporation gave its hangars
export const CHARACTER_PLANETS_SCOPE = 'esi-planets.manage_planets.v1'; // EVE has none that only reads. The app never changes anything.
// Everything on the market of a player structure, which EVE only shows to characters who can use it
export const STRUCTURE_MARKETS_SCOPE = 'esi-markets.structure_markets.v1';
// Opens windows in the game client. The only thing the app can do in game.
export const OPEN_WINDOW_SCOPE = 'esi-ui.open_window.v1';

// Trade skills decide how many market orders someone can have, and with standings what trading costs them.
export const SKILLS_SCOPE = 'esi-skills.read_skills.v1';
export const STANDINGS_SCOPE = 'esi-characters.read_standings.v1';

/** What to ask for when someone signs in. */
export const loginScopes = (corporation) => [...PERSONAL_SCOPES, CHARACTER_JOBS_SCOPE, CHARACTER_CONTRACTS_SCOPE,
  CHARACTER_ORDERS_SCOPE, CHARACTER_WALLET_SCOPE, CHARACTER_PLANETS_SCOPE, STRUCTURE_MARKETS_SCOPE, OPEN_WINDOW_SCOPE, SKILLS_SCOPE, STANDINGS_SCOPE,
  ...(corporation ? [...CORPORATION_SCOPES, CORPORATION_JOBS_SCOPE, CORPORATION_CONTRACTS_SCOPE, CORPORATION_ORDERS_SCOPE, CORPORATION_WALLETS_SCOPE, DIVISIONS_SCOPE] : [])];

/** EVE no longer accepts this login, so the person has to sign in again. */
export class LoginExpiredError extends Error {}

export function createSso({ clientId, clientSecret, baseUrl, contact, fetch = globalThis.fetch }) {
  let metadata;
  let jwks;

  async function endpoints() {
    if (!metadata || metadata.at < Date.now() - 24 * 3600_000) {
      const res = await fetch(METADATA_URL, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`EVE login is not available right now (${res.status}).`);
      metadata = { ...(await res.json()), at: Date.now() };
      jwks = createRemoteJWKSet(new URL(metadata.jwks_uri));
    }
    return metadata;
  }

  async function tokenRequest(params) {
    const { token_endpoint: url } = await endpoints();
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': userAgent(contact),
      },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await res.json().catch(() => ({}));
    if (body.error === 'invalid_grant') throw new LoginExpiredError('EVE login expired. Sign in again.');
    if (!res.ok) throw new Error(`EVE login failed (${res.status} ${body.error ?? ''}).`);
    return body;
  }

  async function readToken(accessToken) {
    await endpoints();
    const { payload } = await jwtVerify(accessToken, jwks, { issuer: ISSUERS, audience: clientId });
    if (![payload.aud].flat().includes('EVE Online')) throw new Error('Unexpected token audience.');
    const id = /^(?:EVE:CHARACTER|CHARACTER:EVE):(\d+)$/.exec(payload.sub ?? '')?.[1];
    if (!id) throw new Error('The EVE login did not name a character.');
    return {
      characterId: Number(id),
      name: payload.name,
      ownerHash: payload.owner ?? null,
      scopes: [payload.scp ?? []].flat(),
    };
  }

  const tokens = (body) => ({
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: Date.now() + (body.expires_in - 60) * 1000,
  });

  return {
    async authorizeUrl(state, scopes) {
      const url = new URL((await endpoints()).authorization_endpoint);
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: `${baseUrl}/auth/callback`,
        scope: scopes.join(' '),
        state,
      });
      return url.toString();
    },
    async exchange(code) {
      const body = await tokenRequest({ grant_type: 'authorization_code', code });
      return { ...tokens(body), ...(await readToken(body.access_token)) };
    },
    async refresh(refreshToken) {
      const body = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
      return { ...tokens(body), ...(await readToken(body.access_token)) };
    },
  };
}
