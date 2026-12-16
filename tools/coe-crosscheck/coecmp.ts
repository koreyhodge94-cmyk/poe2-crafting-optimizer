import { loadGameData } from "../../engine/load";
import { findBase } from "../../engine/data";
import { eligibleMods } from "../../engine/pool";
const data = loadGameData();
const base = process.env.BASE || "Gold Ring", ilvl = Number(process.env.ILVL || 82);
const item = { baseId: findBase(data, base), itemLevel: ilvl, rarity: "normal" as const, mods: [] };
const pool = eligibleMods(data, item, { rarity: "magic" });
const g = new Map<string, { affix: string; text: string; tiers: number; w: number; st: Set<string> }>();
for (const e of pool) {
  const m = data.mods[e.modId]!;
  const k = m.affix + "|" + m.groups.join(",") + "|" + (m.text ?? "").replace(/\(?-?\d+(\.\d+)?(--?\d+(\.\d+)?)?\)?/g, "#");
  const r = g.get(k) ?? { affix: m.affix, text: (m.text ?? "").replace(/\(?-?\d+(\.\d+)?(--?\d+(\.\d+)?)?\)?/g, "#").replace(/\n/g, ", "), tiers: 0, w: 0, st: new Set() };
  r.tiers++; r.w += e.weight; r.st.add(e.status); g.set(k, r);
}
console.log(JSON.stringify([...g.values()].map((r) => ({ ...r, st: [...r.st] }))));
