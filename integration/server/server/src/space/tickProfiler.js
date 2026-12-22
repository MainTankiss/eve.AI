"use strict";

/**
 * TICK PROFILER
 *
 * Per-subsystem timing for the 10 Hz space tick. The runtime already tracks
 * per-SCENE tick cost (scene._lastTickWorkMs); this adds the per-SUBSYSTEM
 * breakdown WITHIN a scene tick (npc/drone/fighter/mining/...).
 *
 * Two outputs:
 *
 * 1. Always on: a breakdown of each runtime tick, taken by the runtime with
 *    takeTickBreakdown() and attached to its tick summary, which the server
 *    health monitor reads. It uses SELF time: a section nested inside another
 *    (superTitanShow inside mv.entityLoop) is subtracted from its parent, so the
 *    parts add up to the tick. Each tick also names its most expensive scene and
 *    that scene's largest part.
 *
 * 2. EVEJS_TICK_PROFILE=1: the [TickProfile] log every EVEJS_TICK_PROFILE_EVERY
 *    runtime ticks (default 100, about 10 s). This keeps its old inclusive
 *    times and format, which Gridcheck's perf tool parses.
 *
 * Usage:
 *   tickProfiler.section("npc", () => npcService.tickScene(scene, now));   // per subsystem
 *   const t = tickProfiler.now(); ...; tickProfiler.add("mv.entityLoop", t); // inline phase
 *   tickProfiler.beginScene(scene); ...; tickProfiler.endScene(scene, ms);    // around a scene tick
 *   tickProfiler.tickBoundary(); ...; tickProfiler.takeTickBreakdown(ms);     // once per runtime tick
 */

const { performance } = require("node:perf_hooks");
const log = require("../utils/logger");

const LOG_ENABLED = process.env.EVEJS_TICK_PROFILE === "1";
const LOG_EVERY_TICKS = Math.max(1, Number(process.env.EVEJS_TICK_PROFILE_EVERY) || 100);

// Breakdown labels for the time no section covers.
const SCENE_OTHER_LABEL = "scene.other";
const OUTSIDE_SCENES_LABEL = "runtime.outsideScenes";

// [TickProfile] log window (inclusive times).
const logTotals = new Map(); // label → { totalMs, calls }
let logTickCount = 0;
let logSceneTotalMs = 0;

// Current runtime tick (self times).
let tickSelfMs = new Map(); // label → ms, summed across scenes
let tickSceneTotalMs = 0;
let worstScene = null;
let tickPerfStartMs = null; // performance.now() at tickBoundary, for the CPU close watch
// Nesting frames: each holds the time its child sections took. The bottom
// frame is the runtime tick; beginScene pushes one per scene.
let frames = [{ childMs: 0 }];
let sceneFrame = null;
let sceneSelfMs = null; // label → ms for the scene being ticked
let clock = () => performance.now();

function isEnabled() {
  return LOG_ENABLED;
}

function topFrame() {
  return frames[frames.length - 1];
}

function recordSelf(label, selfMs) {
  const ms = selfMs > 0 ? selfMs : 0;
  tickSelfMs.set(label, (tickSelfMs.get(label) || 0) + ms);
  if (sceneSelfMs) sceneSelfMs.set(label, (sceneSelfMs.get(label) || 0) + ms);
}

function recordLog(label, elapsedMs) {
  if (!LOG_ENABLED) return;
  let entry = logTotals.get(label);
  if (!entry) {
    entry = { totalMs: 0, calls: 0 };
    logTotals.set(label, entry);
  }
  entry.totalMs += elapsedMs;
  entry.calls += 1;
}

// Time fn() under `label`.
function section(label, fn) {
  const frame = { childMs: 0 };
  frames.push(frame);
  const start = clock();
  try {
    return fn();
  } finally {
    const elapsedMs = clock() - start;
    if (topFrame() === frame) frames.pop();
    topFrame().childMs += elapsedMs;
    recordSelf(label, elapsedMs - frame.childMs);
    recordLog(label, elapsedMs);
  }
}

// Inline phase timing for large blocks that cannot be wrapped in a section()
// closure without rewriting control flow (the multi-hundred-line per-entity
// movement/destiny loop). If the block throws before add(), nothing is
// recorded and its time falls into scene.other.
function now() {
  const frame = topFrame();
  return { startMs: clock(), frame, childMarkMs: frame.childMs };
}

function add(label, token) {
  if (!token || typeof token.startMs !== "number") return;
  const elapsedMs = clock() - token.startMs;
  const nestedMs = token.frame.childMs - token.childMarkMs;
  const selfMs = elapsedMs - nestedMs;
  // Sections inside the phase already added their time to this frame.
  token.frame.childMs += Math.max(0, selfMs);
  recordSelf(label, selfMs);
  recordLog(label, elapsedMs);
}

function beginScene(_scene) {
  sceneFrame = { childMs: 0 };
  frames.push(sceneFrame);
  sceneSelfMs = new Map();
}

// Closes the scene opened by beginScene. workMs is the scene's full measured
// tick cost (scene._lastTickWorkMs).
function endScene(scene, workMs) {
  const ms = Math.max(0, Number(workMs) || 0);
  if (sceneFrame) {
    const index = frames.lastIndexOf(sceneFrame);
    if (index > 0) frames.length = index;
    recordSelf(SCENE_OTHER_LABEL, ms - sceneFrame.childMs);
  }
  tickSceneTotalMs += ms;
  if (LOG_ENABLED) logSceneTotalMs += ms;
  if (!worstScene || ms > worstScene.workMs) {
    let topLabel = null;
    let topMs = 0;
    if (sceneSelfMs) {
      for (const [label, labelMs] of sceneSelfMs) {
        if (labelMs > topMs) {
          topLabel = label;
          topMs = labelMs;
        }
      }
    }
    worstScene = {
      systemID: Number(scene && scene.systemID) || 0,
      workMs: ms,
      topLabel,
      topMs,
    };
  }
  sceneFrame = null;
  sceneSelfMs = null;
}

// Older call site: the runtime measures a scene total without beginScene.
function recordSceneTotal(ms) {
  endScene(null, ms);
}

function resetTick() {
  tickSelfMs = new Map();
  tickSceneTotalMs = 0;
  worstScene = null;
  frames = [{ childMs: 0 }];
  sceneFrame = null;
  sceneSelfMs = null;
}

// Call once at the start of each runtime tick. Every LOG_EVERY_TICKS ticks,
// with EVEJS_TICK_PROFILE=1, it logs the accumulated breakdown and resets.
function tickBoundary() {
  resetTick();
  tickPerfStartMs = clock();
  if (!LOG_ENABLED) return;
  logTickCount += 1;
  if (logTickCount < LOG_EVERY_TICKS) return;
  logBreakdown();
  logTotals.clear();
  logTickCount = 0;
  logSceneTotalMs = 0;
}

// The finished runtime tick's breakdown, for its tick summary. tickDurationMs
// is the whole runtime tick; what no scene covered becomes runtime.outsideScenes.
function takeTickBreakdown(tickDurationMs) {
  const subsystemMs = {};
  for (const [label, ms] of tickSelfMs) {
    if (ms > 0) subsystemMs[label] = ms;
  }
  // Sections run outside any scene are already counted under their own label.
  const outsideMs = Math.max(
    0,
    (Number(tickDurationMs) || 0) - tickSceneTotalMs - frames[0].childMs,
  );
  if (outsideMs > 0) subsystemMs[OUTSIDE_SCENES_LABEL] = outsideMs;
  const result = {
    subsystemMs,
    worstScene: worstScene ? { ...worstScene } : null,
    // performance.now() span of the tick, so a CPU profile can be cut to it.
    perfStartMs: tickPerfStartMs,
    perfEndMs: clock(),
  };
  tickPerfStartMs = null;
  resetTick();
  return result;
}

function logBreakdown() {
  const rows = [...logTotals.entries()]
    .map(([label, entry]) => ({ label, totalMs: entry.totalMs, calls: entry.calls }))
    .sort((left, right) => right.totalMs - left.totalMs);
  if (rows.length === 0 && logSceneTotalMs <= 0) {
    return;
  }
  const instrumentedTotal = rows.reduce((sum, row) => sum + row.totalMs, 0);
  // "other" = the inline movement/combat/destiny/visibility work in the scene
  // tick that isn't wrapped in a section(). Denominator is the real scene-tick
  // cost when we have it, else just the instrumented sum.
  if (logSceneTotalMs > 0) {
    rows.push({ label: "other(movement/destiny)", totalMs: Math.max(0, logSceneTotalMs - instrumentedTotal), calls: 0 });
    rows.sort((left, right) => right.totalMs - left.totalMs);
  }
  const haveSceneTotal = logSceneTotalMs > 0;
  const grandTotal = haveSceneTotal ? logSceneTotalMs : instrumentedTotal;
  const lines = rows.map((row) => {
    const msPerTick = (row.totalMs / logTickCount).toFixed(3);
    const pct = grandTotal > 0 ? ((row.totalMs / grandTotal) * 100).toFixed(1) : "0.0";
    const callNote = row.calls > 0 ? `${row.calls} calls / ${logTickCount} ticks` : `${logTickCount} ticks`;
    return `  ${row.label.padEnd(24)} ${String(msPerTick).padStart(8)} ms/tick ${pct.padStart(5)}%  (${callNote})`;
  });
  const totalLabel = haveSceneTotal ? "total scene work" : "instrumented subsystems";
  log.info(
    `[TickProfile] last ${logTickCount} ticks — ${(grandTotal / logTickCount).toFixed(3)} ms/tick ${totalLabel} (sum across loaded scenes):\n${lines.join("\n")}`,
  );
}

module.exports = {
  OUTSIDE_SCENES_LABEL,
  SCENE_OTHER_LABEL,
  add,
  beginScene,
  endScene,
  isEnabled,
  now,
  recordSceneTotal,
  section,
  takeTickBreakdown,
  tickBoundary,
};
module.exports._testing = {
  setClock(fn) {
    clock = typeof fn === "function" ? fn : () => performance.now();
    resetTick();
  },
};
