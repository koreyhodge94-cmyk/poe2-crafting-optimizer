import { describe, expect, it } from "vitest";
import { findBase, loadGameData } from "../engine/data";
import { annul, augment, chaos, exalt, transmute, alchemySample, CraftError } from "../engine/currency";
import { eligibleMods } from "../engine/pool";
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

  it("greater exalted orb never adds a mod below level 35", () => {
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] };
    const r = exalt(data, item, { tier: "greater" });
    for (const o of r.outcomes) expect(data.mods[o.item.mods[0]!.id]!.level).toBeGreaterThanOrEqual(35);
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
    const item = { ...alchemySample(data, { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] }, seeded(7)) };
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
