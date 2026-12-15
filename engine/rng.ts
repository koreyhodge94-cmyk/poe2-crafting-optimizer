/** Seeded random numbers in [0, 1) (mulberry32: 32-bit integer math, so no floating-point precision loss).
 *  Replaces an LCG that multiplied past 2^53 and was biased (found 2026-12-15: it shifted Monte Carlo means by ~8%). */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
