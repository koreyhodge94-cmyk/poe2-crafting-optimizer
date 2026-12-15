import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findBase, loadGameData } from "../engine/data";
import { alchemySample, annul, augment, chaos, exalt, pick, regal, transmute, type Tier } from "../engine/currency";
import { annulDesecrated, fracture, greaterExalt, whittlingChaos } from "../engine/omens";
import { desecrate, revealPool, type BoneKind } from "../engine/desecration";
import { applyEssence, type EssenceTable } from "../engine/essence";
import { eligibleMods } from "../engine/pool";
import { DEAD, optimize, pricesFromCurrency, shoppingList, START, weightSensitivity, type Goal, type Plan } from "../engine/optimizer";
import type { AbyssLord, Affix, BoneTier, Item } from "../engine/types";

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
  let mask = 0, frac = 0, blk = 0, blkLow = 0;
  const f = [0, 0, 0, 0], ff = [0, 0];
  let d = "-";
  const LOW = Math.min(...goal.targets.flatMap((t) => t.mods.map((id) => data.mods[id]!.level)));
  const tg = goal.targets.map((t) => new Set(t.mods.flatMap((id) => data.mods[id]!.groups)));
  for (const m of it.mods) {
    const def = data.mods[m.id]!;
    if (m.unrevealed) { d = `U${def.affix[0]}${m.unrevealed.minLevel ? "a" : ""}${m.unrevealed.lord ?? ""}`; continue; }
    const t = goal.targets.findIndex((g) => g.mods.includes(m.id));
    if (t >= 0) { mask |= 1 << t; if (m.fractured) frac |= 1 << t; if (m.desecrated) d = `T${t}`; continue; }
    if (m.desecrated) { d = `F${def.affix[0]}H`; continue; } // model: a missed reveal counts as a high non-blocking mod
    const b = tg.findIndex((g) => def.groups.some((x) => g.has(x)));
    if (b >= 0) { if (m.fractured) return DEAD; blk |= 1 << b; if (def.level < LOW) blkLow |= 1 << b; continue; }
    const side = def.affix === "prefix" ? 0 : 1;
    if (m.fractured) ff[side]!++; else f[side * 2 + (def.level < LOW ? 0 : 1)]!++;
  }
  return `${it.rarity === "magic" ? "M" : "R"}|${mask}|${frac}|${blk}.${blkLow}|${f.join(",")}|${ff.join(",")}|${d}`;
}

const LORDS: Record<string, AbyssLord> = { Liege: "amanamu", Blackblooded: "kurgal", Sovereign: "ulaman" };
/** Follow the plan, but apply every step with the real engine on concrete items. Returns mean cost per finished item. */
function realEngineCost(goal: Goal, plan: Plan, runs: number, seed: number): { cost: number; unknown: number; errors: number } {
  const r = rng(seed);
  const tierOf = (n: string): Tier => (n.startsWith("Greater") ? "greater" : n.startsWith("Perfect") ? "perfect" : "normal");
  const sideOf = (n: string): Affix | undefined => (n.includes("Sinistral") ? "prefix" : n.includes("Dextral") ? "suffix" : undefined);
  const tg = goal.targets.map((t) => new Set(t.mods.flatMap((id) => data.mods[id]!.groups)));
  const apply = (name: string, it: Item): Item => {
    const parts = name.split(" + ");
    const orb = parts[0]!;
    const t = tierOf(orb), a = sideOf(name);
    if (orb === "Orb of Alchemy") return alchemySample(data, it, r).item;
    if (orb.startsWith("Reveal")) {
      // Sample the actual options and take the plan's preferred wanted mod, else a non-blocking option.
      const { pool, lordPool } = revealPool(data, it);
      const from = lordPool.length ? lordPool : pool;
      const order = /\(take (.*)\)/.exec(name)?.[1]?.split(" over ") ?? goal.targets.map((x) => x.label);
      const draw = () => {
        const opts: string[] = [];
        let avail = [...from];
        for (let k = 0; k < 3 && avail.length; k++) {
          const tot = avail.reduce((s, e) => s + e.weight, 0);
          let x = r() * tot;
          const e = avail.find((y) => (x -= y.weight) < 0) ?? avail[avail.length - 1]!;
          opts.push(e.modId);
          avail = avail.filter((y) => y.modId !== e.modId);
        }
        return opts;
      };
      const sets = name.includes("Abyssal Echoes") ? [...draw(), ...draw()] : draw();
      const rank = (id: string) => { const i = order.findIndex((lbl) => goal.targets.find((x) => x.label === lbl)!.mods.includes(id)); return i < 0 ? 99 : i; };
      const nonBlock = (id: string) => !tg.some((g) => data.mods[id]!.groups.some((x) => g.has(x)));
      const choice = [...sets].sort((x, y) => rank(x) - rank(y))[0]!;
      const pickId = rank(choice) < 99 ? choice : sets.find(nonBlock) ?? choice;
      return { ...it, mods: it.mods.map((m) => (m.unrevealed ? { id: pickId, desecrated: true } : m)) };
    }
    const boneKinds: Record<string, BoneKind> = { Jawbone: "jawbone", Rib: "rib", Collarbone: "collarbone", Cranium: "cranium" };
    const bk = Object.keys(boneKinds).find((k) => orb.endsWith(k));
    let res;
    if (bk) {
      const lord = parts.map((p) => LORDS[p.replace(/^the /, "")]).find(Boolean);
      res = desecrate(data, it, { kind: boneKinds[bk]!, tier: orb.split(" ")[0]!.toLowerCase() as BoneTier }, { ...(lord ? { lord } : {}), ...(a ? { affix: a } : {}) });
    } else if (orb.endsWith("Transmutation")) res = transmute(data, it, { tier: t });
    else if (orb.endsWith("Augmentation")) res = augment(data, it, { tier: t });
    else if (orb.endsWith("Regal Orb")) res = regal(data, it, { tier: t });
    else if (orb.endsWith("Exalted Orb")) res = name.includes("Greater Exaltation") ? greaterExalt(data, it, { tier: t, affix: a }) : exalt(data, it, { tier: t, affix: a });
    else if (orb.endsWith("Chaos Orb")) res = name.includes("Whittling") ? whittlingChaos(data, it, { tier: t, affix: a }) : chaos(data, it, { tier: t, affix: a });
    else if (orb === "Orb of Annulment") res = name.includes("Light") ? annulDesecrated(data, it) : annul(data, it, { affix: a });
    else if (orb === "Fracturing Orb") res = fracture(data, it);
    else res = applyEssence(data, essences, orb, essenceText[orb]!, it);
    return pick(res.outcomes, r).item;
  };
  let total = 0, unknown = 0, errors = 0;
  for (let run = 0; run < runs; run++) {
    let it: Item | null = null;
    for (let step = 0; step < 50000; step++) {
      const k = it ? abs(goal, it) : START;
      const st0 = plan.states[k];
      if (it && st0 && st0.mask === (1 << goal.targets.length) - 1 && it.rarity === "rare" && st0.d.k !== "unrevealed") break;
      const st = plan.policy[k];
      if (!st) { unknown++; it = null; continue; }
      if (st.next.length === 0) { it = null; continue; }
      total += st.cost;
      try { it = apply(st.action, it ?? { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] }); } catch (e) { errors++; if (errors < 3) console.log(st.action, String(e)); it = null; }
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
    expect(k).toMatch(/^R\|1\|0\|2\./);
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

  it("weight sensitivity re-solves with the unknown weight scaled, and factor 1 is the plan itself", () => {
    const goal: Goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "Ulaman res", mods: ["AbyssModArmourJewelleryUlamanSuffixLightningChaosResistance"] }] };
    const plan = optimize(data, goal, live, { basePrice: 0.05 });
    expect(plan.unknownWeights).toBe(true);
    const sens = weightSensitivity(data, goal, live, { basePrice: 0.05 });
    expect(sens.map((x) => x.factor)).toEqual([0.2, 1, 5]);
    expect(sens[1]!.expectedCost).toBeCloseTo(plan.expectedCost, 6);
    for (const x of sens) expect(Number.isFinite(x.expectedCost)).toBe(true);
  });

  // Regression against the real engine (review: tier-restricted targets were 3x off on single steps).
  const lordGoal: Goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "Ulaman lightning/chaos res", mods: ["AbyssModArmourJewelleryUlamanSuffixLightningChaosResistance"] }] };
  const whittleGoal: Goal = goalOf(54, 0);
  for (const [name, goal, ess] of [["all tiers", goalOf(0, 0), false], ["high tiers", goalOf(46, 46), false], ["essences", goalOf(0, 24), true],
    ["desecration with a lord mod", lordGoal, false], ["top-tier life only", whittleGoal, false]] as const) {
    it(`real-engine simulation agrees with the plan (${name})`, () => {
      const plan = optimize(data, goal, live, { basePrice: 0.05, ...(ess ? { essences, essenceText } : {}) });
      const sim = realEngineCost(goal, plan, 600, 11);
      console.log("REGRESSION", name, plan.expectedCost.toFixed(4), sim.cost.toFixed(4), (sim.cost / plan.expectedCost).toFixed(3), plan.policy[START]!.action,
        [...new Set(Object.values(plan.policy).map((x) => x.action.split(" + ")[0]))].join(", "));
      expect(sim.unknown).toBe(0);
      expect(sim.errors).toBe(0);
      expect(sim.cost / plan.expectedCost).toBeGreaterThan(0.8);
      expect(sim.cost / plan.expectedCost).toBeLessThan(1.2);
    }, 120000);
  }
});
