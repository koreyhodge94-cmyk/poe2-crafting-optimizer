import { describe, expect, it } from "vitest";
import { findBase, UNREVEALED_PREFIX, UNREVEALED_SUFFIX } from "../engine/data";
import { loadGameData } from "../engine/load";
import { CraftError, exalt } from "../engine/currency";
import { desecrate, lordOf, reveal, revealPool } from "../engine/desecration";
import { itemKey } from "../engine/currency";
import { whittlingChaos } from "../engine/omens";
import { eligibleMods } from "../engine/pool";
import type { Item } from "../engine/types";

const data = loadGameData();
const ring = findBase(data, "Gold Ring");
const sum = (xs: { p: number }[]) => xs.reduce((s, x) => s + x.p, 0);
const rareWith = (baseId: string, n: number, itemLevel = 82): Item => {
  let it: Item = { baseId, itemLevel, rarity: "rare", mods: [] };
  for (let i = 0; i < n; i++) it = exalt(data, it).outcomes.sort((a, b) => b.p - a.p)[0]!.item;
  return it;
};

describe("desecration", () => {
  it("adds an unrevealed desecrated mod on either open side", () => {
    const r = desecrate(data, rareWith(ring, 2), { kind: "collarbone", tier: "preserved" });
    expect(sum(r.outcomes)).toBeCloseTo(1, 12);
    for (const o of r.outcomes) {
      const u = o.item.mods.filter((m) => m.unrevealed);
      expect(u).toHaveLength(1);
      expect(u[0]!.desecrated).toBe(true);
      expect(o.item.mods).toHaveLength(3);
    }
  });

  it("Necromancy omens force the side", () => {
    const r = desecrate(data, rareWith(ring, 2), { kind: "collarbone", tier: "preserved" }, { affix: "suffix" });
    expect(r.outcomes).toHaveLength(1);
    expect(r.outcomes[0]!.item.mods.some((m) => m.id === UNREVEALED_SUFFIX)).toBe(true);
  });

  it("on a full item a random mod is removed and replaced on the same side", () => {
    const full = rareWith(ring, 6);
    const r = desecrate(data, full, { kind: "collarbone", tier: "ancient" });
    expect(r.outcomes).toHaveLength(6);
    expect(r.uncertain).toBe(true);
    for (const o of r.outcomes) expect(o.item.mods).toHaveLength(6);
  });

  it("enforces bone rules", () => {
    const item = rareWith(ring, 2);
    expect(() => desecrate(data, item, { kind: "jawbone", tier: "preserved" })).toThrow(CraftError);
    expect(() => desecrate(data, { ...item, itemLevel: 70 }, { kind: "collarbone", tier: "gnawed" })).toThrow(/64/);
    expect(() => desecrate(data, { ...item, corrupted: true }, { kind: "collarbone", tier: "preserved" })).toThrow(CraftError);
    const once = desecrate(data, item, { kind: "collarbone", tier: "preserved" }).outcomes[0]!.item;
    expect(() => desecrate(data, once, { kind: "collarbone", tier: "preserved" })).toThrow(/again/);
    const boots = findBase(data, "Rawhide Boots");
    expect(() => desecrate(data, rareWith(boots, 2), { kind: "rib", tier: "preserved" }, { lord: "kurgal" })).toThrow(/Weapon or Jewellery/);
  });

  it("an unrevealed mod takes a slot from other currency", () => {
    const five = rareWith(ring, 5);
    const d = desecrate(data, five, { kind: "collarbone", tier: "preserved" });
    for (const o of d.outcomes) expect(eligibleMods(data, o.item)).toHaveLength(0);
  });

  it("reveal pool has normal mods of that side plus lord mods, Ancient floor applied", () => {
    const item: Item = { ...rareWith(ring, 2), mods: [] };
    const withU: Item = { ...item, mods: [{ id: UNREVEALED_PREFIX, desecrated: true, unrevealed: {} }] };
    const { pool, side } = revealPool(data, withU);
    expect(side).toBe("prefix");
    expect(pool.every((e) => data.mods[e.modId]!.affix === "prefix")).toBe(true);
    expect(pool.some((e) => data.mods[e.modId]!.domain === "desecrated")).toBe(true);
    expect(pool.some((e) => data.mods[e.modId]!.domain === "item")).toBe(true);
    const anc = revealPool(data, { ...withU, mods: [{ id: UNREVEALED_PREFIX, desecrated: true, unrevealed: { minLevel: 40 } }] });
    expect(anc.pool.length).toBeLessThan(pool.length);
  });

  it("reveal probabilities are exact for 3 options without replacement", () => {
    const withU: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: UNREVEALED_SUFFIX, desecrated: true, unrevealed: {} }] };
    const { pool } = revealPool(data, withU);
    const target = pool[0]!.modId;
    const r = reveal(data, withU, [target]);
    // brute force: P(target among 3 draws without replacement)
    const W = pool.reduce((s, e) => s + e.weight, 0);
    let pMiss = 0;
    for (const a of pool) if (a.modId !== target) for (const b of pool) if (b.modId !== target && b.modId !== a.modId) {
      const p = (a.weight / W) * (b.weight / (W - a.weight));
      const rest = W - a.weight - b.weight;
      pMiss += p * ((rest - pool[0]!.weight) / rest);
    }
    expect(r.miss).toBeCloseTo(pMiss, 10);
    expect(r.hits[0]!.p + r.miss).toBeCloseTo(1, 10);
    expect(r.uncertain).toBe(true);
    const e = reveal(data, withU, [target], { echoes: true });
    expect(e.miss).toBeCloseTo(pMiss * pMiss, 10);
  });

  it("lord omen: all options from that lord by default, one with lordGuarantee 'one'", () => {
    const amulet = findBase(data, "Gold Amulet");
    const withU: Item = { baseId: amulet, itemLevel: 82, rarity: "rare", mods: [{ id: UNREVEALED_PREFIX, desecrated: true, unrevealed: { lord: "amanamu" } }] };
    const { lordPool } = revealPool(data, withU);
    expect(lordPool.length).toBeGreaterThan(0);
    const r = reveal(data, withU, lordPool.map((e) => e.modId));
    expect(r.miss).toBeCloseTo(0, 12);
    const one = reveal(data, withU, [lordPool[0]!.modId], { lordGuarantee: "one" });
    const all = reveal(data, withU, [lordPool[0]!.modId]);
    expect(all.hits[0]!.p).toBeGreaterThan(one.hits[0]!.p);
  });

  it("lord membership comes from the mod name (sword mods lack lord tags)", () => {
    const swordMods = Object.keys(data.mods).filter((k) => k.startsWith("AbyssMod1HSword") && /Amanamu/.test(k));
    expect(swordMods.length).toBeGreaterThan(0);
    for (const k of swordMods) expect(lordOf(data, k)).toBe("amanamu");
  });

  it("brute force: echoes and distinct groups", () => {
    const withU: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: UNREVEALED_SUFFIX, desecrated: true, unrevealed: {} }] };
    const { pool } = revealPool(data, withU);
    const sorted = [...pool].sort((a, b) => b.weight - a.weight);
    const wanted = [sorted[3]!.modId, sorted[0]!.modId];
    for (const distinct of [false, true]) {
      const blocked = (x: string, y: string) =>
        x === y || (distinct && data.mods[y]!.groups.some((g) => data.mods[x]!.groups.includes(g)));
      const probs = [0, 0];
      const W = (ex: string[]) => pool.filter((e) => !ex.some((x) => blocked(x, e.modId))).reduce((s, e) => s + e.weight, 0);
      const W0 = W([]);
      for (const a of pool) {
        const W1 = W([a.modId]);
        for (const b of pool) {
          if (blocked(a.modId, b.modId)) continue;
          const W2 = W([a.modId, b.modId]);
          for (const c of pool) {
            if (blocked(a.modId, c.modId) || blocked(b.modId, c.modId)) continue;
            const p = (a.weight / W0) * (b.weight / W1) * (c.weight / W2);
            const ranks = [a, b, c].map((e) => wanted.indexOf(e.modId)).filter((r) => r >= 0);
            if (ranks.length) probs[Math.min(...ranks)]! += p;
          }
        }
      }
      const r = reveal(data, withU, wanted, { distinctGroups: distinct });
      expect(r.hits[0]!.p).toBeCloseTo(probs[0]!, 10);
      expect(r.hits[1]!.p).toBeCloseTo(probs[1]!, 10);
      // echoes = best of two independent sets
      const e = reveal(data, withU, wanted, { distinctGroups: distinct, echoes: true });
      const c0 = probs[0]!, c1 = probs[0]! + probs[1]!;
      expect(e.hits[0]!.p).toBeCloseTo(1 - (1 - c0) ** 2, 10);
      expect(e.hits[1]!.p).toBeCloseTo((1 - (1 - c1) ** 2) - (1 - (1 - c0) ** 2), 10);
    }
  });

  it("item keys don't depend on field order; Gnawed + lord omen is rejected", () => {
    const a: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: UNREVEALED_PREFIX, desecrated: true, unrevealed: { minLevel: 40, lord: "kurgal" } }] };
    const b: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: UNREVEALED_PREFIX, desecrated: true, unrevealed: { lord: "kurgal", minLevel: 40 } }] };
    expect(itemKey(a)).toBe(itemKey(b));
    expect(() => desecrate(data, { ...rareWith(ring, 2), itemLevel: 60 }, { kind: "collarbone", tier: "gnawed" }, { lord: "kurgal" })).toThrow(/item level 65/);
  });

  it("Mark of the Abyssal Lord is always replaced on its own side", () => {
    const item: Item = { ...rareWith(ring, 2), mods: [...rareWith(ring, 2).mods.filter((m) => data.mods[m.id]!.affix === "prefix").slice(0, 1), { id: "EssenceAbyssSuffix" }] };
    const r = desecrate(data, item, { kind: "collarbone", tier: "preserved" });
    expect(r.outcomes).toHaveLength(1);
    const mods = r.outcomes[0]!.item.mods;
    expect(mods.some((m) => m.id === "EssenceAbyssSuffix")).toBe(false);
    expect(mods.find((m) => m.id === UNREVEALED_SUFFIX)?.unrevealed?.mark).toBe(true);
  });

  it("Whittling ignores the unrevealed placeholder and flags the result", () => {
    const d = desecrate(data, rareWith(ring, 4), { kind: "collarbone", tier: "preserved" }).outcomes[0]!.item;
    const r = whittlingChaos(data, d);
    expect(r.uncertain).toBe(true);
    for (const o of r.outcomes) expect(o.item.mods.some((m) => m.unrevealed)).toBe(true);
  });
});
