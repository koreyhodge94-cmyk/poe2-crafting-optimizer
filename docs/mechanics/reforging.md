# Reforging (Forgemarks, Bloodmarks, Upgrading Forgemarks)

New in 1.0 (Conquerors of Wraeclast). Code: `engine/reforge.ts`. Tests: `tests/reforge.test.ts`.

Status labels: **Text** = in-game wording (item text or the game's keyword text as shown on poe2db), **Data** = the 1.0.0.4 export, **Community** = guides, **Assumed** = our choice.

## Keyword text (poe2db Keywords page)

> Forgemarks are unfinished modifiers which can be revealed by Reforging the item in the Reforging Bench, transforming them into new Fractured Modifiers from the pool of Modifiers that could normally appear on the item. There is no limit to the number of Forgemarks an item can have, but you cannot Forgemark an item that already has a Fractured Modifier. Greater Forgemarks transform into Fractured Modifiers with a Minimum Modifier Level of 35. Perfect Forgemarks transform into Fractured Modifiers with a Minimum Modifier Level of 50.

> Bloodmarks behave identically to Forgemarks, but transform into exclusive Bloodforged Modifiers when the item is Reforged. An item may only have a single Bloodmark.

> Upgrading Forgemarks are type of Forgemark that do not roll a new modifier when Reforging the item, but instead upgrades the tier of the Forgemarked modifiers by 1 level. They are only available in Acts 1 and 2, and cannot be used on items higher than item level 35.

> Minimum Modifier Level: Added random Modifiers are at least this level or higher, except if a specific Modifier type would be excluded entirely from being able to roll. Currency with a Minimum Modifier Level cannot be used on items with an item level below the Minimum Modifier Level.

The last rule also applies to Greater/Perfect orbs and Ancient bones, which the engine now enforces.

## Materials (item text)

| Slot | Forgemark | Greater (35) | Perfect (50) | Upgrading | Bloodvial |
|---|---|---|---|---|---|
| Weapon or Quiver | Crimson Iron | Sanguine Iron | Sovereign Iron | Crimson Copper | Komaki ("on a Weapon") |
| Armour or Belt | Scarlet Hide | Incurable Hide | Undying Hide | Crimson Leather | Eldra ("on an Armour Item") |
| Amulet or Ring | Vermilion Gold | Auric Gold | Eternal Gold | Crimson Silver | Rithva (Amulet or Ring), Sevira (Amulet or Belt) |
| Jewel | Raw Bloodstone | — | — | — | — |

"Weapon" includes wands, staves and sceptres (Assumed; the Komaki pool has wand, staff and sceptre mods, Data).

## Rules

| Rule | Model | Status |
|---|---|---|
| Mark replaces "a modifier of your choice" | deterministic; placeholder in that slot | Text |
| The mark keeps the replaced mod's side when reforged | reforged mod drawn from that side only | Assumed (flagged in docs; not stated anywhere) |
| Rare items only; not corrupted | enforced | Community ("on a Rare item") + Assumed |
| No marking once any mod is fractured (Fracturing Orb, Essence of the Breach, an earlier reforge) | enforced | Text |
| Reforge result | each mark → a Fractured mod from the normal pool, same weights, mod groups respected, Greater/Perfect floor per type | Text + Community ("don't change the weights, they only remove the low tiers", conquestcapped) |
| Several marks | resolved one after another; exact distribution (`reforge`), or `reforgeSample` for many marks | Assumed order-independence |
| Unmarked mods | unchanged, not fractured | Text (only marks transform) |
| Bloodmark | suffix only, one per item; pool = conquerors-domain suffixes with the vial's tag: Komaki `conquerors_karui_mod`, Eldra `conquerors_ezomyte_mod`, Rithva `conquerors_maraketh_mod`, Sevira `conquerors_vampire_mod` | Text + Data (vial metadata names ConquerorsReforgeKarui/Ezomyte/Maraketh/VampireJewellery match the tags). All are level 65, so items below 65 have an empty pool. **Weights unknown** (flagged) |
| Upgrading Forgemark | the mod stays; at the bench it becomes the next tier of the same mod type, fractured; item level 35 or lower | Text + Community ("goes up one tier and becomes fractured"). Next tier ignores item level (Assumed) |
| Marking a desecrated mod | allowed, flagged | Unverified |
| Marking an unrevealed desecrated mod | refused | Unverified |

## Open questions

1. Does a mark keep its side?
2. Bloodforged weights.
3. Whether an upgrade can exceed the item's level.
4. Whether marks interact with omens (none are known to).
