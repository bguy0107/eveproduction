import test from 'node:test';
import assert from 'node:assert/strict';
import { createCourier, daysFor } from '../src/courier.js';

const TYPES = new Map([[587, { id: 587, name: 'Rifter', group: 'Frigate', categoryId: 6, marketGroupId: 1, volume: 2500 }]]);
const janiceItem = (eid, name, amount, each, volume) => ({ amount, totalVolume: volume * 10, totalPackagedVolume: volume, itemType: { eid, name },
  immediatePrices: { sellPrice: each, sellPriceTotal: each * amount } });
const APPRAISAL = { failures: 'gibberish line\r\n', totalVolume: 125_000, totalPackagedVolume: 12500.000000001, immediatePrices: { totalSellPrice: 3_600_000.4 },
  items: [janiceItem(691, 'Rifter Blueprint', 1, 0, 0.01), janiceItem(587, 'Rifter', 5, 720_000.08, 12500)] };
const QUOTE = { ContainerPolicy: 'Containers allowed.', DaysToAccept: '3 days (1 day for Rush Service)', DaysToComplete: '3 days (1 day for Rush Service)',
  GeneralError: null, IssueToCorp: 'Push Industries', PriceError: null, PriceNormal: 131250000, PriceRush: 168750000, PromotionName: null,
  RouteInfo: '35 Highsec', ServiceType: 'Highsec (Small)' };

const answering = (body, status = 200, asked = []) => createCourier({ janiceKey: 'secret', fetch: async (url, init) => {
  asked.push({ url: new URL(url), init });
  return new Response(JSON.stringify(body), { status });
} });

test('Janice gives the packaged volume, the sell value and what it could not read', async () => {
  const asked = [];
  const cargo = await answering(APPRAISAL, 200, asked).appraise('Rifter\t5', TYPES);
  const [{ url, init }] = asked;
  assert.deepEqual([url.searchParams.get('market'), url.searchParams.get('persist'), init.headers['X-ApiKey'], init.body], ['2', 'false', 'secret', 'Rifter\t5']);
  assert.deepEqual([cargo.volume, cargo.collateral, cargo.unpriced, cargo.unread], [12500, 3_600_001, 1, ['gibberish line']]);
  assert.deepEqual(cargo.items.map((i) => [i.typeId, i.worth === null, i.volume, i.hasPage]), [[587, false, 12500, true], [691, true, 0.01, false]]);
});

test('PushX gives the fields for both services, and never sees the Janice key', async () => {
  const asked = [];
  const quote = await answering(QUOTE, 200, asked).quote({ from: 'Jita', to: 'Amarr', volume: 12500, collateral: 3_600_001 });
  assert.equal(asked[0].url.search, '?startSystemName=Jita&endSystemName=Amarr&volume=12500&collateral=3600001&apiClient=eve-production-manager');
  assert.ok(!JSON.stringify(asked[0].init.headers).includes('secret'));
  assert.equal(quote.issueTo, 'Push Industries');
  assert.deepEqual(quote.normal, { reward: 131250000, expires: '3 days', days: '3 days' });
  assert.deepEqual(quote.rush, { reward: 168750000, expires: '1 day', days: '1 day' });
});

test('refusals say what to do about them', async () => {
  await assert.rejects(answering({ ...QUOTE, PriceError: 'Maximum volume is 950,000 m³.', PriceNormal: null }).quote({}), /can’t take this: Maximum volume/);
  await assert.rejects(answering({ PriceError: 'Only NPC stations or <a href="https://x">Accepted Structures</a>.' }).quote({}), /or Accepted Structures\.$/);
  // Thera and Zarzakh have no rush service, which PushX says with a price nobody would pay
  assert.equal((await answering({ ...QUOTE, PriceRush: 999999999999999 }).quote({})).rush, null);
  await assert.rejects(answering({}, 400).appraise('x', TYPES), /JANICE_API_KEY/);
  await assert.rejects(answering({}, 429).quote({}), /too many requests/);
  await assert.rejects(answering({}, 500).quote({}), /PushX isn’t working/);
  assert.deepEqual(daysFor('7 days'), { normal: '7 days', rush: '7 days' });
});
