// Pure game-data assembly (works in the browser). The Node file loader is engine/load.ts.
import type { GameData } from "./types";

export const UNREVEALED_PREFIX = "DesecratedUnrevealedPrefix";
export const UNREVEALED_SUFFIX = "DesecratedUnrevealedSuffix";

export const FORGEMARK_PREFIX = "ForgemarkPrefix";
export const FORGEMARK_SUFFIX = "ForgemarkSuffix";
export const BLOODMARK_SUFFIX = "BloodmarkSuffix";

export interface RawGameData { mods: GameData["mods"]; bases: GameData["bases"]; weights: GameData["weights"]; enchants?: GameData["enchants"] }

export function buildGameData(raw: RawGameData): GameData {
  const mods = { ...raw.mods };
  // Placeholders for an Unrevealed Desecrated modifier. Domain "unrevealed" is never rolled by other currency.
  // Level 0 is a placeholder; how Omen of Whittling treats unrevealed mods is unverified.
  for (const affix of ["prefix", "suffix"] as const) {
    mods[affix === "prefix" ? UNREVEALED_PREFIX : UNREVEALED_SUFFIX] = {
      name: "Unrevealed", affix, domain: "unrevealed", text: `Unrevealed Desecrated ${affix}`, type: "Unrevealed",
      groups: [], level: 0, stats: [], spawn: [], tags: [], crafting_tags: [], adds_tags: [], since_0_4: "unchanged",
    };
  }
  // Placeholders for Forgemarks and Bloodmarks (the mark sits in the slot of the mod it replaced; side kept: assumed).
  for (const [id, affix, kind] of [[FORGEMARK_PREFIX, "prefix", "Forgemark"], [FORGEMARK_SUFFIX, "suffix", "Forgemark"], [BLOODMARK_SUFFIX, "suffix", "Bloodmark"]] as const) {
    mods[id] = {
      name: kind, affix, domain: "mark", text: `${kind} (${affix})`, type: kind,
      groups: [], level: 0, stats: [], spawn: [], tags: [], crafting_tags: [], adds_tags: [], since_0_4: "new",
    };
  }
  return { mods, bases: raw.bases, weights: raw.weights, ...(raw.enchants ? { enchants: raw.enchants } : {}) };
}

export function findBase(data: GameData, name: string): string {
  const hits = Object.entries(data.bases).filter(([, b]) => b.name === name && b.release_state === "released");
  if (hits.length === 0) throw new Error(`No released base named ${name}`);
  return hits[0]![0];
}
