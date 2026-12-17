// The guide page: pick a base and mods, solve in a worker, then show the summary, shopping list, an interactive
// step-by-step tracker and every likely situation.
import { VAAL_HIT, describeChange, describeState, type Guide } from "../engine/guide";
import { START, DEAD, isUnconfirmedRule, stateKey, type Goal, type Prices, type S, type Target } from "../engine/optimizer";
import type { Affix } from "../engine/types";
import type { BaseInfo, FromWorker, TargetOption, ToWorker } from "./api";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const div = (n: number) => (!Number.isFinite(n) ? "—" : n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n >= 1 ? n.toFixed(2) : n.toFixed(3));
const pct = (p: number) => (p >= 0.995 ? "≈100%" : p < 0.001 ? "<0.1%" : `${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%`);

let worker: Worker;
const send = (m: ToWorker) => worker.postMessage(m);
let busySince = 0;
let lastHeard = 0;
function startWorker() {
  worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = onWorker;
  worker.onerror = (e) => { e.preventDefault(); failed(`The calculation stopped unexpectedly${e.message ? ` (${e.message})` : ""}. This usually means the browser ran out of memory: try fewer mods or lower tiers.`); };
  send({ type: "init", baseUrl: new URL("./", document.baseURI).href });
}
function setBusy(on: boolean) {
  busySince = on ? Date.now() : 0;
  lastHeard = Date.now();
  $<HTMLButtonElement>("solve").disabled = on;
  $("cancel").classList.toggle("hidden", !on);
}
function failed(text: string) {
  setBusy(false);
  status(text);
  worker.terminate();
  startWorker();
}
// A silent worker (e.g. the tab is out of memory) would look like a hang: say so after 45 s without news.
setInterval(() => {
  if (busySince && Date.now() - lastHeard > 45000) status(`No progress for ${Math.round((Date.now() - lastHeard) / 1000)} s. The browser may be out of memory: press Cancel and try fewer mods or lower tiers.`);
}, 5000);

let bases: BaseInfo[] = [];
let prices: Prices = {};
let options: TargetOption[] = [];
interface ChosenTarget { opt: TargetOption; minTier: number; label: string }
let chosen: ChosenTarget[] = [];
let lastGoal: Goal | undefined;
let lastSides: Affix[] = [];
let lastBase: BaseInfo | undefined;
let plan: Extract<FromWorker, { type: "solved" }>["plan"] | undefined;
let guide: Guide | undefined;
let lowLevel = 0;
let planProblems: string[] = [];
let baseCheck: Extract<FromWorker, { type: "baseCheck" }> | undefined;
/** Trade-site search for a plain (normal) base of at least this item level, cheapest first. Opens in a new tab;
 *  the trade site may ask the player to log in. */
function tradeUrl(baseName: string, ilvl: number) {
  const q = { query: { status: { option: "online" }, type: baseName, filters: { type_filters: { filters: { rarity: { option: "normal" }, ilvl: { min: ilvl } } } } }, sort: { price: "asc" } };
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent("Conquerors of Wraeclast")}?q=${encodeURIComponent(JSON.stringify(q))}`;
}
/** "What to buy" note on the base: a price-check button and where the plan would change. */
function renderBaseCheck() {
  const el = document.getElementById("base-check");
  if (!el || !guide || !lastGoal) return;
  const name = bases.find((b) => b.id === lastGoal!.baseId)?.name ?? "";
  const n = guide.bases.average;
  const link = name ? `<a class="button secondary" target="_blank" rel="noopener noreferrer" href="${esc(tradeUrl(name, lastGoal.itemLevel))}">Check ${esc(name)} prices on the trade site ↗</a>` : "";
  let verdict = `<span class="hint">Checking how the base price changes the plan…</span>`;
  if (baseCheck) {
    const hit = baseCheck.checks.find((c) => c.changed);
    const last = baseCheck.checks[baseCheck.checks.length - 1];
    verdict = hit
      ? `Once a base costs somewhere between <b>${div(baseCheck.checks[baseCheck.checks.indexOf(hit) - 1]?.price ?? baseCheck.current)} and ${div(hit.price)} div</b>, a different plan is cheaper (about ${hit.bases.toFixed(1)} bases, ${div(hit.cost)} div): put the real price in "Price of one base" and click Recalculate.`
      : last ? `This plan stays the best even if a base costs ${div(last.price)} div.` : "";
  }
  el.innerHTML = `<p>This plan uses about <b>${n.toFixed(1)} bases</b>, so every extra 1 div per base adds about <b>${div(n)} div</b> to the craft. ${verdict}</p>${link}`;
}
const priceOverrides: Record<string, number> = {};
let current = START;
let history: string[] = [];
/** The craft log: one entry per tapped result, kept in step with `history` (undo removes the last one). */
let craftLog: { action: string; result: string; cost: number }[] = [];
let solvedBasePrice = 0;
let pendingJump: string | undefined;

/** Fresh prices: a scheduled task re-uploads prices-live.json from poe.ninja every 2 hours. Missing file = snapshot. */
async function loadLivePrices() {
  try {
    const r = await fetch(new URL(`prices-live.json?t=${Date.now()}`, document.baseURI).href, { cache: "no-store" });
    if (!r.ok) return;
    const d = await r.json() as { fetchedAt?: string; prices?: Record<string, [number, number]> };
    if (!d?.prices || typeof d.prices !== "object" || typeof d.fetchedAt !== "string" || !Number.isFinite(Date.parse(d.fetchedAt))) return;
    // never let an old live file override newer built-in prices, and ignore one the refresh stopped updating 2 days ago
    const at = Date.parse(d.fetchedAt);
    if ((snapshotAt && at <= snapshotAt) || Date.now() - at > 48 * 3600e3) return;
    send({ type: "livePrices", prices: d.prices, fetchedAt: d.fetchedAt });
  } catch { /* keep the built-in snapshot */ }
}
let priceTimer: number | undefined;
let snapshotAt = 0;
function showPriceAge(fetchedAt: string) {
  const draw = () => {
    const mins = Math.max(0, Math.round((Date.now() - Date.parse(fetchedAt)) / 60000));
    const age = mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${(mins / 60).toFixed(1)} hours ago` : `${Math.round(mins / 1440)} days ago`;
    const el = $("prices-date");
    el.textContent = `prices from poe.ninja, ${age}`;
    el.classList.toggle("stale", mins > 6 * 60);
  };
  draw();
  clearInterval(priceTimer);
  priceTimer = window.setInterval(draw, 60000);
}

function onWorker(ev: MessageEvent<FromWorker>) {
  const m = ev.data;
  lastHeard = Date.now();
  if (m.type === "ready") {
    bases = m.bases;
    prices = m.prices;
    $("base-list").innerHTML = bases.map((b) => `<option value="${esc(b.name)}">${esc(b.itemClass)}</option>`).join("");
    snapshotAt = m.pricesFetchedAt ? Date.parse(m.pricesFetchedAt) || 0 : 0;
    if (m.pricesFetchedAt) showPriceAge(m.pricesFetchedAt); else $("prices-date").textContent = "price date unknown";
    if ($("status").textContent === "Loading game data…") status("");
    void loadLivePrices();
  } else if (m.type === "prices") {
    prices = m.prices;
    showPriceAge(m.fetchedAt);
    if (plan) status("Prices were just updated from poe.ninja. Click \"Find the cheapest way\" again to plan with them.");
  } else if (m.type === "targets") {
    options = m.options;
    renderTargetPicker();
  } else if (m.type === "progress") status(m.text);
  else if (m.type === "error") { setBusy(false); status(`Error: ${m.message}`); }
  else if (m.type === "solved") {
    plan = m.plan;
    guide = m.guide;
    lowLevel = m.lowLevel;
    planProblems = m.problems ?? [];
    // While the unknown-weights check runs, the guide is readable and Cancel stops only the check.
    if (!m.sensitivityPending) setBusy(false);
    status(m.sensitivityPending ? `Guide ready in ${m.seconds.toFixed(1)} s. Checking how much unknown weights matter…` : `Done in ${m.seconds.toFixed(1)} s.`);
    renderResult();
    if (pendingJump && plan.policy[pendingJump]) { history = []; current = pendingJump; }
    else { current = START; history = []; }
    craftLog = [];
    pendingJump = undefined;
    renderTracker();
  } else if (m.type === "sensitivity") {
    status(`Done in ${m.seconds.toFixed(1)} s. Now checking how the base price changes the plan…`);
    renderWarnings(m.sensitivity);
  } else if (m.type === "baseCheck") {
    setBusy(false);
    status("Done.");
    baseCheck = m;
    renderBaseCheck();
  }
}
startWorker();
$("cancel").addEventListener("click", () => failed("Cancelled."));
status("Loading game data…");

function status(t: string) { $("status").textContent = t; }

// ---- setup -------------------------------------------------------------------------------------------------------
const baseInput = $<HTMLInputElement>("base");
const ilvlInput = $<HTMLInputElement>("ilvl");
function currentBase(): BaseInfo | undefined { return bases.find((b) => b.name.toLowerCase() === baseInput.value.trim().toLowerCase()); }
function requestTargets() {
  const b = currentBase();
  chosen = [];
  renderTargets();
  if (!b) { $<HTMLButtonElement>("solve").disabled = true; return; }
  send({ type: "targets", baseId: b.id, itemLevel: Number(ilvlInput.value) || 82 });
}
baseInput.addEventListener("change", requestTargets);
ilvlInput.addEventListener("change", requestTargets);

const SOURCE: Record<TargetOption["source"], string> = { normal: "", desecrated: "desecrated (bones)", bloodforged: "Bloodforged (Bloodvial)" };
function renderTargetPicker() {
  const sel = $<HTMLSelectElement>("target-pick");
  const groups = new Map<string, TargetOption[]>();
  for (const o of options) {
    const g = `${o.affix === "prefix" ? "Prefixes" : "Suffixes"}${o.source === "normal" ? "" : ` – ${SOURCE[o.source]}`}`;
    (groups.get(g) ?? groups.set(g, []).get(g)!).push(o);
  }
  sel.innerHTML = `<option value="">Choose a mod to add…</option>` + [...groups].map(([g, os]) =>
    `<optgroup label="${esc(g)}">${os.map((o) => `<option value="${esc(o.key)}">${esc(o.label)}</option>`).join("")}</optgroup>`).join("");
  renderSearch();
}
// ---- mod search: every typed word must appear in the mod's text (any tier), its side or its source ----------------
const searchInput = $<HTMLInputElement>("mod-search");
const groupName = (o: TargetOption) => `${o.affix}${o.source === "normal" ? "" : ` ${SOURCE[o.source]}`}`;
function searchMatches(): TargetOption[] {
  const words = searchInput.value.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  // Best first: normal mods before desecrated / Bloodforged ones, then the shortest text (closest to what was typed).
  const rank = (o: TargetOption) => (o.source === "normal" ? 0 : o.source === "desecrated" ? 1 : 2);
  return options.filter((o) => {
    const hay = `${o.label} ${o.tiers.map((t) => t.text).join(" ")} ${groupName(o)}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).sort((x, y) => rank(x) - rank(y) || x.label.length - y.label.length);
}
function renderSearch() {
  const host = $("mod-results");
  const found = searchMatches();
  if (!searchInput.value.trim()) { host.innerHTML = ""; return; }
  if (!found.length) { host.innerHTML = `<div class="more">No mod matches “${esc(searchInput.value.trim())}” on this base.</div>`; return; }
  const shown = found.slice(0, 15);
  host.innerHTML = shown.map((o) => {
    const have = chosen.some((c) => c.opt.key === o.key);
    return `<button type="button" data-k="${esc(o.key)}"${have ? " disabled" : ""}><span>${esc(o.label)}</span><span class="side">${have ? "added" : esc(groupName(o))}</span></button>`;
  }).join("") + (found.length > shown.length ? `<div class="more">${found.length - shown.length} more: keep typing to narrow it down.</div>` : "");
  host.querySelectorAll<HTMLButtonElement>("button").forEach((b) => b.addEventListener("click", () => addTarget(b.dataset.k!, true)));
}
searchInput.addEventListener("input", renderSearch);
searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { const first = searchMatches().find((o) => !chosen.some((c) => c.opt.key === o.key)); if (first) addTarget(first.key, true); e.preventDefault(); }
  else if (e.key === "ArrowDown") { $("mod-results").querySelector<HTMLButtonElement>("button:not([disabled])")?.focus(); e.preventDefault(); }
  else if (e.key === "Escape") { searchInput.value = ""; renderSearch(); }
});
$("mod-results").addEventListener("keydown", (e) => {
  const btns = [...$("mod-results").querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
  const i = btns.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "ArrowDown" && i >= 0 && i < btns.length - 1) { btns[i + 1]!.focus(); e.preventDefault(); }
  else if (e.key === "ArrowUp") { (i > 0 ? btns[i - 1]! : searchInput).focus(); e.preventDefault(); }
});
function shortLabel(text: string) {
  return text.replace(/\([\d.\-–]+\)|[+\-]?\d+(\.\d+)?%?/g, "").replace(/\s+/g, " ").replace(/^[\s%+]+|\s+$/g, "").replace(/^to /, "") || text;
}
function addTarget(key: string, fromSearch = false) {
  const opt = options.find((o) => o.key === key);
  if (!opt || chosen.some((c) => c.opt.key === key)) return;
  chosen.push({ opt, minTier: Math.min(opt.tiers.length - 1, 1), label: shortLabel(opt.label) });
  renderTargets();
  if (fromSearch) { searchInput.value = ""; searchInput.focus(); renderSearch(); }
}
$("add-target").addEventListener("click", () => addTarget($<HTMLSelectElement>("target-pick").value));
function renderTargets() {
  const host = $("targets");
  host.innerHTML = chosen.map((c, i) => `
    <div class="target">
      <div class="name">${esc(c.opt.label)}<span class="tag">${c.opt.affix}</span>${c.opt.source !== "normal" ? `<span class="tag warn">${SOURCE[c.opt.source]}</span>` : ""}</div>
      <label>Worst tier you'd accept
        <select data-i="${i}" class="tier">${c.opt.tiers.map((t, j) => `<option value="${j}" ${j === c.minTier ? "selected" : ""}>T${j + 1} · level ${t.level} · ${esc(t.text)}</option>`).join("")}</select>
      </label>
      <label>Short name <input data-i="${i}" class="label" value="${esc(c.label)}" /></label>
      <button class="link" data-i="${i}" title="Remove">✕</button>
    </div>`).join("");
  host.querySelectorAll<HTMLSelectElement>("select.tier").forEach((s) => s.addEventListener("change", () => { chosen[Number(s.dataset.i)]!.minTier = Number(s.value); }));
  host.querySelectorAll<HTMLInputElement>("input.label").forEach((s) => s.addEventListener("input", () => { chosen[Number(s.dataset.i)]!.label = s.value || "mod"; }));
  host.querySelectorAll<HTMLButtonElement>("button.link").forEach((b) => b.addEventListener("click", () => { chosen.splice(Number(b.dataset.i), 1); renderTargets(); }));
  $<HTMLButtonElement>("solve").disabled = chosen.length === 0 || !currentBase();
  renderSearch();
}

function solve(alsoFrom?: S[]) {
  const b = currentBase();
  if (!b || !chosen.length) return;
  const bpRaw = $<HTMLInputElement>("base-price").value.trim();
  const basePrice = Number(bpRaw);
  if (bpRaw === "" || !Number.isFinite(basePrice) || basePrice < 0) { status("Enter what one base item costs you (in divines; 0 only if you really have spare bases)."); return; }
  const targets: Target[] = chosen.map((c) => ({ label: `${c.label} (T${c.minTier + 1}+)`, mods: c.opt.tiers.slice(0, c.minTier + 1).map((t) => t.id) }));
  lastSides = chosen.map((c) => c.opt.affix);
  lastBase = b;
  lastGoal = { baseId: b.id, itemLevel: Number(ilvlInput.value) || 82, targets };
  // Each side can only hold so many mods: say so before searching.
  for (const a of ["prefix", "suffix"] as Affix[]) {
    const want = chosen.filter((c) => c.opt.affix === a).length;
    if (want > b.limits.rare[a]) { status(`You picked ${want} ${a}es, but a rare ${b.name} can have at most ${b.limits.rare[a]}. Remove ${want - b.limits.rare[a]}.`); return; }
  }
  // In the default (confirmed methods only) mode, desecrated and Bloodforged mods can't be made.
  const special = chosen.filter((c) => c.opt.source !== "normal");
  if (special.length && !$<HTMLInputElement>("advanced").checked) {
    status(`${special.map((c) => c.label).join(", ")} can only come from ${special.some((c) => c.opt.source === "desecrated") ? "desecration (bones)" : "Bloodforged marks"}, whose rules aren't confirmed by the game. To plan it anyway, open Options and tick "Also use methods whose rules come from player reports".`);
    return;
  }
  setBusy(true);
  status("Starting…");
  solvedBasePrice = basePrice;
  baseCheck = undefined;
  send({
    type: "solve", goal: lastGoal, basePrice, priceOverrides,
    excluded: $<HTMLInputElement>("excluded").value.split(",").map((s) => s.trim()).filter(Boolean),
    markSide: $<HTMLSelectElement>("mark-side").value as "kept" | "either", sensitivity: $<HTMLInputElement>("sensitivity").checked,
    verifiedOnly: !$<HTMLInputElement>("advanced").checked,
    ...(alsoFrom ? { alsoFrom } : {}),
  });
}
$("solve").addEventListener("click", () => solve());
$("advanced").addEventListener("change", () => $("mark-side-row").classList.toggle("hidden", !$<HTMLInputElement>("advanced").checked));
$("recalc").addEventListener("click", () => solve());

// ---- results -----------------------------------------------------------------------------------------------------
function renderResult(sens?: { factor: number; expectedCost: number; start: string }[]) {
  $("result").classList.remove("hidden");
  if (!plan || !guide || !Number.isFinite(plan.expectedCost)) {
    $("summary").innerHTML = `<p class="big">Not possible</p><p>No combination of the currency available reaches all of these mods on this base. Check the item level and that the mods can roll together${$<HTMLInputElement>("advanced").checked ? "" : ", or allow the unconfirmed methods under Options"}.</p>`;
    ["warnings", "shopping", "phases"].forEach((id) => { $(id).innerHTML = ""; });
    $("tracker").classList.add("hidden");
    return;
  }
  renderSummary(sens);
  renderBaseCheck();
  const g = guide;
  $("shopping").innerHTML = `<tr><th>Item</th><th class="num">Price (div)</th><th class="num">Average</th><th class="num">To be safe</th><th class="num">Average spend (div)</th></tr>` +
    g.shopping.map((l) => `<tr><td>${esc(l.name)}${l.thinMarket ? `<span class="tag warn" title="Few trades on poe.ninja, so the price may be off">few trades</span>` : ""}</td>
      <td class="num">${l.name === "Base item" ? div(l.unitPrice) : `<input data-n="${esc(l.name)}" type="number" step="any" min="0" value="${l.unitPrice}" />`}</td>
      <td class="num">${l.average.toFixed(1)}</td><td class="num">${l.p90}</td><td class="num">${div(l.averageCost)}</td></tr>`).join("");
  $("shopping").querySelectorAll<HTMLInputElement>("input").forEach((inp) => inp.addEventListener("change", () => {
    const v = Number(inp.value);
    if (inp.value.trim() === "" || !Number.isFinite(v) || v < 0) { delete priceOverrides[inp.dataset.n!]; inp.value = String(plan && guide ? guide.shopping.find((l) => l.name === inp.dataset.n)?.unitPrice ?? "" : ""); return; }
    priceOverrides[inp.dataset.n!] = v;
    $("recalc").classList.remove("hidden");
  }));
  renderPhases();
  renderWarnings();
  $("tracker").classList.remove("hidden");
  renderItemForm();
}

/** The top box: cost (a range when some weights are unmeasured), budget, and one line on how sure the plan is. */
function renderSummary(sens?: { factor: number; expectedCost: number; start: string }[]) {
  if (!guide || !plan) return;
  const g = guide;
  // sensitivity re-solves also include the time charge for new bases; remove it the same way (approximate: uses this plan's base count)
  const costs = sens?.map((x) => x.expectedCost - g.restartEffort * g.bases.average).filter(Number.isFinite) ?? [];
  const lo = costs.length ? Math.min(...costs, g.expectedCost) : g.expectedCost, hi = costs.length ? Math.max(...costs, g.expectedCost) : g.expectedCost;
  const range = hi > lo * 1.02 ? `<p class="hint">Somewhere between <b>${div(lo)}</b> and <b>${div(hi)}</b> div, because ${plan.unknownWeights ? "a few mods that can roll on this base have never been measured" : "some weights are uncertain"}. ${div(g.expectedCost)} div is the most likely.</p>`
    : plan.unknownWeights && !sens ? `<p class="hint">Working out a cost range for the few mods nobody has measured…</p>` : "";
  const advanced = $<HTMLInputElement>("advanced").checked;
  $("summary").innerHTML = `
    <div class="stats">
      <div><span>Average cost</span><b class="big">${div(g.expectedCost)} div</b></div>
      <div><span>Bring this much to finish 9 times in 10</span><b>${div(g.costPercentiles.p90)} div</b></div>
      <div><span>Half of crafts cost at most</span><b>${div(g.costPercentiles.p50)} div</b></div>
      <div><span>Bases you'll use (average)</span><b>${g.bases.average.toFixed(1)}</b></div>
    </div>
    ${range}
    <p class="${advanced ? "warn" : "ok"}">${advanced
      ? "This plan may use methods whose rules come from player reports. Those steps are marked on their card."
      : "✔ Uses only crafting methods whose rules come from the game's own item text."}</p>
    ${planProblems.length ? `<p class="warn">Heads up: even after re-planning, this plan ${planProblems.map(esc).join("; and ")}. There may be no gentler way to craft this with the methods the game confirms.</p>` : ""}
    ${g.successRate < 0.999 ? `<p class="warn">${(100 * (1 - g.successRate)).toFixed(1)}% of simulated crafts didn't finish within the step limit, so treat the budget as a minimum.</p>` : ""}`;
}

/** "The plan in short": one line per kind of item the craft goes through (rarity and how many wanted mods). */
function renderPhases() {
  if (!guide || !lastGoal) return;
  const T = lastGoal.targets.length;
  const what = (p: Guide["phases"][number]) => p.rarity === "normal" ? "A new (normal) base"
    : `${p.rarity === "magic" ? "Magic" : "Rare"} item with ${p.have === 0 ? "none" : p.have === T ? "all" : `${p.have}`} of your ${T} mods`;
  const rank = { normal: 0, magic: 1, rare: 2 } as Record<string, number>;
  const lines = guide.phases.filter((p) => p.reach >= 0.02).sort((a, b) => (rank[a.rarity] ?? 3) - (rank[b.rarity] ?? 3) || a.have - b.have).map((p) => {
    const main = p.actions.filter((a, i) => i === 0 || a.share >= 0.15).slice(0, 3).map((a) => a.name);
    const doIt = main.length ? main.map(esc).join(", or ") : "";
    const over = p.startOver >= 0.05 ? `${doIt ? "; " : ""}${p.startOver >= 0.95 ? "start over with a new base" : `start over when it rolled badly (about ${pct(p.startOver)} of the time)`}` : "";
    return `<li><span class="when">${esc(what(p))}</span><span class="do">${doIt}${over}</span></li>`;
  });
  $("phases").innerHTML = lines.join("") || "<li>Follow the cards below.</li>";
}

/** Notes, folded away: nothing here is needed to follow the plan. */
function renderWarnings(sens?: { factor: number; expectedCost: number; start: string }[]) {
  if (!guide) return;
  if (sens) renderSummary(sens);
  const notes = guide.notes.filter((n) => !/weightSensitivity/.test(n));
  $("warnings").innerHTML = `<details class="advanced"><summary>How this was worked out</summary><ul>
    <li>The planner compares every confirmed crafting method${$<HTMLInputElement>("advanced").checked ? " (and the unconfirmed ones you allowed)" : ""} for every state your item can be in, and picks the cheapest on average.</li>
    <li>Buying a base and starting again takes your time, so the planner counts each new base as ${div(guide.restartEffort)} div on top of its price. It then checks its own plan: a handful of bases at most, and no orb used on an item that is then usually thrown away (deliberate gambles like the Fracturing Orb excepted). A plan that fails is re-planned. The costs shown are currency only.</li>
    <li>Mod odds use the community's measured weights (Craft of Exile / Prohibited Library). GGG doesn't publish weights; some were measured before 1.0 changed the mod, and a few were never measured.</li>
    ${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></details>
    <details class="advanced"><summary>Help make crafts cheaper: tests you can do in game</summary>
    <p class="hint">Some methods are left out because their rules come only from player reports. Each test below settles one rule. Tell us the result and, if it matches, those methods can be switched on for everyone. Use cheap items: the result is the same.</p>
    <ol class="tests">
      <li><b>Reforging side.</b> Put a Forgemark on a <i>prefix</i> of a cheap rare and reforge it at the Reforging Bench. Does the new mod always stay a prefix? Do it 5 times (also with a suffix).</li>
      <li><b>Lord omens at the Well of Souls.</b> Use a bone with an Omen of the Sovereign (or another lord omen), then reveal at the Well of Souls. Are all 3 choices from that lord? Do it 3 times.</li>
      <li><b>Whittling with Erasure.</b> On a rare with 2 prefixes and 2 suffixes, use Omen of Whittling and Omen of Sinistral Erasure together with a Chaos Orb. Note which mod was removed and its level (hold Alt). Is it always the lowest-level <i>prefix</i>? Do it 5 times.</li>
      <li><b>Greater Exaltation with a side omen.</b> Use Omen of Greater Exaltation with Omen of Sinistral Exaltation on a rare with 2 open prefixes. Do both new mods land as prefixes?</li>
      <li><b>Vaal Orb on a ring or amulet.</b> Use 20 Vaal Orbs on cheap rare rings. How many changed the ring's existing mods? Players report about 1 in 4 on other items, but nobody has checked rings and amulets.</li>
    </ol></details>`;
}

// ---- tracker -----------------------------------------------------------------------------------------------------
function stepHtml(key: string, clickable: boolean) {
  if (!plan || !lastGoal) return "";
  const s = plan.states[key];
  const ALL = (1 << lastGoal.targets.length) - 1;
  if (s && s.mask === ALL && !s.magic && s.d.k !== "unrevealed") return `<p class="done">✔ Done: the item has every mod you wanted.</p>`;
  const st = plan.policy[key];
  const item = key === START ? ["A fresh normal base"] : s ? describeState(lastGoal, s, lowLevel) : ["Unknown item"];
  if (!st) return `<div class="step"><ul class="item">${item.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><p>This item isn't covered by the plan. Use "Set my item" to plan from it.</p></div>`;
  if (!st.next.length || key === DEAD) return `<div class="step"><ul class="item">${item.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <p class="do"><b>Start over with a new base.</b> Spending more on this item costs more on average than starting fresh.</p>
    ${clickable ? `<div class="outcomes"><button class="outcome" data-k="${START}" data-a="Start over" data-r="new base" data-c="0"><span>I started over</span></button></div>` : ""}</div>`;
  const stepCost = st.uses.reduce((a, u) => a + ((priceOverrides[u] ?? prices[u]?.divine) ?? 0), 0) + (key === START ? solvedBasePrice : 0);
  const cost = st.uses.map((u) => `${esc(u)} (${div((priceOverrides[u] ?? prices[u]?.divine) ?? 0)} div)`).join(" + ");
  const textOf = (k: string) => k !== DEAD && plan!.states[k] ? (st.action === "Vaal Orb" ? VAAL_HIT : describeChange(lastGoal!, key === START ? undefined : s, plan!.states[k]!, lowLevel))
    : st.action === "Vaal Orb" ? "misses: the item is corrupted and can't be changed again, start over" : "the item can no longer reach the goal: start over";
  const endsHere = (k: string) => k === DEAD || !plan!.states[k] || (k !== START && plan!.policy[k] !== undefined && !plan!.policy[k]!.next.length);
  // Group by what the player does next: every result that means "start over" is one button, listed last.
  // Results that differ only in mods you don't need, and that lead to the same next move, share one button. It goes to
  // the most likely of them; the next card describes the item, and "Describe your item" covers any mismatch.
  const nextName = (k: string) => { const t = plan!.states[k]; if (t && t.mask === ALL && !t.magic && t.d.k !== "unrevealed") return "done"; return plan!.policy[k]?.action ?? ""; };
  const wantedOnly = (txt: string) => {
    const bits = txt.split(", ").filter((b) => !/you don't need|no change you care about/.test(b));
    return bits.length ? bits.join(", ") : "";
  };
  const groups = new Map<string, { key: string; p: number; best: number; text: string }>();
  for (const n of st.next) {
    if (endsHere(n.key)) continue;
    const w = wantedOnly(textOf(n.key)), na = nextName(n.key);
    // Only results that leave the item the same in everything the plan can act on (wanted mods, blocked or fractured
    // mods, open prefix and suffix slots, desecration, marks) share a button: they differ only in the level of mods you
    // don't need. Review finding: merging more than that could send the player down the wrong path.
    const t = plan!.states[n.key]!;
    const shape = [t.magic ? 1 : 0, t.mask, t.frac, t.blk, t.blkLow, t.f[0] + t.f[1], t.f[2] + t.f[3], t.ff[0], t.ff[1], JSON.stringify(t.d), (t.mk ?? []).join(",")].join("|");
    const gk = na + "|" + w + "|" + shape;
    const g = groups.get(gk) ?? { key: n.key, p: 0, best: 0, text: "" };
    g.p += n.p;
    if (n.p > g.best) { g.best = n.p; g.key = n.key; }
    const again = na === st.action;
    // what changed, without the level of mods you don't need (results that differ only in that share this button)
    const plainText = textOf(n.key).replace(/ \((?:level below \d+|level \d+\+|all (?:below )?level \d+\+?)\)/g, "");
    const said = /^no change you care about$/.test(plainText) ? (again ? "nothing you want yet" : "no change you care about") : plainText;
    g.text = said + (na === "done" ? " → done!" : again ? ` → ${st.action} again` : ` → next: ${na}`);
    groups.set(gk, g);
  }
  const keep = [...groups.values()].sort((a, b) => b.p - a.p);
  const binP = st.next.filter((n) => endsHere(n.key)).reduce((a, n) => a + n.p, 0);
  const bin = binP > 0 ? [{ key: START, p: binP, text: st.action === "Vaal Orb" ? "misses (the item is now corrupted) → start over with a new base" : keep.length ? "anything else → start over with a new base" : "start over with a new base" }] : [];
  const top = keep.slice(0, 3), rest = keep.slice(3);
  const unconfirmed = st.flags.filter(isUnconfirmedRule);
  const btn = (o: { key: string; text: string; p: number }) => clickable
    ? `<button class="outcome${o.key === START ? " bin" : ""}" data-k="${esc(o.key)}" data-a="${esc(st.action)}" data-r="${esc(o.text)}" data-c="${stepCost}"><span>${esc(o.text)}</span><span class="p">${pct(o.p)}</span></button>`
    : `<div class="outcome" style="padding:6px 10px;border-radius:7px"><span>${esc(o.text)}</span><span class="p">${pct(o.p)}</span></div>`;
  return `<div class="step">
    <ul class="item">${item.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <p class="do">Do this: <b>${esc(st.action)}</b></p>
    <p class="hint">${cost ? `Uses ${cost}. ` : "Free. "}On average ${div(st.value)} div more to finish from here${guide && guide.restartEffort > 0 ? ", counting your time for new bases" : ""}.</p>
    ${unconfirmed.length ? `<p class="flags">Not confirmed by the game: ${unconfirmed.map(esc).join(" · ")}</p>` : ""}
    <p class="what">What happened? <span class="hint">(In game, hold Alt over the item to see each mod's level.)</span></p>
    <div class="outcomes">${top.map(btn).join("")}</div>
    ${rest.length ? `<details class="more-outcomes"><summary>${rest.length} other good result${rest.length > 1 ? "s" : ""} (${pct(rest.reduce((a, o) => a + o.p, 0))} together)</summary><div class="outcomes">${rest.map(btn).join("")}</div></details>` : ""}
    <div class="outcomes">${bin.map(btn).join("")}</div>
  </div>`;
}
function renderTracker() {
  const hist = history.length ? `<p class="history">Step ${history.length + 1} · <button class="link" id="undo">↶ undo last</button> <button class="link" id="restart">restart</button></p>` : "";
  $("now").innerHTML = hist + stepHtml(current, true);
  $("now").innerHTML += logHtml();
  $("now").querySelectorAll<HTMLButtonElement>("button.outcome").forEach((b) => b.addEventListener("click", () => {
    history.push(current); current = b.dataset.k!;
    craftLog.push({ action: b.dataset.a ?? "", result: b.dataset.r ?? "", cost: Number(b.dataset.c) || 0 });
    renderTracker();
  }));
  document.getElementById("undo")?.addEventListener("click", () => { current = history.pop() ?? START; craftLog.pop(); renderTracker(); });
  document.getElementById("restart")?.addEventListener("click", () => { current = START; history = []; craftLog = []; renderTracker(); });
  document.getElementById("copy-log")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(logText()).then(() => { const b = document.getElementById("copy-log"); if (b) b.textContent = "Copied"; }, () => {});
  });
}
function logText() {
  const spent = craftLog.reduce((a, e) => a + e.cost, 0);
  return craftLog.map((e, i) => `${i + 1}. ${e.action}: ${e.result}${e.cost ? ` (${div(e.cost)} div)` : ""}`).join("\n")
    + `\nSpent so far: ${div(spent)} div. Plan average for the whole craft: ${guide ? div(guide.expectedCost) : "?"} div.`;
}
/** What you've done so far, with the currency it used, so you can compare with the plan or share it. */
function logHtml() {
  if (!craftLog.length) return "";
  const spent = craftLog.reduce((a, e) => a + e.cost, 0);
  const bases = craftLog.filter((e, i) => (i === 0 && e.action !== "Set my item") || (/start over/i.test(e.action + " " + e.result) && i < craftLog.length - 1)).length;
  return `<details class="craft-log"><summary>Your craft log: ${craftLog.length} step${craftLog.length > 1 ? "s" : ""}, ${div(spent)} div spent, ${bases} base${bases === 1 ? "" : "s"} used</summary>
    <ol>${craftLog.map((e) => `<li><b>${esc(e.action)}</b>: ${esc(e.result)}${e.cost ? ` <span class="hint">(${div(e.cost)} div)</span>` : ""}</li>`).join("")}</ol>
    <p class="hint">Spending more than the average is normal on unlucky runs: 1 craft in 10 costs more than the "to be safe" amount above.</p>
    <button class="secondary" id="copy-log">Copy log</button></details>`;
}

// "Set my item": build an abstract state from the player's description.
function renderItemForm() {
  if (!lastGoal) return;
  const tsel = (i: number) => `<label>${esc(lastGoal!.targets[i]!.label)}<select id="f-t${i}">
      <option value="none">not on the item</option><option value="has">on the item</option><option value="frac">on the item, fractured</option>
      <option value="des">on the item, desecrated</option><option value="blkL">a wrong tier below level ${lowLevel} is on it</option><option value="blkH">a wrong tier (level ${lowLevel}+) is on it</option><option value="blkF">a wrong tier is on it, fractured</option></select></label>`;
  const num = (id: string, label: string) => `<label>${label}<input id="${id}" type="number" min="0" max="6" value="0" /></label>`;
  $("item-form").innerHTML = `<div class="form-grid">
    <label>Rarity<select id="f-rar"><option value="rare">Rare</option><option value="magic">Magic</option></select></label>
    ${lastGoal.targets.map((_, i) => tsel(i)).join("")}
    ${num("f-pl", `Other prefixes below level ${lowLevel}`)}${num("f-ph", `Other prefixes level ${lowLevel}+`)}
    ${num("f-sl", `Other suffixes below level ${lowLevel}`)}${num("f-sh", `Other suffixes level ${lowLevel}+`)}
    ${num("f-fp", "Fractured other prefixes")}${num("f-fs", "Fractured other suffixes")}
    <label>Desecration<select id="f-d"><option value="none">none</option><option value="Up">unrevealed prefix</option><option value="Us">unrevealed suffix</option>
      <option value="Fp">another prefix is desecrated</option><option value="Fs">another suffix is desecrated</option></select></label>
  </div>
  <p class="hint">An unrevealed mod is assumed to come from a normal bone (not Ancient) without a lord omen.</p>
  <p id="item-msg" class="warn"></p>`;
}
$("apply-item").addEventListener("click", () => {
  if (!lastGoal || !plan) return;
  const v = (id: string) => (document.getElementById(id) as HTMLInputElement | HTMLSelectElement).value;
  const s: S = { mask: 0, frac: 0, blk: 0, blkLow: 0, f: [Number(v("f-pl")), Number(v("f-ph")), Number(v("f-sl")), Number(v("f-sh"))], ff: [Number(v("f-fp")), Number(v("f-fs"))], d: { k: "none" } };
  if (v("f-rar") === "magic") s.magic = true;
  lastGoal.targets.forEach((_, i) => {
    const t = v(`f-t${i}`);
    if (t === "has" || t === "frac" || t === "des") s.mask |= 1 << i;
    if (t === "frac") s.frac |= 1 << i;
    if (t === "des") s.d = { k: "target", t: i };
    if (t === "blkL" || t === "blkH") { s.blk |= 1 << i; if (t === "blkL") s.blkLow |= 1 << i; }
  });
  const d = v("f-d");
  if (d === "Up" || d === "Us") s.d = { k: "unrevealed", side: (d === "Up" ? "prefix" : "suffix") as Affix, ancient: false };
  if (d === "Fp" || d === "Fs") s.d = { k: "filler", side: (d === "Fp" ? "prefix" : "suffix") as Affix, low: false };
  const msg = (t: string) => { $("item-msg").textContent = t; };
  msg("");
  const sel = lastGoal.targets.map((_, i) => v(`f-t${i}`));
  if (sel.includes("blkF")) { msg("A fractured wrong tier can never be removed, so this item can't reach your goal. Start over with a new base."); return; }
  if (sel.includes("des") && d !== "none") { msg("Only one mod can be desecrated: choose either a desecrated target or a Desecration option, not both."); return; }
  if (sel.filter((x) => x === "des").length > 1) { msg("Only one mod can be desecrated."); return; }
  const sideCount = (a: Affix) => sel.reduce((c, x, i) => c + (x !== "none" && lastSides[i] === a ? 1 : 0), 0)
    + (a === "prefix" ? s.f[0]! + s.f[1]! + s.ff[0]! : s.f[2]! + s.f[3]! + s.ff[1]!) + ((d === "Up" || d === "Fp") && a === "prefix" ? 1 : 0) + ((d === "Us" || d === "Fs") && a === "suffix" ? 1 : 0);
  const lim = lastBase?.limits[s.magic ? "magic" : "rare"];
  for (const a of ["prefix", "suffix"] as Affix[])
    if (lim && sideCount(a) > lim[a]) { msg(`That is ${sideCount(a)} ${a}es, but a ${s.magic ? "magic" : "rare"} item of this base can have at most ${lim[a]}. Check the counts.`); return; }
  if (!s.magic && s.mask === (1 << lastGoal.targets.length) - 1 && s.d.k !== "unrevealed") { msg("That item already has every mod you want: it's finished."); return; }
  const k = stateKey(s);
  if (plan.policy[k] || plan.states[k]) { history.push(current); current = k; craftLog.push({ action: "Set my item", result: "described the item by hand", cost: 0 }); renderTracker(); return; }
  pendingJump = k;
  solve([s]);
});

