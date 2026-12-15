# Mod pool: which modifiers can roll

Code: `engine/pool.ts`. Status of each rule: **Data** = read from the 1.0.0.4 client export; **Text** = in-game item text; **Community** = guides/wikis; **Assumed** = standard Path of Exile behaviour not yet confirmed for PoE2 1.0.

| Rule | Status |
|---|---|
| Magic items: at most 1 prefix and 1 suffix ("Magic items can have up to two random modifiers") | Text |
| Rare items: at most 3 prefixes and 3 suffixes ("up to six random modifiers"); the 3/3 split | Text / Assumed split |
| A mod can roll only if its required level <= item level | Data |
| Spawn rule: walk the mod's spawn list in order; the first tag the item has decides (0 = blocked) | Data (format) / Assumed (order rule, same as PoE1) |
| Item tags = base tags + tags added by mods already on the item (e.g. elemental wand prefixes block other elements) | Data |
| No two mods from the same mod group | Assumed |
| Random rolls come from domain `item` (jewels: `misc`, flasks/charms: `flask`, tablets: `tablet`) | Data |
| Chance of a mod = its weight / total weight of every eligible mod (prefixes and suffixes together) | Community |

Open questions to verify in game:
- Jewel affix limits (PoE2 jewels may cap at fewer than 6 mods).
- Whether any item class has different prefix/suffix limits.
