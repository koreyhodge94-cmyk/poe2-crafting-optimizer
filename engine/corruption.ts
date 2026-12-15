// Corruption: Vaal Orb, Architect's Orb, Orbs of Sacrifice, plus Hinekora's Lock (foresight).
// Spec, sources and open questions: docs/mechanics/corruption.md

import type { ActionResult, GameData, Item, Outcome } from "./types";
import { canonical, chaos, CraftError, isPlaceholderMod, merge, pick } from "./currency";
import { canSpawnOn, itemTags } from "./pool";

// Vaal Orb special outcome by class (community: maxroll, timesaver). Others have no special outcome (assumed).
const SOCKET_CLASSES = ["Helmet", "Gloves", "Boots", "Body Armour", "TowerShield", "Buckler", "Targe", "CrestShield", "Focus"];
const QUALITY_CLASSES = ["Wand", "Staff"];

function specialOutcome(data: GameData, item: Item): "socket" | "quality" | undefined {
  const b = data.bases[item.baseId]!;
  if (QUALITY_CLASSES.includes(b.item_class)) return "quality"; // "quality up to 23%"
  if (SOCKET_CLASSES.includes(b.item_class) || b.tags.includes("weapon")) return "socket"; // "+1 Socket (ignoring limit)"
  return undefined;
}

/** Corruption enchantments that can appear on this item, excluding groups it already has. Weights are not public;
 *  the game data only has 1/0 placeholders, so every eligible enchant is treated as equally likely (flagged). */
export function enchantPool(data: GameData, item: Item): string[] {
  const tags = itemTags(data, item);
  const taken = new Set((item.enchants ?? []).flatMap((e) => data.enchants![e.id]!.groups));
  const out: string[] = [];
  for (const [id, e] of Object.entries(data.enchants ?? {})) {
    if (e.domain !== "item" || e.level > item.itemLevel || e.groups.some((g) => taken.has(g))) continue;
    if (canSpawnOn({ spawn: e.spawn } as never, tags)) out.push(id);
  }
  return out;
}

function addEnchant(data: GameData, item: Item, p: number): Outcome[] {
  const pool = enchantPool(data, item);
  return pool.map((id) => ({ item: canonical({ ...item, corrupted: true, enchants: [...(item.enchants ?? []), { id, tier: 1 }] }), p: p / pool.length }));
}

export interface VaalResult {
  /** Fully known outcomes: unchanged, enchanted, special (socket/quality). */
  outcomes: Outcome[];
  /** P(the "1-3 affixes randomised" outcome). Its item states are too many to list; use vaalRerollSample or
   *  vaalKeepChance. */
  reroll: number;
  uncertain: true; // the outcome split and enchant weights are community-sourced
}

/** Vaal Orb on magic or rare equipment: "Modifies an item unpredictably and Corrupts it" (item text). Community
 *  outcome table (each equally likely): nothing; add a corruption enchantment; 1-3 affixes randomised; special
 *  (+1 socket ignoring the limit on armour and martial weapons, quality up to 23% on wands and staves). */
export function vaal(data: GameData, item: Item): VaalResult {
  if (item.corrupted) throw new CraftError("The item is already corrupted");
  if (item.rarity === "normal") throw new CraftError("Modelled for magic and rare equipment only");
  const special = specialOutcome(data, item);
  const n = special ? 4 : 3; // no special outcome for this class: assumed the other three split evenly (unverified)
  const outcomes: Outcome[] = [{ item: canonical({ ...item, corrupted: true }), p: 1 / n }, ...addEnchant(data, item, 1 / n)];
  if (special) outcomes.push({ item: canonical({ ...item, corrupted: true, vaalBonus: special }), p: 1 / n });
  return { outcomes: merge(outcomes), reroll: 1 / n, uncertain: true };
}

/** P(every mod in `keep` is still on the item after a Vaal Orb). In the reroll branch each of k ~ U{1,2,3} steps
 *  removes a uniformly random non-fractured mod, Chaos-style (community). A removed mod re-rolling back is ignored,
 *  so this is a slight lower bound. */
export function vaalKeepChance(data: GameData, item: Item, keep: string[]): number {
  const r = vaal(data, item);
  const fixedP = r.outcomes.reduce((s, o) => s + o.p, 0);
  const removable = item.mods.filter((m) => !m.fractured && !isPlaceholderMod(data, m));
  const at = removable.filter((m) => keep.includes(m.id)).length;
  if (removable.length === 0 || at === 0) return 1;
  const survive = (removable.length - at) / removable.length;
  const pReroll = (survive + survive ** 2 + survive ** 3) / 3;
  return fixedP + r.reroll * pReroll;
}

/** One random result of the reroll branch (k Chaos-style steps, k uniform in 1..3). */
export function vaalRerollSample(data: GameData, item: Item, rng: () => number): { item: Item; uncertain: true } {
  if (item.rarity !== "rare") throw new CraftError("Reroll sampling is modelled for rare items only");
  const k = 1 + Math.floor(rng() * 3);
  let cur: Item = { ...item, corrupted: false };
  for (let i = 0; i < k; i++) cur = pick(chaos(data, cur).outcomes, rng).item;
  return { item: canonical({ ...cur, corrupted: true }), uncertain: true };
}

/** Architect's Orb: "Modifies a Corrupted Equipment or Jewel item unpredictably or destroys it". Community: 50% to
 *  add a second corruption enchantment (not from a group already there), 50% destroyed. Destroyed = no outcome item;
 *  the missing probability is returned as `destroyed`. */
export function architect(data: GameData, item: Item): ActionResult & { destroyed: number } {
  if (!item.corrupted) throw new CraftError("Architect's Orb needs a corrupted item");
  if ((item.enchants?.length ?? 0) >= 2) throw new CraftError("Item already has two corruption enchantments (assumed limit)");
  return { outcomes: addEnchant(data, item, 0.5), weightsUsed: [], uncertain: true, destroyed: 0.5 };
}

const SACRIFICE: Record<string, (cls: string, tags: string[]) => boolean> = {
  // "Upgrades a Corruption Enchantment on a Rare <slot> and removes a random Modifier"
  "Kopec's Orb of Sacrifice": (_c, t) => t.includes("armour"),
  "Yugul's Orb of Sacrifice": (c) => c === "Jewel",
  "Kamasa's Orb of Sacrifice": (c) => ["Amulet", "Ring", "Belt"].includes(c),
  "Yaomac's Orb of Sacrifice": (c, t) => t.includes("weapon") || ["Wand", "Staff", "Sceptre", "Quiver"].includes(c),
};

/** Orb of Sacrifice: upgrade the enchantment one tier and remove a uniformly random modifier (assumed: fractured mods
 *  are safe). Values of higher enchant tiers are not in the game data. */
export function sacrifice(data: GameData, item: Item, orb: string): ActionResult {
  const fits = SACRIFICE[orb];
  if (!fits) throw new Error(`Unknown orb ${orb}`);
  const b = data.bases[item.baseId]!;
  if (!item.corrupted || item.rarity !== "rare") throw new CraftError("Orbs of Sacrifice need a corrupted rare item");
  if (!fits(b.item_class, b.tags)) throw new CraftError(`${orb} cannot be used on this item class`);
  if (!item.enchants?.length) throw new CraftError("The item has no corruption enchantment to upgrade");
  const targets = item.mods.filter((m) => !m.fractured);
  if (targets.length === 0) throw new CraftError("No modifier can be removed");
  // With two enchantments, which one is upgraded is unknown; assumed uniform.
  const outcomes: Outcome[] = [];
  for (let e = 0; e < item.enchants.length; e++) {
    const enchants = item.enchants.map((x, i) => (i === e ? { ...x, tier: x.tier + 1 } : x));
    for (const t of targets)
      outcomes.push({ item: canonical({ ...item, enchants, mods: item.mods.filter((m) => m !== t) }), p: 1 / (targets.length * item.enchants.length) });
  }
  return { outcomes: merge(outcomes), weightsUsed: [], uncertain: true };
}

/** Hinekora's Lock: "Allows an item to foresee the result of the next Currency item used on it. Modifying the item in
 *  any way removes the ability to foresee." With the lock you see one predetermined result per currency you could
 *  use and apply only one that is good. Given each candidate currency's chance of a good result, returns the chance
 *  that at least one foreseen result is good (results assumed independent across currency types). */
export function hinekoraSuccess(goodChances: number[]): number {
  return 1 - goodChances.reduce((s, p) => s * (1 - p), 1);
}
