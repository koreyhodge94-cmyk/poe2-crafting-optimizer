// Node-only loader for data/build/*.json (tests, scripts). The browser app fetches the same files.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildGameData } from "./data";
import type { GameData } from "./types";

export const BUILD = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "build");

export function loadGameData(dir = BUILD): GameData {
  const read = (n: string) => JSON.parse(readFileSync(join(dir, `${n}.json`), "utf8"));
  return buildGameData({ mods: read("mods"), bases: read("bases"), weights: read("weights"), enchants: read("enchants") });
}
