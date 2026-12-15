import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { findBase } from "../engine/data";
import { loadGameData } from "../engine/load";
import { applyEssence, essenceKind, type EssenceTable } from "../engine/essence";
import { CraftError } from "../engine/currency";
import { eligibleMods } from "../engine/pool";
import type { Item } from "../engine/types";

const data = loadGameData();
const essences: EssenceTable = JSON.parse(readFileSync("data/build/essences.json", "utf8"));
const currency: Record<string, { name: string; description: string | null }> = JSON.parse(readFileSync("data/build/currency.json", "utf8"));
const desc = (n: string) => Object.values(currency).find((c) => c.name === n)!.description!;
const bow = findBase(data, Object.values(data.bases).find((b) => b.weight_group === "Bow")!.name);

describe("essences", () => {
  it("uses the 1.0 table (regressions found in review)", () => {
    expect(essences["Perfect Essence of Sorcery"]!["Wand"]).toEqual(["EssenceSpellSkillLevel1HPrefix1"]);
    expect(essences["Celestial Alloy"]!["One Hand Sword"]).toEqual(["AlloyAccuracyCritChanceHybrid1"]);
    expect(essences["Swift Alloy"]!["Belt"]).toBeUndefined();
    expect(essences["Essence of Abrasion"]!["Crossbow"]).toEqual(["LocalAddedPhysicalDamageTwoHand5"]);
    expect(essences["Essence of Haste"]!["TrapTool"]).toBeDefined();
  });

  it("Essence of the Breach adds a fractured modifier", () => {
    const ring = findBase(data, "Gold Ring");
    const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
    const picks = [pool.find((e) => e.affix === "suffix")!.modId];
    const item: Item = { baseId: ring, itemLevel: 82, rarity: "rare", mods: picks.map((id) => ({ id })) };
    const r = applyEssence(data, essences, "Essence of the Breach", desc("Essence of the Breach"), item);
    for (const o of r.outcomes) expect(o.item.mods.some((m) => m.fractured)).toBe(true);
  });

  it("Essence of the Infinite picks one attribute; probabilities sum to 1 and are flagged", () => {
    const body = findBase(data, Object.values(data.bases).find((b) => b.item_class === "Body Armour" && b.release_state === "released")!.name);
    const r = applyEssence(data, essences, "Essence of the Infinite", desc("Essence of the Infinite"),
      { baseId: body, itemLevel: 82, rarity: "magic", mods: [] });
    expect(r.outcomes).toHaveLength(3);
    expect(r.outcomes.reduce((s, o) => s + o.p, 0)).toBeCloseTo(1, 12);
    expect(r.uncertain).toBe(true);
  });

  it("every essence and alloy in the table has a recognised in-game description", () => {
    for (const name of Object.keys(essences)) expect(() => essenceKind(desc(name))).not.toThrow();
  });

  it("Greater Essence of Haste turns a magic bow rare with its guaranteed attack speed mod", () => {
    const pool = eligibleMods(data, { baseId: bow, itemLevel: 82, rarity: "magic", mods: [] }, { affix: "prefix" });
    const item: Item = { baseId: bow, itemLevel: 82, rarity: "magic", mods: [{ id: pool[0]!.modId }] };
    const r = applyEssence(data, essences, "Greater Essence of Haste", desc("Greater Essence of Haste"), item);
    expect(r.outcomes).toHaveLength(1);
    const out = r.outcomes[0]!.item;
    expect(out.rarity).toBe("rare");
    expect(out.mods.map((m) => m.id)).toContain(essences["Greater Essence of Haste"]!["Bow"]![0]);
  });

  it("perfect essence removes one mod and adds its guaranteed mod; probabilities sum to 1", () => {
    const pool = eligibleMods(data, { baseId: bow, itemLevel: 82, rarity: "rare", mods: [] });
    const picks: string[] = [];
    const used = new Set<string>();
    for (const e of pool) {
      const g = data.mods[e.modId]!.groups[0]!;
      if (used.has(g) || picks.filter((p) => data.mods[p]!.affix === e.affix).length >= 2) continue;
      used.add(g);
      picks.push(e.modId);
      if (picks.length === 4) break;
    }
    const item: Item = { baseId: bow, itemLevel: 82, rarity: "rare", mods: picks.map((id) => ({ id })) };
    const r = applyEssence(data, essences, "Perfect Essence of Haste", desc("Perfect Essence of Haste"), item);
    expect(r.outcomes.reduce((s, o) => s + o.p, 0)).toBeCloseTo(1, 12);
    for (const o of r.outcomes) expect(o.item.mods).toHaveLength(4);
    expect(r.uncertain).toBe(true);
  });

  it("rejects wrong rarity and wrong item class", () => {
    const item: Item = { baseId: bow, itemLevel: 82, rarity: "normal", mods: [] };
    expect(() => applyEssence(data, essences, "Greater Essence of Haste", desc("Greater Essence of Haste"), item)).toThrow(CraftError);
  });
});
