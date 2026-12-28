import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, setMeta } from '../src/db.js';
import { loadStaticData, updateStaticData } from '../src/sde.js';

test('static data stored before volumes were kept is downloaded again, once', async (t) => {
  const files = {
    types: [{ typeID: 1, groupID: 1, name: { en: 'Ship' }, packagedVolume: 2500, volume: 27_289 }, { typeID: 2, groupID: 1, name: { en: 'Idea' } }],
    groups: [{ groupID: 1, name: { en: 'Things' }, categoryID: 6 }],
    blueprints: [{ blueprintTypeID: 3, activities: {} }],
    mapSolarSystems: [{ solarSystemID: 4, name: { en: 'Jita' } }],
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
  setMeta(db, 'sde_version', names.map((n) => `${n}=v1`).join(';')); // as the first versions wrote it
  assert.equal(await updateStaticData(db, { contact: '', log: () => {} }), true);
  const { types } = loadStaticData(db);
  assert.equal(types.get(1).volume, 2500);
  assert.equal(types.get(2).volume, 0);
  assert.equal(await updateStaticData(db, { contact: '', log: () => {} }), false);
  assert.equal(downloads, 4);
});
