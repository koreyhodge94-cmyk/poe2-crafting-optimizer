// Turns the solver's exact plan (one best action for each of up to hundreds of thousands of item states) into a short
// recipe a person can follow: a few rules "if your item looks like this, do that", using only things a player can see
// on the item (rarity, which of their mods it has, free prefix / suffix slots, unwanted mods, ...).
//
// How: a small decision tree is grown over those visible features. Each leaf (a rule) gets the one action that loses
// the least against the exact plan, where the loss of an action in a state is (its expected cost from there, then
// playing perfectly) minus (the best expected cost there), weighted by how often a craft passes through the state.
// Following the rules is then priced EXACTLY on the same model (fixed-policy evaluation, no sampling), so the
// recipe's cost is known, not guessed. The smallest tree whose cost is within `maxPremium` of the exact plan is used.
//
// Spec: docs/guide.md (recipe section).

import type { Affix } from "./types";
import type { S } from "./optimizer";

/** What the recipe needs from the solver (compact arrays, see optimizer.ts). */
export interface RecipeCtx {
  n: number;
  keys: string[];
  stateAt: (i: number) => S;
  goalAt: Uint8Array;
  AF: Int32Array; AT: Int32Array; AK: Uint8Array; AP: Int32Array; PE: Int32Array; PS: Float64Array;
  ET: Int32Array; EP: Float64Array; AS: Int32Array; AC: Float64Array; AM: Int32Array;
  actionName: (a: number) => string;
  /** the part (alternative) the solver assumed for action a (the worst one) */
  worstPart: (a: number) => number;
  choice: Int32Array;        // exact plan: action per state, -1 = restart
  sccStart: Int32Array;      // states 1.. grouped in strongly connected components, successors first
  room: (s: S, a: Affix) => number;
  targetSide: Affix[];
  targetLabels: string[];
  basePrice: number;
  /** expected cost of taking action a, then playing the exact plan */
  q: (a: number) => number;
  V: Float64Array;           // exact plan's values (V[i] = best expected cost from state i)
  R: number;                 // cost of starting over (exact plan's cost from a fresh base)
}

/** Visible features of an item, in the order they are tried for rules. */
export const FEATURES = ["rarity", "have", "freePrefix", "freeSuffix", "needPrefix", "needSuffix", "wrongTier", "otherMods",
  "lowOther", "otherPrefix", "otherSuffix", "lowPrefix", "lowSuffix", "fractured", "special"] as const;
export type Feature = (typeof FEATURES)[number] | `has:${number}` | `blocked:${number}`;
/** lo <= feature <= hi. rarity: 0 normal, 1 magic, 2 rare. has:t: 1 if the item has wanted mod t. */
export interface Cond { f: Feature; lo: number; hi: number }

export interface RecipeRow {
  id: number;                  // 1-based, in the order a craft usually meets them
  when: Cond[];                // all must hold (empty = any item)
  action: string;              // what to do ("" when restart)
  restart: boolean;            // the rule says: start over with a new base
  visit: number;               // chance a craft passes through this rule at least once (over all attempts)
  next: { to: number | "done" | "restart"; p: number }[]; // where the item goes after the action (rule ids)
}

export interface Recipe {
  rules: number;               // how many rules the tree has
  rows: RecipeRow[];
  expectedCost: number;        // following the recipe exactly, divines (exact on the model)
  optimalCost: number;         // the exact plan, same evaluation
  premium: number;             // expectedCost / optimalCost - 1
  fixed: Int32Array;           // action per state when following the recipe (-1 = restart)
  rowOf: Int32Array;           // rule id per state (0 = none: goal or dead item)
  tried: { rules: number; premium: number }[];
}

const pop = (m: number) => { let c = 0; for (let x = m; x > 0; x &= x - 1) c++; return c; };

function featureNames(T: number): Feature[] {
  return [...FEATURES, ...Array.from({ length: T }, (_, t) => `has:${t}` as Feature), ...Array.from({ length: T }, (_, t) => `blocked:${t}` as Feature)];
}

function featureValues(ctx: RecipeCtx, s: S, i: number): number[] {
  const T = ctx.targetSide.length;
  if (i === 0) return [0, 0, 0, 0, T - ctx.targetSide.filter((x) => x === "suffix").length, ctx.targetSide.filter((x) => x === "suffix").length, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...new Array(2 * T).fill(0)];
  let np = 0, ns = 0, wt = 0;
  for (let t = 0; t < T; t++) {
    if (s.mask & (1 << t)) continue;
    if (ctx.targetSide[t] === "prefix") np++; else ns++;
    if (s.blk & (1 << t)) wt++;
  }
  const other = s.f[0]! + s.f[1]! + s.f[2]! + s.f[3]! + s.ff[0]! + s.ff[1]! + (s.d.k === "filler" ? 1 : 0);
  return [s.magic ? 1 : 2, pop(s.mask), Math.max(0, ctx.room(s, "prefix")), Math.max(0, ctx.room(s, "suffix")), np, ns, wt, other,
    s.f[0]! + s.f[2]!, s.f[0]! + s.f[1]! + s.ff[0]!, s.f[2]! + s.f[3]! + s.ff[1]!, s.f[0]!, s.f[2]!,
    s.frac !== 0 || s.ff[0]! + s.ff[1]! > 0 ? 1 : 0, s.d.k !== "none" || (s.mk?.length ?? 0) > 0 ? 1 : 0,
    ...Array.from({ length: T }, (_, t) => (s.mask & (1 << t) ? 1 : 0)), ...Array.from({ length: T }, (_, t) => (s.blk & (1 << t) ? 1 : 0))];
}

/** Exact cost of always following `fixed` (restart only where it says -1, or on a dead item):
 *  per attempt, a = expected currency spent (base included), s = chance to finish; cost = a / s. */
export function evaluateFixed(ctx: RecipeCtx, fixed: Int32Array, tol = 1e-12, maxSweeps = 20000): { cost: number; ok: boolean } {
  const { n, goalAt, AC, AP, PE, PS, ET, EP, sccStart } = ctx;
  const A = new Float64Array(n), P = new Float64Array(n);
  for (let i = 1; i < n; i++) if (goalAt[i]) P[i] = 1;
  let ok = true;
  const upd = (i: number): number => {
    const act = fixed[i]!;
    if (goalAt[i] || act < 0) return 0;
    const w = ctx.worstPart(act);
    const stay = PS[w]!;
    if (stay >= 1 - 1e-15) { A[i] = Infinity; P[i] = 0; return 0; }
    let a = AC[act]!, p = 0;
    for (let e = PE[w]!, end = PE[w + 1]!; e < end; e++) { const j = ET[e]!; a += EP[e]! * A[j]!; p += EP[e]! * P[j]!; }
    a /= 1 - stay; p /= 1 - stay;
    const d = Math.abs(a - A[i]!) / Math.max(1e-9, a) + Math.abs(p - P[i]!);
    A[i] = a; P[i] = p;
    return d;
  };
  for (let c = 0; c + 1 < sccStart.length; c++) {
    const lo = sccStart[c]!, hi = sccStart[c + 1]!;
    for (let sweep = 0; ; sweep++) {
      let delta = 0;
      for (let i = lo; i < hi; i++) { const d = upd(i); if (d > delta) delta = d; }
      if (hi - lo === 1 || delta < tol) break;
      if (sweep >= maxSweeps) { ok = false; break; }
    }
  }
  upd(0);
  // START's actions already include the base price
  const cost = P[0]! > 0 ? A[0]! / P[0]! : Infinity;
  return { cost: Number.isFinite(cost) ? cost : Infinity, ok };
}

/** Expected arrivals per attempt at each state under `pol` (repeats of the same state are not counted). */
function occupancy(ctx: RecipeCtx, pol: Int32Array): Float64Array {
  const { n, PE, ET, EP, PS, sccStart } = ctx;
  const x = new Float64Array(n);
  const inflow = new Float64Array(n);
  // each outcome of state i's action, with its probability given that the item changes
  const each = (i: number, f: (j: number, p: number) => void) => {
    const act = pol[i]!;
    if (act < 0 || (i > 0 && ctx.goalAt[i])) return;
    const w = ctx.worstPart(act);
    const leave = 1 - PS[w]!;
    if (leave <= 0) return;
    for (let e = PE[w]!, end = PE[w + 1]!; e < end; e++) f(ET[e]!, EP[e]! / leave);
  };
  x[0] = 1;
  each(0, (j, p) => { inflow[j]! += p; });
  // Tarjan emitted successors first, so walk the components backwards (sources first); iterate inside a component.
  for (let c = sccStart.length - 2; c >= 0; c--) {
    const lo = sccStart[c]!, hi = sccStart[c + 1]!;
    if (hi - lo > 1) {
      const local = new Float64Array(hi - lo);
      for (let i = lo; i < hi; i++) x[i] = inflow[i]!;
      for (let sweep = 0; sweep < 10000; sweep++) {
        local.fill(0);
        for (let k = lo; k < hi; k++) { const xk = x[k]!; if (xk) each(k, (j, p) => { if (j >= lo && j < hi) local[j - lo]! += xk * p; }); }
        let delta = 0;
        for (let i = lo; i < hi; i++) { const v = inflow[i]! + local[i - lo]!; delta = Math.max(delta, Math.abs(v - x[i]!)); x[i] = v; }
        if (delta < 1e-12) break;
      }
    } else x[lo] = inflow[lo]!;
    for (let k = lo; k < hi; k++) { const xk = x[k]!; if (xk) each(k, (j, p) => { if (j < lo || j >= hi) inflow[j]! += xk * p; }); }
  }
  return x;
}

export interface RecipeOptions { maxPremium?: number; sizes?: number[]; rounds?: number }

const RESTART = "\u0000restart";

interface Node { idx: number[]; conds: Cond[]; best: number; loss: number; split?: { f: number; t: number; gain: number; left: number[]; right: number[] } }

/** Build the smallest rule set whose exact cost is within maxPremium (default 3%) of the exact plan. */
export function buildRecipe(ctx: RecipeCtx, rng: () => number, opts: RecipeOptions = {}): Recipe {
  const maxPremium = opts.maxPremium ?? 0.03;
  const sizes = opts.sizes ?? [3, 4, 5, 6, 7, 8, 10, 12, 14, 16, 20, 24];
  const { n, choice, AF, AT, AK } = ctx;
  const T = ctx.targetSide.length;
  const fnames = featureNames(T);
  const F = fnames.length;
  const optimal = evaluateFixed(ctx, choice);
  const occ = occupancy(ctx, choice);
  // Candidate actions: every action name the exact plan uses, plus starting over.
  const names: string[] = [RESTART];
  const nameIdx = new Map<string, number>([[RESTART, 0]]);
  for (let i = 0; i < n; i++) if (choice[i]! >= 0 && occ[i]! > 0) { const nm = ctx.actionName(choice[i]!); if (!nameIdx.has(nm)) { nameIdx.set(nm, names.length); names.push(nm); } }
  const K = names.length;
  // Features of every non-goal, non-dead state; the action index per state and name.
  const live: number[] = [];
  for (let i = 0; i < n; i++) { if (i > 0 && (ctx.goalAt[i] || ctx.stateAt(i).mask < 0)) continue; live.push(i); }
  const feat = new Int8Array(n * F);
  for (const i of live) { const v = featureValues(ctx, ctx.stateAt(i), i); for (let f = 0; f < F; f++) feat[i * F + f] = v[f]!; }
  const actOf = (i: number, k: number): number => {
    if (k === 0) return -1;
    const nm = names[k]!;
    for (let a = AF[i]!; a < AT[i]!; a++) if (AK[a] && ctx.actionName(a) === nm) return a;
    return -1; // can't be used on this item: the rule means start over here
  };
  // Regret of each candidate action per live state: its expected cost (then playing perfectly) minus the best.
  const liveRow = new Int32Array(n).fill(-1);
  live.forEach((i, r) => { liveRow[i] = r; });
  const regret = new Float32Array(live.length * K);
  live.forEach((i, r) => {
    const v = ctx.V[i]!;
    for (let k = 0; k < K; k++) {
      const a = actOf(i, k);
      // at a fresh base, "start over" (or an action that can't be used there) means never crafting: not allowed
      const q = a < 0 ? (i === 0 ? 1e9 : ctx.R) : ctx.q(a);
      regret[r * K + k] = Math.max(0, Math.min(1e9, q) - v);
    }
  });
  const VMAX = 16; // feature values are small counts (clamped to 0..15)
  const fv = (i: number, f: number) => Math.min(VMAX - 1, Math.max(0, feat[i * F + f]!));
  const cond = (base: Cond[], f: number, lo: number, hi: number): Cond[] => {
    const name = fnames[f]!;
    const old = base.find((c) => c.f === name);
    return [...base.filter((c) => c.f !== name), { f: name, lo: Math.max(lo, old?.lo ?? -Infinity), hi: Math.min(hi, old?.hi ?? Infinity) }];
  };
  /** Grow a tree of `size` leaves on states weighted by w (how often a craft passes through them). */
  const grow = (w: Float64Array, size: number): Node[] => {
    const train = live.filter((i) => w[i]! > 1e-12);
    const bestOf = (idx: number[]): [number, number] => {
      const sum = new Float64Array(K);
      for (const i of idx) { const r = liveRow[i]!, wi = w[i]!; for (let k = 0; k < K; k++) sum[k]! += wi * regret[r * K + k]!; }
      let b = 0; for (let k = 1; k < K; k++) if (sum[k]! < sum[b]!) b = k;
      return [b, sum[b]!];
    };
    const findSplit = (node: Node) => {
      let best: Node["split"];
      const hist = new Float64Array(F * VMAX * K);
      const present = new Uint8Array(F * VMAX);
      for (const i of node.idx) {
        const r = liveRow[i]!, wi = w[i]!;
        for (let f = 0; f < F; f++) {
          const v = fv(i, f);
          present[f * VMAX + v] = 1;
          const o = (f * VMAX + v) * K;
          for (let k = 0; k < K; k++) hist[o + k]! += wi * regret[r * K + k]!;
        }
      }
      const left = new Float64Array(K), total = new Float64Array(K);
      for (let f = 0; f < F; f++) {
        total.fill(0);
        for (let v = 0; v < VMAX; v++) { const o = (f * VMAX + v) * K; for (let k = 0; k < K; k++) total[k]! += hist[o + k]!; }
        left.fill(0);
        let last = -1;
        for (let v = 0; v < VMAX; v++) if (present[f * VMAX + v]) last = v;
        for (let v = 0; v < last; v++) {
          if (!present[f * VMAX + v]) continue;
          const o = (f * VMAX + v) * K;
          for (let k = 0; k < K; k++) left[k]! += hist[o + k]!;
          let bl = Infinity, br = Infinity;
          for (let k = 0; k < K; k++) { if (left[k]! < bl) bl = left[k]!; const rr = total[k]! - left[k]!; if (rr < br) br = rr; }
          const g = node.loss - bl - br;
          if (!best || g > best.gain + 1e-15) best = { f, t: v, gain: g, left: [], right: [] };
        }
      }
      if (best) for (const i of node.idx) (fv(i, best.f) <= best.t ? best.left : best.right).push(i);
      node.split = best;
    };
    const mk = (idx: number[], conds: Cond[]): Node => { const [b, l] = bestOf(idx); const nd: Node = { idx, conds, best: b, loss: l }; findSplit(nd); return nd; };
    const leaves: Node[] = [mk(train, [])];
    while (leaves.length < size) {
      let pick = -1;
      for (let L = 0; L < leaves.length; L++) { const sp = leaves[L]!.split; if (sp && sp.gain > 1e-12 && (pick < 0 || sp.gain > leaves[pick]!.split!.gain)) pick = L; }
      if (pick < 0) break;
      const nd = leaves[pick]!, sp = nd.split!;
      leaves.splice(pick, 1, mk(sp.left, cond(nd.conds, sp.f, -Infinity, sp.t)), mk(sp.right, cond(nd.conds, sp.f, sp.t + 1, Infinity)));
    }
    return leaves;
  };
  const leafOf = (ls: Node[], i: number) => {
    for (let L = 0; L < ls.length; L++) if (ls[L]!.conds.every((c) => { const v = fv(i, fnames.indexOf(c.f)); return v >= c.lo && v <= c.hi; })) return L;
    return -1;
  };
  const apply = (ls: Node[]) => {
    const fixed = new Int32Array(n).fill(-1);
    const rowOf = new Int32Array(n);
    for (const i of live) { const L = leafOf(ls, i); rowOf[i] = L + 1; fixed[i] = L < 0 ? -1 : actOf(i, ls[L]!.best); }
    const ev = evaluateFixed(ctx, fixed);
    return { leaves: ls, fixed, rowOf, cost: ev.ok ? ev.cost : Infinity };
  };
  const tried: Recipe["tried"] = [];
  type Cand = ReturnType<typeof apply>;
  let chosen: Cand | undefined, bestSeen: Cand | undefined;
  for (const size of sizes) {
    // Weights: the exact plan's visits, plus the visits of each recipe tried at this size (so the rules also learn
    // what to do in the states the recipe itself leads to).
    const w = Float64Array.from(occ);
    let bestHere: Cand | undefined;
    for (let it = 0; it < (opts.rounds ?? 3); it++) {
      const c = apply(grow(w, size));
      if (!bestHere || c.cost < bestHere.cost) bestHere = c;
      if (c.cost <= optimal.cost * (1 + maxPremium)) break;
      const o = occupancy(ctx, c.fixed);
      for (let i = 0; i < n; i++) w[i]! += o[i]!;
    }
    tried.push({ rules: bestHere!.leaves.length, premium: bestHere!.cost / optimal.cost - 1 });
    if (typeof process !== "undefined" && process.env?.OPT_DEBUG) console.log("recipe rules", bestHere!.leaves.length, "premium", bestHere!.cost / optimal.cost - 1);
    if (!bestSeen || bestHere!.cost < bestSeen.cost) bestSeen = bestHere;
    if (bestHere!.cost <= optimal.cost * (1 + maxPremium)) { chosen = bestHere; break; }
  }
  const use = (chosen ?? bestSeen)!;
  if (typeof process !== "undefined" && process.env?.OPT_DEBUG) {
    const o = occupancy(ctx, use.fixed);
    const byRule = new Float64Array(use.leaves.length + 1);
    const byName = new Map<string, number>();
    for (const i of live) {
      const L = use.rowOf[i]!; const a = use.fixed[i]!;
      const q = a < 0 ? (i === 0 ? 1e9 : ctx.R) : ctx.q(a);
      const adv = o[i]! * Math.max(0, q - ctx.V[i]!);
      byRule[L]! += adv;
      if (adv > 1e-6) { const opt = choice[i]! >= 0 ? ctx.actionName(choice[i]!) : "restart"; const k = `rule ${L} (${a < 0 ? "restart" : ctx.actionName(a)}) vs best ${opt}`; byName.set(k, (byName.get(k) ?? 0) + adv); }
    }
    console.log("loss by rule", [...byRule].map((x, L) => [L, +x.toFixed(4)]).filter((x) => x[1]! > 0).sort((a, b) => b[1]! - a[1]!).slice(0, 10));
    console.log([...byName].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${v.toFixed(4)} ${k}`).join("\n"));
  }
  const rec: Recipe = {
    rules: use.leaves.length,
    rows: use.leaves.map((l, L) => ({ id: L + 1, when: l.conds, action: l.best === 0 ? "" : names[l.best]!, restart: l.best === 0, visit: 0, next: [] })),
    expectedCost: use.cost, optimalCost: optimal.cost, premium: use.cost / optimal.cost - 1, fixed: use.fixed, rowOf: use.rowOf, tried,
  };
  describeRows(ctx, rec, rng);
  return rec;
}
/** Order the rows by when a craft meets them, keep their visit chances and where they lead (Monte Carlo on the
 *  recipe itself), drop rows a craft never meets, and renumber 1..k. */
function describeRows(ctx: RecipeCtx, r: Recipe, rng: () => number, runs = 20000) {
  const { fixed, rowOf } = r;
  const G = r.rows.length;
  const firstStep = new Float64Array(G), seenRuns = new Float64Array(G);
  const trans = r.rows.map(() => new Map<string, number>());
  for (let run = 0; run < runs; run++) {
    let i = 0, step = 0;
    const seen = new Set<number>();
    for (; step < 5000; step++) {
      if (i > 0 && ctx.goalAt[i]) break;
      const g = rowOf[i]! - 1;
      const act = fixed[i]!;
      if (g >= 0 && !seen.has(g)) { seen.add(g); firstStep[g]! += step; seenRuns[g]! += 1; }
      if (act < 0 || (g < 0)) { if (i === 0) break; i = 0; continue; }
      const w = ctx.worstPart(act);
      // sample the next state (staying put repeats the step)
      let x = rng() * (1 - ctx.PS[w]!);
      let j = ctx.ET[ctx.PE[w + 1]! - 1]!;
      for (let e = ctx.PE[w]!, end = ctx.PE[w + 1]!; e < end; e++) { if ((x -= ctx.EP[e]!) < 0) { j = ctx.ET[e]!; break; } }
      const gj = j > 0 && ctx.goalAt[j] ? "done" : rowOf[j]! > 0 ? String(rowOf[j]! - 1) : "restart";
      const tm = trans[g]!;
      if (gj !== String(g)) tm.set(gj, (tm.get(gj) ?? 0) + 1);
      i = j;
    }
  }
  const kept = r.rows.map((row, g) => ({ row, g, order: seenRuns[g]! ? firstStep[g]! / seenRuns[g]! : Infinity, visit: seenRuns[g]! / runs }))
    .filter((x) => x.visit > 0)
    .sort((a, b) => a.order - b.order || b.visit - a.visit);
  const newId = new Map<number, number>();
  kept.forEach((x, k) => newId.set(x.g, k + 1));
  r.rows = kept.map((x) => {
    const tm = trans[x.g]!;
    const tot = [...tm.values()].reduce((a, b) => a + b, 0) || 1;
    const next = [...tm].map(([to, c]) => ({ to: to === "done" || to === "restart" ? (to as "done" | "restart") : newId.get(Number(to)) ?? ("restart" as const), p: c / tot }))
      .sort((a, b) => b.p - a.p);
    return { ...x.row, id: newId.get(x.g)!, visit: x.visit, next };
  });
  const remap = new Int32Array(rowOf.length);
  for (let i = 0; i < rowOf.length; i++) remap[i] = rowOf[i]! > 0 ? newId.get(rowOf[i]! - 1) ?? 0 : 0;
  r.rowOf = remap;
}
