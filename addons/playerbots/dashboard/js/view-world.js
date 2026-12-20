import { enumText } from "./i18n.js";
import { translator, englishOnly } from "./i18n.js";
const tr = translator("view-world");

// World: where pilots are (systems), fleets, wars, structures and
// sovereignty (territory). Killmails have their own page (view-killmails.js).

import { getJSON } from "./api.js";
import { $, esc, num, isk, stat, emptyRow, security, corpLogo, pageHead, icon, notice, verdict, rel, devBlock } from "./ui.js";
import { prefs, setPref } from "./prefs.js";

let killboard = null;
let killboardAt = 0;
let wormholes = null;
let wormholesAt = 0;
let wormholesCorp = "";

function tabs(active) {
  const items = [["systems", tr("Systems"), "map-pin"], ["territory", tr("Territory"), "flag"], ["wormholes", tr("Wormholes"), "link"]];
  return `<nav class="tabs" aria-label="${tr("World sections")}">${items.map(([id, label, iconName]) => `<a href="#world${id === "systems" ? "" : `/${id}`}" class="${id === active ? "active" : ""}"${id === active ? ' aria-current="page"' : ""}>${icon(iconName, { size: 18 })}${label}</a>`).join("")}</nav>`;
}

function systemsHtml(summary) {
  const systems = summary.systems || [];
  const total = Number(summary.roster?.total) || 1;
  const limit = Number(summary.systemCapacity?.autonomousBotsPerSystem) || 0;
  const over = systems.filter((s) => s.overAutonomousLimit);
  return `${limit ? notice(`${tr("Per-system limit:")} <strong>${num(limit)}</strong> ${tr("autonomous pilots. It stops pilots entering space in a full system and makes the director move residents out when it assigns them work. Seeding places new pilots in their race's starter system without checking it, so starter systems can run over while work is off.{0}", over.length ? ` <strong>${tr("{0} systems are over the limit now.", num(over.length))}</strong>` : "")}`, "info") : ""}
  <div class="panel"><div class="panel-head"><div><h2>${tr("{0}{1} systems with pilots", icon("map-pin"), num(systems.length))}</h2><p>${tr("Where each pilot was last recorded, docked or in space")}</p></div></div>
  <div class="table-wrap"><table><thead><tr><th>${tr("System")}</th><th>${tr("Security")}</th><th class="num">${tr("Online (Total)")}</th><th>${tr("Share of roster")}</th><th></th></tr></thead><tbody>
  ${systems.map((s) => `<tr><td><strong>${esc(s.systemName)}</strong><span class="sub mono">${esc(s.systemID)}</span></td><td>${security(s.security)}<td class="num">${num(s.onlineCount)} <span class="muted">(${num(s.botCount)})</span></td>
    <td><span class="bar${s.overAutonomousLimit ? " over" : ""}"><i style="width:${Math.max(2, Math.round(s.botCount * 100 / total))}%"></i></span> <span class="muted">${(s.botCount * 100 / total).toFixed(1)}%</span></td>
    <td>${s.overAutonomousLimit ? `<span class="state warn">${tr("{0} over limit", num(s.botCount - limit))}</span>` : ""}</td></tr>`).join("") || emptyRow(5, tr("No pilot locations yet."))}
  </tbody></table></div></div>`;
}

function territoryHtml(summary) {
  const a = summary.activity || {};
  const t = summary.territory || {};
  const fleets = t.fleets || [];
  const wars = t.wars || [];
  const structures = t.structures || [];
  const sov = t.sovereignty || [];
  const systemName = new Map((summary.systems || []).map((s) => [Number(s.systemID), s.systemName]));
  return `<div class="stats">${stat(tr("Fleets"), num(a.fleets), tr("{0} pilots · {1} humans", num(a.botFleetMembers), num(a.humanFleetMembers)), "cyan", "users")}${stat(tr("Wars"), num(a.activeWars), tr("active or ending"), "red", "target")}${stat(tr("Structures"), num(a.structures), tr("{0} low power · {1} without core", num(a.lowPowerStructures), num(a.structuresMissingQuantumCore)), "amber", "corporations")}${stat(tr("Sovereign systems"), num(a.claimedSystems), "", "violet", "flag")}</div>
  <div class="panel"><div class="panel-head"><h2>${tr("{0}Fleets", icon("users"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Fleet")}</th><th class="num">${tr("Members")}</th><th class="num">${tr("Bots")}</th><th class="num">${tr("Humans")}</th><th>${tr("System")}</th></tr></thead><tbody>
    ${fleets.map((f) => `<tr><td><strong>${esc(f.name)}</strong></td><td class="num">${num(f.memberCount)}</td><td class="num">${num(f.botMembers)}</td><td class="num">${num(f.humanMembers)}</td><td>${esc(systemName.get(Number(f.solarSystemID)) || (f.solarSystemID ? tr("System {0}", f.solarSystemID) : "—"))}</td></tr>`).join("") || emptyRow(5, tr("No active fleets."))}</tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${tr("{0}Wars", icon("target"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Attacker")}</th><th>${tr("Defender")}</th><th>${tr("Status")}</th><th>${tr("Type")}</th></tr></thead><tbody>
    ${wars.map((w) => `<tr><td><strong>${esc(w.declaredByName)}</strong></td><td><strong>${esc(w.againstName)}</strong></td><td><span class="state ${w.status === "active" ? "bad" : w.status === "ending" ? "warn" : "idle"}">${esc(enumText(w.status))}</span></td><td>${w.mutual ? tr("Mutual") : tr("Declared")}</td></tr>`).join("") || emptyRow(4, tr("No wars."))}</tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${tr("{0}Upwell structures", icon("corporations"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Structure")}</th><th>${tr("System")}</th><th>${tr("Power")}</th><th>${tr("Core")}</th><th>${tr("State")}</th></tr></thead><tbody>
    ${structures.map((s) => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.solarSystemName || "—")}</td><td><span class="state ${s.upkeep === "full_power" ? "good" : s.upkeep === "low_power" ? "warn" : "bad"}">${esc(String(s.upkeep).replaceAll("_", " "))}</span></td><td>${s.hasQuantumCore ? tr("Installed") : `<span class="muted">${tr("Missing")}</span>`}</td><td>${esc(String(s.state).replaceAll("_", " "))}</td></tr>`).join("") || emptyRow(5, tr("No structures."))}</tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${tr("{0}Sovereignty", icon("flag"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("System")}</th><th>${tr("Alliance")}</th></tr></thead><tbody>
    ${sov.map((s) => `<tr><td><strong>${esc(s.solarSystemName)}</strong></td><td>${esc(s.allianceName)}</td></tr>`).join("") || emptyRow(2, tr("No sovereignty claims."))}</tbody></table></div></div>`;
}

// ---------------------------------------------------------------- wormholes
// A chain map in the manner of wormhole mappers: one corporation's charted
// holes with their signature IDs, type, where they lead, mass and life as last
// seen, every system's class, effect, statics and signatures, and the
// corporation's explorers stranded behind a collapsed hole.

function systemBand(system) {
  if (!system || system.wormholeSpace) return "wspace";
  const sec = Number(system.security);
  if (!Number.isFinite(sec)) return "null";
  return sec >= 0.45 ? "high" : sec > 0 ? "low" : "null";
}

function classLabel(system) {
  if (!system) return "";
  if (system.wormholeSpace) return system.classLabel || (system.wormholeClassID ? `C${system.wormholeClassID}` : tr("W-space"));
  const sec = Number(system.security);
  return Number.isFinite(sec) ? sec.toFixed(1) : "";
}

function staticsText(system) {
  return (system && system.statics || []).map((s) => `${s.code}→${s.leadsTo}`).join(" ");
}

const LIFE = { stable: ["good", tr("stable")], eol: ["warn", tr("end of life")], critical: ["bad", tr("< 1 h left")] };
const MASS = { stable: ["good", tr("stable")], reduced: ["warn", tr("reduced")], critical: ["bad", tr("critical")] };

function lifeCell(l) {
  if (!l.alive) return `<span class="state idle">${tr("collapsed")}</span>`;
  const [tone, label] = LIFE[l.lifeStatus] || LIFE.stable;
  const since = l.lifeStatus !== "stable" && l.eolSeenAt ? tr("since {0}", new Date(l.eolSeenAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) : "";
  return `<span class="state ${tone}">${label}</span><span class="sub">${esc([l.lifetimeHours ? tr("{0} h type", num(l.lifetimeHours)) : "", since].filter(Boolean).join(" · ") || l.age || "")}</span>`;
}

function massCell(l) {
  const [tone, label] = MASS[l.massStatus] || MASS.stable;
  const share = Number(l.totalMass) > 0 ? ` ${Math.round(100 * Number(l.remainingMass) / Number(l.totalMass))}%` : "";
  return `<span class="state ${tone}">${label}${share}</span><span class="sub">${esc(l.shipSize ? tr("{0} ships", enumText(l.shipSize)) : l.maxShipMass || "")}</span>`;
}

// Columns by hops from known space: column 0 is where the scouts scanned
// from, each wormhole leads one column further out.
function layoutWormholes(systems, links) {
  const byID = new Map(systems.map((s) => [s.systemID, s]));
  const adjacent = new Map();
  for (const link of links) {
    for (const [a, b] of [[link.from, link.to], [link.to, link.from]]) {
      if (!adjacent.has(a)) adjacent.set(a, []);
      adjacent.get(a).push(b);
    }
  }
  const linked = [...adjacent.keys()].filter((id) => byID.has(id));
  const layer = new Map();
  const roots = linked.filter((id) => !byID.get(id).wormholeSpace && links.some((l) => l.from === id && Number(l.depth) === 0));
  const queue = (roots.length ? roots : linked.slice(0, 1)).map((id) => { layer.set(id, 0); return id; });
  const visit = () => {
    while (queue.length) {
      const id = queue.shift();
      for (const next of adjacent.get(id) || []) {
        if (!layer.has(next) && byID.has(next)) { layer.set(next, layer.get(id) + 1); queue.push(next); }
      }
    }
  };
  visit();
  for (const id of linked) if (!layer.has(id)) { layer.set(id, 0); queue.push(id); visit(); }
  const columns = [];
  for (const [id, column] of layer) (columns[column] ||= []).push(id);
  const row = new Map();
  columns.forEach((ids, column) => {
    // Under the parents they hang from, to keep links short.
    const weight = (id) => {
      const parents = (adjacent.get(id) || []).filter((other) => layer.get(other) === column - 1 && row.has(other));
      return parents.length ? parents.reduce((sum, other) => sum + row.get(other), 0) / parents.length : 0;
    };
    ids.sort((a, b) => weight(a) - weight(b) || byID.get(a).name.localeCompare(byID.get(b).name));
    ids.forEach((id, index) => row.set(id, index));
  });
  return { layer, row, columns, byID };
}

function linkClass(l) {
  if (!l.alive) return "wh-link dead";
  return ["wh-link", l.massStatus && l.massStatus !== "stable" ? l.massStatus : "", l.lifeStatus && l.lifeStatus !== "stable" ? "eol" : "", l.shipSize === "Frigate" ? "small" : ""].filter(Boolean).join(" ");
}

function wormholeSvg(data) {
  const links = data.links || [];
  if (!links.length) return "";
  const { layer, row, columns, byID } = layoutWormholes(data.systems || [], links);
  const stranded = new Map();
  for (const s of data.stranded || []) (stranded.get(s.systemID) || stranded.set(s.systemID, []).get(s.systemID)).push(s.name);
  const colW = 230, rowH = 72, padX = 20, padY = 26;
  const rows = Math.max(1, ...columns.map((ids) => (ids || []).length));
  const width = padX * 2 + Math.max(1, columns.length) * colW;
  const height = padY * 2 + rows * rowH;
  const at = (id) => ({ x: padX + 8 + layer.get(id) * colW, y: padY + row.get(id) * rowH });
  const paths = links.filter((l) => layer.has(l.from) && layer.has(l.to)).map((l) => {
    const a = at(l.from), b = at(l.to);
    const mx = (a.x + b.x) / 2;
    const title = [`${l.sigID || "?"} ${l.code || ""} → ${l.leadsTo || ""}`, l.kind, tr("life {0}", (LIFE[l.lifeStatus] || LIFE.stable)[1]), tr("mass {0}", (MASS[l.massStatus] || MASS.stable)[1]), l.shipSize ? tr("{0} ships", enumText(l.shipSize)) : "", l.alive ? "" : tr("collapsed"), l.reportedByName ? tr("by {0}", l.reportedByName) : ""].filter(Boolean).join(" · ");
    return `<g><title>${esc(title)}</title><path class="${linkClass(l)}" d="M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}"/>` +
      `<text class="wh-link-code" x="${mx}" y="${(a.y + b.y) / 2 - 5}" text-anchor="middle">${esc(l.typeCode || l.code || "")}</text></g>`;
  }).join("");
  const nodes = [...layer.keys()].map((id) => {
    const s = byID.get(id);
    const { x, y } = at(id);
    const lost = stranded.get(id) || [];
    const detail = [classLabel(s), s.effect, staticsText(s)].filter(Boolean).join(" · ");
    return `<g class="wh-node ${systemBand(s)}${lost.length ? " stranded" : ""}"><title>${esc(`${s.name} (${classLabel(s)})${s.region ? ` · ${s.region}` : ""}${s.effect ? ` · ${s.effect}` : ""}${s.scannedAt ? (" " + tr("· scanned {0}", new Date(s.scannedAt).toLocaleString())) : (" " + tr("· not scanned"))}${lost.length ? (" " + tr("· stranded here: {0}", lost.join(", "))) : ""}`)}</title>` +
      `<circle cx="${x}" cy="${y}" r="7"/><text x="${x + 13}" y="${y + 1}">${esc(s.name)}</text>` +
      `<text class="sub" x="${x + 13}" y="${y + 15}">${esc(detail)}</text>` +
      `${lost.length ? `<text class="wh-stranded" x="${x + 13}" y="${y + 29}">⚠ ${esc(lost.join(", "))}</text>` : ""}</g>`;
  }).join("");
  return `<div class="wh-map"><svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${tr("Wormhole network map")}">${paths}${nodes}</svg></div>
  <div class="wh-legend"><span><i class="high"></i>${tr("High-sec")}</span><span><i class="low"></i>${tr("Low-sec")}</span><span><i class="null"></i>${tr("Null-sec")}</span><span><i class="wspace"></i>${tr("Wormhole space")}</span><span><b class="wh-key reduced"></b>${tr("Mass reduced")}</span><span><b class="wh-key critical"></b>${tr("Mass critical")}</span><span><b class="wh-key eol"></b>${tr("End of life")}</span><span><b class="wh-key small"></b>${tr("Frigate hole")}</span><span><b class="wh-key dead"></b>${tr("Collapsed")}</span></div>`;
}

function signatureList(system) {
  const sigs = system.signatures || [];
  if (!sigs.length) return `<span class="muted">${tr("none recorded")}</span>`;
  return sigs.map((sig) => `<span class="nowrap"><span class="mono">${esc(sig.sigID || "???")}</span> ${esc(sig.group === "Wormhole" ? enumText(sig.group) : sig.group)}${sig.label && sig.group !== "Wormhole" ? `: ${esc(sig.label)}` : sig.group === "Wormhole" ? ` ${esc(sig.label)}` : ""}${sig.alive === false ? (" " + tr("(gone)")) : ""}</span>`).join("<br>");
}

export function wormholePicker(corporations, selected) {
  const list = (corporations || []).filter((c) => Number(c.botCount) > 0);
  return `<select class="field" data-wh="corp" aria-label="${tr("Corporation")}">${list.map((c) =>
    `<option value="${esc(c.corporationID)}"${String(c.corporationID) === String(selected) ? " selected" : ""}>${esc(c.corporationName || c.corporationID)}</option>`).join("")}</select>`;
}

export function wormholesHtml(data) {
  const stats = data.stats || {};
  const links = data.links || [];
  const systems = data.systems || [];
  const stranded = data.stranded || [];
  const byID = new Map(systems.map((s) => [s.systemID, s]));
  const name = (id) => esc(byID.get(id)?.name || tr("System {0}", id));
  const alive = links.filter((l) => l.alive).length;
  const explorers = data.explorers || [];
  const head = stranded.length
    ? verdict("warn", tr("{0} explorer{1} stranded", num(stranded.length), englishOnly(stranded.length === 1 ? "" : "s")), tr("A hole collapsed behind them. They scan for a way out, then use a filament; a hole this corporation charts into their system gets them out."))
    : !explorers.length
    ? verdict("idle", tr("No explorers in this corporation"), tr("Corporations staff exploration through their job mix; give one the \"Chart the unknown\" order to lean into it."))
    : !links.length
    ? verdict("idle", tr("Nothing charted yet"), tr("{0} explorer(s) in this corporation. Charted wormholes appear here after their first scan.", explorers.length))
    : verdict("good", tr("{0} open wormhole{1} charted", num(alive), englishOnly(alive === 1 ? "" : "s")), tr("{0} explorer(s) report into this corporation's map. Hover a link or system for details.", num(explorers.length)));
  return `${head}
  <div class="stats">${stat(tr("Wormholes"), num(links.length), tr("{0} open · {1} collapsed", num(alive), num(links.length - alive)), "violet", "link")}${stat(tr("Systems scanned"), num(stats.systemsScanned), tr("{0} in wormhole space", num(systems.filter((s) => s.wormholeSpace).length)), "cyan", "map-pin")}${stat(tr("Sites hacked"), num(stats.sitesHacked), tr("{0} containers opened", num(stats.containersOpened)), "amber", "target")}${stat(tr("Explorers"), num(explorers.length), tr("{0} filaments carried · {1} strandings", num(explorers.reduce((sum, e) => sum + Number(e.filaments || 0), 0)), num(stats.strandings)), "", "users")}</div>
  ${stranded.length ? `<div class="panel"><div class="panel-head"><h2>${tr("{0}Stranded explorers", icon("alert"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Pilot")}</th><th>${tr("System")}</th><th>${tr("Since")}</th><th class="num">${tr("Scans")}</th><th class="num">${tr("Filaments")}</th><th>${tr("Where")}</th></tr></thead><tbody>
    ${stranded.map((s) => `<tr><td><strong>${esc(s.name)}</strong></td><td>${esc(s.systemName)}<span class="sub">${esc(byID.get(s.systemID)?.classLabel || "")}</span></td><td>${esc(rel(s.since))}</td><td class="num">${num(s.scans)}</td><td class="num">${num(s.filaments)}</td><td>${s.inSpace ? `<span class="state warn">${tr("in space, can be probed")}</span>` : `<span class="muted">${tr("out of sight")}</span>`}</td></tr>`).join("")}
  </tbody></table></div></div>` : ""}
  <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Chain map", icon("link"))}</h2><p>${tr("What this corporation's explorers have scanned and scouted; links not seen for a day drop off")}</p></div></div>
    ${wormholeSvg(data) || `<div class="panel-body muted">${tr("No wormholes charted yet.")}</div>`}</div>
  <div class="panel"><div class="panel-head"><h2>${tr("{0}Connections", icon("list"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Signature")}</th><th>${tr("From")}</th><th>${tr("To")}</th><th>${tr("Type")}</th><th>${tr("Life")}</th><th>${tr("Mass")}</th><th>${tr("Reported")}</th></tr></thead><tbody>
    ${links.map((l) => `<tr><td class="mono">${esc(l.sigID || "—")}<span class="sub">${esc(l.farSigID ? tr("far side {0}", l.farSigID) : "")}</span></td><td><strong>${name(l.from)}</strong></td><td>${name(l.to)}<span class="sub">${esc(l.leadsTo || "")}</span></td><td class="mono">${esc(l.typeCode || l.code || "—")}<span class="sub">${esc([l.code && l.code !== l.typeCode ? l.code : "", l.kind].filter(Boolean).join(" · "))}</span></td><td>${lifeCell(l)}</td><td>${massCell(l)}</td><td>${esc(l.reportedByName || "—")}<span class="sub">${esc(rel(l.lastSeenAt))}</span></td></tr>`).join("") || emptyRow(7, tr("No wormholes charted yet."))}
  </tbody></table></div></div>
  <div class="panel"><div class="panel-head"><h2>${tr("{0}Systems", icon("map-pin"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("System")}</th><th>${tr("Class")}</th><th>${tr("Effect")}</th><th>${tr("Statics")}</th><th>${tr("Signatures")}</th><th class="num">${tr("Unresolved")}</th><th>${tr("Scanned")}</th></tr></thead><tbody>
    ${[...systems].sort((a, b) => String(b.scannedAt || "").localeCompare(String(a.scannedAt || "")) || a.name.localeCompare(b.name)).map((s) => `<tr><td><strong>${esc(s.name)}</strong><span class="sub">${esc(s.region || "")}</span></td><td>${s.wormholeSpace ? esc(classLabel(s)) : security(s.security)}</td><td>${esc(s.effect || "—")}</td><td class="mono">${esc(staticsText(s) || "—")}</td><td>${signatureList(s)}</td><td class="num">${num(s.unresolved)}</td><td>${s.scannedAt ? `${esc(s.scannedByName || "—")}<span class="sub">${esc(rel(s.scannedAt))}</span>` : `<span class="muted">${tr("not scanned")}</span>`}</td></tr>`).join("") || emptyRow(7, tr("No systems yet."))}
  </tbody></table></div></div>
  ${devBlock(tr("Raw wormhole map"), data)}`;
}

function side(category) {
  const c = String(category || "other").toLowerCase();
  const label = { playerbot: tr("Playerbot"), player: tr("Capsuleer"), npc: "NPC", structure: tr("Structure") }[c] || tr("Unknown");
  return `<span class="side ${esc(c)}">${label}</span>`;
}

function shipIcon(typeID) {
  const id = Math.trunc(Number(typeID));
  return id > 0 ? `<img src="/api/ship-render?typeID=${id}&amp;size=64" alt="" loading="lazy">` : "";
}

export function killboardHtml(data) {
  const recent = data.recent || [];
  return `<div class="stats">${stat(tr("Killmails"), num(data.total), tr("{0} in 24 h · {1} in 7 days", num(data.day), num(data.week)), "cyan", "target")}${stat(tr("Playerbot losses"), num(data.playerbotDeaths), tr("{0} playerbot final blows", num(data.playerbotFinalBlows)), "amber", "ship")}${stat(tr("NPC losses"), num(data.npcDeaths), tr("{0} NPC final blows", num(data.npcFinalBlows)), "violet", "shield")}${stat(tr("Capsuleer losses"), num(data.playerDeaths), tr("{0} pods", num(data.pods)), "red", "user")}</div>
  <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Latest kills", icon("target"))}</h2><p>${tr("NPCs can fly capsuleer hulls; the side comes from the pilot, not the ship")}</p></div></div><div class="table-wrap"><table>
    <thead><tr><th>${tr("When")}</th><th>${tr("Victim")}</th><th>${tr("Ship")}</th><th>${tr("System")}</th><th>${tr("Final blow")}</th><th class="num">${tr("Lost")}</th></tr></thead><tbody>
    ${recent.map((k) => `<tr><td class="nowrap">${esc(k.time ? new Date(k.time).toLocaleString() : "—")}</td>
      <td>${side(k.victimCategory)} <strong>${esc(k.victimName)}</strong><span class="sub">${esc(k.victimCorporationName || "")}</span></td>
      <td><div class="kill-ship">${shipIcon(k.victimShipTypeID)}<span>${esc(k.victimShipName)}</span></div></td>
      <td>${esc(k.systemName)}</td>
      <td>${side(k.finalCategory)} <strong>${esc(k.finalName)}</strong><span class="sub">${esc(k.finalCorporationName || "")}</span></td>
      <td class="num">${esc(isk(k.iskLost))}</td></tr>`).join("") || emptyRow(6, tr("No killmails yet."))}</tbody></table></div></div>
  <div class="grid-2">
    <div class="panel"><div class="panel-head"><h2>${tr("{0}Playerbot pilots", icon("users"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Pilot")}</th><th class="num">${tr("Kills")}</th><th class="num">${tr("Losses")}</th></tr></thead><tbody>
      ${(data.pilots || []).map((p) => `<tr><td><strong>${esc(p.name)}</strong></td><td class="num">${num(p.kills)}</td><td class="num">${num(p.losses)}</td></tr>`).join("") || emptyRow(3, tr("None yet."))}</tbody></table></div></div>
    <div class="panel"><div class="panel-head"><h2>${tr("{0}Corporations", icon("corporations"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Corporation")}</th><th class="num">${tr("Kills")}</th><th class="num">${tr("NPC kills")}</th><th class="num">${tr("Losses")}</th></tr></thead><tbody>
      ${(data.corporations || []).map((c) => `<tr><td>${corpLogo(c.corporationID, 16, "corp-logo inline")}<strong>${esc(c.name)}</strong></td><td class="num">${num(c.kills)}</td><td class="num">${num(c.npcKills)}</td><td class="num">${num(c.losses)}</td></tr>`).join("") || emptyRow(4, tr("None yet."))}</tbody></table></div></div>
  </div>
  <div class="panel"><div class="panel-head"><h2>${tr("{0}Most destroyed ships", icon("ship"))}</h2></div><div class="table-wrap"><table><thead><tr><th>${tr("Ship")}</th><th class="num">${tr("Lost")}</th></tr></thead><tbody>
    ${(data.ships || []).map((s) => `<tr><td><div class="kill-ship">${shipIcon(s.typeID)}<span>${esc(s.name)}</span></div></td><td class="num">${num(s.lost)}</td></tr>`).join("") || emptyRow(2, tr("None yet."))}</tbody></table></div></div>`;
}

export async function render(ctx) {
  if (ctx.param === "killboard") {
    location.hash = "#killmails";
    return;
  }
  const tab = ["territory", "wormholes"].includes(ctx.param) ? ctx.param : "systems";
  ctx.setCrumbs([{ label: tr("World"), href: "#world" }, { label: tr(tab[0].toUpperCase() + tab.slice(1)) }]);
  const summary = await ctx.loadSummary(false);
  let body;
  let actions = "";
  if (tab === "killboard") {
    if (!killboard || ctx.fresh || Date.now() - killboardAt > 30_000) {
      killboard = await getJSON("/api/kills");
      killboardAt = Date.now();
    }
    body = killboardHtml(killboard);
  } else if (tab === "wormholes") {
    // One corporation at a time: each sees only what its own explorers charted.
    const corps = (summary.corporations || []).filter((c) => Number(c.botCount) > 0);
    if (!corps.some((c) => String(c.corporationID) === wormholesCorp)) {
      let remembered = "";
      try { remembered = String(prefs().wormholeCorp || ""); } catch (_) { remembered = ""; }
      wormholesCorp = corps.some((c) => String(c.corporationID) === remembered) ? remembered : String(corps[0]?.corporationID || "");
      wormholes = null;
    }
    if (!wormholes || ctx.fresh || Date.now() - wormholesAt > 30_000) {
      wormholes = wormholesCorp ? await getJSON(`/api/wormholes?corp=${encodeURIComponent(wormholesCorp)}`) : { stats: {}, links: [], systems: [], explorers: [], stranded: [] };
      wormholesAt = Date.now();
    }
    actions = wormholePicker(corps, wormholesCorp);
    body = wormholesHtml(wormholes);
  } else {
    body = tab === "territory" ? territoryHtml(summary) : systemsHtml(summary);
  }
  $("view").innerHTML = `${pageHead("world", tr("World"), tr("Where pilots are, what they hold, and who they fight."), actions)}${tabs(tab)}${body}`;
  $("view").querySelectorAll("img").forEach((img) => img.addEventListener("error", () => { img.hidden = true; }, { once: true }));
  $("view").querySelector('[data-wh="corp"]')?.addEventListener("change", (event) => {
    wormholesCorp = event.target.value;
    try { setPref("wormholeCorp", wormholesCorp); } catch (_) { /* per-viewer only */ }
    wormholes = null;
    void render(ctx);
  });
}
