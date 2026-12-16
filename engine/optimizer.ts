// Optimizer: cheapest expected cost to reach a set of target modifiers, comparing every modelled method.
// Spec, the state abstraction and its limits: docs/mechanics/optimizer.md
//
// The item is abstracted to: which targets are on it (fractured or not), which targets are blocked by a non-accepted
// mod of their own group, how many other ("filler") mods sit on each side split by level class, and the item's
// desecration state. Transition odds come from the real engine pools for a representative concrete item.

import type { AbyssLord, Affix, Bloodvial, BoneTier, GameData, Item, ItemMod, ModDef } from "./types";
import { CraftError, MIN_LEVEL, type Tier } from "./currency";
import { affixLimits, eligibleMods, type WeightOptions } from "./pool";
import { essenceKind, type EssenceTable } from "./essence";
import { desecrate, reveal, type Bone, type BoneKind } from "./desecration";
import { BLOODMARK_SUFFIX, FORGEMARK_PREFIX, FORGEMARK_SUFFIX, UNREVEALED_PREFIX, UNREVEALED_SUFFIX } from "./data";
import { applyMark, bloodPool, MATERIALS } from "./reforge";
import { vaal } from "./corruption";

/** Essences made by corrupting an essence monster (community list). */
const CORRUPTED_ESSENCES = new Set(["Essence of Hysteria", "Essence of Insanity", "Essence of Horror", "Essence of Delirium"]);

const START = "START";
const DEAD = "DEAD";

export interface Target { label: string; mods: string[] } // acceptable mod ids; all on one side
export interface Goal { baseId: string; itemLevel: number; targets: Target[] }

export interface PriceInfo { divine: number; lowVolume: boolean }
export type Prices = Record<string, PriceInfo>; // by currency name

export interface OptimizerOptions extends WeightOptions {
  basePrice: number;                    // divines for a fresh normal base (required: a free base makes "restart" look free)
  essences?: EssenceTable;
  essenceText?: Record<string, string>; // essence name -> in-game description (to tell upgrade vs replace)
  excluded?: string[];                  // currency names the user doesn't want to use
  maxIterations?: number;
  /** Called now and then during a long solve (about every half second) with what the search is doing. */
  onProgress?: (p: { phase: "explore" | "solve"; states: number; sweeps: number; seconds: number }) => void;
  /** Stop exploring past this many states (the solve throws a CraftError saying the goal is too large). */
  maxStates?: number;
  includeAllActions?: boolean;          // also return every action's outcome distribution per state (tests, UI alternatives)
  markSide?: "kept" | "either";
  alsoFrom?: S[];                       // extra states to solve from (the player's current item), besides a fresh base         // where a reforged Forgemark lands (unverified; default "kept", as in engine/reforge.ts)
}

/** Desecration state of the item. */
export type Des =
  | { k: "none" }
  | { k: "unrevealed"; side: Affix; ancient: boolean; lord?: AbyssLord }
  | { k: "target"; t: number }                 // a revealed desecrated mod that is target t
  | { k: "filler"; side: Affix; low: boolean } // a revealed desecrated non-target mod (not counted in f)
  ;

/** Abstract state. Fillers: f = [prefix low, prefix high, suffix low, suffix high] (unfractured), ff = [prefix, suffix]
 *  (fractured). "Low" = mod level below the lowest level any target accepts (so it is below every target).
 *  blk: targets blocked by a non-accepted mod of their own group; blkLow: which of those blockers are low.
 *  A fractured blocker makes the goal impossible: that item is DEAD (only restart is left). */
export interface S {
  magic?: boolean; mask: number; frac: number; blk: number; blkLow: number;
  f: [number, number, number, number]; ff: [number, number]; d: Des;
  /** Forgemarks / Bloodmark waiting for the Reforging Bench, sorted codes: "p0", "s35", "p50" (side + minimum level),
   *  "b:<vial>" (Bloodmark, always a suffix). */
  mk?: string[];
}
const desKey = (d: Des) =>
  d.k === "none" ? "-" : d.k === "unrevealed" ? `U${d.side[0]}${d.ancient ? "a" : ""}${d.lord ?? ""}` : d.k === "target" ? `T${d.t}` : `F${d.side[0]}${d.low ? "L" : "H"}`;
const key = (s: S) =>
  s.mask < 0 ? DEAD : `${s.magic ? "M" : "R"}|${s.mask}|${s.frac}|${s.blk}.${s.blkLow}|${s.f.join(",")}|${s.ff.join(",")}|${desKey(s.d)}${s.mk?.length ? `|${s.mk.join(",")}` : ""}`;
const markSide = (code: string): Affix => (code[0] === "p" ? "prefix" : "suffix");
const DEAD_STATE: S = { mask: -1, frac: 0, blk: 0, blkLow: 0, f: [0, 0, 0, 0], ff: [0, 0], d: { k: "none" } };
const fi = (a: Affix, low: boolean) => (a === "prefix" ? 0 : 2) + (low ? 0 : 1);
const si = (a: Affix) => (a === "prefix" ? 0 : 1);

export interface Step { action: string; uses: string[]; next: { key: string; p: number }[]; cost: number; value: number; flags: string[] }

export interface Plan {
  expectedCost: number;           // divines, from a fresh base
  policy: Record<string, Step>;   // best action per abstract state
  states: Record<string, S>;
  targets: Target[];
  uncertain: boolean;             // a step the plan can reach uses a weight that isn't "measured", or an unverified rule
  reasons: string[];              // why it is uncertain
  unknownWeights: boolean;        // a reachable step uses a weight with no measurement at all (see weightSensitivity)
  converged: boolean;
  notes: string[];
  allActions?: Record<string, Step[]>;
}

const FILLER: Record<Affix, string> = { prefix: "OptimizerFillerPrefix", suffix: "OptimizerFillerSuffix" };
const LORD_OMEN: Record<AbyssLord, string> = { amanamu: "Omen of the Liege", kurgal: "Omen of the Blackblooded", ulaman: "Omen of the Sovereign" };
const BONE_NAME: Record<Exclude<BoneKind, "altered_collarbone">, string> = { jawbone: "Jawbone", rib: "Rib", collarbone: "Collarbone", cranium: "Cranium" };
const BONE_TIER: Record<BoneTier, string> = { gnawed: "Gnawed", preserved: "Preserved", ancient: "Ancient" };

function withFillers(data: GameData): GameData {
  if (data.mods[FILLER.prefix]) return data;
  const mk = (affix: Affix): ModDef => ({
    name: "Filler", affix, domain: "filler", text: null, type: "Filler", groups: [], level: 0, stats: [],
    spawn: [], tags: [], crafting_tags: [], adds_tags: [], since_0_4: "unchanged",
  });
  return { ...data, mods: { ...data.mods, [FILLER.prefix]: mk("prefix"), [FILLER.suffix]: mk("suffix") } };
}

type P = { s: S; p: number };

export function optimize(dataIn: GameData, goal: Goal, prices: Prices, opts: OptimizerOptions): Plan {
  const data = withFillers(dataIn);
  const T = goal.targets.length;
  if (T === 0 || T > 6) throw new Error("Give 1 to 6 targets");
  if (!(opts.basePrice >= 0)) throw new Error("basePrice (divines for a fresh base) is required");
  const notes: string[] = [];
  for (const t of goal.targets) if (t.mods.length === 0) throw new Error(`Target ${t.label} has no accepted modifier`);
  const side: Affix[] = goal.targets.map((t) => {
    const sides = new Set(t.mods.map((id) => data.mods[id]!.affix));
    if (sides.size !== 1) throw new Error(`Target ${t.label} mixes prefixes and suffixes`);
    return [...sides][0]!;
  });
  const ALL = (1 << T) - 1;
  // Vaal Orb chance of the "affixes randomised" outcome. Community: 1/4 each where a special outcome exists. Classes
  // without one (rings, amulets, belts...) are only assumed to split 1/3 each, so the optimizer uses the lower 1/4
  // everywhere (conservative). Undefined where the engine doesn't model the Vaal Orb.
  let vaalReroll: number | undefined;
  try { vaalReroll = Math.min(0.25, vaal(data, { baseId: goal.baseId, itemLevel: goal.itemLevel, rarity: "rare", mods: [] }).reroll); } catch { vaalReroll = undefined; }
  // Mod groups each target lives in. A non-accepted mod in one of these groups blocks the target.
  const tGroups = goal.targets.map((t) => new Set(t.mods.flatMap((id) => data.mods[id]!.groups)));
  for (let i = 0; i < T; i++)
    for (let j = i + 1; j < T; j++)
      if ([...tGroups[i]!].some((g) => tGroups[j]!.has(g))) throw new Error(`Targets ${goal.targets[i]!.label} and ${goal.targets[j]!.label} share a mod group, so they can't both be on one item`);
  goal.targets.forEach((t) => {
    const sig = new Set(t.mods.map((id) => `${data.mods[id]!.groups.join(",")}|${data.mods[id]!.adds_tags.join(",")}`));
    if (sig.size > 1) notes.push(`${t.label}: the accepted mods differ in mod group or added tags; odds after it rolls use one of them.`);
  });
  // Level threshold for "low" non-target mods: below every accepted level, so below any target on the item.
  const LOW = Math.min(...goal.targets.flatMap((t) => t.mods.map((id) => data.mods[id]!.level)));
  const isLow = (id: string) => data.mods[id]!.level < LOW;

  const base: Item = { baseId: goal.baseId, itemLevel: goal.itemLevel, rarity: "rare", mods: [] };
  const lim = affixLimits(data, base, "rare");
  const magicLim = affixLimits(data, base, "magic");
  const excluded = new Set(opts.excluded ?? []);
  const price = (name: string): number | undefined => (excluded.has(name) ? undefined : prices[name]?.divine);

  // Representative concrete mods.
  const rep = goal.targets.map((t) => [...t.mods].sort((a, b) => data.mods[b]!.level - data.mods[a]!.level).find((id) => data.mods[id]!.level <= goal.itemLevel) ?? t.mods[0]!);
  const blockerRep = (i: number, low: boolean): string | undefined =>
    Object.entries(data.mods)
      .filter(([id, m]) => !goal.targets[i]!.mods.includes(id) && m.affix === side[i] && m.level <= goal.itemLevel && m.domain !== "desecrated"
        && m.groups.some((g) => tGroups[i]!.has(g)) && (m.level < LOW) === low)
      .sort((a, b) => b[1].level - a[1].level)[0]?.[0];
  const blockerReps = goal.targets.map((_, i) => ({ low: blockerRep(i, true), high: blockerRep(i, false) }));

  const concrete = (s: S, rarity: Item["rarity"] = s.magic ? "magic" : "rare"): Item => {
    const mods: ItemMod[] = [];
    for (let i = 0; i < T; i++)
      if (s.mask & (1 << i)) mods.push({ id: rep[i]!, ...(s.frac & (1 << i) ? { fractured: true } : {}), ...(s.d.k === "target" && s.d.t === i ? { desecrated: true } : {}) });
    for (let i = 0; i < T; i++)
      if (s.blk & (1 << i)) { const r = s.blkLow & (1 << i) ? blockerReps[i]!.low : blockerReps[i]!.high; mods.push({ id: r ?? blockerReps[i]!.high ?? blockerReps[i]!.low! }); }
    const nP = s.f[0] + s.f[1] + s.ff[0], nS = s.f[2] + s.f[3] + s.ff[1];
    for (let k = 0; k < nP; k++) mods.push({ id: FILLER.prefix, ...(k < s.ff[0] ? { fractured: true } : {}) });
    for (let k = 0; k < nS; k++) mods.push({ id: FILLER.suffix, ...(k < s.ff[1] ? { fractured: true } : {}) });
    const d = s.d;
    if (d.k === "filler") mods.push({ id: FILLER[d.side], desecrated: true });
    if (d.k === "unrevealed")
      mods.push({ id: d.side === "prefix" ? UNREVEALED_PREFIX : UNREVEALED_SUFFIX, desecrated: true, unrevealed: { ...(d.ancient ? { minLevel: 40 } : {}), ...(d.lord ? { lord: d.lord } : {}) } });
    for (const code of s.mk ?? []) {
      if (code[0] === "b") mods.push({ id: BLOODMARK_SUFFIX, mark: { kind: "bloodmark", vial: code.slice(2) as Bloodvial } });
      else { const lvl = Number(code.slice(1)); mods.push({ id: code[0] === "p" ? FORGEMARK_PREFIX : FORGEMARK_SUFFIX, mark: { kind: "forgemark", ...(lvl ? { minLevel: lvl } : {}) } }); }
    }
    return { ...base, rarity, mods };
  };
  const count = (s: S, a: Affix) => {
    let c = a === "prefix" ? s.f[0] + s.f[1] + s.ff[0] : s.f[2] + s.f[3] + s.ff[1];
    for (let i = 0; i < T; i++) if (side[i] === a && (s.mask | s.blk) & (1 << i)) c++;
    if ((s.d.k === "unrevealed" || s.d.k === "filler") && s.d.side === a) c++;
    for (const code of s.mk ?? []) if (markSide(code) === a) c++;
    return c;
  };
  const room = (s: S, a: Affix) => (s.magic ? magicLim : lim)[a] - count(s, a);

  // ---- primitive transitions --------------------------------------------------------------------------------
  type Dist = Map<string, P>;
  const add = (d: Dist, s: S, p: number) => {
    const k = key(s);
    const e = d.get(k);
    if (e) e.p += p;
    else d.set(k, { s, p });
  };
  const withF = (s: S, a: Affix, low: boolean, delta: number): S => {
    const f = [...s.f] as S["f"];
    f[fi(a, low)]! += delta;
    return { ...s, f };
  };
  interface PoolSplit { target: number[]; blocker: [number, number][]; filler: number[]; inexact: boolean; unknown: boolean }
  const poolCache = new Map<string, PoolSplit>();
  let inexact = false; // set by addMod while one action's distribution is built
  let unknownW = false;
  /** Distribution of one added random mod. vial: draw from that Bloodvial's Bloodforged pool instead.
   *  fractured: the new mod is fractured (Reforging Bench); a fractured blocker makes the item DEAD. */
  function addMod(s: S, q: { affix?: Affix; minLevel?: number; vial?: Bloodvial; fractured?: boolean }): P[] {
    const rar = s.magic ? "magic" : "rare";
    // The pool depends only on present targets and blockers, which sides have room, and the query (fillers and
    // placeholders have no groups or tags).
    const ck = `${rar}|${s.mask}|${s.blk}.${s.blkLow}|${room(s, "prefix") > 0}|${room(s, "suffix") > 0}|${q.affix ?? ""}|${q.minLevel ?? ""}|${q.vial ?? ""}`;
    let pc = poolCache.get(ck);
    if (!pc) {
      const pool = q.vial ? bloodPool(data, concrete(s), q.vial, opts) : eligibleMods(data, concrete(s), { affix: q.affix, minLevel: q.minLevel, rarity: rar }, opts);
      pc = { target: new Array(T).fill(0), blocker: goal.targets.map(() => [0, 0]), filler: [0, 0, 0, 0], inexact: false, unknown: false };
      for (const e of pool) {
        if (e.status !== "measured") pc.inexact = true;
        if (e.status === "unknown" || e.status === "missing") pc.unknown = true;
        const t = goal.targets.findIndex((tg, i) => !(s.mask & (1 << i)) && tg.mods.includes(e.modId));
        if (t >= 0) { pc.target[t]! += e.weight; continue; }
        const groups = data.mods[e.modId]!.groups;
        const b = goal.targets.findIndex((_, i) => !((s.mask | s.blk) & (1 << i)) && groups.some((g) => tGroups[i]!.has(g)));
        if (b >= 0) pc.blocker[b]![isLow(e.modId) ? 0 : 1] += e.weight;
        else pc.filler[fi(e.affix, isLow(e.modId))]! += e.weight;
      }
      poolCache.set(ck, pc);
    }
    inexact ||= pc.inexact;
    unknownW ||= pc.unknown;
    const total = pc.target.reduce((a, b) => a + b, 0) + pc.blocker.reduce((a, b) => a + b[0] + b[1], 0) + pc.filler.reduce((a, b) => a + b, 0);
    if (total === 0) return [];
    const out: P[] = [];
    if (q.fractured) {
      pc.target.forEach((w, i) => { if (w > 0) out.push({ s: { ...s, mask: s.mask | (1 << i), frac: s.frac | (1 << i) }, p: w / total }); });
      const dead = pc.blocker.reduce((a, b) => a + b[0] + b[1], 0);
      if (dead > 0) out.push({ s: DEAD_STATE, p: dead / total });
      for (const a of ["prefix", "suffix"] as Affix[]) {
        const w = pc.filler[fi(a, true)]! + pc.filler[fi(a, false)]!;
        if (w > 0) { const ff = [...s.ff] as S["ff"]; ff[si(a)]++; out.push({ s: { ...s, ff }, p: w / total }); }
      }
      return out;
    }
    pc.target.forEach((w, i) => { if (w > 0) out.push({ s: { ...s, mask: s.mask | (1 << i) }, p: w / total }); });
    pc.blocker.forEach(([wl, wh], i) => {
      if (wl > 0) out.push({ s: { ...s, blk: s.blk | (1 << i), blkLow: s.blkLow | (1 << i) }, p: wl / total });
      if (wh > 0) out.push({ s: { ...s, blk: s.blk | (1 << i) }, p: wh / total });
    });
    pc.filler.forEach((w, j) => { if (w > 0) out.push({ s: withF(s, j < 2 ? "prefix" : "suffix", j % 2 === 0, 1), p: w / total }); });
    return out;
  }

  /** The removable (non-fractured) mods of a state, each as the state after removing it. */
  interface Removal { s: S; affix: Affix; low: boolean | "target" | "unrevealed" }
  function removals(s: S, affix?: Affix): Removal[] {
    const out: Removal[] = [];
    const ok = (a: Affix) => !affix || a === affix;
    const clearD = (x: S): S => ({ ...x, d: { k: "none" } });
    for (let i = 0; i < T; i++)
      if (s.mask & (1 << i) && !(s.frac & (1 << i)) && ok(side[i]!)) {
        const x: S = { ...s, mask: s.mask & ~(1 << i) };
        out.push({ s: s.d.k === "target" && s.d.t === i ? clearD(x) : x, affix: side[i]!, low: "target" });
      }
    for (let i = 0; i < T; i++)
      if (s.blk & (1 << i) && ok(side[i]!)) out.push({ s: { ...s, blk: s.blk & ~(1 << i), blkLow: s.blkLow & ~(1 << i) }, affix: side[i]!, low: !!(s.blkLow & (1 << i)) });
    for (const a of ["prefix", "suffix"] as Affix[])
      for (const low of [true, false]) {
        if (!ok(a)) continue;
        for (let k = 0; k < s.f[fi(a, low)]!; k++) out.push({ s: withF(s, a, low, -1), affix: a, low });
      }
    if (s.d.k === "filler" && ok(s.d.side)) out.push({ s: clearD(s), affix: s.d.side, low: s.d.low });
    if (s.d.k === "unrevealed" && ok(s.d.side)) out.push({ s: clearD(s), affix: s.d.side, low: "unrevealed" });
    return out;
  }
  const uniform = (rs: Removal[]): P[] => rs.map((r) => ({ s: r.s, p: 1 / rs.length }));
  const then = (first: P[], f: (s: S) => P[]): Dist => {
    const d: Dist = new Map();
    for (const a of first) {
      const nx = f(a.s);
      if (nx.length === 0) { add(d, a.s, a.p); continue; }
      for (const b of nx) add(d, b.s, a.p * b.p);
    }
    return d;
  };
  const dist = (xs: P[]): Dist => { const d: Dist = new Map(); for (const x of xs) add(d, x.s, x.p); return d; };

  // ---- actions -------------------------------------------------------------------------------------------------
  /** alts: one outcome distribution, or several when the model can't tell which happens; then the worst is assumed. */
  interface Action { name: string; uses: string[]; cost: number; alts: Dist[]; flags: string[]; unknown: boolean }
  const tiers: [Tier, string, string, string][] = [
    ["normal", "Exalted Orb", "Chaos Orb", "Regal Orb"],
    ["greater", "Greater Exalted Orb", "Greater Chaos Orb", "Greater Regal Orb"],
    ["perfect", "Perfect Exalted Orb", "Perfect Chaos Orb", "Perfect Regal Orb"],
  ];
  const tierName = (tier: Tier, orb: string) => (tier === "normal" ? orb : `${tier === "greater" ? "Greater" : "Perfect"} ${orb}`);
  // Crystallisation omens work on "Alloy, Perfect or Corrupted" essences (game text). Essence of the Abyss / Breach
  // are not named by that text, so they get no Crystallisation variant.
  const crystallisable = (name: string) => / Alloy$/.test(name) || name.startsWith("Perfect ") || CORRUPTED_ESSENCES.has(name);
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

  // Bones and lord omens that work on this base (asks the engine, so its rules stay the single source).
  const bones: { bone: Bone; name: string; lord?: AbyssLord }[] = [];
  for (const kind of Object.keys(BONE_NAME) as (keyof typeof BONE_NAME)[])
    for (const tier of Object.keys(BONE_TIER) as BoneTier[])
      for (const lord of [undefined, "amanamu", "kurgal", "ulaman"] as (AbyssLord | undefined)[]) {
        try { desecrate(data, base, { kind, tier }, lord ? { lord } : {}); } catch (e) { if (e instanceof CraftError) continue; throw e; }
        bones.push({ bone: { kind, tier }, name: `${BONE_TIER[tier]} ${BONE_NAME[kind]}`, lord });
      }

  // Reforging materials that work on this base (asks the engine). Upgrading Forgemarks (item level 35 or lower,
  // campaign only) are not compared.
  const materials: { name: string; minLevel: number; vial?: Bloodvial }[] = [];
  for (const [name, mat] of Object.entries(MATERIALS)) {
    if (mat.mark.kind === "upgrading") continue;
    const probe: Item = { ...base, mods: [{ id: FILLER.prefix }, { id: FILLER.suffix }] };
    try { applyMark(data, probe, name, mat.mark.kind === "bloodmark" ? FILLER.suffix : FILLER.prefix); } catch (e) { if (e instanceof CraftError) continue; throw e; }
    materials.push({ name, minLevel: mat.mark.minLevel ?? 0, ...(mat.mark.vial ? { vial: mat.mark.vial } : {}) });
  }

  const WEIGHTS = "uses spawn weights measured before 1.0 for mods that changed in 1.0, or estimated ones";
  function maker(out: Action[], extraCost = 0) {
    return (name: string, uses: string[], build: () => Dist | Dist[], flags: string[] = []) => {
      const c = total(uses);
      if (c === undefined) return;
      inexact = false;
      unknownW = false;
      let built: Dist | Dist[];
      try { built = build(); } catch (e) { if (e instanceof CraftError) return; throw e; }
      const alts = (Array.isArray(built) ? built : [built]).filter((d) => d.size > 0);
      if (alts.length === 0) return;
      out.push({ name, uses, cost: c + extraCost, alts, flags: inexact ? [...flags, WEIGHTS] : flags, unknown: unknownW });
    };
  }
  const revealCache = new Map<string, ReturnType<typeof reveal>>();
  const permutations = (xs: number[]): number[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));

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
      const rare: S = { ...s, magic: undefined };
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

    // Unrevealed desecrated mod: reveal it (free at the Well of Souls), optionally with Omen of Abyssal Echoes.
    // Nothing else is offered on such a state: revealing is free and never makes the item worse than not revealing.
    if (s.d.k === "unrevealed") {
      const d = s.d;
      const missing = goal.targets.map((_, i) => i).filter((i) => side[i] === d.side && !(s.mask & (1 << i)) && !blocked(s, i));
      const item = concrete(s);
      for (const echoes of [false, true])
        for (const order of permutations(missing)) {
          if (order.length === 0) continue;
          const label = `Reveal at the Well of Souls${echoes ? " + Abyssal Echoes" : ""}${order.length > 1 ? ` (take ${order.map((i) => goal.targets[i]!.label).join(" over ")})` : ""}`;
          push(label, echoes ? ["Omen of Abyssal Echoes"] : [], () => {
            const wanted = order.flatMap((i) => goal.targets[i]!.mods);
            // The reveal pool depends on present targets, blockers and the unrevealed mod only (fillers have no groups).
            const rk = `${s.mask}|${s.blk}.${s.blkLow}|${desKey(d)}|${order.join(",")}|${echoes}`;
            let r = revealCache.get(rk);
            if (!r) { r = reveal(data, item, wanted, { ...opts, echoes, lordGuarantee: "all" }); revealCache.set(rk, r); }
            inexact = true;
            if (r.weightsUsed.some((w) => w.status === "unknown" || w.status === "missing")) unknownW = true;
            const res: P[] = [];
            for (const h of r.hits) {
              const id = h.item.mods.find((m) => m.desecrated && !m.unrevealed && wanted.includes(m.id))!.id;
              const t = order.find((i) => goal.targets[i]!.mods.includes(id))!;
              res.push({ s: { ...s, mask: s.mask | (1 << t), d: { k: "target", t } }, p: h.p });
            }
            if (r.miss > 0) res.push({ s: { ...s, d: { k: "filler", side: d.side, low: false } }, p: r.miss });
            return dist(res);
          }, ["reveal rules and desecrated-mod weights are community-sourced or unknown",
            "on a miss the player is assumed to take an option that blocks no target, counted as a high-level mod"]);
        }
      if (missing.length === 0)
        push("Reveal at the Well of Souls", [], () => dist([{ s: { ...s, d: { k: "filler", side: d.side, low: false } }, p: 1 }]));
      return out;
    }

    // Reforging: mark mods (the player's choice), then reforge. Once a mark is on the item the model offers only more
    // marks or the reforge (a restriction: whether other currency interacts with marks is unverified).
    if (s.frac === 0 && s.ff[0] + s.ff[1] === 0) {
      const choices = new Map<string, { r: Removal; what: string }>();
      for (const r of removals(s)) {
        if (r.low === "target" || r.low === "unrevealed" || (s.d.k === "filler" && desKey(r.s.d) === "-")) continue; // desecrated: unverified, skipped
        const blockerOf = goal.targets.findIndex((_, i) => blocked(s, i) && !blocked(r.s, i));
        const what = blockerOf >= 0 ? `the ${r.low ? "low" : "high"} mod blocking ${goal.targets[blockerOf]!.label}` : `a ${r.low ? "low" : "high"} ${r.affix} (non-target)`;
        if (!choices.has(key(r.s))) choices.set(key(r.s), { r, what });
      }
      for (const { r, what } of choices.values())
        for (const m of materials) {
          if (m.vial && (r.affix !== "suffix" || (s.mk ?? []).some((c) => c[0] === "b") || bloodPool(data, concrete(r.s), m.vial, opts).length === 0)) continue;
          const code = m.vial ? `b:${m.vial}` : `${r.affix[0]}${m.minLevel}`;
          const next: S = { ...r.s, mk: [...(s.mk ?? []), code].sort() };
          push(`${m.name} on ${what}`, [m.name], () => dist([{ s: next, p: 1 }]), m.vial ? ["Bloodforged weights are unknown"] : []);
        }
    }
    if (s.mk?.length) {
      const resolve = (x: S): P[] => {
        if (x.mask < 0 || !x.mk?.length) return [{ s: x, p: 1 }];
        const [code, ...rest] = x.mk;
        const without: S = { ...x, mk: rest.length ? rest : undefined };
        const draws = code![0] === "b"
          ? addMod(without, { vial: code!.slice(2) as Bloodvial, fractured: true })
          : addMod(without, { affix: opts.markSide === "either" ? undefined : markSide(code!), minLevel: Number(code!.slice(1)) || undefined, fractured: true });
        if (draws.length === 0) throw new CraftError("No modifier can appear for one of the marks");
        return draws.flatMap((d) => resolve(d.s).map((e) => ({ s: e.s, p: d.p * e.p })));
      };
      push("Reforge at the Reforging Bench", [], () => dist(resolve(s)),
        [opts.markSide === "either" ? "scenario: a Forgemark may land on either side" : "a Forgemark is assumed to keep the replaced mod's side (unverified)"]);
      return out;
    }
    const nonFrac = (a?: Affix) => removals(s, a).length;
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
        const chMin = MIN_LEVEL.chaos![tier];
        const erasure = omen ? [`Omen of ${omen} Erasure`] : [];
        if (nonFrac(a) > 0)
          push(`${ch}${omen ? ` + ${omen} Erasure` : ""}`, [ch, ...erasure], () => then(uniform(removals(s, a)), (x) => addMod(x, { minLevel: chMin })));
        // Omen of Whittling: removes the lowest-level mod. Low non-target mods are below every target, so if there is one,
        // the removed mod is one of the lows. Which one, or (with no low) which of the rest, the abstract state can't
        // tell: every possibility is kept as an alternative and the solver assumes the worst one.
        const cand = removals(s, a).filter((r) => r.low !== "unrevealed");
        if (cand.length > 0) {
          const lows = cand.filter((r) => r.low === true);
          const pool = lows.length ? lows : cand;
          const distinct = [...new Map(pool.map((r) => [key(r.s), r.s])).values()];
          const flags = [distinct.length > 1 ? "which mod is the lowest is unknown here; the worst case is assumed" : "",
            omen ? "Whittling with an Erasure omen (lowest within that side) is community-reported, unverified" : ""].filter(Boolean);
          push(`${ch} + Whittling${omen ? ` + ${omen} Erasure` : ""}`, [ch, "Omen of Whittling", ...erasure],
            () => distinct.map((x) => then([{ s: x, p: 1 }], (y) => addMod(y, { minLevel: chMin }))), flags);
        }
      }
    }
    // Vaal Orb as a last gamble: only the "1-3 affixes randomised" branch can change mods (k Chaos-style steps, k uniform
    // 1..3). The item is corrupted afterwards and can't be crafted further, so any result that isn't the goal is lost.
    if (vaalReroll !== undefined && s.d.k === "none" && nonFrac() > 0) {
      const r = vaalReroll;
      push("Vaal Orb", ["Vaal Orb"], () => {
        const d: Dist = new Map();
        let cur: P[] = [{ s, p: 1 }];
        for (let k = 1; k <= 3; k++) {
          cur = [...then(cur, (x) => (x.mask < 0 ? [] : [...then(uniform(removals(x)), (y) => addMod(y, {})).values()])).values()];
          for (const x of cur) add(d, x.s.mask === ALL && x.s.d.k !== "unrevealed" ? x.s : DEAD_STATE, (r / 3) * x.p);
        }
        add(d, DEAD_STATE, 1 - r);
        return d;
      }, ["Vaal Orb: the 1-in-4 chance to randomise 1-3 mods (Chaos-style) is community-sourced, and on classes without a special outcome it is an assumption",
        "a corrupted item that misses the goal is treated as lost"]);
    }
    for (const [a, omen] of omenSide) {
      if (nonFrac(a) > 0) push(`Orb of Annulment${omen ? ` + ${omen} Annulment` : ""}`, ["Orb of Annulment", ...(omen ? [`Omen of ${omen} Annulment`] : [])], () => dist(uniform(removals(s, a))));
    }
    // Omen of Light: the next Annulment removes only the desecrated mod.
    if (s.d.k === "target" || s.d.k === "filler") {
      const d = s.d;
      const after: S = d.k === "target" ? { ...s, mask: s.mask & ~(1 << d.t), d: { k: "none" } } : { ...s, d: { k: "none" } };
      push("Orb of Annulment + Light", ["Orb of Annulment", "Omen of Light"], () => dist([{ s: after, p: 1 }]));
    }
    // Replace-kind essences: remove a random non-fractured mod (only removals that leave room count), add the target.
    // A blocker of the target's group must be the removed mod, else the essence can't add the target.
    for (const e of essenceFor) {
      if (e.kind !== "replace" || s.mask & (1 << e.target)) continue;
      const a = side[e.target]!;
      // Omen of Sinistral / Dextral Crystallisation: the removed mod is a prefix / suffix.
      for (const [ra, omen] of omenSide) {
        if (omen && !crystallisable(e.name)) continue;
        const rem = removals(s, ra).filter((r) => room(r.s, a) > 0 && !blocked(r.s, e.target));
        if (rem.length === 0) continue;
        push(`${e.name}${omen ? ` + ${omen} Crystallisation` : ""}`, [e.name, ...(omen ? [`Omen of ${omen} Crystallisation`] : [])],
          () => dist(rem.map((r) => ({ s: { ...r.s, mask: r.s.mask | (1 << e.target) }, p: 1 / rem.length }))),
          ["the engine's replace-essence rule (which mod is removed) is community-sourced",
            ...(omen && CORRUPTED_ESSENCES.has(e.name) ? ["which essences count as 'Corrupted' for Crystallisation omens is community-sourced"] : [])]);
      }
    }
    // Fracturing Orb: no fractured mod, at least 4 fracturable mods (desecrated ones don't count); uniform pick.
    if (s.frac === 0 && s.ff[0] + s.ff[1] === 0) {
      const picks: S[] = [];
      for (let i = 0; i < T; i++) if (s.mask & (1 << i) && !(s.d.k === "target" && s.d.t === i)) picks.push({ ...s, frac: 1 << i });
      for (let i = 0; i < T; i++) if (blocked(s, i)) picks.push(DEAD_STATE);
      for (const a of ["prefix", "suffix"] as Affix[])
        for (const low of [true, false])
          for (let k = 0; k < s.f[fi(a, low)]!; k++) { const x = withF(s, a, low, -1); const ff = [...x.ff] as S["ff"]; ff[si(a)]++; picks.push({ ...x, ff }); }
      if (picks.length >= 4) push("Fracturing Orb", ["Fracturing Orb"], () => dist(picks.map((x) => ({ s: x, p: 1 / picks.length }))));
    }
    // Desecration: a bone adds an unrevealed mod (a random side when both are open, else it replaces a random mod).
    if (s.d.k === "none")
      for (const b of bones)
        for (const [a, omen] of omenSide) {
          const uses = [b.name, ...(b.lord ? [LORD_OMEN[b.lord]] : []), ...(omen ? [`Omen of ${omen} Necromancy`] : [])];
          const label = `${b.name}${b.lord ? ` + ${LORD_OMEN[b.lord].replace("Omen of ", "")}` : ""}${omen ? ` + ${omen} Necromancy` : ""}`;
          const sides = a ? [a] : (["prefix", "suffix"] as Affix[]);
          const open = sides.filter((x) => room(s, x) > 0);
          const un = (x: S, sd: Affix): S => ({ ...x, d: { k: "unrevealed", side: sd, ancient: b.bone.tier === "ancient", ...(b.lord ? { lord: b.lord } : {}) } });
          if (open.length > 0) push(label, uses, () => dist(open.map((x) => ({ s: un(s, x), p: 1 / open.length }))), open.length > 1 ? ["50/50 side split assumed (community)"] : []);
          else {
            const rs = removals(s, a);
            if (rs.length) push(label, uses, () => dist(rs.map((r) => ({ s: un(r.s, r.affix), p: 1 / rs.length }))), ["full item: uniform removal assumed (community)"]);
          }
        }
    return out;
  }

  // Start options from a fresh normal base.
  const empty: S = { mask: 0, frac: 0, blk: 0, blkLow: 0, f: [0, 0, 0, 0], ff: [0, 0], d: { k: "none" } };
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
  // Every state gets an index when first seen (0 is START). Each action is compiled to flat arrays at once, so the
  // outcome lists with their item states are not kept in memory (they used ~45 KB per state on 5-mod goals).
  const isGoal = (s: S) => s.mask === ALL && !s.magic && s.d.k !== "unrevealed";
  const states = new Map<string, S>();
  const keys: string[] = [START];
  const idx = new Map<string, number>([[START, 0]]);
  const queue: S[] = [];
  const visit = (s: S): number => {
    const k = key(s);
    let i = idx.get(k);
    if (i === undefined) { i = keys.length; idx.set(k, i); keys.push(k); states.set(k, s); queue.push(s); }
    return i;
  };
  const T0 = Date.now();
  let lastTick = Date.now();
  let itN = 0;
  const tick = (phase: "explore" | "solve") => {
    const now = Date.now();
    if (opts.onProgress && now - lastTick > 500) { lastTick = now; opts.onProgress({ phase, states: states.size, sweeps: itN, seconds: (now - T0) / 1000 }); }
  };
  // Each compiled action keeps its self-loop apart: repeating an action until the state changes costs
  // (cost + sum over other outcomes p*V) / (1 - p_self), which is exact and makes the sweeps converge much faster.
  interface Part { to: Int32Array; p: Float64Array; stay: number }
  type Meta = Omit<Action, "alts">;
  interface CA { a: Meta; cost: number; parts: Part[]; sig: string; self: number }
  const compile = (self: number) => (act: Action): CA => {
    const sigs: string[] = [];
    const parts = act.alts.map((d) => {
      const es = [...d.values()].map((e) => [visit(e.s), e.p] as const);
      sigs.push(es.map(([t, p]) => `${t}:${p.toPrecision(15)}`).sort().join(";"));
      const stay = es.filter(([t]) => t === self).reduce((x, [, p]) => x + p, 0);
      const rest = es.filter(([t]) => t !== self);
      return { to: Int32Array.from(rest.map(([t]) => t)), p: Float64Array.from(rest.map(([, p]) => p)), stay };
    });
    const { alts: _drop, ...a } = act;
    return { a, cost: act.cost, parts, sig: sigs.sort().join("||"), self };
  };
  // Drop exactly dominated actions: same outcome distribution, higher price (e.g. a Greater orb whose floor changes nothing).
  const prune = (cs: CA[]) => {
    const bestBySig = new Map<string, CA>();
    for (const c of cs) { const o = bestBySig.get(c.sig); if (!o || c.cost < o.cost) bestBySig.set(c.sig, c); }
    const kept = cs.filter((c) => bestBySig.get(c.sig) === c);
    for (const c of cs) c.sig = ""; // only needed here; the strings are large
    return kept;
  };
  const cacts: CA[][] = [];
  const fullActs: CA[][] | undefined = opts.includeAllActions ? [] : undefined;
  cacts[0] = prune(startActions().map(compile(-1)));
  for (const x of opts.alsoFrom ?? []) visit(x); // e.g. the player's current item (guide tracker)
  while (queue.length) {
    tick("explore");
    if (opts.maxStates && states.size > opts.maxStates)
      throw new CraftError(`This goal is too large to solve here (more than ${opts.maxStates.toLocaleString("en-US")} item states). Try fewer mods or accept lower tiers.`);
    const s = queue.pop()!;
    const k = key(s);
    const i = idx.get(k)!;
    if (isGoal(s) || k === DEAD) { cacts[i] = []; if (fullActs) fullActs[i] = []; continue; }
    const all = actions(s).map(compile(i));
    cacts[i] = prune(all);
    if (fullActs) fullActs[i] = all;
  }

  if (process.env.OPT_DEBUG) console.log('explored', Date.now() - T0, states.size);
  // ---- value iteration (minimise expected divines); restarting is always allowed --------------------------------
  const INF = 1e12;
  const n = keys.length;
  // Sweep order: states closest to the goal first (most targets present), so each sweep reuses fresh values.
  const pop = (m: number) => { let c = 0; for (let x = m; x > 0; x &= x - 1) c++; return c; };
  const order = Int32Array.from(Array.from({ length: n - 1 }, (_, t) => t + 1).sort((x, y) => pop(Math.max(0, states.get(keys[y]!)!.mask)) - pop(Math.max(0, states.get(keys[x]!)!.mask))));
  const goalAt = new Uint8Array(n);
  for (let i = 1; i < n; i++) if (isGoal(states.get(keys[i]!)!)) goalAt[i] = 1;
  const V = new Float64Array(n).fill(INF);
  goalAt.forEach((g, i) => { if (g) V[i] = 0; });
  const choice = new Int32Array(n).fill(-1);
  const qPart = (cost: number, c: Part) => {
    if (c.stay >= 1 - 1e-15) return INF;
    let v = cost;
    for (let e = 0; e < c.to.length; e++) v += c.p[e]! * V[c.to[e]!]!;
    return v / (1 - c.stay);
  };
  const qv = (c: CA) => { let w = -Infinity; for (const part of c.parts) w = Math.max(w, qPart(c.cost, part)); return w; };
  const maxIt = opts.maxIterations ?? 200000;
  const EVAL_EVERY = 10;
  // The restart value R couples every state to START, which makes plain value iteration crawl. Instead: for a fixed R,
  // solve the states (restart costs R), compute g(R) = (best start value) - R, and find the root of g by the secant
  // method. g is concave and decreasing, so the root is the true expected cost.
  const inner = (R: number, tol: number, cap = Infinity): number => {
    const startN = itN;
    for (let i = 1; i < n; i++) if (!goalAt[i] && V[i]! > R) V[i] = R;
    // Modified policy iteration: between full sweeps (every action tried), cheap sweeps update each state with only
    // its current best action (or restart). The loop only stops after a full sweep, so the fixed point is the same.
    for (let sweep = 0; ; sweep++) {
      itN++;
      const full = sweep % EVAL_EVERY === 0;
      let delta = 0;
      for (let o = 0; o < order.length; o++) {
        const i = order[o]!;
        if (goalAt[i]) continue;
        const cs = cacts[i]!;
        let bv = R;
        let ba = -1;
        if (full) { for (let c = 0; c < cs.length; c++) { const v = qv(cs[c]!); if (v < bv) { bv = v; ba = c; } } }
        else if (choice[i]! >= 0) { const v = qv(cs[choice[i]!]!); if (v < bv) { bv = v; ba = choice[i]!; } }
        const old = V[i]!;
        if (old !== bv) delta = Math.max(delta, Math.abs(bv - old) / Math.max(1e-9, bv));
        V[i] = bv;
        choice[i] = ba;
      }
      tick("solve");
      if ((full && delta < tol) || itN >= maxIt || itN - startN >= cap) break;
    }
    let sv = INF, sa = -1;
    cacts[0]!.forEach((c, k) => { const v = qv(c); if (v < sv) { sv = v; sa = k; } });
    V[0] = sv;
    choice[0] = sa;
    return sv;
  };
  let converged = false;
  // Every explored state is reachable from START, so the goal is reachable iff some explored state is a goal.
  const goalReachable = goalAt.some((g) => g === 1);
  let r0 = 1e6;
  let g0 = inner(r0, 1e-6, 50) - r0; // rough: only used for the first secant slope
  let r1 = Math.min(r0, g0 + r0);
  for (let outer = 0; goalReachable && outer < 100 && itN < maxIt; outer++) {
    const before = itN;
    const tol = Math.max(1e-10, Math.min(1e-4, (1e-2 * Math.abs(g0)) / Math.max(1e-9, r1)));
    let g1 = inner(r1, tol) - r1;
    if (Math.abs(g1) <= 1e-9 * Math.max(1e-9, r1) && tol > 1e-10) g1 = inner(r1, 1e-10) - r1; // confirm at full precision

    if (process.env.OPT_DEBUG) console.log("outer", outer, "R", r1, "g", g1, "tol", tol, "sweeps", itN - before);
    if (Math.abs(g1) <= 1e-9 * Math.max(1e-9, r1)) { converged = itN < maxIt; break; }
    const next = g1 === g0 ? r1 + g1 : r1 - (g1 * (r1 - r0)) / (g1 - g0);
    r0 = r1; g0 = g1;
    r1 = next > 0 ? next : r1 / 2;
  }
  if (!converged && process.env.OPT_DEBUG) console.log("not converged", r1);
  if (process.env.OPT_DEBUG) console.log('explore+solve', Date.now() - T0, 'sweeps', itN);
  const vStart = V[0]!;
  const best = new Map<string, CA | null>();
  for (let i = 1; i < n; i++) if (!goalAt[i]) best.set(keys[i]!, choice[i]! >= 0 ? cacts[i]![choice[i]!]! : null);
  const reachable = goalReachable && vStart < INF / 10;
  if (!reachable) notes.push("No combination of the available currency reaches this target.");
  else if (!converged) notes.push("The search stopped before it settled; the expected cost may be slightly off.");

  const qd = (c: CA, part: Part) => { let v = c.cost + (part.stay ? part.stay * V[c.self]! : 0); for (let e = 0; e < part.to.length; e++) v += part.p[e]! * V[part.to[e]!]!; return v; };
  // The step shows the worst alternative (the one the solver assumed).
  const toStep = (c: CA): Step => {
    const w = c.parts.reduce((x, part) => (qd(c, part) > qd(c, x) ? part : x), c.parts[0]!);
    const next = Array.from(w.to, (t, e) => ({ key: keys[t]!, p: w.p[e]! }));
    if (w.stay > 0) next.push({ key: keys[c.self]!, p: w.stay });
    return { action: c.a.name, uses: c.a.uses, cost: c.cost, value: qd(c, w), flags: c.a.flags, next };
  };
  const policy: Record<string, Step> = {};
  for (const [k, c] of best) policy[k] = c ? toStep(c) : { action: "Restart with a new base", uses: [], next: [], cost: 0, value: vStart, flags: [] };
  if (choice[0]! >= 0) policy[START] = toStep(cacts[0]![choice[0]!]!);

  // Uncertainty and price notes from the steps the plan can actually reach.
  const seen = new Set<string>([START]);
  const stack = [START];
  const reasons = new Set<string>();
  const used = new Set<string>();
  let unknownWeights = false;
  while (stack.length) {
    const k = stack.pop()!;
    const a = best.get(k);
    const st = policy[k];
    if (!st) continue;
    if (a?.a.unknown) unknownWeights = true;
    st.flags.forEach((f) => reasons.add(`${st.action}: ${f}`));
    st.uses.forEach((u) => used.add(u));
    for (const n of st.next) if (!seen.has(n.key)) { seen.add(n.key); stack.push(n.key); }
  }
  if (!converged) reasons.add("value iteration did not converge");
  if (unknownWeights) notes.push("Some steps use mods with no measured weight; see weightSensitivity for how much that can move the cost.");
  for (const u of used) if (prices[u]?.lowVolume) notes.push(`${u}: thin market, price may be off.`);
  notes.push("Not in the comparison: catalysts and Omen of Catalysing Exaltation (their boost is unpublished), Upgrading Forgemarks, Altered Collarbone.");
  notes.push("Odds treat non-target mods as interchangeable and ignore their mod groups (approximation; see docs/mechanics/optimizer.md).");
  const allActions = fullActs ? Object.fromEntries(fullActs.map((as, i) => [keys[i]!, as.map(toStep)]).filter(([k]) => k !== START)) : undefined;
  return {
    expectedCost: reachable ? vStart : Infinity, policy, states: Object.fromEntries(states), targets: goal.targets,
    uncertain: reasons.size > 0, reasons: [...reasons], unknownWeights, converged, notes, allActions,
  };
}

const NO_ROOM = "second add had no room on some outcomes (what the game does then is unverified)";

/** How much the answer depends on weights nobody has measured (desecrated mods, some weapon classes): re-solve with the
 *  unknown weight set to each factor times the default (500). This is a sensitivity check, not an estimate. */
export function weightSensitivity(data: GameData, goal: Goal, prices: Prices, opts: OptimizerOptions, factors = [0.2, 1, 5]):
  { factor: number; unknownWeight: number; expectedCost: number; start: string }[] {
  const baseW = opts.unknownWeight ?? 500;
  return factors.map((f) => {
    const p = optimize(data, goal, prices, { ...opts, unknownWeight: baseW * f });
    return { factor: f, unknownWeight: baseW * f, expectedCost: p.expectedCost, start: p.policy[START]?.action ?? "" };
  });
}

/** Average currency used per finished item when following the plan from a fresh base (Monte Carlo).
 *  "Base" counts the fresh bases bought (one per start). Runs that don't finish within maxSteps are reported, not averaged. */
export function shoppingList(plan: Plan, rng: () => number, runs = 20000, maxSteps = 5000): { counts: Record<string, number>; successRate: number; unfinished: number } {
  const counts: Record<string, number> = {};
  let ok = 0;
  const ALL = (1 << plan.targets.length) - 1;
  for (let r = 0; r < runs; r++) {
    const c: Record<string, number> = {};
    let k = START;
    let done = false;
    for (let step = 0; step < maxSteps; step++) {
      const s = plan.states[k];
      if (s && s.mask === ALL && !s.magic && s.d.k !== "unrevealed") { done = true; break; }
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

export { START, DEAD, key as stateKey };

/** Level below which a non-target mod counts as "low" for a goal (below every accepted target level). */
export const lowLevel = (data: GameData, goal: Goal) => Math.min(...goal.targets.flatMap((t) => t.mods.map((id) => data.mods[id]!.level)));
