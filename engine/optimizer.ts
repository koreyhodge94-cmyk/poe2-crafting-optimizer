// Optimizer: cheapest expected cost to reach a set of target modifiers, comparing every modelled method.
// Spec, the state abstraction and its limits: docs/optimizer.md
//
// The item is abstracted to: which targets are on it (and which of those are fractured), plus how many non-target
// ("filler") mods sit on each side (and how many fillers are fractured). Transition odds come from the real engine
// pools for a representative item. Fillers' own mod groups are ignored when building pools (approximation).

import type { Affix, GameData, Item, ItemMod, ModDef } from "./types";
import { MIN_LEVEL, type Tier } from "./currency";
import { affixLimits, eligibleMods, type WeightOptions } from "./pool";
import type { EssenceTable } from "./essence";
import { essenceKind } from "./essence";

export interface Target { label: string; mods: string[] } // acceptable mod ids; all on one side
export interface Goal { baseId: string; itemLevel: number; targets: Target[] }

export interface PriceInfo { divine: number; lowVolume: boolean }
export type Prices = Record<string, PriceInfo>; // by currency name

export interface OptimizerOptions extends WeightOptions {
  essences?: EssenceTable;
  essenceText?: Record<string, string>; // essence name -> in-game description (to tell upgrade vs replace)
  basePrice?: number;                   // divines for a fresh normal base (default 0)
  excluded?: string[];                  // currency names the user doesn't want to use
  maxIterations?: number;
}

/** Abstract state. */
interface S { magic?: boolean; mask: number; frac: number; fp: number; fs: number; ffp: number; ffs: number }
const key = (s: S) => `${s.magic ? "M" : "R"}|${s.mask}|${s.frac}|${s.fp}|${s.fs}|${s.ffp}|${s.ffs}`;
const START = "START";

export interface Step { action: string; uses: string[]; next: { key: string; p: number }[]; cost: number }

export interface Plan {
  expectedCost: number;           // divines, from a fresh base
  policy: Record<string, Step>;   // best action per abstract state
  states: Record<string, S>;
  targets: Target[];
  uncertain: boolean;             // any weight not measured, or any assumption-based action used
  notes: string[];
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

export function optimize(dataIn: GameData, goal: Goal, prices: Prices, opts: OptimizerOptions = {}): Plan {
  const data = withFillers(dataIn);
  const T = goal.targets.length;
  if (T === 0 || T > 6) throw new Error("Give 1 to 6 targets");
  const notes: string[] = [];
  let uncertain = false;
  const side: Affix[] = goal.targets.map((t) => {
    const sides = new Set(t.mods.map((id) => data.mods[id]!.affix));
    if (sides.size !== 1) throw new Error(`Target ${t.label} mixes prefixes and suffixes`);
    return [...sides][0]!;
  });
  const ALL = (1 << T) - 1;
  const base: Item = { baseId: goal.baseId, itemLevel: goal.itemLevel, rarity: "rare", mods: [] };
  const lim = affixLimits(data, base, "rare");
  const excluded = new Set(opts.excluded ?? []);
  const price = (name: string): number | undefined => (excluded.has(name) ? undefined : prices[name]?.divine);
  const used = new Set<string>();

  // Representative concrete item for a state: one acceptable mod per present target (highest level that rolls here),
  // plus filler placeholders.
  const rep = goal.targets.map((t) => [...t.mods].sort((a, b) => data.mods[b]!.level - data.mods[a]!.level).find((id) => data.mods[id]!.level <= goal.itemLevel) ?? t.mods[0]!);
  const concrete = (s: S, rarity: Item["rarity"] = s.magic ? "magic" : "rare"): Item => {
    const mods: ItemMod[] = [];
    for (let i = 0; i < T; i++) if (s.mask & (1 << i)) mods.push({ id: rep[i]!, fractured: !!(s.frac & (1 << i)) || undefined });
    for (let i = 0; i < s.fp + s.ffp; i++) mods.push({ id: FILLER.prefix });
    for (let i = 0; i < s.fs + s.ffs; i++) mods.push({ id: FILLER.suffix });
    return { ...base, rarity, mods };
  };
  const count = (s: S, a: Affix) => s[a === "prefix" ? "fp" : "fs"] + s[a === "prefix" ? "ffp" : "ffs"] + goal.targets.filter((_, i) => side[i] === a && s.mask & (1 << i)).length;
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
  const poolCache = new Map<string, { target: number[]; filler: Record<Affix, number> }>();
  /** Distribution of one added random mod. */
  function addMod(s: S, q: { affix?: Affix; minLevel?: number; rarity?: "magic" | "rare" }): { s: S; p: number }[] {
    const rar = q.rarity ?? (s.magic ? "magic" : "rare");
    const ck = `${key(s)}|${q.affix ?? ""}|${q.minLevel ?? ""}|${rar}`;
    let pc = poolCache.get(ck);
    if (!pc) {
      const pool = eligibleMods(data, concrete(s, rar), { affix: q.affix, minLevel: q.minLevel, rarity: rar }, opts);
      pc = { target: new Array(T).fill(0), filler: { prefix: 0, suffix: 0 } };
      for (const e of pool) {
        if (e.status !== "measured") uncertain = true;
        const t = goal.targets.findIndex((tg, i) => !(s.mask & (1 << i)) && tg.mods.includes(e.modId));
        if (t >= 0) pc.target[t]! += e.weight;
        else pc.filler[e.affix] += e.weight;
      }
      poolCache.set(ck, pc);
    }
    const total = pc.target.reduce((a, b) => a + b, 0) + pc.filler.prefix + pc.filler.suffix;
    if (total === 0) return [];
    const out: { s: S; p: number }[] = [];
    pc.target.forEach((w, i) => { if (w > 0) out.push({ s: { ...s, mask: s.mask | (1 << i) }, p: w / total }); });
    if (pc.filler.prefix > 0) out.push({ s: { ...s, fp: s.fp + 1 }, p: pc.filler.prefix / total });
    if (pc.filler.suffix > 0) out.push({ s: { ...s, fs: s.fs + 1 }, p: pc.filler.suffix / total });
    return out;
  }
  /** Uniform removal of a non-fractured mod (optionally one side). */
  function removeMod(s: S, affix?: Affix): { s: S; p: number }[] {
    const opts2: S[] = [];
    for (let i = 0; i < T; i++)
      if (s.mask & (1 << i) && !(s.frac & (1 << i)) && (!affix || side[i] === affix)) opts2.push({ ...s, mask: s.mask & ~(1 << i) });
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
  interface Action { name: string; uses: string[]; cost: number; d: Dist }
  const tiers: [Tier, string, string, string][] = [
    ["normal", "Exalted Orb", "Chaos Orb", "Regal Orb"],
    ["greater", "Greater Exalted Orb", "Greater Chaos Orb", "Greater Regal Orb"],
    ["perfect", "Perfect Exalted Orb", "Perfect Chaos Orb", "Perfect Regal Orb"],
  ];
  const omenSide: [Affix | undefined, string | undefined][] = [[undefined, undefined], ["prefix", "Sinistral"], ["suffix", "Dextral"]];
  const total = (names: string[]) => { let c = 0; for (const n of names) { const p = price(n); if (p === undefined) return undefined; c += p; } return c; };

  // Essences usable on this base: replace kind (rare items) giving an acceptable mod for a target.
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

  function actions(s: S): Action[] {
    const out: Action[] = [];
    const push = (name: string, uses: string[], d: Dist) => {
      const c = total(uses);
      if (c === undefined || d.size === 0) return;
      out.push({ name, uses, cost: c, d });
    };
    if (s.magic) {
      if (room(s, "prefix") > 0 || room(s, "suffix") > 0)
        for (const [tier] of tiers) {
          const minLevel = MIN_LEVEL.augmentation![tier];
          if (minLevel !== undefined && goal.itemLevel < minLevel) continue;
          const name = tier === "normal" ? "Orb of Augmentation" : `${tier === "greater" ? "Greater" : "Perfect"} Orb of Augmentation`;
          push(name, [name], dist(addMod(s, { minLevel })));
        }
      const rare = { ...s, magic: undefined };
      for (const [tier, , , rg] of tiers) {
        const minLevel = MIN_LEVEL.regal![tier];
        if (minLevel !== undefined && goal.itemLevel < minLevel) continue;
        push(rg, [rg], dist(addMod(rare, { minLevel })));
      }
      for (const e of essenceFor) {
        const bit = 1 << e.target;
        if (e.kind !== "upgrade" || s.mask & bit) continue;
        push(e.name, [e.name], dist([{ s: { ...rare, mask: s.mask | bit }, p: 1 }]));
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
          push(`${ex}${omen ? ` + ${omen} Exaltation` : ""}`, uses, dist(addMod(s, { affix: a, minLevel })));
          // Omen of Greater Exaltation: two adds (with the side omen, both on that side)
          const two = then(addMod(s, { affix: a, minLevel }), (x) => (sides.some((y) => room(x, y) > 0) ? addMod(x, { affix: a, minLevel }) : []));
          push(`${ex} + Greater Exaltation${omen ? ` + ${omen} Exaltation` : ""}`, [...uses, "Omen of Greater Exaltation"], two);
        }
        if (nonFrac(a) > 0) {
          const chMin = MIN_LEVEL.chaos![tier];
          const erasure = omen ? [`Omen of ${omen} Erasure`] : [];
          push(`${ch}${omen ? ` + ${omen} Erasure` : ""}`, [ch, ...erasure], then(removeMod(s, a), (x) => addMod(x, { minLevel: chMin })));
        }
      }
    }
    for (const [a, omen] of omenSide) {
      if (nonFrac(a) > 0) push(`Orb of Annulment${omen ? ` + ${omen} Annulment` : ""}`, ["Orb of Annulment", ...(omen ? [`Omen of ${omen} Annulment`] : [])], dist(removeMod(s, a)));
    }
    // Replace-kind essences: remove a random non-fractured mod (only removals that leave room count), add the target.
    for (const e of essenceFor) {
      if (e.kind !== "replace" || s.mask & (1 << e.target)) continue;
      const a = side[e.target]!;
      const rem = removeMod(s).filter((r) => room(r.s, a) > 0);
      const tot = rem.reduce((x, r) => x + r.p, 0);
      if (tot === 0) continue;
      push(e.name, [e.name], dist(rem.map((r) => ({ s: { ...r.s, mask: r.s.mask | (1 << e.target) }, p: r.p / tot }))));
    }
    // Fracturing Orb: rare, no fractured mod, at least 4 mods; uniform pick.
    const mods = count(s, "prefix") + count(s, "suffix");
    if (s.frac === 0 && s.ffp + s.ffs === 0 && mods >= 4) {
      const picks: S[] = [];
      for (let i = 0; i < T; i++) if (s.mask & (1 << i)) picks.push({ ...s, frac: 1 << i });
      for (let k = 0; k < s.fp; k++) picks.push({ ...s, fp: s.fp - 1, ffp: 1 });
      for (let k = 0; k < s.fs; k++) picks.push({ ...s, fs: s.fs - 1, ffs: 1 });
      push("Fracturing Orb", ["Fracturing Orb"], dist(picks.map((x) => ({ s: x, p: 1 / picks.length }))));
    }
    return out;
  }

  // Start options from a fresh normal base.
  const empty: S = { mask: 0, frac: 0, fp: 0, fs: 0, ffp: 0, ffs: 0 };
  function startActions(): Action[] {
    const out: Action[] = [];
    const push = (name: string, uses: string[], d: Dist) => { const c = total(uses); if (c !== undefined && d.size) out.push({ name, uses, cost: c + (opts.basePrice ?? 0), d }); };
    // Orb of Alchemy: 4 sequential random adds (engine assumption)
    let d: Dist = dist([{ s: empty, p: 1 }]);
    for (let i = 0; i < 4; i++) d = then([...d.values()], (x) => addMod(x, {}));
    push("Orb of Alchemy", ["Orb of Alchemy"], d);
    // Orb of Transmutation: one random mod, then the magic item is a state of its own (augment / regal / essence / restart)
    for (const [tier] of tiers) {
      const minLevel = MIN_LEVEL.transmutation![tier];
      const name = tier === "normal" ? "Orb of Transmutation" : `${tier === "greater" ? "Greater" : "Perfect"} Orb of Transmutation`;
      if (minLevel !== undefined && goal.itemLevel < minLevel) continue;
      push(name, [name], dist(addMod({ ...empty, magic: true }, { minLevel })));
    }
    return out;
  }

  // ---- explore the state graph ---------------------------------------------------------------------------------
  const states = new Map<string, S>();
  const acts = new Map<string, Action[]>();
  const queue: S[] = [];
  const visit = (s: S) => { const k = key(s); if (!states.has(k)) { states.set(k, s); queue.push(s); } };
  const start = startActions();
  for (const a of start) for (const { s } of a.d.values()) visit(s);
  while (queue.length) {
    const s = queue.pop()!;
    if (s.mask === ALL) { acts.set(key(s), []); continue; }
    const as = actions(s);
    acts.set(key(s), as);
    for (const a of as) for (const { s: n } of a.d.values()) visit(n);
  }

  // ---- value iteration (minimise expected divines); restarting is always allowed --------------------------------
  const V = new Map<string, number>();
  for (const k of states.keys()) V.set(k, states.get(k)!.mask === ALL ? 0 : 1e9);
  let vStart = 1e9;
  const best = new Map<string, Action | null>();
  const maxIt = opts.maxIterations ?? 2000;
  for (let it = 0; it < maxIt; it++) {
    let delta = 0;
    for (const [k, as] of acts) {
      if (states.get(k)!.mask === ALL) continue;
      let bv = vStart; // restart
      let ba: Action | null = null;
      for (const a of as) {
        let v = a.cost;
        for (const [nk, { p }] of a.d) v += p * V.get(nk)!;
        if (v < bv) { bv = v; ba = a; }
      }
      delta = Math.max(delta, Math.abs(bv - V.get(k)!) / Math.max(1, bv));
      V.set(k, bv);
      best.set(k, ba);
    }
    let sv = 1e9;
    let sa: Action | null = null;
    for (const a of start) {
      let v = a.cost;
      for (const [nk, { p }] of a.d) v += p * V.get(nk)!;
      if (v < sv) { sv = v; sa = a; }
    }
    delta = Math.max(delta, Math.abs(sv - vStart) / Math.max(1, sv));
    vStart = sv;
    best.set(START, sa);
    if (delta < 1e-9) break;
  }
  if (vStart >= 1e8) notes.push("No combination of the available currency reaches this target.");

  const policy: Record<string, Step> = {};
  for (const [k, a] of best) {
    if (!a) { policy[k] = { action: "Restart with a new base", uses: [], next: [], cost: 0 }; continue; }
    for (const u of a.uses) used.add(u);
    policy[k] = { action: a.name, uses: a.uses, cost: a.cost, next: [...a.d].map(([nk, { p }]) => ({ key: nk, p })) };
  }
  for (const u of used) if (prices[u]?.lowVolume) notes.push(`${u}: thin market, price may be off.`);
  if (!opts.basePrice) notes.push("Bases are treated as free; the plan may restart often. Set basePrice for a real base cost.");
  notes.push("Not yet in the comparison: Whittling omens, desecration, reforging, corruption, catalysts.");
  notes.push("Odds treat non-target mods as interchangeable and ignore their mod groups (small approximation).");
  return { expectedCost: vStart, policy, states: Object.fromEntries(states), targets: goal.targets, uncertain, notes };
}

/** Expected number of each currency used when following the plan from a fresh base (Monte Carlo). */
export function shoppingList(plan: Plan, rng: () => number, runs = 20000, maxSteps = 5000): { counts: Record<string, number>; successRate: number } {
  const counts: Record<string, number> = {};
  let ok = 0;
  const ALL = (1 << plan.targets.length) - 1;
  for (let r = 0; r < runs; r++) {
    let k = START;
    for (let step = 0; step < maxSteps; step++) {
      if (k !== START && plan.states[k]!.mask === ALL) { ok++; break; }
      const st = plan.policy[k];
      if (!st || st.next.length === 0) { k = START; continue; }
      for (const u of st.uses) counts[u] = (counts[u] ?? 0) + 1;
      let x = rng();
      let nk = st.next[st.next.length - 1]!.key;
      for (const n of st.next) { if ((x -= n.p) < 0) { nk = n.key; break; } }
      k = nk;
    }
  }
  for (const u of Object.keys(counts)) counts[u] = counts[u]! / runs;
  return { counts, successRate: ok / runs };
}

/** Prices from data/build/currency.json (poe.ninja). "Low volume" = under 1 divine traded per day (heuristic). */
export function pricesFromCurrency(currency: Record<string, { name: string; market: { divine: number; volume_divine: number } | null }>): Prices {
  const out: Prices = {};
  for (const c of Object.values(currency)) if (c.market) out[c.name] = { divine: c.market.divine, lowVolume: c.market.volume_divine < 1 };
  return out;
}

export { START };
