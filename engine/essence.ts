// Essences and Alloys. Spec, sources and open questions: docs/mechanics/essences.md

import type { ActionResult, Affix, GameData, Item, Outcome } from "./types";
import { affixLimits, countAffixes } from "./pool";
import { CraftError, canonical, isPlaceholderMod, merge } from "./currency";

/** Essence name -> game item class -> possible guaranteed mod ids (data/build/essences.json, from poe2db). */
export interface EssenceTable {
  [name: string]: Record<string, string[]>;
}

/** Essences whose added mod is fractured. In-game text: "...a new guaranteed Fractured Crafted modifier". */
const FRACTURED_RESULT = new Set(["Essence of the Breach"]);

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
  const options = entry[base.item_class];
  if (!options?.length) throw new CraftError(`${name} cannot be used on ${base.item_class}`);
  const kind = essenceKind(description);
  const fractured = FRACTURED_RESULT.has(name);
  const outcomes: Outcome[] = [];
  let uncertain = kind === "replace" || options.length > 1;

  // Several possible mods (Essence of the Infinite: Str/Dex/Int; Essence of the Abyss: prefix or suffix):
  // assumed equally likely among those that fit (unverified).
  const fitting = (it: Item) =>
    options.filter((id) => {
      const mod = data.mods[id]!;
      const groups = new Set(mod.groups);
      if (it.mods.some((m) => data.mods[m.id]!.groups.some((g) => groups.has(g)))) return false;
      return countAffixes(data, it)[mod.affix] < affixLimits(data, it, "rare")[mod.affix];
    });

  if (kind === "upgrade") {
    if (item.rarity !== "magic") throw new CraftError(`${name} needs a magic item`);
    const fit = fitting(item);
    if (fit.length === 0) throw new CraftError(`${name}: no room for its modifier on this item`);
    for (const id of fit)
      outcomes.push({ item: canonical({ ...item, rarity: "rare", mods: [...item.mods, { id, fractured: fractured || undefined }] }), p: 1 / fit.length });
  } else {
    if (item.rarity !== "rare") throw new CraftError(`${name} needs a rare item`);
    const targets = item.mods.filter((m) => !m.fractured && (!opts.removeAffix || data.mods[m.id]!.affix === opts.removeAffix));
    if (targets.some((t) => isPlaceholderMod(data, t))) uncertain = true; // removing a mark/unrevealed mod: unverified
    // Assumption (unverified): removal is uniform among removable mods; if the guaranteed mod then
    // has no room, that removal is not possible (so only room-making removals are counted).
    const viable = targets.map((t) => ({ t, fit: fitting({ ...item, mods: item.mods.filter((m) => m !== t) }) })).filter((x) => x.fit.length);
    if (viable.length === 0) throw new CraftError(`${name}: no modifier can be replaced`);
    for (const { t, fit } of viable)
      for (const id of fit)
        outcomes.push({
          item: canonical({ ...item, mods: [...item.mods.filter((m) => m !== t), { id, fractured: fractured || undefined }] }),
          p: 1 / viable.length / fit.length,
        });
  }
  return { outcomes: merge(outcomes), weightsUsed: [], uncertain };
}
