# Optimizer core

Finds the plan with the lowest expected cost, in divines, that takes a fresh base to an item carrying every target.
Code: `engine/optimizer.ts`. Tests: `tests/optimizer.test.ts`.

## Input
- Base, item level, and 1 to 6 **targets**. A target is a list of acceptable mod ids on one side (for example every life tier at or above T3).
- Prices in divines per currency name, from poe.ninja (`pricesFromCurrency`). Anything without a price, or in `excluded`, is not used. A price with under 1 divine of daily volume is flagged as a thin market.

## State model (approximation, stated in every plan)
The item is reduced to: magic or rare; which targets are present and which of those are fractured; which targets are **blocked** by a mod of their own group that isn't accepted (e.g. a T1 life roll when T7+ is wanted); and how many other ("filler") mods are on each side, fractured or not. A fractured blocker makes the item dead (only restart is left). The goal is reached only on a rare item.
Transition odds come from the real engine pool (`eligibleMods`) for a representative item: the highest-level accepted mod per present target, the highest-level blocker per blocked target, plus filler placeholders.
Shortcuts, all listed in `plan.notes`:
- Fillers have no mod groups, so a filler never blocks another filler. In the game it does, which makes targets slightly more likely. The model therefore **overestimates cost** a little (see the regression numbers below).
- If a target's accepted mods differ in mod group or added tags (e.g. plain and hybrid life), the odds after it rolls use one of them; the plan says so.
- Two targets in the same mod group are rejected (they can't both be on an item).

## Actions compared
| Stage | Actions | Source status |
|---|---|---|
| Start | Orb of Alchemy (4 random adds), Orb of Transmutation (normal/Greater/Perfect) | engine rules (reviewed) |
| Magic | Augmentation (all tiers), Regal (all tiers), upgrade-kind essences for a target, restart | engine rules; essence kind read from game text |
| Rare | Exalted (all tiers) ± Sinistral/Dextral Exaltation ± Greater Exaltation; Chaos (all tiers) ± Sinistral/Dextral Erasure; Annulment ± Sinistral/Dextral Annulment; replace-kind essences; Fracturing Orb (4+ mods, none fractured); restart | engine rules (reviewed); Greater Exaltation combined with a side omen putting both adds on that side is **unverified** |
Greater/Perfect floors use `MIN_LEVEL` and the per-type rule in `applyLevelFloor`. Currency with a floor above the item level is not offered.
Essences with more than one possible mod for the class, and Essence of the Breach, are skipped for now.

## Not yet compared
Whittling omens (need mod levels in the state), desecration, reforging, corruption, catalysts, Crystallisation omens. Each is modelled in the engine; adding them here is the next step.

## Solver
Value iteration (Gauss-Seidel) on the reachable state graph: V(goal)=0, V(s)=min(restart, min over actions of cost + Σ p·V(next)). Restart costs `basePrice` (required) plus the value of starting over. Iteration runs until the relative change is under 1e-12; `plan.converged` and a note report if it stops early. No reachable plan gives `expectedCost = Infinity`.
`plan.uncertain` / `plan.reasons` come only from steps the plan can reach: steps whose pool uses weights that aren't `measured`, and unverified rules (Greater Exaltation with a side omen, a second add without room, replace-essence removal, Alchemy as 4 adds).
`shoppingList` follows the plan by Monte Carlo and returns the average count of each currency per finished item, with `Base` counting fresh bases bought. Unfinished runs are reported, not averaged.
Thin market: fewer than 10 units traded per day on poe.ninja (heuristic).

## Checks in tests
- Every outcome probability of an Exalted Orb step equals the engine's exact result on the matching concrete item; all steps' probabilities sum to 1.
- A low tier of a wanted mod blocks it (review finding).
- The shopping list's cost is within 10% of the expected cost.
- **Real-engine regression:** the plan is followed with the actual engine functions on concrete Gold Ring items (600 runs each). Results on 2026-12-15 data:

| Goal | Plan says | Real engine | Ratio |
|---|---|---|---|
| any life + any fire res | 0.800 div | 0.714 div | 0.89 |
| life ≥ level 46 + fire ≥ 46 | 2.586 div | 2.609 div | 1.01 |
| any life + fire ≥ 24, essences on | 0.220 div | 0.204 div | 0.93 |

The test fails if the ratio leaves 0.8–1.2, if the engine refuses a step, or if a state appears that the plan doesn't know.

## Review
Independent review on 2026-12-15 found: low tiers treated as harmless (fixed with blockers), silent non-convergence (fixed), `uncertain` always true and blind to unverified rules (fixed), bases missing from the shopping list (fixed), free bases by default (basePrice now required), the doc overstating the tests (fixed, real-engine regression added), and the thin-market heuristic (now units/day).
