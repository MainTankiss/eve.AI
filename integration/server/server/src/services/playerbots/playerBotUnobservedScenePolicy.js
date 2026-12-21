"use strict";

// Cadence for dungeon and incursion upkeep in solar systems no human pilot is
// flying in. Site upkeep is driven by timestamps, so a slower cadence only
// coarsens when a spawn, gate or completion is noticed; every decision still
// goes through the same site authorities. A human entering space in the
// system restores the normal cadence on the next pass or tick.

const DEFAULT_INTERVAL_MS = 10_000;
const MIN_INTERVAL_MS = 1_000;
const MAX_INTERVAL_MS = 60_000;

const lastTickAtByScene = new WeakMap();
const lastEffectsRefreshAtByScene = new WeakMap();
const stats = {
  passes: 0, observedTicks: 0, unobservedTicks: 0, unobservedSkips: 0,
  effectRefreshes: 0, effectRefreshSkips: 0,
};
let processIntervalMs = null;

function configuredIntervalMs(env = process.env) {
  const raw = env.EVEJS_PLAYER_BOTS_UNOBSERVED_SITE_TICK_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") return DEFAULT_INTERVAL_MS;
  const numeric = Math.trunc(Number(raw));
  if (!Number.isFinite(numeric) || numeric <= MIN_INTERVAL_MS) return 0;
  return Math.min(MAX_INTERVAL_MS, numeric);
}

let unobservedCapacityRuntimeRef = null;
let unobservedSessionRegistryRef = null;

function isBotSession(session) {
  const capacity = unobservedCapacityRuntimeRef || (unobservedCapacityRuntimeRef = require("./playerBotCapacityRuntime"));
  return capacity.isPlayerBotSession(session);
}

function humanSystemIDs(sessions) {
  const systemIDs = new Set();
  for (const session of sessions || []) {
    if (!session || isBotSession(session) || !session._space) continue;
    const systemID = Math.trunc(Number(session._space.systemID) || 0);
    if (systemID > 0) systemIDs.add(systemID);
  }
  return systemIDs;
}

// true or false when the scene lists its own sessions, null when it does not.
function sceneHasHumanPilot(scene) {
  if (!scene || !(scene.sessions instanceof Map)) return null;
  for (const session of scene.sessions.values()) {
    if (session && !isBotSession(session)) return true;
  }
  return false;
}

function currentIntervalMs() {
  if (processIntervalMs === null) processIntervalMs = configuredIntervalMs();
  return processIntervalMs;
}

// Spread unobserved scenes across the interval so they do not all run on the
// same pass.
function phaseOffsetMs(systemID, intervalMs) {
  return (Math.imul(Math.trunc(Number(systemID) || 0), 2654435761) >>> 0) % intervalMs;
}

function beginSiteTickPass(options = {}) {
  const nowMs = Number(options.nowMs) || Date.now();
  const intervalMs = options.intervalMs === undefined ? currentIntervalMs() : Math.trunc(Number(options.intervalMs) || 0);
  stats.passes += 1;
  if (intervalMs <= MIN_INTERVAL_MS) {
    return { intervalMs: 0, shouldTick() { stats.observedTicks += 1; return true; } };
  }
  let observed = null;
  try {
    observed = humanSystemIDs(options.sessions || (unobservedSessionRegistryRef || (unobservedSessionRegistryRef = require("../chat/sessionRegistry"))).getSessions());
  } catch (_error) {
    // Without a session list every scene keeps the normal cadence.
    return { intervalMs: 0, shouldTick() { stats.observedTicks += 1; return true; } };
  }
  return {
    intervalMs,
    shouldTick(scene) {
      const systemID = Math.trunc(Number(scene && scene.systemID) || 0);
      const humanPresent = sceneHasHumanPilot(scene);
      if (!scene || systemID <= 0 || humanPresent === true ||
          (humanPresent === null && observed.has(systemID))) {
        if (scene) lastTickAtByScene.set(scene, nowMs);
        stats.observedTicks += 1;
        return true;
      }
      let lastTickAt = lastTickAtByScene.get(scene);
      if (lastTickAt === undefined) {
        lastTickAt = nowMs - phaseOffsetMs(systemID, intervalMs);
        lastTickAtByScene.set(scene, lastTickAt);
      }
      if (nowMs - lastTickAt < intervalMs && nowMs >= lastTickAt) {
        stats.unobservedSkips += 1;
        return false;
      }
      lastTickAtByScene.set(scene, nowMs);
      stats.unobservedTicks += 1;
      return true;
    },
  };
}

// The gameplay tick refreshes incursion system effects ten times a second in
// every loaded system. With no human pilot in space there, once per interval
// is enough for the bot ships present.
function shouldRefreshSystemEffects(scene, options = {}) {
  const intervalMs = options.intervalMs === undefined ? currentIntervalMs() : Math.trunc(Number(options.intervalMs) || 0);
  if (intervalMs <= MIN_INTERVAL_MS || sceneHasHumanPilot(scene) !== false) {
    stats.effectRefreshes += 1;
    return true;
  }
  const nowMs = Number(options.nowMs) || Date.now();
  const lastAt = lastEffectsRefreshAtByScene.get(scene);
  if (lastAt !== undefined && nowMs - lastAt < intervalMs && nowMs >= lastAt) {
    stats.effectRefreshSkips += 1;
    return false;
  }
  lastEffectsRefreshAtByScene.set(scene, nowMs);
  stats.effectRefreshes += 1;
  return true;
}

// Gameplay tick cadence for a solar system whose only pilots are bots.
//
// The space runtime ticks every awake scene each 100 ms. A Destiny tick (the
// only thing that moves a Ball) is due once per sim second, and the rest of
// the gameplay tick is polling by sim time: module cycles, lock timers, NPC
// think deadlines, tethers, crimewatch. With no human pilot and no structure
// viewer in the scene nobody can see the difference between a 100 ms and a
// 500 ms poll, so such a scene runs its gameplay tick once per interval. The
// scene clock still advances by real elapsed time, so nothing slows down:
// timers fire up to one interval later than at the full cadence.
//
// A human entering space in the scene (or docking in a structure there with
// the grid in view) restores the full cadence on the very next runtime tick.
// Scenes are spread over the interval by system ID so they do not all run in
// the same 100 ms slot.
//
// The budget is the second half: once the unobserved scenes of one runtime
// tick have used budgetMs, the remaining due ones wait for the next slot. A
// scene is never deferred for more than one extra interval, and a scene with
// a human pilot is never gated at all.
const DEFAULT_SCENE_TICK_MS = 500;
const MAX_SCENE_TICK_MS = 1_000;
const BASE_TICK_MS = 100;
const DEFAULT_SCENE_TICK_BUDGET_MS = 60;
const SOLAR_SYSTEM_SCENE_KIND = "solarSystem";

const sceneTickDueAt = new WeakMap();
const sceneTickStats = {
  observedTicks: 0, unobservedTicks: 0, unobservedSkips: 0, budgetDeferrals: 0,
};
let processSceneTickMs = null;
let processSceneTickBudgetMs = null;

// 0 switches the cadence off (every scene ticks every 100 ms, as before).
function configuredSceneTickMs(env = process.env) {
  const raw = env.EVEJS_PLAYER_BOTS_UNOBSERVED_SCENE_TICK_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") return DEFAULT_SCENE_TICK_MS;
  const numeric = Math.trunc(Number(raw));
  if (!Number.isFinite(numeric) || numeric <= BASE_TICK_MS) return 0;
  return Math.min(MAX_SCENE_TICK_MS, numeric);
}

// 0 switches the budget off (a due scene always runs in its slot).
function configuredSceneTickBudgetMs(env = process.env) {
  const raw = env.EVEJS_PLAYER_BOTS_UNOBSERVED_SCENE_TICK_BUDGET_MS;
  if (raw === undefined || raw === null || String(raw).trim() === "") return DEFAULT_SCENE_TICK_BUDGET_MS;
  const numeric = Number(raw);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
}

// Only a solar system with bot pilots and nobody watching. A scene without
// sessions keeps the runtime's own cold-scene sleep; anything else (an
// abyssal pocket, a scene whose sessions cannot be read) keeps full cadence.
function isUnobservedBotScene(scene) {
  if (!scene || !(scene.sessions instanceof Map) || scene.sessions.size === 0) return false;
  if (scene.sceneKind !== undefined && scene.sceneKind !== null && scene.sceneKind !== SOLAR_SYSTEM_SCENE_KIND) return false;
  if (scene._structureViewObservers instanceof Map && scene._structureViewObservers.size > 0) return false;
  return sceneHasHumanPilot(scene) === false;
}

// One call per scene per runtime tick, before any work for the scene.
// spentMs: what the unobserved scenes of this runtime tick have used so far.
function shouldTickScene(scene, nowMs, spentMs = 0, options = {}) {
  if (processSceneTickMs === null) processSceneTickMs = configuredSceneTickMs();
  if (processSceneTickBudgetMs === null) processSceneTickBudgetMs = configuredSceneTickBudgetMs();
  const intervalMs = options.intervalMs === undefined ? processSceneTickMs : Math.trunc(Number(options.intervalMs) || 0);
  const budgetMs = options.budgetMs === undefined ? processSceneTickBudgetMs : Number(options.budgetMs) || 0;
  const now = Number(nowMs);
  if (intervalMs <= BASE_TICK_MS || !Number.isFinite(now) || !isUnobservedBotScene(scene)) {
    // Forget the schedule: the scene is timed afresh when it is next unobserved.
    if (scene && typeof scene === "object") sceneTickDueAt.delete(scene);
    sceneTickStats.observedTicks += 1;
    return true;
  }
  let dueAt = sceneTickDueAt.get(scene);
  // First unobserved pass, or the clock stepped back: a new phase. The scene
  // ticked at most one base interval ago (observed, or its wake on a pilot's
  // entry), so its first gap is under one interval plus one base tick.
  if (dueAt === undefined || now < dueAt - intervalMs) {
    const systemID = Math.trunc(Number(scene.systemID) || 0);
    dueAt = now + ((Math.imul(systemID, 2654435761) >>> 0) % intervalMs);
    sceneTickDueAt.set(scene, dueAt);
  }
  // Half a base tick of tolerance: the 100 ms timer fires a little early or late.
  if (now < dueAt - (BASE_TICK_MS / 2)) {
    sceneTickStats.unobservedSkips += 1;
    return false;
  }
  if (budgetMs > 0 && Number(spentMs) >= budgetMs && now - dueAt < intervalMs) {
    sceneTickStats.budgetDeferrals += 1;
    return false;
  }
  // The next slot keeps the scene's phase; a late run does not bunch up.
  let nextDueAt = dueAt + intervalMs;
  if (nextDueAt <= now + (BASE_TICK_MS / 2)) {
    nextDueAt += Math.ceil((now + (BASE_TICK_MS / 2) - nextDueAt) / intervalMs) * intervalMs;
  }
  sceneTickDueAt.set(scene, nextDueAt);
  sceneTickStats.unobservedTicks += 1;
  return true;
}

function resetSceneTickForTests() {
  processSceneTickMs = null;
  processSceneTickBudgetMs = null;
  for (const key of Object.keys(sceneTickStats)) sceneTickStats[key] = 0;
}

function getStats() {
  return {
    intervalMs: currentIntervalMs(),
    ...stats,
    sceneTick: {
      intervalMs: processSceneTickMs === null ? configuredSceneTickMs() : processSceneTickMs,
      budgetMs: processSceneTickBudgetMs === null ? configuredSceneTickBudgetMs() : processSceneTickBudgetMs,
      ...sceneTickStats,
    },
  };
}

module.exports = {
  DEFAULT_INTERVAL_MS,
  beginSiteTickPass,
  configuredIntervalMs,
  configuredSceneTickBudgetMs,
  configuredSceneTickMs,
  getStats,
  isUnobservedBotScene,
  resetSceneTickForTests,
  shouldTickScene,
  humanSystemIDs,
  sceneHasHumanPilot,
  shouldRefreshSystemEffects,
};
