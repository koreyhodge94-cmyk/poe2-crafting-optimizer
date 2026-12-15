import { readFileSync } from "node:fs";
import { findBase, loadGameData } from "./engine/data";
import { eligibleMods } from "./engine/pool";
import { optimize, pricesFromCurrency, START } from "./engine/optimizer";
const data = loadGameData();
const live = pricesFromCurrency(JSON.parse(readFileSync("data/build/currency.json", "utf8")));
const ring = findBase(data, "Gold Ring");
const pool = eligibleMods(data, { baseId: ring, itemLevel: 82, rarity: "rare", mods: [] });
const by=(re:RegExp,m=0)=>pool.filter(e=>re.test(data.mods[e.modId]!.type)&&data.mods[e.modId]!.level>=m).map(e=>e.modId);
for (const [a,b] of [[0,0],[46,46],[54,0]]) {
 const t0=Date.now();
 const plan = optimize(data,{baseId:ring,itemLevel:82,targets:[{label:"life",mods:by(/^IncreasedLife$/,a)},{label:"fire",mods:by(/^FireResistance$/,b)}]},live,{basePrice:0.05});
 const seen=new Set([START]); const st=[START]; const acts=new Set<string>();
 while(st.length){const k=st.pop()!; const s=plan.policy[k]; if(!s) continue; acts.add(s.action); for(const x of s.next) if(!seen.has(x.key)){seen.add(x.key);st.push(x.key);}}
 console.log(a,b, plan.expectedCost.toFixed(4), Object.keys(plan.states).length, Date.now()-t0, [...acts].filter(x=>/Gold|Silver|Reforge|Rithva|Sevira/.test(x)));
}
