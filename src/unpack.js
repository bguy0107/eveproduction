import { spawn, spawnSync } from 'node:child_process';
import { setPriority } from 'node:os';
import { PassThrough } from 'node:stream';
import unbzip2 from 'unbzip2-stream';

/*
 * Unpacks bzip2 files. A program does that several times as fast as JavaScript, and the year of orders at the trade hubs takes days without one.
 * lbunzip2 is the fastest and can use several processor cores for one file. Docker's image has it. Elsewhere it goes with bunzip2, which most computers
 * have, or the slow way.
 */

const SAMPLE = 'QlpoOTFBWSZTWaTE8TYAAACBAAAIoAAhAIKxdyRThQkKTE8TYA=='; // "ok", packed
const PROGRAMS = ['lbunzip2', 'bunzip2'];
let best;
const works = (program) => spawnSync(program, ['-c'], { input: Buffer.from(SAMPLE, 'base64') }).stdout?.toString() === 'ok';
/** The fastest program on this computer that works, or null */
export const findProgram = () => (best === undefined ? best = PROGRAMS.find(works) ?? null : best);

/** Unpacks a stream while it comes in and hands the text to `parse`, which may stop before the end. Answers what that answers. cores: how many to use, if the program can */
export async function unbunzip(packed, parse, { cores = 1, program = findProgram() } = {}) {
  const fail = (...streams) => new Promise((_, reject) => { for (const s of streams) s.on('error', reject); });
  if (!program) {
    const text = unbzip2(), out = new PassThrough();
    const problem = fail(packed, text);
    problem.catch(() => {}); // stopping early makes the download fail, which is fine by then
    return Promise.race([parse(packed.pipe(text).pipe(out)), problem]);
  }
  const child = spawn(program, program === 'lbunzip2' ? ['-c', '-n', String(cores)] : ['-c'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = new Promise((resolve) => { child.on('close', resolve); });
  const problem = fail(packed, child);
  problem.catch(() => {});
  child.stdin.on('error', () => {}); // it stopped before the end
  // The pages go first when both need the processor.
  try { setPriority(child.pid, 10); } catch { /* it didn't start, or this computer doesn't allow it */ }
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
