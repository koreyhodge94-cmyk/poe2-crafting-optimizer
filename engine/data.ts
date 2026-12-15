import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GameData } from "./types";

const BUILD = join(dirname(fileURLToPath(import.meta.url)), "..", "data", "build");

export function loadGameData(dir = BUILD): GameData {
  const read = (n: string) => JSON.parse(readFileSync(join(dir, `${n}.json`), "utf8"));
  return { mods: read("mods"), bases: read("bases"), weights: read("weights") };
}

export function findBase(data: GameData, name: string): string {
  const hits = Object.entries(data.bases).filter(([, b]) => b.name === name && b.release_state === "released");
  if (hits.length === 0) throw new Error(`No released base named ${name}`);
  return hits[0]![0];
}
