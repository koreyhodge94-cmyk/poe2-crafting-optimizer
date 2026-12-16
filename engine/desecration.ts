// Desecration: bones add an Unrevealed Desecrated modifier; the Well of Souls reveals it as one of three options.
// Spec, sources and open questions: docs/mechanics/desecration.md

import type { AbyssLord, Affix, BoneTier, GameData, Item, ItemMod, Outcome, UsedWeight } from "./types";
import { canonical, CraftError, merge } from "./currency";
import { UNREVEALED_PREFIX, UNREVEALED_SUFFIX } from "./data";
import { affixLimits, applyLevelFloor, canSpawnOn, countAffixes, eligibleMods, itemTags, weightOf, type PoolEntry, type WeightOptions } from "./pool";

export type BoneKind = "jawbone" | "rib" | "collarbone" | "cranium" | "altered_collarbone";
export interface Bone { kind: BoneKind; tier: BoneTier }

// "Desecrates a Rare Weapon or Quiver" / "Armour" / "Amulet, Ring or Belt" / "Jewel" (item text).
const CASTER_WEAPONS = ["Wand", "Staff", "Sceptre"];
const JEWELLERY = ["Amulet", "Ring", "Belt"];
const GNAWED_MAX_ITEM_LEVEL = 64; // "Maximum Item Level: 64"
const ANCIENT_MIN_MOD_LEVEL = 40; // "Minimum Modifier Level: 40"
const LORD_NAME: Record<AbyssLord, RegExp> = { amanamu: /Amanamu/, kurgal: /Kurgal/, ulaman: /Ulaman/ };
const LORD_LEVEL = 65; // every lord mod in 1.0.0.4 is level 65
const MARK_OF_ABYSS = ["EssenceAbyssPrefix", "EssenceAbyssSuffix"];

/** Which lord a desecrated mod belongs to. Taken from the mod's name ("Amanamu's", "of Ulaman"), because ~50 lord
 *  mods (swords, daggers, traps, one talisman suffix) have a missing or mismatched lord tag in the data. */
export function lordOf(data: GameData, modId: string): AbyssLord | undefined {
  const m = data.mods[modId]!;
  if (m.domain !== "desecrated") return undefined;
  for (const [lord, re] of Object.entries(LORD_NAME) as [AbyssLord, RegExp][]) if (re.test(m.name)) return lord;
  return undefined;
}

function isWeapon(data: GameData, item: Item): boolean {
  const b = data.bases[item.baseId]!;
  return b.tags.includes("weapon") || CASTER_WEAPONS.includes(b.item_class);
}

function boneFits(data: GameData, item: Item, bone: Bone): boolean {
  const b = data.bases[item.baseId]!;
  switch (bone.kind) {
    case "jawbone": return isWeapon(data, item) || b.item_class === "Quiver";
    case "rib": return b.tags.includes("armour");
    case "collarbone":
    case "altered_collarbone": return JEWELLERY.includes(b.item_class);
    case "cranium": return b.item_class === "Jewel";
  }
}

export interface DesecrateOptions {
  affix?: Affix;     // Omen of Sinistral / Dextral Necromancy: "will add only prefix / suffix modifiers"
  lord?: AbyssLord;  // Omen of the Liege (Amanamu) / Blackblooded (Kurgal) / Sovereign (Ulaman)
}

export interface DesecrateResult { outcomes: Outcome[]; uncertain: boolean }

/** Use a bone on a rare item. Text: "Desecrating an item adds an Unrevealed Desecrated modifier. If modifiers are
 *  full then a random modifier is also removed." "Items with Desecrated Modifiers cannot be Desecrated again." */
export function desecrate(data: GameData, item: Item, bone: Bone, opts: DesecrateOptions = {}): DesecrateResult {
  if (item.rarity !== "rare") throw new CraftError("Bones only work on rare items");
  if (item.corrupted) throw new CraftError("Corrupted items cannot be desecrated");
  if (!boneFits(data, item, bone)) throw new CraftError(`A ${bone.kind} cannot be used on this item class`);
  if (item.mods.some((m) => m.desecrated)) throw new CraftError("Items with Desecrated Modifiers cannot be Desecrated again");
  if (bone.tier === "gnawed" && item.itemLevel > GNAWED_MAX_ITEM_LEVEL) throw new CraftError("Gnawed bones only work up to item level 64");
  // "Currency with a Minimum Modifier Level cannot be used on items with an item level below the Minimum Modifier Level."
  if (bone.tier === "ancient" && item.itemLevel < ANCIENT_MIN_MOD_LEVEL) throw new CraftError("Ancient bones need item level 40 or higher");
  if (bone.kind === "altered_collarbone" && bone.tier !== "preserved") throw new CraftError("Altered Collarbone has one tier only");
  const b = data.bases[item.baseId]!;
  if (opts.lord && !(isWeapon(data, item) || JEWELLERY.includes(b.item_class)))
    throw new CraftError("Lord omens only affect Weapon or Jewellery desecration"); // quivers excluded by the text (unverified)
  if (opts.lord && item.itemLevel < LORD_LEVEL)
    throw new CraftError(`Abyss Lord modifiers need item level ${LORD_LEVEL}; this omen can't succeed here`);

  const info = {
    ...(bone.tier === "ancient" ? { minLevel: ANCIENT_MIN_MOD_LEVEL } : {}),
    ...(opts.lord ? { lord: opts.lord } : {}),
    ...(bone.kind === "altered_collarbone" ? { breach: true } : {}),
  };
  const placeholder = (side: Affix): ItemMod => ({ id: side === "prefix" ? UNREVEALED_PREFIX : UNREVEALED_SUFFIX, desecrated: true, unrevealed: info });

  // "Desecrating an item with the Mark of the Abyssal Lord modifier always removes that modifier, replacing it with an
  // Unrevealed Desecrated modifier of a higher tier." (keyword text). What "higher tier" means for the options is unknown.
  const mark = item.mods.find((m) => MARK_OF_ABYSS.includes(m.id));
  if (mark) {
    const side = data.mods[mark.id]!.affix;
    if (opts.affix && opts.affix !== side) throw new CraftError("Necromancy omen side conflicts with the Mark of the Abyssal Lord");
    const marked = { ...placeholder(side), unrevealed: { ...info, mark: true } };
    return { outcomes: [{ item: canonical({ ...item, mods: [...item.mods.filter((m) => m !== mark), marked] }), p: 1 }], uncertain: true };
  }

  const counts = countAffixes(data, item);
  const limits = affixLimits(data, item);
  const sides: Affix[] = opts.affix ? [opts.affix] : ["prefix", "suffix"];
  const open = sides.filter((s) => counts[s] < limits[s]);
  if (open.length > 0) {
    // Both sides open: either side (community). 50/50 is assumed.
    return {
      outcomes: open.map((s) => ({ item: canonical({ ...item, mods: [...item.mods, placeholder(s)] }), p: 1 / open.length })),
      uncertain: open.length > 1,
    };
  }
  // Full (on the allowed side): remove a random non-fractured mod there; the desecrated mod takes its side.
  const removable = item.mods.filter((m) => !m.fractured && sides.includes(data.mods[m.id]!.affix));
  if (removable.length === 0) throw new CraftError("No modifier can be removed to make room");
  const outcomes = removable.map((t) => ({
    item: canonical({ ...item, mods: [...item.mods.filter((m) => m !== t), placeholder(data.mods[t.id]!.affix)] }),
    p: 1 / removable.length,
  }));
  // Uniform removal assumed; Necromancy on a full side is an assumption too.
  return { outcomes: merge(outcomes), uncertain: true };
}

/** Everything that can be offered when the unrevealed mod is revealed: the item's normal mods for that side plus
 *  Abyss Lord / otherworldly desecrated mods. Community sources: "the list of Desecrated Modifiers ... are the same
 *  as the usual modifiers"; Kurgal/Ulaman/Amanamu mods only come from revealing. */
// Desecrated mods depend only on the game data: list them once per data set (revealPool runs for many states).
const desecratedCache = new WeakMap<GameData, [string, GameData["mods"][string]][]>();
function desecratedMods(data: GameData) {
  let list = desecratedCache.get(data);
  if (!list) desecratedCache.set(data, (list = Object.entries(data.mods).filter(([, m]) => m.domain === "desecrated")));
  return list;
}

export function revealPool(data: GameData, item: Item, opts: WeightOptions = {}): { pool: PoolEntry[]; lordPool: PoolEntry[]; side: Affix } {
  const target = item.mods.find((m) => m.unrevealed);
  if (!target) throw new CraftError("Item has no unrevealed modifier");
  const info = target.unrevealed!;
  const side = data.mods[target.id]!.affix;
  const view: Item = { ...item, mods: item.mods.filter((m) => m !== target) };
  const base = data.bases[item.baseId]!;

  const normal = eligibleMods(data, view, { affix: side, rarity: "rare" }, opts);
  const tags = itemTags(data, view);
  if (info.breach && JEWELLERY.includes(base.item_class)) tags.add("breach_desecration");
  const groupsTaken = new Set(view.mods.flatMap((m) => data.mods[m.id]!.groups));
  const special: PoolEntry[] = [];
  for (const [id, mod] of desecratedMods(data)) {
    if (mod.affix !== side || mod.level > item.itemLevel) continue;
    if (mod.groups.some((g) => groupsTaken.has(g)) || !canSpawnOn(mod, tags)) continue;
    const w = weightOf(data, base, id, opts);
    if (w.weight > 0) special.push({ modId: id, affix: side, weight: w.weight, status: w.status });
  }
  let pool = [...normal, ...special];
  if (info.minLevel !== undefined) pool = applyLevelFloor(data, pool, info.minLevel); // assumed same per-type rule as Greater orbs
  const lordPool = info.lord ? pool.filter((e) => lordOf(data, e.modId) === info.lord) : [];
  if (info.lord && lordPool.length === 0) throw new CraftError(`No ${info.lord} modifier can appear on this item`);
  return { pool, lordPool, side };
}

export interface RevealResult {
  /** P(the player ends up with each wanted mod), picking the earliest one in `wanted` that is offered. */
  hits: Outcome[];
  /** P(no wanted mod offered): the player must take something else. */
  miss: number;
  options: number;
  weightsUsed: UsedWeight[];
  uncertain: true; // desecrated weights are unknown and the reveal rules are community-sourced
}

export interface RevealOptions extends WeightOptions {
  /** Omen of Abyssal Echoes: "you can reroll the options once". Community: you can still pick from the first set,
   *  so the player always rerolls and takes the best of both sets. */
  echoes?: boolean;
  options?: number; // options offered, default 3 (community: "a choice of one of three modifiers")
  /** Lord omens: "all" = every option is from that lord (community: poe2db note and a forum report), "one" = only one is. */
  lordGuarantee?: "all" | "one";
  /** Scenario: options never share a mod group (unverified either way). Default false. */
  distinctGroups?: boolean;
}

/** Reveal at the Well of Souls when the player wants any of `wanted` (in order of preference). Options are drawn
 *  without replacement by weight (assumed); a lord omen guarantees one option from that lord (assumed: first slot). */
export function reveal(data: GameData, item: Item, wanted: string[], opts: RevealOptions = {}): RevealResult {
  const { pool, lordPool, side } = revealPool(data, item, opts);
  const n = opts.options ?? 3;
  const pref = new Map(wanted.map((id, i) => [id, i]));
  const all = lordPool.length && (opts.lordGuarantee ?? "all") === "all";
  const dist = optionDistribution(all ? lordPool : pool, lordPool.length ? lordPool : pool, pref, n, opts.distinctGroups ? data : undefined);
  let hitP = dist.hits;
  let miss = dist.miss;
  if (opts.echoes) {
    // best of two independent sets: P(best rank <= i) = 1 - (1 - C_i)^2
    let c = 0;
    let prev = 0;
    hitP = dist.hits.map((h) => {
      c += h;
      const cur = 1 - (1 - c) * (1 - c);
      const out = cur - prev;
      prev = cur;
      return out;
    });
    miss = dist.miss * dist.miss;
  }
  const target = item.mods.find((m) => m.unrevealed)!;
  const hits: Outcome[] = [];
  wanted.forEach((id, i) => {
    if (hitP[i]! > 0) hits.push({ item: canonical({ ...item, mods: item.mods.map((m) => (m === target ? { id, desecrated: true } : m)) }), p: hitP[i]! });
  });
  void side;
  return {
    hits,
    miss,
    options: n,
    weightsUsed: pool.map((e) => ({ modId: e.modId, weight: e.weight, status: e.status })),
    uncertain: true,
  };
}

/** Exact P(best wanted option = wanted[i]) for n options drawn without replacement (n <= 3). The first option comes
 *  from firstPool (a lord omen's guarantee) and the rest from the full pool. O(|first| * |pool| * |wanted|). */
function optionDistribution(
  pool: PoolEntry[], firstPool: PoolEntry[], pref: Map<string, number>, n: number, groupsFrom?: GameData,
): { hits: number[]; miss: number } {
  if (n < 1 || n > 3) throw new Error("options must be 1 to 3");
  const k = pref.size;
  const hits = new Array<number>(k).fill(0);
  const total = pool.reduce((s, e) => s + e.weight, 0);
  const firstTotal = firstPool.reduce((s, e) => s + e.weight, 0);
  const rank = (e: PoolEntry | undefined) => (e ? pref.get(e.modId) ?? Infinity : Infinity);
  const wantedEntries = pool.filter((e) => pref.has(e.modId));
  // blocked(x, y): y can't be offered after x (same mod, or a shared group when groupsFrom is given)
  // Without groupsFrom only the same mod is blocked (fast path; same result as the general test with empty groups).
  const groups = groupsFrom ? new Map(pool.map((e) => [e.modId, groupsFrom.mods[e.modId]!.groups])) : undefined;
  const blocked = groups
    ? (x: PoolEntry, y: PoolEntry) => x.modId === y.modId || groups.get(y.modId)!.some((g) => groups.get(x.modId)!.includes(g))
    : (x: PoolEntry, y: PoolEntry) => x.modId === y.modId;
  const weightOfId = new Map<string, number>();
  for (const y of pool) weightOfId.set(y.modId, (weightOfId.get(y.modId) ?? 0) + y.weight);
  const blockedWeight = new Map(firstPool.map((a) => [a.modId, groups ? pool.filter((y) => blocked(a, y)).reduce((s, y) => s + y.weight, 0) : weightOfId.get(a.modId) ?? 0]));
  const add = (best: number, p: number) => {
    if (best !== Infinity) hits[best]! += p;
  };
  for (const a of firstPool) {
    const pa = a.weight / firstTotal;
    if (n === 1) { add(rank(a), pa); continue; }
    const rest1 = total - blockedWeight.get(a.modId)!;
    if (rest1 <= 0) { add(rank(a), pa); continue; }
    for (const b of pool) {
      if (blocked(a, b)) continue;
      const pb = pa * (b.weight / rest1);
      const best2 = Math.min(rank(a), rank(b));
      if (n === 2) { add(best2, pb); continue; }
      const rest2 = groupsFrom
        ? total - pool.filter((y) => blocked(a, y) || blocked(b, y)).reduce((s, y) => s + y.weight, 0)
        : rest1 - b.weight;
      if (rest2 <= 0) { add(best2, pb); continue; }
      // third option: only a wanted mod ranked better than best2 changes the result
      let better = 0;
      for (const c of wantedEntries) {
        if (blocked(a, c) || blocked(b, c)) continue;
        const rc = pref.get(c.modId)!;
        if (rc < best2) { const pc = pb * (c.weight / rest2); hits[rc]! += pc; better += pc; }
      }
      add(best2, pb - better);
    }
  }
  const miss = Math.max(0, 1 - hits.reduce((s, x) => s + x, 0));
  return { hits, miss };
}

export const DESECRATION_CONSTANTS = { GNAWED_MAX_ITEM_LEVEL, ANCIENT_MIN_MOD_LEVEL };
