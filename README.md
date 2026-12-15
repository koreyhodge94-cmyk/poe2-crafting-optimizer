# PoE2 crafting optimizer

Goal: enter an item base and the modifiers you want; get the cheapest, highest-chance way to craft it in Path of Exile 2 (current patch), as an easy step-by-step guide with a shopping list.

Accuracy rules for this project:
- Game rules come from the game's own client data, pinned to an exact patch (`data/sources.lock.json`).
- Every spawn weight carries a status: `measured`, `measured_changed`, `unknown` or `conflict` (see `docs/weights.md`). The optimizer must never present an `unknown` weight as a fact.
- Every crafting mechanic gets a written spec with sources in `docs/mechanics/` and its own tests, and is independently reviewed.

## Status
- Data pipeline (1.0.0.4 game data, community weights, poe.ninja prices).
- Engine: every 1.0 crafting mechanic (currency, essences, omens, desecration, reforging, corruption, catalysts, fluxes), each with a spec in `docs/mechanics/` and an independent review.
- Optimizer (`docs/mechanics/optimizer.md`): cheapest expected-cost plan comparing currency, omens, essences, fracturing, desecration, Whittling and reforging; checked against the real engine.
- Guide web app (`docs/guide.md`): `npm run dev`.

```
python3 pipeline/sources.py   # download pinned sources into data/raw/
python3 pipeline/build.py     # build data/build/*.json and the coverage report
python3 pipeline/essences_poe2db.py  # essence table from poe2db (fails if any row doesn't match a game mod exactly)
npm test                      # engine tests (the optimizer suite takes ~10 minutes)
npm run dev                   # the guide web app
```

## Sources
- Game data: community RePoE export of the PoE2 client (github.com/repoe-fork/poe2), pinned commit.
- Spawn weights: Prohibited Library / Krakenbul recombinator data as published by Craft of Exile (poe2db shows the same data). Last refreshed for patch 0.4 (Dec 2025).
