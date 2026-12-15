import { describe, expect, it } from "vitest";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { annul, augment, chaos, exalt, transmute, alchemySample, CraftError, itemKey } from "../engine/currency";
import { affixLimits, eligibleMods } from "../engine/pool";
import type { Item } from "../engine/types";

const data = loadGameData();
const sum = (xs: { p: number }[]) => xs.reduce((s, x) => s + x.p, 0);
const ring = findBase(data, "Gold Ring");

function seeded(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

describe("mod pool", () => {
  it("only offers mods allowed on the base and at or below item level", () => {
    const item: Item = { baseId: ring, itemLevel: 40, rarity: "normal", mods: [] };
    const pool = eligibleMods(data, item, { rarity: "magic" });
    expect(pool.length).toBeGreaterThan(10);
    for (const e of pool) expect(data.mods[e.modId]!.level).toBeLessThanOrEqual(40);
    for (const e of pool) expect(data.mods[e.modId]!.domain).toBe("item");
  });

  it("never offers a second mod from a group already on the item", () => {
    const life = Object.keys(data.mods).find((k) => data.mods[k]!.groups.includes("IncreasedLife") && data.mods[k]!.level === 1)!;
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "magic", mods: [{ id: life }] };
    const pool = eligibleMods(data, item);
    expect(pool.some((e) => data.mods[e.modId]!.groups.includes("IncreasedLife"))).toBe(false);
  });

  it("applies tags added by existing mods (e.g. an element-specific wand prefix blocks the other elements)", () => {
    const generic = findBase(data, "Attuned Wand");
    const empty: Item = { baseId: generic, itemLevel: 82, rarity: "rare", mods: [] };
    const before = eligibleMods(data, empty);
    const blocker = before.find((e) => data.mods[e.modId]!.adds_tags.length > 0);
    expect(blocker, "a rollable wand mod that adds tags").toBeDefined();
    const added = new Set(data.mods[blocker!.modId]!.adds_tags);
    const after = eligibleMods(data, { ...empty, mods: [{ id: blocker!.modId }] });
    const blocked = before.filter((e) => data.mods[e.modId]!.spawn.some(([t, w]) => added.has(t) && w === 0));
    expect(blocked.length).toBeGreaterThan(0);
    for (const b of blocked) expect(after.some((a) => a.modId === b.modId)).toBe(false);
  });
});

describe("basic currency", () => {
  it("transmute gives a magic item with one mod; probabilities sum to 1", () => {
    const r = transmute(data, { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] });
    expect(sum(r.outcomes)).toBeCloseTo(1, 10);
    for (const o of r.outcomes) {
      expect(o.item.rarity).toBe("magic");
      expect(o.item.mods).toHaveLength(1);
    }
  });

  it("probability equals weight / total weight of the pool", () => {
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] };
    const r = transmute(data, item);
    const total = r.weightsUsed.reduce((s, w) => s + w.weight, 0);
    const first = r.weightsUsed[0]!;
    const o = r.outcomes.find((x) => x.item.mods[0]!.id === first.modId)!;
    expect(o.p).toBeCloseTo(first.weight / total, 12);
  });

  it("greater exalted orb: each mod type rolls at level 35+, or only its highest eligible tier if none reach 35", () => {
    for (const ilvl of [82, 40]) {
      const item: Item = { baseId: ring, itemLevel: ilvl, rarity: "rare", mods: [] };
      const plain = eligibleMods(data, item);
      const r = exalt(data, item, { tier: "greater" });
      const got = new Set(r.outcomes.map((o) => o.item.mods[0]!.id));
      const types = new Set(plain.map((e) => data.mods[e.modId]!.type));
      for (const t of types) {
        const tiers = plain.filter((e) => data.mods[e.modId]!.type === t).map((e) => e.modId);
        const above = tiers.filter((id) => data.mods[id]!.level >= 35);
        const expected = above.length ? above : tiers.filter((id) => data.mods[id]!.level === Math.max(...tiers.map((x) => data.mods[x]!.level)));
        expect(tiers.filter((id) => got.has(id)).sort()).toEqual([...expected].sort());
      }
    }
  });

  it("uses per-base affix limits (Penumbra Ring: 5 prefixes, 1 suffix)", () => {
    const pen = findBase(data, "Penumbra Ring");
    expect(affixLimits(data, { baseId: pen, itemLevel: 82, rarity: "rare", mods: [] })).toEqual({ prefix: 5, suffix: 1 });
    const jewel = Object.entries(data.bases).find(([, b]) => b.item_class === "Jewel" && b.release_state === "released")![0];
    expect(affixLimits(data, { baseId: jewel, itemLevel: 82, rarity: "rare", mods: [] })).toEqual({ prefix: 2, suffix: 2 });
  });

  it("refuses corrupted items", () => {
    expect(() => exalt(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [], corrupted: true })).toThrow(CraftError);
  });

  it("merges outcomes that are the same item", () => {
    const item = alchemySample(data, { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] }, seeded(3)).item;
    const r = chaos(data, item);
    const keys = r.outcomes.map((o) => itemKey(o.item));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("sinistral exaltation adds only prefixes", () => {
    const r = exalt(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] }, { affix: "prefix" });
    for (const o of r.outcomes) expect(data.mods[o.item.mods[0]!.id]!.affix).toBe("prefix");
  });

  it("annulment never removes a fractured mod", () => {
    const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
    const mods = pool.slice(0, 3).map((e, i) => ({ id: e.modId, fractured: i === 0 }));
    const r = annul(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods });
    expect(sum(r.outcomes)).toBeCloseTo(1, 12);
    for (const o of r.outcomes) expect(o.item.mods.some((m) => m.fractured)).toBe(true);
  });

  it("chaos keeps the mod count and probabilities sum to 1", () => {
    const item = alchemySample(data, { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] }, seeded(7)).item;
    expect(item.mods).toHaveLength(4);
    const r = chaos(data, item);
    expect(sum(r.outcomes)).toBeCloseTo(1, 10);
    for (const o of r.outcomes) expect(o.item.mods).toHaveLength(4);
  });

  it("rejects illegal uses", () => {
    expect(() => augment(data, { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] })).toThrow(CraftError);
  });

  it("flags results that depend on unmeasured weights", () => {
    const sword = findBase(data, Object.values(data.bases).find((b) => b.item_class === "One Hand Sword" && b.weight_group)!.name);
    const r = transmute(data, { baseId: sword, itemLevel: 82, rarity: "normal", mods: [] });
    expect(r.uncertain).toBe(true);
  });
});
