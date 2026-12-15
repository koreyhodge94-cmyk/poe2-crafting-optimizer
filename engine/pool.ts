// Which modifiers can roll on an item right now, and with what weight.
// Rules and their sources are written up in docs/mechanics/mod-pool.md.

import type { Affix, BaseDef, GameData, Item, ModDef, Rarity, UsedWeight, WeightStatus } from "./types";

export const AFFIX_LIMITS: Record<Rarity, Record<Affix, number>> = {
  normal: { prefix: 0, suffix: 0 },
  magic: { prefix: 1, suffix: 1 },
  rare: { prefix: 3, suffix: 3 },
};

/** Mod domain that random rolls come from, by item class. */
export function rollDomain(itemClass: string): string {
  if (itemClass === "Jewel") return "misc";
  if (itemClass.endsWith("Flask")) return "flask";
  if (itemClass === "TowerAugmentation") return "tablet";
  return "item";
}

export interface WeightOptions {
  /** Weight assumed for mods with no measured weight. Results using it are flagged uncertain. */
  unknownWeight?: number;
  /** Per-mod overrides (e.g. a sampled scenario), checked before the community table. */
  overrides?: Record<string, number>;
}

export function weightOf(data: GameData, base: BaseDef, modId: string, opts: WeightOptions = {}): UsedWeight {
  const o = opts.overrides?.[modId];
  if (o !== undefined) return { modId, weight: o, status: "measured" };
  const entry = base.weight_group ? data.weights[modId]?.[base.weight_group] : undefined;
  const fallback = opts.unknownWeight ?? 500;
  if (!entry) return { modId, weight: fallback, status: "missing" };
  if (entry.weight === null) return { modId, weight: fallback, status: entry.status };
  return { modId, weight: entry.weight, status: entry.status };
}

export function itemTags(data: GameData, item: Item): Set<string> {
  const base = data.bases[item.baseId];
  if (!base) throw new Error(`Unknown base ${item.baseId}`);
  const tags = new Set(base.tags);
  for (const m of item.mods) for (const t of data.mods[m.id]?.adds_tags ?? []) tags.add(t);
  return tags;
}

/** Game rule: walk the mod's spawn list in order; the first tag the item has decides the weight (0 = blocked). */
export function canSpawnOn(mod: ModDef, tags: Set<string>): boolean {
  for (const [tag, w] of mod.spawn) if (tags.has(tag)) return w > 0;
  return false;
}

export function countAffixes(data: GameData, item: Item): Record<Affix, number> {
  const c = { prefix: 0, suffix: 0 };
  for (const m of item.mods) {
    const def = data.mods[m.id];
    if (def) c[def.affix]++;
  }
  return c;
}

export interface PoolQuery {
  rarity?: Rarity;          // rarity the item will have when the mod is added (default: current)
  affix?: Affix;            // restrict to prefixes or suffixes (omens)
  minLevel?: number;        // Greater/Perfect currency floor
  ignoreMods?: string[];    // treat these existing mods as absent (e.g. the one a Chaos Orb removes)
}

export interface PoolEntry { modId: string; affix: Affix; weight: number; status: WeightStatus | "missing" }

export function eligibleMods(data: GameData, item: Item, q: PoolQuery = {}, opts: WeightOptions = {}): PoolEntry[] {
  const base = data.bases[item.baseId];
  if (!base) throw new Error(`Unknown base ${item.baseId}`);
  const present = item.mods.filter((m) => !q.ignoreMods?.includes(m.id));
  const view: Item = { ...item, mods: present };
  const tags = itemTags(data, view);
  const counts = countAffixes(data, view);
  const limits = AFFIX_LIMITS[q.rarity ?? item.rarity];
  const groupsTaken = new Set(present.flatMap((m) => data.mods[m.id]?.groups ?? []));
  const domain = rollDomain(base.item_class);
  const out: PoolEntry[] = [];
  for (const [id, mod] of Object.entries(data.mods)) {
    if (mod.domain !== domain) continue;
    if (q.affix && mod.affix !== q.affix) continue;
    if (counts[mod.affix] >= limits[mod.affix]) continue;
    if (mod.level > item.itemLevel) continue;
    if (q.minLevel !== undefined && mod.level < q.minLevel) continue;
    if (mod.groups.some((g) => groupsTaken.has(g))) continue;
    if (!canSpawnOn(mod, tags)) continue;
    const w = weightOf(data, base, id, opts);
    if (w.weight <= 0) continue;
    out.push({ modId: id, affix: mod.affix, weight: w.weight, status: w.status });
  }
  return out;
}

export const isExact = (s: WeightStatus | "missing") => s === "measured";
