// Reforging (1.0 Conquerors of Wraeclast): Forgemarks, Bloodmarks and Upgrading Forgemarks, revealed at the
// Reforging Bench as Fractured modifiers. Spec, sources and open questions: docs/mechanics/reforging.md

import type { ActionResult, Bloodvial, GameData, Item, ItemMod, MarkInfo, Outcome, UsedWeight } from "./types";
import { canonical, CraftError, merge } from "./currency";
import { BLOODMARK_SUFFIX, FORGEMARK_PREFIX, FORGEMARK_SUFFIX } from "./data";
import { canSpawnOn, eligibleMods, isExact, itemTags, weightOf, type PoolEntry, type WeightOptions } from "./pool";

type Target = "weapon" | "weapon_or_quiver" | "armour" | "armour_or_belt" | "amulet_or_ring" | "amulet_or_belt" | "jewel";

interface Material { target: Target; mark: MarkInfo }

/** Item text of each material (1.0.0.4). Greater = "Minimum Modifier Level of 35", Perfect = 50 (keyword text). */
export const MATERIALS: Record<string, Material> = {
  "Crimson Iron": { target: "weapon_or_quiver", mark: { kind: "forgemark" } },
  "Sanguine Iron": { target: "weapon_or_quiver", mark: { kind: "forgemark", minLevel: 35 } },
  "Sovereign Iron": { target: "weapon_or_quiver", mark: { kind: "forgemark", minLevel: 50 } },
  "Crimson Copper": { target: "weapon_or_quiver", mark: { kind: "upgrading" } },
  "Scarlet Hide": { target: "armour_or_belt", mark: { kind: "forgemark" } },
  "Incurable Hide": { target: "armour_or_belt", mark: { kind: "forgemark", minLevel: 35 } },
  "Undying Hide": { target: "armour_or_belt", mark: { kind: "forgemark", minLevel: 50 } },
  "Crimson Leather": { target: "armour_or_belt", mark: { kind: "upgrading" } },
  "Vermilion Gold": { target: "amulet_or_ring", mark: { kind: "forgemark" } },
  "Auric Gold": { target: "amulet_or_ring", mark: { kind: "forgemark", minLevel: 35 } },
  "Eternal Gold": { target: "amulet_or_ring", mark: { kind: "forgemark", minLevel: 50 } },
  "Crimson Silver": { target: "amulet_or_ring", mark: { kind: "upgrading" } },
  "Raw Bloodstone": { target: "jewel", mark: { kind: "forgemark" } },
  // "Applies a Bloodmark in place of a suffix modifier of your choice on a Weapon / an Armour Item / an Amulet or Ring / an Amulet or Belt"
  "Bloodvial of Komaki": { target: "weapon", mark: { kind: "bloodmark", vial: "komaki" } },
  "Bloodvial of Eldra": { target: "armour", mark: { kind: "bloodmark", vial: "eldra" } },
  "Bloodvial of Rithva": { target: "amulet_or_ring", mark: { kind: "bloodmark", vial: "rithva" } },
  "Bloodvial of Sevira": { target: "amulet_or_belt", mark: { kind: "bloodmark", vial: "sevira" } },
};

/** Bloodforged pools: each vial's metadata (ConquerorsReforgeKarui / Ezomyte / Maraketh / VampireJewellery, poe2db)
 *  matches a mod tag in the data. */
const VIAL_TAG: Record<Bloodvial, string> = {
  komaki: "conquerors_karui_mod",
  eldra: "conquerors_ezomyte_mod",
  rithva: "conquerors_maraketh_mod",
  sevira: "conquerors_vampire_mod",
};

const UPGRADING_MAX_ITEM_LEVEL = 35; // "cannot be used on items higher than item level 35"
const CASTER_WEAPONS = ["Wand", "Staff", "Sceptre"];

function fits(data: GameData, item: Item, t: Target): boolean {
  const b = data.bases[item.baseId]!;
  const weapon = b.tags.includes("weapon") || CASTER_WEAPONS.includes(b.item_class);
  const armour = b.tags.includes("armour");
  const cls = b.item_class;
  switch (t) {
    case "weapon": return weapon;
    case "weapon_or_quiver": return weapon || cls === "Quiver";
    case "armour": return armour;
    case "armour_or_belt": return armour || cls === "Belt";
    case "amulet_or_ring": return cls === "Amulet" || cls === "Ring";
    case "amulet_or_belt": return cls === "Amulet" || cls === "Belt";
    case "jewel": return cls === "Jewel";
  }
}

const isPlaceholder = (m: ItemMod) => m.id === FORGEMARK_PREFIX || m.id === FORGEMARK_SUFFIX || m.id === BLOODMARK_SUFFIX;

export interface MarkResult { item: Item; uncertain: boolean }

/** Apply a reforging material to a mod of the player's choice. Deterministic. */
export function applyMark(data: GameData, item: Item, material: string, targetModId: string): MarkResult {
  const mat = MATERIALS[material];
  if (!mat) throw new Error(`Unknown reforging material ${material}`);
  if (item.rarity !== "rare") throw new CraftError("Reforging materials need a rare item");
  if (item.corrupted) throw new CraftError("Corrupted items cannot be marked");
  // "you cannot Forgemark an item that already has a Fractured Modifier" (keyword text)
  if (item.mods.some((m) => m.fractured)) throw new CraftError("You cannot Forgemark an item that already has a Fractured Modifier");
  if (!fits(data, item, mat.target)) throw new CraftError(`${material} cannot be used on this item class`);
  if (mat.mark.minLevel !== undefined && item.itemLevel < mat.mark.minLevel)
    throw new CraftError(`${material} needs item level ${mat.mark.minLevel} or higher`);
  const target = item.mods.find((m) => m.id === targetModId);
  if (!target) throw new CraftError("That modifier is not on the item");
  if (isPlaceholder(target) || target.mark) throw new CraftError("That modifier is already marked");
  if (target.unrevealed) throw new CraftError("An unrevealed modifier can't be marked (unverified)");
  const side = data.mods[target.id]!.affix;
  let uncertain = !!target.desecrated; // marking a desecrated mod: unverified

  let replacement: ItemMod;
  if (mat.mark.kind === "upgrading") {
    if (item.itemLevel > UPGRADING_MAX_ITEM_LEVEL) throw new CraftError("Upgrading Forgemarks cannot be used on items higher than item level 35");
    // The upgraded mod becomes Fractured, and "Desecrated Modifiers cannot be Fractured" (keyword text).
    if (target.desecrated) throw new CraftError("Desecrated modifiers cannot be fractured, so they can't take an Upgrading Forgemark");
    if (!nextTier(data, item, target.id)) throw new CraftError("This modifier has no higher tier");
    replacement = { ...target, mark: mat.mark };
    uncertain = true; // tier rules for upgrades are community-sourced
  } else if (mat.mark.kind === "bloodmark") {
    if (side !== "suffix") throw new CraftError("Bloodvials replace a suffix modifier");
    if (item.mods.some((m) => m.id === BLOODMARK_SUFFIX)) throw new CraftError("An item may only have a single Bloodmark");
    replacement = { id: BLOODMARK_SUFFIX, mark: mat.mark };
    const view: Item = { ...item, mods: item.mods.filter((m) => m !== target) };
    // Some valid classes have no Bloodforged mods (axes, claws, flails, shields, foci; sceptre mods are tagged
    // "scepter" in the data), and all are level 65. Refuse rather than fail at the bench.
    if (bloodPool(data, view, mat.mark.vial!).length === 0)
      throw new CraftError(`${material} has no Bloodforged modifier that can appear on this item`);
  } else {
    replacement = { id: side === "prefix" ? FORGEMARK_PREFIX : FORGEMARK_SUFFIX, mark: mat.mark };
  }
  return { item: canonical({ ...item, mods: item.mods.map((m) => (m === target ? replacement : m)) }), uncertain };
}

/** Next tier of the same mod type on this base (lowest level above the current one). Item level is ignored
 *  (assumed; Upgrading Forgemarks are campaign-only, item level 35 or lower). */
export function nextTier(data: GameData, item: Item, modId: string): string | undefined {
  const cur = data.mods[modId]!;
  const tags = itemTags(data, item);
  let best: [string, number] | undefined;
  for (const [id, m] of Object.entries(data.mods)) {
    if (m.type !== cur.type || m.affix !== cur.affix || m.domain !== cur.domain || m.level <= cur.level) continue;
    if (!canSpawnOn(m, tags)) continue;
    if (!best || m.level < best[1]) best = [id, m.level];
  }
  return best?.[0];
}

/** Bloodforged pool for a vial on this item. Weights are not public: every entry uses the placeholder weight. */
// The vial's candidate mods depend only on the game data: list them once per data set (bloodPool is called per state).
const vialCache = new WeakMap<GameData, Map<Bloodvial, [string, GameData["mods"][string]][]>>();
function vialCandidates(data: GameData, vial: Bloodvial) {
  let byVial = vialCache.get(data);
  if (!byVial) vialCache.set(data, (byVial = new Map()));
  let list = byVial.get(vial);
  if (!list) {
    list = Object.entries(data.mods).filter(([, m]) => m.domain === "conquerors" && m.tags.includes(VIAL_TAG[vial]) && m.affix === "suffix");
    byVial.set(vial, list);
  }
  return list;
}

export function bloodPool(data: GameData, item: Item, vial: Bloodvial, opts: WeightOptions = {}): PoolEntry[] {
  const base = data.bases[item.baseId]!;
  const tags = itemTags(data, item);
  const groupsTaken = new Set(item.mods.flatMap((m) => data.mods[m.id]!.groups));
  const out: PoolEntry[] = [];
  for (const [id, m] of vialCandidates(data, vial)) {
    if (m.level > item.itemLevel || m.groups.some((g) => groupsTaken.has(g)) || !canSpawnOn(m, tags)) continue;
    const w = weightOf(data, base, id, opts);
    if (w.weight > 0) out.push({ modId: id, affix: "suffix", weight: w.weight, status: w.status });
  }
  return out;
}

function poolForMark(data: GameData, item: Item, mark: ItemMod, opts: ReforgeOptions): PoolEntry[] {
  const view: Item = { ...item, mods: item.mods.filter((m) => m !== mark) };
  if (mark.mark!.kind === "bloodmark") return bloodPool(data, view, mark.mark!.vial!, opts);
  const side = (opts.markSide ?? "kept") === "kept" ? data.mods[mark.id]!.affix : undefined;
  return eligibleMods(data, view, { affix: side, rarity: "rare", minLevel: mark.mark!.minLevel }, opts);
}

/** Resolve upgrades (deterministic) and return the item with only Forgemark/Bloodmark placeholders left. */
function applyUpgrades(data: GameData, item: Item): Item {
  return {
    ...item,
    mods: item.mods.map((m) => {
      if (m.mark?.kind !== "upgrading") return m;
      const up = nextTier(data, item, m.id)!;
      return { id: up, fractured: true };
    }),
  };
}

export interface ReforgeOptions extends WeightOptions {
  maxOutcomes?: number;
  /** Where a Forgemark's new mod can land: "kept" = the replaced mod's side (assumed default), "either" = any side
   *  with room. No source states which; compare both. */
  markSide?: "kept" | "either";
}

/** Reforge at the Reforging Bench: every mark becomes a Fractured modifier. Exact distribution; marks are resolved
 *  one after another (order assumed not to matter beyond mod-group exclusion). */
export function reforge(data: GameData, item: Item, opts: ReforgeOptions = {}): ActionResult {
  if (!item.mods.some((m) => m.mark)) throw new CraftError("The item has no Forgemarks to reforge");
  if (item.corrupted) throw new CraftError("Corrupted items cannot be reforged");
  const max = opts.maxOutcomes ?? 200_000;
  const used = new Map<string, UsedWeight>();
  let uncertain = item.mods.some((m) => m.mark?.kind === "upgrading" || m.mark?.kind === "bloodmark") || opts.markSide === "either";
  const start = applyUpgrades(data, item);
  // Size check before enumerating: the product of the marks' pool sizes bounds the number of outcomes.
  const estimate = start.mods.filter(isPlaceholder).reduce((n, m) => n * Math.max(1, poolForMark(data, start, m, opts).length), 1);
  if (estimate > max) throw new CraftError(`Too many outcomes (about ${estimate}); use reforgeMarginals or reforgeSample`);
  let states: Outcome[] = [{ item: start, p: 1 }];
  for (;;) {
    const next: Outcome[] = [];
    let done = true;
    for (const s of states) {
      const mark = s.item.mods.find(isPlaceholder);
      if (!mark) { next.push(s); continue; }
      done = false;
      const pool = poolForMark(data, s.item, mark, opts);
      if (pool.length === 0) throw new CraftError("No modifier can appear for one of the marks");
      const total = pool.reduce((a, e) => a + e.weight, 0);
      for (const e of pool) {
        used.set(e.modId, { modId: e.modId, weight: e.weight, status: e.status });
        if (!isExact(e.status)) uncertain = true;
        next.push({ item: { ...s.item, mods: s.item.mods.map((m) => (m === mark ? { id: e.modId, fractured: true } : m)) }, p: (s.p * e.weight) / total });
      }
    }
    states = merge(next.map((o) => ({ ...o, item: canonical(o.item) })));
    if (states.length > max) throw new CraftError(`Too many outcomes (${states.length}); use reforgeSample`);
    if (done) break;
  }
  return { outcomes: states, weightsUsed: [...used.values()], uncertain };
}

/** One random reforge, for items with many marks. */
export function reforgeSample(data: GameData, item: Item, rng: () => number, opts: ReforgeOptions = {}): { item: Item; uncertain: boolean } {
  let cur = applyUpgrades(data, item);
  let uncertain = item.mods.some((m) => m.mark?.kind === "upgrading" || m.mark?.kind === "bloodmark") || opts.markSide === "either";
  for (let mark = cur.mods.find(isPlaceholder); mark; mark = cur.mods.find(isPlaceholder)) {
    const pool = poolForMark(data, cur, mark, opts);
    if (pool.length === 0) throw new CraftError("No modifier can appear for one of the marks");
    uncertain ||= pool.some((e) => !isExact(e.status));
    const total = pool.reduce((a, e) => a + e.weight, 0);
    let r = rng() * total;
    let chosen = pool[pool.length - 1]!;
    for (const e of pool) {
      if ((r -= e.weight) < 0) { chosen = e; break; }
    }
    const m = mark;
    cur = { ...cur, mods: cur.mods.map((x) => (x === m ? { id: chosen.modId, fractured: true } : x)) };
  }
  return { item: canonical(cur), uncertain };
}

/** For many marks: each mark's own outcome distribution, computed as if it were the only mark (other marks still
 *  hold their slots). Exact except for mod-group clashes between the new mods, so the result is flagged. Use it for
 *  "chance this mark gives mod X"; for joint targets use reforgeSample. */
export function reforgeMarginals(data: GameData, item: Item, opts: ReforgeOptions = {}): { mark: ItemMod; outcomes: { modId: string; p: number }[] }[] {
  const start = applyUpgrades(data, item);
  return start.mods.filter(isPlaceholder).map((mark) => {
    const pool = poolForMark(data, start, mark, opts);
    const total = pool.reduce((a, e) => a + e.weight, 0);
    return { mark, outcomes: pool.map((e) => ({ modId: e.modId, p: e.weight / total })) };
  });
}
