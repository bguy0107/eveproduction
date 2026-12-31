import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { loadStaticData } from '../src/sde.js';
import { seedSampleMarket } from '../src/demo.js';
import { readSettings } from '../src/costs.js';
import { bestRefiner, oreInstead, oreYield } from '../src/ore.js';

const TRITANIUM = 34, PYERITE = 35, VELDSPAR = 62516, SCORDITE = 62520, SIMPLE = 60377;
const db = openDb(':memory:');
seedSampleMarket(db);
const data = loadStaticData(db);
const near = (a, b, off = 1e-9) => assert.ok(Math.abs(a - b) <= off * Math.max(1, Math.abs(b)), `${a} is not ${b}`);
const five = () => 5, perfect = readSettings({ characterOre: false, oreSkill: 5, oreStructure: 'tatara', oreRig: 't2', oreSecurity: 'null', oreImplant: '4', oreTax: 0 });
const list = (needs) => Object.entries(needs).map(([id, buy]) => ({ typeId: Number(id), name: data.types.get(Number(id)).name, buy, volume: buy / 100 }));
const forSale = (prices) => (id) => prices[id] === undefined ? [] : typeof prices[id] === 'number' ? [{ price: prices[id], units: Infinity }] : prices[id].map(([price, units]) => ({ price, units }));
const mix = (needs, prices, settings = perfect, adjusted = new Map(), of = data) => oreInstead(of, settings, bestRefiner(of, settings, []), list(needs), forSale(prices), adjusted);

test('the yield follows structure, rig, security, skills and implant as in the game', () => {
  near(oreYield(readSettings(), five, SIMPLE), 0.5 * 1.15 * 1.1 * 1.1);
  near(oreYield(perfect, five, SIMPLE), 0.53 * 1.12 * 1.055 * 1.15 * 1.1 * 1.1 * 1.04); // the known most of 90.6%
  near(oreYield(readSettings({ oreRig: 't2', oreSecurity: 'null' }), five, SIMPLE), 0.5 * 1.15 * 1.1 * 1.1); // no rigs in a station
  near(oreYield(readSettings({ oreStructure: 'athanor', oreSecurity: 'null' }), five, SIMPLE), 0.5 * 1.02 * 1.15 * 1.1 * 1.1); // security only counts for a rig
});

test('the character that gets the most out of ore reprocesses it, or the level from Settings counts', () => {
  const someone = (name, levels) => ({ name, skill_levels: levels && JSON.stringify(levels) });
  const all = [someone('Miner', { 3385: 4 }), someone('Refiner', { 3385: 5, 3389: 5, [SIMPLE]: 4 }), someone('New', null)];
  assert.equal(bestRefiner(data, readSettings(), all).name, 'Refiner');
  assert.equal(bestRefiner(data, readSettings(), all).levelOf(1), 0);
  const typed = bestRefiner(data, readSettings({ characterOre: false, oreSkill: 3 }), all);
  assert.deepEqual([typed.name, typed.levelOf(SIMPLE)], [null, 3]);
  assert.equal(bestRefiner(data, readSettings(), all.slice(2)).name, null);
});

test('ore replaces minerals only when it costs less, tax included', () => {
  const cheap = mix({ [TRITANIUM]: 1_000_000 }, { [TRITANIUM]: 5, [VELDSPAR]: 10 });
  assert.deepEqual(cheap.ores.map((o) => o.typeId), [VELDSPAR]);
  assert.equal(cheap.ores[0].buy % 100, 0);
  const got = cheap.ores[0].gives[0].units + (cheap.minerals[0]?.buy ?? 0);
  assert.ok(got >= 1_000_000 && got < 1_000_400);
  near(cheap.saved, cheap.before - cheap.total);
  assert.ok(cheap.saved > 0);
  const dear = mix({ [TRITANIUM]: 1_000_000 }, { [TRITANIUM]: 2, [VELDSPAR]: 10 });
  assert.deepEqual([dear.ores, dear.saved, dear.minerals[0].buy], [[], 0, 1_000_000]);
  // The same ore with a tax that eats what it saved
  const taxed = mix({ [TRITANIUM]: 1_000_000 }, { [TRITANIUM]: 5, [VELDSPAR]: 10 }, { ...perfect, oreTax: 50 }, new Map([[TRITANIUM, 5]]));
  assert.deepEqual(taxed.ores, []);
  assert.equal(mix({ 587: 1 }, { 587: 100, [VELDSPAR]: 1 }), null);
  assert.equal(mix({ [TRITANIUM]: 5 }, {}), null);
});

test('only as much ore counts at a price as there is for sale at it', () => {
  const r = mix({ [TRITANIUM]: 1_000_000 }, { [TRITANIUM]: 5, [VELDSPAR]: [[10, 50_000], [30, 1e9]] });
  assert.equal(r.ores[0].buy, 50_000);
  near(r.ores[0].total, 500_000);
  const upTheSteps = mix({ [TRITANIUM]: 1_000_000 }, { [TRITANIUM]: 5, [VELDSPAR]: [[10, 50_000], [15, 1e9]] });
  assert.ok(upTheSteps.ores[0].buy > 200_000);
  assert.ok(upTheSteps.ores[0].each > 10 && upTheSteps.ores[0].each < 15);
});

test('the mix is as cheap as the best one found by trying them all', () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const ores = data.ores.filter((o) => o.id !== 62536), small = { ...data, ores }, share = oreYield(perfect, five, SIMPLE);
  let used = 0;
  for (let n = 0; n < 40; n++) {
    const needs = { [TRITANIUM]: 5000 + Math.floor(random() * 5000), [PYERITE]: 2000 + Math.floor(random() * 2000) };
    const prices = { [TRITANIUM]: [[4, 3000], [5 + random(), 1e9]], [PYERITE]: 15 + random() * 10, [VELDSPAR]: [[12 + random() * 6, 1000], [17 + random() * 4, 1e9]], [SCORDITE]: 15 + random() * 15 };
    const cost = (id, units) => { let left = units, sum = 0; for (const s of forSale(prices)(id)) { const k = Math.min(left, s.units); sum += k * s.price; left -= k; } return sum; };
    let best = Infinity;
    for (let v = 0; v <= 30; v++) for (let s = 0; s <= 45; s++) {
      const trit = Math.floor(v * 400 * share) + Math.floor(s * 150 * share), pye = Math.floor(s * 110 * share);
      best = Math.min(best, cost(VELDSPAR, v * 100) + cost(SCORDITE, s * 100) + cost(TRITANIUM, Math.max(0, needs[TRITANIUM] - trit)) + cost(PYERITE, Math.max(0, needs[PYERITE] - pye)));
    }
    const r = mix(needs, prices, perfect, new Map(), small);
    used += r.ores.length;
    // Leaving out an ore that saves next to nothing may cost 0.1% each, and whole batches a little more in lists this small
    assert.ok(r.total >= best - 0.01 && r.total <= best + r.before * 0.004, `${r.total} instead of ${best}`);
    for (const [id, needed] of Object.entries(needs)) {
      const got = r.ores.reduce((sum, o) => sum + (o.gives.find((g) => g.typeId === Number(id))?.units ?? 0), 0) + (r.minerals.find((b) => b.typeId === Number(id))?.buy ?? 0);
      assert.ok(got >= needed);
    }
  }
  assert.ok(used > 20);
});
