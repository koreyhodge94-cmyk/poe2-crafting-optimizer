// Essences and Alloys. Spec, sources and open questions: docs/mechanics/essences.md

import type { ActionResult, Affix, GameData, Item, Outcome } from "./types";
import { affixLimits, countAffixes } from "./pool";
import { CraftError, canonical, merge } from "./currency";

export interface EssenceTable {
  [name: string]: { corrupt: boolean; mods: Record<string, string[]> }; // weight group -> guaranteed mod ids
}

export type EssenceKind = "upgrade" | "replace";

/** Read the behaviour from the in-game description of the currency item. */
export function essenceKind(description: string | null | undefined): EssenceKind {
  if (!description) throw new Error("Essence has no description");
  if (description.startsWith("Upgrades a [ItemRarity|Magic] item to a [ItemRarity|Rare] item")) return "upgrade";
  if (description.startsWith("Removes a random modifier and augments a [ItemRarity|Rare] item")) return "replace";
  throw new Error(`Unrecognised essence text: ${description}`);
}

export interface EssenceOptions {
  /** Omen of Sinistral / Dextral Crystallisation: the removed modifier is a prefix / suffix. */
  removeAffix?: Affix;
}

export function applyEssence(
  data: GameData,
  table: EssenceTable,
  name: string,
  description: string,
  item: Item,
  opts: EssenceOptions = {},
): ActionResult {
  if (item.corrupted) throw new CraftError(`${name} cannot be used on a corrupted item`);
  const base = data.bases[item.baseId]!;
  const entry = table[name];
  if (!entry) throw new CraftError(`Unknown essence ${name}`);
  const options = base.weight_group ? entry.mods[base.weight_group] : undefined;
  if (!options?.length) throw new CraftError(`${name} cannot be used on ${base.name}`);
  if (options.length > 1) throw new Error(`${name} lists several mods for ${base.weight_group}; rule not modelled`);
  const modId = options[0]!;
  const mod = data.mods[modId]!;
  const groups = new Set(mod.groups);

  const kind = essenceKind(description);
  const outcomes: Outcome[] = [];
  if (kind === "upgrade") {
    if (item.rarity !== "magic") throw new CraftError(`${name} needs a magic item`);
    if (item.mods.some((m) => data.mods[m.id]!.groups.some((g) => groups.has(g))))
      throw new CraftError(`${name}: the item already has a modifier of this kind`);
    const lim = affixLimits(data, item, "rare");
    if (countAffixes(data, item)[mod.affix] >= lim[mod.affix]) throw new CraftError(`${name}: no free ${mod.affix} slot`);
    outcomes.push({ item: canonical({ ...item, rarity: "rare", mods: [...item.mods, { id: modId }] }), p: 1 });
  } else {
    if (item.rarity !== "rare") throw new CraftError(`${name} needs a rare item`);
    let targets = item.mods.filter((m) => !m.fractured && (!opts.removeAffix || data.mods[m.id]!.affix === opts.removeAffix));
    // Assumption (unverified): a removal is only possible if it leaves room for the guaranteed mod
    // and removes any mod that would clash with it; other removals cannot happen.
    targets = targets.filter((t) => {
      const rest = item.mods.filter((m) => m !== t);
      if (rest.some((m) => data.mods[m.id]!.groups.some((g) => groups.has(g)))) return false;
      return countAffixes(data, { ...item, mods: rest })[mod.affix] < affixLimits(data, item, "rare")[mod.affix];
    });
    if (targets.length === 0) throw new CraftError(`${name}: no modifier can be replaced`);
    for (const t of targets)
      outcomes.push({ item: canonical({ ...item, mods: [...item.mods.filter((m) => m !== t), { id: modId }] }), p: 1 / targets.length });
  }
  return { outcomes: merge(outcomes), weightsUsed: [], uncertain: kind === "replace" };
}
