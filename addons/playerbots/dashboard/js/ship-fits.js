import { translator } from "./i18n.js";
const tr = translator("ship-fits");

// Settings > Ship fits: per corporation, its ship style (makers and weapons)
// and its own fits for each role, entered by hand, imported from EVE (EFT or
// ship DNA) or suggested by the brain. Pilots of that corporation buy and fly
// these instead of the usual ladder.

import { getJSON, postJSON } from "./api.js";
import { esc, isk, toast, confirmDialog, icon } from "./ui.js";

const ROLE_LABEL = { mining: tr("Mining"), trade: tr("Hauling (trade)"), exploration: tr("Exploration"), security: tr("Security (ratting)"), piracy: tr("Piracy"), sovereignty: tr("Sovereignty"), logistics: tr("Logistics"), "mining-command": tr("Mining command"), "ore-hauler": tr("Mining command: ore hauler"), salvage: tr("Salvage") };
const JOB_LABEL = { all: tr("Every job"), combat: tr("Combat (security, piracy, sovereignty)"), security: tr("Security"), piracy: tr("Piracy"), mining: tr("Mining"), hauling: tr("Hauling") };

let host = null;
let loadSummaryRef = null;
let corporationID = 0;
let role = "mining";
let data = null;
let pollTimer = null;
let shipsJob = "all";

function wantedCorp() {
  try { return Number(sessionStorage.getItem("shipFitsCorp")) || 0; } catch { return 0; }
}
function rememberCorp(id) {
  try { sessionStorage.setItem("shipFitsCorp", String(id)); } catch { /* this visit only */ }
}

function fitText(rung) {
  const drones = rung.drones && rung.drones.length ? (" " + tr("· drones: {0}", rung.drones.join(", "))) : "";
  const counts = new Map();
  for (const name of rung.charges || []) counts.set(name, (counts.get(name) || 0) + 1);
  const charges = counts.size ? (" " + tr("· charges: {0}", [...counts].map(([name, n]) => `${n}x ${name}`).join(", "))) : "";
  return `${rung.modules.join(", ") || tr("no modules")}${drones}${charges}`;
}

function rungRow(rung, index, editable) {
  const source = { brain: "Brain", import: tr("Imported"), manual: tr("By hand") }[rung.source] || "";
  return `<tr><td>${index + 1}</td><td><strong>${esc(rung.hull)}</strong>${rung.name ? `<span class="sub">${esc(rung.name)}</span>` : ""}</td>
    <td class="small">${esc(fitText(rung))}</td><td class="num">${rung.minBalance ? isk(rung.minBalance) : "—"}</td>
    <td>${editable ? `<span class="muted small">${esc(source)}</span>` : ""}</td>
    <td class="actions">${editable ? `<button type="button" class="btn small ghost" data-fit="up" data-index="${index}" aria-label="${tr("Move up")}" title="${tr("Earlier in the ladder")}"${index ? "" : " disabled"}>${icon("upgrade", { size: 16 })}</button><button type="button" class="btn small ghost" data-fit="remove" data-index="${index}" aria-label="${tr("Remove")}">${icon("close", { size: 16 })}</button>` : ""}</td></tr>`;
}

function styleHtml(info) {
  if (!info) return "";
  const choices = [...info.makers.map((m) => [m.id, tr("{0} ships", m.label)]), ...info.weapons.map((w) => [w.id, tr("with {0}", w.label)])];
  return `<div class="panel"><div class="panel-head"><div><h2>${tr("{0}Ship style", icon("ship"))}</h2><p>${tr("The makers and weapons this corporation's pilots fly. They get real community fits on those hulls. A role with its own fits below uses those instead.")}</p></div></div>
  <div class="panel-body">
    ${info.current.length ? info.current.map((row) => `<div class="strip order-row"><strong>${esc(row.text)}</strong>${row.source === "race" ? "" : `<button class="btn small ghost" type="button" data-style="clear" data-job="${esc(row.job)}" aria-label="${tr("Clear {0}", esc(row.job))}">${icon("close", { size: 16 })}</button>`}</div>`).join("")
      : `<p class="muted mb-8">${tr("The usual doctrine: pilots fly what their race, skills and wallet suggest.")}</p>`}
    <div class="subform">
      <select class="field" data-style="job" aria-label="${tr("Job")}">${info.jobs.map((job) => `<option value="${esc(job)}"${job === shipsJob ? " selected" : ""}>${esc(JOB_LABEL[job] || job)}</option>`).join("")}</select>
      <input class="field minw-280" type="text" list="fit-style-choices" data-style="styles" placeholder="${tr("e.g. gallente drones, or concord")}" aria-label="${tr("Ship makers and weapons")}">
      <datalist id="fit-style-choices">${choices.map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join("")}</datalist>
      <button class="btn primary" type="button" data-style="set">${icon("check")}<span>${tr("Set")}</span></button>
    </div>
    <p class="muted small mt-4">${tr("Makers (factions): {0}. Weapons: {1}. Security and piracy pilots fly only the named makers' hulls. Bot corporations without a setting choose their own; yours is never changed.", esc(info.makers.map((m) => m.id).join(", ")), esc(info.weapons.map((w) => w.id).join(", ")))}</p>
    <div class="toolbar mt-10"><button type="button" class="btn" data-fit="reroll-all">${icon("brain")}<span>${tr("Reroll every role from this style")}</span></button>
      <span class="muted small">${tr("The brain suggests new fits for each role, one role at a time; nothing changes until you add them.")}</span></div>
  </div></div>`;
}

function suggestionHtml(entry) {
  const s = entry.suggestion;
  if (!s) return "";
  if (s.status === "queued") return `<div class="notice info mt-10">${tr("{0} Waiting its turn for the brain.", icon("brain"))}</div>`;
  if (s.status === "thinking") return `<div class="notice info mt-10">${tr("{0} The brain is choosing fits{1}… (asked {2})", icon("brain"), s.request ? (" " + tr("for “{0}”", esc(s.request))) : "", esc(new Date(s.at).toLocaleTimeString()))}</div>`;
  if (s.status === "failed") return `<div class="notice bad mt-10">${esc(s.error || tr("The brain gave no fits."))} <button type="button" class="btn small ghost" data-fit="reroll">${tr("Try again")}</button> <button type="button" class="btn small ghost" data-fit="dismiss">${tr("Dismiss")}</button></div>`;
  return `<div class="panel mt-10"><div class="panel-head"><div><h2>${tr("{0}Suggested by the brain", icon("brain"))}</h2><p>${s.request ? (tr("For “{0}”.", esc(s.request)) + " ") : ""}${esc(s.note || tr("Checked against the game data, a pilot's CPU and powergrid, and the ship style."))}</p></div></div>
    <div class="panel-body"><table class="table"><thead><tr><th></th><th>${tr("Hull")}</th><th>${tr("Fit")}</th><th class="num">${tr("Wallet")}</th><th>${tr("Check")}</th></tr></thead><tbody>
    ${s.fits.map((fit, index) => {
      const ok = !fit.unknown.length && fit.fitsCpuPg !== false && fit.matchesStyle !== false;
      const base = fit.unknown.length ? tr("Unknown ship: {0}", fit.unknown.join(", ")) : fit.fitsCpuPg === false ? tr("Over CPU or powergrid") : fit.matchesStyle === false ? tr("Not the style asked for") : fit.fitsCpuPg === true ? tr("Fits") : tr("Not checked");
      const check = (fit.leftOut || []).length ? tr("{0} (left out, not in the game: {1})", base, fit.leftOut.join(", ")) : base;
      return `<tr><td><input type="checkbox" data-pick="${index}"${ok ? " checked" : " disabled"} aria-label="${tr("Use this fit")}"></td><td><strong>${esc(fit.hull)}</strong><span class="sub">${esc(fit.name)}</span></td><td class="small">${esc(fitText(fit))}</td><td class="num">${fit.minBalance ? isk(fit.minBalance) : "—"}</td><td><span class="state ${ok ? "good" : "bad"}">${esc(check)}</span></td></tr>`;
    }).join("")}</tbody></table>
    <div class="toolbar mt-10"><button type="button" class="btn primary" data-fit="accept">${icon("check")}<span>${tr("Add the ticked fits")}</span></button><button type="button" class="btn" data-fit="replace">${icon("refresh")}<span>${tr("Replace the ladder with them")}</span></button><button type="button" class="btn ghost" data-fit="reroll">${icon("brain")}<span>${tr("Reroll")}</span></button><button type="button" class="btn ghost" data-fit="dismiss">${tr("Dismiss")}</button></div></div></div>`;
}

function rolesHtml() {
  const entry = data.roles.find((row) => row.role === role) || data.roles[0];
  const own = entry.corp || [];
  const usualRows = entry.replaceUsual ? "" : (entry.usual || []).map((rung, index) => rungRow({ ...rung, drones: [] }, index, false)).join("");
  return `<div class="panel"><div class="panel-head"><div><h2>${tr("{0}Fits by role", icon("list"))}</h2><p>${tr("The corporation's own fits are added to the usual ladder, cheapest first: pilots buy the best fit they can fly and afford, then climb. Replace keeps only the corporation's fits. Every fit is bought on the market (or built by the corporation) and needs the skills. Up to {0} corporation fits per role.", data.maxRungs)}</p></div></div>
  <div class="panel-body">
    <nav class="tabs" aria-label="${tr("Roles")}">${data.roles.map((row) => `<button type="button" data-role="${esc(row.role)}" class="${row.role === role ? "active" : ""}" aria-pressed="${row.role === role}">${esc(ROLE_LABEL[row.role] || row.role)}${row.corp.length ? ` <span class="chip">${row.corp.length}</span>` : ""}</button>`).join("")}</nav>
    <p class="muted small mt-10">${tr("Set to fly: {0}.", entry.styleText ? esc(entry.styleText) : tr("anything (no ship style for this role)"))}</p>
    <h3 class="section-label">${tr("This corporation's fits")}</h3>
    <table class="table"><thead><tr><th>#</th><th>${tr("Hull")}</th><th>${tr("Fit")}</th><th class="num">${tr("Wallet first")}</th><th></th><th></th></tr></thead><tbody>
      ${own.length ? own.map((rung, index) => rungRow(rung, index, true)).join("") : `<tr><td colspan="6" class="muted">${tr("None yet: pilots fly the usual ladder below.")}</td></tr>`}
    </tbody></table>
    ${own.length ? `<div class="toolbar mt-10">
      <label class="check"><input type="checkbox" data-fit="replace-usual"${entry.replaceUsual ? " checked" : ""}> ${tr("Replace the usual ladder (fly only the corporation's fits)")}</label>
      <button type="button" class="btn ghost" data-fit="clear">${icon("refresh")}<span>${tr("Remove the corporation's fits")}</span></button></div>` : ""}
    <h3 class="section-label">${entry.replaceUsual ? tr("Usual ladder (replaced)") : tr("Usual ladder (kept)")}</h3>
    ${entry.replaceUsual ? `<p class="muted small">${tr("Not flown while the corporation's fits replace it.")}</p>` : `<table class="table"><thead><tr><th>#</th><th>${tr("Hull")}</th><th>${tr("Fit")}</th><th class="num">${tr("Wallet first")}</th><th></th><th></th></tr></thead><tbody>${usualRows || `<tr><td colspan="6" class="muted">${tr("No usual ladder for this role.")}</td></tr>`}</tbody></table>`}
    ${suggestionHtml(entry)}
    <div class="form-grid mt-14">
      <label class="stack wide">${tr("Ask the brain for fits, in your own words")}
        <textarea class="field" rows="2" id="fit-request" maxlength="300" placeholder="${tr("e.g. I want CONCORD ships with autocannons for security")}"></textarea></label>
    </div>
    <div class="toolbar mt-10">
      <button type="button" class="btn primary" data-fit="request">${icon("brain")}<span>${tr("Build these")}</span></button>
      <button type="button" class="btn" data-fit="reroll">${icon("refresh")}<span>${tr("Reroll from the ship style")}</span></button>
    </div>
    <p class="muted small mt-4">${tr("Name makers (CONCORD, Gallente, navy, Guristas…), weapons (autocannons, drones, missiles…) and a role (security, mining, hauling…); without a role it is for the tab you are on. Fits that are not what you asked for are marked and cannot be added. Adding them also sets that role's ship style. The brain needs to be set up (News and brain).")}</p>
    <div class="form-grid mt-14">
      <label class="stack wide">${tr("Import a fit from EVE (EFT text from the fitting window's Copy, or ship DNA)")}
        <textarea class="field" rows="7" id="fit-import" spellcheck="false" placeholder="[Venture, Starter]&#10;Miner I&#10;Miner I&#10;1MN Afterburner I&#10;&#10;Hobgoblin I x2"></textarea></label>
      <label class="stack">${tr("Wallet first (M ISK)")}<input class="field" type="number" min="0" step="1" id="fit-min" value="0"></label>
    </div>
    <div class="toolbar mt-10">
      <button type="button" class="btn primary" data-fit="import">${icon("check")}<span>${tr("Add imported fit")}</span></button>
    </div>
  </div></div>`;
}

const CAPITAL_LABEL = { freighter: tr("Freighter"), "jump-freighter": tr("Jump freighter"), rorqual: "Rorqual", carrier: tr("Carrier"), fax: tr("Force auxiliary"), dread: tr("Dreadnought"), super: tr("Supercarrier"), titan: tr("Titan") };

function capitalsHtml(info) {
  if (!info) return "";
  const rows = Object.entries(info.kinds).map(([kind, state]) => `<tr><td>${esc(CAPITAL_LABEL[kind] || kind)}</td><td class="${state === "allowed" ? "" : "muted"}">${esc(state === "allowed" ? tr("Allowed") : state)}</td></tr>`).join("");
  return `<div class="panel"><div class="panel-head"><div><h2>${tr("{0}Capitals", icon("ship"))}</h2><p>${tr("Freighters, Rorquals, carriers, dreadnoughts, force auxiliaries, supercarriers and titans this corporation may fly. They defend home and structures; carriers rat around home.")}</p></div></div>
  <div class="panel-body">
    <div class="subform">
      <label class="small" for="cap-limit">${tr("Capital limit")}</label>
      <input class="field" id="cap-limit" type="number" min="0" max="200" step="1" value="${Number(info.limit)}" aria-label="${tr("Capital limit")}">
      <button class="btn primary" type="button" data-fit="capital-limit">${icon("check")}<span>${tr("Set")}</span></button>
      <span class="muted small">${tr("{0} flying now · {1} pilots · default {2}", Number(info.flying), Number(info.members), Number(info.defaultLimit))}</span>
    </div>
    <div class="table-wrap mt-10"><table class="table"><tbody>${rows}</tbody></table></div>
  </div></div>`;
}

function draw() {
  if (!host || !host.isConnected) return;
  host.innerHTML = data ? `${styleHtml(data.shipStyles)}${capitalsHtml(data.capitals)}${rolesHtml()}` : `<p class="muted">${tr("Choose a corporation.")}</p>`;
  const thinking = data && data.roles.some((row) => row.suggestion && ["thinking", "queued"].includes(row.suggestion.status));
  clearTimeout(pollTimer);
  if (thinking) pollTimer = setTimeout(() => void load(), 5_000);
}

async function load() {
  if (!corporationID || !host || !host.isConnected) return;
  try { data = await getJSON(`/api/ship-fits?corporationID=${corporationID}`); } catch (error) { host.innerHTML = `<p class="muted">${tr("Ship fits are not available: {0}", esc(error.message))}</p>`; return; }
  draw();
}

async function run(body, after = null) {
  try {
    const result = await postJSON("/api/ship-fits", { corporationID, role, ...body });
    toast(result.message || tr("Done."), "good");
    // A request that names another role opens that role.
    if (result.role && result.role !== role) role = result.role;
    if (after) after();
  } catch (error) { toast(error.message, "bad"); }
  await load();
}

async function corp(action, args) {
  try {
    const result = await postJSON("/api/corp-command", { corporationID, action, args });
    toast(result.message || tr("Done."), "good");
  } catch (error) { toast(error.message, "bad"); }
  await load();
}

function wire() {
  host.addEventListener("click", async (event) => {
    const roleButton = event.target.closest("[data-role]");
    if (roleButton) { role = roleButton.dataset.role; return void draw(); }
    const style = event.target.closest("button[data-style]");
    if (style) {
      if (style.dataset.style === "clear") return void corp("ships-clear", { job: style.dataset.job });
      const styles = String(host.querySelector('[data-style="styles"]').value || "").split(/[\s,]+/).filter(Boolean);
      if (!styles.length) return toast(tr("Name at least one maker or weapon, e.g. gallente."), "bad");
      return void corp("ships-set", { job: shipsJob, styles });
    }
    const button = event.target.closest("button[data-fit]");
    if (!button) return;
    const entry = data.roles.find((row) => row.role === role);
    const own = (entry && entry.corp) || [];
    const action = button.dataset.fit;
    if (action === "import") {
      const text = host.querySelector("#fit-import").value;
      if (!text.trim()) return toast(tr("Paste a fit first."), "bad");
      return void run({ action: "import", text, minBalanceM: Number(host.querySelector("#fit-min").value) || 0 });
    }
    if (action === "capital-limit") return void run({ action: "capital-limit", limit: Number(host.querySelector("#cap-limit").value) });
    if (action === "reroll") return void run({ action: "suggest", reroll: true });
    if (action === "reroll-all") return void run({ action: "reroll-all" });
    if (action === "request") {
      const request = host.querySelector("#fit-request").value.trim();
      if (!request) return toast(tr("Say what you want, e.g. CONCORD ships with autocannons for security."), "bad");
      return void run({ action: "suggest", request });
    }
    if (action === "dismiss") return void run({ action: "dismiss" });
    if (action === "accept" || action === "replace") {
      const indexes = [...host.querySelectorAll("[data-pick]:checked")].map((box) => Number(box.dataset.pick));
      if (!indexes.length) return toast(tr("Tick at least one fit."), "bad");
      if (action === "replace" && own.length && !(await confirmDialog(tr("Replace fits"), tr("Replace this corporation's {0} fits with the ticked ones?", ROLE_LABEL[role] || role), tr("Replace")))) return;
      return void run({ action: "accept", indexes, replace: action === "replace" });
    }
    if (action === "clear") {
      if (!(await confirmDialog(tr("Remove fits"), tr("Remove this corporation's {0} fits? Pilots fly the usual ladder from their next refit.", ROLE_LABEL[role] || role), tr("Remove fits")))) return;
      return void run({ action: "clear" });
    }
    const index = Number(button.dataset.index);
    const rungs = own.slice();
    if (action === "remove") rungs.splice(index, 1);
    if (action === "up" && index > 0) [rungs[index - 1], rungs[index]] = [rungs[index], rungs[index - 1]];
    return void run({ action: "set", rungs });
  });
  host.addEventListener("change", (event) => {
    if (event.target.dataset.style === "job") shipsJob = event.target.value;
    if (event.target.dataset.fit === "replace-usual") void run({ action: "replace-usual", replace: event.target.checked });
  });
}

export async function renderShipFits(target, loadSummary) {
  host = target;
  loadSummaryRef = loadSummary;
  if (!host) return;
  let corps = [];
  try { corps = [...((await loadSummaryRef(false)).corporations || [])].filter((c) => c.botCount > 0).sort((a, b) => a.corporationName.localeCompare(b.corporationName)); } catch { corps = []; }
  if (!corps.length) { host.innerHTML = `<p class="muted">${tr("No bot corporations yet.")}</p>`; return; }
  const wanted = wantedCorp();
  corporationID = corps.some((c) => c.corporationID === wanted) ? wanted : corporationID && corps.some((c) => c.corporationID === corporationID) ? corporationID : corps[0].corporationID;
  const shell = document.createElement("div");
  shell.innerHTML = `<div class="toolbar mb-8"><label class="stack">${tr("Corporation")}<select class="field minw-280" id="fit-corp">${corps.map((c) => `<option value="${c.corporationID}"${c.corporationID === corporationID ? " selected" : ""}>${esc(c.corporationName)} [${esc(c.ticker)}]</option>`).join("")}</select></label></div><div id="fit-body"></div>`;
  host.replaceChildren(shell);
  shell.querySelector("#fit-corp").addEventListener("change", (event) => {
    corporationID = Number(event.target.value) || 0;
    rememberCorp(corporationID);
    data = null;
    void load();
  });
  host = shell.querySelector("#fit-body");
  wire();
  await load();
}
