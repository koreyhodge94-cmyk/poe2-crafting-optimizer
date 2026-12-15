# Catalysts, Fluxes, Artificer's Orb, bench recipes

Code: `engine/catalysts.ts`. Tests: `tests/catalysts.test.ts`. Recipes: `pipeline/bench_poe2db.py` → `data/build/bench_recipes.json`.

## Catalysts

| Rule | Model | Status |
|---|---|---|
| "Adds quality that enhances <type> modifiers on a ring or amulet. Replaces other quality types"; Refined: "on a jewel" | one catalyst type at a time; same type adds, another replaces | Text |
| Bases that say "Catalysts can be applied to this item" (Grasping Mail) | accepted | Data (Craft of Exile base implicits) |
| Quality per catalyst use | caller passes it | **Unknown**; not in the item text. Third parties say it falls with item level |
| Max quality | 20 + base "+X% to Maximum Quality" implicit (Breach Ring +20, Refined Breach Ring +25) + mods like Essence of the Breach's fractured +20%, hard cap 50 | Data + 1.0 patch notes (poe2k mirror: "hard cap on item quality is now 50%"; Essence of the Breach "+20% to Maximum Quality as a Fractured Modifier") |
| Quality also raises matching mods' values (+20% at 20%) | not modelled (the engine works at tier level) | Community (timesaver; Craft of Exile's value parser) |
| Type → crafting tags: Flesh life, Neural mana, Carapace armour/evasion/energy_shield, Adaptive attribute, Reaver attack, Sibilant caster, Skittering speed, Necrotic minion, Xoph fire, Tul cold, Esh lightning, Uul-Netol physical, Chayula chaos | added mod matches if it has one of these crafting tags | Text (item wording) + Data (tag names); exact matching rule Assumed |

## Omen of Catalysing Exaltation

Text: "your next Exalted Orb will consume all Catalyst Quality to increase the chance of the corresponding type of Modifier".

Model: matching mods' weights × `boost(quality)`, then all quality is removed (even if the added mod doesn't match: "consume all"). **The boost size has no known source.** GGG hasn't published it, no community test was found, and Craft of Exile doesn't model this omen (a review of its scripts found its catalyst code is the PoE1-style 1 + q/100 applied to every orb, and its omen list has no Catalysing entry). So there is no default: the caller picks a scenario from `CATALYST_BOOST_SCENARIOS` (`low` = ×1.2 at 20%, `high` = ×5 at 20%, from an unsourced third-party formula) and the guide shows both. Single-mod Exalted Orbs only; Greater Exaltation together with this omen is refused (unverified). Always flagged.

## Fluxes

Text: "Transforms a random <A> or <B> Resistance modifier on an item to an equivalent <C> Resistance modifier" (magic or rare). Blazing → Fire, Chilling → Cold, Crackling → Lightning, Void → Chaos.

1.0 patch notes (poe2k mirror): Fluxes "now transform a single random modifier" (before 1.0 they changed all of them; some guides are stale).

Model: a source is any single-stat resistance mod of the "from" elements, on any base (including hand wraps). "Equivalent" isn't defined anywhere, so the target is the mod of the new element that can roll on this base at or below the item level, with the closest mod level. Fire and chaos tiers have different level breakpoints, so "same tier number" could give a mod above the item level. Fractured mods aren't transformed, and a transform that would duplicate an existing mod group is skipped. Uniform choice among sources. Hybrid resistance mods are not touched. Everything beyond the text is Assumed; every result is flagged.

## Artificer's Orb

"Adds an Augment Socket to a Martial Weapon, wand, staff or Armour." Sockets don't change modifiers, so the crafting engine doesn't model them. The guide can list it as an optional finishing step.

## Not crafting items

Coalesced Essence (new in 1.0) is in the data with no description or directions, so it's not modelled.

## Bench "X of a Kind" recipes

93 fixed 3-to-1 conversions from poe2db's Reforging Bench page: runes (Lesser → normal → Greater), essences (Lesser → normal → Greater; none to Perfect), Liquid Emotions and waystone tiers. Every one is 3 → 1. The optimizer's shopping list uses whichever is cheaper: buying the item, or buying 3 of the lower one.
