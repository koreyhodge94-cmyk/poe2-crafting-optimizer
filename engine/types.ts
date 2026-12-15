// Core data types. Field names mirror data/build/*.json produced by pipeline/build.py.

export type Affix = "prefix" | "suffix";
export type Rarity = "normal" | "magic" | "rare";

export interface StatRange { id: string; min: number; max: number }

export interface ModDef {
  name: string;
  affix: Affix;
  domain: string;
  text: string | null;
  type: string;              // mod type: tiers of one modifier share it (used by the Greater/Perfect floor)
  groups: string[];
  level: number;
  stats: StatRange[];
  spawn: [string, number][]; // ordered: first tag the item has decides
  tags: string[];            // all mod tags, including internal ones (e.g. "drop", "has_attack_mod")
  crafting_tags: string[];   // only the tags the game shows and uses for crafting (tag_details used_in_crafting)
  adds_tags: string[];       // tags this mod adds to the item (can block other mods)
  since_0_4: "new" | "changed" | "unchanged";
}

export interface BaseDef {
  name: string;
  item_class: string;
  tags: string[];
  drop_level: number | null;
  release_state: string;
  weight_group: string | null; // community weight table to use for this base
  affix_limit_delta: { prefix: number; suffix: number }; // from implicits like Penumbra Ring (+2 prefix / -2 suffix)
  max_quality_bonus?: number; // "+X% to Maximum Quality" implicits (Breach Ring +20, Refined Breach Ring +25)
}

export type WeightStatus = "measured" | "measured_changed" | "estimated" | "unknown" | "conflict" | "scenario";
export interface WeightEntry { weight: number | null; status: WeightStatus }

export interface EnchantDef {
  text: string | null;
  type: string;
  groups: string[];
  level: number;
  stats: StatRange[];
  spawn: [string, number][];
  domain: string;
  tags: string[];
  upgrade?: boolean; // an Orb of Sacrifice result ("Corrupted Upgrade Mods")
}

export interface GameData {
  enchants?: Record<string, EnchantDef>; // corruption enchantments
  mods: Record<string, ModDef>;
  bases: Record<string, BaseDef>;
  weights: Record<string, Record<string, WeightEntry>>; // modId -> weight group -> entry
}

export interface ItemMod {
  id: string;
  fractured?: boolean;
  desecrated?: boolean;
  /** Set on an Unrevealed Desecrated modifier (id DesecratedUnrevealedPrefix/Suffix): what the reveal draws from. */
  unrevealed?: UnrevealedInfo;
  /** Set on a Forgemark / Bloodmark placeholder (id Forgemark/Bloodmark + side), or on a mod carrying an Upgrading Forgemark. */
  mark?: MarkInfo;
}

export type Bloodvial = "komaki" | "eldra" | "rithva" | "sevira";
export interface MarkInfo {
  kind: "forgemark" | "bloodmark" | "upgrading";
  minLevel?: number;   // Greater 35, Perfect 50 (keyword text); Bloodmarks: the Bloodforged pool
  vial?: Bloodvial;
}

export type BoneTier = "gnawed" | "preserved" | "ancient";
export type AbyssLord = "amanamu" | "kurgal" | "ulaman";
export interface UnrevealedInfo {
  minLevel?: number;   // Ancient bones: "Minimum Modifier Level: 40"
  lord?: AbyssLord;    // Omen of the Liege / Blackblooded / Sovereign
  breach?: boolean;    // Altered Collarbone: "chance for otherworldly modifiers"
  mark?: boolean;      // replaced a Mark of the Abyssal Lord ("of a higher tier"; effect on options unknown)
}

export interface Item {
  baseId: string;
  itemLevel: number;
  rarity: Rarity;
  mods: ItemMod[];
  corrupted?: boolean;
  /** Corruption enchantments; they are not prefixes or suffixes. An Orb of Sacrifice swaps one for an upgrade mod. */
  enchants?: { id: string }[];
  /** Set by an Architect's Orb ("Twice-Corrupted"): it can't be used again. */
  twiceCorrupted?: boolean;
  /** Catalyst quality on jewellery / jewels: one type at a time ("Replaces other quality types"). */
  catalyst?: { name: string; quality: number };
  /** Extra sockets or quality from a Vaal Orb's special outcome. */
  vaalBonus?: "socket" | "quality";
}

/** A weight actually used in a calculation, with where it came from. */
export interface UsedWeight { modId: string; weight: number; status: WeightStatus | "missing" }

export interface Outcome { item: Item; p: number }

/** Result of applying an action: the full distribution of next states, plus which weights it relied on. */
export interface ActionResult {
  outcomes: Outcome[];
  weightsUsed: UsedWeight[];
  /** True when any weight in a pool that mattered was not measured: probabilities are not exact. */
  uncertain: boolean;
}
