// Runs the engine off the main thread: loads data/build/*.json, lists target mods, solves and builds the guide.
import { buildGameData, findBase } from "../engine/data";
import { affixLimits, eligibleMods } from "../engine/pool";
import { revealPool } from "../engine/desecration";
import { bloodPool, MATERIALS } from "../engine/reforge";
import { lowLevel, optimize, pricesFromCurrency, weightSensitivity, type Prices } from "../engine/optimizer";
import { buildGuide } from "../engine/guide";
import { seededRng } from "../engine/rng";
import { planWithChecks, EFFORT_STEPS } from "../engine/autoplan";
import { UNREVEALED_PREFIX, UNREVEALED_SUFFIX } from "../engine/data";
import type { GameData, Item } from "../engine/types";
import type { EssenceTable } from "../engine/essence";
import type { BaseInfo, FromWorker, TargetOption, ToWorker } from "./api";

let data: GameData;
let prices: Prices;
let essences: EssenceTable;
const essenceText: Record<string, string> = {};
/** Above this the browser tab may run out of memory (measured 12-16: 645k states used about 2.8 GB). */
const MAX_STATES = 1_000_000;
const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
void findBase;

const EQUIPMENT = new Set(["Amulet", "Ring", "Belt", "Body Armour", "Helmet", "Gloves", "Boots", "Shield", "Buckler", "Focus", "Quiver",
  "One Hand Mace", "Two Hand Mace", "Spear", "Quarterstaff", "Bow", "Crossbow", "Wand", "Staff", "Sceptre", "Talisman", "Jewel",
  "One Hand Sword", "Two Hand Sword", "One Hand Axe", "Two Hand Axe", "Dagger", "Claw", "Flail"]);

/** Names of every crafting item in the game data: a live price file can only set prices for these. */
const knownNames = new Set<string>();

async function init(baseUrl: string) {
  const get = async (n: string) => { const r = await fetch(new URL(`${n}.json`, baseUrl)); if (!r.ok) throw new Error(`Could not load ${n}.json`); return r.json(); };
  const [mods, bases, weights, enchants, currency, ess, report] = await Promise.all(["mods", "bases", "weights", "enchants", "currency", "essences", "report"].map(get));
  data = buildGameData({ mods, bases, weights, enchants });
  prices = pricesFromCurrency(currency);
  for (const c of Object.values<{ name: string }>(currency)) knownNames.add(c.name);
  essences = ess;
  for (const c of Object.values<{ name: string; description: string | null }>(currency)) if (c.description) essenceText[c.name] = c.description;
  const seen = new Set<string>();
  const list: BaseInfo[] = [];
  for (const [id, b] of Object.entries(data.bases)) {
    if (b.release_state !== "released" || !EQUIPMENT.has(b.item_class) || seen.has(b.name)) continue;
    seen.add(b.name);
    const it: Item = { baseId: id, itemLevel: 82, rarity: "rare", mods: [] };
    list.push({ id, name: b.name, itemClass: b.item_class, limits: { magic: affixLimits(data, it, "magic"), rare: affixLimits(data, it, "rare") } });
  }
  list.sort((a, b) => a.name.localeCompare(b.name));
  post({ type: "ready", bases: list, pricesFetchedAt: report.prices_fetched_at ?? null, prices });
}

function targets(baseId: string, itemLevel: number): TargetOption[] {
  const empty: Item = { baseId, itemLevel, rarity: "rare", mods: [] };
  const groups = new Map<string, TargetOption>();
  const addAll = (ids: string[], source: TargetOption["source"]) => {
    for (const id of ids) {
      const m = data.mods[id]!;
      const k = `${source}|${m.affix}|${m.type}|${m.groups.join(",")}`;
      let g = groups.get(k);
      if (!g) { g = { key: k, label: "", affix: m.affix, source, tiers: [] }; groups.set(k, g); }
      if (!g.tiers.some((t) => t.id === id)) g.tiers.push({ id, level: m.level, text: (m.text ?? m.name).replace(/\[([^|\]]+\|)?([^\]]+)\]/g, "$2") });
    }
  };
  addAll(eligibleMods(data, empty, { rarity: "rare" }).map((e) => e.modId), "normal");
  for (const side of [UNREVEALED_PREFIX, UNREVEALED_SUFFIX]) {
    try {
      const it: Item = { ...empty, mods: [{ id: side, desecrated: true, unrevealed: {} }] };
      addAll(revealPool(data, it).pool.filter((e) => data.mods[e.modId]!.domain === "desecrated").map((e) => e.modId), "desecrated");
    } catch { /* bones don't fit this base */ }
  }
  for (const mat of Object.values(MATERIALS)) if (mat.mark.vial) addAll(bloodPool(data, empty, mat.mark.vial).map((e) => e.modId), "bloodforged");
  const out = [...groups.values()];
  for (const g of out) { g.tiers.sort((a, b) => b.level - a.level); g.label = g.tiers[0]!.text; }
  out.sort((a, b) => a.source.localeCompare(b.source) || a.affix.localeCompare(b.affix) || a.label.localeCompare(b.label));
  return out;
}

self.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    if (m.type === "init") await init(m.baseUrl);
    else if (m.type === "livePrices") {
      // Fresh poe.ninja prices (written every 2 hours by a scheduled task). Items missing from the fresh list keep
      // their snapshot price, so a thin hour on poe.ninja never makes an item look free or unavailable.
      const next: Prices = { ...prices };
      let count = 0;
      for (const [name, v] of Object.entries(m.prices ?? {})) {
        if (!Object.prototype.hasOwnProperty.call(prices, name) && !knownNames.has(name)) continue; // only items the app knows
        if (!Array.isArray(v)) continue;
        const [divine, low] = v;
        if (typeof divine === "number" && divine > 0 && Number.isFinite(divine)) { next[name] = { divine, lowVolume: !!low }; count++; }
      }
      prices = next;
      post({ type: "prices", prices, fetchedAt: m.fetchedAt, count });
    }
    else if (m.type === "targets") post({ type: "targets", options: targets(m.baseId, m.itemLevel) });
    else if (m.type === "solve") {
      const t0 = performance.now();
      const p: Prices = { ...prices };
      for (const [n, v] of Object.entries(m.priceOverrides)) p[n] = { divine: v, lowVolume: false };
      const fmt = (x: number) => x.toLocaleString("en-US");
      let stage = "";
      const onProgress = (q: { phase: "explore" | "solve"; states: number; sweeps: number; seconds: number }) => post({ type: "progress",
        text: stage + (q.phase === "explore" ? `Mapping every way the item can change: ${fmt(q.states)} item states so far (${q.seconds.toFixed(0)} s)…`
          : `Finding the cheapest plan over ${fmt(q.states)} item states: pass ${fmt(q.sweeps)} (${q.seconds.toFixed(0)} s)…`) });
      const opts = { maxStates: MAX_STATES, onProgress, basePrice: m.basePrice, essences, essenceText, excluded: m.excluded, markSide: m.markSide, verifiedOnly: m.verifiedOnly, ...(m.alsoFrom ? { alsoFrom: m.alsoFrom } : {}) };
      post({ type: "progress", text: "Working out the cheapest plan…" });
      // Plan, then check it (few bases, no orb wasted on an item that is then thrown away); re-plan if it fails.
      const checked = planWithChecks(data, m.goal, p, opts, 10000, (_e, i) => {
        stage = i === 0 ? "" : `The first plan used too many bases or threw items away too often, so I'm planning again (try ${i + 1} of ${EFFORT_STEPS.length}). `;
        if (i > 0) post({ type: "progress", text: stage });
      });
      const plan = checked.plan;
      const guide = checked.guide;
      const effortOpts = { ...opts, basePrice: m.basePrice + checked.effort };
      const pending = Boolean(m.sensitivity && plan.unknownWeights && guide);
      // The guide goes out first; the unknown-weights check (2 more full solves) follows, so big crafts aren't held up.
      post({
        type: "solved",
        plan: { expectedCost: plan.expectedCost, policy: plan.policy, states: plan.states, uncertain: plan.uncertain, reasons: plan.reasons, notes: plan.notes, converged: plan.converged, unknownWeights: plan.unknownWeights },
        guide: guide!, lowLevel: lowLevel(data, m.goal), seconds: (performance.now() - t0) / 1000, sensitivityPending: pending, problems: checked.passed ? [] : checked.problems,
      });
      if (pending) {
        stage = "Guide ready. Now checking how much unknown weights matter (2 more solves): ";
        post({ type: "progress", text: stage });
        const sensitivity = weightSensitivity(data, m.goal, p, effortOpts, [0.2, 1, 5], plan);
        post({ type: "sensitivity", sensitivity, seconds: (performance.now() - t0) / 1000 });
      }
      // Base price break-even: nobody publishes PoE2 base prices, so re-plan at a few higher prices and report the
      // first one where the plan changes (fewer bases or a different first step). Currency costs only.
      if (guide) {
        const startOf = (pl: typeof plan) => pl.policy["START"]?.action ?? "";
        const checks: { price: number; bases: number; cost: number; start: string; changed: boolean }[] = [];
        for (const price of [1, 5, 20].map((x) => m.basePrice + x)) {
          stage = `Plan ready. Checking how the base price changes it (base at ${price.toFixed(1)} div): `;
          post({ type: "progress", text: stage });
          const pl = optimize(data, m.goal, p, { ...opts, basePrice: price + checked.effort });
          if (!Number.isFinite(pl.expectedCost)) break;
          const g2 = buildGuide(data, m.goal, pl, p, price, seededRng(7), 3000, 0.02, checked.effort);
          const changed = startOf(pl) !== startOf(plan) || g2.bases.average < 0.75 * guide.bases.average;
          checks.push({ price, bases: g2.bases.average, cost: g2.expectedCost, start: startOf(pl), changed });
          if (changed) break;
        }
        post({ type: "baseCheck", current: m.basePrice, bases: guide.bases.average, checks });
      }
    }
  } catch (e) {
    post({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
