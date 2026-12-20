import { enumText } from "./i18n.js";
import { activityText } from "./i18n.js";
import { serverMessage } from "./server-messages.js";
import { translator, englishOnly } from "./i18n.js";
const tr = translator("drawer");

// Pilot drawer: everything about one pilot plus the orders the operator can
// give it.

import { getJSON, botCommand, corpCommand } from "./api.js";
import { $, esc, num, isk, portrait, stateTag, when, toast, corpLogo, emptyState } from "./ui.js";
import { icon } from "./icons.js";
import { isPinned, togglePin, remember } from "./prefs.js";

let current = { characterID: 0, onChange: null, pilot: null };
let lastFocus = null;

export function closeDrawer() {
  if (!current.characterID && !$("drawer-root").innerHTML) return;
  $("drawer-root").innerHTML = "";
  current = { characterID: 0, onChange: null, pilot: null };
  document.removeEventListener("keydown", onKey);
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  lastFocus = null;
}

function onKey(event) {
  if (event.key === "Escape" && !$("dialog").open && !document.querySelector(".palette")) closeDrawer();
}

const HEAD = (title) => `<div class="drawer-head"><strong>${esc(title)}</strong><button class="close" type="button" data-close aria-label="${tr("Close")}" title="${tr("Close (Esc)")}">${icon("close", { size: 18 })}</button></div>`;

export async function openPilot(characterID, onChange = null) {
  if (!current.characterID) lastFocus = document.activeElement;
  current = { characterID, onChange, pilot: null };
  document.addEventListener("keydown", onKey);
  $("drawer-root").innerHTML = `<div class="drawer-backdrop" data-close></div><aside class="drawer" role="dialog" aria-modal="true" aria-label="${tr("Pilot details")}" tabindex="-1">${HEAD(tr("Pilot"))}<div class="drawer-profile"><div class="skeleton" style="width:76px;height:76px;border-radius:12px"></div><div style="display:grid;gap:10px;align-content:center"><div class="skeleton" style="width:60%"></div><div class="skeleton" style="width:40%"></div></div></div></aside>`;
  $("drawer-root").querySelector(".drawer").focus();
  bind();
  await reload();
}

async function reload() {
  const id = current.characterID;
  if (!id) return;
  let pilot;
  try {
    pilot = await getJSON(`/api/bot?characterID=${id}`);
  } catch (error) {
    if (current.characterID !== id) return;
    $("drawer-root").querySelector(".drawer").innerHTML = `${HEAD(tr("Pilot"))}<section>${emptyState("alert", tr("Could not load this pilot"), error.message)}</section>`;
    return;
  }
  if (current.characterID !== id) return;
  current.pilot = pilot;
  remember({ href: `#pilot/${pilot.characterID}`, label: pilot.characterName, kind: "pilot" });
  const drawer = $("drawer-root").querySelector(".drawer");
  const scroll = drawer.scrollTop;
  drawer.innerHTML = drawerHtml(pilot);
  drawer.scrollTop = scroll;
}

function orderCard(title, iconName, act, opts = "", kind = "") {
  return `<div class="order-card"><div class="order-title">${icon(iconName, { size: 18 })}${esc(title)}</div>${opts ? `<div class="order-opts">${opts}</div>` : ""}<button class="btn small${kind ? ` ${kind}` : ""}" type="button" data-act="${act}">${icon("play", { size: 14 })}<span>${tr("Start")}</span></button></div>`;
}

function drawerHtml(p) {
  const op = p.currentOperation;
  const ticker = p.corporationTicker ? `[${esc(p.corporationTicker)}] ` : "";
  const working = ["working", "travelling", "holding"].includes(p.state);
  const pinned = isPinned(p.characterID);
  const quick = [
    p.paused
      ? `<button class="btn small primary" type="button" data-act="resume">${icon("play", { size: 16 })}<span>${tr("Resume")}</span></button>`
      : `<button class="btn small" type="button" data-act="pause">${icon("pause", { size: 16 })}<span>${tr("Pause")}</span></button>`,
    working ? `<button class="btn small" type="button" data-act="stop">${icon("stop", { size: 16 })}<span>${tr("Stop operation")}</span></button>` : "",
    p.operation && ["stopped", "holding", "failed"].includes(p.operation.status) ? `<button class="btn small" type="button" data-act="resume-op">${icon("refresh", { size: 16 })}<span>${tr("Resume operation")}</span></button>` : "",
    p.corporationID ? `<button class="btn small" type="button" data-act="recall">${icon("home", { size: 16 })}<span>${tr("Recall to corp HQ")}</span></button>` : "",
  ].filter(Boolean).join("");
  return `
  ${HEAD(tr("Pilot"))}
  <div class="drawer-profile">
    ${portrait(p.characterID, 256).replace("<img ", '<img class="avatar" ')}
    <div>
      <h2>${esc(p.characterName)}</h2>
      <div class="handle">${corpLogo(p.corporationID, 16, "corp-logo inline")}${ticker}${p.corporationID ? `<a href="#corporations/${esc(p.corporationID)}">${esc(p.corporationName)}</a>` : esc(p.corporationName || tr("No corporation"))}</div>
      <div class="profile-actions">
        <button class="btn small${pinned ? " contrast" : ""}" type="button" data-pin title="${pinned ? tr("Remove from the watch panel") : tr("Keep this pilot in the watch panel")}">${icon("pin", { size: 14 })}<span>${pinned ? tr("Pinned") : tr("Pin")}</span></button>
        <button class="btn small" type="button" data-copy="${esc(p.characterID)}" title="${tr("Copy the character ID")}">${icon("copy", { size: 14 })}<span>${tr("Copy ID")}</span></button>
      </div>
    </div>
    <div class="now"><strong>${esc(activityText(p.doing))}</strong>${p.reason ? `<div class="muted" style="margin-top:2px">${esc(activityText(serverMessage(p.reason)))}</div>` : ""}${p.retryAt ? `<div class="muted" style="margin-top:2px">${tr("The director retries {0}.", when(p.retryAt))}</div>` : ""}</div>
    <div class="profile-line">
      ${stateTag(p.state, p.stateLabel)}
      <span>${icon("briefcase")}${esc(enumText(p.specialty))}</span>
      <span>${icon("map-pin")}${esc(p.where)}${p.security !== null && p.security !== undefined ? ` (${Number(p.security).toFixed(1)})` : ""}</span>
      <span>${icon("ship")}${esc(p.shipName || (p.shipTypeID ? tr("Type {0}", p.shipTypeID) : tr("No ship")))}</span>
      ${p.createdAt ? `<span>${tr("{0}Joined {1}", icon("clock"), when(p.createdAt))}</span>` : ""}
    </div>
    <div class="actions">${quick}</div>
  </div>
  <section><h3>${tr("{0}Pilot", icon("info", { size: 18 }))}</h3><dl class="kv">
    <dt>${tr("Online")}</dt><dd>${p.connected ? (p.inSpace ? tr("Yes, in space") : tr("Yes, docked")) : tr("No")}</dd>
    <dt>${tr("Paused")}</dt><dd>${p.paused ? tr("Yes") : tr("No")}</dd>
    <dt>${tr("Character ID")}</dt><dd class="mono">${esc(p.characterID)}</dd>
  </dl></section>
  ${op ? `<section><h3>${tr("{0}Current operation · {1}", icon("activity", { size: 18 }), esc(activityText(op.kindLabel)))}</h3>
    <dl class="kv"><dt>${tr("Status")}</dt><dd>${esc(enumText(op.status))}${op.stage ? ` · ${esc(enumText(op.stage))}` : ""}</dd><dt>${tr("Started")}</dt><dd>${when(op.startedAt) || "—"}</dd><dt>${tr("Updated")}</dt><dd>${when(op.updatedAt) || "—"}</dd><dt>ID</dt><dd class="mono">${esc(op.operationID)}</dd></dl>
    ${op.history.length ? `<ol class="timeline" style="margin-top:14px">${op.history.slice().reverse().map((h) => `<li><time>${when(h.at)}</time> <strong>${esc(enumText(h.stageLabel || h.stage))}</strong><div>${esc(serverMessage(h.message))}</div></li>`).join("")}</ol>` : ""}
  </section>` : ""}
  ${p.training ? `<section><h3>${tr("{0}Skill training", icon("history", { size: 18 }))}</h3><dl class="kv">
    <dt>${tr("Training")}</dt><dd>${p.training.active && p.training.skillTypeID ? `${esc(p.training.skillName || tr("Skill {0}", p.training.skillTypeID))} ${esc(["", "I", "II", "III", "IV", "V"][p.training.toLevel] || p.training.toLevel)}${p.training.endsAt ? ` <span class="muted">${tr("· done {0}", when(p.training.endsAt))}</span>` : ""}` : tr("Nothing")}</dd>
    <dt>${tr("Queue")}</dt><dd>${p.training.queueLength ? tr("{0} level{1}{2}", num(p.training.queueLength), englishOnly(p.training.queueLength === 1 ? "" : "s"), p.training.queueEndsAt ? ` <span class="muted">${tr("· ends {0}", when(p.training.queueEndsAt))}</span>` : "") : tr("Empty")}</dd>
  </dl></section>` : ""}
  ${p.tasks && p.tasks.length ? `<section><h3>${tr("{0}Queued tasks", icon("list", { size: 18 }))}</h3>${p.tasks.map((t) => `<div style="margin-bottom:4px">${esc(t.kind)} · ${esc(enumText(t.status))}${t.stage ? ` · ${esc(enumText(t.stage))}` : ""} <span class="mono muted">${esc(t.taskID)}</span></div>`).join("")}</section>` : ""}
  ${p.director && (p.director.lastMessage || p.director.lastAssignment) ? `<section><h3>${tr("{0}Director's last note", icon("sparkle", { size: 18 }))}</h3><p>${esc(p.director.lastAssignment ? `${enumText(p.director.lastAssignment)}: ` : "")}${esc(serverMessage(p.director.lastMessage) || "—")}</p>${p.director.cooldownUntil ? `<p class="muted" style="margin-top:4px">${tr("Cooling down until {0}.", esc(new Date(p.director.cooldownUntil).toLocaleTimeString()))}</p>` : ""}</section>` : ""}
  <section><h3>${tr("{0}Recent operations", icon("history", { size: 18 }))}</h3>${(p.recentOperations || []).map((o) => `<div style="margin-bottom:10px"><strong>${esc(enumText(o.kindLabel || o.kind))}</strong> <span class="muted">· ${esc(enumText(o.status))} · ${when(o.updatedAt)}</span>${Number(o.spent) || Number(o.proceeds) ? ` <span class="muted">·</span> ${Number(o.spent) ? `<span class="isk-out">−${esc(isk(o.spent))}</span>` : ""}${Number(o.spent) && Number(o.proceeds) ? " / " : ""}${Number(o.proceeds) ? `<span class="isk-in">+${esc(isk(o.proceeds))}</span>` : ""}` : ""}<div class="muted" style="font-size:13.5px">${esc(serverMessage(o.lastAction) || "")}</div></div>`).join("") || `<p class="muted">${tr("None recorded.")}</p>`}</section>
  <section><h3>${tr("{0}Give an order", icon("bolt", { size: 18 }))}</h3>
    <div class="order-grid">
      ${orderCard(tr("Mine"), "ore", "mine", `<label class="muted">${tr("Trips")} <input class="field" style="width:64px" type="number" min="1" max="20" value="1" data-arg="trips"></label><label class="muted">${tr("Station")} <input class="field" style="width:120px" type="number" min="1" placeholder="${tr("nearest")}" data-arg="station"></label>`)}
      ${orderCard(tr("Set up a PI colony"), "planet", "colony")}
      ${orderCard(tr("Explore wormholes"), "link", "explore")}
      ${orderCard(tr("Combat patrol"), "target", "combat", `<select class="field" data-arg="mode" aria-label="${tr("Patrol type")}"><option value="">${tr("By specialty")}</option><option value="security">${tr("Security")}</option><option value="war">${tr("War")}</option><option value="piracy">${tr("Piracy")}</option><option value="nullsec-conflict">${tr("Null-sec conflict")}</option><option value="gate-camp">${tr("Gate camp (HQ)")}</option></select>`)}
      ${orderCard(tr("Upgrade ship"), "upgrade", "upgrade", `<select class="field" data-arg="role" aria-label="${tr("Ship role")}"><option value="">${tr("By specialty")}</option><option value="mining">${tr("Mining")}</option><option value="logistics">${tr("Logistics")}</option><option value="security">${tr("Security")}</option><option value="piracy">${tr("Piracy")}</option><option value="sovereignty">${tr("Sovereignty")}</option><option value="trade">${tr("Trade hauler")}</option></select><label class="muted check"><input type="checkbox" data-arg="force"> ${tr("Force")}</label>`)}
    </div>
    <p class="muted small" style="margin-top:12px">${p.paused ? tr("This pilot is paused. Starting a job resumes it, and the director takes over again once the job ends.") : tr("When a job you start here ends, the director takes over again.")}</p>
  </section>`;
}

function bind() {
  const root = $("drawer-root");
  root.onclick = async (event) => {
    if (event.target.closest("[data-close]")) return closeDrawer();
    if (event.target.closest("a[href^='#corporations/']")) return closeDrawer();
    const pin = event.target.closest("[data-pin]");
    if (pin && current.pilot) {
      const nowPinned = togglePin(current.pilot.characterID, current.pilot.characterName);
      toast(nowPinned ? tr("{0} is pinned to the watch panel.", current.pilot.characterName) : tr("{0} is unpinned.", current.pilot.characterName));
      $("drawer-root").querySelector(".drawer").innerHTML = drawerHtml(current.pilot);
      return;
    }
    const copy = event.target.closest("[data-copy]");
    if (copy) {
      try {
        await navigator.clipboard.writeText(copy.dataset.copy);
        toast(tr("Copied character ID {0}.", copy.dataset.copy));
      } catch {
        toast(tr("Character ID {0}", copy.dataset.copy));
      }
      return;
    }
    const button = event.target.closest("[data-act]");
    if (!button) return;
    const drawer = root.querySelector(".drawer");
    const card = button.closest(".order-card") || drawer;
    const arg = (name) => card.querySelector(`[data-arg="${name}"]`);
    const action = button.dataset.act;
    const id = current.characterID;
    button.disabled = true;
    try {
      let result;
      if (action === "recall") {
        const pilot = current.pilot || await getJSON(`/api/bot?characterID=${id}`);
        result = await corpCommand(pilot.corporationID, "recall", { characterIDs: [id] }).then((data) => ({ ok: 1, message: data.message })).catch((error) => ({ ok: 0, message: error.message }));
      } else {
        const args = {};
        if (action === "mine") { args.trips = Number(arg("trips").value) || 1; if (Number(arg("station").value)) args.station = Number(arg("station").value); }
        if (action === "combat" && arg("mode").value) args.mode = arg("mode").value;
        if (action === "upgrade") { if (arg("role").value) args.role = arg("role").value; args.force = arg("force").checked; }
        result = await botCommand([id], action, args);
      }
      toast(result.message, result.ok ? "good" : "bad");
      await reload();
      if (current.onChange) current.onChange();
    } catch (error) {
      toast(error.message, "bad");
    } finally {
      button.disabled = false;
    }
  };
}

export function pilotCountLabel(count) {
  return tr("{0} pilot{1}", num(count), englishOnly(Number(count) === 1 ? "" : "s"));
}
