import { translator, englishOnly } from "./i18n.js";
const tr = translator("view-projects");

// Projects: what fleets, corporations and alliances are working toward
// (the coordinator). Read-only for now: a plain verdict, then every project
// with its owner, steps and progress. Private projects of every corporation
// are shown here, marked private; the in-game news never shows them.

import { getJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, verdict, stat, rel, devBlock, devToggle } from "./ui.js";
import { prefs } from "./prefs.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;
const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const LEVEL = { fleet: tr("Fleet"), corporation: tr("Corporation"), alliance: tr("Alliance") };
const SOURCE = { rules: tr("the world"), brain: tr("the brain"), luna: tr("you"), news: tr("the news") };
const STATUS = { queued: tr("Waiting for room"), active: tr("Under way"), paused: tr("Paused"), done: tr("Done"), failed: tr("Failed"), cancelled: tr("Cancelled") };

function headline(data) {
  const c = data.coordinator || {};
  const projects = data.projects || [];
  const live = projects.filter((p) => p.status === "active" || p.status === "paused");
  const stalled = projects.filter((p) => (p.stepCounts || {}).stalled > 0 || p.overdue);
  if (!c.enabled) return verdict("idle", tr("The coordinator is off"), tr("Bots work their jobs as usual. Set EVEJS_PLAYER_BOTS_COORDINATOR=1 and rebuild to try projects; they are still being built and do nothing yet."));
  if (!c.running) return verdict("warn", tr("The coordinator is starting or restarting"), c.lastError ? tr("Last error: {0}", c.lastError) : tr("New projects wait until it is back. Running jobs carry on."));
  if (c.store && c.store.settling) return verdict("idle", tr("Settling after a restart"), tr("Project clocks start at {0}, an hour after the server came up.", new Date(c.store.settleEndsAt).toLocaleTimeString()));
  if (stalled.length) return verdict("warn", tr("{0} project{1} stalled or overdue", num(stalled.length), englishOnly(stalled.length === 1 ? "" : "s")), tr("They are retried with a growing wait, replanned after their deadline, and sent to their council if they keep failing."));
  if (!projects.length) return verdict("good", tr("The coordinator is running, with no projects yet"), tr("Projects arrive in later updates: supply chains first, then structures, holding systems and wars."));
  return verdict("good", tr("{0} project{1} under way", num(live.length), englishOnly(live.length === 1 ? "" : "s")), tr("Steps go to pilots through the director, within its load limits."));
}

function projectRow(p) {
  const counts = p.stepCounts || {};
  const steps = (p.steps || []).length;
  return `<tr>
    <td>${esc(p.title)}<br><span class="muted small">${esc(p.template)}${p.visibility === "private" ? (" " + tr("· private")) : ""}</span></td>
    <td>${esc(LEVEL[p.level] || p.level)}<br><span class="muted small">${esc(p.ownerName || "")}</span></td>
    <td>${esc(STATUS[p.status] || p.status)}${p.overdue ? ` <span class="muted small">${tr("(overdue)")}</span>` : ""}</td>
    <td>${num(p.progress || 0)}%<br><span class="muted small">${tr("{0} of {1} steps{2}", num(counts.done || 0), num(steps), counts.stalled ? tr(", {0} stalled", num(counts.stalled)) : "")}</span></td>
    <td>${esc(SOURCE[p.source] || p.source)}</td>
    <td>${p.createdAt ? esc(rel(p.createdAt)) : ""}</td>
  </tr>`;
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: tr("Projects"), href: "#projects" }]);
  const data = await getJSON("/api/projects");
  const c = data.coordinator || {};
  const projects = data.projects || [];
  const open = projects.filter((p) => !["done", "failed", "cancelled"].includes(p.status));
  const finished = projects.filter((p) => ["done", "failed", "cancelled"].includes(p.status));
  const caps = data.caps || {};
  const last = c.last || {};
  $("view").innerHTML = `${pageHead("list", tr("Projects"), tr("What fleets, corporations and alliances are working toward, step by step."), devToggle(prefs().developer))}
    ${headline(data)}
    <div class="stats">
      ${stat(tr("Under way"), num(open.filter((p) => p.status === "active").length), "", "", "list")}
      ${stat(tr("Waiting for room"), num(open.filter((p) => p.status === "queued").length), tr("over the caps"), "", "clock")}
      ${stat(tr("Finished"), num(finished.length), "", "", "history")}
      ${stat(tr("Room left"), num((last.room && last.room.projects) ?? (caps.server && caps.server.projects) ?? 0), tr("of {0} projects", num((caps.server && caps.server.projects) || 0)), "", "layers")}
    </div>
    ${panel("list", tr("Open projects"), tr("Private ones are marked; only this page shows them."), open.length
      ? table([tr("Project"), tr("Owner"), tr("State"), tr("Progress"), tr("Started by"), tr("Created")], open.map(projectRow))
      : emptyState("list", tr("No open projects"), tr("Nothing for the coordinator to do yet.")))}
    ${finished.length ? panel("history", tr("Finished"), tr("The most recent."), table([tr("Project"), tr("Owner"), tr("State"), tr("Progress"), tr("Started by"), tr("Created")], finished.slice(0, 50).map(projectRow))) : ""}
    <p class="muted small">${tr("Caps: a fleet runs 1 project; a corporation {0} public and {1} private; an alliance {2} public and {3} private. Your own projects don't count. Project clocks pause while the server is down and for the first hour after a start.", num((caps.corporation || {}).public || 0), num((caps.corporation || {}).private || 0), num((caps.alliance || {}).public || 0), num((caps.alliance || {}).private || 0))}</p>
    <p class="muted small">${tr("For the love of the Emperor, please open an issue on the linked GitHub if something is not working as intended, rather than reporting it in Discord.")}</p>
    ${prefs().developer ? devBlock(tr("Coordinator"), c) + devBlock(tr("Projects"), projects.slice(0, 50)) : ""}`;
}
