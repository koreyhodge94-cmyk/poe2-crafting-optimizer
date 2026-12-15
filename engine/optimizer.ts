// Optimizer: cheapest expected cost to reach a set of target modifiers, comparing every modelled method.
// Spec, the state abstraction and its limits: docs/optimizer.md
//
// The item is abstracted to: which targets are on it (and which of those are fractured), plus how many non-target
// ("filler") mods sit on each side (and how many fillers are fractured). Transition odds come from the real engine
// pools for a representative item. Fillers' own mod groups are ignored when building pools (approximation).

import type { Affix, GameData, Item, ItemMod, ModDef } from "./types";
import { MIN_LEVEL, type Tier } from "./currency";
import { affixLimits, eligibleMods, type WeightOptions } from "./pool";
const START = "START";
const DEAD = "DEAD";
import type { EssenceTable } from "./essence";
import { essenceKind } from "./essence";

export interface Target { label: string; mods: string[] } // acceptable mod ids; all on one side
export interface Goal { baseId: string; itemLevel: number; targets: Target[] }

export interface PriceInfo { divine: number; lowVolume: boolean }
export type Prices = Record<string, PriceInfo>; // by currency name

export interface OptimizerOptions extends WeightOptions {
  essences?: EssenceTable;
  essenceText?: Record<string, string>; // essence name -> in-game description (to tell upgrade vs replace)
  basePrice: number;                    // divines for a fresh normal base (required: a free base makes "restart" look free)
  excluded?: string[];                  // currency names the user doesn't want to use
  maxIterations?: number;
  includeAllActions?: boolean;          // also return every action's outcome distribution per state (tests, UI alternatives)
}

/** Abstract state. blk: targets blocked by a non-acceptable mod of the target's own mod group (e.g. a too-low tier).
 *  A fractured blocker makes the goal impossible, so it is the DEAD state (only restart is left). */
export interface S { magic?: boolean; mask: number; frac: number; blk: number; fp: number; fs: number; ffp: number; ffs: number }
const key = (s: S) => s.mask < 0 ? DEAD : `${s.magic ? "M" : "R"}|${s.mask}|${s.frac}|${s.blk}|${s.fp}|${s.fs}|${s.ffp}|${s.ffs}`;


export interface Step { action: string; uses: string[]; next: { key: string; p: number }[]; cost: number; value: number; flags: string[] }

export interface Plan {
  expectedCost: number;           // divines, from a fresh base
  policy: Record<string, Step>;   // best action per abstract state
  states: Record<string, S>;
  targets: Target[];
  uncertain: boolean;             // a step the plan can reach uses a weight that isn't "measured", or an unverified rule
  reasons: string[];              // why it is uncertain
  converged: boolean;
  notes: string[];
  allActions?: Record<string, Step[]>;
}

const FILLER: Record<Affix, string> = { prefix: "OptimizerFillerPrefix", suffix: "OptimizerFillerSuffix" };

function withFillers(data: GameData): GameData {
  if (data.mods[FILLER.prefix]) return data;
  const mk = (affix: Affix): ModDef => ({
    name: "Filler", affix, domain: "filler", text: null, type: "Filler", groups: [], level: 0, stats: [],
    spawn: [], tags: [], crafting_tags: [], adds_tags: [], since_0_4: "unchanged",
  });
  return { ...data, mods: { ...data.mods, [FILLER.prefix]: mk("prefix"), [FILLER.suffix]: mk("suffix") } };
}

export function optimize(dataIn: GameData, goal: Goal, prices: Prices, opts: OptimizerOptions): Plan {
  const data = withFillers(dataIn);
  const T = goal.targets.length;
  if (T === 0 || T > 6) throw new Error("Give 1 to 6 targets");
  if (!(opts.basePrice >= 0)) throw new Error("basePrice (divines for a fresh base) is required");
  const notes: string[] = [];
  const side: Affix[] = goal.targets.map((t) => {
    const sides = new Set(t.mods.map((id) => data.mods[id]!.affix));
    if (sides.size !== 1) throw new Error(`Target ${t.label} mixes prefixes and suffixes`);
    return [...sides][0]!;
  });
  const ALL = (1 << T) - 1;
  // Mod groups each target lives in. A non-acceptable mod in one of these groups blocks the target.
  const tGroups = goal.targets.map((t) => new Set(t.mods.flatMap((id) => data.mods[id]!.groups)));
  for (let i = 0; i < T; i++)
    for (let j = i + 1; j < T; j++)
      if ([...tGroups[i]!].some((g) => tGroups[j]!.has(g))) throw new Error(`Targets ${goal.targets[i]!.label} and ${goal.targets[j]!.label} share a mod group, so they can't both be on one item`);
  goal.targets.forEach((t) => {
    const sig = new Set(t.mods.map((id) => `${data.mods[id]!.groups.join(",")}|${data.mods[id]!.adds_tags.join(",")}`));
    if (sig.size > 1) notes.push(`${t.label}: the accepted mods differ in mod group or added tags; odds after it rolls use one of them.`);
  });
  const base: Item = { baseId: goal.baseId, itemLevel: goal.itemLevel, rarity: "rare", mods: [] };
  const lim = affixLimits(data, base, "rare");
  const excluded = new Set(opts.excluded ?? []);
  const price = (name: string): number | undefined => (excluded.has(name) ? undefined : prices[name]?.divine);

  // Representative concrete item for a state: one acceptable mod per present target (highest level that rolls here),
  // plus filler placeholders.
  const rep = goal.targets.map((t) => [...t.mods].sort((a, b) => data.mods[b]!.level - data.mods[a]!.level).find((id) => data.mods[id]!.level <= goal.itemLevel) ?? t.mods[0]!);
  // Representative blocker per target: the highest-level non-accepted mod sharing the target's group that rolls here.
  const blockerRep: (string | undefined)[] = goal.targets.map((t, i) =>
    Object.entries(data.mods)
      .filter(([id, m]) => !t.mods.includes(id) && m.affix === side[i] && m.level <= goal.itemLevel && m.groups.some((g) => tGroups[i]!.has(g)))
      .sort((a, b) => b[1].level - a[1].level)[0]?.[0]);
  const concrete = (s: S, rarity: Item["rarity"] = s.magic ? "magic" : "rare"): Item => {
    const mods: ItemMod[] = [];
    for (let i = 0; i < T; i++) if (s.mask & (1 << i)) mods.push({ id: rep[i]!, fractured: !!(s.frac & (1 << i)) || undefined });
    for (let i = 0; i < T; i++) if (s.blk & (1 << i)) mods.push({ id: blockerRep[i]! });
    for (let i = 0; i < s.fp + s.ffp; i++) mods.push({ id: FILLER.prefix });
    for (let i = 0; i < s.fs + s.ffs; i++) mods.push({ id: FILLER.suffix });
    return { ...base, rarity, mods };
  };
  const count = (s: S, a: Affix) => s[a === "prefix" ? "fp" : "fs"] + s[a === "prefix" ? "ffp" : "ffs"] + goal.targets.filter((_, i) => side[i] === a && (s.mask | s.blk) & (1 << i)).length;
  const magicLim = affixLimits(data, base, "magic");
  const room = (s: S, a: Affix, rarity: "magic" | "rare" = s.magic ? "magic" : "rare") => (rarity === "rare" ? lim : magicLim)[a] - count(s, a);

  // ---- primitive transitions --------------------------------------------------------------------------------
  type Dist = Map<string, { s: S; p: number }>;
  const add = (d: Dist, s: S, p: number) => {
    const k = key(s);
    const e = d.get(k);
    if (e) e.p += p;
    else d.set(k, { s, p });
  };
  const poolCache = new Map<string, { target: number[]; blocker: number[]; filler: Record<Affix, number>; inexact: boolean }>();
  let inexact = false; // set by addMod while one action's distribution is built
  /** Distribution of one added random mod. */
  function addMod(s: S, q: { affix?: Affix; minLevel?: number; rarity?: "magic" | "rare" }): { s: S; p: number }[] {
    const rar = q.rarity ?? (s.magic ? "magic" : "rare");
    const ck = `${key(s)}|${q.affix ?? ""}|${q.minLevel ?? ""}|${rar}`;
    let pc = poolCache.get(ck);
    if (!pc) {
      const pool = eligibleMods(data, concrete(s, rar), { affix: q.affix, minLevel: q.minLevel, rarity: rar }, opts);
      pc = { target: new Array(T).fill(0), blocker: new Array(T).fill(0), filler: { prefix: 0, suffix: 0 }, inexact: false };
      for (const e of pool) {
        if (e.status !== "measured") pc.inexact = true;
        const t = goal.targets.findIndex((tg, i) => !(s.mask & (1 << i)) && tg.mods.includes(e.modId));
        if (t >= 0) { pc.target[t]! += e.weight; continue; }
        const groups = data.mods[e.modId]!.groups;
        const b = goal.targets.findIndex((_, i) => !((s.mask | s.blk) & (1 << i)) && groups.some((g) => tGroups[i]!.has(g)));
        if (b >= 0) pc.blocker[b]! += e.weight;
        else pc.filler[e.affix] += e.weight;
      }
      poolCache.set(ck, pc);
    }
    inexact ||= pc.inexact;
    const total = pc.target.reduce((a, b) => a + b, 0) + pc.blocker.reduce((a, b) => a + b, 0) + pc.filler.prefix + pc.filler.suffix;
    if (total === 0) return [];
    const out: { s: S; p: number }[] = [];
    pc.target.forEach((w, i) => { if (w > 0) out.push({ s: { ...s, mask: s.mask | (1 << i) }, p: w / total }); });
    pc.blocker.forEach((w, i) => { if (w > 0) out.push({ s: { ...s, blk: s.blk | (1 << i) }, p: w / total }); });
    if (pc.filler.prefix > 0) out.push({ s: { ...s, fp: s.fp + 1 }, p: pc.filler.prefix / total });
    if (pc.filler.suffix > 0) out.push({ s: { ...s, fs: s.fs + 1 }, p: pc.filler.suffix / total });
    return out;
  }
  /** Uniform removal of a non-fractured mod (optionally one side). */
  function removeMod(s: S, affix?: Affix): { s: S; p: number }[] {
    const opts2: S[] = [];
    for (let i = 0; i < T; i++)
      if (s.mask & (1 << i) && !(s.frac & (1 << i)) && (!affix || side[i] === affix)) opts2.push({ ...s, mask: s.mask & ~(1 << i) });
    for (let i = 0; i < T; i++) if (s.blk & (1 << i) && (!affix || side[i] === affix)) opts2.push({ ...s, blk: s.blk & ~(1 << i) });
    if (!affix || affix === "prefix") for (let k = 0; k < s.fp; k++) opts2.push({ ...s, fp: s.fp - 1 });
    if (!affix || affix === "suffix") for (let k = 0; k < s.fs; k++) opts2.push({ ...s, fs: s.fs - 1 });
    return opts2.map((x) => ({ s: x, p: 1 / opts2.length }));
  }
  const then = (first: { s: S; p: number }[], f: (s: S) => { s: S; p: number }[]): Dist => {
    const d: Dist = new Map();
    for (const a of first) {
      const nx = f(a.s);
      if (nx.length === 0) { add(d, a.s, a.p); continue; }
      for (const b of nx) add(d, b.s, a.p * b.p);
    }
    return d;
  };
  const dist = (xs: { s: S; p: number }[]): Dist => { const d: Dist = new Map(); for (const x of xs) add(d, x.s, x.p); return d; };

  // ---- actions -------------------------------------------------------------------------------------------------
  interface Action { name: string; uses: string[]; cost: number; d: Dist; flags: string[] }
  const tiers: [Tier, string, string, string][] = [
    ["normal", "Exalted Orb", "Chaos Orb", "Regal Orb"],
    ["greater", "Greater Exalted Orb", "Greater Chaos Orb", "Greater Regal Orb"],
    ["perfect", "Perfect Exalted Orb", "Perfect Chaos Orb", "Perfect Regal Orb"],
  ];
  const tierName = (tier: Tier, orb: string) => (tier === "normal" ? orb : `${tier === "greater" ? "Greater" : "Perfect"} ${orb}`);
  const omenSide: [Affix | undefined, string | undefined][] = [[undefined, undefined], ["prefix", "Sinistral"], ["suffix", "Dextral"]];
  const total = (names: string[]) => { let c = 0; for (const n of names) { const p = price(n); if (p === undefined) return undefined; c += p; } return c; };
  const blocked = (s: S, i: number) => !!(s.blk & (1 << i));

  // Essences with a single possible mod for this class that is acceptable for a target.
  const cls = data.bases[goal.baseId]!.item_class;
  const essenceFor: { name: string; kind: "upgrade" | "replace"; target: number }[] = [];
  for (const [name, byClass] of Object.entries(opts.essences ?? {})) {
    const ids = byClass[cls];
    const desc = opts.essenceText?.[name];
    if (!ids || ids.length !== 1 || !desc || name === "Essence of the Breach") continue; // multi-option: choice is random; Breach adds a fractured mod
    const t = goal.targets.findIndex((tg) => tg.mods.includes(ids[0]!));
    if (t < 0) continue;
    let kind: "upgrade" | "replace";
    try { kind = essenceKind(desc); } catch { continue; }
    essenceFor.push({ name, kind, target: t });
  }

  const WEIGHTS = "uses spawn weights that are not directly measured for 1.0";
  function maker(out: Action[], extraCost = 0) {
    return (name: string, uses: string[], build: () => Dist, flags: string[] = []) => {
      const c = total(uses);
      if (c === undefined) return;
      inexact = false;
      const d = build();
      if (d.size === 0) return;
      out.push({ name, uses, cost: c + extraCost, d, flags: inexact ? [...flags, WEIGHTS] : flags });
    };
  }

  function actions(s: S): Action[] {
    const out: Action[] = [];
    const push = maker(out);
    if (s.magic) {
      if (room(s, "prefix") > 0 || room(s, "suffix") > 0)
        for (const [tier] of tiers) {
          const minLevel = MIN_LEVEL.augmentation![tier];
          if (minLevel !== undefined && goal.itemLevel < minLevel) continue;
          const name = tierName(tier, "Orb of Augmentation");
          push(name, [name], () => dist(addMod(s, { minLevel })));
        }
      const rare = { ...s, magic: undefined };
      for (const [tier, , , rg] of tiers) {
        const minLevel = MIN_LEVEL.regal![tier];
        if (minLevel !== undefined && goal.itemLevel < minLevel) continue;
        push(rg, [rg], () => dist(addMod(rare, { minLevel })));
      }
      for (const e of essenceFor) {
        const bit = 1 << e.target;
        if (e.kind !== "upgrade" || s.mask & bit || blocked(s, e.target)) continue;
        push(e.name, [e.name], () => dist([{ s: { ...rare, mask: s.mask | bit }, p: 1 }]));
      }
      return out;
    }
    const nonFrac = (a?: Affix) => removeMod(s, a).length;
    for (const [tier, ex, ch] of tiers) {
      const minLevel = MIN_LEVEL.exalted![tier];
      if (minLevel !== undefined && goal.itemLevel < minLevel) continue;
      for (const [a, omen] of omenSide) {
        const sides = a ? [a] : (["prefix", "suffix"] as Affix[]);
        if (sides.some((x) => room(s, x) > 0)) {
          const uses = [ex, ...(omen ? [`Omen of ${omen} Exaltation`] : [])];
          push(`${ex}${omen ? ` + ${omen} Exaltation` : ""}`, uses, () => dist(addMod(s, { affix: a, minLevel })));
          // Omen of Greater Exaltation: two adds (with a side omen, both on that side)
          const flags: string[] = [];
          if (omen) flags.push("Greater Exaltation with a side omen putting both mods on that side is unverified");
          push(`${ex} + Greater Exaltation${omen ? ` + ${omen} Exaltation` : ""}`, [...uses, "Omen of Greater Exaltation"], () =>
            then(addMod(s, { affix: a, minLevel }), (x) => {
              if (sides.some((y) => room(x, y) > 0)) return addMod(x, { affix: a, minLevel });
              if (!flags.includes(NO_ROOM)) flags.push(NO_ROOM);
              return [];
            }), flags);
        }
        if (nonFrac(a) > 0) {
          const chMin = MIN_LEVEL.chaos![tier];
          const erasure = omen ? [`Omen of ${omen} Erasure`] : [];
          push(`${ch}${omen ? ` + ${omen} Erasure` : ""}`, [ch, ...erasure], () => then(removeMod(s, a), (x) => addMod(x, { minLevel: chMin })));
        }
      }
    }
    for (const [a, omen] of omenSide) {
      if (nonFrac(a) > 0) push(`Orb of Annulment${omen ? ` + ${omen} Annulment` : ""}`, ["Orb of Annulment", ...(omen ? [`Omen of ${omen} Annulment`] : [])], () => dist(removeMod(s, a)));
    }
    // Replace-kind essences: remove a random non-fractured mod (only removals that leave room count), add the target.
    // A blocker of the target's group must be the removed mod, else the essence can't add the target: those removals don't count either.
    for (const e of essenceFor) {
      if (e.kind !== "replace" || s.mask & (1 << e.target)) continue;
      const a = side[e.target]!;
      const rem = removeMod(s).filter((r) => room(r.s, a) > 0 && !blocked(r.s, e.target));
      const tot = rem.reduce((x, r) => x + r.p, 0);
      if (tot === 0) continue;
      push(e.name, [e.name], () => dist(rem.map((r) => ({ s: { ...r.s, mask: r.s.mask | (1 << e.target) }, p: r.p / tot }))),
        ["the engine's replace-essence rule (which mod is removed) is community-sourced"]);
    }
    // Fracturing Orb: rare, no fractured mod, at least 4 mods; uniform pick. A fractured blocker is a dead item.
    const mods = count(s, "prefix") + count(s, "suffix");
    if (s.frac === 0 && s.ffp + s.ffs === 0 && mods >= 4) {
      const picks: S[] = [];
      for (let i = 0; i < T; i++) if (s.mask & (1 << i)) picks.push({ ...s, frac: 1 << i });
      for (let i = 0; i < T; i++) if (blocked(s, i)) picks.push(DEAD_STATE);
      for (let k = 0; k < s.fp; k++) picks.push({ ...s, fp: s.fp - 1, ffp: 1 });
      for (let k = 0; k < s.fs; k++) picks.push({ ...s, fs: s.fs - 1, ffs: 1 });
      push("Fracturing Orb", ["Fracturing Orb"], () => dist(picks.map((x) => ({ s: x, p: 1 / picks.length }))));
    }
    return out;
  }

  // Start options from a fresh normal base.
  const empty: S = { mask: 0, frac: 0, blk: 0, fp: 0, fs: 0, ffp: 0, ffs: 0 };
  function startActions(): Action[] {
    const out: Action[] = [];
    const push = maker(out, opts.basePrice);
    // Orb of Alchemy: 4 sequential random adds (engine assumption)
    push("Orb of Alchemy", ["Orb of Alchemy"], () => {
      let d: Dist = dist([{ s: empty, p: 1 }]);
      for (let i = 0; i < 4; i++) d = then([...d.values()], (x) => addMod(x, {}));
      return d;
    }, ["Alchemy is modelled as 4 random adds in a row (community description)"]);
    // Orb of Transmutation: one random mod, then the magic item is a state of its own (augment / regal / essence / restart)
    for (const [tier] of tiers) {
      const minLevel = MIN_LEVEL.transmutation![tier];
      if (minLevel !== undefined && goal.itemLevel < minLevel) continue;
      const name = tierName(tier, "Orb of Transmutation");
      push(name, [name], () => dist(addMod({ ...empty, magic: true }, { minLevel })));
    }
    return out;
  }

  // ---- explore the state graph ---------------------------------------------------------------------------------
  const isGoal = (s: S) => s.mask === ALL && !s.magic;
  const states = new Map<string, S>();
  const acts = new Map<string, Action[]>();
  const queue: S[] = [];
  const visit = (s: S) => { const k = key(s); if (!states.has(k)) { states.set(k, s); queue.push(s); } };
  const start = startActions();
  for (const a of start) for (const { s } of a.d.values()) visit(s);
  while (queue.length) {
    const s = queue.pop()!;
    const k = key(s);
    if (isGoal(s) || k === DEAD) { acts.set(k, []); continue; }
    const as = actions(s);
    acts.set(k, as);
    for (const a of as) for (const { s: n } of a.d.values()) visit(n);
  }

  // ---- value iteration (minimise expected divines); restarting is always allowed --------------------------------
  const INF = 1e12;
  const V = new Map<string, number>();
  for (const [k, s] of states) V.set(k, isGoal(s) ? 0 : INF);
  let vStart = INF;
  const best = new Map<string, Action | null>();
  const maxIt = opts.maxIterations ?? 200000;
  const q = (a: Action) => { let v = a.cost; for (const [nk, { p }] of a.d) v += p * V.get(nk)!; return v; };
  let converged = false;
  for (let it = 0; it < maxIt; it++) {
    let delta = 0;
    for (const [k, as] of acts) {
      if (isGoal(states.get(k)!)) continue;
      let bv = vStart; // restart
      let ba: Action | null = null;
      for (const a of as) { const v = q(a); if (v < bv) { bv = v; ba = a; } }
      delta = Math.max(delta, Math.abs(bv - V.get(k)!) / Math.max(1e-9, bv));
      V.set(k, bv);
      best.set(k, ba);
    }
    let sv = INF;
    let sa: Action | null = null;
    for (const a of start) { const v = q(a); if (v < sv) { sv = v; sa = a; } }
    delta = Math.max(delta, Math.abs(sv - vStart) / Math.max(1e-9, sv));
    vStart = sv;
    best.set(START, sa);
    if (delta < 1e-12) { converged = true; break; }
  }
  const reachable = vStart < INF / 10;
  if (!reachable) notes.push("No combination of the available currency reaches this target.");
  else if (!converged) notes.push("The search stopped before it settled; the expected cost may be slightly off.");

  const toStep = (a: Action): Step => ({ action: a.name, uses: a.uses, cost: a.cost, value: q(a), flags: a.flags, next: [...a.d].map(([nk, { p }]) => ({ key: nk, p })) });
  const policy: Record<string, Step> = {};
  for (const [k, a] of best) policy[k] = a ? toStep(a) : { action: "Restart with a new base", uses: [], next: [], cost: 0, value: vStart, flags: [] };

  // Uncertainty and price notes from the steps the plan can actually reach.
  const seen = new Set<string>([START]);
  const stack = [START];
  const reasons = new Set<string>();
  const used = new Set<string>();
  while (stack.length) {
    const st = policy[stack.pop()!];
    if (!st) continue;
    st.flags.forEach((f) => reasons.add(`${st.action}: ${f}`));
    st.uses.forEach((u) => used.add(u));
    for (const n of st.next) if (!seen.has(n.key)) { seen.add(n.key); stack.push(n.key); }
  }
  if (!converged) reasons.add("value iteration did not converge");
  for (const u of used) if (prices[u]?.lowVolume) notes.push(`${u}: thin market, price may be off.`);
  notes.push("Not yet in the comparison: Whittling omens, Crystallisation omens, desecration, reforging, corruption, catalysts.");
  notes.push("Odds treat non-target mods as interchangeable and ignore their mod groups (approximation; see docs/mechanics/optimizer.md).");
  const allActions = opts.includeAllActions ? Object.fromEntries([...acts].map(([k, as]) => [k, as.map(toStep)])) : undefined;
  return {
    expectedCost: reachable ? vStart : Infinity, policy, states: Object.fromEntries(states), targets: goal.targets,
    uncertain: reasons.size > 0, reasons: [...reasons], converged, notes, allActions,
  };
}

const NO_ROOM = "second add had no room on some outcomes (what the game does then is unverified)";
const DEAD_STATE: S = { mask: -1, frac: 0, blk: 0, fp: 0, fs: 0, ffp: 0, ffs: 0 };

/** Average currency used per finished item when following the plan from a fresh base (Monte Carlo).
 *  "Base" counts the fresh bases bought (one per start). Runs that don't finish within maxSteps are reported, not averaged. */
export function shoppingList(plan: Plan, rng: () => number, runs = 20000, maxSteps = 5000): { counts: Record<string, number>; successRate: number; unfinished: number } {
  const counts: Record<string, number> = {};
  let ok = 0;
  for (let r = 0; r < runs; r++) {
    const c: Record<string, number> = {};
    let k = START;
    let done = false;
    for (let step = 0; step < maxSteps; step++) {
      const s = plan.states[k];
      if (s && s.mask === (1 << plan.targets.length) - 1 && !s.magic) { done = true; break; }
      const st = plan.policy[k];
      if (!st || st.next.length === 0) { k = START; continue; }
      if (k === START) c["Base"] = (c["Base"] ?? 0) + 1;
      for (const u of st.uses) c[u] = (c[u] ?? 0) + 1;
      let x = rng();
      let nk = st.next[st.next.length - 1]!.key;
      for (const n of st.next) { if ((x -= n.p) < 0) { nk = n.key; break; } }
      k = nk;
    }
    if (!done) continue;
    ok++;
    for (const [u, n] of Object.entries(c)) counts[u] = (counts[u] ?? 0) + n;
  }
  for (const u of Object.keys(counts)) counts[u] = counts[u]! / Math.max(1, ok);
  return { counts, successRate: ok / runs, unfinished: runs - ok };
}

/** Prices from data/build/currency.json (poe.ninja). Thin market: fewer than 10 units traded per day (heuristic). */
export function pricesFromCurrency(currency: Record<string, { name: string; market: { divine: number; volume_divine: number } | null }>): Prices {
  const out: Prices = {};
  for (const c of Object.values(currency))
    if (c.market && c.market.divine > 0) out[c.name] = { divine: c.market.divine, lowVolume: c.market.volume_divine / c.market.divine < 10 };
  return out;
}

export { START, DEAD };
