# Basic currency

Code: `engine/currency.ts`. Tests: `tests/currency.test.ts`.

| Currency | Behaviour implemented | Status |
|---|---|---|
| Orb of Transmutation | normal -> magic with 1 random mod | Text |
| Orb of Augmentation | adds 1 random mod to a magic item with a free slot | Text |
| Regal Orb | magic -> rare, keeps mods, adds 1 | Text |
| Orb of Alchemy | normal/magic -> rare with exactly 4 random mods, old mods lost | Text (sampled, not enumerated). Prefix/suffix split: Assumed (sequential weighted draws) |
| Exalted Orb | adds 1 random mod to a rare with fewer than 6 | Text |
| Chaos Orb | removes 1 random mod, then adds 1 random mod | Text. Removal assumed uniform among non-fractured mods; the removed mod is assumed able to roll again |
| Orb of Annulment | removes 1 random mod | Text. Assumed uniform among non-fractured mods |
| Greater / Perfect | minimum modifier level: Transmutation and Augmentation 44 / 70, Regal, Exalted, Chaos 35 / 50 | Community (poe2db for Aug, Regal, Exalted; others by pattern) |
| Floor exception | per mod type: tiers at or above the floor; if a type has none eligible, its highest eligible tier stays ("...except if a specific modifier type would be excluded entirely") | Text (tooltip, quoted on the official forum) |
| Corrupted items | none of these orbs can be used | Assumed (standard) |
| Sinistral / Dextral omens | restrict the added (Exaltation, Coronation) or removed (Erasure, Annulment) mod to prefix or suffix | Text |

Not implemented yet: Divine, Fracturing, Essences, Alloys, other omens, desecration, reforging, corruption, Hinekora's Lock.

Open questions:
- Is Chaos/Annulment removal uniform, or weighted?
- Can Chaos Orb re-add the exact mod it removed?
- Can Chaos/Annulment remove unrevealed desecrated mods?
- Omen of Whittling tie-break when several mods share the lowest level.
