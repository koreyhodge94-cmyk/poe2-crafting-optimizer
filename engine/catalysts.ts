// Catalysts (quality that favours a modifier type) and Omen of Catalysing Exaltation; resistance Fluxes.
// Spec, sources and open questions: docs/mechanics/catalysts-flux.md

import type { ActionResult, GameData, Item, Outcome } from "./types";
import { canonical, CraftError, exalt, merge, type ActionOptions } from "./currency";
import { canSpawnOn, itemTags } from "./pool";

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

/** Quality cap: 20, plus "+X% to Maximum Quality" from the base implicit (Breach Ring +20, Refined Breach Ring +25,
 *  from the data) and from mods such as Essence of the Breach's fractured "+20% to Maximum Quality", with the 1.0 hard
 *  cap of 50% (patch notes via poe2k). */
export function maxQuality(data: GameData, item: Item): number {
  let cap = 20 + (data.bases[item.baseId]!.max_quality_bonus ?? 0);
  for (const m of item.mods) for (const s of data.mods[m.id]?.stats ?? []) if (s.id === "local_maximum_quality_+") cap += s.max;
  return Math.min(50, cap);
}

/** Apply catalysts. Same type adds quality; another type replaces it ("Replaces other quality types"). How much
 *  quality one catalyst adds is not in the item text (third parties say it falls with item level), so the caller
 *  passes it (unverified). Capped at maxQuality() unless a cap is given. */
export function applyCatalyst(data: GameData, item: Item, name: string, qualityPerUse: number, uses = 1, cap = maxQuality(data, item)): Item {
  if (!CATALYST_TAGS[baseName(name)]) throw new Error(`Unknown catalyst ${name}`);
  if (item.corrupted) throw new CraftError("Corrupted items cannot be modified");
  if (!catalysable(data, item, name.startsWith("Refined "))) throw new CraftError(`${name} cannot be used on this item`);
  const same = item.catalyst && baseName(item.catalyst.name) === baseName(name);
  const start = same ? item.catalyst!.quality : 0;
  return { ...item, catalyst: { name: baseName(name), quality: Math.min(cap, start + qualityPerUse * uses) } };
}

/** Candidate weight multipliers for the omen. **No known source** gives the real number: GGG hasn't published it,
 *  no community test was found, and Craft of Exile doesn't model the omen (its catalyst logic is the PoE1-style
 *  1 + q/100). The optimizer should show results under each scenario and flag them. */
export const CATALYST_BOOST_SCENARIOS: Record<string, (q: number) => number> = {
  low: (q) => 1 + q / 100, // x1.2 at 20%
  high: (q) => 1 + 0.2 * Math.min(q, 20) + 0.12 * Math.max(0, q - 20), // x5 at 20% (unsourced third-party formula)
};

/** Omen of Catalysing Exaltation: "your next Exalted Orb will consume all Catalyst Quality to increase the chance of
 *  the corresponding type of Modifier" (item text). Matching = the added mod has one of the catalyst's crafting tags. */
export function catalysingExalt(data: GameData, item: Item, boost: (q: number) => number, opts: ActionOptions = {}): ActionResult {
  if (!item.catalyst || item.catalyst.quality <= 0) throw new CraftError("The item has no catalyst quality");
  const tags = CATALYST_TAGS[item.catalyst.name]!;
  const mult = boost(item.catalyst.quality);
  const r = exalt(data, item, opts);
  const reweighted = r.outcomes.map((o) => {
    const addedAll = o.item.mods.filter((m) => !item.mods.some((x) => x.id === m.id));
    if (addedAll.length !== 1) throw new CraftError("Catalysing Exaltation is modelled for single-mod Exalted Orbs only");
    const added = addedAll[0]!;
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

const RES_STAT: Record<string, string> = {
  Fire: "base_fire_damage_resistance_%",
  Cold: "base_cold_damage_resistance_%",
  Lightning: "base_lightning_damage_resistance_%",
  Chaos: "base_chaos_damage_resistance_%",
};

const singleStat = (data: GameData, id: string) => {
  const st = data.mods[id]!.stats;
  return st.length === 1 ? st[0]!.id : undefined;
};

/** Resistance Flux on a magic or rare item. 1.0 notes: Fluxes "now transform a single random modifier".
 *  Sources are single-stat resistance mods of the "from" elements (any base, including hand wraps). "Equivalent" is
 *  not defined anywhere: modelled as the target-element mod that can roll on this base at or below the item level
 *  with the closest mod level (ties: higher). Always flagged. Fractured mods are skipped, and a target that would
 *  duplicate an existing mod group is skipped (assumed). Uniform choice among sources. */
export function flux(data: GameData, item: Item, name: string): ActionResult {
  const f = FLUX[name];
  if (!f) throw new Error(`Unknown flux ${name}`);
  if (item.corrupted) throw new CraftError("Corrupted items cannot be modified");
  if (item.rarity === "normal") throw new CraftError("Fluxes need a magic or rare item");
  const fromStats = new Set(f.from.map((e) => RES_STAT[e]!));
  const toStat = RES_STAT[f.to]!;
  const tags = itemTags(data, item);
  const taken = new Set(item.mods.flatMap((m) => data.mods[m.id]!.groups));
  const targets = Object.entries(data.mods).filter(
    ([id, m]) => m.domain === "item" && singleStat(data, id) === toStat && m.level <= item.itemLevel && canSpawnOn(m, tags) && !m.groups.some((g) => taken.has(g)),
  );
  const candidates = item.mods.filter((m) => !m.fractured && fromStats.has(singleStat(data, m.id) ?? ""));
  const valid: { from: (typeof candidates)[number]; to: string }[] = [];
  for (const m of candidates) {
    const lvl = data.mods[m.id]!.level;
    let best: [string, number] | undefined;
    for (const [id, t] of targets) {
      const d = Math.abs(t.level - lvl);
      if (!best || d < best[1] || (d === best[1] && t.level > data.mods[best[0]]!.level)) best = [id, d];
    }
    if (best) valid.push({ from: m, to: best[0] });
  }
  if (valid.length === 0) throw new CraftError(`No resistance modifier ${name} can transform`);
  const outcomes: Outcome[] = valid.map((v) => ({ item: canonical({ ...item, mods: item.mods.map((m) => (m === v.from ? { ...m, id: v.to } : m)) }), p: 1 / valid.length }));
  return { outcomes: merge(outcomes), weightsUsed: [], uncertain: true };
}
