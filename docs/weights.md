# Spawn weights: where they come from and how far to trust them

The PoE2 client ships every affix with a placeholder spawn weight of 0 (cannot roll) or 1 (can roll). Real weights are server-side.

The only large dataset is the Prohibited Library Discord's (Krakenbul) recombinator measurements, published by Craft of Exile and poe2db (same numbers, not independent). Craft of Exile's changelog records a weight refresh on 2025-12-20 (patch 0.4); it also holds real weights for about 157 mods that only exist since 0.5, so some later updates happened without a changelog entry. The exact measurement date of any single weight is unknown. The Recombinator was disabled in 0.5.0, so that method can no longer be repeated. Bases that can't be recombined (charms, jewels, tablets, waystones) were estimated from trade listings, which bias toward valuable mods.

Status per (mod, base):
- `measured`: community weight exists, and the mod's values, level, spawn list (order included), mod groups, mod tags, domain and affix type are identical in 0.4.0.4.3 and the current patch.
- `measured_changed`: community weight exists but the mod changed since 0.4; the weight may be stale.
- `estimated`: the base can't be recombined (jewels, charms, tablets, waystones), so the community weight came from trade listings.
- `unknown`: community data has only the placeholder 1, or no entry.
- `conflict`: the game says the mod can roll on the base but the community weight is 0, or two community entries map to the same game mod with different weights.

Important: client weights are placeholders, so a weight GGG changed on the server is invisible to this check. `measured` means "measured by the community, and the client data for this mod is unchanged since 0.4".

Pool rule for the optimizer: a probability is only as good as the whole pool. If any mod that can roll on the item is `unknown`, the total weight is unknown, so every probability on that item must be shown as a range, never as an exact number.

Craft of Exile mod groups: 1 = Base (random rolls), 10 = Desecrated, 13 = Essence (granted, not rolled; excluded from matching).

Known gaps (1.0.0.4): all mods on swords, axes, daggers, flails and claws; all desecrated mods; tablets and waystones; every mod new since 0.4.

Ways to close the gaps: logged crafting outcomes (every orb use is a sample), trade-listing analysis with bias correction, snapping estimates to GGG's usual round values (1000, 800, 750, 500, 250, ...).
