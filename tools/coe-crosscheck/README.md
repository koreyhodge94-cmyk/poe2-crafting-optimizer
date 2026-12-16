# Craft of Exile cross-check

Compares, mod type by mod type, the tiers and total weight our engine allows on a base at an item level
with what the Craft of Exile calculator (www.craftofexile.com, PoE2 1.0.0) shows for the same base group.

    node coe.cjs "Boots" "Boots (DEX)" 82 coe.txt          # scrape CoE (needs playwright)
    BASE="Dragonscale Boots" ILVL=82 node coecmp.mjs > ours.json   # build coecmp.ts with esbuild first
    python3 coecmp.py ours.json coe.txt

Result 2026-12-16: 0 differences on Gold Ring 82, Dragonscale Boots 82, Warlock Leggings 60, Utzaal Cuirass 82,
Sacramental Robe 82, Fanatic Bow 82, Twisted Wand 82, Champion Helm 75, Ruination Maul 82 (215 mod types).
Note: CoE and our weights come from the same community dataset, so this checks our pool filtering
(item level, tags, tiers, weight lookup), not the weights themselves. Desecrated mods (weight 1 = unknown) are skipped.
