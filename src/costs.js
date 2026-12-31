/**
 * Build cost calculator.
 *
 * Rules, as EVE applies them:
 *  - materials for a job = max(runs, ceil(round(runs × base × (1 − ME) × facility bonuses, 2)))
 *  - estimated item value (EIV) = base materials (ME 0) × CCP's adjusted prices
 *  - job fee = EIV × (system cost index × (1 − structure bonus) + facility tax + 4% SCC surcharge)
 *  - copying and invention are charged on 2% of the EIV
 */
import { JITA, STATIONS } from './stations.js';

const SCC_SURCHARGE = 0.04;
const SCIENCE_JOB_SHARE = 0.02;
const BLUEPRINT_CATEGORY = 9;
const MINERALS = 'Mineral';

const STRUCTURES = {
  station: { material: 0, fee: 0 },
  raitaru: { material: 0.01, fee: 0.03 },
  azbel: { material: 0.01, fee: 0.04 },
  sotiyo: { material: 0.01, fee: 0.05 },
};
const RIGS = { none: 0, t1: 0.02, t2: 0.024 };
// For reprocessing ore, see ore.js: what each structure adds to the yield, a rig to the base of 50%, and where that rig works better
export const ORE_STRUCTURES = { station: 0, other: 0, athanor: 0.02, tatara: 0.055 };
export const ORE_RIGS = { none: 0, t1: 0.01, t2: 0.03 };
export const ORE_SECURITY = { high: 1, low: 1.06, null: 1.12 };
export const ORE_IMPLANTS = { none: 0, 1: 0.01, 2: 0.02, 4: 0.04 };

export const DEFAULT_SETTINGS = {
  materialPrice: 'sell',      // buy materials from sell orders, or with your own buy orders
  productPrice: 'sell',       // sell with your own sell orders, or straight to buy orders
  sellStation: String(JITA.id), // where the pages about building start to sell, by station
  materialsStation: 'same',   // and where they get materials: a station too, or the same one
  runs: 10,                   // job size used for rounding
  buildComponents: false,     // build components when that is cheaper than buying them
  defaultMe: 10,              // for blueprints you don't own
  buildSystemId: 30000144,    // Perimeter, next to Jita but with much lower job fees
  inventPlace: '',            // where new jobs in the invention queue are run, by name. Empty: where new jobs are built
  copyPlace: '',              // and where blueprints are copied for them. Empty: where they are invented
  buildPlace: '',             // the station or structure new jobs in the build queue are built at, by name. Empty: see defaultPlaces()
  structure: 'station',
  rig: 'none',
  facilityTax: 0.25,          // percent
  reactionSystemId: 30002813, // Tama
  reactPlace: '',             // and where their reactions are run
  reactionRig: 'none',
  reactionTax: 0.25,
  includeInvention: true,
  characterInvention: true,   // use a character's real skills for the chance of an invention, once those are known
  inventionSkill: 4,          // else the level of every skill it uses
  tradeCharacter: 'none',     // the character that "Trading as" starts on, by id
  characterFees: true,        // work out both fees below from a character's skills and standings, once those are known
  salesTax: 3.375,            // percent, Accounting V
  brokerFee: 1.5,             // percent, Broker Relations V
  oreStructure: 'station',    // where compressed ore is reprocessed
  oreRig: 'none',
  oreSecurity: 'high',        // of that place, for its rig
  oreTax: 5,                  // percent of what comes out
  oreImplant: 'none',         // what an implant adds to the yield, in percent
  characterOre: true,         // use the skills of the character that gets the most out of ore, once those are known
  oreSkill: 4,                // else the level of every skill for it
  shipHangar: 'none',         // the corporation hangar whose contents go to market, '1' to '7'
};

const LIMITS = {
  runs: [1, 10_000], defaultMe: [0, 10], facilityTax: [0, 10], reactionTax: [0, 10],
  inventionSkill: [0, 5], salesTax: [0, 20], brokerFee: [0, 20], oreTax: [0, 50], oreSkill: [0, 5],
};
const WHOLE = new Set(['runs', 'defaultMe', 'inventionSkill', 'oreSkill']);
const CHOICES = {
  materialPrice: ['sell', 'buy'], productPrice: ['sell', 'buy'],
  sellStation: STATIONS.map((s) => String(s.id)), materialsStation: ['same', ...STATIONS.map((s) => String(s.id))],
  structure: Object.keys(STRUCTURES), rig: Object.keys(RIGS), reactionRig: Object.keys(RIGS),
  oreStructure: Object.keys(ORE_STRUCTURES), oreRig: Object.keys(ORE_RIGS), oreSecurity: Object.keys(ORE_SECURITY), oreImplant: Object.keys(ORE_IMPLANTS),
  shipHangar: ['none', '1', '2', '3', '4', '5', '6', '7'],
};

/** Fills in defaults. Throws a readable error on a bad value. */
export function readSettings(input = {}, systems = null) {
  const out = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const value = input[key];
    if (value === undefined) continue;
    let ok;
    if (LIMITS[key]) {
      ok = typeof value === 'number' && value >= LIMITS[key][0] && value <= LIMITS[key][1] &&
        (!WHOLE.has(key) || Number.isInteger(value));
    } else if (key === 'tradeCharacter') ok = typeof value === 'string' && /^(none|\d{1,15})$/.test(value);
    else if (CHOICES[key]) ok = CHOICES[key].includes(value);
    else if (key.endsWith('Place')) ok = typeof value === 'string' && value.length <= 200;
    else if (key.endsWith('SystemId')) ok = Number.isInteger(value) && (!systems || systems.has(value));
    else ok = typeof value === 'boolean';
    if (!ok) throw new RangeError(`"${key}" has a value that is not allowed.`);
    out[key] = value;
  }
  return out;
}

export function materialQuantity(base, runs, me, facilityModifier = 1) {
  const exact = runs * base * (1 - me / 100) * facilityModifier;
  return Math.max(runs, Math.ceil(Number(exact.toFixed(2))));
}

function rigMultiplier(system, kind) {
  const security = system?.security ?? 1;
  const wormhole = system && system.id >= 31_000_000 && system.id < 32_000_000;
  if (kind === 'reaction') return security > 0 && !wormhole ? 1 : 1.1;
  if (security >= 0.45) return 1;
  return security > 0 && !wormhole ? 1.9 : 2.1;
}

/**
 * @param data     static data from loadStaticData()
 * @param market   { prices: Map(type -> {sell, buy}), adjusted: Map, averages: Map, indices: Map('system:activity' -> n),
 *                   unsold: Set(blueprint types nobody sells),
 *                   copies: Map(blueprint type -> { perRun, me }), the cheapest copy in public contracts }
 *                 borrowed: Set(types whose price is Jita's because nobody trades them at the station the other prices are from), see materialPricesAt()
 * @param settings from readSettings(). skillLevels: { type: level } of the character who invents, or left out to use inventionSkill
 * @param owned    Map(blueprint type -> { me, te, original, runs }), the blueprints to assume
 * @param sale     { prices, salesTax, brokerFee } of the station where what is built is sold, when that isn't where materials are bought.
 *                 The `jita` price in every answer is the one at that station.
 */
export function createCalculator(data, market, settings, owned = new Map(), sale = { prices: market.prices, salesTax: settings.salesTax, brokerFee: settings.brokerFee }) {
  const buildSystem = data.systems.get(settings.buildSystemId);
  const reactionSystem = data.systems.get(settings.reactionSystemId);
  const structure = STRUCTURES[settings.structure];

  const facilities = {
    manufacturing: {
      system: buildSystem,
      material: (1 - structure.material) *
        (settings.structure === 'station' ? 1 : 1 - RIGS[settings.rig] * rigMultiplier(buildSystem, 'manufacturing')),
      fee: 1 - structure.fee,
      tax: settings.facilityTax / 100,
    },
    reaction: {
      system: reactionSystem,
      material: 1 - RIGS[settings.reactionRig] * rigMultiplier(reactionSystem, 'reaction'),
      fee: 1,
      tax: settings.reactionTax / 100,
    },
  };

  const index = (facility, activity) => market.indices.get(`${facility.system?.id}:${activity}`) ?? 0;
  const feeRate = (facility, activity) =>
    index(facility, activity) * facility.fee + facility.tax + SCC_SURCHARGE;

  const price = (typeId, side) => market.prices.get(typeId)?.[side] ?? null;
  /** What a material costs. Buying it with an own order takes the broker fee too. */
  const materialPrice = (typeId) => {
    const each = price(typeId, settings.materialPrice);
    return each === null || settings.materialPrice === 'sell' ? each : each * (1 + settings.brokerFee / 100);
  };
  const itemValue = (recipe) =>
    recipe.materials.reduce((sum, m) => sum + m.quantity * (market.adjusted.get(m.typeID) ?? 0), 0);

  const efficiency = (recipe, own = owned.get(recipe.blueprintId)) => {
    if (recipe.kind === 'reaction') return 0;
    if (own) return own.me;
    // Copies that nobody sells as an original, such as faction ones, mostly come unresearched and can't be improved.
    const print = blueprintCost(recipe);
    if (print.source === 'contract') return print.me;
    if (data.inventions.has(recipe.blueprintId)) return 2;
    return isSold(recipe.blueprintId) ? settings.defaultMe : 0;
  };

  const scienceFee = (recipe, activity) => itemValue(recipe) * SCIENCE_JOB_SHARE * feeRate(facilities.manufacturing, activity);

  /** The chance that one attempt succeeds, and the skills that go into it. option: one of the ways in data.inventions */
  function inventionChance(option, decryptor = null) {
    const levels = settings.skillLevels;
    const skills = option.skills?.map((s) => ({ ...s, has: levels ? levels[s.id] ?? 0 : settings.inventionSkill }));
    const skill = 1 + (skills ? skills.reduce((sum, s) => sum + s.has * s.perLevel, 0) : settings.inventionSkill * (1 / 40 + 2 / 30));
    return { chance: Math.min(1, option.probability * skill * (decryptor?.chance ?? 1)),
      // Only known for a real character
      skills: levels && skills ? skills.map(({ name, level, has }) => ({ name, has, missing: has < level })) : null };
  }

  /** Cost of one invented blueprint copy, on average, counting failed attempts. from: only looks at inventing from this blueprint. decryptor: { id, chance, runs }, used up by each attempt. copied: the copies to invent from are there already, so copying costs nothing */
  function invention(blueprintId, from = null, decryptor = null, copied = false) {
    const recipe = data.recipes.get(blueprintId);
    let best = null;
    for (const option of data.inventions.get(blueprintId) ?? []) {
      if (from && option.sourceId !== from) continue;
      const { chance, skills } = inventionChance(option, decryptor);
      const runs = option.runs + (decryptor?.runs ?? 0);
      if (!chance) continue;
      let attempt = scienceFee(recipe, 'invention');
      let known = true, copyFee = 0;
      const buy = (typeId, quantity) => {
        const each = materialPrice(typeId);
        if (each === null) known = false;
        else attempt += each * quantity;
      };
      for (const m of option.materials) buy(m.typeID, m.quantity);
      if (decryptor) buy(decryptor.id, 1);
      if (data.types.get(option.sourceId)?.categoryId === BLUEPRINT_CATEGORY) {
        const source = data.recipes.get(option.sourceId);
        if (source && !copied) copyFee = scienceFee(source, 'copying');
        attempt += copyFee;
      } else {
        buy(option.sourceId, 1); // Tech III: an ancient relic is used up instead of a copy
      }
      if (!known) continue;
      const perCopy = attempt / chance;
      if (!best || perCopy / runs < best.perCopy / best.runs) {
        best = { perCopy, copying: copyFee / chance, runs, chance, sourceId: option.sourceId, skills };
      }
    }
    return best;
  }

  /** Whether a blueprint can be bought as an original on the market. */
  const isSold = (blueprintId) =>
    Boolean(data.types.get(blueprintId)?.marketGroupId) && !market.unsold?.has(blueprintId);

  /**
   * Gift ships such as the Praxis, and structures from the past, have a recipe in EVE's data that was never meant to be
   * used: one unit of Tritanium, or the item itself.
   */
  const isPlaceholder = ({ materials, productId }) => materials.length === 1 &&
    (materials[0].typeID === productId || data.types.get(materials[0].typeID)?.group === MINERALS);

  /** For blueprints that only come as copies: the cheapest one in public contracts, if there is any. */
  const copyCost = (blueprintId) => {
    const copy = market.copies?.get(blueprintId);
    return copy ? { ...copy, source: 'contract' } : { perRun: 0, source: 'unknown', unknown: true };
  };

  /** copyingPerRun: the part of perRun that is for copying the Tech I blueprint */
  const inventionCost = (result) => result
    ? { perRun: result.perCopy / result.runs, copyingPerRun: result.copying / result.runs, source: 'invention', ...result }
    : { perRun: 0, source: 'invention', unknown: true };

  /** What still has to be paid for the blueprint itself, and where it comes from. unknown: its price is. */
  function blueprintCost(recipe, own = owned.get(recipe.blueprintId)) {
    const invented = data.inventions.has(recipe.blueprintId);
    if (own?.original || own?.ready) return { perRun: 0, source: 'owned' };
    if (own?.inventFrom) return inventionCost(invention(recipe.blueprintId, own.inventFrom, own.decryptor, own.copied));
    if (invented && settings.includeInvention) {
      const result = invention(recipe.blueprintId);
      // Triglavian blueprints, for example, are invented from copies that are only found in space.
      const isPrint = data.types.get(result?.sourceId)?.categoryId === BLUEPRINT_CATEGORY;
      if (isPrint && !owned.has(result.sourceId) && !isSold(result.sourceId)) {
        return copyCost(recipe.blueprintId);
      }
      return inventionCost(result);
    }
    if (own) return { perRun: 0, source: 'owned' };
    if (invented) return { perRun: 0, source: 'invention-ignored' };
    if (!isSold(recipe.blueprintId)) {
      // A real recipe may still come as a faction, storyline or event copy.
      return isPlaceholder(recipe) ? { perRun: 0, source: 'none', unknown: true } : copyCost(recipe.blueprintId);
    }
    return { perRun: 0, source: 'market' };
  }

  // Cheapest way to get one unit of a material, used for large batches.
  const unitCosts = new Map();
  const inProgress = new Set();
  function materialCost(typeId) {
    const buying = materialPrice(typeId);
    const recipe = settings.buildComponents ? data.recipeByProduct.get(typeId) : null;
    if (!recipe || inProgress.has(typeId)) return { each: buying, build: false };
    const known = unitCosts.get(typeId);
    if (known) return known;

    inProgress.add(typeId);
    const facility = facilities[recipe.kind];
    const me = efficiency(recipe);
    const print = blueprintCost(recipe);
    let total = itemValue(recipe) * feeRate(facility, recipe.kind) + print.perRun;
    let complete = !print.unknown;
    for (const m of recipe.materials) {
      const { each } = materialCost(m.typeID);
      if (each === null) complete = false;
      else total += each * Math.max(1, m.quantity * (1 - me / 100) * facility.material);
    }
    inProgress.delete(typeId);

    const building = complete ? total / recipe.productQuantity : null;
    const build = building !== null && (buying === null || building < buying);
    const result = { each: build ? building : buying, build };
    // Inside a loop of recipes the answer depends on where we started, so don't keep it.
    if (inProgress.size === 0 || ![...inProgress].some((id) => usesMaterial(recipe, id))) {
      unitCosts.set(typeId, result);
    }
    return result;
  }
  function usesMaterial(recipe, typeId, seen = new Set()) {
    return recipe.materials.some((m) => {
      if (m.typeID === typeId) return true;
      if (seen.has(m.typeID)) return false;
      seen.add(m.typeID);
      const next = data.recipeByProduct.get(m.typeID);
      return next ? usesMaterial(next, typeId, seen) : false;
    });
  }

  function runsFor(recipe) {
    const own = owned.get(recipe.blueprintId);
    let runs = Math.min(settings.runs, recipe.maxRuns || Infinity);
    if (own?.original) return runs;
    if (own && own.runs > 0) return Math.min(runs, own.runs);
    const invented = data.inventions.get(recipe.blueprintId);
    if (invented) runs = Math.min(runs, Math.max(...invented.map((o) => o.runs)));
    return Math.max(1, runs);
  }

  /** What one unit trades for where it is sold, on the side the person chose for products. */
  function jitaPrice(typeId) {
    const { sell = null, buy = null } = sale.prices.get(typeId) ?? {};
    // With nobody selling there, a stray buy order says little, so use the EVE-wide average.
    const estimate = sell === null && market.averages.has(typeId);
    const jita = estimate ? market.averages.get(typeId) : settings.productPrice === 'sell' ? sell : buy;
    return { sell, buy, estimate, jita };
  }

  // Selling straight to a buy order has no broker fee.
  const fees = sale.salesTax + (settings.productPrice === 'sell' ? sale.brokerFee : 0);
  /** What is left of a price after fees and the build cost, for one unit. */
  const profitAt = (jita, buildCost) => {
    const profit = jita === null || buildCost === null ? null : jita * (1 - fees / 100) - buildCost;
    return { profit, margin: profit !== null && buildCost > 0 ? (profit / buildCost) * 100 : null };
  };

  /** Adds everything that is bought to make this, down to the parts of parts, and counts with a price from Jita for lack of a nearer one. */
  function borrowedIn(materials, print, found = new Set(), seen = new Set()) {
    if (!market.borrowed?.size) return found;
    for (const { typeID } of [...materials, ...(print?.source === 'invention' && !print.unknown ? data.inventions.get(print.blueprintId).find((o) => o.sourceId === print.sourceId).materials : [])]) {
      if (seen.has(typeID)) continue;
      seen.add(typeID);
      if (materialCost(typeID).build) borrowedIn(data.recipeByProduct.get(typeID).materials, null, found, seen);
      else if (market.borrowed.has(typeID)) found.add(typeID);
    }
    return found;
  }

  /** The blueprints of all parts that are built rather than bought to make this, down to the parts of parts. */
  function partPrints(recipe, found = new Set([recipe.blueprintId])) {
    for (const { typeID } of recipe.materials) {
      const part = materialCost(typeID).build && data.recipeByProduct.get(typeID);
      if (!part || found.has(part.blueprintId)) continue;
      found.add(part.blueprintId);
      partPrints(part, found);
    }
    return found;
  }

  /** Full cost breakdown for a recipe, compared with Jita. */
  function evaluate(recipe, own = owned.get(recipe.blueprintId), runs = runsFor(recipe)) {
    const facility = facilities[recipe.kind];
    const me = efficiency(recipe, own);
    const units = runs * recipe.productQuantity;
    const missing = [];
    const materials = recipe.materials.map((m) => {
      const quantity = materialQuantity(m.quantity, runs, me, facility.material);
      const { each, build } = materialCost(m.typeID);
      if (each === null) missing.push(m.typeID);
      return { typeId: m.typeID, quantity, each, total: each === null ? null : each * quantity, build };
    });
    const materialTotal = materials.reduce((sum, m) => sum + (m.total ?? 0), 0);
    const jobFee = itemValue(recipe) * runs * feeRate(facility, recipe.kind);
    const print = blueprintCost(recipe, own);
    const total = materialTotal + jobFee + print.perRun * runs;
    const buildCost = missing.length ? null : total / units;

    const { sell, buy, estimate, jita } = jitaPrice(recipe.productId);
    const comparable = buildCost !== null && jita !== null;
    return {
      kind: recipe.kind, blueprintId: recipe.blueprintId, productId: recipe.productId,
      runs, units, me, materials, materialTotal, jobFee, blueprint: print,
      total: missing.length ? null : total, buildCost, missing, jita, estimate, sell, buy, borrowed: [...borrowedIn(recipe.materials, { ...print, blueprintId: recipe.blueprintId })],
      difference: comparable ? jita - buildCost : null,
      differencePct: comparable && jita > 0 ? ((jita - buildCost) / jita) * 100 : null,
      ...profitAt(jita, buildCost),
    };
  }

  const memo = new Map();
  return {
    jitaPrice,
    /** What one unit costs to buy, the way the person chose to buy materials. */
    materialPrice,
    profitAt,
    evaluate(recipe) {
      if (!memo.has(recipe.blueprintId)) memo.set(recipe.blueprintId, evaluate(recipe));
      return memo.get(recipe.blueprintId);
    },
    /**
     * The same for a job with one particular blueprint, whatever else this person has. print: { me } with ready when they have
     * it, so it costs nothing, or inventFrom with the blueprint it is to be invented from, which always counts, and
     * maybe the decryptor to use and whether the copies for it are there (copied).
     */
    evaluateWith: evaluate,
    /** The blueprints of the parts the cost counts as built, without the recipe's own. None when Settings has parts bought. */
    partPrints: (recipe) => [...partPrints(recipe)].filter((id) => id !== recipe.blueprintId),
    inventionChance,
    /** The job fee of one attempt at inventing a blueprint, and of copying one run of the blueprint it is invented from. */
    inventionFee: (blueprintId) => scienceFee(data.recipes.get(blueprintId), 'invention'),
    copyingFee: (blueprintId) => data.recipes.has(blueprintId) ? scienceFee(data.recipes.get(blueprintId), 'copying') : 0,
    /** Where a blueprint they don't have comes from: 'market', 'contract', 'invention' or 'unknown'. */
    blueprintSource: (blueprintId) => data.recipes.has(blueprintId) ? blueprintCost(data.recipes.get(blueprintId), null).source : 'unknown',
    facilities: {
      manufacturing: { system: buildSystem?.name ?? 'Unknown', index: index(facilities.manufacturing, 'manufacturing') },
      reaction: { system: reactionSystem?.name ?? 'Unknown', index: index(facilities.reaction, 'reaction') },
      invention: { system: buildSystem?.name ?? 'Unknown', index: index(facilities.manufacturing, 'invention') },
      copying: { system: buildSystem?.name ?? 'Unknown', index: index(facilities.manufacturing, 'copying') },
    },
  };
}
