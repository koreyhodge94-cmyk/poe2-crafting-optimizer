// Which modifiers can roll on an item right now, and with what weight.
// Rules and their sources are written up in docs/mechanics/mod-pool.md.

import type { Affix, BaseDef, GameData, Item, ModDef, Rarity, UsedWeight, WeightStatus } from "./types";

export const AFFIX_LIMITS: Record<Rarity, Record<Affix, number>> = {
  normal: { prefix: 0, suffix: 0 },
  magic: { prefix: 1, suffix: 1 },
  rare: { prefix: 3, suffix: 3 },
};
/** Item classes with different rare limits. Jewels: 2 prefixes + 2 suffixes (community guides, 1.0). */
const RARE_LIMITS_BY_CLASS: Record<string, Record<Affix, number>> = { Jewel: { prefix: 2, suffix: 2 } };

/** Affix limits for this item at a given rarity, including base implicits that change them.
 *  The implicit adjustments are applied to rare items only; their effect on magic items is unverified. */
export function affixLimits(data: GameData, item: Item, rarity: Rarity = item.rarity): Record<Affix, number> {
  const base = data.bases[item.baseId];
  if (!base) throw new Error(`Unknown base ${item.baseId}`);
  if (rarity !== "rare") return AFFIX_LIMITS[rarity];
  const l = RARE_LIMITS_BY_CLASS[base.item_class] ?? AFFIX_LIMITS.rare;
  const d = base.affix_limit_delta ?? { prefix: 0, suffix: 0 };
  return { prefix: Math.max(0, l.prefix + d.prefix), suffix: Math.max(0, l.suffix + d.suffix) };
}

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
  if (o !== undefined) return { modId, weight: o, status: "scenario" };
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
export function canSpawnOn(mod: Pick<ModDef, "spawn">, tags: Set<string>): boolean {
  for (const [tag, w] of mod.spawn) if (tags.has(tag)) return w > 0;
  return false;
}

export function countAffixes(data: GameData, item: Item): Record<Affix, number> {
  const c = { prefix: 0, suffix: 0 };
  for (const m of item.mods) {
    const def = data.mods[m.id];
    if (!def) throw new Error(`Unknown mod ${m.id} on item`);
    c[def.affix]++;
  }
  return c;
}

export interface PoolQuery {
  rarity?: Rarity;          // rarity the item will have when the mod is added (default: current)
  affix?: Affix;            // restrict to prefixes or suffixes (omens)
  minLevel?: number;        // Greater/Perfect currency floor
  ignoreMods?: string[];    // treat these existing mods as absent (e.g. the one a Chaos Orb removes)
}

const byDomainCache = new WeakMap<GameData, Map<string, [string, ModDef][]>>();
function modsInDomain(data: GameData, domain: string): [string, ModDef][] {
  let m = byDomainCache.get(data);
  if (!m) {
    m = new Map();
    for (const e of Object.entries(data.mods)) {
      const list = m.get(e[1].domain) ?? [];
      list.push(e);
      m.set(e[1].domain, list);
    }
    byDomainCache.set(data, m);
  }
  return m.get(domain) ?? [];
}

export interface PoolEntry { modId: string; affix: Affix; weight: number; status: WeightStatus | "missing" }

export function eligibleMods(data: GameData, item: Item, q: PoolQuery = {}, opts: WeightOptions = {}): PoolEntry[] {
  const base = data.bases[item.baseId];
  if (!base) throw new Error(`Unknown base ${item.baseId}`);
  const present = item.mods.filter((m) => !q.ignoreMods?.includes(m.id));
  const view: Item = { ...item, mods: present };
  const tags = itemTags(data, view);
  const counts = countAffixes(data, view);
  const limits = affixLimits(data, view, q.rarity ?? item.rarity);
  const groupsTaken = new Set(present.flatMap((m) => data.mods[m.id]?.groups ?? []));
  const domain = rollDomain(base.item_class);
  const out: PoolEntry[] = [];
  for (const [id, mod] of modsInDomain(data, domain)) {
    if (q.affix && mod.affix !== q.affix) continue;
    if (counts[mod.affix] >= limits[mod.affix]) continue;
    if (mod.level > item.itemLevel) continue;
    if (mod.groups.some((g) => groupsTaken.has(g))) continue;
    if (!canSpawnOn(mod, tags)) continue;
    const w = weightOf(data, base, id, opts);
    if (w.weight <= 0) continue;
    out.push({ modId: id, affix: mod.affix, weight: w.weight, status: w.status });
  }
  return q.minLevel === undefined ? out : applyLevelFloor(data, out, q.minLevel);
}

/** Greater/Perfect floor. Tooltip: "Added random modifiers are at least this level or higher, except if a
 *  specific modifier type would be excluded entirely." Per mod type: keep tiers at or above the floor;
 *  if none are eligible, keep only the highest eligible tier of that type. */
export function applyLevelFloor(data: GameData, pool: PoolEntry[], minLevel: number): PoolEntry[] {
  const byType = new Map<string, PoolEntry[]>();
  for (const e of pool) {
    const t = data.mods[e.modId]!.type;
    byType.set(t, [...(byType.get(t) ?? []), e]);
  }
  const out: PoolEntry[] = [];
  for (const entries of byType.values()) {
    const above = entries.filter((e) => data.mods[e.modId]!.level >= minLevel);
    if (above.length) out.push(...above);
    else {
      const top = Math.max(...entries.map((e) => data.mods[e.modId]!.level));
      out.push(...entries.filter((e) => data.mods[e.modId]!.level === top));
    }
  }
  return out;
}

export const isExact = (s: WeightStatus | "missing") => s === "measured";
