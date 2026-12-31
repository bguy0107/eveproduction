import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { findProgram, unbunzip } from '../src/unpack.js';

// 100 lines of "type,price", packed
const PACKED = Buffer.from('QlpoOTFBWSZTWYx/INMAAfPRgAAQAAQKIFQgIABQgyYgKVAmTQi2RbIuEXxF4i6RaIukXiL8XckU4UJCMfyDTA==', 'base64');
const all = async (texts) => { let s = ''; for await (const t of texts) s += t; return s; };
const pieces = (bytes) => Readable.from(Array.from({ length: Math.ceil(bytes.length / 20) }, (_, i) => bytes.subarray(i * 20, i * 20 + 20)));

for (const program of [null, 'bunzip2', 'lbunzip2']) {
  test(`a file is unpacked while it comes in, ${program ? `with ${program}` : 'in JavaScript'}`, { skip: Boolean(program && spawnSync(program, ['--help']).error) }, async () => {
    assert.equal(await unbunzip(pieces(PACKED), all, { program, cores: 2 }), 'type,price\n'.repeat(100));
    // Stopping early is fine, a file that ends early or is damaged isn't
    assert.equal(await unbunzip(pieces(PACKED), async (texts) => { for await (const t of texts) return String(t).slice(0, 4); }, { program, cores: 2 }), 'type');
    const bad = Buffer.from(PACKED);
    bad[30] ^= 0xff;
    await assert.rejects(unbunzip(pieces(bad), all, { program, cores: 2 }));
    await assert.rejects(unbunzip(pieces(PACKED.subarray(0, 45)), all, { program, cores: 2 }));
    const lost = new Readable({ read() { this.destroy(new Error('connection lost')); } });
    await assert.rejects(unbunzip(lost, all, { program, cores: 2 }), /connection lost/);
  });
}

test('a program is only used when this computer has it', async () => {
  assert.equal(await unbunzip(pieces(PACKED), all), 'type,price\n'.repeat(100));
  assert.ok([null, 'bunzip2', 'lbunzip2'].includes(findProgram()));
  await assert.rejects(unbunzip(pieces(PACKED), all, { program: 'no-such-program' }), /ENOENT/);
});
