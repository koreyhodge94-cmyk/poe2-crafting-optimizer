# Spawn weights: where they come from and how far to trust them

The PoE2 client ships every affix with a placeholder spawn weight of 0 (cannot roll) or 1 (can roll). Real weights are server-side.

The only large dataset is the Prohibited Library Discord's (Krakenbul) recombinator measurements, published by Craft of Exile and poe2db (same numbers, not independent). Craft of Exile's changelog shows the weights were last refreshed 2025-12-20 (patch 0.4). The Recombinator was disabled in 0.5.0, so that method can no longer be repeated. Bases that can't be recombined (charms, jewels, tablets, waystones) were estimated from trade listings, which bias toward valuable mods.

Status per (mod, base):
- `measured`: community weight exists, and the mod's values, level, spawn tags and affix type are identical in 0.4.0.4.3 and the current patch.
- `measured_changed`: community weight exists but the mod changed since 0.4; the weight may be stale.
- `unknown`: community data has only the placeholder 1, or no entry.
- `conflict`: the game says the mod can roll on the base but the community weight is 0.

Known gaps (1.0.0.4): all mods on swords, axes, daggers, flails and claws; all desecrated mods; tablets and waystones; every mod new since 0.4.

Ways to close the gaps: logged crafting outcomes (every orb use is a sample), trade-listing analysis with bias correction, snapping estimates to GGG's usual round values (1000, 800, 750, 500, 250, ...).
