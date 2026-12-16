import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { seededRng } from "../engine/rng";
import { eligibleMods } from "../engine/pool";
import { optimize as optimizeAll, pricesFromCurrency, stateKey, START, type Goal, type S } from "../engine/optimizer";
// These tests check every mechanic, including the community-sourced ones that the app leaves out by default.
const optimize = (...a: Parameters<typeof optimizeAll>) => optimizeAll(a[0], a[1], a[2], { verifiedOnly: false, ...a[3] });
import { buildGuide, describeChange, describeState } from "../engine/guide";

const data = loadGameData();
const live = pricesFromCurrency(JSON.parse(readFileSync("data/build/currency.json", "utf8")));
const ring = findBase(data, "Gold Ring");
const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
const by = (re: RegExp) => pool.filter((e) => re.test(data.mods[e.modId]!.type)).map((e) => e.modId);
const goal: Goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: by(/^IncreasedLife$/) }, { label: "fire", mods: by(/^FireResistance$/) }] };
const rng = (seed = 1) => seededRng(seed);

describe("guide", () => {
  const plan = optimize(data, goal, live, { basePrice: 0.02 });
  const g = buildGuide(data, goal, plan, live, 0.02, rng(), 8000, 0.02);

  it("shopping list cost adds up to the expected cost", () => {
    const total = g.shopping.reduce((a, l) => a + l.averageCost, 0);
    expect(total / plan.expectedCost).toBeGreaterThan(0.93);
    expect(total / plan.expectedCost).toBeLessThan(1.07);
    expect(g.successRate).toBe(1);
    expect(g.costPercentiles.p50).toBeLessThanOrEqual(g.costPercentiles.p90);
  });

  it("starts with the fresh base and every situation is a state of the plan", () => {
    expect(g.situations[0]!.key).toBe(START);
    for (const s of g.situations.slice(1)) expect(plan.policy[s.key]).toBeDefined();
    for (const s of g.situations) expect(s.outcomes.reduce((a, o) => a + o.p, 0)).toBeCloseTo(s.action.startsWith("Start over") ? 0 : 1, 9);
  });

  it("describes states and changes in plain words", () => {
    const s: S = { mask: 1, frac: 0, blk: 2, blkLow: 2, f: [1, 0, 0, 2], ff: [0, 0], d: { k: "none" } };
    const text = describeState(goal, s, 10).join(" | ");
    expect(text).toBe("Rare item | Has: life | Missing: fire: blocked by a tier you don't want (level below 10) | Other prefixes: 1 (all below level 10) | Other suffixes: 2 (all level 10+)");
    const t: S = { ...s, f: [1, 0, 0, 3] };
    expect(describeChange(goal, s, t, 10)).toBe("adds a suffix you don't need (level 10+)");
    expect(stateKey(s)).toBe("R|1|0|2.2|1,0,0,2|0,0|-");
    // Fracturing Orb on a filler: nothing is added or removed
    expect(describeChange(goal, s, { ...s, f: [1, 0, 0, 1], ff: [0, 1] }, 10)).toBe("fractures a suffix you don't need (level 10+)");
    expect(describeChange(goal, s, { ...s, mask: -1 }, 10)).toBe("the item can no longer reach the goal: start over");
  });
});
