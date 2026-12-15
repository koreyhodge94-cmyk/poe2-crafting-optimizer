// Catalysts (quality that favours a modifier type) and Omen of Catalysing Exaltation; resistance Fluxes.
// Spec, sources and open questions: docs/mechanics/catalysts-flux.md

import type { ActionResult, GameData, Item, Outcome } from "./types";
import { canonical, CraftError, exalt, merge, type ActionOptions } from "./currency";

/** Catalyst name (without "Refined ") -> crafting tags it enhances (item text: "Adds quality that enhances X modifiers"). */
export const CATALYST_TAGS: Record<string, string[]> = {
  "Flesh Catalyst": ["life"],
  "Neural Catalyst": ["mana"],
  "Carapace Catalyst": ["armour", "evasion", "energy_shield"],
  "Adaptive Catalyst": ["attribute"],
  "Reaver Catalyst": ["attack"],
  "Sibilant Catalyst": ["caster"],
  "Skittering Catalyst": ["speed"],
  "Necrotic Catalyst": ["minion"],
  "Xoph's Catalyst": ["fire"],
  "Tul's Catalyst": ["cold"],
  "Esh's Catalyst": ["lightning"],
  "Uul-Netol's Catalyst": ["physical"],
  "Chayula's Catalyst": ["chaos"],
};

const baseName = (name: string) => name.replace(/^Refined /, "");

function catalysable(data: GameData, item: Item, refined: boolean): boolean {
  const b = data.bases[item.baseId]!;
  // "on a ring or amulet" / Refined: "on a jewel". Some bodies say "Catalysts can be applied to this item" (Grasping Mail).
  if (refined) return b.item_class === "Jewel";
  return b.item_class === "Ring" || b.item_class === "Amulet" || b.name.endsWith("Grasping Mail");
}

/** Apply catalysts. Same type adds quality; another type replaces it ("Replaces other quality types"). How much
 *  quality one catalyst adds is not in the item text, so the caller passes it (unverified). Capped at maxQuality
 *  (default 20). */
export function applyCatalyst(data: GameData, item: Item, name: string, qualityPerUse: number, uses = 1, maxQuality = 20): Item {
  if (!CATALYST_TAGS[baseName(name)]) throw new Error(`Unknown catalyst ${name}`);
  if (item.corrupted) throw new CraftError("Corrupted items cannot be modified");
  if (!catalysable(data, item, name.startsWith("Refined "))) throw new CraftError(`${name} cannot be used on this item`);
  const same = item.catalyst && baseName(item.catalyst.name) === baseName(name);
  const start = same ? item.catalyst!.quality : 0;
  return { ...item, catalyst: { name: baseName(name), quality: Math.min(maxQuality, start + qualityPerUse * uses) } };
}

/** Weight multiplier for matching mods at a given catalyst quality. Default: the formula Craft of Exile's calculator
 *  uses as reported by a third party (1 + 0.2 per quality point up to 20, +0.12 per point above). GGG has not
 *  published it, so results are always flagged; pass your own function to compare. */
export const defaultCatalystBoost = (q: number) => 1 + 0.2 * Math.min(q, 20) + 0.12 * Math.max(0, q - 20);

/** Omen of Catalysing Exaltation: "your next Exalted Orb will consume all Catalyst Quality to increase the chance of
 *  the corresponding type of Modifier" (item text). Matching = the added mod has one of the catalyst's crafting tags. */
export function catalysingExalt(
  data: GameData, item: Item, opts: ActionOptions = {}, boost: (q: number) => number = defaultCatalystBoost,
): ActionResult {
  if (!item.catalyst || item.catalyst.quality <= 0) throw new CraftError("The item has no catalyst quality");
  const tags = CATALYST_TAGS[item.catalyst.name]!;
  const mult = boost(item.catalyst.quality);
  const r = exalt(data, item, opts);
  const reweighted = r.outcomes.map((o) => {
    const added = o.item.mods.find((m) => !item.mods.some((x) => x.id === m.id))!;
    const hit = data.mods[added.id]!.crafting_tags.some((t) => tags.includes(t));
    return { item: { ...o.item, catalyst: undefined }, p: o.p * (hit ? mult : 1) };
  });
  const total = reweighted.reduce((s, o) => s + o.p, 0);
  return {
    outcomes: merge(reweighted.map((o) => ({ item: canonical(o.item), p: o.p / total }))),
    weightsUsed: r.weightsUsed,
    uncertain: true,
  };
}

const FLUX: Record<string, { from: string[]; to: string }> = {
  // "Transforms a random <from> Resistance modifier on an item to an equivalent <to> Resistance modifier"
  "Blazing Flux": { from: ["Cold", "Lightning"], to: "Fire" },
  "Chilling Flux": { from: ["Fire", "Lightning"], to: "Cold" },
  "Crackling Flux": { from: ["Fire", "Cold"], to: "Lightning" },
  "Void Flux": { from: ["Fire", "Cold", "Lightning"], to: "Chaos" },
};

/** Resistance Flux on a magic or rare item. Single-element resistance mods only (FireResistN etc.); "equivalent" is
 *  modelled as the same tier number (capped at the target's top tier for Chaos, which has 6 tiers vs 8: flagged).
 *  Fractured mods are not transformed, and a target that would duplicate an existing resistance group is skipped
 *  (both assumed). Uniform choice among candidates (assumed). */
export function flux(data: GameData, item: Item, name: string): ActionResult {
  const f = FLUX[name];
  if (!f) throw new Error(`Unknown flux ${name}`);
  if (item.corrupted) throw new CraftError("Corrupted items cannot be modified");
  if (item.rarity === "normal") throw new CraftError("Fluxes need a magic or rare item");
  const re = new RegExp(`^(${f.from.join("|")})Resist(\\d+)$`);
  const taken = new Set(item.mods.flatMap((m) => data.mods[m.id]!.groups));
  const topTier = Math.max(...Object.keys(data.mods).map((k) => k.match(new RegExp(`^${f.to}Resist(\\d+)$`))?.[1]).filter(Boolean).map(Number));
  let uncertain = false;
  const outcomes: Outcome[] = [];
  const candidates = item.mods.filter((m) => !m.fractured && re.test(m.id));
  const valid: { from: (typeof candidates)[number]; to: string }[] = [];
  for (const m of candidates) {
    const tier = Number(m.id.match(re)![2]);
    const t = Math.min(tier, topTier);
    if (t !== tier) uncertain = true;
    const to = `${f.to}Resist${t}`;
    if (!data.mods[to] || data.mods[to]!.groups.some((g) => taken.has(g))) continue;
    valid.push({ from: m, to });
  }
  if (valid.length === 0) throw new CraftError(`No resistance modifier ${name} can transform`);
  for (const v of valid) outcomes.push({ item: canonical({ ...item, mods: item.mods.map((m) => (m === v.from ? { ...m, id: v.to } : m)) }), p: 1 / valid.length });
  return { outcomes: merge(outcomes), weightsUsed: [], uncertain: uncertain || valid.length !== candidates.length };
}
