# Essences and Alloys

Code: `engine/essence.ts`. Data: `data/build/essences.json`, built by `pipeline/essences_poe2db.py` from poe2db's per-essence pages (generated from the game's essence table). Every row (item class, full mod text with values, prefix/suffix, level) is matched to exactly one 1.0.0.4 game mod or the build fails: 95 essences/alloys, 0 unmatched rows. Tests: `tests/essence.test.ts`.

History: the first version used Craft of Exile's essence table. Independent review (2026-12-15) found it out of date for 1.0: about 25 essences gave the wrong mod (Sorcery, Seeking, Enhancement, crossbow tiers, Celestial/Transcendent/Swift Alloy) and traps were missing. Replaced.

| Rule | Status |
|---|---|
| Which kind an item is, read from its in-game text: "Upgrades a Magic item to a Rare item, adding a guaranteed modifier" (Lesser, normal, Greater) or "Removes a random modifier and augments a Rare item with a new guaranteed modifier" (Perfect, Hysteria/Delirium/Horror/Insanity/Abyss/Breach, all Alloys) | Text |
| The guaranteed mod depends on the item class (e.g. Greater Essence of Haste -> a specific attack speed tier on bows) | poe2db (game table), exact-matched to game mods |
| Essence of the Breach adds a Fractured Crafted mod | Text |
| Essence of the Infinite gives Str, Dex or Int; Essence of the Abyss gives its Mark as a prefix or suffix | poe2db. Which one you get: assumed equally likely among those that fit (unverified, flagged) |
| Corrupted essences (Hysteria, Delirium, Horror, Insanity) do not corrupt the item | Text (plain replace wording) |
| Upgrade kind: magic item becomes rare, keeps its mods, gains the guaranteed mod | Text |
| Replace kind: one random mod removed, guaranteed mod added | Text |
| Crystallisation omens: the removed mod is a prefix (Sinistral) or suffix (Dextral) | Text |

Assumptions to verify (results using the replace kind are flagged uncertain until confirmed):
- Removal is uniform among non-fractured mods, and only removals that make room for the guaranteed mod (same side, no clashing mod group) can happen.
- An upgrade essence cannot be used when the item already has a mod of the same group.
- Whether the item must meet the guaranteed mod's level requirement.
- Whether essence mods count as "crafted" and block other crafted mods.
