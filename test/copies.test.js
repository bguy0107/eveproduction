import test from 'node:test';
import assert from 'node:assert/strict';
import { parseContracts, readTar } from '../src/blueprint-copies.js';

const BLOCK = 512;
const tar = (files) => Buffer.concat([...Object.entries(files).flatMap(([name, text]) => {
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0);
  header.write(Buffer.byteLength(text).toString(8).padStart(11, '0'), 124);
  const body = Buffer.alloc(Math.ceil(Buffer.byteLength(text) / BLOCK) * BLOCK);
  body.write(text);
  return [header, body];
}), Buffer.alloc(BLOCK * 2)]);
const inPieces = (buffer, size) => Array.from({ length: Math.ceil(buffer.length / size) }, (_, i) => buffer.subarray(i * size, (i + 1) * size));

test('a tar file is read the same however it arrives', async () => {
  const files = { 'a.csv': `1\n${'x'.repeat(600)}\n3`, 'empty.csv': '', 'b.csv': `${'y'.repeat(511)}\n` };
  const expected = [['a.csv', '1'], ['a.csv', 'x'.repeat(600)], ['a.csv', '3'], ['b.csv', 'y'.repeat(511)]];
  for (const size of [1, 7, 512, 1000, 1e6]) {
    const got = [];
    await readTar(inPieces(tar(files), size), (file, line) => { got.push([file, line]); });
    assert.deepEqual(got, expected);
  }
  await assert.rejects(readTar([tar(files).subarray(0, 900)], () => {}), /incomplete/);
});

const contracts = (...rows) => ['contract_id,date_expired,price,reward,start_location_id,title,type,region_id,system_id',
  ...rows.map(([id, price, title, type = 'item_exchange', reward = 0]) => `${id},2027-01-01T00:00:00Z,${price},${reward},60003760,${title},${type},10000002,30000142`)].join('\n');
const items = (...rows) => ['is_included,material_efficiency,quantity,time_efficiency,type_id,contract_id,is_blueprint_copy,runs',
  ...rows.map(([id, typeId, runs, copy = 'true', included = 'true']) => `${included},10,1,20,${typeId},${id},${copy},${runs}`)].join('\r\n'); // as EVE Ref sends it

test('only contracts that just sell copies of one blueprint count', async () => {
  const file = tar({
    'meta.json': '{"scrape_start":"2026-12-28T06:00:00Z"}',
    'contracts.csv': contracts([1, 500, '"Cheap, ""best"" copies"'], [2, 500, ''], [3, 500, ''], [4, 500, ''], [5, 0, ''], [6, 500, '', 'auction'], [7, 500, ''], [8, 500, '']),
    'contract_items.csv': items([1, 691, 5], [1, 691, 5], [2, 691, 5], [2, 692, 5], [3, 691, 5], [3, 34, '', ''], [4, 691, 5], [4, 34, '', '', 'false'],
      [5, 691, 5], [6, 691, 5], [7, 691, 5], [7, 691, 1], [7, 691, 5], [8, 691, '', '']),
    'later.csv': 'not needed',
  });
  assert.deepEqual(await parseContracts([file]), {
    readAt: Date.parse('2026-12-28T06:00:00Z'),
    rows: [{ contractId: 1, typeId: 691, price: 500, runs: 5, copies: 2, me: 10, te: 20, locationId: 60003760, systemId: 30000142,
      regionId: 10000002, expiresAt: Date.parse('2027-01-01T00:00:00Z') }],
  });
  await assert.rejects(parseContracts([tar({ 'contracts.csv': 'a,b\n1,2' })]), /layout/);
  await assert.rejects(parseContracts([tar({ 'contracts.csv': contracts() })]), /without contracts/);
});
