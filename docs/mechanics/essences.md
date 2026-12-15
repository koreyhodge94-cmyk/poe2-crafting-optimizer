# Essences and Alloys

Code: `engine/essence.ts`. Data: `data/build/essences.json` (built from Craft of Exile's essence table; every mod id is checked against the 1.0.0.4 game data: 95 essences/alloys, 0 unresolved ids). Tests: `tests/essence.test.ts`.

| Rule | Status |
|---|---|
| Which kind an item is, read from its in-game text: "Upgrades a Magic item to a Rare item, adding a guaranteed modifier" (Lesser, normal, Greater) or "Removes a random modifier and augments a Rare item with a new guaranteed modifier" (Perfect, Hysteria/Delirium/Horror/Insanity/Abyss/Breach, all Alloys) | Text |
| The guaranteed mod depends on the item class (e.g. Greater Essence of Haste -> a specific attack speed tier on bows) | Community table (Craft of Exile), ids verified against game data |
| Upgrade kind: magic item becomes rare, keeps its mods, gains the guaranteed mod | Text |
| Replace kind: one random mod removed, guaranteed mod added | Text |
| Crystallisation omens: the removed mod is a prefix (Sinistral) or suffix (Dextral) | Text |

Assumptions to verify (results using the replace kind are flagged uncertain until confirmed):
- Removal is uniform among non-fractured mods, and only removals that make room for the guaranteed mod (same side, no clashing mod group) can happen.
- An upgrade essence cannot be used when the item already has a mod of the same group.
- Whether the item must meet the guaranteed mod's level requirement.
- Whether essence mods count as "crafted" and block other crafted mods.
