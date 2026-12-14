"use strict";

// A miner under fire does what a player in a barge does:
//   - calls for help: corp chat and local (playerBotChatRuntime), the brain
//     hears of it, and the system's corp security is already told by the
//     damage hook (playerBotLocalDefenseAdapter.reportThreat),
//   - stops its lasers, pulls its mining drones in and puts its combat drones
//     on the attacker, locking it (playerBotFightBackRuntime.engage),
//   - and when its tank falls below FLEE_TANK (shield and armour left, or any
//     hull damage), aligns and warps off through normal navigation.
// An unarmed miner (no combat drones, no guns) calls for help and leaves.
// EVEJS_PLAYER_BOTS_MINER_DEFENSE=0 restores the old "retreat at once".

const FLEE_TANK = 0.4;
const CALL_EVERY_MS = 60_000;

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  space: lazy("./playerBotSpaceRuntime"),
  combat: lazy("./playerBotCombatRuntime"),
  fightBack: lazy("./playerBotFightBackRuntime"),
  chat: lazy("./playerBotChatRuntime"),
  brain: lazy("./playerBotBrainBridge"),
  itemStore: lazy("../inventory/itemStore"),
  fleet: lazy("./playerBotFleetCommandRuntime"),
  fittingRuntime: lazy("../../_secondary/fitting/fittingRuntime"),
  liveFitting: lazy("../fitting/liveFittingState"),
};
const lastCall = new Map(); // characterID -> ms
const ENGAGE_COOLDOWN_MS = 4_000;
const ZERO_OFFENSE_WINDOW_MS = 20_000;
const ZERO_OFFENSE_THRESHOLD = 2;
const ZERO_OFFENSE_COOLDOWN_MS = 60_000;
const MAX_TRACKED_MINERS = 4_096;
const lastEngage = new Map(); // characterID -> ms
const zeroOffense = new Map(); // characterID -> { count, firstAt, blockedUntil }

function pruneBounded(map, expiredFn) {
  if (map.size <= MAX_TRACKED_MINERS) return;
  for (const [key, entry] of map) {
    if (expiredFn(entry)) map.delete(key);
  }
  while (map.size > MAX_TRACKED_MINERS) {
    map.delete(map.keys().next().value);
  }
}

function recordZeroOffense(characterID, now = Date.now()) {
  const id = positive(characterID);
  if (!id) return false;
  const current = zeroOffense.get(id);
  let next;
  if (!current || (now - Number(current.firstAt || 0) > ZERO_OFFENSE_WINDOW_MS && now >= Number(current.blockedUntil || 0))) {
    next = { count: 1, firstAt: now, blockedUntil: 0 };
  } else {
    const count = Number(current.count || 0) + 1;
    const blockedUntil = count >= ZERO_OFFENSE_THRESHOLD
      ? Math.max(Number(current.blockedUntil || 0), now + ZERO_OFFENSE_COOLDOWN_MS)
      : Number(current.blockedUntil || 0);
    next = { count, firstAt: Number(current.firstAt || now), blockedUntil };
  }
  zeroOffense.set(id, next);
  pruneBounded(zeroOffense, (entry) => now - Number(entry.firstAt || 0) > ZERO_OFFENSE_COOLDOWN_MS * 2 && now >= Number(entry.blockedUntil || 0));
  return next.blockedUntil > now;
}

function isZeroOffenseBlocked(characterID, now = Date.now()) {
  const entry = zeroOffense.get(positive(characterID));
  return Boolean(entry && Number(entry.blockedUntil || 0) > now);
}

function clearZeroOffense(characterID) {
  zeroOffense.delete(positive(characterID));
}

function canLaunchDrones(bot, shipID) {
  try {
    const fittingRuntime = deps.fittingRuntime();
    if (!fittingRuntime || typeof fittingRuntime.getShipFittingSnapshot !== "function") return true;
    const snapshot = fittingRuntime.getShipFittingSnapshot(positive(bot && bot.characterID), shipID, {
      assumeActiveShipModules: true,
      reason: "playerbot.miner-defense",
    });
    const attrs = snapshot && snapshot.shipAttributes;
    if (!attrs || typeof attrs !== "object") return true;
    let maxActiveAttrID = 352;
    let bwAttrID = 1271;
    try {
      const liveFitting = deps.liveFitting();
      if (liveFitting && typeof liveFitting.getAttributeIDByNames === "function") {
        maxActiveAttrID = liveFitting.getAttributeIDByNames("maxActiveDrones") || 352;
        bwAttrID = liveFitting.getAttributeIDByNames("droneBandwidth") || 1271;
      }
    } catch (_) { /* standard dogma IDs */ }
    const maxActiveDrones = Number(attrs[String(maxActiveAttrID)] ?? attrs["352"] ?? attrs.maxActiveDrones) || 0;
    const droneBandwidth = Number(attrs[String(bwAttrID)] ?? attrs["1271"] ?? attrs.droneBandwidth) || 0;
    return maxActiveDrones > 0 && droneBandwidth > 0;
  } catch (_) {
    return true;
  }
}

function positive(value) {
  const number = Math.trunc(Number(value) || 0);
  return number > 0 ? number : 0;
}

function enabled() {
  return String(process.env.EVEJS_PLAYER_BOTS_MINER_DEFENSE || "1").trim() !== "0";
}

function fraction(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(1, number));
}

// Shield and armour left, averaged; any hull damage caps it below the
// flee line.
function tankLeft(entity) {
  const condition = (entity && entity.conditionState) || {};
  const shield = fraction(condition.shieldCharge, 1);
  const armor = 1 - fraction(condition.armorDamage, 0);
  const hull = 1 - fraction(condition.damage, 0);
  const tank = (shield + armor) / 2;
  return hull < 0.999 ? Math.min(tank, FLEE_TANK - 0.01) : tank;
}

// Combat drones (in space or launchable from bay) or a gun or launcher.
function armed(bot, attached, now = Date.now()) {
  try {
    const charID = positive(bot && bot.characterID);
    if (isZeroOffenseBlocked(charID, now)) return false;
    const shipID = positive(attached.entity.itemID);
    const items = deps.itemStore().listCharacterItems(bot.characterID, { locationID: shipID });
    const bayFlag = Number(deps.itemStore().ITEM_FLAGS.DRONE_BAY);
    const combat = deps.combat();
    const bayDrones = items.filter((item) => Number(item.flagID) === bayFlag && combat.isCombatDroneType(item.typeID)).length;
    const activeDrones = combat.getControlledCombatDrones(attached.scene, shipID).length;
    const usableDrones = activeDrones + (bayDrones > 0 && canLaunchDrones(bot, shipID) ? bayDrones : 0);
    let weapons = 0;
    try { weapons = deps.fleet()._combatKit.weaponModules(items).length; } catch (_) { weapons = 0; }
    return usableDrones + weapons > 0;
  } catch (_) {
    return false;
  }
}

function attackerName(attacker) {
  return String(attacker && (attacker.session && attacker.session.characterName || attacker.itemName || attacker.name) || "a hostile").slice(0, 80);
}

function callForHelp(bot, attacker, scene, operation, now = Date.now()) {
  const id = positive(bot.characterID);
  if (now - Number(lastCall.get(id) || 0) < CALL_EVERY_MS) return false;
  lastCall.set(id, now);
  if (lastCall.size > 4_096) for (const [key, at] of lastCall) if (now - at > CALL_EVERY_MS * 4) lastCall.delete(key);
  const attackerCharacterID = positive(attacker && attacker.session && (attacker.session.characterID || attacker.session.charid));
  try {
    deps.chat().onAttacked(bot, { attackerCharacterID, attackerName: attackerName(attacker), systemID: positive(scene && scene.systemID), operationKind: "mine" })
      .catch(() => {});
  } catch (_) { /* chat never blocks the fight */ }
  try {
    deps.brain().noteEvent("attacked", { characterID: id, attackerCharacterID, systemID: positive(scene && scene.systemID),
      attackerName: attackerName(attacker), job: operation ? operation.kind : "mine" });
  } catch (_) { /* optional */ }
  return true;
}

function guarded(bot, details = {}) {
  try {
    if (deps.fleet().liveGuardFor(positive(bot && bot.characterID))) return true;
    const escortID = positive(details && details.escortCharacterID);
    if (!escortID) return false;
    const characters = require("../character/characterState");
    const readChar = characters.peekCharacterRecord || characters.readSharedCharacterRecord || characters.getCharacterRecord;
    const here = (typeof readChar === "function" ? readChar(positive(bot.characterID)) : null) || {};
    const escort = (typeof readChar === "function" ? readChar(escortID) : null) || {};
    return positive(escort.solarSystemID) === positive(here.solarSystemID) &&
      !positive(escort.stationID || escort.structureID) && positive(escort.shipTypeID) !== 670;
  } catch (_) { return false; }
}

// The tank fraction at which this pilot turns and leaves. Careful miners
// leave earlier, bold ones hold longer; respond() and the mining operation
// share this so the two never disagree about fleeing.
function fleeThreshold(characterID) {
  try { return FLEE_TANK * (1.4 - 0.8 * require("./playerBotLifeRuntime").traits(characterID).risk); }
  catch (_) { return FLEE_TANK; }
}

// The first hit: decide to fight or leave, and say so. Returns the action
// recorded on the mining operation ("defend" or "retreat").
function respond(bot, attacker, scene, operation, operationRuntime, details = {}) {
  const now = Number(details && details.now) || Date.now();
  const charID = positive(bot && bot.characterID);
  const attackerEntityID = positive(attacker && attacker.itemID);
  // An escort or fleet guard out in the system answers without being asked;
  // a miner on its own calls for help.
  if (!guarded(bot, details)) callForHelp(bot, attacker, scene, operation, now);
  let attached = null;
  try { attached = deps.space().getActorSpace(bot); } catch (_) { attached = null; }
  // Rats get the drones; a pilot (a person or another bot) is not fought:
  // the miner warps off, as a player in a barge would.
  const byPilot = Boolean(attacker && (attacker.session || positive(attacker.pilotCharacterID)));
  const fleeAt = fleeThreshold(bot.characterID);
  const fight = Boolean(!byPilot && attached && attached.entity && tankLeft(attached.entity) >= fleeAt && armed(bot, attached, now));
  const action = fight ? "defend" : "retreat";
  // Hits keep coming every few seconds: record a new attacker or a change of
  // plan once, not every hit, and keep focus on a still-alive attacker on grid
  // rather than flip-flopping between rats every tick.
  const current = operation && operation.incomingThreat;
  const currentAttackerID = positive(current && current.attackerEntityID);
  let effectiveAttackerID = attackerEntityID;
  if (fight && current && current.action === "defend" && currentAttackerID && currentAttackerID !== attackerEntityID) {
    const activeScene = scene || (attached && attached.scene);
    const currentEntity = activeScene && typeof activeScene.getEntityByID === "function"
      ? activeScene.getEntityByID(currentAttackerID)
      : null;
    if (currentEntity && currentEntity.destructionState !== "destroying" && currentEntity.destroying !== true) {
      effectiveAttackerID = currentAttackerID;
    }
  }
  if (!current || Number(current.attackerEntityID) !== effectiveAttackerID || current.action !== action) {
    operationRuntime.setMiningIncomingThreat(bot.characterID, effectiveAttackerID, { ...details, attackerName: attackerName(attacker), action });
  }
  if (fight && (!charID || now - Number(lastEngage.get(charID) || 0) >= ENGAGE_COOLDOWN_MS)) {
    engage(bot, effectiveAttackerID, { force: true, now });
  }
  return action;
}

function engage(bot, attackerEntityID, options = {}) {
  const charID = positive(bot && bot.characterID);
  const force = Boolean(options && options.force === true);
  const now = Number(options && options.now) || Date.now();
  if (!force && charID && now - Number(lastEngage.get(charID) || 0) < ENGAGE_COOLDOWN_MS) {
    return { engaged: true, throttled: true };
  }
  let result;
  try {
    result = deps.fightBack().engage(bot, attackerEntityID, force ? { force: true } : {});
  } catch (_) {
    return { engaged: false };
  }
  if (result && result.refreshed !== false && !result.throttled) {
    if (charID) {
      lastEngage.set(charID, now);
      pruneBounded(lastEngage, (at) => now - Number(at || 0) > ENGAGE_COOLDOWN_MS * 10);
    }
    const offense = (Number(result.weapons) || 0) + (Number(result.drones) || 0) + (Number(result.fighters) || 0);
    if (offense > 0) {
      clearZeroOffense(charID);
    } else {
      let recallingMining = false;
      try {
        const attached = deps.space().getActorSpace(bot);
        const combat = deps.combat();
        if (attached && attached.scene && attached.entity &&
            typeof combat.getControlledDrones === "function" && typeof combat.isCombatDroneType === "function") {
          recallingMining = (combat.getControlledDrones(attached.scene, attached.entity.itemID) || [])
            .some((drone) => drone && !combat.isCombatDroneType(drone.typeID));
        }
      } catch (_) { recallingMining = false; }
      if (!recallingMining) recordZeroOffense(charID, now);
    }
  }
  return result || { engaged: false };
}

const DRONE_RECALL_WAIT_MS = 45_000;

// Whether to keep waiting on grid for combat drones to dock after a fight.
// Only while drones are still out and the wait window has not expired;
// sorting this into a pure check keeps the mining loop's wait resumable
// across polls without holding the ship hostage to a stuck drone.
function shouldWaitForDroneRecall(startedAtMs, nowMs, stillOut, timeoutMs = DRONE_RECALL_WAIT_MS) {
  const started = Number(startedAtMs) || 0;
  return stillOut > 0 && started > 0 && Number.isFinite(nowMs) && nowMs - started < timeoutMs;
}

// Combat drones home before mining drones go back out.
function recallCombatDrones(bot) {
  try {
    const attached = deps.space().getActorSpace(bot);
    const drones = deps.combat().getControlledCombatDrones(attached.scene, attached.entity.itemID);
    if (drones.length) require("../drone/droneRuntime").commandReturnBay(attached.session, drones.map((drone) => Number(drone.itemID)));
    return drones.length;
  } catch (_) {
    return 0;
  }
}

module.exports = { FLEE_TANK, DRONE_RECALL_WAIT_MS, ENGAGE_COOLDOWN_MS, enabled, tankLeft, fleeThreshold, armed, respond, engage, recallCombatDrones, shouldWaitForDroneRecall, callForHelp, guarded, recordZeroOffense, _testing: { lastCall, lastEngage, zeroOffense, canLaunchDrones, isZeroOffenseBlocked, clearZeroOffense, deps, reset() { lastCall.clear(); lastEngage.clear(); zeroOffense.clear(); } } };
