# Step-by-step guide (web app)

Code: `web/` (page, worker), `engine/guide.ts` (pure guide builder). Tests: `tests/guide.test.ts`.

## Running it
```
npm install
npm run dev        # opens a local page (http://localhost:5173)
npm run build      # static site in dist/ (serve with `npm run preview` or any static server)
```
The page loads `data/build/*.json` (game data, weights, prices) and runs the engine in a Web Worker, so nothing leaves the PC.

## What it shows
1. **Setup:** base (released bases only), item level, price of one base, and the mods wanted. Each mod is a group of tiers of one mod type (normal, desecrated or Bloodforged); the player picks the worst tier they accept. Options: exclude items, Forgemark side scenario, weight sensitivity.
2. **The plan:** average cost, median and 90th-percentile cost, bases used, every unverified rule the plan relies on (grouped by rule, with the steps it affects), the unknown-weight sensitivity (0.2×, 1×, 5×), and the shopping list (average and 90th-percentile count per item, editable prices, recalculate).
3. **Step by step:** the current item, the step to take, its price, the expected cost from there to finish, any caveat, and every possible result with its chance. Clicking a result moves to that item. Undo and restart. "Set my item" describes any item (targets present/fractured/desecrated/blocked by a wrong tier, other mods by side and level, fractured others, desecration); if the plan never reaches that item the optimizer re-solves including it.
4. **All situations:** the 12 most common situations in the order they come up, then the rest (at least 2% of crafts).

"Low"/"level below L" means a modifier level below the lowest level of any accepted tier (Alt in game shows mod levels). The optimizer needs this split for Whittling and for knowing which mods are worth marking.

## How the numbers are made
`buildGuide` follows the plan from a fresh base 10,000 times (seeded `mulberry32`, `engine/rng.ts`) and records cost, bases and currency per finished craft and which situations each craft passes through. The shopping list's average cost adds up to the plan's expected cost (tested within 7%).

An earlier seeded generator (an LCG whose products exceeded 2^53) was biased by about 8%; it also drove the real-engine regression tests before 2026-12-15 15:30 UTC. All Monte Carlo now uses `seededRng`.

## Limits
- Prices are the poe.ninja snapshot from the last data build (date shown in the header); edit them in the shopping list.
- Solving 2 mods takes 10–40 s in a browser; 3–4 high-tier mods can take minutes.
- The plan uses the abstract item model in `docs/mechanics/optimizer.md`; every caveat it relies on is listed on the page.
