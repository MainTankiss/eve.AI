import { enumText } from "./i18n.js";
import { serverMessage } from "./server-messages.js";
import { translator } from "./i18n.js";
const tr = translator("view-brain");

// Brain: the optional LLM container that writes bot chat and suggests work.
// Shows whether it is up, what it said and decided lately, who the bots
// hold grudges against, and a pause switch.

import { getJSON, postJSON } from "./api.js";
import { $, esc, icon, num, pageHead, emptyState, notice, stat, rel, verdict, devBlock, devToggle } from "./ui.js";
import { prefs } from "./prefs.js";
import { setupPanel, wireSetup } from "./brain-setup.js";

const panel = (iconName, title, text, body) =>
  `<div class="panel"><div class="panel-head"><h2>${icon(iconName)}${esc(title)}</h2><p>${esc(text)}</p></div>${body}</div>`;

let cached = null;
let cachedAt = 0;

function statusText(data) {
  if (!data.configured && data.configured !== undefined) return [tr("Not configured"), tr("Set EVEJS_PLAYER_BOTS_BRAIN_URL=http://playerbots-brain:26010 in .env to turn it on, then pick a model server here.")];
  if (data.reachable === false) return [tr("Unreachable"), tr("The brain container did not answer: {0}.", data.error || tr("no response"))];
  if (!data.modelReady) return [tr("Starting"), tr("Waiting for {0} on {1} ({2}){3}.", data.model, providerLabel(data), data.ollama, serverMessage(data.lastError) ? `: ${serverMessage(data.lastError)}` : "")];
  if (data.paused) return [tr("Paused"), data.pausedBy === "dashboard" ? tr("Paused here. Bots use their built-in lines.") : tr("Paused because {0} is loaded on the GPU. Bots use their built-in lines.", data.pausedBy || tr("another model"))];
  if (Number(data.failed) > 0 && !Number(data.served) && !Number(data.decided)) return [tr("Not answering"), tr("Connected, but none of its {0} requests came back in time. Bots use their built-in lines; see the reason below.", data.failed)];
  return [tr("Online"), tr("{0} writes chat and makes decisions{1}. Multiple models for different roles (chat, tools, tactical, strategic, memory).", data.model, data.activeReason ? ` (${data.activeReason})` : "")];
}

function linesTable(rows) {
  if (!rows || !rows.length) return emptyState("brain", tr("No lines yet"), tr("Bots ask the brain when a player attacks, speaks or comes near."));
  return `<div class="table-wrap"><table><thead><tr><th>${tr("When")}</th><th>${tr("Pilot")}</th><th>${tr("Kind")}</th><th>${tr("Line")}</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(rel(row.at))}</td><td>${esc(row.name || row.characterID)}</td><td>${esc(enumText(row.kind))}</td><td>${esc(row.text)}</td></tr>`).join("")}</tbody></table></div>`;
}

function decisionsTable(rows) {
  if (!rows || !rows.length) return emptyState("brain", tr("No decisions yet"), tr("Job picks run every few minutes for bots near players; corp strategy every 15 minutes."));
  return `<div class="table-wrap"><table><thead><tr><th>${tr("When")}</th><th>${tr("Decision")}</th><th>${tr("Detail")}</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(rel(row.at))}</td><td>${esc(row.type)}</td><td>${row.type === "assign"
      ? tr("pilot {0} → {1}", esc(row.characterID), esc(enumText(row.kind)))
      : tr("corp {0} → {1}", esc(row.corporationID), esc((row.priorityIDs || []).join(", ")))}</td></tr>`).join("")}</tbody></table></div>`;
}

function grudgesTable(rows) {
  if (!rows || !rows.length) return emptyState("shield", tr("No grudges"), tr("Bots remember pilots who attack or kill them."));
  return `<div class="table-wrap"><table><thead><tr><th>${tr("Bot")}</th><th>${tr("Pilot")}</th><th>${tr("Attacks")}</th><th>${tr("Killed the bot")}</th><th>${tr("Bot's kills")}</th><th>${tr("Last")}</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(row.botID)}</td><td>${esc(row.playerName || row.playerID)}</td><td>${num(row.attacks)}</td><td>${num(row.killedBy)}</td><td>${num(row.kills)}</td><td>${esc(row.lastAt ? rel(new Date(row.lastAt).toISOString()) : "")}</td></tr>`).join("")}</tbody></table></div>`;
}

// What the brain learned for each corporation: its guide grows from what the
// corporation goes through (Corporations page: the leadership's own guide).
function guidesTable(rows) {
  if (!rows || !rows.length) return emptyState("brain", tr("No corporation guides yet"), tr("The brain writes lessons for a corporation once it has been through a few fights, losses or sightings. It checks every half hour."));
  return `<div class="table-wrap"><table><thead><tr><th>${tr("Corporation")}</th><th>${tr("Lessons")}</th><th>${tr("Revised")}</th></tr></thead><tbody>${rows.map((row) =>
    `<tr><td>${esc(row.corporationID)}</td><td>${(row.lessons || []).map((lesson) => esc(lesson)).join("<br>")}</td><td>${esc(row.revisedAt ? rel(new Date(row.revisedAt).toISOString()) : "")}</td></tr>`).join("")}</tbody></table></div>`;
}

// Model server: the local Ollama container, a remote Ollama / Open WebUI, an
// OpenAI-compatible API or the Claude API.
let serverSettings = null;
let testedModels = [];

const PROVIDER_LABELS = { ollama: "Ollama", openai: tr("an OpenAI-compatible API"), anthropic: tr("the Claude API"), nvidia: "NVIDIA NIM", openrouter: "OpenRouter" };
function providerLabel(cfg) {
  const provider = (cfg && cfg.provider) || "ollama";
  if (provider !== "ollama") return PROVIDER_LABELS[provider] || provider;
  return cfg && cfg.mode === "remote" ? tr("the remote Ollama") : tr("the local Ollama");
}

function modelOptions(current) {
  const names = [...new Set([...(testedModels || []), current].filter(Boolean))];
  return names.map((name) => `<option value="${esc(name)}"${name === current ? " selected" : ""}>${esc(name)}</option>`).join("");
}

// Which parts of the form apply to the chosen provider.
function showServerParts(form) {
  const provider = form.provider ? form.provider.value || "ollama" : "ollama";
  const remote = form.mode && form.mode.value === "remote";
  const set = (id, visible) => { const node = document.getElementById(id); if (node) node.hidden = !visible; };
  set("brain-ollama", provider === "ollama");
  set("brain-remote", provider === "ollama" && remote);
  set("brain-api", provider !== "ollama");
  set("brain-key", provider !== "ollama" || remote);
  const key = form.elements.namedItem("apiKey");
  if (key && !key.defaultValue) key.placeholder = provider === "ollama" ? tr("only for Open WebUI") : tr("required");
}

function settingsPanel(cfg) {
  if (!cfg || cfg.configured === false) return "";
  if (cfg.reachable === false) return panel("settings", tr("Model server"), tr("Where the brain's words come from."), notice(tr("The brain did not answer: {0}.", esc(serverMessage(cfg.error) || tr("no response")))));
  const remote = cfg.mode === "remote";
  const provider = cfg.provider || "ollama";
  const urls = cfg.defaultUrls || {};
  const providerMeta = cfg.providerMeta || {};
  const body = `<form id="brain-server" class="panel-body" autocomplete="off">
    <div class="form-grid">
      <label class="check"><input type="radio" name="provider" value="ollama"${provider === "ollama" ? " checked" : ""}> <span><strong>Ollama</strong><br><small>${tr("A local Ollama container or one on another machine.")}</small></span></label>
      <label class="check"><input type="radio" name="provider" value="openai"${provider === "openai" ? " checked" : ""}> <span><strong>${tr("OpenAI-compatible API")}</strong><br><small>${tr("OpenAI, or any server that speaks its chat API (vLLM, LM Studio, llama.cpp, OpenRouter…).")}</small></span></label>
      <label class="check"><input type="radio" name="provider" value="anthropic"${provider === "anthropic" ? " checked" : ""}> <span><strong>Claude API</strong><br><small>${tr("Anthropic's API. Its fastest model keeps chat in time.")}</small></span></label>
      <label class="check"><input type="radio" name="provider" value="nvidia"${provider === "nvidia" ? " checked" : ""}> <span><strong>NVIDIA NIM</strong><br><small>${tr("Free hosted models via NVIDIA build API.")}</small></span></label>
      <label class="check"><input type="radio" name="provider" value="openrouter"${provider === "openrouter" ? " checked" : ""}> <span><strong>OpenRouter</strong><br><small>${tr("Free models via OpenRouter (filter by :free).")}</small></span></label>
    </div>
    <div class="form-grid mt-14" id="brain-ollama"${provider === "ollama" ? "" : " hidden"}>
      <label class="check"><input type="radio" name="mode" value="local"${remote ? "" : " checked"}> <span><strong>${tr("Local Ollama container")}</strong><br><small>${tr("Runs in this compose project. Add")} <code>COMPOSE_PROFILES=local-brain</code> ${tr("(CPU) or")} <code>local-brain-gpu</code> ${tr("(NVIDIA GPU) to")} <code>.env</code> ${tr("and rebuild once. Missing models are pulled into its volume.")}</small></span></label>
      <label class="check"><input type="radio" name="mode" value="remote"${remote ? " checked" : ""}> <span><strong>${tr("Remote Ollama")}</strong><br><small>${tr("An Ollama (")}<code>http://host:11434</code>${tr(") or Open WebUI (")}<code>http://host:3000/ollama</code>${tr(", with its API key) on another machine.")}</small></span></label>
    </div>
    <div class="form-grid mt-14" id="brain-remote"${provider === "ollama" && remote ? "" : " hidden"}>
      <label>${tr("Address")}<input class="field" name="remoteUrl" type="url" placeholder="http://ollama-host.example:11434" value="${esc(cfg.remoteUrl || "")}"><small>${tr("Kept in the brain's own volume, not in the add-on.")}</small></label>
    </div>
    <div class="form-grid mt-14" id="brain-api"${provider === "ollama" ? " hidden" : ""}>
      <label>${tr("API address")}<input class="field" name="apiUrl" type="url" placeholder="${esc(provider === "anthropic" ? urls.anthropic || "https://api.anthropic.com" : provider === "nvidia" ? urls.nvidia || "https://integrate.api.nvidia.com/v1" : provider === "openrouter" ? urls.openrouter || "https://openrouter.ai/api/v1" : urls.openai || "https://api.openai.com/v1")}" value="${esc(cfg.apiUrl || "")}"><small>${tr("Leave empty for the provider's own address. Kept in the brain's own volume.")}</small></label>
    </div>
    <div class="form-grid mt-14" id="brain-key"${provider !== "ollama" || remote ? "" : " hidden"}>
      <label>${tr("API key")}<input class="field" name="apiKey" type="password" placeholder="${cfg.apiKey ? tr("saved (leave as is to keep it)") : provider === "ollama" ? tr("only for Open WebUI") : tr("required")}" value="${esc(cfg.apiKey || "")}"><small>${tr("Never shown again once saved, and never part of the add-on.")}</small></label>
    </div>
    <div class="form-grid mt-14">
      <label>${tr("Decision model")}<input class="field" name="model" list="brain-models" value="${esc(cfg.model || "")}"><small>${tr("Job picks, corp strategy, personalities, corporation guides. Pick from Test connection or type a name.")}</small></label>
      <label>${tr("Chat model")}<input class="field" name="chatModel" list="brain-models" placeholder="${tr("Same as decisions")}" value="${esc(cfg.chatModel || "")}"><small>${tr("Chat lines and player replies.")}</small></label>
      <label>${tr("Tool model")}<input class="field" name="toolModel" list="brain-models" placeholder="${tr("Same as decisions")}" value="${esc(cfg.toolModel || "")}"><small>${tr("Function calling and player instructions.")}</small></label>
      <label>${tr("Tactical model")}<input class="field" name="tacticalModel" list="brain-models" placeholder="${tr("Same as decisions")}" value="${esc(cfg.tacticalModel || "")}"><small>${tr("Combat and short-term decisions.")}</small></label>
      <label>${tr("Strategic model")}<input class="field" name="strategicModel" list="brain-models" placeholder="${tr("Same as decisions")}" value="${esc(cfg.strategicModel || "")}"><small>${tr("Corporation planning and long-term decisions.")}</small></label>
      <label>${tr("Memory model")}<input class="field" name="memoryModel" list="brain-models" placeholder="${tr("Same as decisions")}" value="${esc(cfg.memoryModel || "")}"><small>${tr("Summaries, guides and memory maintenance.")}</small></label>
      <datalist id="brain-models">${modelOptions("")}</datalist>
      <label>${tr("Use this model")}<select class="field" name="pinnedModel" id="brain-pinned"><option value="">${tr("Fastest (automatic)")}</option>${modelOptions(cfg.pinnedModel || "")}</select><small>${tr("Pick a model by hand to override \"fastest first\"; it stays until you set this back to automatic. Only models that can use the bots' game tools are listed (Test connection fills the list).")}</small></label>
      <label>${tr("Line timeout (ms)")}<input class="field" name="lineTimeoutMs" type="number" min="1000" max="120000" step="500" value="${esc(cfg.lineTimeoutMs)}"><small>${tr("A line later than this falls back to a built-in one.")}</small></label>
      <label>${tr("Lines at once")}<input class="field" name="concurrency" type="number" min="1" max="16" step="1" value="${esc(cfg.concurrency)}"></label>
      <label>${tr("Think in bursts of (min)")}<input class="field" name="burstMinutes" type="number" min="0" max="60" step="1" value="${esc(Math.round((Number(cfg.burstMs) || 0) / 60_000))}"><small>${tr("Background thinking (pilots' lives, news, corporation reviews, job picks) runs this long…")}</small></label>
      <label>${tr("Every (min)")}<input class="field" name="burstEveryMinutes" type="number" min="0" max="1440" step="1" value="${esc(Math.round((Number(cfg.burstEveryMs) || 0) / 60_000))}"><small>${tr("…out of every this many minutes, so the GPU rests in between. 0 thinks all the time. Chat is always answered.")}</small></label>
      <label>${tr("Keep loaded for")}<input class="field" name="keepAlive" type="text" value="${esc(cfg.keepAlive)}"><small>${tr("Ollama keep-alive, e.g. 10m.")}</small></label>
      <label>${tr("Go quiet when loaded")}<input class="field" name="pauseWhenLoaded" type="text" value="${esc(cfg.pauseWhenLoaded)}"><small>${tr("Comma list of models that own a shared GPU.")}</small></label>
    </div>
    <div class="save-bar mt-14"><span class="muted" id="brain-server-status">${tr("Now: {0} · {1}", esc(provider === "ollama" ? (cfg.mode === "remote" ? tr("remote Ollama") : tr("local Ollama container")) : PROVIDER_LABELS[provider] || provider), esc(cfg.url || ""))}</span>
      <span class="actions"><button type="button" class="btn ghost" id="brain-test">${icon("refresh")}<span>${tr("Test connection")}</span></button><button type="submit" class="btn primary" id="brain-save">${icon("check")}<span>${tr("Save")}</span></button></span></div>
  </form>`;
  return panel("settings", tr("Model server"), tr("Where the brain's words come from. Changes apply at once."), body);
}

function readServerForm(form) {
  const data = Object.fromEntries(new FormData(form).entries());
  for (const key of ["lineTimeoutMs", "concurrency"]) data[key] = Number(data[key]);
  if (data.burstMinutes !== undefined) data.burstMs = Math.round(Number(data.burstMinutes) * 60_000);
  if (data.burstEveryMinutes !== undefined) data.burstEveryMs = Math.round(Number(data.burstEveryMinutes) * 60_000);
  delete data.burstMinutes;
  delete data.burstEveryMinutes;
  return data;
}

function wireServerForm(ctx, onSaved = null) {
  const form = document.getElementById("brain-server");
  if (!form) return;
  const status = document.getElementById("brain-server-status");
  for (const radio of form.querySelectorAll('input[name="mode"], input[name="provider"]')) {
    radio.addEventListener("change", () => showServerParts(form));
  }
  document.getElementById("brain-test").addEventListener("click", async () => {
    status.textContent = tr("Testing…");
    try {
      const result = await postJSON("/api/brain-test", readServerForm(form));
      if (result && result.ok) {
        testedModels = result.models || [];
        const limit = Number(result.lineTimeoutMs) || 8000;
        const speed = (result.timings || []).map((row) => row.ok
          ? tr("{0} answered in {1} s{2}", row.model, (row.ms / 1000).toFixed(1), row.ms > limit ? (" " + tr("(slower than the line timeout)")) : "")
          : `${row.model}: ${row.error || tr("no answer")}`).join("; ");
        status.textContent = tr("Answered in {0} ms with {1} model(s).{2}{3} Pick them and save.", result.ms, testedModels.length, speed ? ` ${speed}.` : "", result.using ? (" " + tr("Using {0}.", result.using)) : "");
        const list = document.getElementById("brain-models");
        if (list) list.innerHTML = modelOptions("");
        const pinned = document.getElementById("brain-pinned");
        if (pinned) pinned.innerHTML = `<option value="">${tr("Fastest (automatic)")}</option>${modelOptions(result.pinnedModel || pinned.value || "")}`;
        if (result.toolsKnown && result.allModels && result.allModels.length > testedModels.length) {
          status.textContent += (" " + tr("{0} model(s) without tool support are hidden.", result.allModels.length - testedModels.length));
        }
      } else {
        status.textContent = tr("No answer: {0}", result && serverMessage(result.error) || tr("unknown error"));
      }
    } catch (error) { status.textContent = tr("No answer: {0}", error.message); }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = tr("Saving…");
    try {
      const result = await postJSON("/api/brain-settings", readServerForm(form));
      if (result && serverMessage(result.error)) { status.textContent = serverMessage(result.error); return; }
      serverSettings = result;
      cached = null;
      status.textContent = tr("Saved. The brain is checking the model on the new server.");
      setTimeout(() => (onSaved ? onSaved() : render({ ...ctx, fresh: true })), 1500);
    } catch (error) { status.textContent = tr("Not saved: {0}", error.message); }
  });
}

const FAILURE_WORDS = { tooSlow: tr("too slow"), refused: tr("refused by the server"), unreachable: tr("server unreachable"), other: tr("other errors") };
function failureHint(data) {
  const rows = Object.entries(data.failures || {}).filter(([, n]) => Number(n) > 0).sort((a, b) => b[1] - a[1]);
  return rows.length ? rows.map(([kind, n]) => `${num(n)} ${FAILURE_WORDS[kind] || kind}`).join(" · ") : tr("built-in lines used instead");
}
// Why the last call failed, in words, and what the brain did about it.
function failureNotice(data) {
  const last = data.lastFailure;
  const parts = [];
  if (last) {
    const why = last.kind === "tooSlow" ? tr("took longer than {0} s", num(Math.round((data.lineTimeoutMs || 8000) / 1000)))
      : last.kind === "unreachable" ? tr("could not reach the model server")
        : last.kind === "refused" ? tr("was refused ({0})", esc(last.message)) : esc(last.message);
    parts.push(`${tr("Last failure {0}: a {1} on", esc(rel(last.at)), esc(last.what))} <b>${esc(last.model)}</b> ${why}.`);
  }
  const speeds = Object.entries(data.speeds || {});
  if (speeds.length > 1) {
    parts.push(tr("{0} does all the work ({1}). Test connection times both and keeps the faster.", esc(data.model), speeds.map(([model, ms]) => `${esc(model)} ${ms === null ? tr("not timed") : tr("{0} s", (ms / 1000).toFixed(1))}`).join(", ")));
  }
  // Show multi-model roles
  const roles = ["chatModel", "toolModel", "tacticalModel", "strategicModel", "memoryModel"];
  const roleLabels = { chatModel: tr("Chat"), toolModel: tr("Tool"), tacticalModel: tr("Tactical"), strategicModel: tr("Strategic"), memoryModel: tr("Memory") };
  const roleSpeeds = roles.filter((r) => data[r]).map((r) => `${roleLabels[r]}: ${data[r]}`).join(", ");
  if (roleSpeeds) parts.push(tr("Multi-model: {0}.", roleSpeeds));
  return parts.length ? notice(parts.join(" "), !last ? "info" : data.served ? "" : "error") : "";
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: "Brain", href: "#brain" }]);
  if (!cached || ctx.fresh || Date.now() - cachedAt > 10_000) {
    [cached, serverSettings] = await Promise.all([getJSON("/api/brain"), getJSON("/api/brain-settings").catch(() => null)]);
    cachedAt = Date.now();
  }
  const data = cached || {};
  const [label, detail] = statusText(data);
  const ready = data.configured !== false && data.reachable !== false;
  const action = ready && data.modelReady
    ? `<button class="btn" id="brain-pause" data-paused="${data.pausedBy === "dashboard" ? "1" : "0"}">${data.pausedBy === "dashboard" ? tr("Resume") : tr("Pause")}</button>`
    : "";
  const memory = data.memory || {};
  const kind = label === tr("Online") ? "good" : label === tr("Paused") || label === tr("Starting") ? "warn" : label === tr("Not configured") ? "idle" : "bad";
  const cfg = serverSettings && serverSettings.configured !== false && serverSettings.reachable !== false ? serverSettings : null;
  const where = cfg ? ((cfg.provider || "ollama") !== "ollama" ? `${PROVIDER_LABELS[cfg.provider] || cfg.provider} (${cfg.url || tr("not set")})` : cfg.mode === "remote" ? tr("a remote Ollama ({0})", cfg.url || tr("not set")) : tr("the local Ollama container")) : tr("a model server");
  const roleModels = cfg ? {
    chat: cfg.chatModel || cfg.model,
    tool: cfg.toolModel || cfg.model,
    tactical: cfg.tacticalModel || cfg.model,
    strategic: cfg.strategicModel || cfg.model,
    memory: cfg.memoryModel || cfg.model,
  } : null;
  const how = panel("info", tr("How it works"), tr("Bots always talk and act on their own; the brain makes them sound like people."), `<div class="panel-body"><div class="steps">
      <div class="step"><h3><span class="num">1</span>${tr("The game notices")}</h3><p>${tr("A bot is attacked, a player talks in local or names a bot, a ship dies, a player comes near.")}</p><small>${tr("Sent as small events about once a second; the game never waits for the brain.")}</small></div>
      <div class="step"><h3><span class="num">2</span>${tr("The brain writes")}</h3><p>${tr("It asks {0} for one line in that bot's voice, using its personality and what it remembers about the player.", esc(where))}</p><small>${cfg ? tr("Multiple models for different roles: {0} · a line may take up to {1} s.", Object.entries(roleModels).map(([role, model]) => `${esc(enumText(role))}: ${esc(model)}`).join(", "), num(Math.round((cfg.lineTimeoutMs || 8000) / 1000))) : tr("Pick the model server below.")}</small></div>
      <div class="step"><h3><span class="num">3</span>${tr("Bots speak and act")}</h3><p>${tr("The line is said in local, corp chat or a private chat. Bots near players also get work suggestions and corp priorities.")}</p><small>${tr("Too slow, paused or off: the bot uses its own built-in line instead. Slurs are always filtered.")}</small></div>
    </div></div>`);
  $("view").innerHTML = `${pageHead("brain", "Brain", tr("The language model that writes bot chat, suggests work for bots near players, and keeps their memories."), `<span class="head-actions">${action}${devToggle(prefs().developer)}</span>`)}
    ${verdict(kind, label, detail)}
    ${label === tr("Online") ? `<details class="advanced panel"><summary>${tr("{0}Set up the brain again", icon("sparkle", { size: 16 }))}</summary>${setupPanel()}</details>` : setupPanel({ open: true })}
    ${how}
    ${ready ? `<div class="stats">
      ${stat(tr("Lines written"), num(data.served), tr("chat lines from the model"), "", "brain")}
      ${stat(tr("Decisions"), num(data.decided), tr("work and corp priorities"), "", "target")}
      ${stat(tr("Too slow or failed"), num(data.failed), failureHint(data), "", "alert")}
      ${stat(tr("Lines blocked"), num(data.filtered), tr("by the slur filter"), "", "shield")}
      ${stat(tr("Remembered"), tr("{0} bots", num(memory.bots)), tr("{0} pilots · {1} corps", num(memory.players), num(memory.corps)), "", "users")}
    </div>
    ${failureNotice(data)}
    ${notice(`${tr("The model server, models, timeouts and thinking bursts are set on")} <a href="#settings/brain">${tr("Settings → News and brain")}</a>.`, "info")}
    <h2 class="section-title">${tr("{0}Logs", icon("list", { size: 18 }))}</h2>
    ${panel("brain", tr("Recent chat"), tr("The last lines the brain wrote, newest first."), linesTable(data.recentLines))}
    ${panel("target", tr("Recent decisions"), tr("Work it picked for bots near players, and corporation priorities."), decisionsTable(data.recentDecisions))}
    ${panel("shield", tr("Grudges"), tr("Pilots bots remember attacking or killing them. Bots are rude to them and their corporations hunt the killers."), grudgesTable(data.grudges))}
    ${panel("brain", tr("Corporation guides"), tr("Lessons the brain learned for each corporation: how its pilots talk and how they handle danger. They grow on their own."), guidesTable(data.guides))}` : ""}
    ${prefs().developer ? devBlock(tr("Raw brain overview"), data) + (cfg ? devBlock(tr("Model server settings (key hidden)"), cfg) : "") : ""}`;
  if (!ready && serverSettings && serverSettings.configured !== false) {
    document.getElementById("view").insertAdjacentHTML("beforeend", notice(`${tr("Set up the model server on")} <a href="#settings/brain">${tr("Settings → News and brain")}</a>.`, "info"));
  }
  wireSetup(document.getElementById("view"), () => { cached = null; render({ ...ctx, fresh: true }); });
  const button = document.getElementById("brain-pause");
  if (button) {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await postJSON("/api/brain-pause", { paused: button.dataset.paused !== "1" }); } catch (_) { /* shown on refresh */ }
      cached = null;
      render({ ...ctx, fresh: true });
    });
  }
}

// The model server form, drawn into the Settings page's News and brain section.
export async function renderBrainSettings(host) {
  if (!host) return;
  let cfg = null;
  try { cfg = await getJSON("/api/brain-settings"); } catch (error) {
    host.innerHTML = panel("settings", tr("Model server"), tr("Where the brain's words come from."), notice(tr("The brain did not answer: {0}.", esc(error.message))));
    return;
  }
  serverSettings = cfg;
  host.innerHTML = settingsPanel(cfg) || panel("settings", tr("Model server"), tr("Where the brain's words come from."), notice(tr("The brain is not set up in this installation."), "info"));
  wireServerForm({}, () => renderBrainSettings(host));
}
