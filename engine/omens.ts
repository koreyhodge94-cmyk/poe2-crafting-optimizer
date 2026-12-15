// Omens that change basic currency, plus the Fracturing Orb.
// Omen wording is quoted from the 1.0.0.4 item text. Spec and open questions: docs/mechanics/omens.md

import type { ActionResult, Affix, GameData, Item, Outcome, UsedWeight } from "./types";
import { annul, canonical, chaos, CraftError, exalt, merge, regal, type ActionOptions } from "./currency";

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

/** Omen of Whittling: "your next Chaos Orb will remove the lowest level modifier". Ties: assumed uniform (flagged). */
export function whittlingChaos(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  const removable = item.mods.filter((m) => !m.fractured);
  if (removable.length === 0) throw new CraftError("No modifier can be removed");
  const low = Math.min(...removable.map((m) => data.mods[m.id]!.level));
  const lowest = removable.filter((m) => data.mods[m.id]!.level === low);
  const parts = lowest.map((t) => {
    // chaos() with only this mod removable = remove exactly t, then add a random mod
    const locked: Item = { ...item, mods: item.mods.map((m) => (m === t ? m : { ...m, fractured: true })) };
    const r = chaos(data, locked, opts);
    const restore = (it: Item): Item => ({
      ...it,
      mods: it.mods.map((m) => ({ ...m, fractured: item.mods.find((x) => x.id === m.id)?.fractured })),
    });
    return { ...r, outcomes: r.outcomes.map((o) => ({ item: canonical(restore(o.item)), p: o.p / lowest.length })) };
  });
  return {
    outcomes: merge(parts.flatMap((p) => p.outcomes)),
    weightsUsed: parts.flatMap((p) => p.weightsUsed),
    uncertain: lowest.length > 1 || parts.some((p) => p.uncertain),
  };
}

/** Omens of Homogenising Exaltation / Coronation: "add a Modifier of the same type as an existing Modifier".
 *  "Type" is modelled as sharing a mod tag (e.g. fire, attack) with an existing mod. GGG has not published
 *  the exact rule, so results are always flagged uncertain. */
export function homogenising(data: GameData, item: Item, orb: "exalt" | "regal", opts: ActionOptions = {}): ActionResult {
  const tags = new Set(item.mods.flatMap((m) => data.mods[m.id]!.tags));
  if (tags.size === 0) throw new CraftError("No existing modifier with a type to match");
  const r = orb === "exalt" ? exalt(data, item, opts) : regal(data, item, opts);
  const keep = r.outcomes.filter((o) => {
    const added = o.item.mods.find((m) => !item.mods.some((x) => x.id === m.id));
    return added && data.mods[added.id]!.tags.some((t) => tags.has(t));
  });
  const total = keep.reduce((s, o) => s + o.p, 0);
  if (total === 0) throw new CraftError("No modifier of a matching type can be added");
  return { outcomes: keep.map((o) => ({ ...o, p: o.p / total })), weightsUsed: r.weightsUsed, uncertain: true };
}

/** Fracturing Orb: "Fracture a random modifier on a rare item with at least 4 Fracturable modifiers".
 *  Desecrated mods are not fracturable (1.0 patch notes). Uniform choice assumed. */
export function fracture(data: GameData, item: Item): ActionResult {
  if (item.rarity !== "rare") throw new CraftError("Fracturing Orb needs a rare item");
  if (item.corrupted) throw new CraftError("Fracturing Orb cannot be used on a corrupted item");
  if (item.mods.some((m) => m.fractured)) throw new CraftError("Item already has a fractured modifier");
  const fracturable = item.mods.filter((m) => !m.desecrated);
  if (fracturable.length < 4) throw new CraftError("Needs at least 4 fracturable modifiers");
  return {
    outcomes: fracturable.map((t) => ({
      item: canonical({ ...item, mods: item.mods.map((m) => (m === t ? { ...m, fractured: true } : m)) }),
      p: 1 / fracturable.length,
    })),
    weightsUsed: [],
    uncertain: false,
  };
}

export type { Affix };
