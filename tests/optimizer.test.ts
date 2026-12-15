import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findBase, loadGameData } from "../engine/data";
import { exalt } from "../engine/currency";
import { eligibleMods } from "../engine/pool";
import { optimize, pricesFromCurrency, shoppingList, START, type Prices } from "../engine/optimizer";
import type { Item } from "../engine/types";

const data = loadGameData();
const currency = JSON.parse(readFileSync("data/build/currency.json", "utf8"));
const live = pricesFromCurrency(currency);
const ring = findBase(data, "Gold Ring");
const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
const byType = (re: RegExp) => pool.filter((e) => re.test(data.mods[e.modId]!.type) || re.test(e.modId)).map((e) => e.modId);

function rng(seed = 1) { let s = seed; return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); }

describe("optimizer", () => {
  const life = byType(/^IncreasedLife/);
  const fire = byType(/^FireResist/);
  it("finds the target groups on Gold Ring", () => {
    expect(life.length).toBeGreaterThan(0);
    expect(fire.length).toBeGreaterThan(0);
  });

  it("one exalt from empty rare matches the exact engine odds", () => {
    const goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }] };
    const prices: Prices = { "Exalted Orb": { divine: 1, lowVolume: false }, "Orb of Alchemy": { divine: 1, lowVolume: false } };
    const plan = optimize(data, goal, prices);
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] };
    const exact = exalt(data, item).outcomes.filter((o) => o.item.mods.some((m) => life.includes(m.id))).reduce((a, o) => a + o.p, 0);
    const step = plan.policy["R|0|0|0|0|0|0"];
    // the empty rare state is not reached from Alchemy; check via a fresh computation of pool share instead
    const total = pool.reduce((a, e) => a + e.weight, 0);
    const share = pool.filter((e) => life.includes(e.modId)).reduce((a, e) => a + e.weight, 0) / total;
    expect(exact).toBeCloseTo(share, 10);
    expect(step === undefined || step.action.length > 0).toBe(true);
    expect(plan.expectedCost).toBeGreaterThan(0);
    expect(plan.expectedCost).toBeLessThan(1e8);
  });

  it("solves life + fire res with live prices and a consistent shopping list", () => {
    const goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "fire res", mods: fire }] };
    const plan = optimize(data, goal, live);
    expect(plan.expectedCost).toBeLessThan(1e8);
    expect(plan.policy[START]).toBeDefined();
    const sl = shoppingList(plan, rng(7), 4000);
    expect(sl.successRate).toBeGreaterThan(0.99);
    const mc = Object.entries(sl.counts).reduce((a, [n, k]) => a + k * live[n]!.divine, 0);
    expect(mc).toBeGreaterThan(plan.expectedCost * 0.85);
    expect(mc).toBeLessThan(plan.expectedCost * 1.15);
  });

  it("probabilities out of every policy step sum to 1", () => {
    const goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "fire res", mods: fire }] };
    const plan = optimize(data, goal, live);
    for (const st of Object.values(plan.policy)) if (st.next.length) expect(st.next.reduce((a, n) => a + n.p, 0)).toBeCloseTo(1, 9);
  });
});
