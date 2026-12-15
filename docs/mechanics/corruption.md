# Corruption and Hinekora's Lock

Code: `engine/corruption.ts`. Tests: `tests/corruption.test.ts`. Corruption enchantments come from the game export (`data/build/enchants.json`, 119 `generation_type: corrupted` mods, all tier 1).

Status labels: **Text** = in-game wording, **Data** = 1.0.0.4 export, **Community** = guides, **Assumed** = our choice.

Corruption is a last step: "Corrupted items cannot be modified again" (Vaal Orb directions). The optimizer should offer it only as an optional gamble after the target item is finished, with the chance of keeping the item intact.

## Vaal Orb

Text: "Modifies an item unpredictably and Corrupts it."

| Rule | Model | Status |
|---|---|---|
| Outcomes on magic/rare equipment: nothing; add a corruption enchantment; 1-3 affixes randomised (Chaos-style); special outcome | equally likely (1/4 each) | Community (maxroll: "all equally likely"; timesaver ~25% each). Not official; flagged |
| Special: +1 socket ignoring the limit (helmet, gloves, boots, body, shields, focus, martial weapons); quality up to 23% (wand, staff) | `vaalBonus` | Community (maxroll, early access era) |
| Classes with no special outcome (rings, amulets, belts, quivers, sceptres) | the other three outcomes split 1/3 each | Assumed (flagged) |
| Enchant weights | uniform over eligible enchants (game data has 1/0 placeholders only) | Assumed (flagged) |
| Reroll branch | k ~ U{1,2,3} Chaos-style steps; `vaalKeepChance` gives P(chosen mods survive) as a slight lower bound; `vaalRerollSample` for states | Community + Assumed |
| Jewels, waystones, gems, uniques | not modelled | — |

## Architect's Orb

Text: "Modifies a Corrupted Equipment or Jewel item unpredictably or destroys it." Model: 50% destroyed, 50% a second corruption enchantment from a different mod group (Community: timesaver). Limit of two enchants assumed.

## Orbs of Sacrifice

Text: "Upgrades a Corruption Enchantment on a Rare <slot> and removes a random Modifier". Slots: Kopec = Armour, Yugul = Jewel, Kamasa = Amulet/Ring/Belt, Yaomac = Weapon or Quiver. Model: enchant tier +1, one uniformly random non-fractured mod removed. Values of higher enchant tiers aren't in the data. Uniform removal and fractured safety are Assumed. With two enchants, which is upgraded is unknown (uniform, flagged).

## Not modelled

Vaal Infusers (quality above 20% with a chance to corrupt), Vaal Cultivation Orb (Vaal uniques), Vaal Siphoner (kill-threshold mod siphon on corrupted jewellery), Crystallised Corruption (gems), Ancient Infuser (tablets). Omen of Corruption can't be obtained in 1.0.

## Hinekora's Lock

Text: "Allows an item to foresee the result of the next Currency item used on it. Modifying the item in any way removes the ability to foresee."

Model (`hinekoraSuccess`): with the lock you see one fixed result per currency type you could use and apply one that is good, so success = 1 − Π(1 − p_i) over the currencies you're willing to try. Assumed: foreseen results are independent across currency types, and looking without using keeps the lock. Both unverified.
