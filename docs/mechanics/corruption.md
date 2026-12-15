# Corruption and Hinekora's Lock

Code: `engine/corruption.ts`. Tests: `tests/corruption.test.ts`. Corruption enchantments come from the game export (`data/build/enchants.json`): 119 `generation_type: corrupted` mods (108 item domain, 11 jewel enchants in the misc domain), plus the 190 `CorruptionUpgrade*` mods that Orbs of Sacrifice produce (poe2db lists them as "Corrupted Upgrade Mods").

Status labels: **Text** = in-game wording, **Data** = 1.0.0.4 export, **Community** = guides, **Assumed** = our choice.

Corruption is a last step: "Corrupted items cannot be modified again" (Vaal Orb directions). The optimizer offers the Vaal Orb as a last gamble on an unfinished rare item (only its "affixes randomised" outcome can complete the goal; every miss is lost), see `docs/mechanics/optimizer.md`. Corrupting a finished item for an enchant or socket is a separate choice after the craft.

## Vaal Orb

Text: "Modifies an item unpredictably and Corrupts it."

| Rule | Model | Status |
|---|---|---|
| Outcomes on magic/rare equipment: nothing; add a corruption enchantment; 1-3 affixes randomised (Chaos-style); special outcome | equally likely (1/4 each) | Community (maxroll: "all equally likely"; timesaver ~25% each). Not official; flagged |
| Special: +1 socket ignoring the limit (helmet, gloves, boots, body, shields, focus, martial weapons); quality up to 23% (wand, staff) | `vaalBonus` | Community (maxroll, early access era) |
| Classes with no special outcome (rings, amulets, belts, quivers, sceptres) | the other three outcomes split 1/3 each | Assumed (flagged) |
| Enchant weights | uniform over eligible enchants (game data has 1/0 placeholders only) | Assumed (flagged) |
| Reroll branch | k ~ U{1,2,3} Chaos-style steps; `vaalKeepChance` gives P(chosen mods survive) as a slight lower bound; `vaalRerollSample` for states | Community + Assumed |
| Jewels (special: "Add or Remove an affix, ignoring normal limits", maxroll), waystones, gems, uniques | refused / not modelled | — |
| Magic items | outcomes listed; `vaalKeepChance` and reroll sampling refused | — |

## Architect's Orb

Text: "Modifies a Corrupted Equipment or Jewel item unpredictably or destroys it." Model: 50% destroyed, 50% a second corruption enchantment from a different mod group, and the item becomes Twice-Corrupted, so it can't be used again (Community: timesaver 0.5.4, "The chance of each outcome is 50%", it "will never randomize affixes"). Jewels use jewel enchants. No official odds.

## Orbs of Sacrifice

Text: "Upgrades a Corruption Enchantment on a Rare <slot> and removes a random Modifier". Slots: Kopec = Armour, Yugul = Jewel, Kamasa = Amulet/Ring/Belt, Yaomac = Weapon or Quiver. Model: the enchant is replaced by an upgrade mod, and one uniformly random non-fractured mod is removed. Upgrade candidates are the `CorruptionUpgrade*` mods that share a mod group with the enchant and can appear on the base, chosen uniformly. The data has no explicit link, and 63 upgrades share no group with any enchant, so this mapping is Assumed. Each enchant can be upgraded once (community: "one per enchant"). Uniform removal, fractured safety and which of two enchants is upgraded are Assumed (flagged).

## Not modelled

Vaal Infusers (quality above 20% with a chance to corrupt), Vaal Cultivation Orb (Vaal uniques), Vaal Siphoner (kill-threshold mod siphon on corrupted jewellery), Crystallised Corruption (gems), Ancient Infuser (tablets). Omen of Corruption: per poe2source's omen guide it hasn't been obtainable since 0.5.0, and it's absent from poe.ninja's 1.0 exchange.

## Hinekora's Lock

Text: "Allows an item to foresee the result of the next Currency item used on it. Modifying the item in any way removes the ability to foresee."

Model (`hinekoraSuccess`): hovering previews each currency's result for free, and an omen changes the preview, so currency+omen combinations are separate candidates (Community: timesaver Hinekora guide; [forum 3827535](https://www.pathofexile.com/forum/view-thread/3827535)). Using any currency consumes the foresight. Success = 1 − Π(1 − p_i), which assumes independent previews. That is an **upper bound**: currencies that may share a roll (the same orb at different tiers) should count as one candidate. No source covers essences or bones.
