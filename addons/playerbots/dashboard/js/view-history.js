import { enumText } from "./i18n.js";
import { serverMessage } from "./server-messages.js";
import { translator, englishOnly } from "./i18n.js";
const tr = translator("view-history");

// History: the operation archive, newest first, with filters and details.

import { getJSON } from "./api.js";
import { $, esc, num, isk, when, pager, showDialog, coalesce, replaceKeepingFocus, corpLogo, pageHead, icon, emptyState, notice, toast, skeleton } from "./ui.js";
import { openPilot } from "./drawer.js";
import { downloadCSV, fetchAll, stamp } from "./csv.js";

const state = { page: 0, pageSize: 50, status: "", kind: "", search: "", sort: "updated", dir: "desc", data: null };

// Click a column to sort by it; click again to reverse (kroryan#52).
const COLUMNS = [
  ["updated", tr("Updated")], ["pilot", tr("Pilot")], ["operation", tr("Operation")], ["status", tr("Status")],
  ["where", tr("Where")], ["step", tr("Last step")], ["isk", "ISK", "num"],
];
function headerCell([key, label, cls]) {
  const active = state.sort === key;
  const ariaSort = active ? (state.dir === "asc" ? "ascending" : "descending") : "none";
  return `<th${cls ? ` class="${cls}"` : ""} aria-sort="${ariaSort}"><button type="button" class="th-sort${active ? " active" : ""}" data-sort="${key}" title="${tr("Sort by {0}", esc(label === "ISK" ? label : label.toLowerCase()))}">${esc(label)}<span class="th-arrow" aria-hidden="true">${active ? (state.dir === "asc" ? "▲" : "▼") : ""}</span></button></th>`;
}

function statusClass(status) {
  const s = String(status).toLowerCase();
  if (["active", "running"].includes(s)) return "working";
  if (["holding", "review", "blocked"].includes(s)) return "holding";
  if (["failed", "error"].includes(s)) return "bad";
  if (["completed", "done", "finished"].includes(s)) return "good";
  return "idle";
}

const draw = coalesce(async () => {
  {
    const query = new URLSearchParams({ offset: String(state.page * state.pageSize), limit: String(state.pageSize) });
    if (state.status) query.set("status", state.status);
    if (state.kind) query.set("kind", state.kind);
    if (state.search) query.set("search", state.search);
    query.set("sort", state.sort);
    query.set("dir", state.dir);
    const data = await getJSON(`/api/operations?${query}`);
    if (!$("hist-table")) return;
    state.data = data;
    const statuses = Object.entries(data.counts || {}).sort();
    const kinds = Object.entries(data.kindCounts || {}).sort();
    const kindLabels = data.kindLabels || {};
    replaceKeepingFocus($("hist-filters"), `
      <input class="field" type="search" data-h="search" placeholder="${tr("Pilot, operation ID or action")}" value="${esc(state.search)}" class="minw-260" aria-label="${tr("Search operations")}">
      <select class="field" data-h="status" aria-label="${tr("Status")}"><option value="">${tr("All statuses")}</option>${statuses.map(([value, count]) => `<option value="${esc(value)}"${value === state.status ? " selected" : ""}>${esc(enumText(value))} (${num(count)})</option>`).join("")}</select>
      <select class="field" data-h="kind" aria-label="${tr("Operation type")}"><option value="">${tr("All operation types")}</option>${kinds.map(([value, count]) => `<option value="${esc(value)}"${value === state.kind ? " selected" : ""}>${esc(enumText(kindLabels[value] || value))} (${num(count)})</option>`).join("")}</select>`);
    const rows = data.rows || [];
    $("hist-table").innerHTML = `<div class="table-wrap"><table>
      <thead><tr>${COLUMNS.map(headerCell).join("")}<th></th></tr></thead>
      <tbody>${rows.map((op) => {
        const spent = Number(op.spent) || 0;
        const proceeds = Number(op.proceeds) || 0;
        return `<tr>
        <td class="nowrap">${when(op.updatedAt) || "—"}</td>
        <td><a href="#" data-pilot="${op.characterID}" class="link-strong"><strong>${esc(op.characterName || tr("Pilot {0}", op.characterID))}</strong></a><span class="sub">${corpLogo(op.corporationID, 14, "corp-logo inline")}${op.corporationTicker ? `[${esc(op.corporationTicker)}] ` : ""}${esc(op.corporationName || "")}</span></td>
        <td><strong>${esc(enumText(op.kindLabel || op.kind))}</strong>${op.stageLabel ? `<span class="sub">${esc(enumText(op.stageLabel))}</span>` : ""}</td>
        <td><span class="state ${statusClass(op.status)}">${esc(enumText(op.status))}</span></td>
        <td>${esc(op.systemName || (op.systemID ? tr("System {0}", op.systemID) : "—"))}${op.shipName ? `<span class="sub">${esc(op.shipName)}</span>` : ""}</td>
        <td><span class="sub text-2 maxw-340" title="${esc(serverMessage(op.lastAction) || serverMessage(op.lastError) || "")}">${esc(serverMessage(op.lastAction) || serverMessage(op.lastError) || "—")}</span></td>
        <td class="num nowrap">${spent ? `<span class="isk-out">−${esc(isk(spent))}</span>` : ""}${spent && proceeds ? "<br>" : ""}${proceeds ? `<span class="isk-in">+${esc(isk(proceeds))}</span>` : ""}${!spent && !proceeds ? "—" : ""}</td>
        <td><button class="btn small" type="button" data-op="${esc(op.operationID)}">${icon("info", { size: 16 })}<span>${tr("Details")}</span></button></td></tr>`;
      }).join("")}</tbody></table></div>
      ${rows.length ? "" : emptyState("history", tr("No operations match these filters"), state.search || state.status || state.kind ? tr("Try clearing a filter.") : tr("Operations appear here as pilots start work."))}
      ${pager(state.page, state.pageSize, Number(data.total) || 0, "hist")}`;
  }
});

// The archive row (names and labels) plus the full record from EveJS: a
// readable summary first, the raw record folded underneath for debugging.
async function showOperation(operationID) {
  const row = (state.data?.rows || []).find((candidate) => String(candidate.operationID) === String(operationID)) || {};
  try {
    const data = await getJSON(`/api/operation?operationID=${encodeURIComponent(operationID)}`);
    const op = data.operation || {};
    const raw = (v) => v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v, null, 2) : String(v);
    const fields = Object.keys(op).filter((key) => key !== "history" && !key.startsWith("_") && op[key] !== undefined);
    const history = Array.isArray(op.history) ? op.history : [];
    const spent = Number(row.spent ?? op.spent) || 0;
    const proceeds = Number(row.proceeds ?? op.proceeds) || 0;
    const pilotName = row.characterName || op.characterName || (op.characterID ? tr("Pilot {0}", op.characterID) : "—");
    const summary = [
      [tr("Pilot"), `${pilotName}${row.corporationName ? ` · ${row.corporationTicker ? `[${row.corporationTicker}] ` : ""}${row.corporationName}` : ""}`],
      [tr("Job"), enumText(row.kindLabel || op.kind) || "—"],
      [tr("Status"), `${enumText(op.status || row.status) || "—"}${row.stageLabel || op.stage ? ` · ${enumText(row.stageLabel || op.stage)}` : ""}`],
      [tr("Where"), row.systemName || (op.systemID ? tr("System {0}", op.systemID) : "—")],
      [tr("Ship"), row.shipName || "—"],
      [tr("Started"), op.createdAt || op.startedAt ? when(op.createdAt || op.startedAt) : "—"],
      [tr("Updated"), op.updatedAt ? when(op.updatedAt) : "—"],
      ["ISK", spent || proceeds ? `${spent ? `−${isk(spent)}` : ""}${spent && proceeds ? " / " : ""}${proceeds ? `+${isk(proceeds)}` : ""}` : "—"],
      [tr("Last step"), serverMessage(row.lastAction) || serverMessage(op.lastAction) || "—"],
      ...(serverMessage(op.lastError) || serverMessage(row.lastError) ? [[tr("Last error"), serverMessage(op.lastError) || serverMessage(row.lastError)]] : []),
    ];
    showDialog(`${enumText(row.kindLabel || op.kind) || tr("Operation")} · ${pilotName}`, `
      <div class="detail-grid">${summary.map(([label, value]) => `<div class="detail-row"><span>${esc(label)}</span><strong>${label === tr("Started") || label === tr("Updated") ? value : esc(value)}</strong></div>`).join("")}</div>
      <h3 class="mt-16 mb-8">${tr("Steps ({0})", num(history.length))}</h3>
      <ol class="timeline">${history.slice().reverse().map((h) => `<li><time>${esc(h.at ? new Date(h.at).toLocaleString() : "")}</time> <strong>${esc(enumText(h.stage || ""))}</strong><div>${esc(serverMessage(h.message) || "")}</div></li>`).join("") || `<li class='muted'>${tr("No steps recorded.")}</li>`}</ol>
      <details class="mt-14"><summary class="muted">${tr("Full record ({0})", esc(op.operationID || operationID))}</summary>
        <div class="detail-grid mt-8">${fields.map((key) => `<div class="detail-row"><span>${esc(key)}</span><strong>${esc(raw(op[key]))}</strong></div>`).join("")}</div></details>`);
  } catch (error) {
    showDialog(tr("Operation"), notice(esc(error.message), "error"));
  }
}

export async function render(ctx) {
  if (ctx.fresh || !$("hist-table")) {
    $("view").innerHTML = `${pageHead("history", tr("History"), tr("Every operation, live and archived, newest first. Click a column to sort by it."), `<button class="btn" type="button" id="hist-export" title="${tr("Download every operation matching these filters")}">${icon("download")}<span>${tr("Export CSV")}</span></button>`)}
      <div class="panel"><div class="panel-body pt-14"><div class="toolbar" id="hist-filters"></div></div><div id="hist-table">${skeleton(1)}</div></div>`;
    $("hist-export").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const query = new URLSearchParams();
        if (state.status) query.set("status", state.status);
        if (state.kind) query.set("kind", state.kind);
        if (state.search) query.set("search", state.search);
        const rows = await fetchAll("/api/operations", query);
        downloadCSV(`playerbots-operations-${stamp()}.csv`, [
          { label: "Operation ID", value: (r) => r.operationID },
          { label: "Updated", value: (r) => r.updatedAt },
          { label: "Pilot", value: (r) => r.characterName },
          { label: "Character ID", value: (r) => r.characterID },
          { label: "Corporation", value: (r) => r.corporationName },
          { label: "Operation", value: (r) => r.kindLabel || r.kind },
          { label: "Status", value: (r) => r.status },
          { label: "Stage", value: (r) => r.stageLabel || r.stage },
          { label: "System", value: (r) => r.systemName },
          { label: "Ship", value: (r) => r.shipName },
          { label: "ISK spent", value: (r) => Number(r.spent) || 0 },
          { label: "ISK earned", value: (r) => Number(r.proceeds) || 0 },
          { label: "Last step", value: (r) => r.lastAction || r.lastError },
        ], rows);
        toast(tr("Downloaded {0} operation{1} as CSV.", num(rows.length), englishOnly(rows.length === 1 ? "" : "s")), "good");
      } catch (error) {
        toast(tr("Could not export: {0}", error.message), "bad");
      } finally {
        button.disabled = false;
      }
    });
    let timer = null;
    $("hist-filters").addEventListener("input", (event) => {
      if (event.target.dataset.h !== "search") return;
      clearTimeout(timer);
      timer = setTimeout(() => { state.search = event.target.value.trim(); state.page = 0; void draw(); }, 400);
    });
    $("hist-filters").addEventListener("change", (event) => {
      const key = event.target.dataset.h;
      if (key === "status" || key === "kind") { state[key] = event.target.value; state.page = 0; void draw(); }
    });
    $("hist-table").addEventListener("click", (event) => {
      const sorter = event.target.closest("[data-sort]");
      if (sorter) {
        const key = sorter.dataset.sort;
        // Dates and ISK start biggest first; text starts at A.
        if (state.sort === key) state.dir = state.dir === "asc" ? "desc" : "asc";
        else { state.sort = key; state.dir = key === "updated" || key === "isk" ? "desc" : "asc"; }
        state.page = 0;
        return void draw();
      }
      const op = event.target.closest("[data-op]");
      if (op) return void showOperation(op.dataset.op);
      const pilot = event.target.closest("[data-pilot]");
      if (pilot) { event.preventDefault(); return openPilot(Number(pilot.dataset.pilot)); }
      const page = event.target.closest("[data-page]");
      if (page) { state.page = Math.max(0, state.page + (page.dataset.page.endsWith("next") ? 1 : -1)); void draw(); }
    });
  }
  // The archive is large; refresh it on its own every minute at most.
  if (!ctx.fresh && state.loadedAt && Date.now() - state.loadedAt < 60_000) return;
  state.loadedAt = Date.now();
  await draw();
}
