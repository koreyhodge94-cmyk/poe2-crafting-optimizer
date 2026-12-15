// Basic crafting currency. Each function returns the exact distribution of results after one use.
// Rules, sources and open questions: docs/mechanics/basic-currency.md

import type { ActionResult, Affix, GameData, Item, ItemMod, Outcome, Rarity, UnrevealedInfo, UsedWeight } from "./types";
import { affixLimits, countAffixes, eligibleMods, isExact, type PoolQuery, type WeightOptions } from "./pool";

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
  // Keyword text: "Currency with a Minimum Modifier Level cannot be used on items with an item level below the
  // Minimum Modifier Level."
  if (q.minLevel !== undefined && item.itemLevel < q.minLevel)
    throw new CraftError(`This currency needs item level ${q.minLevel} or higher`);
  const pool = eligibleMods(data, item, { ...q, rarity: newRarity }, opts);
  if (pool.length === 0) throw new CraftError("No modifier can be added to this item");
  const total = pool.reduce((s, e) => s + e.weight, 0);
  const outcomes: Outcome[] = pool.map((e) => ({
    item: canonical({ ...item, rarity: newRarity, mods: [...item.mods.filter((m) => !q.ignoreMods?.includes(m.id)), { id: e.modId }] }),
    p: e.weight / total,
  }));
  const weightsUsed: UsedWeight[] = pool.map((e) => ({ modId: e.modId, weight: e.weight, status: e.status }));
  return { outcomes: merge(outcomes), weightsUsed, uncertain: pool.some((e) => !isExact(e.status)) };
}

/** Same mods in any order are the same item: sort mods so states compare equal. */
export function canonical(item: Item): Item {
  return { ...item, mods: [...item.mods].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

const unrevealedKey = (u: UnrevealedInfo) => `?${u.minLevel ?? ""}/${u.lord ?? ""}/${u.breach ? 1 : 0}/${u.mark ? 1 : 0}`;

export const itemKey = (i: Item) =>
  `${i.baseId}|${i.itemLevel}|${i.rarity}|${i.corrupted ? 1 : 0}|` +
  `${(i.enchants ?? []).map((e) => e.id).sort().join(";")}|${i.vaalBonus ?? ""}|${i.twiceCorrupted ? 2 : ""}|${i.catalyst ? `${i.catalyst.name}@${i.catalyst.quality}` : ""}|` +
  i.mods
    .map((m) => `${m.id}${m.fractured ? "!" : ""}${m.desecrated ? "~" : ""}${m.unrevealed ? unrevealedKey(m.unrevealed) : ""}${m.mark ? `#${m.mark.kind}/${m.mark.minLevel ?? ""}/${m.mark.vial ?? ""}` : ""}`)
    .join(",");

export function merge(outcomes: Outcome[]): Outcome[] {
  const m = new Map<string, Outcome>();
  for (const o of outcomes) {
    const k = itemKey(o.item);
    const prev = m.get(k);
    m.set(k, prev ? { item: prev.item, p: prev.p + o.p } : o);
  }
  return [...m.values()];
}

function assertModifiable(item: Item, name: string) {
  if (item.corrupted) throw new CraftError(`${name} cannot be used on a corrupted item`);
}

const floor = (kind: string, tier: Tier = "normal") => MIN_LEVEL[kind]?.[tier];

export function transmute(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  assertModifiable(item, "Orb of Transmutation");
  if (item.rarity !== "normal") throw new CraftError("Orb of Transmutation needs a normal item");
  return addOne(data, item, "magic", { minLevel: floor("transmutation", opts.tier), affix: opts.affix }, opts);
}

export function augment(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  assertModifiable(item, "Orb of Augmentation");
  if (item.rarity !== "magic") throw new CraftError("Orb of Augmentation needs a magic item");
  return addOne(data, item, "magic", { minLevel: floor("augmentation", opts.tier), affix: opts.affix }, opts);
}

export function regal(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  assertModifiable(item, "Regal Orb");
  if (item.rarity !== "magic") throw new CraftError("Regal Orb needs a magic item");
  return addOne(data, item, "rare", { minLevel: floor("regal", opts.tier), affix: opts.affix }, opts);
}

export function exalt(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  assertModifiable(item, "Exalted Orb");
  if (item.rarity !== "rare") throw new CraftError("Exalted Orb needs a rare item");
  const c = countAffixes(data, item);
  const lim = affixLimits(data, item, "rare");
  const room = (opts.affix ? [opts.affix] : (["prefix", "suffix"] as Affix[])).some((a) => c[a] < lim[a]);
  if (!room) throw new CraftError("No free modifier slot on this item");
  return addOne(data, item, "rare", { minLevel: floor("exalted", opts.tier), affix: opts.affix }, opts);
}

/** Placeholder mods (unrevealed desecrated mods, Forgemarks, Bloodmarks). Whether plain currency can remove them is
 *  unverified, so any result that removes one is flagged. */
export const isPlaceholderMod = (data: GameData, m: ItemMod) => {
  const d = data.mods[m.id]?.domain;
  return d === "unrevealed" || d === "mark";
};

/** Modifiers a removal can hit. Fractured modifiers are locked. */
function removable(data: GameData, item: Item, affix?: Affix) {
  return item.mods.filter((m) => !m.fractured && (!affix || data.mods[m.id]?.affix === affix));
}

export function annul(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  assertModifiable(item, "Orb of Annulment");
  if (item.rarity === "normal") throw new CraftError("Orb of Annulment needs a magic or rare item");
  const targets = removable(data, item, opts.affix);
  if (targets.length === 0) throw new CraftError("No modifier can be removed");
  // Assumed uniform over removable mods (standard PoE behaviour; see docs).
  return {
    outcomes: merge(targets.map((t) => ({ item: canonical({ ...item, mods: item.mods.filter((m) => m !== t) }), p: 1 / targets.length }))),
    weightsUsed: [],
    uncertain: targets.some((t) => isPlaceholderMod(data, t)),
  };
}

export function chaos(data: GameData, item: Item, opts: ActionOptions = {}): ActionResult {
  assertModifiable(item, "Chaos Orb");
  if (item.rarity !== "rare") throw new CraftError("Chaos Orb needs a rare item");
  const targets = removable(data, item, opts.affix); // Erasure omens restrict which side is removed
  if (targets.length === 0) throw new CraftError("No modifier can be removed");
  const outcomes: Outcome[] = [];
  const used = new Map<string, UsedWeight>();
  let uncertain = targets.some((t) => isPlaceholderMod(data, t));
  for (const t of targets) {
    const after = addOne(data, item, "rare", { ignoreMods: [t.id], minLevel: floor("chaos", opts.tier) }, opts);
    uncertain ||= after.uncertain;
    for (const w of after.weightsUsed) used.set(w.modId, w);
    for (const o of after.outcomes) outcomes.push({ item: o.item, p: o.p / targets.length });
  }
  return { outcomes: merge(outcomes), weightsUsed: [...used.values()], uncertain };
}

/** Orb of Alchemy: 4 random modifiers. Too many combinations to list, so it is sampled. */
export function alchemySample(data: GameData, item: Item, rng: () => number, opts: ActionOptions = {}): { item: Item; uncertain: boolean } {
  assertModifiable(item, "Orb of Alchemy");
  if (item.rarity === "rare") throw new CraftError("Orb of Alchemy needs a normal or magic item");
  let cur: Item = { ...item, rarity: "rare", mods: [] };
  let uncertain = false;
  // Assumed: 4 sequential weighted draws, no forced prefix/suffix split (unverified).
  // Sinistral/Dextral Alchemy omens ("maximum number of prefix/suffix modifiers"): fill that side first.
  const lim = affixLimits(data, cur, "rare");
  const other: Affix | undefined = opts.affix === "prefix" ? "suffix" : opts.affix === "suffix" ? "prefix" : undefined;
  const sides: (Affix | undefined)[] = opts.affix
    ? [...Array(Math.min(4, lim[opts.affix])).fill(opts.affix), ...Array(Math.max(0, 4 - lim[opts.affix])).fill(other)]
    : [undefined, undefined, undefined, undefined];
  for (const side of sides) {
    const r = addOne(data, cur, "rare", { affix: side }, opts);
    uncertain ||= r.uncertain;
    cur = pick(r.outcomes, rng).item;
  }
  return { item: cur, uncertain };
}

export function pick(outcomes: Outcome[], rng: () => number): Outcome {
  let x = rng();
  for (const o of outcomes) {
    x -= o.p;
    if (x <= 0) return o;
  }
  return outcomes[outcomes.length - 1]!;
}
