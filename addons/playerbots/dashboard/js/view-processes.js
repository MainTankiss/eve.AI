import { enumText } from "./i18n.js";
import { translator, englishOnly } from "./i18n.js";
const tr = translator("view-processes");

// Processes: what carries the bots, at a glance. Overview (the default) is a
// set of tiles that glow by state with one number each; Advanced lists every
// part line by line with all its numbers. Refreshes every 3 s while open.

import { getJSON } from "./api.js";
import { $, esc, icon, num, pageHead, notice, sparkline, rel, verdict, devBlock, devToggle } from "./ui.js";
import { prefs } from "./prefs.js";

const REFRESH_MS = 3_000;
const HISTORY = 40;
const history = new Map(); // node id -> [first metric value]
let timer = null;
let last = null;
let devListenerBound = false;
let mode = "overview";
try { mode = localStorage.getItem("playerbots.processes.mode") === "advanced" ? "advanced" : "overview"; } catch { mode = "overview"; }

const KIND_LABEL = { process: tr("process"), thread: tr("thread"), container: tr("container"), module: tr("part") };
const STATE_LABEL = { ok: tr("running"), busy: tr("busy"), idle: tr("idle"), down: tr("down") };
// What each tile shows: its icon, its headline number, and a short label.
const TILE = {
  server: { icon: "cpu", metric: "loop p95", label: tr("game loop delay") },
  director: { icon: "briefcase", metric: "working", label: tr("pilots working") },
  "director-planner": { icon: "list", metric: "ready", label: tr("idle pilots ready") },
  scheduler: { icon: "clock", metric: "steps/min", label: tr("steps a minute") },
  space: { icon: "ship", metric: "in space", label: tr("bots in space") },
  threats: { icon: "shield", metric: "sighted", label: tr("big ships sighted") },
  compute: { icon: "layers", metric: "threads", label: tr("threads") },
  saves: { icon: "inbox", metric: null, label: tr("saves every 2 s") },
  brain: { icon: "brain", metric: "replies", label: tr("replies in local") },
  addon: { icon: "bolt", metric: null, label: tr("dashboard and add-on cycle") },
  territory: { icon: "world", metric: null, label: tr("intel map") },
};

function flatten(nodes, out = []) {
  for (const item of nodes || []) { out.push(item); flatten(item.children, out); }
  return out;
}

function remember(nodes) {
  for (const item of flatten(nodes)) {
    const first = (item.metrics || []).find((m) => Number.isFinite(Number(m.value)));
    if (!first) continue;
    const list = history.get(item.id) || [];
    list.push(Number(first.value));
    while (list.length > HISTORY) list.shift();
    history.set(item.id, list);
  }
}

function metricValue(item, label) {
  const found = (item.metrics || []).find((m) => m.label === label);
  return found ? found : null;
}

function valueHtml(m) {
  const n = Number(m.value);
  return Number.isFinite(n) ? `${num(n)}${m.unit ? `<small>${esc(m.unit)}</small>` : ""}` : esc(m.value);
}

// ------------------------------------------------------------- overview
function tile(item, big = false) {
  const spec = TILE[item.id] || { icon: "activity", metric: null, label: "" };
  const headline = spec.metric ? metricValue(item, spec.metric) : null;
  return `<div class="ptile state-${esc(item.state)}${big ? " ptile-big" : ""}" title="${esc(enumText(item.why) || "")}">
    <div class="ptile-top"><span class="ptile-icon">${icon(spec.icon, { size: 18 })}</span><span class="ptile-name">${esc(enumText(item.name))}</span><span class="ptile-dot" aria-label="${esc(STATE_LABEL[item.state] || item.state)}"></span></div>
    <div class="ptile-value">${headline ? valueHtml(headline) : `<span class="ptile-word">${esc(STATE_LABEL[item.state] || item.state)}</span>`}</div>
    <div class="ptile-label">${esc(headline ? spec.label : spec.label || "")}</div>
    <p class="ptile-why">${esc(enumText(item.why) || "")}</p>
  </div>`;
}

function overviewHtml(data) {
  const all = flatten(data.tree);
  const server = data.tree.find((n) => n.id === "server");
  const inside = server ? flatten(server.children) : [];
  const outside = data.tree.filter((n) => n.id !== "server");
  const busy = all.filter((n) => n.state === "busy");
  const down = all.filter((n) => n.state === "down");
  const head = down.length
    ? verdict("bad", tr("{0} part{1} down", down.length, englishOnly(down.length === 1 ? " is" : "s are")), down.map((n) => `${n.name}: ${n.why}`).join(" "))
    : busy.length
      ? verdict("warn", tr("Running; {0} part{1} busy", busy.length, englishOnly(busy.length === 1 ? " is" : "s are")), busy.map((n) => n.name).join(", ") + ".")
      : verdict("good", tr("Everything is running smoothly"), server ? server.why : "");
  return `${head}
    <div class="pgroup"><div class="pgroup-head">${tr("{0}EveJS server", icon("cpu", { size: 16 }))}<span>${tr("one game thread, with these parts")}</span></div>
      <div class="ptiles">${server ? tile(server, true) : ""}${inside.map((n) => tile(n)).join("")}</div></div>
    <div class="pgroup"><div class="pgroup-head">${tr("{0}Containers", icon("layers", { size: 16 }))}<span>${tr("separate processes next to the server")}</span></div>
      <div class="ptiles">${outside.map((n) => tile(n)).join("")}</div></div>`;
}

// ------------------------------------------------------------- advanced
function box(item) {
  const spark = history.get(item.id) || [];
  const first = (item.metrics || []).find((m) => Number.isFinite(Number(m.value)));
  return `<li class="ptree-item">
    <div class="ptree-box state-${esc(item.state)}">
      <div class="ptree-head"><span class="ptree-dot" aria-hidden="true"></span><strong>${esc(enumText(item.name))}</strong>
        <span class="ptree-kind">${esc(KIND_LABEL[item.kind] || item.kind)}</span><span class="ptree-state">${esc(STATE_LABEL[item.state] || item.state)}</span></div>
      <p class="ptree-why">${esc(enumText(item.why) || "")}</p>
      ${(item.metrics || []).length ? `<div class="ptree-metrics">${item.metrics.map((m) => `<span><em>${esc(enumText(m.label))}</em>${valueHtml(m)}</span>`).join("")}</div>` : ""}
      ${spark.length > 1 && first ? `<div class="ptree-spark" title="${tr("{0}, last {1} readings", esc(first.label), spark.length)}">${sparkline(spark, { width: 180, height: 22 })}</div>` : ""}
    </div>
    ${(item.children || []).length ? `<ul class="ptree">${item.children.map(box).join("")}</ul>` : ""}
  </li>`;
}

function draw(data) {
  const host = $("ptree-host");
  if (!host) return;
  if (!data || !Array.isArray(data.tree)) { host.innerHTML = notice(tr("The server did not send the process view."), ""); return; }
  last = data;
  remember(data.tree);
  host.innerHTML = (mode === "advanced"
    ? `<ul class="ptree ptree-root">${data.tree.map(box).join("")}</ul>`
    : overviewHtml(data)) + (prefs().developer ? devBlock(tr("Raw process data"), data) : "");
  const stamp = $("ptree-stamp");
  if (stamp) stamp.textContent = tr("Updated {0}", rel(data.at));
}

// One request at a time: a slow server (answers taking 20 s and more) piled
// a new request every 3 seconds on top of the last until the browser's
// connections to the dashboard were all waiting and no other page loaded.
let inFlight = false;
async function refresh() {
  if (!$("ptree-host")) { clearInterval(timer); timer = null; return; }
  if (document.hidden || inFlight) return;
  inFlight = true;
  try { await refreshOnce(); } finally { inFlight = false; }
}

async function refreshOnce() {
  try { draw(await getJSON("/api/processes")); } catch (error) {
    const host = $("ptree-host");
    if (host && !last) host.innerHTML = notice(tr("Could not load the process view: {0}", esc(error.message)), "");
  }
}

function setMode(next) {
  mode = next;
  try { localStorage.setItem("playerbots.processes.mode", mode); } catch { /* per-visit only */ }
  for (const button of document.querySelectorAll("[data-pmode]")) button.setAttribute("aria-pressed", String(button.dataset.pmode === mode));
  if (last) draw(last);
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: tr("Processes"), href: "#processes" }]);
  const actions = `<span class="head-actions"><span class="seg" role="group" aria-label="${tr("View")}">
      <button type="button" data-pmode="overview" aria-pressed="${mode === "overview"}">${tr("Overview")}</button>
      <button type="button" data-pmode="advanced" aria-pressed="${mode === "advanced"}">${tr("Advanced")}</button></span>
    ${devToggle(prefs().developer)}<span class="muted" id="ptree-stamp">${last ? tr("Updated {0}", esc(rel(last.at))) : tr("Loading…")}</span></span>`;
  $("view").innerHTML = `${pageHead("cpu", tr("Processes"), tr("What carries the bots, how busy each part is, and why. Updates every 3 seconds."), actions)}
    <div id="ptree-host">${tr("{0} Loading…", icon("refresh"))}</div>`;
  for (const button of document.querySelectorAll("[data-pmode]")) button.addEventListener("click", () => setMode(button.dataset.pmode));
  if (!devListenerBound) {
    devListenerBound = true;
    document.addEventListener("playerbots:developer", () => { if ($("ptree-host") && last) draw(last); });
  }
  if (last) draw(last);
  await refresh();
  if (!timer) timer = setInterval(refresh, REFRESH_MS);
}
