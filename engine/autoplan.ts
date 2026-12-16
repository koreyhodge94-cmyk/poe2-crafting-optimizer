import type { GameData } from "./types";
import { optimize, type OptimizerOptions as Options, type Plan, type Prices } from "./optimizer";
import { buildGuide, type Guide } from "./guide";
import { seededRng } from "./rng";

/** The plan's own sanity checks, run before a plan is shown. */
export const CHECKS = {
  maxBases: 10,          // a person shouldn't need more than this many bases on average
  maxBinShare: 0.5,      // no action on an item that already has a wanted mod may be followed by "start over" more than half the time...
  minPerCraft: 0.2,      // ...unless it is rare in the plan (used less than once per 5 crafts)
};
/** "Your time" charged for each new base, tried in order until the plan passes the checks. */
export const EFFORT_STEPS = [0.3, 0.6, 1];
/** Deliberate gambles: their card says the odds up front, so a likely loss is expected, not a wasted orb. */
export const GAMBLES = /^(Fracturing Orb|Vaal Orb)/;

export interface CheckedPlan { plan: Plan; guide?: Guide; effort: number; passed: boolean; problems: string[] }

export function checkGuide(g: Guide): string[] {
  const out: string[] = [];
  if (g.bases.average > CHECKS.maxBases) out.push(`needs ${g.bases.average.toFixed(1)} bases on average (limit ${CHECKS.maxBases})`);
  for (const b of g.binnedAfter)
    if (!GAMBLES.test(b.action) && b.share > CHECKS.maxBinShare && b.perCraft >= CHECKS.minPerCraft) out.push(`${b.action} is followed by starting over ${(100 * b.share).toFixed(0)}% of the time`);
  return out;
}

/** Plan, check, and re-plan with a higher time cost per base until the checks pass (or the steps run out). */
export function planWithChecks(data: GameData, goal: Parameters<typeof optimize>[1], prices: Prices, opts: Options, runs = 10000,
  onStep?: (effort: number, i: number) => void): CheckedPlan {
  let last: CheckedPlan | undefined;
  for (let i = 0; i < EFFORT_STEPS.length; i++) {
    const effort = EFFORT_STEPS[i]!;
    onStep?.(effort, i);
    const plan = optimize(data, goal, prices, { ...opts, basePrice: opts.basePrice + effort });
    if (!Number.isFinite(plan.expectedCost)) return { plan, effort, passed: false, problems: ["the goal can't be reached"] };
    const guide = buildGuide(data, goal, plan, prices, opts.basePrice, seededRng(12345), runs, 0.02, effort);
    const problems = checkGuide(guide);
    last = { plan, guide, effort, passed: problems.length === 0, problems };
    if (last.passed) return last;
  }
  return last!;
}
