# Optimizer core

Finds the plan with the lowest expected cost, in divines, that takes a fresh base to an item carrying every target.
Code: `engine/optimizer.ts`. Tests: `tests/optimizer.test.ts`.

## Input
- Base, item level, and 1 to 6 **targets**. A target is a list of acceptable mod ids on one side (for example every life tier at or above T3).
- Prices in divines per currency name, from poe.ninja (`pricesFromCurrency`). Anything without a price, or in `excluded`, is not used. `basePrice` (divines for a fresh base) is required.

## State model (approximation, stated in every plan)
The item is reduced to: magic or rare; which targets are present and which of those are fractured; which targets are **blocked** by a mod of their own group that isn't accepted (e.g. a T1 life roll when T7+ is wanted); how many other ("filler") mods are on each side, fractured or not, with unfractured fillers split into **low** (level below the lowest level any target accepts, so below every target) and **high**; and the **desecration state**: none, an unrevealed mod (its side, Ancient floor, lord omen), a revealed desecrated target, or a revealed desecrated non-target. A fractured blocker makes the item dead (only restart is left). The goal is reached only on a rare item with nothing unrevealed.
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
| Rare | Exalted (all tiers) ± Sinistral/Dextral Exaltation ± Greater Exaltation; Chaos (all tiers) ± Sinistral/Dextral Erasure ± Whittling; Annulment ± Sinistral/Dextral Annulment; Annulment + Light; replace-kind essences ± Sinistral/Dextral Crystallisation (only Alloy, Perfect and Corrupted essences, per the omen text); Vaal Orb as a last gamble (see below); Fracturing Orb (4+ fracturable mods, none fractured, desecrated mods don't count); bones (every bone and tier the engine accepts on the base) ± lord omen ± Sinistral/Dextral Necromancy; restart | engine rules (reviewed); Greater Exaltation combined with a side omen putting both adds on that side is **unverified** |
| Reforging | On a rare item with no fractured mod: put a Forgemark (normal, Greater 35, Perfect 50) or a Bloodmark (suffix, one per item) on a non-target mod of the player's choice (one action per distinct kind of mod: low/high filler per side, or a blocker of a target), then "Reforge at the Reforging Bench" (free) | `engine/reforge.ts` (reviewed); materials offered only where `applyMark` accepts them; Upgrading Forgemarks (item level 35 or lower) are not compared |
| Unrevealed | Reveal at the Well of Souls ± Abyssal Echoes, one action per preference order when two missing targets share the side | `reveal()` (exact option odds, reviewed); a lord omen makes all three options that lord's (community evidence) |

**Desecration details.** Bones and lord omens are offered only where the engine's `desecrate` accepts them (bone class, Gnawed item level 64 cap, Ancient item level 40, lord omens on weapons and jewellery at item level 65+). Both sides open: 50/50 (assumed, flagged). Full item: the bone removes a uniformly random removable mod on the allowed side and the new mod takes that side (flagged). While a mod is unrevealed, revealing is the only step offered (it is free). This is a restriction of the model: adding mods first can shrink the competing options, so revealing first is not provably optimal. On a miss the player is assumed to pick an option that blocks no target, and it counts as a high-level desecrated mod (flagged). Desecrated-mod weights are unknown, so every reveal is flagged and `plan.unknownWeights` is set.

**Reforging details.** Marks are resolved one after another at the bench, as in `reforge()`, sorted by side and floor (the game's order is unknown; it changes the result by under 1%): each draws from the normal pool on the replaced mod's side (`markSide: "kept"`, unverified; `"either"` is the alternative scenario) with its minimum level, or from the vial's Bloodforged pool (weights unknown, flagged). The new mod is fractured: a fractured target is kept forever, a fractured filler takes a slot forever, a fractured blocker makes the item dead. Once a mark is on the item, the model offers only more marks or the reforge (whether other currency can remove marks is unverified). Desecrated mods are not offered for marking (unverified in the game). The steps are exact on the representative item (tested against `applyMark` and `reforge()` for Vermilion Gold, Auric Gold and Bloodvial of Rithva). On real items with fillers, review measured a total-variation gap of 1–2% on average (up to 9% with `"either"`), always from fillers having no mod groups and never more than 0.08% optimistic. A Bloodmark is offered only when its Bloodforged pool is non-empty.

**Whittling details.** Whittling removes the lowest-level removable mod (the unrevealed placeholder excluded, as in the engine). If there are low fillers or low blockers, the removed mod is one of them; otherwise it can be any removable mod. When more than one of those leads to a different state, the abstract state can't tell which one is lowest, so each possibility is kept as an alternative and the solver **assumes the worst one** (the alternative with the highest expected cost; flagged). With one possibility the step is exact (tested against `whittlingChaos`). With an Erasure omen the lowest is taken within that side (community report, flagged). The first version used a uniform pick, which the review showed was optimistic by up to 19% of a state's value.
Greater/Perfect floors use `MIN_LEVEL` and the per-type rule in `applyLevelFloor`. Currency with a floor above the item level is not offered.
Essences with more than one possible mod for the class, and Essence of the Breach, are skipped for now.

**Crystallisation details.** The omen text says the next "Alloy, Perfect or Corrupted Essence will remove only Prefix (Suffix) modifiers". The optimizer offers the omen with essences whose name ends in "Alloy" or starts with "Perfect", and with the corrupted essences Hysteria, Insanity, Horror and Delirium (that list is community knowledge, flagged). Essence of the Abyss and Essence of the Breach are not offered with it, because the text doesn't name them. Removal is uniform among the removable mods on that side that leave room for the essence's mod (same assumption as without the omen). Tested exactly against `applyEssence` with `removeAffix`.

**Vaal Orb details.** Offered on a rare item with no desecrated mod (revealed or not) and no marks. Only the "1-3 affixes randomised" outcome changes mods. Its chance is 1/4 where the class has a special outcome (community: "all equally likely"). Classes without one (rings, amulets, belts, quivers, sceptres) might be 1/3, but that is only an assumption, so the optimizer uses the lower 1/4 everywhere (conservative; flagged). The outcome is k Chaos-style steps, k uniform in 1..3. The item is then corrupted and can't be crafted further, so every result that is not the goal counts as lost (restart). Checked against 20,000 sampled `vaal` / `vaalRerollSample` results (goal chance 0.42% in the model vs 0.38% sampled, on a ring with life and one other mod). In practice the plan almost never picks it; it is there so the comparison is complete.

## Not compared, and why
- **Catalysts and Omen of Catalysing Exaltation.** The omen "consume[s] all Catalyst Quality to increase the chance of the corresponding type of Modifier", but by how much is not published, and no measured test was found (searched again on 2026-12-15; Craft of Exile doesn't model the omen). The quality a catalyst adds is also not in the item text. Putting a guessed boost into the comparison could steer players into a path that costs more than it looks, so the optimizer leaves it out; `engine/catalysts.ts` keeps the `low`/`high` scenarios for a what-if. An in-game test (exalt a ring with 20% catalyst quality many times and count matching mods) would settle it.
- **Upgrading Forgemarks** (item level 35 or lower only), **the Altered Collarbone**, **Omen of Putrefaction** (number of mods unknown).
- **Vaal Orb for its enchant or socket** on a finished item is a separate choice after the craft, not part of reaching the mods.

## Solver
Bellman equations on the reachable state graph: V(goal)=0, V(s)=min(R, min over actions of cost + Σ p·V(next)), where R, the value of restarting, equals the best start action's value (its price includes `basePrice`).
- For a fixed R the states are solved by Gauss-Seidel sweeps over flat arrays. Each action's self-loop is solved in closed form ((cost + Σ other p·V) / (1 − p_self), exact for "repeat until something changes"), and actions with an identical outcome distribution but a higher price are dropped (exact).
- R itself is the root of g(R) = (best start value given R) − R, found by the secant method (g is concave and decreasing). Converged means |g| ≤ 1e-9·R; otherwise `plan.converged` is false and a note says so. If no explored state is a goal (every explored state is reachable from START, so this check is exact), `expectedCost` is Infinity.
- Runtime on a Gold Ring with reforging included: 2 targets 2–20 s (up to 44,000 states); 3 high-tier targets about 76 s (93,000 states); 4 targets about 70 s. Reforging lowers the 3-target goal in the table below by 21% (7.15 to 5.62 div) and the 4-target goal by 41% (7.35 to 4.32 div); following those plans with the real engine confirms the costs (ratios 0.91 and 0.95).
`plan.uncertain` / `plan.reasons` come only from steps the plan can reach: steps whose pool uses weights that aren't `measured`, and unverified rules (Greater Exaltation with a side omen, a second add without room, replace-essence removal, Alchemy as 4 adds, desecration side/removal, reveal rules, Whittling assumptions).
`weightSensitivity` re-solves with the weight used for unmeasured mods scaled by 0.2×, 1× and 5× (default 500). It is a sensitivity check that shows how much the answer leans on unknown weights, not an estimate of them.
`shoppingList` follows the plan by Monte Carlo and returns the average count of each currency per finished item, with `Base` counting fresh bases bought. Unfinished runs are reported, not averaged.
Thin market: fewer than 10 units traded per day on poe.ninja (heuristic).

## Checks in tests
- One-step checks against the engine's exact result on a concrete item: Exalted Orb, Whittling with one low mod, bones (plain, and Sovereign + Dextral Necromancy on a full item), Annulment + Light. Whittling without a known lowest mod must be flagged as worst case. An unreachable goal must cost Infinity.
- Every outcome probability of an Exalted Orb step equals the engine's exact result on the matching concrete item; all steps' probabilities sum to 1.
- A low tier of a wanted mod blocks it (review finding).
- The shopping list's cost is within 10% of the expected cost.
- **Real-engine regression:** the plan is followed with the actual engine functions on concrete Gold Ring items (600 runs each). Results on 2026-12-15 data:

| Goal | Plan says | Real engine | Ratio |
|---|---|---|---|
| any life + any fire res | 0.707 div | 0.671 div | 0.95 |
| life ≥ level 46 + fire ≥ 46 | 2.385 div | 2.179 div | 0.91 |
| any life + fire ≥ 24, essences on | 0.220 div | 0.223 div | 1.02 |
| any life + Ulaman lightning/chaos res (lord mod, needs desecration) | 0.726 div | 0.656 div | 0.90 |
| life ≥ level 54 + any fire res | 2.692 div | 2.492 div | 0.93 |
| life ≥ 54 + Ulaman res, with Whittling, Echoes and Light priced at 0.001 div so the plan uses them | 1.671 div | 1.653 div | 0.99 |
| 3 targets: life, fire, cold all ≥ level 46 (400 runs) | 5.620 div | 5.111 div | 0.91 |
| 4 targets: any life, fire, cold, lightning res (400 runs) | 4.320 div | 4.111 div | 0.95 |

(Results with reforging in the comparison; it lowered the first two goals by 12% and 8%. The plans use Vermilion Gold Forgemarks, including on low tiers that block a target. Re-measured after replacing a biased random generator in the test follower: the old one overstated the real-engine savings by about 5 points, so earlier ratios of 0.84-0.98 were too low.)

The model errs on the expensive side in five of six goals; the essence goal is 2% under, which is within the run-to-run noise of 600 runs (with costs spread as widely as their mean, the standard error of a 600-run average is about 4%); the main known cause is that fillers never block each other in the model. The real-engine follower samples reveal options with the engine's `revealPool` and picks the plan's preferred target, else an option that blocks nothing.

The test fails if the ratio leaves 0.75–1.1 (the model is known to err expensive, so the upper bound is the strict one), if the engine refuses a step, or if a state appears that the plan doesn't know.

## Review
Independent review on 2026-12-15 found: low tiers treated as harmless (fixed with blockers), silent non-convergence (fixed), `uncertain` always true and blind to unverified rules (fixed), bases missing from the shopping list (fixed), free bases by default (basePrice now required), the doc overstating the tests (fixed, real-engine regression added), and the thin-market heuristic (now units/day).
