import { translator } from "./i18n.js";
const tr = translator("view-corporations");

// Corporations: list of bot corporations and a detail page per corporation
// with its HQ, orders, priorities, roster and command log.

import { getJSON, postJSON, corpCommand, botCommand } from "./api.js";
import { $, esc, num, stateBar, stateTag, when, toast, confirmDialog, coalesce, replaceKeepingFocus, corpLogo, corporationLogos, hasCorporationLogo, setCorporationLogos, pageHead, icon, emptyState, notice, skeleton, isk, STATE_ORDER, STATE_LABELS } from "./ui.js";
import { remember } from "./prefs.js";
import { createRoster, loadRoster, rosterHtml, bindRoster } from "./roster.js";

let ctxRef = null;
let listSort = "size";
let detail = null;
let roster = null;
let priorityDraft = null;
let priorityDirty = false;
let hqDraft = "";
let voiceDraft = null;
let workMode = "auto";
let workTrips = 1;
let listFilter = "";
let detailTab = "overview";

function statesFor(counts = {}) {
  return STATE_ORDER.map((id) => ({ id, label: STATE_LABELS[id], count: Number(counts[id]) || 0 }));
}

// ------------------------------------------------------------------ list

function corpAvatar(c, size = 40) {
  return corpLogo(c.corporationID, size) || `<span class="corp-logo ph" style="width:${size}px;height:${size}px">${esc((c.ticker || "?").slice(0, 3))}</span>`;
}

function listRows(corps) {
  return corps.map((c) => `<tr class="clickable" data-corp="${c.corporationID}" tabindex="0">
      <td><div class="corp-name">${corpAvatar(c)}<span><strong>${esc(c.corporationName)}</strong> <span class="muted">[${esc(c.ticker)}]</span><span class="sub">${esc(c.allianceName || tr("No alliance"))} · ${esc((c.specialties || []).join(", "))}</span></span></div></td>
      <td class="num"><strong>${num(c.botCount)}</strong><span class="sub">${tr("{0} / {1} members", num(c.memberCount), c.memberLimit ? num(c.memberLimit) : "∞")}</span></td>
      <td class="minw-180">${stateBar(statesFor(c.stateCounts), { small: true })}<span class="sub">${STATE_ORDER.filter((s) => (c.stateCounts || {})[s]).map((s) => `${STATE_LABELS[s]} ${num(c.stateCounts[s])}`).join(" · ")}</span></td>
      <td>${c.topActivity ? `${esc(c.topActivity.label)} <span class="muted">${num(c.topActivity.count)}</span>` : `<span class="muted">—</span>`}</td>
      <td><div class="chips">${(c.priorities || []).map((p) => `<span class="chip">${esc(p.label)}</span>`).join("") || `<span class="muted">${tr("Default order")}</span>`}</div></td>
      <td>${c.held ? `<span class="state warn">${tr("Recalled to HQ")}</span>` : c.recalledPilots ? `<span class="state warn">${tr("{0} recalled", num(c.recalledPilots))}</span>` : `<span class="muted">—</span>`}</td>
    </tr>`).join("");
}

async function renderList(fresh) {
  const summary = await ctxRef.loadSummary(false);
  if (fresh) ctxRef.setCrumbs([{ label: tr("Corporations") }]);
  const all = [...(summary.corporations || [])].filter((c) => c.botCount > 0);
  const words = listFilter.toLowerCase().split(/\s+/).filter(Boolean);
  const corps = all.filter((c) => words.every((word) => `${c.corporationName} ${c.ticker} ${c.allianceName || ""} ${(c.specialties || []).join(" ")}`.toLowerCase().includes(word)));
  const idle = (c) => { const s = c.stateCounts || {}; const total = Object.values(s).reduce((a, b) => a + b, 0) || 1; return ((s.idle || 0) + (s.paused || 0) + (s.standby || 0) + (s.cooling || 0)) / total; };
  corps.sort(listSort === "name" ? (a, b) => a.corporationName.localeCompare(b.corporationName)
    : listSort === "idle" ? (a, b) => idle(b) - idle(a) || b.botCount - a.botCount
      : (a, b) => b.botCount - a.botCount || a.corporationName.localeCompare(b.corporationName));
  const table = `<div class="table-wrap"><table>
    <thead><tr><th>${tr("Corporation")}</th><th class="num">${tr("Pilots")}</th><th>${tr("What they are doing")}</th><th>${tr("Top job")}</th><th>${tr("Priorities")}</th><th>${tr("Orders")}</th></tr></thead>
    <tbody>${listRows(corps)}</tbody></table></div>
    ${corps.length ? "" : all.length ? emptyState("search", tr("No corporation matches"), tr("Try another name or ticker.")) : emptyState("corporations", tr("No bot corporations yet"), tr("They are founded as the roster is seeded."))}`;
  if (!fresh && $("corp-list")) {
    $("corp-list").innerHTML = table;
    $("corp-count").textContent = tr("{0} bot corporations · {1} pilots. Open one to see its pilots and give orders.", num(all.length), num(all.reduce((sum, c) => sum + c.botCount, 0)));
    return;
  }
  $("view").innerHTML = `
  ${pageHead("corporations", tr("Corporations"), `<span id="corp-count">${tr("{0} bot corporations · {1} pilots. Open one to see its pilots and give orders.", num(all.length), num(all.reduce((sum, c) => sum + c.botCount, 0)))}</span>`)}
  <div class="panel">
    <div class="panel-head"><div class="toolbar">
      <input class="field" type="search" id="corp-filter" placeholder="${tr("Find a corporation, ticker or alliance")}" value="${esc(listFilter)}" aria-label="${tr("Find a corporation")}" class="minw-280">
      <select class="field" id="corp-sort" aria-label="${tr("Sort by")}"><option value="size"${listSort === "size" ? " selected" : ""}>${tr("Most pilots")}</option><option value="idle"${listSort === "idle" ? " selected" : ""}>${tr("Most not working")}</option><option value="name"${listSort === "name" ? " selected" : ""}>${tr("Name")}</option></select>
    </div></div>
    <div id="corp-list">${table}</div>
  </div>`;
  $("corp-sort").addEventListener("change", (event) => { listSort = event.target.value; void renderList(false); });
  $("corp-filter").addEventListener("input", (event) => { listFilter = event.target.value; void renderList(false); });
  const open = (row) => { if (row) location.hash = `#corporations/${row.dataset.corp}`; };
  $("corp-list").addEventListener("click", (event) => open(event.target.closest("[data-corp]")));
  $("corp-list").addEventListener("keydown", (event) => { if (event.key === "Enter") open(event.target.closest("[data-corp]")); });
}

// ---------------------------------------------------------------- detail

function orderLabel(o) {
  if (o.kind === "recall") {
    const who = o.scope === "selected" ? tr("{0} selected pilot(s)", num(o.pilots || o.total)) : tr("whole corporation");
    if (o.status === "running") return [`travelling`, tr("Recalling ({0})", o.scope === "selected" ? tr("selected pilots") : tr("whole corporation"))];
    if (o.status === "holding") return ["paused", tr("Holding at HQ: {0}{1}", who, o.released ? tr(", {0} released", num(o.released)) : "")];
    if (o.status === "expired") return ["holding", tr("Recall timed out: {0}", who)];
    return ["idle", tr("Recall {0}: {1}", o.status, who)];
  }
  if (o.status === "running") return ["working", tr("Work order: {0}", o.mode)];
  return ["idle", tr("Work order saved ({0}), {1} pilot(s) still to start", o.mode, num(o.pending))];
}

function ordersHtml() {
  const orders = detail.orders || [];
  return `<div class="panel-head"><div><h2>${tr("{0}Orders", icon("bolt"))}</h2><p>${tr("For the whole corporation. Select pilots on the Pilots tab to order just them. Recall and work orders survive a server restart.")}</p></div></div>
  <div class="panel-body">
    <div class="actions">
      <button class="btn primary" type="button" data-corp-act="recall">${icon("home")}<span>${tr("Recall all to HQ")}</span></button>
      <button class="btn" type="button" data-corp-act="pause">${icon("pause")}<span>${tr("Pause all")}</span></button>
      <button class="btn" type="button" data-corp-act="resume">${icon("play")}<span>${tr("Resume all")}</span></button>
      ${orders.length ? `<button class="btn ghost" type="button" data-corp-act="cancel">${icon("close")}<span>${tr("Cancel orders")}</span></button>` : ""}
    </div>
    <div class="subform">
      <button class="btn primary" type="button" data-corp-act="work">${icon("briefcase")}<span>${tr("Send to work")}</span></button>
      <select class="field" data-corp-arg="mode" aria-label="${tr("Work mode")}">${[["auto", tr("Auto (by specialty)")], ["mine", tr("Mine")], ["pi", tr("PI setup")], ["explore", tr("Explore wormholes")], ["director", tr("Hand back to director")]].map(([value, label]) => `<option value="${value}"${value === workMode ? " selected" : ""}>${label}</option>`).join("")}</select>
      <label class="muted">${tr("trips")} <input class="field w-60" type="number" min="1" max="20" value="${esc(workTrips)}" data-corp-arg="trips"></label>
    </div>
    <div class="order-rows">${orders.map((o) => `<div class="strip order-row">
      ${stateTag(...orderLabel(o))}
      ${o.status === "running" && o.total ? `<span><b>${num(o.done)}</b> ${tr("of")} <b>${num(o.total)}</b> ${tr("done")}</span>` : ""}
      ${o.status !== "running" && o.held ? `<span><b>${num(o.held)}</b> ${tr("docked and held")}</span>` : ""}
      ${o.status === "running" && o.pending ? `<span><b>${num(o.pending)}</b> ${tr("pending")}</span>` : ""}
      ${o.failed ? `<span><b>${num(o.failed)}</b> ${tr("failed{0}", o.failures ? ` (${esc(o.failures)})` : "")}</span>` : ""}
      ${o.destination ? `<span>${tr("to {0}", esc(o.destination))}</span>` : ""}
      ${o.startedAt ? `<span>${tr("ordered {0}", when(o.startedAt))}</span>` : ""}
    </div>`).join("") || `<p class="muted mt-4">${tr("No orders in force. The director decides what these pilots do{0}.", detail.autowork && detail.autowork.enabled === false ? (" " + tr("(autonomous work is off server-wide)")) : "")}</p>`}</div>
  </div>`;
}

function hqHtml() {
  const hq = detail.headquarters || {};
  const c = detail.corporation;
  const candidates = detail.headquartersCandidates || [];
  return `<div class="panel-head"><div><h2>${tr("{0}Headquarters", icon("home"))}</h2><p>${tr("Where recalls go and work starts from")}</p></div></div>
  <div class="panel-body">
    ${hq.error ? notice(esc(hq.error), "error") : `<p class="mb-4"><strong>${esc(hq.name || `${hq.kind} ${hq.stationID}`)}</strong></p><p class="muted m-0">${tr("{0} in {1}{2}", esc(hq.kind === "structure" ? tr("Corporation structure") : tr("NPC station")), esc(hq.systemName || tr("system {0}", hq.systemID)), hq.saved ? (" " + tr("· set from the dashboard or chat")) : (" " + tr("· the corporation's own HQ")))}</p>`}
    <div class="subform">
      ${candidates.length ? `<select class="field" data-hq="pick"><option value="">${tr("Choose a corporation structure…")}</option>${candidates.map((s) => `<option value="${s.structureID}"${s.dockingOnline ? "" : " disabled"}>${esc(s.name)} · ${esc(s.systemName || s.solarSystemID)}${s.dockingOnline ? "" : (" " + tr("(no docking)"))}</option>`).join("")}</select>` : ""}
      <input class="field" type="number" min="1" placeholder="${tr("or station / structure ID")}" data-hq="id" class="w-200" value="${esc(hqDraft)}">
      <button class="btn" type="button" data-hq="set">${icon("map-pin")}<span>${tr("Set HQ")}</span></button>
      ${detail.savedHeadquartersID ? `<button class="btn ghost" type="button" data-hq="clear">${tr("Use the corporation's own HQ{0}", c.homeStationName ? ` (${esc(c.homeStationName)})` : "")}</button>` : ""}
    </div>
    ${detail.deposit ? `<h3 class="section-label">${tr("Mining and PI output")}</h3>
      <p class="mb-8"><strong>${detail.deposit.enabled ? tr("Deposited to {0}", esc(detail.deposit.label)) : tr("Sold on the market")}</strong> <span class="muted">${detail.deposit.explicit ? tr("(set by hand)") : "(automatic)"}</span></p>
      <div class="subform"><select class="field" data-deposit="mode" aria-label="${tr("Change where output goes")}"><option value="">${tr("Change where it goes…")}</option><option value="on">${tr("Deposit at HQ")}</option><option value="off">${tr("Sell")}</option><option value="auto">${tr("Automatic")}</option><option value="hangar">${tr("Deposit to one hangar division…")}</option><option value="deliveries">${tr("Deposit to Corporation Deliveries (not visible in EveJS)")}</option></select>
      <label class="muted">${tr("division")} <input class="field" type="number" min="1" max="7" value="${detail.deposit.division || 1}" data-deposit="division" class="w-60"></label></div>` : ""}
    ${detail.news ? `<h3 class="section-label">${tr("Galactic News")}</h3>
      <label><input type="checkbox" data-news-bulletins${detail.news.bulletins ? " checked" : ""}> <span>${tr("Post Galactic News on the corporation bulletin board (a bot member with bulletin rights posts it)")}</span></label>` : ""}
  </div>`;
}

// What kind of ships the corporation flies. Edited in Settings > Ship fits.
function shipsHtml() {
  const info = detail.shipStyles;
  const rows = info && info.current.length ? info.current.map((row) => `<div class="strip order-row"><strong>${esc(row.text)}</strong></div>`).join("")
    : `<p class="muted mb-8">${tr("The usual doctrine: pilots fly what their race, skills and wallet suggest.")}</p>`;
  return `<div class="panel-head"><div><h2>${tr("{0}Ships", icon("ship"))}</h2><p>${tr("Ship style, faction and the corporation's own fits by role.")}</p></div></div>
  <div class="panel-body">${rows}<a class="btn mt-10" href="#settings/fits" data-ships="edit">${icon("settings")}<span>${tr("Ship fits and style")}</span></a></div>`;
}

// The corporation's brain guide: what its leadership wrote, and what the brain learned.
function voiceHtml() {
  const info = detail.voice;
  if (!info) return `<div class="panel-head"><div><h2>${tr("{0}Brain guide", icon("brain"))}</h2></div></div><div class="panel-body"><p class="muted">${tr("Not available on this server.")}</p></div>`;
  const text = voiceDraft === null ? info.voice || "" : voiceDraft;
  return `<div class="panel-head"><div><h2>${tr("{0}Brain guide", icon("brain"))}</h2><p>${tr("How this corporation's pilots talk to each other and to strangers, and how they handle danger.")}</p></div></div>
  <div class="panel-body">
    <textarea class="field" rows="5" maxlength="1200" data-voice="text" placeholder="${tr("e.g. We are polite to strangers and call each other by first names. Call for help at the first shot; leave when outnumbered three to one.")}">${esc(text)}</textarea>
    <div class="subform">
      <button class="btn primary" type="button" data-voice="set">${icon("check")}<span>${tr("Save guide")}</span></button>
      ${detail.standing ? `<button class="btn ghost" type="button" data-voice="roll">${icon("refresh")}<span>${tr("Roll from name")}</span></button>` : ""}
      ${detail.standing ? `<button class="btn ghost" type="button" data-voice="fill">${tr("Fill empty guides")}</button>` : ""}
      ${detail.standing ? `<button class="btn ghost" type="button" data-voice="reroll-all">${tr("Clear and re-roll all")}</button>` : ""}
      ${info.voice ? `<button class="btn ghost" type="button" data-voice="clear">${tr("Clear guide")}</button>` : ""}
      ${info.lessons.length ? `<button class="btn ghost" type="button" data-voice="forget">${tr("Forget what it learned")}</button>` : ""}
    </div>
    <h3 class="section-label">${tr("What the brain learned")}</h3>
    ${info.lessons.length ? `<ul class="mt-4">${info.lessons.map((lesson) => `<li>${esc(lesson)}</li>`).join("")}</ul>${info.revisedAt ? `<p class="muted small">${tr("Revised {0}.", when(new Date(info.revisedAt).toISOString()))}</p>` : ""}`
      : `<p class="muted">${tr("Nothing yet. The brain writes lessons after the corporation has been through a few fights, losses or sightings.")}</p>`}
  </div>`;
}

// Standing orders: up to three lasting goals that shape the job mix, the
// work order and the brain (bot corporations only).
// Ship SKINs: one row per hull the corporation's pilots fly, with the SKINs
// that hull can wear.
function skinsHtml() {
  const info = detail.skins;
  if (!info) return "";
  const rows = info.hulls.map((hull) => {
    const options = [`<option value="0">${tr("Plain hull")}</option>`].concat(hull.skins.map((skin) =>
      `<option value="${skin.skinID}"${skin.skinID === hull.selected ? " selected" : ""}>${esc(skin.name)}</option>`)).join("");
    return `<tr><td>${esc(hull.name)}</td><td class="muted">${tr("{0} flying", num(hull.pilots))}</td><td>${hull.skins.length
      ? `<select class="field" data-skin="${hull.typeID}" aria-label="${tr("SKIN for {0}", esc(hull.name))}">${options}</select>`
      : `<span class="muted">${tr("No SKINs for this hull")}</span>`}</td></tr>`;
  }).join("");
  return `<h3>${tr("Ship SKINs")}</h3>
    <p class="muted">${tr("Pick a SKIN for a hull and every bot of this corporation flying it wears it, within a few minutes.")}</p>
    ${info.enabled ? "" : `<p class="muted">${tr("Corporation SKINs are switched off on this server.")}</p>`}
    <label><input type="checkbox" data-skin-emblems${info.emblems ? " checked" : ""}> <span>${tr("Show corporation and alliance emblems on SKINned ships")}</span></label>
    ${rows ? `<div class="table-wrap mt-4"><table><thead><tr><th>${tr("Ship")}</th><th>${tr("Pilots")}</th><th>SKIN</th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<p class="muted mt-4">${tr("No ships to list yet. Hulls appear here once this corporation's pilots are flying them.")}</p>`}`;
}

// Hiring: buy new pilots for the corporation; they join in the nightly seeding.
let hireDraft = "";
function hiringHtml() {
  const info = detail.hiring;
  if (!info) return "";
  const wanted = Math.max(0, Math.trunc(Number(hireDraft) || 0));
  const isk = (value) => `${num(Math.round(Number(value) || 0))} ISK`;
  const history = (info.history || []).map((row) => `<li>${tr("{0}: {1} joined, {2} charged{3}", esc(when(new Date(row.at).toISOString())), num(row.joined), isk(row.paid), row.note ? ` <span class="muted">(${esc(row.note)})</span>` : "")}</li>`).join("");
  return `<h3>${tr("Hiring")}</h3>
    <p class="muted">${tr("Order new pilots for this corporation. They are created together with every other order in one nightly seeding, from {0}:00 server time once no player is online; every bot pauses while it runs. Each pilot is paid for from the corporation wallet as it joins.", String(info.windowHour).padStart(2, "0"))}</p>
    ${info.enabled ? "" : `<p class="muted">${tr("Hiring is switched off on this server.")}</p>`}
    <div class="corp-metrics"><div><b>${isk(info.each)}</b><span>${tr("per pilot at {0} members", num(info.members))}</span></div><div><b>${isk(info.balance)}</b><span>${tr("corporation wallet")}</span></div><div><b>${num(info.queued)}</b><span>${tr("pilots queued")}</span></div></div>
    <div class="subform mt-4">
      <label>${tr("New pilots")} <input class="field" type="number" min="1" max="${info.maxOrder}" step="1" data-hire="quantity" value="${esc(hireDraft)}" placeholder="${tr("e.g. 25")}"></label>
      <button class="btn primary" type="button" data-hire="place">${icon("users")}<span>${tr("Place hire order")}</span></button>
      ${info.queued ? `<button class="btn ghost" type="button" data-hire="cancel">${tr("Cancel queued order")}</button>` : ""}
    </div>
    <p class="muted small" data-hire-total>${tr("{0} Room under the member limit: {1}. At most {2} join a night; the rest carry over.", wanted ? tr("{0} pilots would cost {1}.", num(wanted), isk(wanted * info.each)) : "", num(info.room), num(info.perNight))}</p>
    ${info.note ? `<p class="muted small">${tr("Last night: {0}.", esc(info.note))}</p>` : ""}
    ${history ? `<h3 class="section-label">${tr("Recent hires")}</h3><ul class="plain-list">${history}</ul>` : ""}`;
}

let standingDraft = null;
function standingHtml() {
  const info = detail.standing;
  if (!info) return `<div class="panel-head"><div><h2>${tr("{0}Standing orders", icon("flag"))}</h2></div></div><div class="panel-body"><p class="muted">${tr("Standing orders are for bot corporations; a player corporation runs itself.")}</p></div>`;
  const current = standingDraft || info.orders.map((order) => order.id || order.text);
  const options = (value) => `<option value="">${tr("None")}</option>${info.catalog.map((entry) => `<option value="${esc(entry.id)}"${entry.id === value ? " selected" : ""}>${esc(entry.label)}</option>`).join("")}` +
    (value && !info.catalog.some((entry) => entry.id === value) ? `<option value="${esc(value)}" selected>${esc(value)}</option>` : "");
  const rows = [0, 1, 2].map((index) => `<label>${tr("Order {0}", index + 1)}<select class="field" data-standing="${index}">${options(current[index] || "")}</select></label>`).join("");
  const who = info.orders.map((order) => `${esc(order.text)} <span class="muted small">(${order.locked ? tr("set here, the brain keeps it") : order.setBy === "brain" ? tr("set by the brain") : order.setBy === "founding" ? tr("from its founding") : esc(order.setBy)})</span>`);
  const targets = info.targets ? Object.entries(info.targets).filter(([, count]) => count > 0).map(([job, count]) => `${esc(job)} ${num(count)}`).join(" · ") : "";
  return `<div class="panel-head"><div><h2>${tr("{0}Standing orders", icon("flag"))}</h2><p>${tr("Up to {0} lasting goals. They weigh the job mix (every job keeps at least one pilot), lead the work order and steer the brain, which reviews bot corporations hourly and leaves orders set here alone.", num(info.max))}</p></div></div>
  <div class="panel-body">
    ${who.length ? `<ul class="mt-4">${who.map((line) => `<li>${line}</li>`).join("")}</ul>` : `<p class="muted">${tr("No standing orders.")}</p>`}
    <div class="form-grid mt-14">${rows}</div>
    <div class="subform">
      <button class="btn primary" type="button" data-standing="save">${icon("check")}<span>${tr("Save orders")}</span></button>
      ${info.orders.length ? `<button class="btn ghost" type="button" data-standing="clear">${tr("Clear orders")}</button>` : ""}
    </div>
    ${targets ? `<p class="muted small mt-4">${tr("Job mix it is working toward: {0}.", targets)}</p>` : ""}
    ${info.brainAt ? `<p class="muted small">${tr("Brain review {0}.", when(info.brainAt))}</p>` : ""}
  </div>`;
}

function prioritiesHtml(options) {
  const draft = priorityDraft;
  const labels = new Map(options.map((o) => [String(o.id), o.label]));
  const completed = new Map((detail.corporation.priorities || []).map((p) => [String(p.id), p.completedTasks]));
  const unused = options.filter((o) => !draft.includes(String(o.id)));
  const changed = JSON.stringify(draft) !== JSON.stringify((detail.corporation.priorityIDs || []).map(String));
  return `<div class="panel-head"><div><h2>${tr("{0}Priorities", icon("flag"))}</h2><p>${tr("The director serves this corporation's pilots in this order")}</p></div>${changed ? `<button class="btn primary small" type="button" data-prio="save">${icon("check", { size: 16 })}<span>${tr("Save priorities")}</span></button>` : ""}</div>
  <div class="panel-body">
    ${draft.map((id, index) => `<div class="prio-row"><span class="prio-index">${index + 1}</span><strong>${esc(labels.get(id) || id)}</strong><span class="muted num small">${tr("{0} done", num(completed.get(id) || 0))}</span>
      <button class="btn small ghost" type="button" data-prio="up" data-index="${index}" ${index === 0 ? "disabled" : ""} aria-label="${tr("Move up")}" title="${tr("Move up")}">${icon("arrow-up", { size: 16 })}</button>
      <button class="btn small ghost" type="button" data-prio="down" data-index="${index}" ${index === draft.length - 1 ? "disabled" : ""} aria-label="${tr("Move down")}" title="${tr("Move down")}">${icon("arrow-down", { size: 16 })}</button>
      <button class="btn small ghost" type="button" data-prio="remove" data-index="${index}" aria-label="${tr("Remove")}" title="${tr("Remove")}">${icon("close", { size: 16 })}</button></div>`).join("") || `<p class="muted mb-8">${tr("None set: the director uses its normal order.")}</p>`}
    ${unused.length ? `<select class="field" data-prio="add" class="mt-10" aria-label="${tr("Add a priority")}"><option value="">${tr("+ Add a priority…")}</option>${unused.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join("")}</select>` : ""}
  </div>`;
}

function selectionActions() {
  const b = (act, iconName, label) => `<button class="btn small" type="button" data-sel="${act}">${icon(iconName, { size: 16 })}<span>${label}</span></button>`;
  return [b("recall", "home", tr("Recall to HQ")), b("work", "briefcase", tr("Send to work")), b("pause", "pause", tr("Pause")), b("resume", "play", tr("Resume")),
    b("stop", "stop", tr("Stop operation")), b("mine", "ore", tr("Mine")), b("colony", "planet", tr("PI colony")), b("explore", "link", tr("Explore")), b("combat", "target", tr("Combat patrol")), b("upgrade", "upgrade", tr("Upgrade ship"))].join("");
}

// ------------------------------------------------------------------ logo

let logoDraft = null;

function logoHtml(c) {
  const has = hasCorporationLogo(c.corporationID);
  const current = has
    ? `<div class="logo-preview">${corpLogo(c.corporationID, 128, "corp-logo xl")}<span class="muted">${tr("Current logo")}</span></div>`
    : `<div class="logo-preview"><span class="corp-logo xl ph">${esc((c.ticker || "?").slice(0, 3))}</span><span class="muted">${tr("No logo yet. The game shows the corporation's emblem.")}</span></div>`;
  const draft = logoDraft && logoDraft.corporationID === c.corporationID
    ? `<div class="logo-preview"><img class="corp-logo xl" src="${esc(logoDraft.preview)}" alt=""><span class="muted">${tr("New logo, not saved")}</span></div>`
    : "";
  const note = corporationLogos.inGame
    ? tr("Players see a new logo in game the next time they log in.")
    : tr("Players only see it in game once the corporation-logo add-on (evejs-corporation-logos) is installed on the server. The dashboard shows it either way.");
  return `<div class="panel-head"><div><h2>${tr("{0}Logo", icon("image"))}</h2><p>${tr("A picture for this corporation, shown here and in game in place of its emblem")}</p></div>
    <span class="pill ${corporationLogos.inGame ? "good" : ""}">${icon(corporationLogos.inGame ? "check" : "info", { size: 16 })}${corporationLogos.inGame ? tr("In-game add-on installed") : tr("Dashboard only")}</span></div>
  <div class="panel-body">
    <div class="logo-row">${current}${draft}</div>
    <div class="actions">
      <label class="btn">${icon("image")}<span>${tr("Choose image…")}</span><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-logo="file" hidden></label>
      ${draft ? `<button class="btn primary" type="button" data-logo="save">${icon("check")}<span>${tr("Save logo")}</span></button><button class="btn" type="button" data-logo="discard">${icon("close")}<span>${tr("Discard")}</span></button>` : ""}
      ${has && !draft ? `<button class="btn danger" type="button" data-logo="remove">${icon("trash")}<span>${tr("Remove logo")}</span></button>` : ""}
    </div>
    <p class="muted small mt-12">${tr("PNG, JPEG, WebP or GIF. A square picture of at least 256 × 256 looks best; other shapes are centred on a transparent background. {0}", esc(note))}</p>
    <p class="small mt-8"><a href="https://github.com/ubermidas/evejs-corporation-logos" target="_blank" rel="noopener noreferrer" class="link-strong">${tr("{0} About the corporation-logo add-on", icon("external", { size: 14 }))}</a></p>
  </div>`;
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(tr("The file could not be read.")));
    reader.onload = () => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(tr("This file is not an image the browser can open.")));
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Square PNGs at every logo size, largest first, each scaled from the one
// above it so small sizes stay sharp.
function logoSizes(image) {
  const sizes = [...(corporationLogos.sizes.length ? corporationLogos.sizes : [32, 64, 128, 256, 512, 1024])].sort((a, b) => b - a);
  const images = {};
  let source = image;
  let sourceWidth = image.naturalWidth || image.width;
  let sourceHeight = image.naturalHeight || image.height;
  let preview = "";
  for (const size of sizes) {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    const scale = Math.min(size / sourceWidth, size / sourceHeight);
    const width = Math.round(sourceWidth * scale);
    const height = Math.round(sourceHeight * scale);
    context.drawImage(source, Math.round((size - width) / 2), Math.round((size - height) / 2), width, height);
    const url = canvas.toDataURL("image/png");
    images[String(size)] = url.slice(url.indexOf(",") + 1);
    if (size === 256) preview = url;
    source = canvas;
    sourceWidth = size;
    sourceHeight = size;
  }
  const largest = images[String(sizes[0])] || "";
  if (largest.length * 0.75 > 2 * 1024 * 1024) throw new Error(tr("This picture is too detailed: its 1024 × 1024 PNG is over 2 MB. Try a simpler image."));
  return { images, preview };
}

async function refreshLogos() {
  try {
    setCorporationLogos(await getJSON("/api/corporation-logos"));
  } catch {
    // An older server without logo support: keep what we have.
  }
}

function drawLogo() {
  if (detail && $("corp-logo")) $("corp-logo").innerHTML = logoHtml(detail.corporation);
}

function bindLogo() {
  $("corp-logo").addEventListener("change", async (event) => {
    if (event.target.dataset.logo !== "file") return;
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error(tr("Choose an image smaller than 20 MB."));
      const { images, preview } = logoSizes(await loadImage(file));
      logoDraft = { corporationID: detail.corporation.corporationID, images, preview };
    } catch (error) {
      toast(error.message, "bad");
    }
    drawLogo();
  });
  $("corp-logo").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-logo]");
    if (!button) return;
    const c = detail.corporation;
    const action = button.dataset.logo;
    if (action === "discard") {
      logoDraft = null;
      return void drawLogo();
    }
    try {
      let result;
      if (action === "save" && logoDraft) {
        button.disabled = true;
        result = await postJSON("/api/corporation-logo", { corporationID: c.corporationID, images: logoDraft.images });
        logoDraft = null;
      } else if (action === "remove") {
        if (!(await confirmDialog(tr("Remove logo"), tr("Remove the logo of {0}? The game shows its emblem again after players next log in.", c.corporationName), tr("Remove logo")))) return;
        result = await postJSON("/api/corporation-logo", { corporationID: c.corporationID, remove: true });
      } else {
        return;
      }
      toast(result.message, "good");
    } catch (error) {
      toast(error.message, "bad");
    }
    await refreshLogos();
    await drawDetail(false);
  });
}

function logHtml() {
  const log = detail.log || [];
  return `<div class="panel-head"><div><h2>${tr("{0}Command log", icon("list"))}</h2><p>${tr("Orders from the dashboard and chat, newest first")}</p></div></div>
  ${log.length ? `<ul class="log">${log.map((row) => `<li><div class="log-meta">${when(row.at)} · ${esc(row.source)} · <strong>${esc(row.action)}</strong>${row.success === false ? ` <span class="state bad">${tr("Refused")}</span>` : ""}</div><div>${esc(row.message)}</div></li>`).join("")}</ul>` : emptyState("list", tr("No orders yet"), tr("Orders from this page and from chat appear here."))}`;
}

function drawTabs() {
  if (!$("corp-tabs") || !detail) return;
  const c = detail.corporation;
  const tabs = [["overview", tr("Overview"), "corporations", ""], ["pilots", tr("Pilots"), "users", num(c.botCount)], ["skins", tr("Ship SKINs"), "ship", detail.skins ? num(detail.skins.hulls.filter((hull) => hull.selected).length) : ""], ["hangars", tr("Hangars"), "cargo", ""], ["logo", tr("Logo"), "image", ""], ["log", tr("Command log"), "list", num((detail.log || []).length)]];
  $("corp-tabs").innerHTML = tabs.map(([id, label, iconName, count]) => `<button type="button" data-tab="${id}" class="${id === detailTab ? "active" : ""}" aria-pressed="${id === detailTab}">${icon(iconName, { size: 18 })}${label}${count ? `<span class="tab-count">${count}</span>` : ""}</button>`).join("");
}

const drawDetail = coalesce(async (reloadRoster) => {
  const id = Number(ctxRef.param);
  const [summary, data] = await Promise.all([ctxRef.loadSummary(false), getJSON(`/api/corporation?corporationID=${id}`), reloadRoster ? loadRoster(roster) : null]);
  if (!$("corp-roster") || Number(ctxRef.param) !== id) return;
  detail = data;
  const c = data.corporation;
  if (!priorityDirty) priorityDraft = (c.priorityIDs || []).map(String);
  ctxRef.setCrumbs([{ label: tr("Corporations"), href: "#corporations" }, { label: c.corporationName }]);
  remember({ href: `#corporations/${c.corporationID}`, label: `${c.corporationName} [${c.ticker}]`, kind: "corporation" });
  const working = Number((c.stateCounts || {}).working) || 0;
  $("corp-head").innerHTML = `<div class="corp-header">
      ${corpLogo(c.corporationID, 96, "corp-logo xl corp-avatar") || `<span class="corp-logo xl ph corp-avatar">${esc((c.ticker || "?").slice(0, 3))}</span>`}
      <div class="corp-header-text">
        <h1>${esc(c.corporationName)} <span class="ticker">${esc(c.ticker)}</span>${c.held ? `<span class="pill warn">${tr("{0}Recalled to HQ", icon("home", { size: 15 }))}</span>` : c.recalledPilots ? `<span class="pill warn">${tr("{0}{1} pilot(s) recalled", icon("home", { size: 15 }), num(c.recalledPilots))}</span>` : ""}</h1>
        <div class="handle">${esc(c.allianceName || tr("No alliance"))}</div>
        <div class="profile-line">
          <span>${icon("briefcase")}${esc((c.specialties || []).join(", ") || tr("No specialty"))}</span>
          ${c.topActivity ? `<span>${tr("{0}Top job: {1} ({2})", icon("activity"), esc(c.topActivity.label), num(c.topActivity.count))}</span>` : ""}
        </div>
      </div>
      <div class="corp-metrics"><div><b>${num(c.botCount)}</b><span>${tr("Pilots")}</span></div><div><b>${num(working)}</b><span>${tr("Working")}</span></div><div><b>${num(c.memberCount)}</b><span>${tr("of {0} members", c.memberLimit ? num(c.memberLimit) : "∞")}</span></div></div>
    </div>`;
  drawTabs();
  $("corp-status").innerHTML = `<div class="panel-head"><div><h2>${tr("{0}What its pilots are doing", icon("layers"))}</h2><p>${tr("Click a state to filter the pilot list")}</p></div>${c.topActivity ? `<span class="muted">${tr("Top job:")} <strong>${esc(c.topActivity.label)}</strong> (${num(c.topActivity.count)})</span>` : ""}</div><div class="panel-body">${stateBar(statesFor(c.stateCounts), { selected: [...roster.states] })}</div>`;
  $("corp-orders").innerHTML = ordersHtml();
  if (!$("corp-logo").contains(document.activeElement)) $("corp-logo").innerHTML = logoHtml(c);
  replaceKeepingFocus($("corp-hq"), hqHtml());
  $("corp-prio").innerHTML = prioritiesHtml(summary.corporationPriorityOptions || []);
  replaceKeepingFocus($("corp-ships"), shipsHtml());
  replaceKeepingFocus($("corp-voice"), voiceHtml());
  if ($("corp-standing")) replaceKeepingFocus($("corp-standing"), standingHtml());
  if ($("corp-skins") && !$("corp-skins").contains(document.activeElement)) $("corp-skins").innerHTML = skinsHtml();
  if ($("corp-hiring") && !$("corp-hiring").contains(document.activeElement)) $("corp-hiring").innerHTML = hiringHtml();
  replaceKeepingFocus($("corp-roster"), rosterHtml(roster, { specialties: [...new Set([...(summary.roster?.specialties || []), ...(c.specialties || [])])].sort(), selectionActions: selectionActions() }));
  $("corp-log").innerHTML = logHtml();
  if (detailTab === "hangars") void drawHangars();
});

// The corporation's office hangars by division, and deliveries: what it
// owns at each station, with values at the Jita reference price.
async function drawHangars() {
  const id = Number(ctxRef.param);
  const box = $("corp-hangars");
  if (!box) return;
  let data;
  try { data = await getJSON(`/api/corp-hangars?corporationID=${id}`); } catch (error) {
    box.innerHTML = `<div class="panel-head"><div><h2>${tr("{0}Hangars", icon("cargo"))}</h2></div></div>${emptyState("alert", tr("Could not read the hangars"), error.message)}`;
    return;
  }
  if (!$("corp-hangars") || Number(ctxRef.param) !== id) return;
  const offices = data.offices || [];
  const items = (list) => `<div class="cargo-list">${list.slice(0, 40).map((item) => `<span class="pill" title="${esc(`${num(item.volume)} m³ · ${isk(item.value)}`)}">${num(item.quantity)} × ${esc(item.name)}</span>`).join("")}${list.length > 40 ? `<span class="pill">${tr("+{0} more", num(list.length - 40))}</span>` : ""}</div>`;
  box.innerHTML = `<div class="panel-head"><div><h2>${tr("{0}Hangars", icon("cargo"))}</h2><p>${tr("What the corporation keeps in its offices, by division, and its deliveries. Values at the Jita reference price.")}</p></div></div>
    ${offices.length ? offices.map((office) => `<div class="panel-body">
      <h3>${esc(office.stationName || tr("Station {0}", office.stationID))} <span class="muted">${esc(office.systemName)} · ${isk(office.value)} · ${num(Math.round(office.volume))} m³</span></h3>
      ${office.divisions.filter((division) => division.items.length).map((division) => `<div class="hangar-division"><h4>${esc(division.name)}<span>${tr("{0} types · {1}", num(division.items.length), isk(division.value))}</span></h4>${items(division.items)}</div>`).join("") || `<p class="muted">${tr("The office hangars are empty.")}</p>`}
      ${office.deliveries.items.length ? `<div class="hangar-division"><h4>${tr("Deliveries")}<span>${tr("{0} types · {1}", num(office.deliveries.items.length), isk(office.deliveries.value))}</span></h4>${items(office.deliveries.items)}</div>` : ""}
    </div>`).join("") : emptyState("cargo", tr("No offices"), tr("The corporation has no office yet. Bots rent one at the HQ when they first need it."))}
    ${data.moreOffices ? `<p class="sub">${tr("{0} more offices not shown.", num(data.moreOffices))}</p>` : ""}`;
}

async function runCorp(action, args, confirmText) {
  if (confirmText && !(await confirmDialog(tr("Confirm order"), confirmText, tr("Send order")))) return;
  try {
    const result = await corpCommand(detail.corporation.corporationID, action, args);
    toast(result.message, result.success === false ? "bad" : "good");
  } catch (error) {
    toast(error.message, "bad");
  }
  ctxRef.store.summaryAt = 0;
  await drawDetail(true);
}

async function runSelection(action) {
  const ids = [...roster.selected];
  if (!ids.length) return;
  const c = detail.corporation;
  if (action === "recall" || action === "work") {
    const args = { characterIDs: ids };
    let modeLabel = "";
    if (action === "work") {
      const mode = $("corp-orders").querySelector('[data-corp-arg="mode"]');
      args.mode = mode ? mode.value : "auto";
      args.trips = Number(($("corp-orders").querySelector('[data-corp-arg="trips"]') || {}).value) || 1;
      modeLabel = mode ? ` (${mode.selectedOptions[0].textContent})` : "";
    }
    return runCorp(action, args, action === "recall"
      ? tr("Recall {0} selected pilot(s) of {1} to the HQ? They stop their work, dock there and stay paused until sent to work or resumed.", num(ids.length), c.corporationName)
      : tr("Send {0} selected pilot(s) of {1} to work{2}? The mode and trips are taken from the Orders panel on the Overview tab.", num(ids.length), c.corporationName, modeLabel));
  }
  const args = {};
  const labels = { pause: tr("Pause"), resume: tr("Resume"), stop: tr("Stop the current operation of"), mine: tr("Start mining for"), colony: tr("Start PI colony setup for"), explore: tr("Start exploration trips for"), combat: tr("Start a combat patrol for"), upgrade: tr("Start a ship upgrade for") };
  if (ids.length > 5 && !(await confirmDialog(tr("Confirm order"), tr("{0} {1} pilots?", labels[action] || action, num(ids.length)), tr("Send order")))) return;
  const result = await botCommand(ids, action, args);
  toast(result.message, result.ok ? "good" : "bad");
  ctxRef.store.summaryAt = 0;
  await drawDetail(true);
}

async function renderDetail(fresh) {
  if (fresh || !$("corp-roster")) {
    const id = Number(ctxRef.param);
    if (!roster || Number(roster.corporationID) !== id) {
      roster = createRoster({ corporationID: id, selectable: true });
      priorityDraft = null;
      priorityDirty = false;
      hqDraft = "";
    }
    $("view").innerHTML = `<div id="corp-head">${skeleton(1)}</div>
      <nav class="tabs" id="corp-tabs" aria-label="${tr("Corporation sections")}"></nav>
      <div class="corp-tabs" id="corp-sections" data-active="${esc(detailTab)}">
        <div class="tab-overview"><div id="corp-status" class="panel"></div>
          <div class="grid-2 top"><div id="corp-orders" class="panel"></div><div id="corp-hq" class="panel"></div></div>
          <div class="grid-2 top"><div id="corp-standing" class="panel"></div><div id="corp-prio" class="panel"></div></div>
          <div class="grid-2 top"><div id="corp-ships" class="panel"></div><div id="corp-voice" class="panel"></div></div>
          <div id="corp-hiring" class="panel"></div></div>
        <div class="tab-skins"><div id="corp-skins" class="panel"></div></div>
        <div class="tab-pilots"><div id="corp-roster" class="panel"></div></div>
        <div class="tab-logo"><div id="corp-logo" class="panel"></div></div>
        <div class="tab-hangars"><div id="corp-hangars" class="panel"></div></div>
        <div class="tab-log"><div id="corp-log" class="panel"></div></div>
      </div>`;
    $("corp-tabs").addEventListener("click", (event) => {
      const tab = event.target.closest("[data-tab]");
      if (!tab) return;
      detailTab = tab.dataset.tab;
      $("corp-sections").dataset.active = detailTab;
      drawTabs();
      if (detailTab === "hangars") void drawHangars();
    });
    bindRoster($("corp-roster"), roster, (reload) => drawDetail(reload));
    if (logoDraft && logoDraft.corporationID !== id) logoDraft = null;
    bindLogo();
    $("corp-roster").addEventListener("click", (event) => {
      const button = event.target.closest("[data-sel]");
      if (button) void runSelection(button.dataset.sel);
    });
    $("corp-status").addEventListener("click", (event) => {
      const button = event.target.closest("[data-state]");
      if (!button) return;
      const state = button.dataset.state;
      if (roster.states.size === 1 && roster.states.has(state)) roster.states.clear();
      else { roster.states.clear(); roster.states.add(state); }
      roster.page = 0;
      void drawDetail(true);
    });
    $("corp-orders").addEventListener("click", (event) => {
      const button = event.target.closest("[data-corp-act]");
      if (!button) return;
      const action = button.dataset.corpAct;
      const c = detail.corporation;
      const arg = (name) => $("corp-orders").querySelector(`[data-corp-arg="${name}"]`);
      const hq = detail.headquarters && !detail.headquarters.error ? detail.headquarters.name || tr("the HQ") : tr("the HQ");
      if (action === "recall") return void runCorp("recall", {}, tr("Recall all {0} {1} pilots to {2}? They stop their work, fly there, dock and stay paused until you send them to work.", num(c.botCount), c.corporationName, hq));
      if (action === "work") {
        const mode = arg("mode").value;
        return void runCorp("work", { mode, trips: Number(arg("trips").value) || 1 }, tr("Send all {0} {1} pilots to work ({2})? This releases any recall hold.", num(c.botCount), c.corporationName, arg("mode").selectedOptions[0].textContent));
      }
      if (action === "pause") return void runCorp("pause", {}, tr("Pause all {0} {1} pilots? Their operations wait where they are and the director gives them no new work until you resume them.", num(c.botCount), c.corporationName));
      if (action === "resume") return void runCorp("resume", {}, tr("Resume all {0} {1} pilots? This also lifts any recall hold, so the director can give them work again.", num(c.botCount), c.corporationName));
      if (action === "cancel") return void runCorp("cancel", {}, tr("Cancel this corporation's recall or work order? Pilots keep their current pause state."));
    });
    $("corp-hq").addEventListener("click", (event) => {
      const button = event.target.closest("[data-hq]");
      if (!button || button.tagName !== "BUTTON") return;
      if (button.dataset.hq === "clear") return void runCorp("hq-clear", {}, null);
      const picked = $("corp-hq").querySelector('[data-hq="pick"]');
      const typed = $("corp-hq").querySelector('[data-hq="id"]');
      const target = Number(typed.value) || Number(picked && picked.value) || 0;
      if (!target) return toast(tr("Choose a structure or type a station or structure ID."), "bad");
      hqDraft = "";
      void runCorp("hq-set", { target }, null);
    });
    $("corp-orders").addEventListener("change", (event) => {
      if (event.target.dataset.corpArg === "mode") workMode = event.target.value;
      if (event.target.dataset.corpArg === "trips") workTrips = Math.max(1, Math.min(20, Number(event.target.value) || 1));
    });
    $("corp-ships").addEventListener("click", (event) => {
      if (!event.target.closest('[data-ships="edit"]')) return;
      try { sessionStorage.setItem("shipFitsCorp", String(detail.corporation.corporationID || "")); } catch { /* first corporation */ }
    });
    $("corp-voice").addEventListener("input", (event) => {
      if (event.target.dataset.voice === "text") voiceDraft = event.target.value;
    });
    $("corp-voice").addEventListener("click", (event) => {
      const button = event.target.closest("[data-voice]");
      if (!button || button.tagName !== "BUTTON") return;
      const kind = button.dataset.voice;
      if (kind === "set") {
        const text = String(voiceDraft === null ? (detail.voice && detail.voice.voice) || "" : voiceDraft).trim();
        if (!text) return toast(tr("Write the guide first."), "bad");
        voiceDraft = null;
        return void runCorp("voice-set", { text }, null);
      }
      if (kind === "roll") { voiceDraft = null; return void runCorp("voice-roll", { roll: Date.now() }, detail.voice && detail.voice.voice ? tr("Replace this corporation's guide with a new one rolled from its name?") : null); }
      if (kind === "reroll-all") { voiceDraft = null; return void runCorp("voices-reroll", { roll: Date.now() }, tr("Clear the guide of EVERY bot corporation and roll each a new one from its name? Guides you wrote by hand for bot corporations are replaced. Player corporations are left alone.")); }
      if (kind === "fill") return void runCorp("voices-fill", {}, tr("Roll a guide from the name for every bot corporation that has none? Player corporations are left alone."));
      if (kind === "clear") { voiceDraft = null; return void runCorp("voice-clear", {}, tr("Clear this corporation's brain guide? Its pilots go back to the brain's own judgement.")); }
      if (kind === "forget") return void runCorp("voice-forget", {}, tr("Forget everything the brain learned for this corporation? It starts learning again from new fights and sightings."));
    });
    $("corp-standing").addEventListener("change", (event) => {
      const index = event.target.dataset.standing;
      if (!/^[0-2]$/.test(String(index || ""))) return;
      const current = standingDraft || (detail.standing ? detail.standing.orders.map((order) => order.id || order.text) : []);
      standingDraft = [0, 1, 2].map((i) => (String(i) === index ? event.target.value : current[i] || ""));
    });
    $("corp-standing").addEventListener("click", (event) => {
      const button = event.target.closest("[data-standing]");
      if (!button || button.tagName !== "BUTTON") return;
      if (button.dataset.standing === "save") {
        const orders = (standingDraft || (detail.standing ? detail.standing.orders.map((order) => order.id || order.text) : [])).filter(Boolean);
        standingDraft = null;
        return void runCorp("orders-set", { orders: [...new Set(orders)] }, null);
      }
      if (button.dataset.standing === "clear") { standingDraft = null; return void runCorp("orders-clear", {}, tr("Clear this corporation's standing orders? The brain may set new ones at its next review.")); }
    });
    $("corp-hiring").addEventListener("input", (event) => {
      if (event.target.dataset.hire !== "quantity") return;
      hireDraft = event.target.value;
      const info = detail.hiring || {};
      const wanted = Math.max(0, Math.trunc(Number(hireDraft) || 0));
      const total = $("corp-hiring").querySelector("[data-hire-total]");
      if (total) total.textContent = tr("{0}Room under the member limit: {1}. At most {2} join a night; the rest carry over.", wanted ? (tr("{0} pilots would cost {1} ISK.", num(wanted), num(wanted * Number(info.each || 0))) + " ") : "", num(info.room), num(info.perNight));
    });
    $("corp-hiring").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-hire]");
      if (!button) return;
      if (button.dataset.hire === "cancel") return void runCorp("hire-cancel", {}, tr("Cancel this corporation's queued hire order?"));
      const quantity = Math.trunc(Number(hireDraft) || 0);
      if (quantity < 1) return toast(tr("Enter how many pilots to hire."), "bad");
      const each = Number((detail.hiring || {}).each) || 0;
      hireDraft = "";
      document.activeElement && document.activeElement.blur();
      return void runCorp("hire", { quantity }, tr("Order {0} new pilots for about {1} ISK from the corporation wallet? They join in the next nightly seeding.", num(quantity), num(quantity * each)));
    });
    $("corp-skins").addEventListener("change", (event) => {
      const target = event.target;
      if (target.dataset.skin) { target.blur(); return void runCorp("skins-set", { typeID: Number(target.dataset.skin), skinID: Number(target.value) || 0 }, null); }
      if ("skinEmblems" in target.dataset) { target.blur(); return void runCorp("skins-emblems", { on: target.checked }, null); }
    });
    $("corp-hq").addEventListener("input", (event) => {
      if (event.target.dataset.hq === "id") hqDraft = event.target.value;
    });
    $("corp-hq").addEventListener("change", (event) => {
      if ("newsBulletins" in event.target.dataset) { event.target.blur(); return void runCorp("news-bulletins", { on: event.target.checked }, null); }
      if (event.target.dataset.deposit !== "mode" || !event.target.value) return;
      const division = Number($("corp-hq").querySelector('[data-deposit="division"]').value) || 1;
      void runCorp("deposit", { deposit: event.target.value, division }, null);
    });
    $("corp-prio").addEventListener("click", async (event) => {
      const button = event.target.closest("[data-prio]");
      if (!button || button.tagName !== "BUTTON") return;
      const index = Number(button.dataset.index);
      const kind = button.dataset.prio;
      if (kind === "up" && index > 0) [priorityDraft[index - 1], priorityDraft[index]] = [priorityDraft[index], priorityDraft[index - 1]];
      if (kind === "down" && index < priorityDraft.length - 1) [priorityDraft[index + 1], priorityDraft[index]] = [priorityDraft[index], priorityDraft[index + 1]];
      if (kind === "remove") priorityDraft.splice(index, 1);
      if (["up", "down", "remove"].includes(kind)) priorityDirty = true;
      if (kind === "save") {
        try {
          const data = await postJSON("/api/corporation-priorities", { corporationID: detail.corporation.corporationID, priorityIDs: priorityDraft });
          if (data.success !== true) throw new Error(data.message || tr("Not saved."));
          toast(tr("Priorities saved."), "good");
          priorityDirty = false;
          ctxRef.store.summaryAt = 0;
          return void drawDetail(false);
        } catch (error) { return toast(error.message, "bad"); }
      }
      const summary = await ctxRef.loadSummary(false);
      $("corp-prio").innerHTML = prioritiesHtml(summary.corporationPriorityOptions || []);
    });
    $("corp-prio").addEventListener("change", async (event) => {
      if (event.target.dataset.prio !== "add" || !event.target.value) return;
      priorityDraft.push(event.target.value);
      priorityDirty = true;
      const summary = await ctxRef.loadSummary(false);
      $("corp-prio").innerHTML = prioritiesHtml(summary.corporationPriorityOptions || []);
    });
  }
  await drawDetail(true);
}

export async function render(ctx) {
  ctxRef = ctx;
  if (ctx.param) return renderDetail(ctx.fresh);
  return renderList(ctx.fresh);
}
