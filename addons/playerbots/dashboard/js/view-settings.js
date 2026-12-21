import { enumText } from "./i18n.js";
import { serverMessage } from "./server-messages.js";
import { translator } from "./i18n.js";
const tr = translator("view-settings");

// Settings: autonomous work, population, capacity, advanced timings, the
// name library and the roster reset. The page is not redrawn by the timer so
// edits are never lost; seeding status refreshes on its own.

import { getJSON, postJSON } from "./api.js";
import { $, esc, num, toast, confirmDialog, pageHead, icon, notice } from "./ui.js";
import { renderBrainSettings } from "./view-brain.js";
import { renderShipFits } from "./ship-fits.js";

export const autoRefresh = false;

const FIELDS = [
  // [name, label, unit conversion, min, max, step, hint, group]
  ["rosterTarget", tr("Roster target"), null, 30, 25000, 1, tr("Pilots to create. Seeding stops here."), "population"],
  ["rosterCeiling", tr("Roster ceiling"), null, 30, 25000, 1, tr("Most pilots this configuration allows."), "population"],
  ["maxOnline", tr("Most pilots online"), null, 1, 25000, 1, tr("Pilots holding a session at once. Working pilots out of sight need none between steps, so the roster and the work can be larger."), "population"],
  ["liveBudget", tr("Live budget (out of sight)"), null, 0, 25000, 1, tr("Working pilots kept live in space even when no player is nearby. 0 lets all out-of-sight bots run on paper."), "population"],
  ["connectionWindowHours", tr("Online rotation (hours)"), ["connectionWindowMs", 3_600_000], 0.083333333, 168, "any", tr("How long a group stays online before the next takes over."), "population"],
  ["maxPerSystem", tr("Most pilots per system"), null, 1, 300, 1, tr("Stops pilots entering space in a full system; the director moves residents out."), "population"],
  ["directorLagLimitMs", tr("Director lag limit (ms)"), null, 100, 10000, 1, tr("The director gives out fewer jobs while tick lag stays above this, and more while it stays under 40% of it."), "work"],
  ["livingSharePercent", tr("Living floor (% of roster)"), null, 0, 100, 1, tr("This share of the roster works at all times, players online or not: off-hours pilots are called in from the least busy corporations, and the autoscale never cuts below it. Never under 500 pilots, never over Work slots. It also never falls below the pilots inside their play hours: every one of them gets work."), "work"],
  ["directorCapFloor", tr("Director cap floor"), null, 1, 25000, 1, tr("However laggy the server, the director keeps at least this many pilots working (up to Work slots). With the autoscale on, the living floor replaces it."), "work"],
  ["maxConcurrentWork", tr("Work slots"), null, 1, 25000, 1, tr("Most pilots running jobs at once; the director works up to this while tick lag allows."), "work"],
  ["maxConcurrentRelocations", tr("Relocations at once"), null, 1, 1000, 1, "", "work"],
  ["maxConcurrentColonySetups", tr("PI colony setups at once"), null, 1, 500, 1, "", "work"],
  ["homeRangeJumps", tr("Stay within (jumps of HQ)"), null, 0, 30, 1, tr("Between jobs, bots further than this from their corporation's headquarters fly home first. 0 lets them roam."), "home"],
  ["allianceMode", tr("Alliance mode (0 off, 1 karma, 2 population)"), null, 0, 2, 1, tr("How bot corporations form alliances besides the ones you set up on the Alliances page: 0 none, 1 corporations with a shared enemy ally, 2 each empire's corporations band together at once."), "home"],
  ["coalitionMaxCorps", tr("Corporations per news coalition"), null, 2, 40, 1, tr("A coalition in the news becomes a real alliance with up to this many bot corporations; they leave their old alliances one at a time to join it."), "home"],
  ["riskTolerance", tr("Risk tolerance (0 high-sec, 1 low-sec, 2 null-sec)"), null, 0, 2, 1, tr("How far into dangerous space bots work around their headquarters: 0 keeps miners in high-sec, 1 lets them into low-sec, 2 into null-sec."), "home"],
  ["maxBotFleets", tr("Bot fleets at once"), null, 0, 1000, 1, tr("Mining and combat fleets the bot corporations form on their own."), "fleets"],
  ["botFleetSize", tr("Pilots per bot fleet"), null, 2, 10, 1, tr("The commander included."), "fleets"],
  ["directorThinkMinSeconds", tr("Director think minimum (s)"), ["directorThinkMinMs", 1000], 15, 3600, 1, "", "advanced"],
  ["directorThinkMaxSeconds", tr("Director think maximum (s)"), ["directorThinkMaxMs", 1000], 15, 3600, 1, "", "advanced"],
  ["directorInitialSpreadSeconds", tr("Director initial spread (s)"), ["directorInitialSpreadMs", 1000], 1, 3600, 1, "", "advanced"],
  ["directorSliceBudgetMs", tr("Director slice budget (ms)"), null, 0, 100, 1, tr("Longest unbroken slice of a director pass; 0 never yields."), "advanced"],
  ["addonConcurrency", tr("Bot steps in parallel"), null, 1, 100, 1, tr("Lowered automatically under load."), "advanced"],
  ["addonCycleIntervalSeconds", tr("Cycle interval (s)"), ["addonCycleIntervalMs", 1000], 30, 86400, 1, "", "advanced"],
  ["addonBotDelayMs", tr("Delay per bot (ms)"), null, 0, 5000, 1, "", "advanced"],
  ["addonRequestTimeoutSeconds", tr("EveJS request timeout (s)"), ["addonRequestTimeoutMs", 1000], 10, 600, 1, tr("Dashboard reads cap this at 30 s."), "advanced"],
  ["rosterSeedBatchSize", tr("Seed batch size"), null, 1, 10, 1, tr("Hard cap 10."), "seeding"],
  ["rosterSeedIntervalSeconds", tr("Time between batches (s)"), ["rosterSeedIntervalMs", 1000], 5, 300, 1, "", "seeding"],
  ["rosterSeedMaxEventLoopP95Ms", tr("Pause above event-loop p95 (ms)"), null, 25, 250, 1, tr("Hard cap 250 ms."), "seeding"],
  ["rosterSeedMaxProcessCpuPercent", tr("Pause above EveJS CPU (%)"), null, 25, 95, 1, tr("Hard cap 95%."), "seeding"],
  ["rosterSeedMaximumSingleBotMs", tr("Slowest allowed pilot creation (ms)"), null, 25, 1000, 1, tr("Hard cap 1,000 ms."), "seeding"],
  // Population rules
  ["floorFillMinutes", tr("Fill the living floor within (min)"), null, 1, 120, 1, tr("Below the floor, the director sizes its batches to close the gap in this long. Shorter fills faster and loads the server more."), "rules"],
  ["noJobRetrySeconds", tr("Retry after no job (s)"), null, 15, 1800, 1, tr("A pilot that found nothing to do looks again after this long, doubling on repeat misses."), "rules"],
  ["fallbackExplorePercent", tr("Idle pilots sent exploring (% of roster)"), null, 0, 100, 1, tr("Pilots with no job of their own may be sent exploring, up to this share of the roster."), "rules"],
  // Jobs
  ["explorationRangeJumps", tr("Exploration range (jumps)"), null, 1, 20, 1, tr("How far from their corporation's base explorers look for sites and wormholes."), "jobs"],
  ["colonyWideSearchHops", tr("PI wider search (jumps)"), null, 0, 30, 1, tr("With no colony site within the normal PI search range, a PI pilot looks this far."), "jobs"],
  ["colonyWideRetryMinutes", tr("PI wider search, retry after (min)"), null, 1, 240, 1, tr("The wider search is costly: a pilot that found nothing waits this long before the next."), "jobs"],
  ["colonySearchHops", tr("PI search range (jumps)"), null, 0, 10, 1, tr("Where a PI pilot looks for a colony site first."), "jobs"],
  ["corpShipReissueMinutes", tr("Corporation ship re-issue wait (min)"), null, 1, 240, 1, tr("A pilot issued a corporation ship is not issued another for this long."), "jobs"],
  ["workOrderMoonRangeJumps", tr("Work-order moon field range (jumps)"), null, 0, 10, 1, tr("Miners sent by a work order mine a corporation or alliance moon field this close to a low- or null-sec HQ before any belt."), "jobs"],
  // Freight
  ["convoysPerRegion", tr("Convoys per region"), null, 0, 50, 1, tr("Public courier contracts open at once in a region."), "freight"],
  ["convoyRewardPercent", tr("Courier reward (% of cargo value)"), null, 0, 20, 1, tr("What a convoy contract pays its courier."), "freight"],
  ["convoyRewardMinMillions", tr("Smallest courier reward (M ISK)"), null, 0, 1000, 1, "", "freight"],
  ["convoyRewardMaxMillions", tr("Largest courier reward (M ISK)"), null, 1, 10000, 1, "", "freight"],
  ["escortSmallMillions", tr("No escort below (M ISK of cargo)"), null, 0, 1000000, 1, tr("Cheaper runs fly alone."), "escort"],
  ["escortMediumMillions", tr("2 escorts below (M ISK)"), null, 0, 1000000, 1, "", "escort"],
  ["escortLargeMillions", tr("4 escorts below (M ISK)"), null, 0, 1000000, 1, tr("Above this, a full fleet escorts the run."), "escort"],
  // News and chat
  ["newsMentionMinMinutes", tr("News in Local, at least every (min)"), null, 1, 600, 1, tr("Bots bring up a news story in Local at a random time between these two."), "news"],
  ["newsMentionMaxMinutes", tr("News in Local, at most every (min)"), null, 1, 1440, 1, "", "news"],
  ["chatReplyWaitSeconds", tr("Wait for a chat reply (s)"), null, 1, 120, 1, tr("How long a bot waits for the brain's answer to a player before saying it's lagging."), "news"],
  // Director pace
  ["directorMaxPerTick", tr("Most pilots tried per tick"), null, 10, 500, 1, tr("The director's largest batch (a tick is about 5 s). Larger fills the floor faster and loads the server more."), "pace"],
  ["directorHoldLimitMinutes", tr("Stop a stuck job after (min)"), null, 1, 240, 1, tr("A job waiting on the same reason this long is stopped so the pilot can take other work."), "pace"],
  ["directorLagHalveFactor", tr("Halve batches at lag ×"), null, 1, 20, 1, tr("Below the floor the director runs flat out, but halves its batch when tick lag passes this many times the Director lag limit."), "pace"],
  // Sight
  ["sightJumps", tr("Live within (jumps of a player)"), null, 0, 3, 1, tr("Pilots this close to a player fly for real; further out they work on paper. 0: only a player's own system. Each jump adds load."), "sight"],
  ["sightPinMinutes", tr("A pilot you talked to stays real for (min)"), null, 1, 240, 1, tr("After a private chat or a trade, the pilot stays a real session this long wherever it is."), "sight"],
  // Story events
  ["killReportHours", tr("Kill report every (h)"), null, 1, 48, 1, tr("Kills are gathered into one news report this often."), "story"],
  ["incursionChancePercent", tr("Pirate incursion chance (% an hour)"), null, 0, 100, 1, tr("Each hour, the chance pirate corporations surge into a nearby low/null region (one at a time)."), "story"],
  ["incursionDays", tr("Pirate incursions last (days)"), null, 1, 14, 1, "", "story"],
  ["marketShockChancePercent", tr("Market shock chance (% an hour)"), null, 0, 100, 1, tr("Each hour, the chance of a shortage or glut traders react to."), "story"],
  ["marketShockDays", tr("Market shocks last (days)"), null, 1, 14, 1, "", "story"],
  ["absorbMinMembers", tr("Absorb corporations under (members)"), null, 1, 100, 1, tr("A failing bot corporation smaller than this (or broke) is absorbed by a bigger friendly one."), "story"],
  ["convoyLeakPercent", tr("Convoy leak chance (%)"), null, 0, 100, 1, tr("Chance a newly posted convoy's route leaks to intel channels for players to hunt."), "story"],
  // Corporation stock and hiring
  ["hqShipPilotsPerShip", tr("HQ combat ships: one per (fighters)"), null, 1, 20, 1, tr("A bot corporation keeps one fitted combat ship at its HQ for every this many security and piracy pilots."), "stock"],
  ["hireBaseMillions", tr("Hiring fee, small corporation (M ISK)"), null, 0, 1000, 1, tr("What a new bot pilot costs a small corporation."), "stock"],
  ["hireTopMillions", tr("Hiring fee, large corporation (M ISK)"), null, 0, 10000, 1, tr("The fee rises to this at 500 members."), "stock"],
  ["botHireMax", tr("Most pilots hired at once"), null, 1, 1000, 1, tr("The largest single hiring order."), "stock"],
  ["makerSwitchSpreadHours", tr("Ship-maker switch spread (h)"), null, 0, 168, 1, tr("When a corporation's ship makers change, its pilots switch hulls spread over this long. 0 switches at once."), "stock"],
  ["corpStimulusMillions", tr("Corporation stimulus (M ISK)"), null, 0, 100000, 100, tr("Paid to a bot corporation that is running out of ISK, to keep it afloat. 0 turns it off (the default); 2000 is 2 billion."), "stock"],
  ["corpStimulusBelowMillions", tr("Stimulus when the wallet is below (M ISK)"), null, 0, 1000000, 10, tr("Only corporations with less than this in their master wallet get the stimulus."), "stock"],
  ["corpStimulusEveryHours", tr("Stimulus at most every (h)"), null, 1, 720, 1, tr("A corporation gets the stimulus at most once in this many hours."), "stock"],
];

// The page's sections, in order.
// Every on/off setting the page saves and resets.
const BOOLEAN_KEYS = ["autoworkEnabled", "rosterSeedEnabled", "directorWhileSeeding", "botFleetsEnabled", "gmAssistEnabled", "smartAiEnabled",
  "skillInjectorsEnabled", "capitalShipsEnabled", "directorProcessEnabled", "convoysEnabled", "salvageEnabled", "overheatEnabled", "bubblesEnabled"];

const SECTIONS = [
  ["work", tr("Work"), "bolt"],
  ["population", tr("Population"), "users"],
  ["jobs", tr("Jobs"), "briefcase"],
  ["freight", tr("Freight"), "cargo"],
  ["corps", tr("Corporations"), "home"],
  ["fits", tr("Ship fits"), "ship"],
  ["brain", tr("News and brain"), "brain"],
  ["advanced", tr("Advanced"), "cpu"],
  ["world", tr("Names and world"), "world"],
  ["danger", tr("Reset"), "trash"],
];
let section = "work";

let saved = null;
let defaults = null;
let seedTimer = null;
let ctxRef = null;

function toForm(settings, field) {
  const [name, , convert] = field;
  if (!convert) return settings[name];
  const value = Number(settings[convert[0]]) / convert[1];
  return Number.isFinite(value) ? Number(value.toPrecision(8)) : "";
}

// Settings saved in the Windows launcher are shown but locked here.
const LAUNCHER_NOTE = tr("Set in EVEJS Launcher (Mods → Playerbots → Configure)");
function settingKey(field) {
  return field[2] ? field[2][0] : field[0];
}
function isLocked(key) {
  return Array.isArray(saved.launcherManagedFields) && saved.launcherManagedFields.includes(key);
}

function fieldHtml(field) {
  const [name, label, , min, fallbackMax, step, fallbackHint] = field;
  const cpuLimit = name === "rosterSeedMaxProcessCpuPercent"
    ? saved.maximums?.[name]
    : undefined;
  const hasServerLimit = Number.isInteger(cpuLimit) && cpuLimit >= min;
  const max = hasServerLimit ? cpuLimit : fallbackMax;
  const hint = hasServerLimit ? tr("Hard cap {0}%.", max) : fallbackHint;
  const def = defaults ? toForm(defaults, field) : null;
  const locked = isLocked(settingKey(field));
  const note = locked
    ? `<small class="default-hint">${esc(LAUNCHER_NOTE)}</small>`
    : def !== null && def !== undefined ? `<small class="default-hint">${tr("Default {0}", esc(def))}</small>` : "";
  return `<label>${esc(label)}<input class="field" name="${name}" type="number" min="${min}" max="${max}" step="${step}" required value="${esc(toForm(saved, field) ?? "")}"${locked ? ` disabled title="${esc(LAUNCHER_NOTE)}"` : ""}>${hint ? `<small>${esc(hint)}</small>` : ""}${note}</label>`;
}

function checkHtml(key, label, detail = "") {
  const locked = isLocked(key);
  return `<label class="switch"${locked ? ` title="${esc(LAUNCHER_NOTE)}"` : ""}><span><strong>${label}</strong><small>${detail}${locked ? ` ${esc(LAUNCHER_NOTE)}.` : ""}</small></span><input type="checkbox" role="switch" name="${key}" ${saved[key] ? "checked" : ""}${locked ? " disabled" : ""}></label>`;
}

function group(id) {
  return FIELDS.filter((field) => field[7] === id && (field[0] !== "liveBudget" || Object.hasOwn(saved, "liveBudget"))).map(fieldHtml).join("");
}

function seedText(seed, roster) {
  const last = seed.lastBatch;
  const target = Number(saved.rosterTarget) || 0;
  const count = Number(last && last.rosterCount) || roster;
  const progress = target ? Math.min(100, Math.round(count * 100 / target)) : 0;
  const state = seed.running ? tr("Creating pilots now") : seed.enabled ? (count >= target ? tr("Seeding finished") : tr("Seeding on")) : tr("Seeding off");
  const back = last && last.backpressure ? tr("Backing off: {0}.", last.stopReason || tr("server load")) : "";
  return `${icon("users", { size: 18 })}<div class="grow"><div class="switch-row"><div><strong>${esc(state)}</strong> ${tr("· {0} of {1} pilots ({2}%)", num(count), num(target), progress)}</div><span class="bar w-220"><i style="width:${progress}%"></i></span></div>
    <p class="muted mt-6 small">${tr("Event loop p95 {0} ms (limit {1}) · EveJS CPU {2}% (limit {3}%){4}. {5}", Number(seed.eventLoopP95Ms || 0).toFixed(0), num(seed.eventLoopSafetyLimitMs), Number(seed.processCpuPercent || 0).toFixed(0), num(seed.processCpuSafetyLimitPercent), last ? (" " + tr("· last batch created {0} {1}", num(last.created), last.at ? tr("at {0}", esc(new Date(last.at).toLocaleTimeString())) : "")) : "", esc(back))}</p></div>`;
}

async function refreshSeed(roster) {
  if (!$("seed-status")) { clearInterval(seedTimer); seedTimer = null; return; }
  try { $("seed-status").innerHTML = seedText(await getJSON("/api/seed-status"), roster); } catch { /* next tick */ }
}

function pageHtml(effectiveAutowork, roster) {
  const sectionPanel = (iconName, title, text, body) => `<div class="panel"><div class="panel-head"><div><h2>${icon(iconName)}${title}</h2><p>${text}</p></div></div><div class="panel-body"><div class="form-grid">${body}</div></div></div>`;
  return `${pageHead("settings", tr("Settings"), tr("Every setting in one place. Saved changes apply to EveJS and the add-on without a restart."))}
  <nav class="tabs" id="settings-tabs" aria-label="${tr("Settings sections")}">${SECTIONS.map(([id, label, iconName]) => `<button type="button" data-section="${id}" class="${id === section ? "active" : ""}" aria-pressed="${id === section}">${icon(iconName, { size: 18 })}${label}</button>`).join("")}</nav>
  <div class="settings-sections" id="settings-sections" data-active="${esc(section)}">
  <form id="settings-form">
    <div class="sec-work">
    <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Autonomous work", icon("bolt"))}</h2><p>${tr("When off, the director gives no pilot new work. Running operations finish and dashboard orders still work.")}</p></div></div>
      <div class="panel-body"><div class="form-grid">
        ${checkHtml("autoworkEnabled", tr("Autonomous work"), tr("The director hands out work on its own. Now {0}.", effectiveAutowork ? enumText("on") : enumText("off")))}
        ${Object.hasOwn(saved, "directorProcessEnabled") ? checkHtml("directorProcessEnabled", tr("Director process"), tr("A separate process gives out jobs and only pilots with work (or near players) are online. Off: the in-server director and online rotation.")) : ""}
        ${checkHtml("rosterSeedEnabled", tr("Gradual roster seeding"), tr("Creates pilots in small batches until the roster target is reached."))}
        ${Object.hasOwn(saved, "directorWhileSeeding") ? checkHtml("directorWhileSeeding", tr("Work while seeding"), tr("When off, the director gives no pilot new work until seeding reaches the roster target.")) : ""}
        ${Object.hasOwn(saved, "smartAiEnabled") ? checkHtml("smartAiEnabled", tr("Multi-doctrine combat AI & progression"), tr("Enables 5-doctrine ship ladders (Drone, Missile, Projectile, Hybrid, Laser), pulsed active tank, propulsion, EWAR, and 3D tracking maneuvers.")) : ""}
        ${Object.hasOwn(saved, "skillInjectorsEnabled") ? checkHtml("skillInjectorsEnabled", tr("Market Skill Injector progression"), tr("Allows docked pilots with excess ISK above their next ship reserve to buy Skill Injectors from market sell orders and train higher-tier hulls.")) : ""}
        ${Object.hasOwn(saved, "capitalShipsEnabled") ? checkHtml("capitalShipsEnabled", tr("Capital ladder for security pilots"), tr("Optional. Qualified low and null-sec security pilots at capital-dockable stations or Fortizar/Keepstar structures climb into carriers and dreadnoughts on their own. Capitals a corporation buys, and its limit, are under Settings → Ship fits → Capitals.")) : ""}
        ${Object.hasOwn(saved, "salvageEnabled") ? checkHtml("salvageEnabled", tr("Tractor units and salvagers"), tr("After a cleared anomaly the ratter drops a mobile tractor unit to gather the loot, then empties and scoops it; a corpmate in a salvage ship salvages the wrecks. Off: ratters loot by hand.")) : ""}
        ${Object.hasOwn(saved, "overheatEnabled") ? checkHtml("overheatEnabled", tr("Overheating against players"), tr("Bots overheat tank, tackle and propulsion modules in fights with players, 40 seconds at a time.")) : ""}
        ${Object.hasOwn(saved, "bubblesEnabled") ? checkHtml("bubblesEnabled", tr("Warp bubbles"), tr("Interdictors and heavy interdictors bubble in null-sec fights with players' ships within 20 km.")) : ""}
      </div>
      <div id="seed-status" class="notice info mt-14"></div></div></div>
    <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Work capacity", icon("briefcase"))}</h2><p>${tr("How much work runs at the same time")}</p></div></div><div class="panel-body"><div class="form-grid">${group("work")}</div></div></div>
    </div>
    <div class="sec-population">
    ${sectionPanel("eye", tr("Sight"), tr("How close to a player bots fly as real sessions. Everything further out works on paper and comes back when a player arrives."), group("sight"))}
    <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Population", icon("users"))}</h2><p>${tr("How many pilots exist, how many are online, and where they may gather")}</p></div></div><div class="panel-body"><div class="form-grid">${group("population")}</div></div></div>
    ${sectionPanel("activity", tr("Population rules"), tr("How fast the living floor fills, how idle pilots are handled, and how many of your corporation's bots keep working while you play."), group("rules"))}
    </div>
    <div class="sec-jobs">
    ${sectionPanel("briefcase", tr("Jobs"), tr("Ranges and waits for exploration, planetary industry, corporation ships and work orders."), group("jobs"))}
    </div>
    <div class="sec-freight">
    ${sectionPanel("cargo", tr("Convoys"), tr("Public courier contracts bot corporations post to move goods. Players can track and intercept them."), (Object.hasOwn(saved, "convoysEnabled") ? checkHtml("convoysEnabled", tr("Freight convoys"), tr("Bot corporations post courier contracts for goods to move between their HQ, engineering complex, allies and outposts.")) : "") + group("freight"))}
    ${sectionPanel("shield", tr("Convoy escorts"), tr("Escorts grow with the value of the cargo."), group("escort"))}
    </div>
    <div class="sec-corps">
    ${sectionPanel("briefcase", tr("Ship stock and hiring"), tr("Combat ships kept at headquarters, what hiring bot pilots costs, and how quickly pilots switch to new ship makers."), group("stock"))}
    <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Headquarters", icon("home"))}</h2><p>${tr("Bots live and work around their corporation's headquarters: the HQ set with")} <code>/bots corp hq set</code>${tr(", or the Upwell structure the corporation built as its HQ. Miners work from it (or the nearest belt station), ratters look for sites around it, and pilots fly home between jobs. Traders still follow the markets; corporations without an HQ roam as before.")}</p></div></div><div class="panel-body"><div class="form-grid">${group("home")}</div></div></div>
    <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Bot fleets", icon("fleet"))}</h2><p>${tr("Bot corporations fly together like players: a miner or ratter leads, and corpmates working the same station or system join its fleet. You can watch these fleets on the Fleets page but not change them.")}</p></div></div><div class="panel-body"><div class="form-grid">${checkHtml("botFleetsEnabled", tr("Bot fleets"), tr("Bots form their own mining and combat fleets."))}${group("fleets")}</div></div></div>
    ${Object.hasOwn(saved, "gmAssistEnabled") ? `<div class="panel"><div class="panel-head"><div><h2>${tr("{0}GM assistance", icon("alert"))}</h2><p>${tr("Features that need GM powers. Off: bots earn, buy and train everything like players.")}</p></div></div><div class="panel-body"><div class="form-grid">${checkHtml("gmAssistEnabled", tr("GM assistance"), tr("When on, pilots no player can see get the skills and ship their job needs for free (charged at Jita value), lost parts of those fits are restocked into the hangar, and bot industry jobs run 10× faster."))}</div></div></div>` : ""}
    </div>
    <div class="sec-brain">
    ${sectionPanel("flag", tr("Story events"), tr("How often the living universe produces incursions, market shocks, kill reports and absorptions."), group("story"))}
    ${sectionPanel("history", tr("News and chat"), tr("When bots bring up the news in Local, and how long they wait for the brain."), group("news"))}
    </div>
    <div class="sec-advanced">
    ${sectionPanel("refresh", tr("Director pace"), tr("How hard the director pushes to keep pilots working."), group("pace"))}
    <div class="panel"><div class="panel-body pt-14">
      <h3 class="section-label">${tr("Director and add-on cycle")}</h3><div class="form-grid">${group("advanced")}</div>
      <h3 class="section-label">${tr("Seeding safety")}</h3><div class="form-grid">${group("seeding")}</div></div></div>
    </div>
    <div class="save-bar" id="settings-bar"><span class="muted" id="settings-saved">${saved.updatedAt ? tr("Last saved {0}", esc(new Date(saved.updatedAt).toLocaleString())) : tr("Showing environment defaults")}</span>
      <span class="actions"><button type="button" class="btn ghost" id="settings-defaults">${icon("refresh")}<span>${tr("Reset to defaults")}</span></button><button type="submit" class="btn primary" id="settings-save">${icon("check")}<span>${tr("Save settings")}</span></button></span></div>
  </form>
  <div class="sec-brain"><div id="settings-brain"></div></div>
  <div class="sec-fits"><div id="settings-fits"><p class="muted">${tr("Loading…")}</p></div></div>
  <div class="sec-world">
  <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Corporation and alliance names", icon("hash"))}</h2><p>${tr("Applies to organizations created from now on. Empty lists keep the original naming.")}</p></div></div>
    <div class="panel-body"><textarea id="names-text" class="name-library-editor" rows="12" spellcheck="false" aria-label="${tr("Name library (JSON)")}"></textarea>
    <div class="save-bar"><span class="muted" id="names-status">${tr("Loading…")}</span><span class="actions"><button type="button" class="btn ghost" id="names-template">${icon("list")}<span>${tr("Load template")}</span></button><button type="button" class="btn primary" id="names-save">${icon("check")}<span>${tr("Save name library")}</span></button></span></div></div></div>
  <div class="panel"><div class="panel-head"><div><h2>${tr("{0}World seed", icon("world"))}</h2><p>${tr("Optional. Skips the slow start: every corporation gets its own null-sec region, an Astrahus headquarters, a Raitaru and an Athanor (online, fuelled, with service modules), 3 claimed systems, 2B ISK, and its bots docked in its structures. Written straight into the game data; nothing is flown or bought. Regions and homes are picked at random from the seed shown, never closer than the minimum jumps to another corporation's home;")} <strong>${tr("Re-roll")}</strong> ${tr("picks a new seed, and the preview always shows what that seed will do. Running it again only finishes what is missing; with")} <strong>${tr("Refresh")}</strong> ${tr("ticked, every corporation that has no seeded structures yet (new, failed or never built) is planned again with the current seed. Structures, claims and ISK already given are never undone or paid twice.")}</p></div></div>
    <div class="panel-body"><div class="toolbar"><button type="button" class="btn ghost" id="world-plan">${icon("list")}<span>${tr("Preview the plan")}</span></button>
      <span class="muted" id="world-seed-value">${tr("Seed …")}</span><button type="button" class="btn ghost" id="world-reroll">${icon("refresh")}<span>${tr("Re-roll")}</span></button>
      <label class="stack">${tr("Minimum jumps between corporations")}<input class="field" type="number" min="0" max="30" step="1" id="world-gap" class="w-6em"></label>
      <label class="check"><input type="checkbox" id="world-refresh"> ${tr("Refresh: plan again every corporation without seeded structures")}</label>
      <label class="check"><input type="checkbox" id="world-sov" checked> ${tr("Sovereignty in claimed systems (founds an alliance for corporations without one)")}</label>
      <label class="check"><input type="checkbox" id="world-move" checked> ${tr("Move bots into their structures now and give each its next role ship")}</label>
      <label class="check"><input type="checkbox" id="world-market" checked> ${tr("Market orders and manufacturing jobs")}</label></div>
    <div id="world-plan-view"></div>
    <div class="toolbar mt-10"><label class="stack">${tr("Type SEED NEW EDEN to confirm")}<input class="field" id="world-confirm" autocomplete="off" spellcheck="false"></label><button type="button" class="btn primary" id="world-start">${icon("check")}<span>${tr("Seed New Eden")}</span></button></div>
    <p class="muted" id="world-status" class="mt-10">${tr("Loading…")}</p></div></div>
  </div>
  <div class="sec-danger">
  <div class="panel"><div class="panel-head"><div><h2>${tr("{0}Recall all bots", icon("history"))}</h2><p>${tr("A clean start without deleting anyone: every bot's job stops, cooldowns are forgotten, bot fleets and gangs break up, and every bot is teleported, docked, to its corporation's headquarters (or its home station). Ships, cargo, skills, wallets, standings, grudges, wars, industry jobs, market orders and planetary colonies are kept. The director then assigns work fresh.")}</p></div></div>
    <div class="panel-body"><div class="toolbar"><button type="button" class="btn" id="recall-start">${icon("history")}<span>${tr("Recall all bots")}</span></button></div>
    <p class="muted" id="recall-status" class="mt-10">${tr("Loading…")}</p></div></div>
  <div class="panel danger-zone"><div class="panel-head"><div><h2>${tr("{0}Delete all bots", icon("trash"))}</h2><p>${tr("Cancels every playerbot's market orders, stops its work and deletes the character. Assets go to its corporation. Human characters are untouched. This cannot be undone.")}</p></div></div>
    <div class="panel-body"><div class="toolbar"><label class="stack">${tr("Type DELETE ALL BOTS to confirm")}<input class="field" id="reset-confirm" autocomplete="off" spellcheck="false"></label><label class="check"><input type="checkbox" id="reset-reseed" checked> ${tr("Seed a new roster afterwards")}</label><button type="button" class="btn danger" id="reset-start">${icon("trash")}<span>${tr("Delete all bots")}</span></button></div>
    <p class="muted" id="reset-status" class="mt-10">${tr("Loading…")}</p></div></div>
  </div>
  </div>`;
}

function showSection(id) {
  section = id;
  const host = $("settings-sections");
  if (host) host.dataset.active = id;
  for (const button of document.querySelectorAll("#settings-tabs [data-section]")) {
    const on = button.dataset.section === id;
    button.classList.toggle("active", on);
    button.setAttribute("aria-pressed", String(on));
  }
}

function bodyFromForm(form) {
  const body = {};
  for (const field of FIELDS) {
    const [name, , convert] = field;
    // Servers from before a setting existed do not accept it.
    if (isLocked(settingKey(field)) || !Object.hasOwn(saved, settingKey(field))) continue;
    const value = Number(form.elements.namedItem(name).value);
    if (convert) body[convert[0]] = Math.round(value * convert[1]);
    else body[name] = value;
  }
  for (const key of BOOLEAN_KEYS) {
    if (!isLocked(key) && Object.hasOwn(saved, key)) body[key] = form.elements.namedItem(key).checked;
  }
  return body;
}

async function confirmSaved(body, attempts) {
  let pending = Object.keys(body);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 5_000));
    const data = await getJSON("/api/settings");
    const current = data.settings || data;
    pending = Object.keys(body).filter((key) => current[key] !== undefined && String(current[key]) !== String(body[key]));
    if (!pending.length) return [];
  }
  return pending;
}

async function save(event) {
  event.preventDefault();
  const form = $("settings-form");
  const body = bodyFromForm(form);
  const button = $("settings-save");
  button.disabled = true;
  let timedOut = false;
  try {
    await postJSON("/api/settings", body);
  } catch (error) {
    if (error.status && error.status < 500) { toast(error.message, "bad"); button.disabled = false; return; }
    timedOut = true;
    toast(tr("EveJS did not confirm in time; checking whether the change was saved…"));
  }
  try {
    const pending = await confirmSaved(body, timedOut ? 6 : 1);
    if (pending.length) toast(tr("Not saved yet: {0}. Try again.", pending.join(", ")), "bad");
    else toast(tr("Settings saved."), "good");
    await load(true);
  } catch (error) {
    toast(tr("Could not read the settings back: {0}", error.message), "bad");
  } finally {
    if ($("settings-save")) $("settings-save").disabled = false;
  }
}

function describeReset(reset) {
  if (!reset || reset.status === "idle") return tr("No roster reset has run.");
  if (reset.status === "running") return tr("Removing bots: {0} of {1} done{2}.", num(reset.removed), num(reset.total), reset.failed ? tr(", {0} failed", num(reset.failed)) : "");
  return tr("Last reset finished {0}: {1} of {2} removed{3}.", new Date(reset.finishedAt).toLocaleString(), num(reset.removed), num(reset.total), reset.failed ? tr(", {0} failed", num(reset.failed)) : "");
}

async function loadReset() {
  try {
    const data = await getJSON("/api/roster-reset");
    if (!$("reset-status")) return;
    $("reset-status").textContent = describeReset(data.reset);
    $("reset-start").disabled = data.reset && data.reset.status === "running";
    if (data.reset && data.reset.status === "running") setTimeout(() => void loadReset(), 5_000);
  } catch (error) {
    if ($("reset-status")) $("reset-status").textContent = tr("Reset status unavailable: {0}", error.message);
  }
}

function describeWorldSeed(seed) {
  if (!seed || seed.status === "idle") return tr("The world seed has not run.");
  const errors = seed.errors && seed.errors.length ? (" " + tr("{0} note(s); latest: {1}", seed.errors.length, seed.errors[seed.errors.length - 1])) : "";
  if (seed.status === "running") return tr("Seeding: {0}{1}.{2}", seed.step || tr("starting"), seed.toMove ? (" " + tr("· bots moved {0} of {1}", num(seed.moved), num(seed.toMove))) : "", errors);
  if (seed.status === "interrupted") return tr("The last seed was interrupted by a restart. Run it again to finish.{0}", errors);
  return tr("World seed {0} {1}: {2} corporations, {3} bots moved.{4}", seed.status, seed.finishedAt ? new Date(seed.finishedAt).toLocaleString() : "", num(seed.corporations.length), num(seed.moved), errors);
}

async function loadWorldSeed() {
  try {
    const data = await getJSON("/api/world-seed");
    if (!$("world-status")) return;
    $("world-status").textContent = describeWorldSeed(data.seed);
    if (data.seed && data.seed.nextSeed && !worldSeedValue) worldSeedValue = data.seed.nextSeed;
    if ($("world-gap") && $("world-gap").value === "" && data.seed) $("world-gap").value = String(data.seed.minGapJumps ?? 8);
    showWorldSeedValue(data.seed);
    $("world-start").disabled = data.seed && data.seed.status === "running";
    if (data.seed && data.seed.status === "running") setTimeout(() => void loadWorldSeed(), 5_000);
  } catch (error) {
    if ($("world-status")) $("world-status").textContent = tr("World seed status unavailable: {0}", error.message);
  }
}

let worldSeedValue = 0;
function showWorldSeedValue(status) {
  if (!$("world-seed-value")) return;
  const last = status && status.seed ? (" " + tr("(last run used {0})", status.seed)) : "";
  $("world-seed-value").textContent = worldSeedValue ? tr("Seed {0}{1}", worldSeedValue, last) : tr("Seed not chosen yet{0}", last);
}

async function rerollWorldSeed() {
  try {
    const data = await postJSON("/api/world-seed", { action: "reroll" });
    worldSeedValue = data.seed && data.seed.nextSeed || 0;
    showWorldSeedValue(data.seed);
    await previewWorldSeed();
  } catch (error) { toast(error.message, "bad"); }
}

async function previewWorldSeed() {
  $("world-plan-view").innerHTML = `<p class="muted">${tr("Planning…")}</p>`;
  try {
    const gap = $("world-gap") && $("world-gap").value !== "" ? `&gap=${encodeURIComponent($("world-gap").value)}` : "";
    const { plan } = await getJSON(`/api/world-seed?plan=1${worldSeedValue ? `&seed=${worldSeedValue}` : ""}${gap}`);
    if (plan.seed) { worldSeedValue = plan.seed; showWorldSeedValue(null); }
    $("world-plan-view").innerHTML = `
      ${plan.missingTypes.length ? `<p class="bad">${tr("Missing from the static data: {0}. The seed will refuse to run.", esc(plan.missingTypes.join(", ")))}</p>` : ""}
      <div class="table-wrap"><table class="table"><thead><tr><th>${tr("Corporation")}</th><th>${tr("Region")}</th><th>${tr("Home")}</th><th>${tr("Claims")}</th><th>${tr("Bots")}</th><th>${tr("Notes")}</th></tr></thead><tbody>
      ${plan.corporations.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.regionName || "")}</td><td>${esc(c.homeSystemName || "")}</td><td>${esc((c.claimNames || []).join(", "))}</td><td>${num(c.bots)}</td>
        <td>${esc([c.error, c.existingRegion ? tr("keeps its current region") : "", c.needsAlliance ? tr("new alliance for sovereignty") : ""].filter(Boolean).join("; "))}</td></tr>`).join("")}
      </tbody></table></div>`;
  } catch (error) { $("world-plan-view").innerHTML = `<p class="bad">${error.message}</p>`; }
}

async function loadNames() {
  try {
    const data = await getJSON("/api/name-library");
    $("names-text").value = data.text;
    $("names-status").textContent = data.warning || tr("Loaded.");
  } catch (error) { $("names-status").textContent = error.message; }
}

async function load(fresh) {
  const [data, summary] = await Promise.all([getJSON("/api/settings"), ctxRef ? ctxRef.loadSummary(false) : null]);
  saved = data.settings || {};
  defaults = saved.defaults || null;
  const roster = Number(summary && summary.roster && summary.roster.total) || 0;
  if (!fresh && $("settings-form")) return;
  $("view").innerHTML = pageHtml(data.effectiveAutoworkEnabled, roster);
  void refreshSeed(roster);
  clearInterval(seedTimer);
  seedTimer = setInterval(() => void refreshSeed(roster), 10_000);
  $("settings-form").addEventListener("submit", (event) => void save(event));
  // A section from the address (#settings/freight) opens that tab.
  const wanted = String((ctxRef && ctxRef.param) || "");
  if (SECTIONS.some(([id]) => id === wanted)) showSection(wanted);
  $("settings-tabs").addEventListener("click", (event) => {
    const button = event.target.closest("[data-section]");
    if (button) showSection(button.dataset.section);
  });
  void renderBrainSettings($("settings-brain"));
  void renderShipFits($("settings-fits"), ctxRef.loadSummary);
  const markDirty = () => {
    $("settings-bar").classList.add("dirty");
    $("settings-saved").textContent = tr("Unsaved changes");
  };
  $("settings-form").addEventListener("input", markDirty);
  $("settings-form").addEventListener("change", markDirty);
  $("settings-defaults").addEventListener("click", async () => {
    if (!defaults || !(await confirmDialog(tr("Reset settings"), tr("Reset every setting on this page to its default and save?"), tr("Reset and save")))) return;
    saved = { ...saved, ...defaults };
    const form = $("settings-form");
    for (const field of FIELDS) if (!isLocked(settingKey(field))) form.elements.namedItem(field[0]).value = String(toForm(defaults, field) ?? "");
    for (const key of BOOLEAN_KEYS) {
      const input = form.elements.namedItem(key);
      if (input && !isLocked(key)) input.checked = defaults[key] === true;
    }
    form.requestSubmit();
  });
  $("names-template").addEventListener("click", () => {
    $("names-text").value = JSON.stringify(Object.fromEntries(["amarr", "caldari", "gallente", "minmatar"].map((key) => [key, { corporations: [], alliances: [] }])), null, 2) + "\n";
    $("names-status").textContent = tr("Template loaded. Save to apply it.");
  });
  $("names-save").addEventListener("click", async () => {
    try {
      const data = await postJSON("/api/name-library", { text: $("names-text").value });
      $("names-text").value = data.text;
      $("names-status").textContent = data.message;
      toast(data.message, "good");
    } catch (error) { $("names-status").textContent = error.message; toast(error.message, "bad"); }
  });
  $("reset-start").addEventListener("click", async () => {
    const confirmation = $("reset-confirm").value.trim();
    if (confirmation !== "DELETE ALL BOTS") return toast(tr("Type DELETE ALL BOTS exactly to confirm."), "bad");
    if (!(await confirmDialog(tr("Delete all bots"), tr("Delete every playerbot now? This cannot be undone."), tr("Delete all bots"), true))) return;
    try {
      await postJSON("/api/roster-reset", { confirmation, seedAfterReset: $("reset-reseed").checked });
      $("reset-confirm").value = "";
      await loadReset();
    } catch (error) { toast(error.message, "bad"); }
  });
  $("world-plan").addEventListener("click", () => void previewWorldSeed());
  $("world-reroll").addEventListener("click", () => void rerollWorldSeed());
  $("world-start").addEventListener("click", async () => {
    const confirmation = $("world-confirm").value.trim();
    if (confirmation !== "SEED NEW EDEN") return toast(tr("Type SEED NEW EDEN exactly to confirm."), "bad");
    if (!(await confirmDialog(tr("Seed New Eden"), tr("Create structures, claims, sovereignty and ISK for every corporation and move their bots now?"), tr("Seed New Eden")))) return;
    try {
      const data = await postJSON("/api/world-seed", { confirmation, sovereignty: $("world-sov").checked, moveBots: $("world-move").checked, ordersAndJobs: $("world-market").checked,
        refresh: $("world-refresh").checked, ...(worldSeedValue ? { seed: worldSeedValue } : {}),
        ...($("world-gap").value !== "" ? { minGapJumps: Number($("world-gap").value) } : {}) });
      $("world-confirm").value = "";
      toast(data.message || tr("World seed started."), "good");
      await loadWorldSeed();
    } catch (error) { toast(error.message, "bad"); }
  });
  $("recall-start").addEventListener("click", async () => {
    let total = 0;
    try { total = Number((await getJSON("/api/recall")).total) || 0; } catch (_) { total = 0; }
    if (!(await confirmDialog(tr("Recall all bots"), tr("Stop the work of {0} bots and teleport them home to their corporation headquarters?", total.toLocaleString()), tr("Continue")))) return;
    if (!(await confirmDialog(tr("Are you sure?"), tr("Every bot job stops now. Ships, cargo, skills, wallets, grudges, wars, industry, market orders and colonies are kept."), tr("Recall all bots"), true))) return;
    try {
      await postJSON("/api/recall", {});
      toast(tr("Recall started."), "good");
      void loadRecall();
    } catch (error) { toast(error.message, "bad"); }
  });
  void loadRecall();
  void loadNames();
  void loadReset();
  void loadWorldSeed();
}

async function loadRecall() {
  const node = document.getElementById("recall-status");
  if (!node) return;
  try {
    const data = await getJSON("/api/recall");
    node.textContent = data.running ? tr("Recalling: {0} of {1} done ({2} home, {3} failed).", data.done, data.total, data.moved, data.failed)
      : data.finishedAt ? tr("Last recall: {0} of {1} home, {2} failed{3}.", data.moved, data.total, data.failed, serverMessage(data.lastError) ? ` (${serverMessage(data.lastError)})` : "")
        : tr("{0} bots would be recalled.", Number(data.total || 0).toLocaleString());
    if (data.running) setTimeout(() => void loadRecall(), 3_000);
  } catch (error) { node.textContent = error.message; }
}

export async function render(ctx) {
  ctxRef = ctx;
  await load(ctx.fresh);
}
