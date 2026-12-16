import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { seededRng } from "../engine/rng";
import { alchemySample, annul, augment, chaos, exalt, pick, regal, transmute, type Tier } from "../engine/currency";
import { annulDesecrated, fracture, greaterExalt, whittlingChaos } from "../engine/omens";
import { desecrate, revealPool, type BoneKind } from "../engine/desecration";
import { applyMark, MATERIALS, reforge, reforgeSample } from "../engine/reforge";
import { applyEssence, type EssenceTable } from "../engine/essence";
import { vaal, vaalRerollSample } from "../engine/corruption";
import { eligibleMods } from "../engine/pool";
import { DEAD, optimize as optimizeAll, isUnconfirmedRule, pricesFromCurrency, shoppingList, START, weightSensitivity, type Goal, type Plan } from "../engine/optimizer";
// These tests check every mechanic, including the community-sourced ones that the app leaves out by default.
const optimize = (...a: Parameters<typeof optimizeAll>) => optimizeAll(a[0], a[1], a[2], { verifiedOnly: false, ...a[3] });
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
const rng = (seed = 1) => seededRng(seed);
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
  const mk: string[] = [];
  const LOW = Math.min(...goal.targets.flatMap((t) => t.mods.map((id) => data.mods[id]!.level)));
  const tg = goal.targets.map((t) => new Set(t.mods.flatMap((id) => data.mods[id]!.groups)));
  for (const m of it.mods) {
    const def = data.mods[m.id]!;
    if (m.mark) { mk.push(m.mark.kind === "bloodmark" ? `b:${m.mark.vial}` : `${def.affix[0]}${m.mark.minLevel ?? 0}`); continue; }
    if (m.unrevealed) { d = `U${def.affix[0]}${m.unrevealed.minLevel ? "a" : ""}${m.unrevealed.lord ?? ""}`; continue; }
    const t = goal.targets.findIndex((g) => g.mods.includes(m.id));
    if (t >= 0) { mask |= 1 << t; if (m.fractured) frac |= 1 << t; if (m.desecrated) d = `T${t}`; continue; }
    if (m.desecrated) {
      if (tg.some((g) => def.groups.some((x) => g.has(x)))) return "DESECRATED_BLOCKER"; // not a model state: counts as unknown
      d = `F${def.affix[0]}H`; continue; // model: a missed reveal counts as a high non-blocking mod
    }
    const b = tg.findIndex((g) => def.groups.some((x) => g.has(x)));
    if (b >= 0) { if (m.fractured) return DEAD; blk |= 1 << b; if (def.level < LOW) blkLow |= 1 << b; continue; }
    const side = def.affix === "prefix" ? 0 : 1;
    if (m.fractured) ff[side]!++; else f[side * 2 + (def.level < LOW ? 0 : 1)]!++;
  }
  if (it.corrupted && !(mask === (1 << goal.targets.length) - 1 && it.rarity === "rare")) return DEAD; // corrupted miss: lost
  return `${it.rarity === "magic" ? "M" : "R"}|${mask}|${frac}|${blk}.${blkLow}|${f.join(",")}|${ff.join(",")}|${d}${mk.length ? `|${mk.sort().join(",")}` : ""}`;
}

const LORDS: Record<string, AbyssLord> = { Liege: "amanamu", Blackblooded: "kurgal", Sovereign: "ulaman" };
/** Follow the plan, but apply every step with the real engine on concrete items. Returns mean cost per finished item. */
function realEngineCost(goal: Goal, plan: Plan, runs: number, seed: number, _prices?: unknown): { cost: number; unknown: number; errors: number } {
  const r = rng(seed);
  const tierOf = (n: string): Tier => (n.startsWith("Greater") ? "greater" : n.startsWith("Perfect") ? "perfect" : "normal");
  const sideOf = (n: string): Affix | undefined => (n.includes("Sinistral") ? "prefix" : n.includes("Dextral") ? "suffix" : undefined);
  const tg = goal.targets.map((t) => new Set(t.mods.flatMap((id) => data.mods[id]!.groups)));
  const apply = (name: string, it: Item): Item => {
    const parts = name.split(" + ");
    const orb = parts[0]!;
    const t = tierOf(orb), a = sideOf(name);
    if (orb === "Orb of Alchemy") return alchemySample(data, it, r).item;
    if (orb === "Reforge at the Reforging Bench") return reforgeSample(data, it, r).item;
    const markOn = /^(.*) on (?:the (low|high) mod blocking (.*)|a (low|high) (prefix|suffix) \(non-target\))$/.exec(name);
    if (markOn) {
      const LOW = Math.min(...goal.targets.flatMap((x) => x.mods.map((id) => data.mods[id]!.level)));
      const lowWanted = (markOn[2] ?? markOn[4]) === "low";
      const cands = it.mods.filter((m) => {
        const def = data.mods[m.id]!;
        if (m.fractured || m.mark || m.desecrated || m.unrevealed || goal.targets.some((x) => x.mods.includes(m.id)) || (def.level < LOW) !== lowWanted) return false;
        if (markOn[3]) { const ti = goal.targets.findIndex((x) => x.label === markOn[3]); return def.groups.some((g) => tg[ti]!.has(g)); }
        return def.affix === markOn[5] && !tg.some((g) => def.groups.some((x) => g.has(x)));
      });
      if (!cands.length) throw new Error(`no mod for ${name}`);
      return applyMark(data, it, markOn[1]!, cands[0]!.id).item;
    }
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
    else if (orb === "Vaal Orb") {
      const v = vaal(data, it);
      if (r() < v.reroll) return vaalRerollSample(data, it, r).item;
      const fixed = v.outcomes.map((o) => ({ ...o, p: o.p / (1 - v.reroll) }));
      return pick(fixed, r).item;
    }
    else res = applyEssence(data, essences, orb, essenceText[orb]!, it, a ? { removeAffix: a } : {});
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
    const sens = weightSensitivity(data, goal, live, { basePrice: 0.05, verifiedOnly: false });
    expect(sens.map((x) => x.factor)).toEqual([0.2, 1, 5]);
    expect(sens[1]!.expectedCost).toBeCloseTo(plan.expectedCost, 6);
    for (const x of sens) expect(Number.isFinite(x.expectedCost)).toBe(true);
  });

  it("verified-only mode (the app default) never offers a step that rests on a community rule", () => {
    const goal = goalOf(0, 0);
    const plan = optimizeAll(data, goal, live, { basePrice: 0.05, includeAllActions: true });
    const all = optimize(data, goal, live, { basePrice: 0.05, includeAllActions: true });
    const names = new Set<string>();
    for (const steps of Object.values(plan.allActions!)) for (const st of steps) {
      for (const f of st.flags) expect(isUnconfirmedRule(f)).toBe(false);
      names.add(st.action);
    }
    expect(names.size).toBeGreaterThan(5);
    for (const n of names) expect(n).not.toMatch(/Vaal|Collarbone|Jawbone|Rib|Cranium|Reforg|Reveal|Bloodmark|Whittling \+ .*Erasure| on (the|a) /);
    // a step without any flag can still lead somewhere unconfirmed: no reachable state may carry a reforging mark
    for (const s of Object.values(plan.states)) expect(s?.mk).toBeUndefined();
    // a step without any flag can still lead somewhere unconfirmed: no reachable state may carry a reforging mark
    for (const s of Object.values(plan.states)) expect(s?.mk).toBeUndefined();
    // leaving methods out can only cost the same or more
    expect(plan.expectedCost).toBeGreaterThanOrEqual(all.expectedCost - 1e-6);
    expect(Number.isFinite(plan.expectedCost)).toBe(true);
  });

  it("an unreachable goal costs Infinity", () => {
    const fireOnRing = Object.keys(data.mods).find((id) => id.startsWith("AddedFireDamageIfBlockedRecently"))!;
    const plan = optimize(data, { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "x", mods: [fireOnRing] }] }, live, { basePrice: 0.05 });
    expect(plan.expectedCost).toBe(Infinity);
  });

  /** Compare one optimizer action on the abstract state of `item` with the engine's exact result on `item`. */
  const oneStep = (goal: Goal, item: Item, action: string, engine: (it: Item) => { item: Item; p: number }[], given?: Plan) => {
    const plan = given ?? optimize(data, goal, live, { basePrice: 0.05, includeAllActions: true });
    const k = abs(goal, item);
    const st = plan.allActions![k]?.find((x) => x.action === action);
    expect(st, `${action} offered on ${k}`).toBeDefined();
    const exact = new Map<string, number>();
    for (const o of engine(item)) { const kk = abs(goal, o.item); exact.set(kk, (exact.get(kk) ?? 0) + o.p); }
    for (const n of st!.next) expect(n.p, n.key).toBeCloseTo(exact.get(n.key) ?? 0, 9);
    for (const [kk, p] of exact) expect(st!.next.find((n) => n.key === kk)?.p ?? 0, kk).toBeCloseTo(p, 9);
    return st!;
  };
  const lowSuffix = pool.find((e) => e.affix === "suffix" && data.mods[e.modId]!.level < 46 && !fire.includes(e.modId) && !/Resist/.test(e.modId))!.modId;

  it("Whittling with one low mod matches the engine exactly", () => {
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }, { id: lowSuffix }] };
    const st = oneStep(goalOf(46, 46), item, "Chaos Orb + Whittling", (it) => whittlingChaos(data, it).outcomes);
    expect(st.flags.some((f) => /worst case/.test(f))).toBe(false);
  });

  it("Whittling with no known-lowest mod assumes the worst alternative (review finding)", () => {
    const goal = goalOf(46, 46);
    const plan = optimize(data, goal, live, { basePrice: 0.05, includeAllActions: true });
    const highSuffix = pool.find((e) => e.affix === "suffix" && data.mods[e.modId]!.level >= 46 && !fire.includes(e.modId) && !/Resist/.test(e.modId))!.modId;
    const k = abs(goal, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }, { id: highSuffix }] });
    const st = plan.allActions![k]!.find((x) => x.action === "Chaos Orb + Whittling")!;
    expect(st.flags.some((f) => /worst case/.test(f))).toBe(true);
  });

  it("bones (with lord and Necromancy omens) and Light match the engine exactly", () => {
    const goal: Goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "Ulaman res", mods: ["AbyssModArmourJewelleryUlamanSuffixLightningChaosResistance"] }] };
    const full: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }, { id: lowSuffix }, ...pool.filter((e) => e.affix === "prefix" && !life.includes(e.modId)).slice(0, 1).map((e) => ({ id: e.modId }))] };
    oneStep(goal, full, "Preserved Collarbone", (it) => desecrate(data, it, { kind: "collarbone", tier: "preserved" }).outcomes);
    oneStep(goal, full, "Preserved Collarbone + the Sovereign + Dextral Necromancy", (it) => desecrate(data, it, { kind: "collarbone", tier: "preserved" }, { lord: "ulaman", affix: "suffix" }).outcomes);
    const withDes: Item = { ...full, mods: [...full.mods, { id: "AbyssModRingAmuletUlamanSuffixSkillSpeed", desecrated: true }] };
    oneStep(goal, withDes, "Orb of Annulment + Light", (it) => annulDesecrated(data, it).outcomes);
  });

  it("marking and reforging (Forgemark and Bloodmark) match the engine exactly", () => {
    const goal = goalOf(46, 46);
    const plain: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }, { id: lowSuffix }] };
    const plan = optimize(data, goal, live, { basePrice: 0.05, includeAllActions: true });
    for (const mat of ["Vermilion Gold", "Auric Gold", "Bloodvial of Rithva"]) {
      const marked = applyMark(data, plain, mat, lowSuffix).item;
      // the marking step itself
      const label = `${mat} on a low suffix (non-target)`;
      const st = plan.allActions![abs(goal, plain)]!.find((x) => x.action === label);
      expect(st, label).toBeDefined();
      expect(st!.next).toEqual([{ key: abs(goal, marked), p: 1 }]);
      oneStep(goal, marked, "Reforge at the Reforging Bench", (it) => reforge(data, it).outcomes, plan);
    }
  });

  it("replace essences with Sinistral / Dextral Crystallisation match the engine exactly", () => {
    const goal: Goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "mana %", mods: ["EssenceIncreasedManaPercent1"] }] };
    const plan = optimize(data, goal, live, { basePrice: 0.05, includeAllActions: true, essences, essenceText });
    const prefixFiller = pool.find((e) => e.affix === "prefix" && !life.includes(e.modId) && !data.mods[e.modId]!.groups.some((g) => data.mods["EssenceIncreasedManaPercent1"]!.groups.includes(g)))!.modId;
    const highSuffix = pool.find((e) => e.affix === "suffix" && data.mods[e.modId]!.level >= 46 && !/Resist/.test(e.modId))!.modId;
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }, { id: prefixFiller }, { id: lowSuffix }, { id: highSuffix }] };
    const name = "Perfect Essence of the Mind";
    for (const [omen, a] of [[undefined, undefined], ["Sinistral", "prefix"], ["Dextral", "suffix"]] as const)
      oneStep(goal, item, omen ? `${name} + ${omen} Crystallisation` : name,
        (it) => applyEssence(data, essences, name, essenceText[name]!, it, a ? { removeAffix: a } : {}).outcomes, plan);
    // Essence of the Breach is not "Alloy, Perfect or Corrupted": no Crystallisation variant.
    for (const steps of Object.values(plan.allActions!)) for (const st of steps) expect(st.action).not.toMatch(/(Abyss|Breach) \+ .*Crystallisation/);
  });

  it("Vaal Orb as a last gamble matches sampled engine results", () => {
    const goal = goalOf(0, 0);
    const plan = optimize(data, goal, live, { basePrice: 0.05, includeAllActions: true });
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "IncreasedLife8" }, { id: lowSuffix }] };
    const st = plan.allActions![abs(goal, item)]!.find((x) => x.action === "Vaal Orb")!;
    expect(st).toBeDefined();
    const pGoal = st.next.filter((n) => n.key !== DEAD).reduce((a, n) => a + n.p, 0);
    const r = rng(99); const N = 20000; let hit = 0;
    for (let i = 0; i < N; i++) {
      const reroll = Math.min(0.25, vaal(data, item).reroll); // the optimizer's conservative chance (1/3 on rings is only assumed)
      const out = r() < reroll ? vaalRerollSample(data, item, r).item : item; // non-reroll outcomes keep the mods (a miss here)
      if (abs(goal, { ...out, corrupted: true }) !== DEAD) hit++;
    }
    const se = Math.sqrt(pGoal * (1 - pGoal) / N);
    expect(Math.abs(hit / N - pGoal)).toBeLessThan(4 * se + 1e-9);
    // never offered with an unrevealed desecrated mod or with marks
    let checked = 0;
    for (const [k, steps] of Object.entries(plan.allActions!)) {
      const parts = k.split("|");
      if (parts[6]?.startsWith("U") || parts[7]) { checked++; expect(steps.some((x) => x.action === "Vaal Orb"), k).toBe(false); }
    }
    expect(checked).toBeGreaterThan(0);
    console.log("VAAL one-step", pGoal.toFixed(4), (hit / N).toFixed(4));
  });

  // 3 and 4 targets: the reforging savings measured on the model, checked by following the plan with the real engine.
  const cold = by(/^ColdResistance$/), light = by(/^LightningResistance$/);
  const noReforge = Object.keys(MATERIALS);
  for (const [name, goal] of [
    ["3 targets: life, fire, cold >= 46", { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: by(/^IncreasedLife$/, 46) }, { label: "fire", mods: by(/^FireResistance$/, 46) }, { label: "cold", mods: by(/^ColdResistance$/, 46) }] }],
    ["4 targets: any life, fire, cold, lightning", { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "fire", mods: fire }, { label: "cold", mods: cold }, { label: "lightning", mods: light }] }],
  ] as [string, Goal][]) {
    it(`real-engine simulation agrees with the plan (${name}), and reforging saves currency`, () => {
      const plan = optimize(data, goal, live, { basePrice: 0.05 });
      const without = optimize(data, goal, live, { basePrice: 0.05, excluded: noReforge });
      const sim = realEngineCost(goal, plan, 400, 21);
      const save = 1 - plan.expectedCost / without.expectedCost;
      console.log("REGRESSION", name, plan.expectedCost.toFixed(4), sim.cost.toFixed(4), (sim.cost / plan.expectedCost).toFixed(3), "no-reforge", without.expectedCost.toFixed(4), "saving", (100 * save).toFixed(1) + "%");
      expect(sim.unknown).toBe(0);
      expect(sim.errors).toBe(0);
      expect(sim.cost / plan.expectedCost).toBeGreaterThan(0.75);
      expect(sim.cost / plan.expectedCost).toBeLessThan(1.1);
      expect(plan.expectedCost).toBeLessThanOrEqual(without.expectedCost + 1e-9);
    }, 1200000);
  }

  // Regression against the real engine (review: tier-restricted targets were 3x off on single steps).
  const lordGoal: Goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: life }, { label: "Ulaman lightning/chaos res", mods: ["AbyssModArmourJewelleryUlamanSuffixLightningChaosResistance"] }] };
  const whittleGoal: Goal = goalOf(54, 0); // life >= 54 plus any fire res
  // Omens priced cheaply on purpose so the plan uses Whittling, Abyssal Echoes and Light and the follower checks them.
  const cheapOmens = { ...live, "Omen of Whittling": { divine: 0.001, lowVolume: false }, "Omen of Abyssal Echoes": { divine: 0.001, lowVolume: false }, "Omen of Light": { divine: 0.001, lowVolume: false } };
  const omenGoal: Goal = { baseId: ring, itemLevel: 82, targets: [{ label: "life", mods: by(/^IncreasedLife$/, 54) }, { label: "Ulaman res", mods: ["AbyssModArmourJewelleryUlamanSuffixLightningChaosResistance"] }] };
  it("real-engine simulation agrees with the plan (cheap omens: Whittling, Echoes, Light)", () => {
    const plan = optimize(data, omenGoal, cheapOmens, { basePrice: 0.05 });
    const reach = new Set<string>(); const seen = new Set([START]); const st = [START];
    while (st.length) { const s = plan.policy[st.pop()!]; if (!s) continue; reach.add(s.action); for (const n of s.next) if (!seen.has(n.key)) { seen.add(n.key); st.push(n.key); } }
    const used = [...reach].filter((a) => /Whittling|Echoes|Light/.test(a));
    expect(used.some((a) => /Whittling/.test(a))).toBe(true);
    expect(used.some((a) => /Echoes/.test(a))).toBe(true);
    const sim = realEngineCost(omenGoal, plan, 600, 13, cheapOmens);
    console.log("REGRESSION cheap omens", plan.expectedCost.toFixed(4), sim.cost.toFixed(4), (sim.cost / plan.expectedCost).toFixed(3), used.join(", "));
    expect(sim.unknown).toBe(0);
    expect(sim.errors).toBe(0);
    expect(sim.cost / plan.expectedCost).toBeGreaterThan(0.75);
    expect(sim.cost / plan.expectedCost).toBeLessThan(1.1);
  }, 600000);

  for (const [name, goal, ess] of [["all tiers", goalOf(0, 0), false], ["high tiers", goalOf(46, 46), false], ["essences", goalOf(0, 24), true],
    ["desecration with a lord mod", lordGoal, false], ["life >= 54 + any fire res", whittleGoal, false]] as const) {
    it(`real-engine simulation agrees with the plan (${name})`, () => {
      const plan = optimize(data, goal, live, { basePrice: 0.05, ...(ess ? { essences, essenceText } : {}) });
      const sim = realEngineCost(goal, plan, 600, 11);
      console.log("REGRESSION", name, plan.expectedCost.toFixed(4), sim.cost.toFixed(4), (sim.cost / plan.expectedCost).toFixed(3), plan.policy[START]!.action,
        [...new Set(Object.values(plan.policy).map((x) => x.action))].join(", "));
      expect(sim.unknown).toBe(0);
      expect(sim.errors).toBe(0);
      // The model is known to be pessimistic (fillers have no mod groups; measured up to ~16% with reforging), so the
      // lower bound is 0.75. Any optimism beyond sampling noise fails at 1.1.
      expect(sim.cost / plan.expectedCost).toBeGreaterThan(0.75);
      expect(sim.cost / plan.expectedCost).toBeLessThan(1.1);
    }, 120000);
  }
});
