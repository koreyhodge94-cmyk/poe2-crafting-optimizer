import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { seededRng } from "../engine/rng";
import { eligibleMods } from "../engine/pool";
import { optimize, pricesFromCurrency, type Goal } from "../engine/optimizer";
import { buildGuide } from "../engine/guide";
import { planWithChecks, checkGuide, CHECKS, GAMBLES } from "../engine/autoplan";

// Korey (2026-12-16): a plan told him to use a Regal Orb and then, most of the time, throw the item away.
// These tests fail on plans a person wouldn't follow, whatever they cost in pure currency.
const data = loadGameData();
const live = pricesFromCurrency(JSON.parse(readFileSync("data/build/currency.json", "utf8")));
const ring = findBase(data, "Gold Ring");
const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
const by = (re: RegExp, lvl = 0) => pool.filter((e) => re.test(data.mods[e.modId]!.type) && data.mods[e.modId]!.level >= lvl).map((e) => e.modId);
const goal: Goal = { baseId: ring, itemLevel: 82, targets: [
  { label: "life", mods: by(/^IncreasedLife$/, 46) }, { label: "fire", mods: by(/^FireResistance$/, 46) }, { label: "cold", mods: by(/^ColdResistance$/, 46) }] };

describe("plan self-checks", () => {
  it("a near-free base makes the raw plan throw items away right after paid orbs (the bug Korey hit)", () => {
    const raw = optimize(data, goal, live, { basePrice: 0.02 });
    const g = buildGuide(data, goal, raw, live, 0.02, seededRng(3), 6000, 0.02);
    expect(checkGuide(g).length).toBeGreaterThan(0);
  });

  it("the checked plan passes: few bases, and no non-gamble orb is usually followed by starting over", () => {
    const r = planWithChecks(data, goal, live, { basePrice: 0.02 }, 6000);
    expect(r.passed).toBe(true);
    const g = r.guide!;
    expect(g.bases.average).toBeLessThanOrEqual(CHECKS.maxBases);
    for (const b of g.binnedAfter) if (!GAMBLES.test(b.action) && b.perCraft >= CHECKS.minPerCraft) expect(b.share).toBeLessThanOrEqual(CHECKS.maxBinShare);
    // no Regal Orb (any grade) is thrown away afterwards more than 1 time in 10
    for (const b of g.binnedAfter) if (/Regal/.test(b.action)) expect(b.share).toBeLessThan(0.1);
    // costs shown are currency only: the time charge is taken back out
    expect(g.expectedCost).toBeLessThan(r.plan.expectedCost);
    expect(g.restartEffort).toBe(r.effort);
    const total = g.shopping.reduce((a, l) => a + l.averageCost, 0);
    expect(Math.abs(total / g.expectedCost - 1)).toBeLessThan(0.07);
  });
});
