import { setMeta, transaction } from './db.js';
import { JITA_4_4, loadMarket, saveIndustryData, savePrices } from './market.js';
import { lastPublishedDay, saveHistory } from './history.js';
import { hubPrices, saveHubPrices } from './hubs.js';
import { HUBS, STATIONS } from './stations.js';
import { saveSellOrders } from './supply.js';
import { loadStaticData, storeStaticData } from './sde.js';
import { saveAssets } from './sync.js';
import { createCalculator, readSettings } from './costs.js';
import { saveFinishedJobs, saveJobs } from './jobs.js';
import { saveBook, saveOrders } from './orders.js';
import { saveTransactions, saveWallets } from './wallets.js';
import { saveColonies } from './planets.js';
import { addPoints, assetValue, dropPoints, HOUR, orderValue, walletValue } from './totals.js';
import { saveContractBids, saveContractItems, saveContracts } from './contracts.js';

const PILOT = 1;
const CORPMATE = 2;
const CORPORATION = 3;
const TRADER = 4;
const HAULER = 5;
const AMARR = 60008494;
const FACTORY = 1_030_000_000_001;
const REFINERY = 1_030_000_000_002;

const mineral = (typeID, name) => ({ typeID, name: { en: name }, groupID: 18, published: true, marketGroupID: 1, packagedVolume: 0.01 });
const m = (typeID, quantity) => ({ typeID, quantity });
const ore = (typeID, name, groupID, packagedVolume) => ({ typeID, name: { en: `Compressed ${name}` }, groupID, published: true, marketGroupID: 1, packagedVolume, portionSize: 100 });
const holds = (typeID, materials) => ({ typeID, materials: materials.map(([materialTypeID, quantity]) => ({ materialTypeID, quantity })) });

/** A tiny, made-up slice of EVE for running the app with no internet. */
export const SAMPLE = {
  groups: [
    { groupID: 18, name: { en: 'Mineral' }, categoryID: 4 },
    { groupID: 25, name: { en: 'Frigate' }, categoryID: 6 },
    { groupID: 105, name: { en: 'Frigate Blueprint' }, categoryID: 9 },
    { groupID: 324, name: { en: 'Assault Frigate' }, categoryID: 6 },
    { groupID: 334, name: { en: 'Construction Components' }, categoryID: 17 },
    { groupID: 333, name: { en: 'Datacores' }, categoryID: 17 },
    { groupID: 429, name: { en: 'Composite' }, categoryID: 4 },
    { groupID: 460, name: { en: 'Scordite' }, categoryID: 25 },
    { groupID: 457, name: { en: 'Kernite' }, categoryID: 25 },
    { groupID: 462, name: { en: 'Veldspar' }, categoryID: 25 },
    { groupID: 1032, name: { en: 'Planet Solid - Raw Resource' }, categoryID: 42 },
  ],
  types: [
    mineral(34, 'Tritanium'), mineral(35, 'Pyerite'), mineral(36, 'Mexallon'), mineral(37, 'Isogen'),
    ore(62516, 'Veldspar', 462, 0.001), ore(62520, 'Scordite', 460, 0.0015), ore(62536, 'Kernite', 457, 0.012),
    { typeID: 587, name: { en: 'Rifter' }, groupID: 25, published: true, marketGroupID: 1, packagedVolume: 2500 },
    { typeID: 691, name: { en: 'Rifter Blueprint' }, groupID: 105, published: true, marketGroupID: 1, basePrice: 2800000 },
    { typeID: 11371, name: { en: 'Wolf' }, groupID: 324, published: true, marketGroupID: 1, packagedVolume: 2500 },
    { typeID: 11372, name: { en: 'Wolf Blueprint' }, groupID: 105, published: true },
    { typeID: 11545, name: { en: 'Sample Armor Plate' }, groupID: 334, published: true, marketGroupID: 1, packagedVolume: 1 },
    { typeID: 17322, name: { en: 'Sample Armor Plate Blueprint' }, groupID: 105, published: true, marketGroupID: 1, basePrice: 1000000 },
    { typeID: 16670, name: { en: 'Sample Composite' }, groupID: 429, published: true, marketGroupID: 1, packagedVolume: 0.01 },
    { typeID: 46166, name: { en: 'Sample Composite Formula' }, groupID: 105, published: true, marketGroupID: 1, basePrice: 5000000 },
    { typeID: 20172, name: { en: 'Sample Datacore A' }, groupID: 333, published: true, marketGroupID: 1, packagedVolume: 0.1 },
    { typeID: 20410, name: { en: 'Sample Datacore B' }, groupID: 333, published: true, marketGroupID: 1, packagedVolume: 0.1 },
    ...[[2267, 'Base Metals'], [2268, 'Aqueous Liquids'], [2270, 'Noble Metals'], [2073, 'Microorganisms'], [2307, 'Felsic Magma']]
      .map(([typeID, name]) => ({ typeID, name: { en: name }, groupID: 1032, published: true, marketGroupID: 1, packagedVolume: 0.005 })),
  ],
  blueprints: [
    { blueprintTypeID: 691, maxProductionLimit: 30, activities: {
      manufacturing: { time: 6000, products: [m(587, 1)], materials: [m(34, 32000), m(35, 6000), m(36, 2500), m(37, 500)] },
      invention: { time: 63900, products: [{ ...m(11372, 1), probability: 0.3 }], materials: [m(20172, 2), m(20410, 2)] },
    } },
    { blueprintTypeID: 11372, maxProductionLimit: 1, activities: {
      manufacturing: { time: 100000, products: [m(11371, 1)], materials: [m(587, 1), m(11545, 60), m(36, 5000)] },
    } },
    { blueprintTypeID: 17322, maxProductionLimit: 1000, activities: {
      manufacturing: { time: 600, products: [m(11545, 1)], materials: [m(16670, 40)] },
    } },
    { blueprintTypeID: 46166, maxProductionLimit: 1000, activities: {
      reaction: { time: 10800, products: [m(16670, 10000)], materials: [m(35, 100000), m(36, 20000)] },
    } },
  ],
  typeMaterials: [holds(62516, [[34, 400]]), holds(62520, [[34, 150], [35, 110]]), holds(62536, [[36, 60], [37, 120]])],
  typeDogma: [[62516, 60377], [62520, 60377], [62536, 60378]].map(([typeID, value]) => ({ typeID, dogmaAttributes: [{ attributeID: 790, value }] })),
  systems: [
    { solarSystemID: 30000142, name: { en: 'Jita' }, securityStatus: 0.9459 },
    { solarSystemID: 30000144, name: { en: 'Perimeter' }, securityStatus: 0.9531 },
    { solarSystemID: 30002813, name: { en: 'Tama' }, securityStatus: 0.3095 },
  ],
  stargates: [[30000142, 30000144], [30000144, 30000142]]
    .map(([solarSystemID, to]) => ({ solarSystemID, destination: { solarSystemID: to } })),
  planets: [[40009229, 1], [40009235, 4], [40178432, 1], [40178436, 4]].map(([planetID, celestialIndex]) => ({ planetID, celestialIndex })),
  prices: [
    [34, 4.2, 3.9], [35, 18, 16], [36, 75, 70], [37, 210, 195], [587, 720_000, 610_000],
    [11371, 34_000_000, 31_000_000], [11545, 42_000, 38_000], [16670, 480, 430],
    [20172, 95_000, 88_000], [20410, 78_000, 71_000],
    [62516, 8.6, 8.1], [62520, 12.5, 11.8], [62536, 172, 160],
  ],
};

/** Sell orders in steps, each dearer than the last, for the demo. The other hubs have less for sale, so large jobs run out there. */
export function seedSampleOrders(db) {
  for (const [n, { id }] of STATIONS.entries()) {
    const best = new Map(n ? hubPrices(db, id) : loadMarket(db).prices);
    transaction(db, () => saveSellOrders(db, id, new Map([...best].map(([type, { sell }]) => [type,
      { asks: [0, 1, 2, 3, 4].map((step) => [Number((sell * (1 + 0.03 * step ** 1.5)).toFixed(2)), Math.ceil(4e8 / sell / (n ? 8 * n : 1)) * (step + 1)]) }]))));
  }
}

/** Prices and sales at the other trade hubs: a bit dearer than Jita, with fewer sales */
function seedHubs(db) {
  const newest = lastPublishedDay(Date.now()) - 2;
  HUBS.forEach(({ id, regionId }, n) => {
    saveHubPrices(db, id, new Map(SAMPLE.prices.map(([type, sell, buy], i) => [type, { sell: sell * (1.06 + 0.02 * ((i + n) % 4)), buy: buy * (0.95 - 0.02 * ((i * 3 + n) % 4)) }])));
    const addSales = db.prepare('INSERT OR REPLACE INTO hub_sales VALUES (?, ?, ?, ?, ?)'), addFile = db.prepare('INSERT OR REPLACE INTO hub_files VALUES (?, ?, 1)');
    transaction(db, () => {
      for (let day = newest - 89; day <= newest; day++) {
        SAMPLE.prices.forEach(([type, sell], i) => addSales.run(regionId, day, type, Math.round(2e9 / sell ** 1.2 / (4 + 3 * n) * (1.2 + Math.sin(day * 1.7 + i))), sell * (1 + 0.05 * Math.sin(day / 9 + i + n))));
        addFile.run(regionId, day);
      }
    });
  });
}

/** Past prices at a trade hub's own station, and estimated sales there: most of what its region sold */
function seedStation(db, { id, regionId }, n) {
  const today = Math.floor(Date.now() / 86_400_000);
  const addPrice = db.prepare('INSERT OR REPLACE INTO station_days VALUES (?, ?, ?, ?, ?)');
  const addSales = db.prepare(`INSERT OR REPLACE INTO station_sales SELECT ?, type_id, day, volume * 0.6, volume * 0.9, volume * 0.15, volume * 0.25
    FROM ${n ? `hub_sales WHERE region_id = ${regionId} AND` : 'history_days WHERE'} type_id = ? AND day = ?`);
  transaction(db, () => {
    for (let day = today - 90; day < today; day++) {
      db.prepare('INSERT OR REPLACE INTO station_files VALUES (?, ?)').run(id, day);
      if (day >= today - 20) db.prepare('INSERT OR REPLACE INTO station_sales_days (station_id, day, minutes) VALUES (?, ?, 1440)').run(id, day);
      SAMPLE.prices.forEach(([type, sell, buy], i) => {
        const wave = 0.97 + 0.06 * Math.sin(day / 9 + i);
        addPrice.run(id, type, day, sell * wave * (1 + 0.03 * n), buy * wave * (1 - 0.03 * n));
        if (day >= today - 20) addSales.run(id, type, day);
      });
    }
  });
}

export function seedSampleMarket(db) {
  storeStaticData(db, SAMPLE);
  savePrices(db, new Map(SAMPLE.prices.map(([id, sell, buy]) =>
    [id, { sell, buy, sellVolume: 1000, buyVolume: 1000 }])));
  const activities = ['manufacturing', 'reaction', 'invention', 'copying'];
  saveIndustryData(db,
    SAMPLE.prices.map(([type_id, sell]) => ({ type_id, adjusted_price: sell * 0.95 })),
    SAMPLE.systems.map((s) => ({ solar_system_id: s.solarSystemID,
      cost_indices: activities.map((activity) => ({ activity, cost_index: 0.045 })) })));
  const now = Date.now();
  SAMPLE.prices.forEach(([id, sell], n) => {
    // Made-up years: a slow wave, with busier and quieter days
    const days = Array.from({ length: 1095 }, (_, i) => {
      const average = sell * (0.95 + 0.08 * Math.sin(i / 40 + n));
      return { date: new Date(now - (1097 - i) * 86_400_000).toISOString().slice(0, 10), average,
        highest: average * 1.04, lowest: average * 0.95, volume: Math.round(2e9 / sell ** 1.2 * (1.2 + Math.sin(i * 1.7))) };
    });
    saveHistory(db, id, days, now, Number.MAX_SAFE_INTEGER);
  });
  seedHubs(db);
  STATIONS.forEach((station, n) => seedStation(db, station, n));
  setMeta(db, 'sample_market', 1);
}

/** A pretend pilot and corporation, with holdings that exist in both real and sample data. */
export function seedDemoAccount(db) {
  transaction(db, () => {
    db.prepare("INSERT OR IGNORE INTO users (id, created_at, settings) VALUES (1, 0, ?), (2, 0, '{}')").run(JSON.stringify({ shipHangar: '3' }));
    db.prepare('INSERT OR IGNORE INTO corporations (id, name) VALUES (?, ?)').run(CORPORATION, 'Sample Industries');
    const add = db.prepare(`INSERT OR IGNORE INTO characters (id, user_id, name, corporation_id, is_director)
      VALUES (?, ?, ?, ?, ?)`);
    add.run(PILOT, 1, 'Sample Pilot', CORPORATION, 1);
    add.run(CORPMATE, 2, 'Sample Corpmate', CORPORATION, 0);
    db.prepare('UPDATE characters SET synced_at = ?, order_limit = 45, accounting = 4, broker_relations = 4, state_standing = 3.1, navy_standing = 5.4, hub_standings = ?')
      .run(Date.now(), JSON.stringify({ 500002: 1.2, 500003: 4.5, 500004: -0.8, 1000086: 2.6 }));
    db.prepare('UPDATE corporations SET synced_at = ?, hangar_names = ?').run(Date.now(), JSON.stringify({ 1: 'Minerals', 2: 'Reactions', 3: 'Ready for market' }));
    const place = db.prepare('INSERT OR REPLACE INTO locations VALUES (?, ?, ?)');
    // Two encryption and some science skills, so some inventions lack one
    db.prepare('UPDATE characters SET skill_levels = ?').run(JSON.stringify({ 3385: 5, 3389: 5, 60377: 4, 60378: 4, 21790: 4, 21791: 5, 23121: 3, 11453: 4, 11452: 4, 11450: 3, 11454: 4, 11445: 5, 11433: 4, 11442: 3, 11443: 4, 3387: 5, 24625: 4, 3406: 5, 24624: 1, 45748: 3 }));
    place.run(JITA_4_4, 'Jita IV - Moon 4 - Caldari Navy Assembly Plant', Date.now());
    place.run(AMARR, 'Amarr VIII (Oris) - Emperor Family Academy', Date.now());
    place.run(FACTORY, 'Perimeter - Sample Factory', Date.now());
    place.run(REFINERY, 'Tama - Sample Refinery', Date.now());
    const person = db.prepare('INSERT OR REPLACE INTO character_names VALUES (?, ?, ?)');
    person.run(PILOT, 'Sample Pilot', Date.now());
    person.run(CORPMATE, 'Sample Corpmate', Date.now());
    person.run(CORPORATION, 'Sample Industries', Date.now());
    person.run(TRADER, 'Sample Trader', Date.now());
    person.run(HAULER, 'Sample Hauler', Date.now());
  });
  const known = new Set(db.prepare('SELECT id FROM types').all().map((t) => t.id));
  let itemId = 100;
  const asset = ([type_id, quantity, location_id = JITA_4_4]) =>
    ({ item_id: itemId++, type_id, quantity, location_id });
  const box = known.has(17366) ? itemId++ : null; // a named container
  const print = ([type_id, runs, me, te, location_id = JITA_4_4]) => ({
    item_id: itemId++, type_id, quantity: runs === -1 ? -1 : -2, runs,
    material_efficiency: me, time_efficiency: te, location_id,
  });
  /** A corporation office with things in its hangars, as [type, quantity, hangar] */
  const office = (place, rows) => {
    const id = itemId++;
    return [{ item_id: id, type_id: 27, quantity: 1, location_id: place, location_flag: 'OfficeFolder', is_singleton: true },
      ...rows.map(([type_id, quantity, hangar]) => ({ item_id: itemId++, type_id, quantity, location_id: id, location_flag: `CorpSAG${hangar}` }))];
  };
  const only = (rows) => rows.filter(([id]) => known.has(id));
  // Minerals, ships, modules, components and capital parts
  saveAssets(db, `char:${PILOT}`, only([
    [34, 2_400_000], [35, 410_000], [36, 96_000], [37, 21_000], [38, 5200], [39, 1900], [40, 800],
    [587, 14], [587, 5, AMARR], [11371, 3, AMARR], [2048, 40], [3841, 25], [16670, 24_000], [11545, 350], [20172, 60], [20410, 60],
  ]).map(asset).concat(box ? { item_id: box, type_id: 17366, quantity: 1, location_id: AMARR } : []), only([[691, -1, 10, 20], [691, 50, 10, 20, box ?? AMARR], [691, 30, 10, 20, AMARR], [11372, 4, 2, 4],
    [2455, -1, 10, 20], [2186, 10, 2, 4], [2186, 7, 2, 4], [12000, 1, 2, 4]]).map(print), new Map([[box, 'Frigate copies']]));
  saveAssets(db, `corp:${CORPORATION}`, only([
    [34, 88_000_000], [35, 21_000_000], [36, 4_100_000], [37, 700_000], [24698, 6, AMARR], [23757, 1], [21025, 12],
    [11545, 4200], [16670, 310_000], [587, 60],
  ]).map(asset).concat(
    office(FACTORY, only([[587, 45, 3], [11371, 8, 3], [11545, 900, 3], [34, 6_000_000, 1], [35, 900_000, 1]])),
    office(REFINERY, only([[16670, 120_000, 3], [36, 250_000, 2]]))), only([[691, -1, 8, 16, AMARR], [24699, -1, 10, 20], [24703, -1, 10, 20], [23758, -1, 8, 16], [17322, -1, 10, 20], [17325, -1, 10, 20], [17333, -1, 10, 20], [17355, -1, 10, 20], [46206, -1, 0, 0], [46166, -1, 0, 0]]).map(print));

  let jobId = 1;
  // The sample's own blueprint ids aren't all the real ones.
  const printFor = db.prepare(`SELECT id FROM blueprint_defs WHERE ? IN (data ->> '$.activities.manufacturing.products[0].typeID',
    data ->> '$.activities.reaction.products[0].typeID')`);
  // blueprint, product, activity, runs, hours since it started, hours it takes
  const job = ([print, product_type_id, activity_id, runs, ago, hours, more = {}]) => ({
    job_id: jobId++, activity_id, blueprint_type_id: printFor.get(product_type_id)?.id ?? print, product_type_id, runs, status: 'active', installer_id: PILOT, facility_id: JITA_4_4,
    start_date: new Date(Date.now() - ago * HOUR).toISOString(), end_date: new Date(Date.now() + (hours - ago) * HOUR).toISOString(), ...more,
  });
  saveJobs(db, `char:${PILOT}`, only([
    [691, 587, 1, 30, 20, 50], [691, 11372, 8, 4, 30, 71, { probability: 0.34 }], [691, 691, 5, 10, 9, 8, { licensed_runs: 30 }],
  ]).map(job));
  saveJobs(db, `corp:${CORPORATION}`, only([
    [17322, 11545, 1, 1000, 5, 5.5, { installer_id: CORPMATE }], [46166, 16670, 11, 60, 100, 180, { facility_id: AMARR }],
    [24699, 24698, 1, 2, 3, 12, { installer_id: CORPMATE }], [17322, 17322, 4, 1, 60, 200, { status: 'paused' }],
    [23758, 23758, 3, 2, 400, 390, { facility_id: AMARR }],
  ]).map(job));

  const DAY = 24 * HOUR;
  const at = (days) => new Date(Date.now() + days * DAY).toISOString();
  let contractId = 1;
  /** days ago it was issued, days until it expires, items as [type, quantity, raw quantity, asked for] */
  const contract = (type, status, ago, left, items, more = {}) => {
    const contract_id = contractId++;
    return { items: items.filter(([id]) => known.has(id)), contract: {
      contract_id, type, status, availability: 'personal', title: '', for_corporation: false, issuer_id: PILOT, issuer_corporation_id: CORPORATION,
      assignee_id: 0, acceptor_id: 0, start_location_id: JITA_4_4, end_location_id: JITA_4_4, price: 0, reward: 0, collateral: 0, volume: 0,
      date_issued: at(-ago), date_expired: at(left), ...more } };
  };
  const own = [
    contract('item_exchange', 'outstanding', 1.2, 12.8, [[587, 10], [34, 500_000]], { availability: 'public', price: 9_800_000, volume: 30_000, title: 'Rifters and minerals' }),
    contract('item_exchange', 'outstanding', 0.3, 6.7, [[11371, 2]], { issuer_id: TRADER, issuer_corporation_id: TRADER, assignee_id: PILOT, price: 61_000_000, volume: 5000 }),
    contract('auction', 'outstanding', 2, 5, [[691, 1, -1]], { availability: 'public', price: 5_000_000, buyout: 25_000_000, volume: 0.01 }),
    contract('courier', 'in_progress', 2.5, 11.5, [[587, 5]], { assignee_id: HAULER, acceptor_id: HAULER, end_location_id: AMARR, reward: 4_500_000, collateral: 4_000_000, volume: 12_500, days_to_complete: 3, date_accepted: at(-2.2) }),
    contract('item_exchange', 'finished', 9, 5, [[691, 3, -2]], { assignee_id: CORPMATE, acceptor_id: CORPMATE, price: 1_500_000, volume: 0.03, date_accepted: at(-8), date_completed: at(-8) }),
    contract('item_exchange', 'outstanding', 15, -1, [[20172, 60, null, true]], { availability: 'public', reward: 5_200_000, title: 'Buying datacores' }),
  ];
  const corporation = [
    contract('courier', 'in_progress', 6, 8, [[34, 20_000_000], [35, 4_000_000]], { for_corporation: true, assignee_id: HAULER, acceptor_id: HAULER, start_location_id: AMARR, reward: 38_000_000, collateral: 160_000_000, volume: 240_000, days_to_complete: 3, date_accepted: at(-4) }),
    contract('item_exchange', 'outstanding', 0.5, 27.5, [[11545, 1200]], { for_corporation: true, issuer_id: CORPMATE, assignee_id: TRADER, price: 49_000_000, volume: 1200 }),
    contract('item_exchange', 'cancelled', 12, 2, [[16670, 50_000]], { for_corporation: true, availability: 'public', price: 25_000_000, volume: 500, date_completed: at(-11) }),
  ];
  saveContracts(db, `char:${PILOT}`, own.map((c) => c.contract));
  saveContracts(db, `corp:${CORPORATION}`, corporation.map((c) => c.contract));
  for (const { contract: c, items } of [...own, ...corporation]) {
    saveContractItems(db, c.contract_id, items.map(([type_id, quantity, raw_quantity, wanted], i) =>
      ({ record_id: i + 1, type_id, quantity, raw_quantity, is_included: !wanted })));
  }
  saveContractBids(db, own[2].contract.contract_id, [[1, CORPMATE, 5_000_000, -1.5], [2, TRADER, 7_500_000, -0.4]]
    .map(([bid_id, bidder_id, amount, days]) => ({ bid_id, bidder_id, amount, date_bid: at(days) })));

  db.exec('DELETE FROM market_books; DELETE FROM opened_orders'); // else a second start finds nothing changed, and checks less often
  let orderId = 1;
  const priceOf = db.prepare('SELECT sell, buy FROM prices WHERE type_id = ?');
  /** share: the price, compared with the best in Jita. rivals: what others ask or offer there, as [share, units, hours since the last change, whether it is in Perimeter] */
  const order = ([type_id, side, share, volume_remain, volume_total, days, rivals, more = {}]) => {
    const { sell, buy } = priceOf.get(type_id) ?? {};
    const price = (s) => Number(((side === 'buy' ? buy : sell) * s).toPrecision(4));
    const mine = { order_id: orderId++, type_id, is_buy_order: side === 'buy', price: price(share), volume_remain, volume_total, min_volume: 1,
      range: side === 'buy' ? 'station' : 'region', region_id: 10000002, location_id: JITA_4_4, issued: at(-days), duration: 90, ...more };
    saveBook(db, mine.location_id, type_id, rivals && [mine, ...rivals.map(([s, units, hours = 5, near = false]) =>
      ({ order_id: orderId++, is_buy_order: mine.is_buy_order, price: price(s), volume_remain: units, issued: at(-hours / 24), ...(near && { location_id: 1, system_id: 30000144 }) })),
      // The best order on the other side, to tell the margin by
      ...(buy && sell ? [{ order_id: orderId++, is_buy_order: !mine.is_buy_order, price: side === 'buy' ? sell : buy, volume_remain: 100 }] : [])], { at: Number.MAX_SAFE_INTEGER, dueAt: Date.now() + orderId * 150_000 });
    return mine;
  };
  const priced = (rows) => rows.filter(([id, side]) => priceOf.get(id)?.[side]);
  saveOrders(db, `char:${PILOT}`, priced([
    [587, 'sell', 1, 9, 20, 3.2, [[1.02, 40], [1.05, 12]]],
    [11371, 'sell', 1.03, 2, 3, 6, [[1, 1, 0.1], [1.01, 4, 0.3], [1.08, 10, 0.7]]],
    [34, 'buy', 1, 6_200_000, 10_000_000, 1.5, [[0.98, 90_000_000]]],
    [36, 'buy', 0.94, 400_000, 500_000, 12, [[1, 2_000_000, 5, true], [0.97, 750_000]]],
    [20172, 'sell', 1, 60, 60, 0.4, [[1, 300], [1.1, 80]]],
  ]).map(order));
  saveOrders(db, `corp:${CORPORATION}`, priced([
    [11545, 'sell', 0.99, 820, 1200, 8, [[1, 5000]], { issued_by: CORPMATE }],
    [16670, 'sell', 1.04, 90_000, 120_000, 20, [[1, 45_000, 70]], { issued_by: PILOT }],
    [37, 'buy', 1, 1_500_000, 2_000_000, 5, null, { issued_by: PILOT, location_id: FACTORY }],
  ]).map(order));

  /** extractors: [product, hours since it started, hours it runs] */
  const colony = (planet_id, solar_system_id, planet_type, upgrade_level, seen, factories, extractors) => ({ planet_id, solar_system_id, planet_type, upgrade_level, last_update: at(-seen / 24),
    pins: [...extractors.map(([product_type_id, ago, hours], i) => ({ pin_id: planet_id * 100 + i, type_id: 2848, install_time: at(-ago / 24), expiry_time: at((hours - ago) / 24), extractor_details: { product_type_id, heads: [] } })),
      ...Array.from({ length: factories }, (_, i) => ({ pin_id: planet_id * 100 + 50 + i, type_id: 2473, schematic_id: 126 }))] });
  saveColonies(db, `char:${PILOT}`, [
    colony(40009229, 30000144, 'barren', 4, 20, 6, [[2267, 20, 72], [2270, 20, 72]]),
    colony(40009235, 30000144, 'temperate', 5, 51, 8, [[2268, 51, 48], [2073, 27, 96]]),
    colony(40178432, 30002813, 'lava', 3, 90, 4, [[2307, 90, 71]]),
    colony(40178436, 30002813, 'temperate', 5, 30, 12, []),
  ]);

  saveWallets(db, `char:${PILOT}`, [{ division: 1, balance: 412_800_000 }]);
  saveWallets(db, `corp:${CORPORATION}`, [2_310_000_000, 640_000_000, 85_500_000, 0, 0, 0, 12_000_000].map((balance, i) => ({ division: i + 1, balance })));
  // A made-up year that ends at what they have now
  const now = Date.now(), data = loadStaticData(db), market = loadMarket(db);
  [`char:${PILOT}`, `corp:${CORPORATION}`].forEach((owner, n) => {
    const { selling, buying } = orderValue(db, owner, now);
    dropPoints(db, owner);
    Object.entries({ assets: assetValue(db, data, market, owner, now), orders: selling + buying, wallet: walletValue(db, owner) }).forEach(([kind, value], k) => {
      const points = [];
      for (let h = 366 * 24; h > 0; h -= h > 240 ? 6 : 1) {
        // Assets drift with prices. Orders and wallets move in steps, when something sells.
        const x = k ? Math.floor(h / (5 + k + n)) * (5 + k + n) : h;
        points.push({ at: now - h * HOUR, value: value * Math.exp(-x / 9000 * (k + 1)) * (1 + 0.012 * (k + 1) * (Math.sin(x / 11 + n + k) - Math.sin(n + k)) + 0.05 * Math.sin(x / 260)) });
      }
      addPoints(db, owner, kind, points);
    });
  });
  // Bought at the top buy price and sold near the lowest sell price, over the last weeks
  const mostTraded = db.prepare(`SELECT type_id AS id, sell, buy FROM prices JOIN types ON types.id = type_id WHERE sell > buy AND type_id IN
    (34, 35, 36, 37, 38, 39, 40, 587, 2048, 3841, 11371, 11545, 16670, 20172, 20410, 24698, 21025)`).all();
  [[`char:${PILOT}`, 40e6], [`corp:${CORPORATION}`, 900e6]].forEach(([owner, spent], n) => {
    db.prepare('DELETE FROM wallet_transactions WHERE owner = ?').run(owner);
    saveTransactions(db, owner, 1, mostTraded.flatMap(({ id, sell, buy }, i) => {
      const quantity = Math.max(1, Math.round(spent / (1 + (i * 7 + n) % 5) / buy));
      const line = { type_id: id, client_id: TRADER, location_id: JITA_4_4, journal_ref_id: -1 };
      return [{ ...line, transaction_id: i * 2 + 1, date: at(-28 + i / 5), quantity, unit_price: buy, is_buy: true },
        { ...line, transaction_id: i * 2 + 2, date: at(-9 + i / 2), quantity: Math.ceil(quantity * 0.8), unit_price: sell * 0.99, is_buy: false }];
    }));
  });
  // Built three weeks ago and sold since: whatever pays off at the prices of today
  const calculator = createCalculator(data, market, readSettings({ shipHangar: '3' }), new Map());
  const pays = [2456, 2488, 2185, 12005, 12015, 24690, 24694, 638, 643, 23757, 1952, 519, 11545, 587].map((id) => data.recipeByProduct.get(id))
    .filter(Boolean).map((recipe) => ({ recipe, ...calculator.evaluate(recipe) })).filter((r) => r.profit > 0 && r.sell);
  [[`char:${PILOT}`, 30e6], [`corp:${CORPORATION}`, 700e6]].forEach(([owner, spent], n) => {
    db.prepare('DELETE FROM finished_jobs WHERE owner = ?').run(owner);
    pays.forEach(({ recipe, sell, buildCost, jobFee, runs: usual }, i) => {
      const runs = Math.ceil(spent / (1 + (i * 3 + n) % 4) / buildCost / recipe.productQuantity);
      const done = at(-21 + i / 2);
      saveFinishedJobs(db, owner, [{ job_id: 1000 * (n + 1) + i, activity_id: 1, blueprint_type_id: recipe.blueprintId, product_type_id: recipe.productId, runs, status: 'delivered', cost: jobFee / usual * runs,
        installer_id: PILOT, facility_id: FACTORY, start_date: at(-24), end_date: done, completed_date: done }]);
      saveTransactions(db, owner, 1, [{ transaction_id: 1000 + i, type_id: recipe.productId, client_id: TRADER, location_id: JITA_4_4, journal_ref_id: -1,
        date: at(-6 + i / 4), quantity: runs * recipe.productQuantity, unit_price: sell, is_buy: false }]);
    });
  });
}
