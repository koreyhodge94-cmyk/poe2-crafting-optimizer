import { readFileSync } from "node:fs";
import { findBase, loadGameData } from "./engine/data";
import { eligibleMods } from "./engine/pool";
import { optimize, pricesFromCurrency, shoppingList, START } from "./engine/optimizer";
const data = loadGameData();
const live = pricesFromCurrency(JSON.parse(readFileSync("data/build/currency.json", "utf8")));
const ring = findBase(data, "Gold Ring");
const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
const life=pool.filter(e=>/^IncreasedLife$/.test(data.mods[e.modId]!.type)).map(e=>e.modId);
const plan = optimize(data, {baseId:ring,itemLevel:82,targets:[{label:"life",mods:life},{label:"U",mods:["AbyssModArmourJewelleryUlamanSuffixLightningChaosResistance"]}]}, live, {basePrice:0.05, includeAllActions:true});
console.log(plan.expectedCost);
let x=0; const r=()=>{x=(x*1103515245+12345)%2147483648;return x/2147483648};
console.log(shoppingList(plan,r,3000));
// show reveal steps
for (const [k,st] of Object.entries(plan.policy)) if (st.action.startsWith("Reveal") ) { console.log(k, st.action, st.next.map(n=>n.key+" "+n.p.toFixed(4)).join(" | ")); break; }
for (const [k,st] of Object.entries(plan.policy)) if (st.action.includes("Collarbone")) { console.log(k, st.action, st.next.map(n=>n.key+" "+n.p.toFixed(3)).join(" | ")); }
for (const [k,st] of Object.entries(plan.policy)) if (st.action.startsWith("Reveal") && k.includes("Usulaman")) { console.log("REV", k, st.action, st.next.map(n=>n.key+" "+n.p.toFixed(4)).join(" | ")); break; }
import { revealPool, reveal } from "./engine/desecration";
const it = { baseId: ring, itemLevel: 82, rarity: "rare" as const, mods: [{id:life[life.length-1]!},{ id: "DesecratedUnrevealedSuffix", desecrated: true, unrevealed: {lord:"ulaman" as const} }] };
const rp = revealPool(data,it); console.log("lordPool", rp.lordPool.map(e=>e.modId));
console.log(reveal(data,it,["AbyssModArmourJewelleryUlamanSuffixLightningChaosResistance"],{lordGuarantee:"all"}).hits.map(h=>h.p));
