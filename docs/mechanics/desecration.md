# Desecration

Code: `engine/desecration.ts`; Light annulment is in `engine/omens.ts`. Tests: `tests/desecration.test.ts`.

Status labels: **Text** is in-game wording (item text or the game's keyword text, as shown on poe2db), **Data** comes from the 1.0.0.4 export, **Community** comes from guides or forum posts, and **Assumed** means we chose it.

## Desecrating (bones)

| Rule | Model | Status |
|---|---|---|
| Jawbone: "Desecrates a Rare Weapon or Quiver" | weapon-tagged classes, plus Wand, Staff and Sceptre, plus Quiver | Text; caster weapons are included because lord mods exist for wands and staves (Data) |
| Rib: "Rare Armour" | bases tagged `armour` (body, helmet, gloves, boots, shields, bucklers, foci) | Text + Data |
| Collarbone: "Rare Amulet, Ring or Belt" | Amulet, Ring, Belt | Text |
| Cranium: "Rare Jewel" | Jewel. *Unstable Desecration* (an increasing chance to destroy some jewels each time) is not modelled | Text |
| Vertebrae (Waystones) | not modelled; out of scope | — |
| Gnawed: "Maximum Item Level: 64" | item level 64 or lower | Text |
| Ancient: "Minimum Modifier Level: 40" | revealed options use the per-type floor; item level below 40 is rejected | Text: the Minimum Modifier Level keyword says "Added random Modifiers are at least this level or higher, except if a specific Modifier type would be excluded entirely" and "cannot be used on items with an item level below the Minimum Modifier Level". That it applies to reveal options is Assumed |
| "Desecrating an item adds an Unrevealed Desecrated modifier. If modifiers are full then a random modifier is also removed." | placeholder mod `DesecratedUnrevealedPrefix/Suffix` that takes a slot | Text |
| Both sides open: either side | 50/50 | Community (mobalytics); the split is Assumed (flagged) |
| Full: random removal, the desecrated mod takes the removed mod's side | uniform over non-fractured mods | Community; uniformity Assumed (flagged) |
| "Items with Desecrated Modifiers cannot be Desecrated again." | blocked while any desecrated mod is present | Text |
| Corrupted items | blocked | Assumed (standard rule) |
| Omen of Sinistral/Dextral Necromancy: "will add only prefix/suffix modifiers" | forces the side; if that side is full, a random mod on that side is removed | Text; full-side behaviour Assumed (flagged) |
| Omens of the Liege/Blackblooded/Sovereign: "next Weapon or Jewellery Desecration attempt will guarantee a random Amanamu/Kurgal/Ulaman modifier" | weapons and jewellery only (quivers excluded by the text, unverified). **All three options come from that lord** (`lordGuarantee: "one"` is kept as an alternative scenario). Rejected below item level 65, since every lord mod is level 65 | Text + Community: poe2db notes "Reveal desecrated modifiers may include base modifiers. Unless you use Omen to guarantee named modifiers", and a forum report of Sovereign + Dextral giving three Ulaman options ([thread 3854927](https://www.pathofexile.com/forum/view-thread/3854927)) |
| Which lord a mod belongs to | from the mod's name ("Amanamu's", "of Ulaman"), not its tags | Data: about 50 lord mods (swords, daggers, traps, one talisman suffix) have missing or mismatched lord tags. Whether the game's omen uses names or tags is unverified |
| Mark of the Abyssal Lord (Essence of the Abyss): "Desecrating an item with the Mark of the Abyssal Lord modifier always removes that modifier, replacing it with an Unrevealed Desecrated modifier of a higher tier." | replaced on its own side, always | Text (keyword). What "higher tier" means for the options is unknown (flagged) |
| Altered Collarbone: "with a chance for otherworldly modifiers" | reveal pool adds the 36 `breach_desecration` mods (Genesis Tree mods), jewellery only | Text + Data; their chance is unknown |
| Omen of Putrefaction: replaces all mods with "up to 6 Unrevealed modifiers" and corrupts | not modelled (the number of mods is unknown) | — |

## Revealing (Well of Souls)

| Rule | Model | Status |
|---|---|---|
| Three options, choose one | 3 options drawn by weight without replacement; exact probabilities (brute-force checked) | Community (all guides agree); drawing without replacement is Assumed. `distinctGroups` is a scenario where options never share a mod group (unverified either way) |
| Pool: the item's usual mods for that side, plus Abyss Lord mods | `eligibleMods` for that side (item level, mod groups, tags) plus desecrated-domain mods that spawn on the base | Community ("the same as the usual modifiers", mobalytics) + Data |
| Weights | normal mods use the same community weights as other currency; desecrated mods have **no known weights** (default placeholder) | Results always flagged uncertain |
| Omen of Abyssal Echoes: "you can reroll the options once" | you keep access to the first set, so the reroll is free: best of two independent sets | Text + Community ("you can still pick one of the first set": mobalytics, conquestcapped). Whether a lord guarantee also applies to the second set is unverified (assumed yes) |
| Revealed mod stays desecrated | yes, `desecrated: true` | Text (it is a Desecrated modifier) |

`reveal()` returns the chance of ending up with each wanted mod (taking the first in the player's preference order that is offered) and the chance of a miss.

## Interactions

- Omen of Light: "your next Orb of Annulment will remove only Desecrated modifiers". It removes revealed or unrevealed desecrated mods (`annulDesecrated`).
- Desecrated mods can't be fractured and don't count toward the Fracturing Orb's 4 (Text).
- Plain Chaos/Annulment can remove a desecrated mod (Community, poe2craft). Whether they can remove an **unrevealed** one is unverified. The engine currently allows it.
- How Omen of Whittling treats an unrevealed mod is unknown. The engine leaves it out of the lowest-level comparison and flags the result.
- After Light removes the desecrated mod, the item can be desecrated again (Text: only items that *have* one are blocked; conquestcapped 1.0 guide agrees).
- Sceptres have no lord mods ("Sceptres do not have exclusive desecrated modifiers", poe2db); their reveal pool is normal mods only.
- Jewels: the 27 "Lightless" prefixes and 3 attribute suffixes roll on regular jewels; radius mods only on Time-Lost jewels (poe2db; matches the data).

## Open questions

1. Side split when both sides are open.
2. Option weights for desecrated (lord) mods. No public data.
3. Whether the lord omen guarantees one option or all three (community evidence says all three).
4. The chance of otherworldly options from the Altered Collarbone.
5. Whether reveal options can share a mod group.
