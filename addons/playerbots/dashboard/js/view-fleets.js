import { enumText } from "./i18n.js";
import { serverMessage, fleetWork, dutyMessage } from "./server-messages.js";
import { translator, englishOnly } from "./i18n.js";
const tr = translator("view-fleets");

// Fleets: every in-game fleet with bots in it. The fleet commander (FC)
// chooses what kind of fleet it is and which fitting the bots fly; the bots
// then fit up, meet the FC, dock and undock with the FC, follow the FC in
// warp and work the grid: mine, fight, haul or escort.

import { getJSON, postJSON } from "./api.js";
import { $, esc, num, toast, confirmDialog, pageHead, icon, emptyState, notice, portrait, stateTag, replaceKeepingFocus, rel } from "./ui.js";
import { openPilot } from "./drawer.js";

const TYPE_ICONS = { mining: "ore", combat: "target", hauling: "cargo", escort: "shield" };
// One line per card; the guide has the full description.
const TYPE_LINES = {
  mining: tr("Mine where the FC is. Ore goes into the FC's fleet hangar, or a jet can."),
  combat: tr("Kill every rat on the FC's grid, the FC's target first."),
  hauling: tr("Collect the fleet's jet cans and deliver them to the FC."),
  escort: tr("Stay close to the FC and fight what comes near."),
};
// What each duty stage looks like in the pilot list.
const STAGES = {
  muster: ["queued", tr("Reporting")],
  travel: ["travelling", tr("Travelling")],
  "to-station": ["travelling", tr("Docking")],
  undocking: ["travelling", tr("Undocking")],
  warping: ["travelling", tr("Warping")],
  docked: ["standby", tr("Docked with FC")],
  following: ["standby", tr("With the FC")],
  waiting: ["holding", tr("Waiting for FC")],
  mining: ["working", tr("Mining")],
  unloading: ["working", tr("Unloading")],
  engaging: ["working", tr("Fighting")],
  collecting: ["working", tr("Collecting cans")],
  delivering: ["working", tr("Delivering")],
  leaving: ["cooling", tr("Leaving")],
};

let data = null;
let activeFleet = 0;
let fitDraft = {};
const chosen = new Map(); // fleetID -> Set of bot characterIDs picked for duty
let busy = false;

function chosenFor(fleet) {
  if (!chosen.has(fleet.fleetID)) {
    const ids = fleet.doctrine.botIDs || [];
    chosen.set(fleet.fleetID, new Set(fleet.doctrine.active && ids.length ? ids : []));
  }
  return chosen.get(fleet.fleetID);
}

function where(member) {
  if (!member.online) return `<span class="muted">${tr("Offline")}</span>`;
  const place = member.docked ? esc(member.stationName || tr("a station")) : tr("In space · {0}", esc(member.systemName || ""));
  return `${place}${member.docked && member.systemName ? `<span class="sub">${esc(member.systemName)}</span>` : ""}`;
}

function dutyCell(member, fleet) {
  const duty = member.duty || {};
  if (duty.onDuty) {
    const [state, label] = STAGES[duty.stage] || ["working", duty.stage || tr("On duty")];
    return `${stateTag(state, duty.withoutFit ? tr("{0} · no {1} ship", label, enumText(fleet.doctrine.fleetType)) : label)}<span class="sub">${esc(serverMessage(duty.lastAction) || "")}</span>`;
  }
  if (duty.refitting) return `${stateTag("queued", tr("Fetching ship"))}<span class="sub">${esc(dutyMessage(duty.note) || fleetWork(duty.currentWork))}</span>`;
  if (duty.note) return `${stateTag("holding", tr("Waiting"))}<span class="sub">${esc(dutyMessage(duty.note))}</span>`;
  if (duty.refitError) return `${stateTag("paused", tr("No ship"))}<span class="sub">${esc(dutyMessage(duty.refitError))}</span>`;
  if (duty.currentWork) return `${stateTag("idle", tr("Own work"))}<span class="sub">${esc(fleetWork(duty.currentWork))}</span>`;
  return `${stateTag("idle", tr("Off duty"))}`;
}

// "mine (to-belt)" -> "Mining trip: to belt".
function workLabel(text) {
  const localized = fleetWork(text);
  if (localized !== text) return localized;
  const match = /^([a-z-]+) \(([^)]*)\)$/.exec(String(text || ""));
  if (!match) return text || tr("Its own work");
  const kinds = { mine: tr("Mining trip"), combat: tr("Ratting"), "fleet-duty": tr("Fleet duty"), "trade-run": tr("Trade run"), fulfill: tr("Delivering an order"), sell: tr("Selling goods"), haul: tr("Hauling"), "alliance-courier": tr("Courier contract") };
  return `${kinds[match[1]] || match[1]}: ${match[2].replace(/-/g, " ")}`;
}

function memberRows(fleet) {
  const picked = chosenFor(fleet);
  const readOnly = Boolean(fleet.botLed);
  return fleet.members.map((member) => {
    const tags = member.isCommander ? `<span class="pill good fleet-fc">${tr("{0}FC", icon("flag", { size: 13 }))}</span>` : member.isBot ? "" : `<span class="pill">${tr("Person")}</span>`;
    const select = member.isBot && !member.isCommander
      ? `<input type="checkbox" data-pick="${member.characterID}" aria-label="${tr("Choose {0}", esc(member.name))}"${picked.has(member.characterID) ? " checked" : ""}>`
      : "";
    const selected = !readOnly && picked.has(member.characterID);
    return `<tr class="${member.isBot ? "clickable" : ""}${selected ? " selected" : ""}" ${member.isBot ? `data-pilot="${member.characterID}" tabindex="0"` : ""}>
      ${readOnly ? "" : `<td class="select-cell">${select}</td>`}
      <td><div class="pilot">${portrait(member.characterID)}<span><strong>${esc(member.name)}</strong> ${tags}<span class="sub">${member.isBot ? esc(enumText(member.specialty || "bot")) : tr("Human pilot")}</span></span></div></td>
      <td>${esc(member.shipTypeName || "—")}</td>
      <td>${where(member)}</td>
      <td class="fleet-duty-cell">${member.isCommander ? (readOnly ? `${stateTag("working", tr("Leading"))}<span class="sub">${esc(workLabel(member.duty && member.duty.currentWork))}</span>` : `<span class="muted">${tr("Commands the fleet")}</span>`) : member.isBot ? dutyCell(member, fleet) : `<span class="muted">—</span>`}</td>
    </tr>`;
  }).join("");
}

function hangarHtml(commander) {
  const hangar = commander.fleetHangar || {};
  if (!hangar.capacity) {
    return `<span class="pill">${tr("{0}No fleet hangar", icon("cargo", { size: 14 }))}</span>`;
  }
  const percent = Math.min(100, Math.round(hangar.used * 100 / hangar.capacity));
  return `<span class="fleet-hangar"><span>${tr("{0}Fleet hangar {1} / {2} m³", icon("cargo", { size: 14 }), num(Math.round(hangar.used)), num(Math.round(hangar.capacity)))}</span><span class="bar${percent > 90 ? " over" : ""}"><i style="width:${percent}%"></i></span>${hangar.fleetAccess ? "" : `<span class="pill warn">${tr("Fleet access off")}</span>`}</span>`;
}

function typeCards(fleet) {
  const current = fleet.doctrine.fleetType;
  return `<div class="fleet-types" role="radiogroup" aria-label="${tr("Kind of fleet")}">${data.fleetTypes.map((type) => `<button type="button" class="fleet-type${type.key === current ? " on" : ""}" title="${esc(enumText(type.summary))}" role="radio" aria-checked="${type.key === current}" data-type="${esc(type.key)}">
      <span class="fleet-type-icon">${icon(TYPE_ICONS[type.key] || "fleet", { size: 22 })}</span>
      <span><strong>${esc(enumText(type.label))}</strong><small>${esc(TYPE_LINES[type.key] || enumText(type.summary))}</small></span>
      ${type.key === current ? `<span class="check-mark">${icon("check", { size: 16 })}</span>` : ""}
    </button>`).join("")}</div>`;
}

function fitPicker(fleet) {
  const type = fleet.doctrine.fleetType;
  if (!type) return "";
  const label = data.fleetTypes.find((entry) => entry.key === type)?.label || type;
  const current = Number(fleet.doctrine.fits[type]) || 0;
  const draft = fitDraft[fleet.fleetID] ?? (current && !fleet.fittings.some((fit) => fit.fittingID === current) ? String(current) : "");
  const known = fleet.fittings.some((fit) => fit.fittingID === current);
  const options = [
    `<option value="0"${!current ? " selected" : ""}>${tr("Built-in Playerbots {0} fit", esc(enumText(label.toLowerCase())))}</option>`,
    ...fleet.fittings.map((fit) => `<option value="${fit.fittingID}"${fit.fittingID === current ? " selected" : ""}>${esc(fit.name)} · ${esc(fit.shipTypeName || "ship")} (${esc(fit.owner)})</option>`),
    current && !known ? `<option value="${current}" selected>${tr("Saved fitting {0}", current)}</option>` : "",
  ].join("");
  return `<div class="fleet-fit">
    <label>${tr("Ship for {0} duty", esc(enumText(label.toLowerCase())))}<select class="field" id="fleet-fit-select" data-fleet-fit>${options}</select>
      <small>${tr("Bots that do not have this fit go and get it, then come back to the FC. The FC's personal, corporation and alliance fittings are listed.")}</small></label>
    <label>${tr("Or a fitting ID")}<span class="fleet-fit-id"><input class="field" id="fleet-fit-id" data-fleet-fit-id inputmode="numeric" placeholder="${tr("e.g. 4242")}" value="${esc(draft)}"><button type="button" class="btn small" id="fleet-fit-apply">${icon("check")}<span>${tr("Use")}</span></button></span>
      <small>${tr("Any fitting the FC can see, such as a shared community fit.")}</small></label>
  </div>`;
}

function dutyBar(fleet) {
  const doctrine = fleet.doctrine;
  const bots = fleet.members.filter((member) => member.isBot);
  const picked = [...chosenFor(fleet)].filter((id) => bots.some((bot) => bot.characterID === id));
  const onDuty = bots.filter((bot) => bot.duty && bot.duty.onDuty).length;
  const ownWork = bots.filter((bot) => bot.duty && bot.duty.currentWork && !bot.duty.onDuty && !bot.duty.refitting).length;
  const status = doctrine.active
    ? `<span class="pill good">${tr("{0}On duty · {1} of {2} bots", icon("play", { size: 14 }), num(onDuty), num(doctrine.botIDs ? doctrine.botIDs.length : bots.length))}</span>`
    : `<span class="pill">${tr("{0}Off duty", icon("pause", { size: 14 }))}</span>`;
  const startLabel = picked.length ? tr("Start duty for {0} chosen", num(picked.length)) : doctrine.active ? tr("Put every bot on duty") : tr("Start fleet duty");
  return `<div class="fleet-duty-bar">
    <div class="fleet-duty-status">${status}<span class="muted">${doctrine.fleetType ? "" : tr("Choose a kind of fleet first.")}</span></div>
    <div class="actions">
      ${ownWork && doctrine.active ? `<button type="button" class="btn" id="fleet-release" title="${tr("Stops the bots' own jobs so they join now")}">${icon("bolt")}<span>${tr("Call in {0} busy bot{1}", num(ownWork), englishOnly(ownWork === 1 ? "" : "s"))}</span></button>` : ""}
      ${doctrine.active ? `<button type="button" class="btn danger" id="fleet-stop">${icon("stop")}<span>${tr("Stand down")}</span></button>` : ""}
      <button type="button" class="btn primary" id="fleet-start"${doctrine.fleetType && bots.length ? "" : " disabled"}>${icon("play")}<span>${startLabel}</span></button>
    </div>
  </div>`;
}

// A fleet the bots formed themselves: shown, never changed.
function botFleetPanel(fleet) {
  const commander = fleet.commander;
  const place = commander.online
    ? commander.docked ? tr("Docked at {0}", esc(commander.stationName || tr("a station"))) : tr("In space in {0}", esc(commander.systemName || tr("an unknown system")))
    : tr("Offline");
  const type = data.fleetTypes.find((entry) => entry.key === fleet.doctrine.fleetType);
  return `<div class="panel fleet-panel bot-fleet" data-fleet="${fleet.fleetID}">
    <div class="panel-head fleet-head">
      <div class="pilot fleet-commander">${portrait(commander.characterID)}<span><strong>${esc(commander.name)}</strong> <span class="pill good fleet-fc">${tr("{0}FC", icon("flag", { size: 13 }))}</span>
        <span class="sub">${esc(fleet.name)} · ${place}${commander.shipTypeName ? ` · ${esc(commander.shipTypeName)}` : ""}</span></span></div>
      <div class="fleet-head-side"><span class="pill">${icon(TYPE_ICONS[fleet.doctrine.fleetType] || "fleet", { size: 14 })}${esc(type ? enumText(type.label) : tr("Fleet"))}</span>${hangarHtml(commander)}<span class="pill">${tr("{0}{1} bots", icon("users", { size: 14 }), num(fleet.botCount))}</span></div>
    </div>
    <div class="panel-body">${notice(tr("The bots formed this fleet themselves{0}. {1} You can watch it, but not change it; it breaks up when the commander's job ends.", fleet.formedAt ? ` ${esc(rel(fleet.formedAt))}` : "", fleet.doctrine.fleetType === "escort"
      ? tr("Its commander is hauling in a freighter and its combat corpmates escort it, waiting for each other at every undock and gate.")
      : tr("Its commander does its own {0} work and its corpmates fly with it.", esc(type ? enumText(type.label.toLowerCase()) : ""))), "info", "fleet-note")}</div>
    <div class="table-wrap"><table class="fleet-members">
      <thead><tr><th>${tr("Pilot")}</th><th>${tr("Ship")}</th><th>${tr("Where")}</th><th>${tr("Fleet duty")}</th></tr></thead>
      <tbody id="fleet-members">${memberRows(fleet)}</tbody>
    </table></div>
  </div>`;
}

function fleetPanel(fleet) {
  if (fleet.botLed) return botFleetPanel(fleet);
  const commander = fleet.commander;
  const place = commander.online
    ? commander.docked ? tr("Docked at {0}", esc(commander.stationName || tr("a station"))) : tr("In space in {0}", esc(commander.systemName || tr("an unknown system")))
    : tr("Offline");
  const accessHelp = commander.fleetHangar && commander.fleetHangar.capacity && !commander.fleetHangar.fleetAccess && fleet.doctrine.fleetType && ["mining", "hauling"].includes(fleet.doctrine.fleetType)
    ? notice(`${tr("The FC's {0} has a fleet hangar, but fleet members may not use it. In game, open the ship's fleet hangar and turn on", esc(commander.shipTypeName))} <strong>${tr("Allow fleet members access")}</strong>${tr("; until then miners use jet cans.")}`, "", "fleet-note")
    : "";
  return `<div class="panel fleet-panel" data-fleet="${fleet.fleetID}">
    <div class="panel-head fleet-head">
      <div class="pilot fleet-commander">${portrait(commander.characterID)}<span><strong>${esc(commander.name)}</strong> <span class="pill good fleet-fc">${tr("{0}FC", icon("flag", { size: 13 }))}</span>
        <span class="sub">${esc(fleet.name)} · ${place}${commander.shipTypeName ? ` · ${esc(commander.shipTypeName)}` : ""}</span></span></div>
      <div class="fleet-head-side">${hangarHtml(commander)}<span class="pill">${tr("{0}{1} bot{2} · {3} {4}", icon("users", { size: 14 }), num(fleet.botCount), englishOnly(fleet.botCount === 1 ? "" : "s"), num(fleet.humanCount), fleet.humanCount === 1 ? tr("person") : tr("people"))}</span></div>
    </div>
    <div class="panel-body">
      <h3 class="section-label">${tr("What kind of fleet is this?")}</h3>
      ${typeCards(fleet)}
      ${fitPicker(fleet)}
      ${accessHelp}
      ${dutyBar(fleet)}
    </div>
    <div class="table-wrap"><table class="fleet-members">
      <thead><tr><th class="select-cell"><input type="checkbox" id="fleet-pick-all" aria-label="${tr("Choose every bot")}"></th><th>${tr("Pilot")}</th><th>${tr("Ship")}</th><th>${tr("Where")}</th><th>${tr("Fleet duty")}</th></tr></thead>
      <tbody id="fleet-members">${memberRows(fleet)}</tbody>
    </table></div>
  </div>`;
}

function tabsHtml() {
  if (data.fleets.length < 2) return "";
  return `<div class="tabs" role="tablist" aria-label="${tr("Fleets")}">${data.fleets.map((fleet) => `<button type="button" role="tab" data-tab="${fleet.fleetID}" class="${fleet.fleetID === activeFleet ? "active" : ""}" aria-selected="${fleet.fleetID === activeFleet}">${icon(fleet.botLed ? "cpu" : "fleet")}<span>${esc(fleet.botLed ? tr("{0} (bots)", fleet.commander.name) : fleet.commander.name)}</span><span class="tab-count">${num(fleet.botCount)}</span></button>`).join("")}</div>`;
}

function howTo() {
  return `<div class="panel"><div class="panel-head"><div><h2>${tr("{0}How to fly with bots", icon("guide"))}</h2></div></div>
    <div class="panel-body"><ol class="fleet-steps">
      <li>${tr("In game, form a fleet. You are its commander (FC).")}</li>
      <li>${tr("Add bots: type")} <code>/playerbots fleet add Zara Vex</code> ${tr("in any chat.")}</li>
      <li>${tr("Come back here, choose what kind of fleet it is, and press")} <strong>${tr("Start fleet duty")}</strong>.</li>
      <li>${tr("Bots fit up, meet you where you are docked, undock with you, warp after you and get to work on grid.")}</li>
    </ol>
    <p class="muted"><a href="#guide/fleet-duty">${tr("Read more in the guide")}</a></p></div></div>`;
}

function pageHtml() {
  const fleet = data.fleets.find((entry) => entry.fleetID === activeFleet);
  const people = data.fleets.filter((entry) => !entry.botLed).length;
  const bots = data.fleets.length - people;
  const subtitle = data.fleets.length
    ? tr("{0}. Tell the bots in your fleet what kind of fleet it is; they fit up, stay with the FC and do the job.", [people ? tr("{0} fleet{1} led by people", num(people), englishOnly(people === 1 ? "" : "s")) : "", bots ? tr("{0} the bots formed themselves", num(bots)) : ""].filter(Boolean).join(", "))
    : tr("Fleets with bots in them appear here.");
  return `<div id="fleets-page">${pageHead("fleet", tr("Fleets"), subtitle)}
    ${data.fleets.length ? `${tabsHtml()}<div id="fleet-body">${fleetPanel(fleet)}</div>` : `<div class="panel">${emptyState("fleet", tr("No fleets with bots yet"), tr("Form a fleet in game and add bots to it."))}</div>${howTo()}`}</div>`;
}

async function command(fleet, action, args = {}, success = "") {
  if (busy) return;
  busy = true;
  try {
    const result = await postJSON("/api/fleet-command", { commanderID: fleet.commander.characterID, action, args });
    toast(success || result.message, "good");
    await load();
    draw(false);
  } catch (error) {
    toast(error.message, "bad");
  } finally {
    busy = false;
  }
}

// Listeners live on this page's own wrapper, which is replaced when another
// page is shown, so they never fire elsewhere.
function bind() {
  const view = $("fleets-page");
  if (!view) return;
  view.addEventListener("click", async (event) => {
    const fleet = data && data.fleets.find((entry) => entry.fleetID === activeFleet);
    const tab = event.target.closest("[data-tab]");
    if (tab) {
      activeFleet = Number(tab.dataset.tab);
      draw(true);
      return;
    }
    if (!fleet) return;
    if (event.target.matches("[data-pick], #fleet-pick-all")) return;
    const type = event.target.closest("[data-type]");
    if (type) {
      if (type.dataset.type !== fleet.doctrine.fleetType) await command(fleet, "set-type", { fleetType: type.dataset.type });
      return;
    }
    if (event.target.closest("#fleet-start")) {
      const picked = [...chosenFor(fleet)];
      await command(fleet, "start", picked.length ? { botIDs: picked } : {});
      return;
    }
    if (event.target.closest("#fleet-stop")) {
      const ok = await confirmDialog(tr("Stand the fleet down?"), tr("Every bot on duty recalls its drones and goes back to its own work. Ore already in their holds stays with them."), tr("Stand down"), true);
      if (ok) await command(fleet, "stop");
      return;
    }
    if (event.target.closest("#fleet-release")) {
      const ok = await confirmDialog(tr("Call in busy bots?"), tr("Bots doing their own work stop it safely and join the fleet. Trades and industry jobs already underway finish first."), tr("Call them in"));
      if (ok) await command(fleet, "release-work");
      return;
    }
    if (event.target.closest("#fleet-fit-apply")) {
      const value = Number($("fleet-fit-id").value);
      if (!Number.isInteger(value) || value <= 0) {
        toast(tr("Type the number of a saved fitting."), "bad");
        return;
      }
      fitDraft[fleet.fleetID] = "";
      await command(fleet, "set-fit", { fleetType: fleet.doctrine.fleetType, fittingID: value });
      return;
    }
    const row = event.target.closest("[data-pilot]");
    if (row && !event.target.closest("input, button, a")) void openPilot(Number(row.dataset.pilot));
  });
  view.addEventListener("keydown", (event) => {
    const row = event.key === "Enter" && event.target.closest("[data-pilot]");
    if (row && event.target === row) void openPilot(Number(row.dataset.pilot));
  });
  view.addEventListener("change", async (event) => {
    const fleet = data && data.fleets.find((entry) => entry.fleetID === activeFleet);
    if (!fleet) return;
    if (event.target.matches("[data-fleet-fit]")) {
      await command(fleet, "set-fit", { fleetType: fleet.doctrine.fleetType, fittingID: Number(event.target.value) || 0 });
      return;
    }
    const picks = chosenFor(fleet);
    if (event.target.matches("[data-pick]")) {
      const id = Number(event.target.dataset.pick);
      if (event.target.checked) picks.add(id);
      else picks.delete(id);
      drawFleet(fleet);
      return;
    }
    if (event.target.id === "fleet-pick-all") {
      picks.clear();
      if (event.target.checked) for (const member of fleet.members) if (member.isBot) picks.add(member.characterID);
      drawFleet(fleet);
    }
  });
  view.addEventListener("input", (event) => {
    if (event.target.matches("[data-fleet-fit-id]")) fitDraft[activeFleet] = event.target.value;
  });
}

function drawFleet(fleet) {
  replaceKeepingFocus($("fleet-body"), fleetPanel(fleet));
  const all = $("fleet-pick-all");
  const bots = fleet.members.filter((member) => member.isBot);
  const picks = chosenFor(fleet);
  if (all) {
    all.checked = bots.length > 0 && bots.every((bot) => picks.has(bot.characterID));
    all.indeterminate = picks.size > 0 && !all.checked;
  }
}

function draw(full) {
  if (!data.fleets.some((fleet) => fleet.fleetID === activeFleet)) activeFleet = data.fleets[0] ? data.fleets[0].fleetID : 0;
  const fleet = data.fleets.find((entry) => entry.fleetID === activeFleet);
  const tabs = document.querySelector("#fleets-page .tabs");
  if (!full && fleet && $("fleet-body") && Boolean(tabs) === data.fleets.length > 1) {
    if (tabs) tabs.outerHTML = tabsHtml();
    drawFleet(fleet);
    return;
  }
  $("view").innerHTML = pageHtml();
  if (fleet) drawFleet(fleet);
  bind();
}

async function load() {
  data = await getJSON("/api/fleets");
  data.fleets = Array.isArray(data.fleets) ? data.fleets : [];
  data.fleetTypes = Array.isArray(data.fleetTypes) ? data.fleetTypes : [];
}

export async function render(ctx) {
  if (ctx.fresh) {
    ctx.setCrumbs([{ label: tr("Fleets") }]);
    if (!data) $("view").innerHTML = `${pageHead("fleet", tr("Fleets"), tr("Loading fleets…"))}`;
  }
  // The shell's status, watch panel and search come from the summary.
  void ctx.loadSummary(false).catch(() => {});
  const hadPage = Boolean($("fleets-page"));
  const wanted = Number(ctx.param) || 0;
  if (ctx.fresh && wanted) activeFleet = wanted;
  await load();
  draw(ctx.fresh || !hadPage);
}
