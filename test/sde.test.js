import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, setMeta } from '../src/db.js';
import { jumpsFrom } from '../src/jumps.js';
import { loadStaticData, updateStaticData } from '../src/sde.js';

test('static data stored before volumes were kept is downloaded again, once', async (t) => {
  const files = {
    types: [{ typeID: 1, groupID: 1, published: true, name: { en: 'Ship' }, packagedVolume: 2500, volume: 27_289 }, { typeID: 2, groupID: 1, name: { en: 'Idea' } },
      { typeID: 34, groupID: 18, published: true, name: { en: 'Tritanium' } }, ...[['Compressed Veldspar', 100], ['Veldspar', 100], ['Compressed Clear Icicle', 1]].map(([en, portionSize], i) => ({ typeID: 60 + i, groupID: 25, published: true, marketGroupID: 1, portionSize, name: { en } }))],
    groups: [{ groupID: 1, name: { en: 'Things' }, categoryID: 6 }, { groupID: 18, name: { en: 'Mineral' }, categoryID: 4 }, { groupID: 25, name: { en: 'Veldspar' }, categoryID: 25 }],
    blueprints: [{ blueprintTypeID: 3, activities: {} }],
    typeMaterials: [60, 61].map((typeID) => ({ typeID, materials: [{ materialTypeID: 34, quantity: 400 }] })).concat({ typeID: 62, materials: [{ materialTypeID: 1, quantity: 9 }] }),
    typeDogma: [{ typeID: 60, dogmaAttributes: [{ attributeID: 4, value: 1 }, { attributeID: 790, value: 60377 }] }, { typeID: 61 }],
    mapSolarSystems: [{ solarSystemID: 4, name: { en: 'Jita' } }],
    mapStargates: [{ solarSystemID: 4, destination: { solarSystemID: 5 } }],
    mapPlanets: [{ planetID: 6, solarSystemID: 4, celestialIndex: 3, radius: 1 }, { planetID: 7, celestialIndex: 4, uniqueName: { en: 'Jita IV (Home)' } }],
  };
  const names = Object.keys(files);
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const name = names.find((n) => String(url).endsWith(`${n}.jsonl`));
    if (name) { downloads++; return new Response(files[name].map((r) => JSON.stringify(r)).join('\n')); }
    return new Response(JSON.stringify({ release: 'x',
      tables: Object.fromEntries(names.map((n) => [n, { version: 'v1', jsonl: { url: `https://sde.example/${n}.jsonl` } }])) }));
  });
  const db = openDb(':memory:');
  setMeta(db, 'sde_version', names.slice(0, 4).map((n) => `${n}=v1`).join(';')); // as the first versions wrote it
  assert.equal(await updateStaticData(db, { contact: '', log: () => {} }), true);
  const { types, ores } = loadStaticData(db);
  assert.deepEqual(ores, [{ id: 60, portion: 100, skillId: 60377, materials: new Map([[34, 400]]) }]); // raw ore and ice are left out
  assert.equal(types.get(1).volume, 2500);
  assert.equal(types.get(2).volume, 0);
  assert.deepEqual([types.get(1).published, types.get(2).published], [true, false]);
  assert.equal(await updateStaticData(db, { contact: '', log: () => {} }), false);
  assert.equal(downloads, 8);
  assert.deepEqual(db.prepare('SELECT * FROM planets').all().map((p) => ({ ...p })), [{ id: 6, number: 3, name: null }, { id: 7, number: 4, name: 'Jita IV (Home)' }]);

  // Databases from before the map had stargates only download the map, and can use it at once
  setMeta(db, 'sde_version', 'format=6;types=v1;groups=v1;blueprints=v1;mapSolarSystems=v1;typeMaterials=v1;typeDogma=v1;mapPlanets=v1');
  const seen = [];
  await updateStaticData(db, { contact: '', log: () => {}, onStored: () => seen.push(downloads) });
  assert.deepEqual(seen, [10]);
  assert.equal(loadStaticData(db).types.size, 6);
  assert.equal(await updateStaticData(db, { contact: '', log: () => {} }), false);
  // One that is up to date has everything
  setMeta(db, 'sde_version', `format=6;${names.map((n) => `${n}=v1`).join(';')}`);
  assert.equal(await updateStaticData(db, { contact: '', log: () => {} }), false);
});

test('jumps follow the shortest way, or the shortest one through allowed systems', () => {
  //  1 – 2 – 3   and the long way around: 1 – 4 – 5 – 3. Nothing leads to 9.
  const gates = new Map([[1, [2, 4]], [2, [1, 3]], [3, [2, 5]], [4, [1, 5]], [5, [4, 3]], [9, [9]]]);
  assert.deepEqual([...jumpsFrom(gates, 1)], [[1, 0], [2, 1], [4, 1], [3, 2], [5, 2]]);
  assert.deepEqual([...jumpsFrom(gates, 1, (id) => id !== 2)], [[1, 0], [4, 1], [5, 2], [3, 3]]);
  assert.deepEqual([...jumpsFrom(new Map(), 1)], [[1, 0]]);
});

test('booster formulas have no NPC price, because only players sell them', () => {
  const db = openDb(':memory:');
  const add = db.prepare('INSERT INTO types (id, name, group_name, category_id, market_group_id, base_price) VALUES (?, ?, ?, 9, 1, 10000000)');
  add.run(1, 'Rifter Blueprint', 'Frigate Blueprint');
  add.run(2, 'Synth Drop Booster Reaction Formula', 'Biochemical Reaction Formulas');
  const { types } = loadStaticData(db);
  assert.deepEqual([types.get(1).basePrice, types.get(2).basePrice], [10_000_000, null]);
});
