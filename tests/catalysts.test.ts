import { describe, expect, it } from "vitest";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { CraftError, exalt } from "../engine/currency";
import { applyCatalyst, CATALYST_BOOST_SCENARIOS, catalysingExalt, flux, maxQuality } from "../engine/catalysts";
import type { Item } from "../engine/types";

const data = loadGameData();
const ring = findBase(data, "Gold Ring");
const sum = (xs: { p: number }[]) => xs.reduce((s, x) => s + x.p, 0);

describe("catalysts and fluxes", () => {
  it("catalyst quality: same type adds, other type replaces, capped", () => {
    let it: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] };
    it = applyCatalyst(data, it, "Flesh Catalyst", 5, 3);
    expect(it.catalyst).toEqual({ name: "Flesh Catalyst", quality: 15 });
    it = applyCatalyst(data, it, "Flesh Catalyst", 5, 3);
    expect(it.catalyst!.quality).toBe(20);
    it = applyCatalyst(data, it, "Xoph's Catalyst", 2);
    expect(it.catalyst).toEqual({ name: "Xoph's Catalyst", quality: 2 });
    expect(() => applyCatalyst(data, it, "Refined Flesh Catalyst", 1)).toThrow(CraftError);
  });

  it("Catalysing Exaltation boosts matching mods and consumes quality", () => {
    const base: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] };
    const plain = exalt(data, base);
    const lifeP = (os: { item: Item; p: number }[]) =>
      sum(os.filter((o) => data.mods[o.item.mods[0]!.id]!.crafting_tags.includes("life")));
    const cat = catalysingExalt(data, applyCatalyst(data, base, "Flesh Catalyst", 20), CATALYST_BOOST_SCENARIOS.high!);
    expect(sum(cat.outcomes)).toBeCloseTo(1, 9);
    expect(lifeP(cat.outcomes)).toBeGreaterThan(lifeP(plain.outcomes));
    expect(cat.uncertain).toBe(true);
    for (const o of cat.outcomes) expect(o.item.catalyst).toBeUndefined();
    // with x5 boost: odds ratio life:other goes up exactly 5x
    const a = lifeP(plain.outcomes), b = lifeP(cat.outcomes);
    expect((b / (1 - b)) / (a / (1 - a))).toBeCloseTo(5, 6);
  });

  it("Flux transforms a resistance to the equivalent tier", () => {
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: "FireResist7" }, { id: "LightningResist3" }] };
    const r = flux(data, item, "Chilling Flux");
    expect(sum(r.outcomes)).toBeCloseTo(1, 12);
    expect(r.outcomes).toHaveLength(2);
    expect(r.outcomes.some((o) => o.item.mods.some((m) => m.id === "ColdResist7"))).toBe(true);
    const v = flux(data, { ...item, mods: [{ id: "FireResist8" }] }, "Void Flux");
    expect(v.outcomes[0]!.item.mods[0]!.id).toBe("ChaosResist6");
    expect(v.uncertain).toBe(true);
    // item level is respected: ChaosResist6 is level 81
    const low = flux(data, { ...item, itemLevel: 75, mods: [{ id: "FireResist7" }] }, "Void Flux");
    expect(data.mods[low.outcomes[0]!.item.mods[0]!.id]!.level).toBeLessThanOrEqual(75);
    expect(() => flux(data, { ...item, mods: [{ id: "ColdResist2" }] }, "Chilling Flux")).toThrow(CraftError);
  });

  it("quality cap includes Breach Ring and Essence of the Breach, max 50", () => {
    expect(maxQuality(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] })).toBe(20);
    const breach = findBase(data, "Breach Ring");
    expect(maxQuality(data, { baseId: breach, itemLevel: 82, rarity: "rare", mods: [] })).toBe(40);
    expect(maxQuality(data, { baseId: breach, itemLevel: 82, rarity: "rare", mods: [{ id: "EssenceBreach", fractured: true }] })).toBe(50);
  });
});
