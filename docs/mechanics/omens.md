# Omens and Fracturing

Code: `engine/omens.ts` (plus Sinistral/Dextral handling in `engine/currency.ts` and Crystallisation in `engine/essence.ts`). Tests: `tests/omens.test.ts`. Omen wording quoted from the 1.0.0.4 item text.

| Omen | Text | Model | Status |
|---|---|---|---|
| Sinistral/Dextral Exaltation | "next Exalted Orb will add only prefix/suffix modifiers" | pool restricted to that side | Text |
| Sinistral/Dextral Coronation | "next Regal Orb will add only prefix/suffix modifiers" | same | Text |
| Sinistral/Dextral Erasure | "next Chaos Orb will remove only prefix/suffix modifiers" | removal restricted; the added mod can be either side | Text |
| Sinistral/Dextral Annulment | "next Orb of Annulment will remove only prefix/suffix modifiers" | removal restricted | Text |
| Sinistral/Dextral Alchemy | "next Orb of Alchemy will result in the maximum number of prefix/suffix modifiers" | that side filled to its limit, rest from the other side | Text; draw order assumed |
| Sinistral/Dextral Crystallisation | "next Alloy, Perfect or Corrupted Essence will remove only Prefix/Suffix modifiers" | removal restricted | Text |
| Greater Exaltation | "add two random modifiers" | two sequential weighted draws | Text; behaviour with only one free slot unverified (flagged) |
| Greater Annulment | "remove two modifiers" | two uniform removals | Text; uniformity assumed |
| Whittling | "next Chaos Orb will remove the lowest level modifier" | lowest-level non-fractured mod removed, then random add | Text; ties assumed uniform (flagged) |
| Light | "next Orb of Annulment will remove only Desecrated modifiers" | uniform among desecrated mods | Text |
| Homogenising Exaltation/Coronation | "add a Modifier of the same type as an existing Modifier" | added mod must share a mod tag with an existing mod | Rule not published; always flagged uncertain |
| Catalysing Exaltation | "consume all Catalyst Quality to increase the chance of the corresponding type" | not implemented (needs catalyst quality model; boost per quality point unknown) | — |
| Blessed, Sanctification, Corruption, Chance, Ancients | Divine/Vaal/Chance variants | not implemented yet | — |
| Desecration omens (Necromancy, Sovereign/Liege/Blackblooded, Abyssal Echoes, Putrefaction) | | with desecration | — |

Fracturing Orb: "Fracture a random modifier on a rare item with at least 4 Fracturable modifiers, locking it in place." Desecrated mods are not fracturable and don't count toward the 4 (1.0 patch notes). Choice assumed uniform. Assumed: an item that already has a fractured mod can't be fractured again (unverified).

Out of scope for now: Divine Orb (rerolls values within a tier; the optimizer works at tier level first).
