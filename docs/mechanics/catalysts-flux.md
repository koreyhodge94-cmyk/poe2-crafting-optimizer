# Catalysts, Fluxes, Artificer's Orb, bench recipes

Code: `engine/catalysts.ts`. Tests: `tests/catalysts.test.ts`. Recipes: `pipeline/bench_poe2db.py` → `data/build/bench_recipes.json`.

## Catalysts

| Rule | Model | Status |
|---|---|---|
| "Adds quality that enhances <type> modifiers on a ring or amulet. Replaces other quality types"; Refined: "on a jewel" | one catalyst type at a time; same type adds, another replaces | Text |
| Bases that say "Catalysts can be applied to this item" (Grasping Mail) | accepted | Data (Craft of Exile base implicits) |
| Quality per catalyst use | caller passes it | **Unknown**; not in the item text |
| Max quality 20 (more with Essence of the Breach) | default cap 20, adjustable | Community |
| Type → crafting tags: Flesh life, Neural mana, Carapace armour/evasion/energy_shield, Adaptive attribute, Reaver attack, Sibilant caster, Skittering speed, Necrotic minion, Xoph fire, Tul cold, Esh lightning, Uul-Netol physical, Chayula chaos | added mod matches if it has one of these crafting tags | Text (item wording) + Data (tag names); exact matching rule Assumed |

## Omen of Catalysing Exaltation

Text: "your next Exalted Orb will consume all Catalyst Quality to increase the chance of the corresponding type of Modifier".

Model: matching mods' weights × `boost(quality)`, then quality is removed. Default boost is 1 + 0.2 × quality up to 20 (×5 at 20%), +0.12 per point above 20. This is the formula Craft of Exile's calculator reportedly uses ([third-party PR citing it](https://github.com/huythinh2507/poe2crafting/pull/6)); I could not find it in CoE's public scripts and GGG hasn't published it. **Always flagged**; pass another function to compare.

## Fluxes

Text: "Transforms a random <A> or <B> Resistance modifier on an item to an equivalent <C> Resistance modifier" (magic or rare). Blazing → Fire, Chilling → Cold, Crackling → Lightning, Void → Chaos.

Model: single-element resistance mods (`FireResistN`, etc.) become the same tier number of the target. Chaos has 6 tiers versus 8, so Void Flux caps at tier 6 (flagged). Fractured mods aren't transformed, and transforms that would duplicate an existing resistance group are skipped. Uniform choice. All Assumed except the text. Hybrid resistance mods are not touched (Assumed).

## Artificer's Orb

"Adds an Augment Socket to a Martial Weapon, wand, staff or Armour." Sockets don't change modifiers, so the crafting engine doesn't model them. The guide can list it as an optional finishing step.

## Bench "X of a Kind" recipes

93 fixed 3-to-1 conversions from poe2db's Reforging Bench page: runes (Lesser → normal → Greater), essences (Lesser → normal → Greater; none to Perfect), Liquid Emotions and waystone tiers. Every one is 3 → 1. The optimizer's shopping list uses whichever is cheaper: buying the item, or buying 3 of the lower one.
