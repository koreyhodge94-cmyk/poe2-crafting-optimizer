import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findBase, loadGameData } from "../engine/data";
import { alchemySample, annul, augment, chaos, exalt, pick, regal, transmute, type Tier } from "../engine/currency";
import { fracture, greaterExalt } from "../engine/omens";
import { applyEssence, type EssenceTable } from "../engine/essence";
import { eligibleMods } from "../engine/pool";
import { DEAD, optimize, pricesFromCurrency, shoppingList, START, type Goal, type Plan } from "../engine/optimizer";
import type { Affix, Item } from "../engine/types";

const data = loadGameData();
const currency = JSON.parse(readFileSync("data/build/currency.json", "utf8"));
const essences: EssenceTable = JSON.parse(readFileSync("data/build/essences.json", "utf8"));
const essenceText: Record<string, string> = {};
for (const c of Object.values<{ name: string; description: string | null }>(currency)) if (c.description) essenceText[c.name] = c.description;
const live = pricesFromCurrency(currency);
const ring = findBase(data, "Gold Ring");
const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
const by = (re: RegExp, minLvl = 0) => pool.filter((e) => re.test(data.mods[e.modId]!.type) && data.mods[e.modId]!.level >= minLvl).map((e) => e.modId);
function rng(seed = 1) { let s = seed; return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); }
const life = by(/^IncreasedLife$/);
const fire = by(/^FireResistance$/);
const goalOf = (minLife: number, minFire: number): Goal => ({
  baseId: ring, itemLevel: 82,
  targets: [{ label: "life", mods: by(/^IncreasedLife$/, minLife) }, { label: "fire", mods: by(/^FireResistance$/, minFire) }],
});

/** Map a concrete item to the optimizer's abstract state key (independent re-implementation for checking). */
function abs(goal: Goal, it: Item): string {
  let mask = 0, frac = 0, blk = 0, fp = 0, fs = 0, ffp = 0, ffs = 0;
  const tg = goal.targets.map((t) => new Set(t.mods.flatMap((id) => data.mods[id]!.groups)));
  for (const m of it.mods) {
    const t = goal.targets.findIndex((g) => g.mods.includes(m.id));
    if (t >= 0) { mask |= 1 << t; if (m.fractured) frac |= 1 << t; continue; }
    const b = tg.findIndex((g) => data.mods[m.id]!.groups.some((x) => g.has(x)));
    if (b >= 0) { if (m.fractured) return DEAD; blk |= 1 << b; continue; }
    const a = data.mods[m.id]!.affix;
    if (a === "prefix") { if (m.fractured) ffp++; else fp++; } else if (m.fractured) ffs++; else fs++;
  }
  return `${it.rarity === "magic" ? "M" : "R"}|${mask}|${frac}|${blk}|${fp}|${fs}|${ffp}|${ffs}`;
}

/** Follow the plan, but apply every step with the real engine on concrete items. Returns mean cost per finished item. */
function realEngineCost(goal: Goal, plan: Plan, runs: number, seed: number): { cost: number; unknown: number; errors: number } {
  const r = rng(seed);
  const tierOf = (n: string): Tier => (n.startsWith("Greater") ? "greater" : n.startsWith("Perfect") ? "perfect" : "normal");
  const sideOf = (n: string): Affix | undefined => (n.includes("Sinistral") ? "prefix" : n.includes("Dextral") ? "suffix" : undefined);
  const apply = (name: string, it: Item): Item => {
    const orb = name.split(" + ")[0]!;
    const t = tierOf(orb), a = sideOf(name);
    if (orb === "Orb of Alchemy") return alchemySample(data, it, r).item;
    const res = orb.endsWith("Transmutation") ? transmute(data, it, { tier: t })
      : orb.endsWith("Augmentation") ? augment(data, it, { tier: t })
      : orb.endsWith("Regal Orb") ? regal(data, it, { tier: t })
      : orb.endsWith("Exalted Orb") ? (name.includes("Greater Exaltation") ? greaterExalt(data, it, { tier: t, affix: a }) : exalt(data, it, { tier: t, affix: a }))
      : orb.endsWith("Chaos Orb") ? chaos(data, it, { tier: t, affix: a })
      : orb === "Orb of Annulment" ? annul(data, it, { affix: a })
      : orb === "Fracturing Orb" ? fracture(data, it)
      : applyEssence(data, essences, orb, essenceText[orb]!, it);
    return pick(res.outcomes, r).item;
  };
  let total = 0, unknown = 0, errors = 0;
  for (let run = 0; run < runs; run++) {
    let it: Item | null = null;
    for (let step = 0; step < 50000; step++) {
      const k = it ? abs(goal, it) : START;
      if (it && k !== DEAD && plan.states[k]?.mask === (1 << goal.targets.length) - 1 && it.rarity === "rare") break;
      const st = plan.policy[k];
      if (!st) { unknown++; it = null; continue; }
      if (st.next.length === 0) { it = null; continue; }
      total += st.cost;
      try { it = apply(st.action, it ?? { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] }); } catch { errors++; it = null; }
    }
  }
  return { cost: total / runs, unknown, errors };
}

describe("optimizer", () => {
  it("needs a base price and rejects targets sharing a mod group", () => {
    expect(() => optimize(data, goalOf(0, 0), live, {} as never)).toThrow(/basePrice/);
    expect(() => optimize(data, { baseId: ring, itemLevel: 82, targets: [{ label: "a", mods: [life[0]!] }, { label: "b", mods: [life[1]!] }] }, live, { basePrice: 0 })).toThrow(/share a mod group/);
  });

  it("each listed outcome probability matches the engine on the representative item, and sums to 1", () => {
    const goal = goalOf(46, 0);
    const plan = optimize(data, goal, live, { basePrice: 0.02, includeAllActions: true });
    // Rare item with T8-ish life present plus one low-tier life? not possible; use: life present, nothing else.
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }] };
    const k = abs(goal, item);
    const ex = plan.allActions![k]!.find((s) => s.action === "Exalted Orb")!;
    const exact = new Map<string, number>();
    for (const o of exalt(data, item).outcomes) { const kk = abs(goal, o.item); exact.set(kk, (exact.get(kk) ?? 0) + o.p); }
    for (const n of ex.next) expect(n.p).toBeCloseTo(exact.get(n.key) ?? 0, 10);
    for (const steps of Object.values(plan.allActions!)) for (const st of steps) expect(st.next.reduce((a, n) => a + n.p, 0)).toBeCloseTo(1, 9);
  });

  it("a low tier of a wanted mod blocks it (review finding 1)", () => {
    const goal = goalOf(46, 46);
    const plan = optimize(data, goal, live, { basePrice: 0.02, includeAllActions: true });
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }, { id: "FireResist1" in data.mods ? "FireResist1" : fire[0]! }] };
    const k = abs(goal, item);
    expect(k).toMatch(/^R\|1\|0\|2\|/);
    const ex = plan.allActions![k]!.find((s) => s.action === "Exalted Orb")!;
    expect(ex.next.some((n) => plan.states[n.key]!.mask === 3)).toBe(false);
  });

  it("converges, and the shopping list matches the expected cost (bases included)", () => {
    const plan = optimize(data, goalOf(0, 0), live, { basePrice: 0.05 });
    expect(plan.converged).toBe(true);
    const sl = shoppingList(plan, rng(7), 6000);
    expect(sl.unfinished).toBe(0);
    const mc = Object.entries(sl.counts).reduce((a, [n, c]) => a + c * (n === "Base" ? 0.05 : live[n]!.divine), 0);
    expect(mc / plan.expectedCost).toBeGreaterThan(0.9);
    expect(mc / plan.expectedCost).toBeLessThan(1.1);
  });

  it("uncertainty comes from the steps the plan uses", () => {
    const plan = optimize(data, goalOf(0, 0), live, { basePrice: 0.05 });
    expect(plan.uncertain).toBe(plan.reasons.length > 0);
    for (const r of plan.reasons) expect(r).toMatch(/: /);
  });

  // Regression against the real engine (review: tier-restricted targets were 3x off on single steps).
  for (const [name, minL, minF, ess] of [["all tiers", 0, 0, false], ["high tiers", 46, 46, false], ["essences", 0, 24, true]] as const) {
    it(`real-engine simulation agrees with the plan (${name})`, () => {
      const goal = goalOf(minL, minF);
      const plan = optimize(data, goal, live, { basePrice: 0.05, ...(ess ? { essences, essenceText } : {}) });
      const sim = realEngineCost(goal, plan, 600, 11);
      expect(sim.unknown).toBe(0);
      expect(sim.errors).toBe(0);
      expect(sim.cost / plan.expectedCost).toBeGreaterThan(0.8);
      expect(sim.cost / plan.expectedCost).toBeLessThan(1.2);
    }, 120000);
  }
});
