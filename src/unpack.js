import { spawn, spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import unbzip2 from 'unbzip2-stream';

/*
 * Unpacks bzip2 files. The bunzip2 program does that several times as fast as JavaScript, and the year of orders at the trade hubs takes days
 * without it. Docker's image has it, and so do most computers. Where it is missing, it goes the slow way.
 */

const SAMPLE = 'QlpoOTFBWSZTWaTE8TYAAACBAAAIoAAhAIKxdyRThQkKTE8TYA=='; // "ok", packed
let program = null;
/** Whether this computer has a bunzip2 that works */
export function hasProgram() {
  program ??= spawnSync('bunzip2', ['-c'], { input: Buffer.from(SAMPLE, 'base64') }).stdout?.toString() === 'ok';
  return program;
}

/** Unpacks a stream while it comes in and hands the text to `parse`, which may stop before the end. Answers what that answers. */
export async function unbunzip(packed, parse, fast = hasProgram()) {
  const fail = (...streams) => new Promise((_, reject) => { for (const s of streams) s.on('error', reject); });
  if (!fast) {
    const text = unbzip2(), out = new PassThrough();
    const problem = fail(packed, text);
    problem.catch(() => {}); // stopping early makes the download fail, which is fine by then
    return Promise.race([parse(packed.pipe(text).pipe(out)), problem]);
  }
  const child = spawn('bunzip2', ['-c'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise((resolve) => { child.on('close', resolve); });
  const problem = fail(packed, child);
  problem.catch(() => {});
  child.stdin.on('error', () => {}); // it stopped before the end
  let all = false;
  child.stdout.on('end', () => { all = true; });
  try {
    packed.pipe(child.stdin);
    const result = await Promise.race([parse(child.stdout), problem]);
    // Text that ends too early looks the same as a whole file, so the program has to say that it was one.
    if (all && await Promise.race([closed, problem]) !== 0) throw new Error('the file is damaged');
    return result;
  } finally {
    child.kill();
    packed.destroy();
  }
}
