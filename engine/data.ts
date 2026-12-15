import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GameData } from "./types";

export const UNREVEALED_PREFIX = "DesecratedUnrevealedPrefix";
export const UNREVEALED_SUFFIX = "DesecratedUnrevealedSuffix";

const BUILD = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "build");

export function loadGameData(dir = BUILD): GameData {
  const read = (n: string) => JSON.parse(readFileSync(join(dir, `${n}.json`), "utf8"));
  const mods = read("mods");
  // Placeholders for an Unrevealed Desecrated modifier. Domain "unrevealed" is never rolled by other currency.
  // Level 0 is a placeholder; how Omen of Whittling treats unrevealed mods is unverified.
  for (const affix of ["prefix", "suffix"] as const) {
    mods[affix === "prefix" ? UNREVEALED_PREFIX : UNREVEALED_SUFFIX] = {
      name: "Unrevealed", affix, domain: "unrevealed", text: `Unrevealed Desecrated ${affix}`, type: "Unrevealed",
      groups: [], level: 0, stats: [], spawn: [], tags: [], crafting_tags: [], adds_tags: [], since_0_4: "unchanged",
    };
  }
  return { mods, bases: read("bases"), weights: read("weights") };
}

export function findBase(data: GameData, name: string): string {
  const hits = Object.entries(data.bases).filter(([, b]) => b.name === name && b.release_state === "released");
  if (hits.length === 0) throw new Error(`No released base named ${name}`);
  return hits[0]![0];
}
