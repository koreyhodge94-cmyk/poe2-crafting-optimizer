import { describe, expect, it } from "vitest";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { CraftError, exalt } from "../engine/currency";
import { architect, enchantPool, hinekoraSuccess, sacrifice, upgradeOptions, vaal, vaalKeepChance, vaalRerollSample } from "../engine/corruption";
import type { Item } from "../engine/types";

const data = loadGameData();
const ring = findBase(data, "Gold Ring");
const boots = findBase(data, "Rawhide Boots");
const sum = (xs: { p: number }[]) => xs.reduce((s, x) => s + x.p, 0);
const rareWith = (baseId: string, n: number, itemLevel = 82): Item => {
  let it: Item = { baseId, itemLevel, rarity: "rare", mods: [] };
  for (let i = 0; i < n; i++) it = exalt(data, it).outcomes.sort((a, b) => b.p - a.p)[0]!.item;
  return it;
};
const seeded = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

describe("corruption", () => {
  it("Vaal Orb on boots: four equal outcomes incl. socket", () => {
    const r = vaal(data, rareWith(boots, 4));
    expect(sum(r.outcomes) + r.reroll).toBeCloseTo(1, 12);
    expect(r.reroll).toBeCloseTo(0.25, 12);
    expect(r.outcomes.some((o) => o.item.vaalBonus === "socket")).toBe(true);
    for (const o of r.outcomes) expect(o.item.corrupted).toBe(true);
    expect(() => vaal(data, { ...rareWith(boots, 2), corrupted: true })).toThrow(CraftError);
  });

  it("enchant pool fits the base", () => {
    const pool = enchantPool(data, rareWith(boots, 2));
    expect(pool.length).toBeGreaterThan(0);
    for (const id of pool) expect(data.enchants![id]!.domain).toBe("item");
  });

  it("keep chance: no targets = 1, all-target item lowest", () => {
    const item = rareWith(ring, 6);
    expect(vaalKeepChance(data, item, [])).toBe(1);
    const all = vaalKeepChance(data, item, item.mods.map((m) => m.id));
    const one = vaalKeepChance(data, item, [item.mods[0]!.id]);
    expect(all).toBeLessThan(one);
    // one target of 6 mods: fixed 2/3 + 1/3 * mean((5/6)^k)
    const s = 5 / 6;
    expect(one).toBeCloseTo(2 / 3 + (1 / 3) * ((s + s * s + s ** 3) / 3), 12);
    const smp = vaalRerollSample(data, item, seeded(9));
    expect(smp.item.corrupted).toBe(true);
    expect(smp.item.mods).toHaveLength(6);
  });

  it("Architect's Orb: 50% destroy, otherwise a second enchant from another group", () => {
    const v = vaal(data, rareWith(boots, 4));
    const enchanted = v.outcomes.find((o) => o.item.enchants?.length)!.item;
    const a = architect(data, enchanted);
    expect(a.destroyed).toBe(0.5);
    expect(sum(a.outcomes)).toBeCloseTo(0.5, 12);
    for (const o of a.outcomes) {
      expect(o.item.twiceCorrupted).toBe(true);
      const [e1, e2] = o.item.enchants!;
      expect(data.enchants![e1!.id]!.groups.some((g) => data.enchants![e2!.id]!.groups.includes(g))).toBe(false);
    }
  });

  it("Orb of Sacrifice swaps the enchant for an upgrade mod and removes a mod", () => {
    const v = vaal(data, rareWith(boots, 4));
    const enchanted = v.outcomes.find((o) => o.item.enchants?.length && upgradeOptions(data, o.item, o.item.enchants[0]!.id).length)!.item;
    const r = sacrifice(data, enchanted, "Kopec's Orb of Sacrifice");
    expect(sum(r.outcomes)).toBeCloseTo(1, 12);
    for (const o of r.outcomes) {
      expect(o.item.mods).toHaveLength(3);
      expect(data.enchants![o.item.enchants![0]!.id]!.upgrade).toBe(true);
      expect(() => sacrifice(data, o.item, "Kopec's Orb of Sacrifice")).toThrow(/left to upgrade/);
    }
    expect(() => sacrifice(data, enchanted, "Kamasa's Orb of Sacrifice")).toThrow(CraftError);
  });

  it("jewels: Vaal refused, Architect's uses jewel enchants and keeps all probability", () => {
    const jewel = findBase(data, "Ruby");
    const j = rareWith(jewel, 3);
    expect(() => vaal(data, j)).toThrow(/jewels/);
    const a = architect(data, { ...j, corrupted: true });
    expect(sum(a.outcomes) + a.destroyed).toBeCloseTo(1, 12);
    for (const o of a.outcomes) expect(data.enchants![o.item.enchants![0]!.id]!.domain).toBe("misc");
    expect(() => architect(data, a.outcomes[0]!.item)).toThrow(/Twice-Corrupted/);
  });

  it("Hinekora's Lock: best of independent foreseen results", () => {
    expect(hinekoraSuccess([0.5, 0.5])).toBeCloseTo(0.75, 12);
    expect(hinekoraSuccess([])).toBe(0);
  });
});
