// Omens that change basic currency, plus the Fracturing Orb.
// Omen wording is quoted from the 1.0.0.4 item text. Spec and open questions: docs/mechanics/omens.md

import type { ActionResult, Affix, GameData, Item, Outcome, UsedWeight } from "./types";
import { annul, canonical, chaos, CraftError, exalt, isPlaceholderMod, merge, regal, type ActionOptions } from "./currency";

function chain(data: GameData, first: ActionResult, next: (it: Item) => ActionResult | null): ActionResult {
  const outcomes: Outcome[] = [];
  const used = new Map<string, UsedWeight>(first.weightsUsed.map((w) => [w.modId, w]));
  let uncertain = first.uncertain;
  for (const o of first.outcomes) {
    const r = next(o.item);
    if (!r) {
      outcomes.push(o);
      uncertain = true; // the second step could not happen; what the game does here is unverified
      continue;
    }
    uncertain ||= r.uncertain;
    for (const w of r.weightsUsed) used.set(w.modId, w);
    for (const x of r.outcomes) outcomes.push({ item: x.item, p: o.p * x.p });
  }
  return { outcomes: merge(outcomes), weightsUsed: [...used.values()], uncertain };
}

/** Omen of Greater Exaltation: "your next Exalted Orb will add two random modifiers". Modelled as two draws. */
export function greaterExalt(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  return chain(data, exalt(data, item, opts), (it) => {
    try {
      return exalt(data, it, opts);
    } catch (e) {
      if (e instanceof CraftError) return null;
      throw e;
    }
  });
}

/** Omen of Greater Annulment: "will remove two modifiers". Modelled as two uniform removals. */
export function greaterAnnul(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  return chain(data, annul(data, item, opts), (it) => {
    try {
      return annul(data, it, opts);
    } catch (e) {
      if (e instanceof CraftError) return null;
      throw e;
    }
  });
}

/** Omen of Light: "your next Orb of Annulment will remove only Desecrated modifiers". */
export function annulDesecrated(data: GameData, item: Item): ActionResult {
  const targets = item.mods.filter((m) => m.desecrated && !m.fractured);
  if (targets.length === 0) throw new CraftError("No desecrated modifier to remove");
  if (item.corrupted) throw new CraftError("Orb of Annulment cannot be used on a corrupted item");
  return {
    outcomes: merge(targets.map((t) => ({ item: canonical({ ...item, mods: item.mods.filter((m) => m !== t) }), p: 1 / targets.length }))),
    weightsUsed: [],
    uncertain: false,
  };
}

/** Omen of Whittling: "your next Chaos Orb will remove the lowest level modifier". Ties: assumed uniform (flagged).
 *  With Sinistral/Dextral Erasure (opts.affix) the lowest mod is taken within that side only (community report,
 *  unverified, flagged). */
export function whittlingChaos(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  // Unrevealed mods and Forgemark/Bloodmark placeholders have no real level; they are left out (unverified, flagged).
  const removable = item.mods.filter((m) => !m.fractured && !isPlaceholderMod(data, m) && (!opts.affix || data.mods[m.id]!.affix === opts.affix));
  if (removable.length === 0) throw new CraftError("No modifier can be removed");
  const low = Math.min(...removable.map((m) => data.mods[m.id]!.level));
  const lowest = removable.filter((m) => data.mods[m.id]!.level === low);
  const parts = lowest.map((t) => {
    // chaos() with only this mod removable = remove exactly t, then add a random mod
    const locked: Item = { ...item, mods: item.mods.map((m) => (m === t ? m : { ...m, fractured: true })) };
    const r = chaos(data, locked, opts);
    const restore = (it: Item): Item => ({
      ...it,
      mods: it.mods.map((m) => {
        const { fractured: _f, ...rest } = m;
        return item.mods.find((x) => x.id === m.id)?.fractured ? { ...rest, fractured: true } : rest;
      }),
    });
    return { ...r, outcomes: r.outcomes.map((o) => ({ item: canonical(restore(o.item)), p: o.p / lowest.length })) };
  });
  const used = new Map(parts.flatMap((p) => p.weightsUsed).map((w) => [w.modId, w]));
  return {
    outcomes: merge(parts.flatMap((p) => p.outcomes)),
    weightsUsed: [...used.values()],
    uncertain: lowest.length > 1 || !!opts.affix || item.mods.some((m) => isPlaceholderMod(data, m)) || parts.some((p) => p.uncertain),
  };
}

/** Omens of Homogenising Exaltation / Coronation: "add a Modifier of the same type as an existing Modifier".
 *  "Type" is modelled as sharing a crafting tag with an existing mod: only tags the game marks used_in_crafting
 *  (Fire, Attack, Life, ...). Internal tags such as "drop" (item rarity) don't count, which matches the community
 *  report that rarity can't be targeted. Whether desecrated mods count is unknown (they are included). Always flagged
 *  uncertain because GGG has not published the rule.
 *  count = 2 models stacking with Omen of Greater Exaltation ("the omens apply to both rolls"); the second draw matches
 *  the item as it is then, including the first added mod (unverified). */
export function homogenising(data: GameData, item: Item, orb: "exalt" | "regal", opts: ActionOptions = {}, count: 1 | 2 = 1): ActionResult {
  const once = (it: Item): ActionResult => {
    const tags = new Set(it.mods.flatMap((m) => data.mods[m.id]!.crafting_tags));
    if (tags.size === 0) throw new CraftError("No existing modifier with a crafting tag to match");
    const r = orb === "exalt" ? exalt(data, it, opts) : regal(data, it, opts);
    const keep = r.outcomes.filter((o) => {
      const added = o.item.mods.find((m) => !it.mods.some((x) => x.id === m.id));
      return added && data.mods[added.id]!.crafting_tags.some((t) => tags.has(t));
    });
    const total = keep.reduce((s, o) => s + o.p, 0);
    if (total === 0) throw new CraftError("No modifier of a matching type can be added");
    return { outcomes: keep.map((o) => ({ ...o, p: o.p / total })), weightsUsed: r.weightsUsed, uncertain: true };
  };
  const first = once(item);
  if (count === 1) return first;
  if (orb !== "exalt") throw new CraftError("Omen of Greater Exaltation only affects Exalted Orbs");
  return chain(data, first, (it) => {
    try {
      return once(it);
    } catch (e) {
      if (e instanceof CraftError) return null;
      throw e;
    }
  });
}

/** Fracturing Orb: "Fracture a random modifier on a rare item with at least 4 Fracturable modifiers".
 *  "Cannot be used on Fractured items" (item directions text), whatever made the existing mod fractured.
 *  Desecrated mods are not fracturable (patch notes, secondary source). Uniform choice assumed. */
export function fracture(data: GameData, item: Item): ActionResult {
  if (item.rarity !== "rare") throw new CraftError("Fracturing Orb needs a rare item");
  if (item.corrupted) throw new CraftError("Fracturing Orb cannot be used on a corrupted item");
  if (item.mods.some((m) => m.fractured)) throw new CraftError("Fracturing Orb cannot be used on fractured items");
  // Marks are not modifiers yet; whether the orb can be used on a marked item at all is unverified (flagged).
  const fracturable = item.mods.filter((m) => !m.desecrated && !isPlaceholderMod(data, m));
  if (fracturable.length < 4) throw new CraftError("Needs at least 4 fracturable modifiers");
  return {
    outcomes: fracturable.map((t) => ({
      item: canonical({ ...item, mods: item.mods.map((m) => (m === t ? { ...m, fractured: true } : m)) }),
      p: 1 / fracturable.length,
    })),
    weightsUsed: [],
    uncertain: item.mods.some((m) => m.mark),
  };
}

export type { Affix };

/** Omens that can no longer drop in 1.0. Old copies still work, but the optimizer must not plan around them by default.
 *  Source: poe2source.com omen guide (secondary), agreeing with their absence from poe.ninja's 1.0 exchange. */
export const UNOBTAINABLE_OMENS: Record<string, string> = {
  "Omen of Greater Annulment": "removed in 0.3.0",
  "Omen of Sinistral Alchemy": "removed in 0.3.0",
  "Omen of Dextral Alchemy": "removed in 0.3.0",
  "Omen of Sinistral Coronation": "removed in 0.3.0",
  "Omen of Dextral Coronation": "removed in 0.3.0",
  "Omen of Homogenising Exaltation": "drops disabled in 0.4.0",
  "Omen of Homogenising Coronation": "drops disabled in 0.4.0",
  "Omen of Corruption": "not obtainable from 0.5.0",
  "Omen of Recombination": "removed with the Recombinator in 0.5.0",
};
