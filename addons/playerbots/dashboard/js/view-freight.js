import { enumText } from "./i18n.js";
import { translator } from "./i18n.js";
const tr = translator("view-freight");

// Freight: goods on the move. Every pilot carrying cargo on a job (haulers,
// traders, miners heading home, explorers bringing loot back) with what is in
// its hold, where it is and where it is going, plus the corporations' public
// convoys. Read from the game's items; values at the Jita reference price.

import { getJSON } from "./api.js";
import { $, esc, num, isk, pageHead, emptyState, stat } from "./ui.js";
import { icon } from "./icons.js";
import { openPilot } from "./drawer.js";
import { barChart } from "./charts.js";

const JOB_LABELS = {
  "trade-run": tr("Trade run"), courier: tr("Courier"), "alliance-courier": tr("Alliance courier"), convoy: tr("Convoy"), haul: tr("Hauling"), deliver: tr("Delivery"),
  sell: tr("Selling"), industry: tr("Industry"), "industry-chain": tr("Production chain"), "pi-collect": tr("PI collection"), colony: tr("PI setup"), gather: tr("Gathering"),
  mine: tr("Mining"), explore: tr("Exploration"), upgrade: tr("Ship purchase"), relocate: tr("Relocation"),
};
const label = (job) => JOB_LABELS[job] || enumText(job);
const m3 = (value) => `${num(Math.round(Number(value) || 0))} m³`;

let filter = "";

// The three most valuable stacks; the rest in the tooltip.
function cargo(items, more) {
  const list = items || [];
  const rest = list.slice(3);
  const hidden = rest.length + (more || 0);
  const title = rest.map((item) => `${num(item.quantity)} × ${item.name}`).join("\n");
  return `<div class="cargo-list">${list.slice(0, 3).map((item) => `<span class="pill" title="${esc(`${num(item.quantity)} × ${item.name} · ${m3(item.volume)} · ${isk(item.value)}`)}">${num(item.quantity)} × ${esc(item.name)}</span>`).join("")}${hidden ? `<span class="pill" title="${esc(title)}">${tr("+{0} more", num(hidden))}</span>` : ""}</div>`;
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: tr("Freight"), href: "#freight" }]);
  const data = await getJSON("/api/freight");
  const carriers = data.carriers || [];
  const jobs = Object.entries(data.byJob || {}).sort((a, b) => b[1].value - a[1].value);
  const shown = filter ? carriers.filter((row) => row.job === filter) : carriers;
  const convoys = data.convoys || [];
  const underway = convoys.filter((convoy) => convoy.status === "underway" || convoy.status === "posted");
  $("view").innerHTML = `${pageHead("cargo", tr("Freight"), tr("Goods on the move: what every pilot is carrying on its job, and the corporations' convoys."))}
    <div class="stats">
      ${stat(tr("Pilots carrying"), num(data.totals && data.totals.pilots), tr("{0} m³ in holds", num(Math.round((data.totals && data.totals.volume) || 0))), "", "cargo")}
      ${stat(tr("Cargo value"), isk(data.totals && data.totals.value), tr("At the Jita reference price"), "", "performance")}
      ${stat(tr("Convoys open"), num(underway.length), tr("{0} on contract", isk(underway.reduce((sum, convoy) => sum + (Number(convoy.value) || 0), 0))), "", "flag")}
    </div>
    <div class="chart-grid">
      ${barChart(jobs.map(([job, row]) => ({ label: label(job), value: row.value / 1e6 })),
        [{ key: "value", label: tr("Value (M ISK)"), color: "--accent" }],
        { title: tr("Cargo value by job"), sub: tr("What each kind of job is carrying now, in millions of ISK."), fmt: (v) => num(Math.round(v)), labelKey: "label" })}
      ${barChart(jobs.map(([job, row]) => ({ label: label(job), pilots: row.pilots })),
        [{ key: "pilots", label: tr("Pilots"), color: "--violet" }],
        { title: tr("Pilots carrying, by job"), sub: tr("How many pilots on each kind of job have cargo aboard."), labelKey: "label" })}
    </div>
    <div class="panel"><div class="panel-head"><h2>${tr("{0}In holds now", icon("cargo"))}</h2>
      <p>${tr("Pilots on a job with cargo aboard, most valuable first. Click a pilot for its details.")}</p>
      <div class="chips">${[["", tr("All")], ...jobs.map(([job, row]) => [job, `${label(job)} · ${num(row.pilots)}`])].map(([job, text]) =>
        `<button class="chip${filter === job ? " on" : ""}" type="button" data-job="${esc(job)}">${esc(text)}</button>`).join("")}</div></div>
      ${shown.length ? `<div class="table-wrap"><table id="freight-table"><thead><tr><th>${tr("Pilot")}</th><th>${tr("Job")}</th><th>${tr("Route")}</th><th>${tr("Cargo")}</th><th class="num">${tr("Value")}</th></tr></thead><tbody>
        ${shown.map((row) => `<tr data-pilot="${row.characterID}" class="clickable">
          <td><a href="#" data-pilot="${row.characterID}">${esc(row.name)}</a><div class="sub">${esc(row.ship)}</div></td>
          <td>${esc(label(row.job))}<div class="sub">${esc(enumText(row.stage))}${row.status === "holding" ? (" " + tr("· holding")) : ""}</div></td>
          <td>${esc(row.systemName)} <span class="muted">${row.docked ? "(docked)" : tr("(in space)")}</span>${row.to && (row.to.systemName || row.to.locationName) ? `<div class="sub" title="${esc(row.to.locationName || "")}">→ ${esc(row.to.systemName || row.to.locationName)}${row.to.locationName && row.to.systemName ? ` · ${esc(row.to.locationName)}` : ""}</div>` : ""}</td>
          <td>${cargo(row.items, row.moreItems)}</td>
          <td class="num">${isk(row.value)}<div class="sub">${num(Math.round(row.volume))} m³</div></td></tr>`).join("")}
      </tbody></table></div>${data.moreCarriers ? `<p class="sub">${tr("{0} more pilots with smaller loads are not listed.", num(data.moreCarriers))}</p>` : ""}`
      : emptyState("cargo", tr("Nothing in transit"), filter ? tr("No pilot on this job is carrying anything right now.") : tr("No pilot on a job is carrying cargo right now."))}
    </div>
    <div class="panel"><div class="panel-head"><h2>${tr("{0}Convoys", icon("flag"))}</h2>
      <p>${tr("Public courier contracts posted by bot corporations. Underway convoys are flying their route and can be intercepted.")}</p></div>
      ${convoys.length ? `<div class="table-wrap"><table><thead><tr><th>${tr("Contract")}</th><th>${tr("Status")}</th><th>${tr("From")}</th><th>${tr("To")}</th><th class="num">${tr("Jumps")}</th><th class="num">m³</th><th class="num">${tr("Value")}</th><th>${tr("Posted")}</th></tr></thead><tbody>
        ${convoys.map((convoy) => `<tr><td>${num(convoy.contractID)}</td><td><span class="pill${convoy.status === "underway" ? " warn" : ""}">${esc(enumText(convoy.status))}</span></td>
          <td>${esc(convoy.fromSystemName)}</td><td>${esc(convoy.toSystemName)}</td><td class="num">${num(Array.isArray(convoy.route) ? Math.max(0, convoy.route.length - 1) : 0)}</td>
          <td class="num">${num(Math.round(convoy.volume || 0))}</td><td class="num">${isk(convoy.value)}</td><td>${esc(new Date(convoy.postedAt).toLocaleString())}</td></tr>`).join("")}
      </tbody></table></div>` : emptyState("flag", tr("No convoys"), tr("Bot corporations post a few public courier contracts per region when they have goods to move."))}
    </div>`;
  $("view").querySelectorAll("[data-job]").forEach((button) => button.addEventListener("click", () => { filter = button.dataset.job; void render(ctx); }));
  const table = $("freight-table");
  if (table) table.addEventListener("click", (event) => {
    const row = event.target.closest("[data-pilot]");
    if (row) { event.preventDefault(); void openPilot(Number(row.dataset.pilot)); }
  });
}
