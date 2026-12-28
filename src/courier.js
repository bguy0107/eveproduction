import { userAgent } from './esi.js';
import { isListed } from './inventory.js';

const JANICE = 'https://janice.e-351.com/api/rest/v2/appraisal';
const PUSHX = 'https://api.pushx.net/api/quote/JSON/';
const NO_SERVICE = 999_999_999_999_999; // PushX's price for a service it doesn't offer on a route
const JITA = 2; // what Janice calls Jita 4-4

/** Something the person can read, and often fix. */
export class CourierError extends Error {}

/** "3 days (1 day for Rush Service)" -> what counts for each service */
export function daysFor(text) {
  const both = /^(.+?)\s*\((.+?) for rush[^)]*\)$/i.exec(text ?? '');
  return both ? { normal: both[1], rush: both[2] } : { normal: text ?? null, rush: text ?? null };
}

/** Values and measures pasted items with Janice, and asks PushX what moving them costs. */
export function createCourier({ janiceKey, fetch = globalThis.fetch }) {
  async function ask(service, url, options = {}) {
    let res;
    try {
      res = await fetch(url, { ...options, headers: { Accept: 'application/json', 'User-Agent': userAgent(), ...options.headers }, signal: AbortSignal.timeout(20_000) });
      if (res.ok) return await res.json();
    } catch (err) {
      console.error(`${service} request failed: ${err.cause?.message ?? err.message}`);
      throw new CourierError(`${service} isn’t answering right now. Try again in a few minutes.`);
    }
    console.error(`${service} answered ${res.status}`);
    if (res.status === 429) throw new CourierError(`${service} got too many requests. Try again in a minute.`);
    // Janice says 400 to a wrong key too, with nothing to tell it from text it can't read.
    if (service === 'Janice' && [400, 401, 403].includes(res.status)) {
      throw new CourierError('Janice refused this. Check that JANICE_API_KEY in the server’s .env file is right, and that the items are copied from EVE.');
    }
    throw new CourierError(`${service} isn’t working right now (error ${res.status}). Try again in a few minutes.`);
  }

  return {
    ready: Boolean(janiceKey),

    async appraise(text, types) {
      const query = new URLSearchParams({ market: JITA, designation: 'appraisal', pricing: 'sell', pricingVariant: 'immediate', persist: false, compactize: true });
      const found = await ask('Janice', `${JANICE}?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-ApiKey': janiceKey }, body: text,
      });
      const items = (found.items ?? []).map((i) => {
        const type = types.get(i.itemType.eid);
        // Janice counts items without a sell order as 0
        const each = i.immediatePrices.sellPrice || null;
        return { typeId: i.itemType.eid, name: i.itemType.name, group: type?.group ?? null, hasPage: isListed(type), quantity: i.amount,
          volume: i.totalPackagedVolume, jita: each, estimate: false, worth: each && i.immediatePrices.sellPriceTotal };
      }).sort((a, b) => (b.worth ?? -1) - (a.worth ?? -1) || a.name.localeCompare(b.name));
      return {
        items, unpriced: items.filter((i) => i.worth === null).length,
        // Rounded first, so that a sum like 12500.000000001 doesn't end up a size larger
        volume: Math.ceil(Number(found.totalPackagedVolume.toFixed(2))),
        collateral: Math.ceil(Number(found.immediatePrices.totalSellPrice.toFixed(2))),
        unread: (found.failures ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
      };
    },

    async quote({ from, to, volume, collateral }) {
      const query = new URLSearchParams({ startSystemName: from, endSystemName: to, volume, collateral, apiClient: 'eve-production-manager' });
      const q = await ask('PushX', `${PUSHX}?${query}`);
      const problem = q.PriceError || q.GeneralError;
      if (problem) throw new CourierError(`PushX can’t take this: ${problem.replace(/<[^>]*>/g, '')}`);
      const offered = (price) => price > 0 && price < NO_SERVICE;
      if (!offered(q.PriceNormal)) throw new CourierError('PushX gave no price for this route.');
      const expires = daysFor(q.DaysToAccept), days = daysFor(q.DaysToComplete);
      const service = (name, reward) => offered(reward) ? { reward, expires: expires[name], days: days[name] } : null;
      return {
        issueTo: q.IssueToCorp, service: q.ServiceType, route: q.RouteInfo, containers: q.ContainerPolicy, promotion: q.PromotionName ?? null,
        normal: service('normal', q.PriceNormal), rush: service('rush', q.PriceRush),
      };
    },
  };
}
