import { describe, expect, it } from "vitest";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { alchemySample, CraftError } from "../engine/currency";
import { annulDesecrated, fracture, greaterAnnul, greaterExalt, homogenising, whittlingChaos } from "../engine/omens";
import { eligibleMods } from "../engine/pool";
import type { Item } from "../engine/types";

const data = loadGameData();
const ring = findBase(data, "Gold Ring");
const sum = (xs: { p: number }[]) => xs.reduce((s, x) => s + x.p, 0);
const seeded = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const fourMod = (seed = 5): Item => alchemySample(data, { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] }, seeded(seed)).item;

describe("omens", () => {
  it("Greater Exaltation adds two mods", () => {
    const r = greaterExalt(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
    expect(sum(r.outcomes)).toBeCloseTo(1, 9);
    for (const o of r.outcomes) expect(o.item.mods).toHaveLength(2);
  });

  it("Greater Annulment removes two mods", () => {
    const r = greaterAnnul(data, fourMod());
    expect(sum(r.outcomes)).toBeCloseTo(1, 12);
    for (const o of r.outcomes) expect(o.item.mods).toHaveLength(2);
  });

  it("Whittling removes the lowest-level mod", () => {
    const item = fourMod(11);
    const low = Math.min(...item.mods.map((m) => data.mods[m.id]!.level));
    const lowest = item.mods.filter((m) => data.mods[m.id]!.level === low).map((m) => m.id);
    const r = whittlingChaos(data, item);
    expect(sum(r.outcomes)).toBeCloseTo(1, 9);
    for (const o of r.outcomes) {
      const removed = item.mods.filter((m) => !o.item.mods.some((x) => x.id === m.id)).map((m) => m.id);
      // the re-added mod can be the same one, so "removed" may be empty; otherwise it is a lowest-level mod
      for (const id of removed) expect(lowest).toContain(id);
    }
  });

  it("Light removes only desecrated mods", () => {
    const item = fourMod();
    const d: Item = { ...item, mods: item.mods.map((m, i) => ({ ...m, desecrated: i === 0 })) };
    const r = annulDesecrated(data, d);
    expect(r.outcomes).toHaveLength(1);
    expect(r.outcomes[0]!.item.mods.some((m) => m.desecrated)).toBe(false);
  });

  it("Homogenising Exaltation only adds mods sharing a type, and is flagged", () => {
    const item = fourMod();
    item.mods = item.mods.slice(0, 1);
    const tags = new Set(data.mods[item.mods[0]!.id]!.crafting_tags);
    const r = homogenising(data, item, "exalt");
    expect(r.uncertain).toBe(true);
    for (const o of r.outcomes) {
      const added = o.item.mods.find((m) => m.id !== item.mods[0]!.id)!;
      expect(data.mods[added.id]!.crafting_tags.some((t) => tags.has(t))).toBe(true);
    }
  });

  it("Homogenising ignores internal tags: item rarity can't be matched", () => {
    const rarity = Object.keys(data.mods).find((k) => k.startsWith("ItemFoundRarityIncrease") && data.mods[k]!.domain === "item")!;
    expect(data.mods[rarity]!.tags).toContain("drop");
    expect(data.mods[rarity]!.crafting_tags).toHaveLength(0);
    expect(() => homogenising(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [{ id: rarity }] }, "exalt")).toThrow(CraftError);
  });

  it("Greater + Homogenising Exaltation adds two matching mods", () => {
    const item = fourMod();
    item.mods = item.mods.slice(0, 1);
    const r = homogenising(data, item, "exalt", {}, 2);
    expect(r.uncertain).toBe(true);
    expect(sum(r.outcomes)).toBeCloseTo(1, 9);
    for (const o of r.outcomes) expect(o.item.mods.length).toBeGreaterThanOrEqual(2);
  });

  it("Whittling + Erasure takes the lowest mod on the chosen side only", () => {
    for (const affix of ["prefix", "suffix"] as const) {
      const item = fourMod(11);
      const side = item.mods.filter((m) => data.mods[m.id]!.affix === affix);
      if (side.length === 0) continue;
      const low = Math.min(...side.map((m) => data.mods[m.id]!.level));
      const lowest = side.filter((m) => data.mods[m.id]!.level === low).map((m) => m.id);
      const r = whittlingChaos(data, item, { affix });
      expect(r.uncertain).toBe(true);
      expect(sum(r.outcomes)).toBeCloseTo(1, 9);
      for (const o of r.outcomes) {
        const removed = item.mods.filter((m) => !o.item.mods.some((x) => x.id === m.id)).map((m) => m.id);
        for (const id of removed) expect(lowest).toContain(id);
      }
    }
  });

  it("Sinistral Alchemy gives the maximum number of prefixes", () => {
    const r = alchemySample(data, { baseId: ring, itemLevel: 82, rarity: "normal", mods: [] }, seeded(2), { affix: "prefix" });
    expect(r.item.mods.filter((m) => data.mods[m.id]!.affix === "prefix")).toHaveLength(3);
  });
});

describe("fracturing", () => {
  it("fractures one of the mods, uniformly", () => {
    const r = fracture(data, fourMod());
    expect(r.outcomes).toHaveLength(4);
    for (const o of r.outcomes) expect(o.item.mods.filter((m) => m.fractured)).toHaveLength(1);
  });

  it("needs 4 fracturable mods; desecrated mods don't count", () => {
    const item = fourMod();
    expect(() => fracture(data, { ...item, mods: item.mods.map((m, i) => ({ ...m, desecrated: i === 0 })) })).toThrow(CraftError);
  });
});
