// Basic crafting currency. Each function returns the exact distribution of results after one use.
// Rules, sources and open questions: docs/mechanics/basic-currency.md

import type { ActionResult, Affix, GameData, Item, Outcome, Rarity, UsedWeight } from "./types";
import { AFFIX_LIMITS, countAffixes, eligibleMods, isExact, type PoolQuery, type WeightOptions } from "./pool";

export type Tier = "normal" | "greater" | "perfect";

/** Minimum modifier level for Greater / Perfect currency (poe2db; see docs for confidence). */
export const MIN_LEVEL: Record<string, Record<Tier, number | undefined>> = {
  transmutation: { normal: undefined, greater: 44, perfect: 70 },
  augmentation: { normal: undefined, greater: 44, perfect: 70 },
  regal: { normal: undefined, greater: 35, perfect: 50 },
  exalted: { normal: undefined, greater: 35, perfect: 50 },
  chaos: { normal: undefined, greater: 35, perfect: 50 },
};

export class CraftError extends Error {}

export interface ActionOptions extends WeightOptions {
  tier?: Tier;
  affix?: Affix; // set by Sinistral / Dextral omens
}

function addOne(data: GameData, item: Item, newRarity: Rarity, q: PoolQuery, opts: ActionOptions): ActionResult {
  let pool = eligibleMods(data, item, { ...q, rarity: newRarity }, opts);
  let floorWaived = false;
  if (pool.length === 0 && q.minLevel !== undefined) {
    // Reported rule: the floor is waived when it would leave nothing to roll. Unconfirmed; flagged.
    pool = eligibleMods(data, item, { ...q, rarity: newRarity, minLevel: undefined }, opts);
    floorWaived = true;
  }
  if (pool.length === 0) throw new CraftError("No modifier can be added to this item");
  const total = pool.reduce((s, e) => s + e.weight, 0);
  const outcomes: Outcome[] = pool.map((e) => ({
    item: { ...item, rarity: newRarity, mods: [...item.mods.filter((m) => !q.ignoreMods?.includes(m.id)), { id: e.modId }] },
    p: e.weight / total,
  }));
  const weightsUsed: UsedWeight[] = pool.map((e) => ({ modId: e.modId, weight: e.weight, status: e.status }));
  return { outcomes, weightsUsed, uncertain: floorWaived || pool.some((e) => !isExact(e.status)) };
}

const floor = (kind: string, tier: Tier = "normal") => MIN_LEVEL[kind]?.[tier];

export function transmute(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  if (item.rarity !== "normal") throw new CraftError("Orb of Transmutation needs a normal item");
  return addOne(data, item, "magic", { minLevel: floor("transmutation", opts.tier), affix: opts.affix }, opts);
}

export function augment(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  if (item.rarity !== "magic") throw new CraftError("Orb of Augmentation needs a magic item");
  return addOne(data, item, "magic", { minLevel: floor("augmentation", opts.tier), affix: opts.affix }, opts);
}

export function regal(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  if (item.rarity !== "magic") throw new CraftError("Regal Orb needs a magic item");
  return addOne(data, item, "rare", { minLevel: floor("regal", opts.tier), affix: opts.affix }, opts);
}

export function exalt(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  if (item.rarity !== "rare") throw new CraftError("Exalted Orb needs a rare item");
  const c = countAffixes(data, item);
  if (c.prefix + c.suffix >= AFFIX_LIMITS.rare.prefix + AFFIX_LIMITS.rare.suffix) throw new CraftError("Item already has six modifiers");
  return addOne(data, item, "rare", { minLevel: floor("exalted", opts.tier), affix: opts.affix }, opts);
}

/** Modifiers a removal can hit. Fractured modifiers are locked. */
function removable(data: GameData, item: Item, affix?: Affix) {
  return item.mods.filter((m) => !m.fractured && (!affix || data.mods[m.id]?.affix === affix));
}

export function annul(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  if (item.rarity === "normal") throw new CraftError("Orb of Annulment needs a magic or rare item");
  const targets = removable(data, item, opts.affix);
  if (targets.length === 0) throw new CraftError("No modifier can be removed");
  // Assumed uniform over removable mods (standard PoE behaviour; see docs).
  return {
    outcomes: targets.map((t) => ({ item: { ...item, mods: item.mods.filter((m) => m !== t) }, p: 1 / targets.length })),
    weightsUsed: [],
    uncertain: false,
  };
}

export function chaos(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  if (item.rarity !== "rare") throw new CraftError("Chaos Orb needs a rare item");
  const targets = removable(data, item, opts.affix); // Erasure omens restrict which side is removed
  if (targets.length === 0) throw new CraftError("No modifier can be removed");
  const outcomes: Outcome[] = [];
  const used = new Map<string, UsedWeight>();
  let uncertain = false;
  for (const t of targets) {
    const after = addOne(data, item, "rare", { ignoreMods: [t.id], minLevel: floor("chaos", opts.tier) }, opts);
    uncertain ||= after.uncertain;
    for (const w of after.weightsUsed) used.set(w.modId, w);
    for (const o of after.outcomes) outcomes.push({ item: o.item, p: o.p / targets.length });
  }
  return { outcomes, weightsUsed: [...used.values()], uncertain };
}

/** Orb of Alchemy: 4 random modifiers. Too many combinations to list, so it is sampled. */
export function alchemySample(data: GameData, item: Item, rng: () => number, opts: ActionOptions = {}): Item {
  if (item.rarity === "rare") throw new CraftError("Orb of Alchemy needs a normal or magic item");
  let cur: Item = { ...item, rarity: "rare", mods: [] };
  for (let i = 0; i < 4; i++) {
    const r = addOne(data, cur, "rare", {}, opts);
    cur = pick(r.outcomes, rng).item;
  }
  return cur;
}

export function pick(outcomes: Outcome[], rng: () => number): Outcome {
  let x = rng();
  for (const o of outcomes) {
    x -= o.p;
    if (x <= 0) return o;
  }
  return outcomes[outcomes.length - 1]!;
}
