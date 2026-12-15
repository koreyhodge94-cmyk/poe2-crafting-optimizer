import { describe, expect, it } from "vitest";
import { BLOODMARK_SUFFIX, FORGEMARK_PREFIX, findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { CraftError, exalt } from "../engine/currency";
import { applyMark, bloodPool, nextTier, reforge, reforgeMarginals, reforgeSample } from "../engine/reforge";
import { fracture, whittlingChaos } from "../engine/omens";
import type { Item } from "../engine/types";

const data = loadGameData();
const ring = findBase(data, "Gold Ring");
const sum = (xs: { p: number }[]) => xs.reduce((s, x) => s + x.p, 0);
const rareWith = (baseId: string, n: number, itemLevel = 82): Item => {
  let it: Item = { baseId, itemLevel, rarity: "rare", mods: [] };
  for (let i = 0; i < n; i++) it = exalt(data, it).outcomes.sort((a, b) => b.p - a.p)[0]!.item;
  return it;
};
const seeded = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

describe("reforging", () => {
  it("Forgemark replaces the chosen mod and reforges into a fractured mod on that side", () => {
    const item = rareWith(ring, 4);
    const prefix = item.mods.find((m) => data.mods[m.id]!.affix === "prefix")!;
    const marked = applyMark(data, item, "Vermilion Gold", prefix.id).item;
    expect(marked.mods.some((m) => m.id === FORGEMARK_PREFIX)).toBe(true);
    expect(marked.mods.some((m) => m.id === prefix.id)).toBe(false);
    const r = reforge(data, marked);
    expect(sum(r.outcomes)).toBeCloseTo(1, 9);
    for (const o of r.outcomes) {
      const fr = o.item.mods.filter((m) => m.fractured);
      expect(fr).toHaveLength(1);
      expect(data.mods[fr[0]!.id]!.affix).toBe("prefix");
      expect(o.item.mods).toHaveLength(4);
    }
  });

  it("Perfect Forgemark only gives level 50+ mods where a type has one", () => {
    const item = rareWith(ring, 4);
    const suffix = item.mods.find((m) => data.mods[m.id]!.affix === "suffix")!;
    const r = reforge(data, applyMark(data, item, "Eternal Gold", suffix.id).item);
    const levels = r.outcomes.map((o) => data.mods[o.item.mods.find((m) => m.fractured)!.id]!.level);
    expect(levels.filter((l) => l >= 50).length).toBeGreaterThan(levels.length / 2);
  });

  it("several marks: exact distribution sums to 1 and sampling works", () => {
    const item = rareWith(ring, 4);
    let marked = item;
    for (const m of item.mods.slice(0, 2)) marked = applyMark(data, marked, "Vermilion Gold", m.id).item;
    const r = reforge(data, marked);
    expect(sum(r.outcomes)).toBeCloseTo(1, 9);
    for (const o of r.outcomes) expect(o.item.mods.filter((m) => m.fractured)).toHaveLength(2);
    const s = reforgeSample(data, marked, seeded(3));
    expect(s.item.mods.filter((m) => m.fractured)).toHaveLength(2);
  });

  it("enforces material rules", () => {
    const item = rareWith(ring, 4);
    const pre = item.mods.find((m) => data.mods[m.id]!.affix === "prefix")!;
    const suf = item.mods.find((m) => data.mods[m.id]!.affix === "suffix")!;
    expect(() => applyMark(data, item, "Crimson Iron", pre.id)).toThrow(CraftError); // weapon material on a ring
    expect(() => applyMark(data, { ...item, itemLevel: 40 }, "Eternal Gold", pre.id)).toThrow(/item level 50/);
    expect(() => applyMark(data, item, "Bloodvial of Rithva", pre.id)).toThrow(/suffix/);
    const b1 = applyMark(data, item, "Bloodvial of Rithva", suf.id).item;
    const suf2 = b1.mods.find((m) => m.id !== BLOODMARK_SUFFIX && data.mods[m.id]!.affix === "suffix");
    if (suf2) expect(() => applyMark(data, b1, "Bloodvial of Rithva", suf2.id)).toThrow(/single Bloodmark/);
    const fractured: Item = { ...item, mods: item.mods.map((m, i) => (i === 0 ? { ...m, fractured: true } : m)) };
    expect(() => applyMark(data, fractured, "Vermilion Gold", item.mods[1]!.id)).toThrow(/Fractured/);
    expect(() => applyMark(data, item, "Crimson Silver", pre.id)).toThrow(/item level 35/);
  });

  it("Bloodvials use their own Bloodforged pool", () => {
    const amulet = findBase(data, "Gold Amulet");
    const item = rareWith(amulet, 4);
    const rithva = bloodPool(data, item, "rithva").map((e) => e.modId);
    const sevira = bloodPool(data, item, "sevira").map((e) => e.modId);
    expect(rithva.length).toBeGreaterThan(0);
    expect(sevira.length).toBeGreaterThan(0);
    for (const id of rithva) expect(data.mods[id]!.tags).toContain("conquerors_maraketh_mod");
    const suf = item.mods.find((m) => data.mods[m.id]!.affix === "suffix")!;
    const r = reforge(data, applyMark(data, item, "Bloodvial of Sevira", suf.id).item);
    expect(r.uncertain).toBe(true);
    for (const o of r.outcomes) expect(sevira).toContain(o.item.mods.find((m) => m.fractured)!.id);
  });

  it("Upgrading Forgemark raises the tier by one and fractures it", () => {
    const item = rareWith(ring, 3, 30);
    const target = item.mods.find((m) => nextTier(data, item, m.id))!;
    const up = nextTier(data, item, target.id)!;
    expect(data.mods[up]!.type).toBe(data.mods[target.id]!.type);
    expect(data.mods[up]!.level).toBeGreaterThan(data.mods[target.id]!.level);
    const r = reforge(data, applyMark(data, item, "Crimson Silver", target.id).item);
    expect(r.outcomes).toHaveLength(1);
    expect(r.outcomes[0]!.item.mods.find((m) => m.id === up)?.fractured).toBe(true);
  });

  it("Greater currency can't be used below its minimum modifier level", () => {
    expect(() => exalt(data, { baseId: ring, itemLevel: 30, rarity: "rare", mods: [] }, { tier: "greater" })).toThrow(/item level 35/);
  });

  it("Whittling and Fracturing ignore mark placeholders", () => {
    const item = rareWith(ring, 5);
    const marked = applyMark(data, item, "Vermilion Gold", item.mods[0]!.id).item;
    const w = whittlingChaos(data, marked);
    expect(w.uncertain).toBe(true);
    for (const o of w.outcomes) expect(o.item.mods.some((m) => m.mark)).toBe(true);
    const f = fracture(data, marked);
    expect(f.uncertain).toBe(true);
    for (const o of f.outcomes) expect(o.item.mods.find((m) => m.fractured)!.mark).toBeUndefined();
  });

  it("Upgrading Forgemark refuses desecrated mods; Bloodvials refuse empty pools", () => {
    const item = rareWith(ring, 3, 30);
    const t = item.mods.find((m) => nextTier(data, item, m.id))!;
    const d: Item = { ...item, mods: item.mods.map((m) => (m === t ? { ...m, desecrated: true } : m)) };
    expect(() => applyMark(data, d, "Crimson Silver", t.id)).toThrow(/Desecrated/);
    const shield = Object.entries(data.bases).find(([, b]) => b.item_class === "TowerShield" && b.release_state === "released")![0];
    const s = rareWith(shield, 4);
    const suf = s.mods.find((m) => data.mods[m.id]!.affix === "suffix");
    if (suf) expect(() => applyMark(data, s, "Bloodvial of Eldra", suf.id)).toThrow(/no Bloodforged/);
    const amulet = findBase(data, "Gold Amulet");
    const low = rareWith(amulet, 4, 60);
    const lowSuf = low.mods.find((m) => data.mods[m.id]!.affix === "suffix")!;
    expect(() => applyMark(data, low, "Bloodvial of Rithva", lowSuf.id)).toThrow(/no Bloodforged/);
  });

  it("three marks: refuses to enumerate quickly, marginals and side scenarios work", () => {
    const item = rareWith(ring, 6);
    let marked = item;
    for (const m of item.mods.slice(0, 3)) marked = applyMark(data, marked, "Vermilion Gold", m.id).item;
    const t0 = Date.now();
    expect(() => reforge(data, marked)).toThrow(/reforgeMarginals/);
    expect(Date.now() - t0).toBeLessThan(1000);
    const mg = reforgeMarginals(data, marked);
    expect(mg).toHaveLength(3);
    for (const x of mg) expect(sum(x.outcomes)).toBeCloseTo(1, 9);
    const one = applyMark(data, item, "Vermilion Gold", item.mods[0]!.id).item;
    const either = reforge(data, one, { markSide: "either" });
    expect(either.uncertain).toBe(true);
    expect(sum(either.outcomes)).toBeCloseTo(1, 9);
  });
});
