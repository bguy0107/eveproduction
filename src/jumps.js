/**
 * Counts the stargate jumps from one system to all others it can reach.
 * gates: Map(system -> the systems its stargates lead to), through: which systems may be on the way or the end
 * Returns Map(system -> jumps).
 */
export function jumpsFrom(gates, start, through = () => true) {
  const jumps = new Map([[start, 0]]);
  for (const from of jumps.keys()) { // also visits the ones added on the way, nearest first
    for (const to of gates.get(from) ?? []) {
      if (!jumps.has(to) && through(to)) jumps.set(to, jumps.get(from) + 1);
    }
  }
  return jumps;
}
