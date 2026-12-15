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
| Greater Annulment | "remove two modifiers" | two uniform removals | Text; uniformity assumed. **Unobtainable since 0.3.0** |
| Whittling | "next Chaos Orb will remove the lowest level modifier" | lowest required-level non-fractured mod removed, then random add | Text; "lowest level" = mod level, ties 50/50 per community reports (forum threads 3678979, 3687553, 3778210); ties flagged |
| Light | "next Orb of Annulment will remove only Desecrated modifiers" | uniform among desecrated mods | Text |
| Homogenising Exaltation/Coronation | "add a Modifier of the same type as an existing Modifier" | added mod must share a crafting tag with an existing mod. Crafting tags = tags the game marks `used_in_crafting` in tag_details (Fire, Cold, Lightning, Chaos, Physical, Elemental, Damage, Attack, Caster, Life, Mana, Armour, Evasion, Energy Shield, Resistance, Critical, Speed, Minion, Attribute, Ailment, Gem, Aura, Curse, Charm). Internal tags like `drop` (rarity) don't count, matching the forum report that rarity can't be targeted (thread 3849554). Desecrated mods' tags are included (unknown) | Data + Community; always flagged uncertain. **Unobtainable since 0.4.0** |
| Catalysing Exaltation | "consume all Catalyst Quality to increase the chance of the corresponding type" | not implemented (needs catalyst quality model; boost per quality point unknown) | — |
| Blessed, Sanctification, Corruption, Chance, Ancients | Divine/Vaal/Chance variants | not implemented yet | — |
| Desecration omens (Necromancy, Sovereign/Liege/Blackblooded, Abyssal Echoes, Putrefaction) | | with desecration | — |

## Stacking omens

| Combination | Model | Status |
|---|---|---|
| Greater + Sinistral/Dextral Exaltation | both draws restricted to that side | Community |
| Greater + Homogenising Exaltation | two filtered draws (`homogenising(..., 2)`); the second matches the item including the first added mod | Community ("the omens apply to both rolls", forum 3864526); second-draw rule unverified; a bug report (forum 3849433) shows only one mod added with both omens consumed. Flagged |
| Whittling + Sinistral/Dextral Erasure | lowest-level mod within the chosen side | Community suggestion (forum 3687553 p2), unverified, flagged |
| Greater Exaltation with only one free slot | one mod added | Unverified, flagged; the guide should warn against it |

## Omens that can't be obtained in 1.0

Listed in `UNOBTAINABLE_OMENS` (engine/omens.ts). The optimizer leaves them out unless the user says they own one. Source: poe2source.com omen guide, agreeing with their absence from poe.ninja's 1.0 exchange.

- Removed in 0.3.0: Greater Annulment, Sinistral/Dextral Alchemy, Sinistral/Dextral Coronation
- Drops disabled in 0.4.0: Homogenising Exaltation and Coronation
- Not obtainable from 0.5.0: Corruption; Recombination (removed with the Recombinator)
- Waystone-only, out of scope: the Chaotic omens (not obtainable from 1.0)

## Fracturing Orb

"Fracture a random modifier on a rare item with at least 4 Fracturable modifiers, locking it in place." Its directions text says "Cannot be used on Fractured items" (Text, poe2db Fracturing_Orb), so it's blocked whatever made a mod fractured: an earlier Fracturing Orb, Essence of the Breach, or the 1.0 Conquerors reforge material. The 4-mod minimum is confirmed by a patch-note summary. Desecrated mods not counting is from a secondary patch-note summary (official notes not reachable from here). Choice assumed uniform; whether essence-made mods count as fracturable is unverified.

Out of scope for now: Divine Orb (rerolls values within a tier; the optimizer works at tier level first).
