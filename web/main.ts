// The guide page: pick a base and mods, solve in a worker, then show the summary, shopping list, an interactive
// step-by-step tracker and every likely situation.
import { VAAL_HIT, describeChange, describeState, type Guide } from "../engine/guide";
import { START, DEAD, stateKey, type Goal, type Prices, type S, type Target } from "../engine/optimizer";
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
const priceOverrides: Record<string, number> = {};
let current = START;
let history: string[] = [];
let pendingJump: string | undefined;

function onWorker(ev: MessageEvent<FromWorker>) {
  const m = ev.data;
  lastHeard = Date.now();
  if (m.type === "ready") {
    bases = m.bases;
    prices = m.prices;
    $("base-list").innerHTML = bases.map((b) => `<option value="${esc(b.name)}">${esc(b.itemClass)}</option>`).join("");
    $("prices-date").textContent = m.pricesFetchedAt ? `prices from poe.ninja, ${new Date(m.pricesFetchedAt).toLocaleString()}` : "price date unknown";
    if ($("status").textContent === "Loading game data…") status("");
  } else if (m.type === "targets") {
    options = m.options;
    renderTargetPicker();
  } else if (m.type === "progress") status(m.text);
  else if (m.type === "error") { setBusy(false); status(`Error: ${m.message}`); }
  else if (m.type === "solved") {
    plan = m.plan;
    guide = m.guide;
    lowLevel = m.lowLevel;
    // While the unknown-weights check runs, the guide is readable and Cancel stops only the check.
    if (!m.sensitivityPending) setBusy(false);
    status(m.sensitivityPending ? `Guide ready in ${m.seconds.toFixed(1)} s. Checking how much unknown weights matter…` : `Done in ${m.seconds.toFixed(1)} s.`);
    renderResult();
    if (pendingJump && plan.policy[pendingJump]) { history = []; current = pendingJump; }
    else { current = START; history = []; }
    pendingJump = undefined;
    renderTracker();
    renderSituations();
  } else if (m.type === "sensitivity") {
    setBusy(false);
    status(`Done in ${m.seconds.toFixed(1)} s.`);
    renderWarnings(m.sensitivity);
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
  setBusy(true);
  status("Starting…");
  send({
    type: "solve", goal: lastGoal, basePrice, priceOverrides,
    excluded: $<HTMLInputElement>("excluded").value.split(",").map((s) => s.trim()).filter(Boolean),
    markSide: $<HTMLSelectElement>("mark-side").value as "kept" | "either", sensitivity: $<HTMLInputElement>("sensitivity").checked,
    ...(alsoFrom ? { alsoFrom } : {}),
  });
}
$("solve").addEventListener("click", () => solve());
$("recalc").addEventListener("click", () => solve());

// ---- results -----------------------------------------------------------------------------------------------------
function renderResult(sens?: { factor: number; expectedCost: number; start: string }[]) {
  $("result").classList.remove("hidden");
  if (!plan || !guide || !Number.isFinite(plan.expectedCost)) {
    $("summary").innerHTML = `<p class="big">Not possible</p><p>No combination of the currency available reaches all of these mods on this base. Check the item level and that the mods can roll together.</p>`;
    $("warnings").innerHTML = "";
    $("shopping").innerHTML = "";
    ["tracker", "all-steps"].forEach((id) => $(id).classList.add("hidden"));
    return;
  }
  const g = guide;
  $("summary").innerHTML = `
    <div class="stats">
      <div><span>Average cost</span><b class="big">${div(g.expectedCost)} div</b></div>
      <div><span>Half of crafts cost at most</span><b>${div(g.costPercentiles.p50)} div</b></div>
      <div><span>9 in 10 crafts cost at most</span><b>${div(g.costPercentiles.p90)} div</b></div>
      <div><span>Bases used (average / 90%)</span><b>${g.bases.average.toFixed(1)} / ${g.bases.p90}</b></div>
    </div>
    ${g.successRate < 1 ? `<p class="warn">${(100 * (1 - g.successRate)).toFixed(1)}% of the simulated crafts did not finish within the step limit, so the "at most" figures above are too low. Treat them as a lower bound.</p>` : ""}
    <p class="hint">"Low" mods below mean modifier level under ${g.lowLevel}, which is below every tier you accept. Hold Alt in game to see a mod's level.</p>`;
  renderWarnings(sens);
  $("shopping").innerHTML = `<tr><th>Item</th><th class="num">Price (div)</th><th class="num">Average</th><th class="num">90% of crafts</th><th class="num">Average cost (div)</th></tr>` +
    g.shopping.map((l) => `<tr><td>${esc(l.name)}${l.thinMarket ? `<span class="tag warn">thin market</span>` : ""}</td>
      <td class="num">${l.name === "Base item" ? div(l.unitPrice) : `<input data-n="${esc(l.name)}" type="number" step="any" min="0" value="${l.unitPrice}" />`}</td>
      <td class="num">${l.average.toFixed(1)}</td><td class="num">${l.p90}</td><td class="num">${div(l.averageCost)}</td></tr>`).join("");
  $("shopping").querySelectorAll<HTMLInputElement>("input").forEach((inp) => inp.addEventListener("change", () => {
    const v = Number(inp.value);
    if (inp.value.trim() === "" || !Number.isFinite(v) || v < 0) { delete priceOverrides[inp.dataset.n!]; inp.value = String(plan && guide ? guide.shopping.find((l) => l.name === inp.dataset.n)?.unitPrice ?? "" : ""); return; }
    priceOverrides[inp.dataset.n!] = v;
    $("recalc").classList.remove("hidden");
  }));
  ["tracker", "all-steps"].forEach((id) => $(id).classList.remove("hidden"));
  renderItemForm();
}

/** The caveats box; called again when the unknown-weights check arrives (without touching price inputs or the tracker). */
function renderWarnings(sens?: { factor: number; expectedCost: number; start: string }[]) {
  if (!guide) return;
  const g = guide;
  // Group "<action>: <reason>" by reason so each caveat is listed once with the steps it affects.
  const byReason = new Map<string, Set<string>>();
  for (const r of g.reasons) { const i = r.indexOf(": "); const act = i > 0 ? r.slice(0, i) : ""; const why = i > 0 ? r.slice(i + 2) : r; (byReason.get(why) ?? byReason.set(why, new Set()).get(why)!).add(act); }
  const reasons = [...byReason].map(([why, acts]) => `${why[0]!.toUpperCase()}${why.slice(1)}${acts.size ? ` (${[...acts].filter(Boolean).join(", ")})` : ""}`);
  const notes = g.notes;
  let w = "";
  if (reasons.length) w += `<div class="warnbox"><b>Not fully verified.</b> Parts of this plan rely on:<ul>${reasons.map((r) => `<li>${esc(r)}</li>`).join("")}</ul></div>`;
  if (sens?.length) w += `<div class="warnbox"><b>Unknown weights.</b> Some mods have no measured weight. If they are 5× rarer or 5× more common than assumed, the average cost becomes: ${sens.map((s) => `${s.factor}× → ${div(s.expectedCost)} div (starts with ${esc(s.start)})`).join("; ")}.</div>`;
  if (notes.length) w += `<details class="advanced"><summary>Notes about this plan</summary><ul>${notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></details>`;
  $("warnings").innerHTML = w;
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
    ${clickable ? `<div class="outcomes"><button class="outcome" data-k="${START}"><span>I started over</span></button></div>` : ""}</div>`;
  const cost = st.uses.map((u) => `${esc(u)} (${div((priceOverrides[u] ?? prices[u]?.divine) ?? 0)} div)`).join(" + ");
  const outs = st.next.map((n) => ({ ...n, text: n.key !== DEAD && plan!.states[n.key] ? (st.action === "Vaal Orb" ? VAAL_HIT : describeChange(lastGoal!, key === START ? undefined : s, plan!.states[n.key]!, lowLevel)) : st.action === "Vaal Orb" ? "misses: the item is corrupted and can't be changed again, start over" : "the item can no longer reach the goal: start over" }))
    .sort((a, b) => b.p - a.p);
  // merge identical texts for the static list; keep separate buttons when they lead to different states
  return `<div class="step">
    <ul class="item">${item.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
    <p class="do">Next: <b>${esc(st.action)}</b></p>
    <p class="hint">${cost ? `Uses ${cost}. ` : "Free. "}Expected cost from here to finish: ${div(st.value)} div.</p>
    ${st.flags.length ? `<p class="flags">⚠ ${st.flags.map(esc).join(" · ")}</p>` : ""}
    <div class="outcomes">${outs.map((o) => clickable
      ? `<button class="outcome" data-k="${esc(o.key)}"><span>${esc(o.text)}</span><span class="p">${pct(o.p)}</span></button>`
      : `<div class="outcome" style="padding:6px 10px;border-radius:7px"><span>${esc(o.text)}</span><span class="p">${pct(o.p)}</span></div>`).join("")}</div>
  </div>`;
}
function renderTracker() {
  const hist = history.length ? `<p class="history">Step ${history.length + 1} · <button class="link" id="undo">↶ undo last</button> <button class="link" id="restart">restart</button></p>` : "";
  $("now").innerHTML = hist + stepHtml(current, true);
  $("now").querySelectorAll<HTMLButtonElement>("button.outcome").forEach((b) => b.addEventListener("click", () => { history.push(current); current = b.dataset.k!; renderTracker(); }));
  document.getElementById("undo")?.addEventListener("click", () => { current = history.pop() ?? START; renderTracker(); });
  document.getElementById("restart")?.addEventListener("click", () => { current = START; history = []; renderTracker(); });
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
  if (plan.policy[k] || plan.states[k]) { history.push(current); current = k; renderTracker(); return; }
  pendingJump = k;
  solve([s]);
});

function renderSituations() {
  if (!guide) return;
  const card = (sit: Guide["situations"][number]) => `<div class="sit"><p class="hint">Reached in ${pct(sit.visitChance)} of crafts</p>${stepHtml(sit.key, false)}</div>`;
  const top = [...guide.situations].sort((a, b) => b.visitChance - a.visitChance).slice(0, 12).map((x) => x.key);
  const main = guide.situations.filter((x) => top.includes(x.key));
  const rest = guide.situations.filter((x) => !top.includes(x.key));
  $("situations").innerHTML = main.map(card).join("") +
    (rest.length ? `<details class="advanced"><summary>${rest.length} less common situations</summary>${rest.map(card).join("")}</details>` : "");
}
