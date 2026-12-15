# Optimizer core

Finds the plan with the lowest expected cost, in divines, that takes a fresh base to an item carrying every target.
Code: `engine/optimizer.ts`. Tests: `tests/optimizer.test.ts`.

## Input
- Base, item level, and 1 to 6 **targets**. A target is a list of acceptable mod ids on one side (for example every life tier at or above T3).
- Prices in divines per currency name, from poe.ninja (`pricesFromCurrency`). Anything without a price, or in `excluded`, is not used. A price with under 1 divine of daily volume is flagged as a thin market.

## State model (approximation, stated in every plan)
The item is reduced to: magic or rare, which targets are present, which of them are fractured, and how many non-target ("filler") mods are on each side, fractured or not.
Transition odds come from the real engine pool (`eligibleMods`) for a representative item: the highest-level acceptable mod per present target plus filler placeholders.
Fillers have no mod groups, so a filler never blocks a later roll. In the real game it can block its own group, which slightly changes odds. This is the only modelling shortcut; it is listed in `plan.notes`.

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
Value iteration (Gauss-Seidel) on the reachable state graph: V(goal)=0, V(s)=min(restart, min over actions of cost + Σ p·V(next)). Restart costs `basePrice` (default 0, which the plan notes) plus the value of starting over.
`shoppingList` follows the plan by Monte Carlo and returns the average count of each currency.

## Checks in tests
- An exalt's share for a target equals the exact engine result.
- Every step's outcome probabilities sum to 1.
- Monte Carlo cost of the shopping list is within 15% of the solver's expected cost, and every run reaches the goal.
