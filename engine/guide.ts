// Turns an optimizer plan into a readable guide: summary, shopping list, and the situations a player will meet in
// the order they usually come up, each with the step to take and what can happen next. Pure (browser and Node).
// Spec: docs/guide.md

import type { GameData } from "./types";
import { DEAD, lowLevel, START, type Goal, type Plan, type Prices, type S } from "./optimizer";

export interface ShoppingLine { name: string; unitPrice: number; average: number; p90: number; averageCost: number; thinMarket: boolean }
export interface Outcome { text: string; p: number }
export interface Situation {
  key: string;
  visitChance: number;   // share of crafts that pass through this situation at least once
  order: number;         // average step number when first reached (for sorting)
  item: string[];        // what the item looks like
  action: string;
  uses: string[];
  stepCost: number;
  outcomes: Outcome[];   // what can happen, grouped, most likely first
  flags: string[];
}
/** One line of "the plan in short": what the plan does with an item of this rarity and this many wanted mods. */
export interface Phase {
  rarity: "normal" | "magic" | "rare";
  have: number;                 // wanted mods on the item
  reach: number;                // share of crafts that get here at least once
  actions: { name: string; share: number }[]; // what the plan does here, most common first (share of visits)
  startOver: number;            // share of arrivals at this stage that end in starting over (per arrival, not per orb used)
}
export interface Guide {
  expectedCost: number;          // average currency spent (the plan's own value minus the time cost of new bases)
  restartEffort: number;         // divines of 'your time' the plan charged for each new base
  /** For each action on an item that already has a wanted mod: how often per craft, and the share whose result the plan throws away. */
  binnedAfter: { action: string; perCraft: number; share: number }[];
  costPercentiles: { p50: number; p90: number; p99: number };
  bases: { average: number; p90: number };
  successRate: number;
  shopping: ShoppingLine[];
  situations: Situation[];
  phases: Phase[];
  lowLevel: number;
  uncertain: boolean;
  reasons: string[];
  notes: string[];
}

const START_OVER = "\u0000start over";
const popcount = (m: number) => { let c = 0; for (let x = m; x > 0; x &= x - 1) c++; return c; };
const pct = (xs: number[], q: number) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]!; };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Plain-language description of an abstract item state. */
export function describeState(goal: Goal, s: S, low: number): string[] {
  if (s.mask < 0) return ["This item can't reach your goal any more (a fractured wrong tier, or it was corrupted). Start over."];
  const out: string[] = [s.magic ? "Magic item" : "Rare item"];
  const T = goal.targets.length;
  const has: string[] = [], missing: string[] = [];
  for (let i = 0; i < T; i++) {
    const lbl = goal.targets[i]!.label;
    if (s.mask & (1 << i)) has.push(`${lbl}${s.frac & (1 << i) ? " (fractured)" : ""}${s.d.k === "target" && s.d.t === i ? " (desecrated)" : ""}`);
    else if (s.blk & (1 << i)) missing.push(`${lbl}: blocked by a tier you don't want${s.blkLow & (1 << i) ? ` (level below ${low})` : ""}`);
    else missing.push(lbl);
  }
  if (has.length) out.push(`Has: ${has.join(", ")}`);
  if (missing.length) out.push(`Missing: ${missing.join("; ")}`);
  for (const [side, lo, hi, fr] of [["prefix", s.f[0], s.f[1], s.ff[0]], ["suffix", s.f[2], s.f[3], s.ff[1]]] as const) {
    const parts: string[] = [];
    if (lo + hi) parts.push(`${lo + hi} (${!hi ? `all below level ${low}` : !lo ? `all level ${low}+` : `${lo} below level ${low}, ${hi} level ${low}+`})`);
    if (fr) parts.push(`${fr} fractured`);
    if (parts.length) out.push(`Other ${side}es: ${parts.join(", ")}`);
  }
  const d = s.d;
  if (d.k === "unrevealed") out.push(`Unrevealed desecrated ${d.side}${d.ancient ? " (Ancient bone)" : ""}${d.lord ? ` (${d.lord[0]!.toUpperCase()}${d.lord.slice(1)} omen)` : ""}`);
  if (d.k === "filler") out.push(`One other ${d.side} is a desecrated mod`);
  for (const m of s.mk ?? []) {
    if (m[0] === "b") out.push(`Bloodmark (${m.slice(2)}) on a suffix`);
    else out.push(`${m.slice(1) === "50" ? "Perfect " : m.slice(1) === "35" ? "Greater " : ""}Forgemark on a ${m[0] === "p" ? "prefix" : "suffix"}`);
  }
  if (!has.length && !missing.length) out.push("No modifiers yet");
  return out;
}

/** A Vaal Orb hit: the plan only tracks that the item ends on the goal (its other mods may be rerolled too). */
export const VAAL_HIT = "hits: the item ends with every mod you wanted (and is now corrupted)";

/** What changed between two states, in a few words. */
export function describeChange(goal: Goal, a: S | undefined, b: S, low?: number): string {
  if (b.mask < 0) return "the item can no longer reach the goal: start over";
  const T = goal.targets.length;
  const bits: string[] = [];
  if (a?.magic && !b.magic) bits.push("becomes rare");
  for (let i = 0; i < T; i++) {
    const lbl = goal.targets[i]!.label;
    const had = a ? a.mask & (1 << i) : 0, has = b.mask & (1 << i);
    if (has && !had) bits.push(`${b.frac & (1 << i) ? "fractures in" : "adds"} ${lbl}`);
    if (had && !has) bits.push(`loses ${lbl}`);
    if (has && had && b.frac & (1 << i) && !(a!.frac & (1 << i))) bits.push(`fractures ${lbl}`);
    const wasB = a ? a.blk & (1 << i) : 0, isB = b.blk & (1 << i);
    if (isB && !wasB) bits.push(`a wrong tier of ${lbl} blocks it${low === undefined ? "" : b.blkLow & (1 << i) ? ` (level below ${low})` : ` (level ${low}+)`}`);
    if (wasB && !isB) bits.push(`removes the tier blocking ${lbl}`);
  }
  // f: prefix low, prefix high, suffix low, suffix high; then fractured prefix, fractured suffix
  const fa = a ? [...a.f, ...a.ff] : [0, 0, 0, 0, 0, 0];
  const fb = [...b.f, ...b.ff];
  const lvl = (j: number) => (low === undefined || j >= 4 ? "" : j % 2 === 0 ? ` (level below ${low})` : ` (level ${low}+)`);
  const names = ["prefix", "prefix", "suffix", "suffix", "fractured prefix", "fractured suffix"];
  // Fracturing Orb on a filler: one unfractured count drops and the matching fractured count rises by the same amount.
  for (const side of [0, 1]) {
    const gained = fb[4 + side]! - fa[4 + side]!;
    for (const j of [side * 2, side * 2 + 1]) {
      const lost = fa[j]! - fb[j]!;
      if (gained > 0 && lost === gained) { bits.push(`fractures ${gained === 1 ? "a" : gained} ${names[j]}${gained > 1 ? "es" : ""} you don't need${lvl(j)}`); fa[j] = fb[j]!; fa[4 + side] = fb[4 + side]!; break; }
    }
  }
  fb.forEach((n, j) => {
    const dlt = n - fa[j]!;
    const what = (k: number) => `${k === 1 ? "a" : k} ${names[j]}${k > 1 ? "es" : ""} you don't need${lvl(j)}`;
    if (dlt > 0) bits.push(`${j >= 4 ? "fractures in" : "adds"} ${what(dlt)}`);
    if (dlt < 0 && j < 4) bits.push(`removes ${what(-dlt)}`);
  });
  const dk = (x: S | undefined) => x?.d.k ?? "none";
  if (dk(b) === "unrevealed" && dk(a) !== "unrevealed") bits.push("adds an unrevealed desecrated mod");
  if (dk(a) === "unrevealed" && dk(b) === "filler") bits.push("reveals a mod you don't need");
  if (dk(a) === "filler" && dk(b) === "none") bits.push("removes the desecrated mod");
  const ma = a?.mk?.length ?? 0, mb = b.mk?.length ?? 0;
  if (mb > ma) bits.push("marks the mod");
  return bits.length ? bits.join(", ") : "no change you care about";
}

/** Build the guide by following the plan many times (Monte Carlo) from a fresh base. */
export function buildGuide(data: GameData, goal: Goal, plan: Plan, prices: Prices, basePrice: number, rng: () => number, runs = 20000, minVisit = 0.005, restartEffort = 0): Guide {
  const ALL = (1 << goal.targets.length) - 1;
  const isGoal = (s: S | undefined) => !!s && s.mask === ALL && !s.magic && s.d.k !== "unrevealed";
  const costs: number[] = [];
  const baseCounts: number[] = [];
  const perRun: Record<string, number[]> = {};
  const visits = new Map<string, { n: number; order: number }>();
  // phases: (rarity, wanted mods) -> visits per action, first-visit order
  const phaseStats = new Map<string, { rarity: Phase["rarity"]; have: number; acts: Map<string, number>; total: number; reached: number; order: number; entries: number; restarts: number }>();
  let ok = 0;
  const binStats = new Map<string, { n: number; bin: number }>();
  for (let r = 0; r < runs; r++) {
    let k = START;
    let cost = 0, bases = 0, step = 0;
    const counts: Record<string, number> = {};
    const seen = new Set<string>();
    const seenPhase = new Set<string>();
    let prevPk = "";
    let done = false;
    for (; step < 20000; step++) {
      if (isGoal(plan.states[k])) { done = true; break; }
      const st = plan.policy[k];
      if (k !== START && !seen.has(k)) { seen.add(k); const v = visits.get(k) ?? { n: 0, order: 0 }; v.n++; v.order += step; visits.set(k, v); }
      {
        const s = plan.states[k];
        const rarity: Phase["rarity"] = k === START ? "normal" : s?.magic ? "magic" : "rare";
        const have = s && s.mask > 0 ? popcount(s.mask) : 0;
        if (k !== DEAD && (s ? s.mask >= 0 : k === START)) {
          const pk = `${rarity}|${have}`;
          let ps = phaseStats.get(pk);
          if (!ps) { ps = { rarity, have, acts: new Map(), total: 0, reached: 0, order: 0, entries: 0, restarts: 0 }; phaseStats.set(pk, ps); }
          const name = !st || st.next.length === 0 ? START_OVER : st.action;
          ps.acts.set(name, (ps.acts.get(name) ?? 0) + 1);
          ps.total++;
          if (pk !== prevPk) { ps.entries++; prevPk = pk; }
          if (name === START_OVER) { ps.restarts++; prevPk = ""; }
          if (!seenPhase.has(pk)) { seenPhase.add(pk); ps.reached++; ps.order += step; }
        }
      }
      if (!st || st.next.length === 0) { k = START; continue; }
      if (k === START) { bases++; cost -= restartEffort; } // the plan was solved with base price + effort: count currency only
      cost += st.cost;
      for (const u of st.uses) counts[u] = (counts[u] ?? 0) + 1;
      let x = rng();
      let nk = st.next[st.next.length - 1]!.key;
      for (const n of st.next) { if ((x -= n.p) < 0) { nk = n.key; break; } }
      { const s0 = plan.states[k]; if (s0 && s0.mask > 0) {
        const nst = plan.policy[nk]; const binned = nk === DEAD || !plan.states[nk] || !nst || nst.next.length === 0;
        const b = binStats.get(st.action) ?? { n: 0, bin: 0 }; b.n++; if (binned && !isGoal(plan.states[nk])) b.bin++; binStats.set(st.action, b); } }
      k = nk;
    }
    if (!done) continue;
    ok++;
    costs.push(cost);
    baseCounts.push(bases);
    for (const u of new Set([...Object.keys(perRun), ...Object.keys(counts)])) (perRun[u] ??= []).push(counts[u] ?? 0);
  }
  // runs before a currency was first seen contributed no zero: pad so every list has one entry per finished run
  for (const u of Object.keys(perRun)) while (perRun[u]!.length < ok) perRun[u]!.unshift(0);
  const shopping: ShoppingLine[] = Object.entries(perRun).map(([name, xs]) => {
    const average = xs.reduce((a, b) => a + b, 0) / Math.max(1, ok);
    const unitPrice = prices[name]?.divine ?? 0;
    return { name, unitPrice, average, p90: pct(xs, 0.9), averageCost: average * unitPrice, thinMarket: !!prices[name]?.lowVolume };
  });
  const avgBases = baseCounts.reduce((a, b) => a + b, 0) / Math.max(1, ok);
  shopping.push({ name: "Base item", unitPrice: basePrice, average: avgBases, p90: pct(baseCounts, 0.9), averageCost: avgBases * basePrice, thinMarket: false });
  shopping.sort((a, b) => b.averageCost - a.averageCost);

  const low = lowLevel(data, goal);
  const situations: Situation[] = [];
  const startStep = plan.policy[START];
  if (startStep) situations.push({ key: START, visitChance: 1, order: -1, item: ["A fresh normal base"], action: startStep.action, uses: startStep.uses, stepCost: startStep.cost, outcomes: outcomesOf(goal, plan, undefined, startStep.next, low), flags: startStep.flags });
  for (const [k, v] of visits) {
    const chance = v.n / Math.max(1, ok);
    if (chance < minVisit || k === DEAD) continue;
    const s = plan.states[k]!;
    const st = plan.policy[k]!;
    situations.push({ key: k, visitChance: chance, order: v.order / v.n, item: describeState(goal, s, low), action: st.next.length ? st.action : "Start over with a new base (this item isn't worth more currency)", uses: st.uses, stepCost: st.cost, outcomes: outcomesOf(goal, plan, s, st.next, low, st.action), flags: st.flags });
  }
  situations.sort((a, b) => a.order - b.order);
  const phases: Phase[] = [...phaseStats.values()].filter((p) => p.reached / Math.max(1, runs) >= minVisit)
    .sort((a, b) => a.order / a.reached - b.order / b.reached)
    .map((p) => {
      const acts = [...p.acts].sort((a, b) => b[1] - a[1]);
      return { rarity: p.rarity, have: p.have, reach: p.reached / runs, startOver: p.restarts / Math.max(1, p.entries),
        actions: acts.filter(([n]) => n !== START_OVER).map(([name, c]) => ({ name, share: c / p.total })) };
    });
  return {
    expectedCost: plan.expectedCost - restartEffort * avgBases,
    restartEffort,
    binnedAfter: [...binStats].map(([action, b]) => ({ action, perCraft: b.n / runs, share: b.bin / b.n })).sort((a, b) => b.perCraft * b.share - a.perCraft * a.share),
    costPercentiles: { p50: pct(costs, 0.5), p90: pct(costs, 0.9), p99: pct(costs, 0.99) },
    bases: { average: avgBases, p90: pct(baseCounts, 0.9) },
    successRate: ok / runs,
    shopping,
    situations,
    phases,
    lowLevel: low,
    uncertain: plan.uncertain,
    reasons: plan.reasons,
    notes: plan.notes,
  };
}

function outcomesOf(goal: Goal, plan: Plan, from: S | undefined, next: { key: string; p: number }[], low: number, action = ""): Outcome[] {
  const corrupts = action === "Vaal Orb";
  const byText = new Map<string, number>();
  for (const n of next) {
    const s = plan.states[n.key];
    const text = n.key === DEAD || !s ? (corrupts ? "misses: the item is corrupted and can't be changed again, start over" : "the item can no longer reach the goal: start over")
      : corrupts ? VAAL_HIT : describeChange(goal, from, s, low);
    byText.set(text, (byText.get(text) ?? 0) + n.p);
  }
  return [...byText].map(([text, p]) => ({ text, p })).sort((a, b) => b.p - a.p);
}

export { plural };
