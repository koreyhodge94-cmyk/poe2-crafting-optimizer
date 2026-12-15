import { describe, expect, it } from "vitest";
import { findBase, loadGameData, UNREVEALED_PREFIX, UNREVEALED_SUFFIX } from "../engine/data";
import { CraftError, exalt } from "../engine/currency";
import { desecrate, reveal, revealPool } from "../engine/desecration";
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

  it("lord omen guarantees one option from that lord", () => {
    const amulet = findBase(data, "Gold Amulet");
    const withU: Item = { baseId: amulet, itemLevel: 82, rarity: "rare", mods: [{ id: UNREVEALED_PREFIX, desecrated: true, unrevealed: { lord: "amanamu" } }] };
    const { lordPool } = revealPool(data, withU);
    expect(lordPool.length).toBeGreaterThan(0);
    const r = reveal(data, withU, lordPool.map((e) => e.modId));
    expect(r.miss).toBeCloseTo(0, 12);
  });
});
