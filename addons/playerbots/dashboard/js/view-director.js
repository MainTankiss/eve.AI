import { enumText } from "./i18n.js";
import { translator } from "./i18n.js";
const tr = translator("view-director");

// Director: the separate process that gives idle bots work. Whether it runs,
// how fast it hands out jobs, the working cap it keeps under server load, the
// mix of jobs, and why bots are left without one. "In space" and "working,
// simulated" are shown apart: bots no player can see work without a ship in
// space.

import { getJSON, postJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, stat, notice } from "./ui.js";
import { loadHistory, populationChart, lineChart } from "./charts.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;
const table = (head, rows) => `<div class="table-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
const ago = (iso) => {
  if (!iso) return tr("never");
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return seconds < 90 ? tr("{0}s ago", seconds) : tr("{0} min ago", Math.round(seconds / 60));
};

let timer = null;

export async function render(ctx) {
  ctx.setCrumbs([{ label: tr("Director"), href: "#director" }]);
  const [data, samples] = await Promise.all([getJSON("/api/director"), loadHistory()]);
  const worker = data.worker || {};
  const snapshot = data.snapshot || {};
  const batch = data.lastBatch || {};
  const minute = worker.lastMinute || {};
  const ten = worker.tenMinutes || {};
  const working = Number(snapshot.working) || 0;
  const simulated = Number(snapshot.simulated) || 0;
  const state = !data.enabled ? [tr("Off"), tr("The in-server director gives out jobs and idle bots rotate online.")]
    : data.running ? [tr("Running"), tr("Process {0}, up since {1}; {2} restart(s).", data.pid, ago(data.startedAt), data.restarts || 0)]
      : [tr("Down"), tr("No new jobs until it restarts{0}.", data.lastExit ? (" " + tr("(last exit {0}, code {1})", ago(data.lastExit.at), data.lastExit.code)) : "")];
  // Settings live on the Settings page (Work: Director process).
  const action = `<a class="btn" href="#settings/work">${icon("settings")}<span>${tr("Director settings")}</span></a>`;
  const kinds = Object.entries(snapshot.kinds || {}).sort((a, b) => b[1] - a[1]);
  const assignedKinds = Object.entries(worker.assignedKinds || {});
  $("view").innerHTML = `${pageHead("target", tr("Director"), tr("The process that gives idle bots work: pace, working cap, job mix and why bots are left idle."), action)}
    ${notice(`<strong>${esc(state[0])}.</strong> ${esc(state[1])}${data.lastError ? (" " + tr("Last error: {0}", esc(data.lastError))) : ""}`, data.enabled && data.running ? "info" : "")}
    <div class="stats">
      ${stat(tr("Working"), num(working), tr("of {0} bots", num(snapshot.roster || 0)), "", "activity")}
      ${stat(tr("In space"), num(data.inSpace || 0), tr("bots players can see"), "", "ship")}
      ${stat(tr("Working, simulated"), num(simulated), tr("far from players, no ship in space"), "", "world")}
      ${stat(tr("Online"), num(data.online || 0), tr("holding a session: live work, near players or human-linked"), "", "users")}
      ${stat(tr("Working offline"), num(snapshot.sleeping || 0), tr("between steps: docked, simulated or waiting; shown online"), "", "moon")}
      ${stat(tr("Working cap"), num(worker.cap || 0), tr("follows server load, up to Work slots"), "", "performance")}
    </div>
    <div class="chart-grid">
      ${populationChart(samples)}
      ${lineChart(samples, [
        { key: "tried", label: tr("Tried"), color: "--st-paused" },
        { key: "assigned", label: tr("Got a job"), color: "--st-working", area: true },
        { key: "nothing", label: tr("Nothing fits"), color: "--bad" },
      ], { title: tr("Director, per minute"), sub: tr("Pilots tried, given a job, and sent away with nothing.") })}
    </div>
    <div class="stats">
      ${stat(tr("Living floor"), num(snapshot.minWorking || 0), tr("{0} short now", num(worker.floorShortfall || 0)), "", "flag")}
      ${stat(tr("Idle, ready"), num(worker.readyIdle || 0), tr("{0} idle in all", num(snapshot.idle || 0)), "", "pause")}
      ${stat(tr("Waiting to retry"), num(worker.backingOff || 0), tr("90 s, doubling on repeat failures"), "", "history")}
      ${stat(tr("Tried per tick"), num(worker.perTick || 0), tr("every {0} s", data.tickSeconds || 5), "", "refresh")}
      ${stat(tr("Jobs, last minute"), num(minute.assigned || 0), tr("{0} nothing fits · {1} failed", num(minute.nothing || 0), num(minute.failed || 0)), "", "check")}
      ${stat(tr("Jobs, 10 minutes"), num(ten.assigned || 0), tr("{0} skipped", num(ten.skipped || 0)), "", "check")}
      ${stat(tr("Holding"), num(snapshot.holding || 0), tr("{0} released after 20 min stuck", num(snapshot.released || 0)), "", "pause")}
    </div>
    ${panel("activity", tr("Last batch"), tr("The last set of bots the process sent and what came of them."), batch.at ? table([tr("When"), tr("Bots"), tr("Got a job"), tr("Nothing fits"), tr("Failed"), tr("Skipped"), tr("Took")],
      [`<tr><td>${esc(ago(batch.at))}</td><td>${num(batch.size)}</td><td>${num(batch.assigned)}</td><td>${num(batch.nothing)}</td><td>${num(batch.failed)}</td><td>${num(batch.skipped)}</td><td>${tr("{0} ms", num(batch.ms))}</td></tr>`])
      : emptyState("activity", tr("No batch yet"), tr("The first plan comes a few seconds after the process starts.")))}
    ${panel("briefcase", tr("Work now"), tr("Running jobs by kind."), kinds.length ? table([tr("Kind"), tr("Bots")], kinds.map(([kind, n]) => `<tr><td>${esc(kind)}</td><td>${num(n)}</td></tr>`))
      : emptyState("briefcase", tr("No jobs running"), ""))}
    ${panel("check", tr("Jobs given, 10 minutes"), tr("What the process handed out."), assignedKinds.length ? table([tr("Kind"), tr("Jobs")], assignedKinds.map(([kind, n]) => `<tr><td>${esc(kind || "?")}</td><td>${num(n)}</td></tr>`))
      : emptyState("check", tr("None yet"), ""))}
    ${panel("ship", tr("In space out of sight"), tr("{0} pilots fly where no player can see them; these jobs and stages still run live there.", num(snapshot.unseenTotal || 0)), Object.keys(snapshot.unseenInSpace || {}).length ? table([tr("Job / stage"), tr("Pilots")], Object.entries(snapshot.unseenInSpace).map(([key, n]) => `<tr><td>${esc(key)}</td><td>${num(n)}</td></tr>`))
      : emptyState("ship", tr("None"), tr("Every pilot out of sight is simulated.")))}
    ${panel("layers", tr("Simulated vs live"), tr("Per job kind and security band: what live runs taught (time, pay, loss rate) and what simulated runs did. Calibrated after 5 live runs; until then pay starts at 70% of the listed value."), (data.calibration || []).length ? table([tr("Job"), tr("Band"), tr("Live runs"), tr("Live min"), tr("Live ISK"), tr("Live loss"), tr("Sim runs"), tr("Sim min"), tr("Sim ISK"), tr("Sim loss")],
      data.calibration.map((r) => `<tr><td>${esc(enumText(r.kind))}${r.calibrated ? "" : " *"}</td><td>${esc(({ high: tr("High-sec"), low: tr("Low-sec"), null: tr("Null-sec"), wormhole: tr("Wormhole") })[r.band] || r.band)}</td><td>${num(r.liveRuns)}</td><td>${num(r.liveMinutes)}</td><td>${num(r.liveIsk)}</td><td>${(r.liveLossRate * 100).toFixed(1)}%</td><td>${num(r.simRuns)}</td><td>${num(r.simMinutesPerRun)}</td><td>${num(r.simIskPerRun)}</td><td>${(r.simLossRate * 100).toFixed(1)}%</td></tr>`))
      : emptyState("layers", tr("Nothing yet"), tr("Rows appear as jobs run live or on paper. * not yet calibrated.")))}
    ${panel("pause", tr("Why jobs are holding"), tr("Jobs waiting on something, by kind and reason. One stuck on the same reason for 20 minutes is stopped so the pilot can take other work."), Object.keys(snapshot.holdReasons || {}).length ? table([tr("Kind: reason"), tr("Jobs")], Object.entries(snapshot.holdReasons).map(([reason, n]) => `<tr><td>${esc(reason)}</td><td>${num(n)}</td></tr>`))
      : emptyState("pause", tr("Nothing holding"), ""))}
    ${panel("alert", tr("Why bots got nothing"), tr("Most common reasons, last 10 minutes."), (worker.topReasons || []).length ? table([tr("Reason"), tr("Times")], worker.topReasons.map((r) => `<tr><td>${esc(r.reason)}</td><td>${num(r.n)}</td></tr>`))
      : emptyState("alert", tr("No misses"), ""))}`;
  clearTimeout(timer);
  timer = setTimeout(() => { if (location.hash.startsWith("#director")) render(ctx).catch(() => {}); }, 10_000);
}
