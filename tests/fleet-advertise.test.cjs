"use strict";

// Fleet advertise and fit: the chat commands that set a commander's duty,
// how an advertised cap truncates who joins, and what happens when a saved
// fitting is refused. Every game service is a small fake.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const plain = (value) => (value === undefined ? value : JSON.parse(JSON.stringify(value)));
const SOURCE = path.resolve(__dirname, "../integration/server/server/src/services/playerbots/playerBotFleetCommandRuntime.js");

const FC = 900001;
const BOT = 800001;
const BOT2 = 800002;
const STATION = 60003760;
const SYSTEM = 30000142;
const FC_SHIP = 5001;
const BOT_SHIP = 5002;

function world(overrides = {}) {
  const calls = [];
  const log = (name, ...args) => calls.push([name, ...args]);
  const rows = new Map();
  const bots = new Map([
    [BOT, { characterID: BOT, characterName: "Zara Vex", specialty: "mining", status: "active" }],
    [BOT2, { characterID: BOT2, characterName: "Ilo Kade", specialty: "security", status: "active" }],
  ]);
  const fleets = new Map();
  const fleet = {
    fleetID: 77,
    advert: { fleetName: "Rock Party" },
    members: new Map([[FC, { charID: FC }], [BOT, { charID: BOT }], [BOT2, { charID: BOT2 }]]),
  };
  fleets.set(77, fleet);
  const characters = new Map([
    [FC, { characterName: "Jess Commander", solarSystemID: SYSTEM, stationID: 0, shipID: FC_SHIP, shipTypeID: 28606, corporationID: 98000001 }],
    [BOT, { characterName: "Zara Vex", solarSystemID: SYSTEM, stationID: STATION, shipID: BOT_SHIP, shipTypeID: 32880 }],
    [BOT2, { characterName: "Ilo Kade", solarSystemID: SYSTEM, stationID: STATION, shipID: 5003, shipTypeID: 593 }],
  ]);
  const fcSession = {
    characterID: FC, solarsystemid2: SYSTEM, shipID: FC_SHIP, shipTypeID: 28606, _space: { shipID: FC_SHIP },
  };
  const botSession = { characterID: BOT, shipID: BOT_SHIP, solarsystemid2: SYSTEM, stationID: STATION };
  const operations = new Map();
  const items = [];
  const types = new Map([
    [10246, { typeID: 10246, name: "Mining Drone I", groupID: 101, categoryID: 18, volume: 5 }],
    [2454, { typeID: 2454, name: "Hobgoblin I", groupID: 100, categoryID: 18, volume: 5 }],
    [1230, { typeID: 1230, name: "Veldspar", groupID: 462, categoryID: 25, volume: 0.1 }],
    [28606, { typeID: 28606, name: "Orca", groupID: 941, categoryID: 6 }],
    [32880, { typeID: 32880, name: "Venture", groupID: 25, categoryID: 6 }],
  ]);
  const fcEntity = { kind: "ship", itemID: FC_SHIP, typeID: 28606, mode: "STOP", position: { x: 0, y: 0, z: 0 } };
  const botEntity = {
    kind: "ship", itemID: BOT_SHIP, typeID: 32880, mode: "STOP", position: { x: 3_000, y: 0, z: 0 },
    activeModuleEffects: new Map(), maxTargetRange: 40_000,
  };
  const rat = {
    kind: "ship", itemID: 7001, itemName: "Angel Raider", npcEntityType: "npc", warFactionID: 500011,
    position: { x: 12_000, y: 0, z: 0 },
  };
  const dynamicEntities = new Map([[FC_SHIP, fcEntity], [BOT_SHIP, botEntity]]);
  const visible = [];
  const locked = [];
  const scene = {
    systemID: SYSTEM,
    dynamicEntities,
    getEntityByID: (id) => dynamicEntities.get(Number(id)) || null,
    getVisibleEntitiesForSession: () => visible,
    getTargetsForEntity: (entity) => (entity === botEntity ? locked : []),
    getShipEntityForSession: () => fcEntity,
  };
  const state = { inSpace: false, busy: false };
  const fleetHangarItems = [];
  let fleetAccess = true;
  const fittingStore = { rows: new Map([[4242, { fittingID: 4242, name: "Fleet Venture", shipTypeID: 32880 }]]) };
  fittingStore.findFittingByID = (id) => fittingStore.rows.get(Number(id)) || null;
  fittingStore.getOwnerFittings = (ownerID) => (ownerID === FC ? Object.fromEntries(fittingStore.rows) : {});

  const services = {
    "../fleets/fleetRuntime": {
      runtimeState: { fleets },
      getBossCharacterID: (target) => (target && target.bossID) || FC,
      getMemberFleetForCharacter: (id) => [...fleets.values()].find((entry) => entry.members.has(Number(id))) || null,
      getFleetForCharacter: (id) => [...fleets.values()].find((entry) => entry.members.has(Number(id))) || null,
      getFleetByID: (id) => fleets.get(Number(id)) || null,
      createFleetRecord: (session) => {
        const created = { fleetID: 500 + fleets.size, bossID: session.characterID, members: new Map([[session.characterID, { charID: session.characterID }]]) };
        fleets.set(created.fleetID, created);
        log("createFleet", session.characterID);
        return created;
      },
      initFleet() {},
      inviteCharacter: (session, fleetID, id) => { fleets.get(fleetID).members.set(id, { charID: id }); log("invite", id); },
      kickMember: (session, fleetID, id) => { fleets.get(fleetID).members.delete(id); log("kick", id); },
      disbandFleet: (session, fleetID) => { fleets.delete(fleetID); log("disband", fleetID); },
    },
    "./playerBotConfigurationRuntime": { getSettings: () => ({ botFleetsEnabled: overrides.botFleets !== false, maxBotFleets: 5, botFleetSize: 5 }) },
    ...(overrides.watched ? { "./playerBotQuietTravelRuntime": { watchedSystems: () => overrides.watched } } : {}),
    "./playerBotFidelityRuntime": {
      oreCandidates: () => [],
      estimateMiningRate: () => 2,
      planMiningTrip: ({ maxTripMs }) => ({ ore: { 1230: 900 }, m3: 90, durationMs: Math.min(maxTripMs, 20 * 60_000) }),
      portion: (ore, fraction) => Object.fromEntries(Object.entries(ore).map(([typeID, units]) => [typeID, Math.floor(units * fraction)]).filter(([, units]) => units > 0)),
    },
    "./playerBotSimJobRuntime": { pay: async (bot, isk, description, key) => { log("pay", isk, key); return isk; } },
    "./playerBotTransportHulls": require("../integration/server/server/src/services/playerbots/playerBotTransportHulls"),
    "./playerBotHomeBaseRuntime": { jumpsBetween: (from, to) => (Number(from) === Number(to) ? 0 : overrides.hops ?? 2) },
    "../corporation/corporationState": { getCorporationRecord: () => ({ tickerName: "ORE" }) },
    "./playerBotIndustryCycleRuntime": { getCycle: () => null },
    "./playerBotRuntime": {
      hasBotProfile: (id) => bots.has(Number(id)),
      getBotByCharacterID: (id) => bots.get(Number(id)) || null,
      listBots: () => [...bots.values()],
    },
    "./playerBotOperationRuntime": {
      getOperation: (id) => (operations.has(id) ? structuredClone(operations.get(id)) : null),
      listActiveOperations: () => [...operations.values()].filter((op) => ["active", "holding"].includes(op.status)),
      listActiveOperationRecords: () => [...operations.values()].filter((op) => ["active", "holding"].includes(op.status)),
      stopOperation: (name) => {
        log("stopOperation", name);
        const bot = [...bots.values()].find((entry) => entry.characterName === name);
        const current = bot && operations.get(bot.characterID);
        if (current && current.kind !== "fleet-duty") current.status = "stopped";
        return { success: true };
      },
      startFleetDuty: (name, commanderID, options) => { log("startFleetDuty", name, commanderID, options); return { success: true }; },
      startShipUpgrade: (name, role, options) => { log("startShipUpgrade", name, role, options); return { success: true, message: "buying" }; },
      startSavedFitting: (name, fittingID, requester, max, options) => { log("startSavedFitting", name, fittingID, requester.characterID, max, options); return { success: true, message: "fitting" }; },
      hasRoleShipFit: (bot, role) => (overrides.roleFits || []).includes(role),
      getMiningModules: () => (overrides.lasers === false ? [] : [{ itemID: 61 }]),
    },
    "../chat/sessionRegistry": {
      findSessionByCharacterID: (id) => (Number(id) === FC && overrides.fcOnline !== false ? fcSession : null),
    },
    "../character/characterState": { getCharacterRecord: (id) => characters.get(Number(id)) || null },
    "../inventory/itemStore": {
      ITEM_FLAGS: { DRONE_BAY: 87, FIGHTER_BAY: 158, CARGO_HOLD: 5 },
      listCharacterItems: (ownerID, filter = {}) => items.filter((item) => item.ownerID === ownerID &&
        (!filter.locationID || item.locationID === filter.locationID) && (!filter.flagID || item.flagID === filter.flagID)),
      listContainerItems: (_owner, locationID, flagID) => (locationID === FC_SHIP && flagID === 155 ? fleetHangarItems : []),
      findItemById: (id) => (Number(id) === FC_SHIP ? { itemID: FC_SHIP, shipConfiguration: { FleetHangar_AllowFleetAccess: fleetAccess } } : items.find((item) => item.itemID === Number(id)) || null),
      grantItemsToCharacterLocation: (ownerID, locationID, flagID, grants) => { log("grant", ownerID, locationID, flagID, grants); return { success: true }; },
    },
    "../inventory/itemTypeRegistry": { resolveItemByTypeID: (id) => types.get(Number(id)) || null },
    "../fitting/liveFittingState": {
      getTypeAttributeValue: (typeID, name) => (name === "fleetHangarCapacity" && Number(typeID) === 28606 ? 40_000 : null),
      isFittedModuleItem: (item) => item.flagID >= 11 && item.flagID <= 34,
    },
    "./playerBotInventoryRuntime": {
      getUnitVolume: (item) => types.get(item.typeID)?.volume || 1,
      unitsOf: (item) => Number(item.stacksize) || 1,
      listCargo: () => items.filter((item) => item.ownerID === BOT && item.locationID === BOT_SHIP && [5, 134].includes(item.flagID)),
      getCargoCapacity: () => overrides.cargo || { capacity: 5_000, used: 100, free: 4_900 },
      getCargoBayCapacity: () => 400,
      loadFromContainer: (bot, canID) => { log("loadFromContainer", canID); return { moved: 10 }; },
    },
    "./playerBotSpaceRuntime": {
      isBotConnectedForWork: () => true,
      getSpaceState: () => (log("getSpaceState"), {
        ...state,
        distanceTo: (id) => {
          const target = scene.getEntityByID(id);
          if (!target) return null;
          return Math.hypot(target.position.x - botEntity.position.x, target.position.y - botEntity.position.y, target.position.z - botEntity.position.z);
        },
      }),
      getActorSession: (who) => (!who || Number(who.characterID) === BOT ? botSession : { characterID: Number(who.characterID), shipID: 9_000 + Number(who.characterID) % 1000 }),
      getActorSpace: () => ({ scene, entity: botEntity, session: botSession }),
      undock: () => { log("undock"); return { success: true }; },
      warp: (bot, id) => { log("warp", id); return { success: true }; },
      approach: (bot, id, range) => { log("approach", id, range); return { success: true }; },
      lockTarget: (bot, id) => { log("lockTarget", id); locked.push(id); return { success: true }; },
      stopMining: () => log("stopMining"),
      mineNearestAsteroid: async () => { log("mine"); return { success: true, targetID: 9001 }; },
    },
    "./playerBotCombatPolicy": { isPirateNpc: (entity) => entity && entity.npcEntityType === "npc" },
    "./playerBotCombatRuntime": {
      authorizeFleetAttackTarget: () => ({ success: false }),
      findNearestRepairStation: () => ({ success: true, stationID: STATION }),
    },
    "../drone/droneRuntime": {
      launchDronesForSession: (session, requests) => {
        log("launchDrones", requests);
        for (const [itemID, qty] of requests) {
          const stack = items.find((item) => item.itemID === itemID);
          for (let index = 0; index < qty; index += 1) {
            const id = 9_100 + dynamicEntities.size;
            dynamicEntities.set(id, { kind: "drone", itemID: id, typeID: stack.typeID, controllerID: BOT_SHIP, targetID: null });
          }
        }
      },
      commandEngage: (session, ids, target) => { log("engage", ids.length, target); for (const id of ids) dynamicEntities.get(id).targetID = target; },
      commandMineRepeatedly: (session, ids, rock) => log("mineDrones", ids.length, rock),
      commandReturnBay: (session, ids) => { log("returnBay", ids.length); for (const id of ids) dynamicEntities.delete(id); },
    },
    "../../space/worldData": {
      getSolarSystemByID: () => ({ solarSystemName: "Jita" }),
      getStationByID: () => ({ stationName: "Jita IV - Moon 4", solarSystemID: SYSTEM }),
    },
    "../../utils/logger": { warn: (message) => log("warn", message), info: (message) => log("info", message) },
    "../ship/shipServiceAccess": {
      normalizeShipConfiguration: (config) => ({ FleetHangar_AllowFleetAccess: config.FleetHangar_AllowFleetAccess === true }),
    },
    "../inventory/invBrokerService": class {
      Handle_GetInventoryFromId([id]) { log("bind", id); return { value: { value: [`bound-${id}`] } }; }
      Handle_Add([itemID, from], session, kwargs) {
        log("add", itemID, from, kwargs.flag, kwargs.qty);
        const index = items.findIndex((item) => item.itemID === itemID);
        if (index >= 0) fleetHangarItems.push(items.splice(index, 1)[0]);
      }
    },
    "../ship/jettisonRuntime": {
      jettisonItemsForSession: (session, ids) => { log("jettison", ids); return { success: true }; },
    },
    "../../space/runtime": { getSceneForSession: () => scene },
    "../../space/runtime/moduleActivationEffectRecord": { resolveDefaultActivationEffect: () => null },
    "../mining/miningNpcOperations": { resolveAvailableMineableTargetEntries: () => [] },
    "../../_secondary/fitting/fittingStore": fittingStore,
    "../station/repairRuntime": {
      buildRepairQuotesForSelection: (session, [shipID]) => ({
        success: true,
        data: { groupedQuotes: new Map([[shipID, [{ damage: 100, costToRepairOneUnitOfDamage: 10 }]]]) },
      }),
    },
    "../account/walletState": { getCharacterWallet: () => ({ balance: overrides.wallet ?? 1_000_000 }) },
    "../station/repairService": class { async Handle_RepairItems(args) { log("repair", args[1]); } },
    "./playerBotFitPlanner": {
      buildFitPlan: () => (overrides.fitPlan || { success: true, plan: { shipTypeID: 32880, moduleTypeIDs: [483, 483] } }),
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(SOURCE, "utf8"), {
    module, Map, Set, Date, Math, Number, String, Object, Array, JSON, Promise, Error, structuredClone,
    setImmediate: () => {}, setInterval: () => ({ unref() {} }), clearInterval() {},
    require(id) {
      if (!Object.hasOwn(services, id)) throw new Error(`Unexpected dependency: ${id}`);
      return services[id];
    },
  }, { filename: SOURCE });
  const runtime = module.exports;
  runtime._testing.setStore({
    ensureTable() {},
    read(table, key) {
      if (key === "/") return { success: true, data: Object.fromEntries(rows) };
      return { success: true, data: rows.get(key.slice(1)) };
    },
    write(table, key, value) { rows.set(key.slice(1), structuredClone(value)); return { success: true }; },
    flushTableSync() { return { success: true }; },
  });
  const kit = {
    record(operation, message) { operation.lastAction = message; log("record", message); },
    save(operation) { operations.set(operation.characterID, structuredClone(operation)); },
    finish(operation, message) { operation.status = "completed"; operation.lastAction = message; operations.set(operation.characterID, structuredClone(operation)); log("finish", message); return { done: true }; },
    travelToSystem: async (operation, bot, systemID) => { log("travelToSystem", systemID); return { delayMs: 5_000 }; },
    travelToStation: async (operation, bot, stationID) => { log("travelToStation", stationID); return { delayMs: 5_000 }; },
    clearRouteTask() {},
  };
  const duty = (fields = {}) => ({
    operationID: "OP1", kind: "fleet-duty", characterID: BOT, characterName: "Zara Vex",
    status: "active", stage: "muster", commanderID: FC, fleetType: "mining", fitCheckedAtMs: 0, ...fields,
  });
  const bot = bots.get(BOT);
  return {
    runtime, calls, rows, bots, fleet, fleets, characters, fcSession, botSession, operations, items, fcEntity, botEntity, rat,
    dynamicEntities, visible, locked, state, fleetHangarItems, kit, duty, bot, scene, fittingStore,
    setFleetAccess(value) { fleetAccess = value; },
    // Values made inside the sandbox have its own Array and Object; copy
    // them out so deepEqual compares structure only.
    names: (name) => plain(calls.filter((call) => call[0] === name)),
    async step(operation = duty()) {
      operations.set(operation.characterID, structuredClone(operation));
      const result = await runtime.advanceFleetDuty(operation, bot, kit);
      return { result: plain(result), operation: plain(operation) };
    },
  };
}

function enableDuty(w, fleetType = "mining") {
  assert.equal(w.runtime.runCommand({ commanderID: FC, action: "set-type", args: { fleetType } }).success, true);
  assert.equal(w.runtime.runCommand({ commanderID: FC, action: "start", args: {} }).success, true);
}

function loadFitArgParser() {
  const chatCommands = fs.readFileSync(path.resolve(__dirname, "../integration/server/server/src/services/chat/chatCommands.js"), "utf8");
  const source = /function parsePlayerbotFitCommandArgs\(value\) \{[\s\S]*?\n\}\r?\n/.exec(chatCommands);
  assert.ok(source, "the fit command argument parser is defined in chatCommands.js");
  return vm.runInNewContext(`${source[0]}\nparsePlayerbotFitCommandArgs;`, { String, Number });
}

test("an advertised cap truncates who is called in", () => {
  const w = world();
  assert.match(w.runtime.advertiseFromChat(FC, { types: "mining 1" }).message, /1 bot\(s\) are on mining duty/);
  const stored = plain(w.rows.get(`_playerBotFleetDoctrine_${FC}`).playerBotFleetDoctrine);
  assert.equal(stored.fleetType, "mining");
  assert.equal(stored.cap, 1);
  w.runtime.reconcile();
  assert.equal(w.runtime.isEnrolled(BOT), true);
  assert.equal(w.runtime.isEnrolled(BOT2), false, "the cap keeps the second bot out");
  const started = w.names("startFleetDuty").map((call) => call[1]);
  assert.deepEqual(started, ["Zara Vex"]);
});

test("an unknown type leaves the saved doctrine untouched", () => {
  const w = world();
  enableDuty(w, "mining");
  assert.match(w.runtime.advertiseFromChat(FC, { types: "trading" }).message, /mining, combat, hauling or escort/);
  const stored = plain(w.rows.get(`_playerBotFleetDoctrine_${FC}`).playerBotFleetDoctrine);
  assert.equal(stored.fleetType, "mining", "a rejected word does not switch the fleet over");
});

test("the fit command parses ids, links and optional spend limits", () => {
  const parse = loadFitArgParser();
  for (const [input, expected] of [
    ["4242", { fittingID: 4242, maxSpend: null }],
    ["4242 150.75", { fittingID: 4242, maxSpend: 150.75 }],
    ["fitting: 4242", { fittingID: 4242, maxSpend: null }],
    ["fitid=12345", { fittingID: 12345, maxSpend: null }],
    ["fitting://5/4242", { fittingID: 4242, maxSpend: null }],
    ["fitting: 4242 100", { fittingID: 4242, maxSpend: 100 }],
    ["my venture fit", { fittingID: 0, maxSpend: null }],
  ]) {
    assert.deepEqual(plain(parse(input)), expected, `parsing ${input}`);
  }
});

test("a refused fitting leaves the doctrine and refit counters alone", () => {
  const w = world({ fitPlan: { success: false, message: "The saved fitting does not identify a valid ship hull." } });
  enableDuty(w, "mining");
  w.runtime._testing.memberState(BOT).refitAttempts = 9;
  const result = w.runtime.fitFromChat(FC, { fittingID: 4242 });
  assert.equal(result.success, false);
  assert.match(result.message, /That fitting cannot be used: The saved fitting does not identify a valid ship hull\./);
  const stored = plain(w.rows.get(`_playerBotFleetDoctrine_${FC}`).playerBotFleetDoctrine);
  assert.ok(!stored.fits?.mining, "the refused fitting is not saved");
  assert.equal(w.runtime._testing.memberState(BOT).refitAttempts, 9);
});

test("the advertise command parses skill requirements as skillID:level pairs", () => {
  const w = world();
  const result = w.runtime.advertiseFromChat(FC, { types: "mining", minSkills: "1234:5, 5678:3" });
  assert.equal(result.success, true);
  const stored = plain(w.rows.get(`_playerBotFleetDoctrine_${FC}`).playerBotFleetDoctrine);
  assert.deepEqual(stored.minSkills, [
    { skillID: 1234, level: 5 },
    { skillID: 5678, level: 3 },
  ]);
});

test("the advertise command rejects malformed skill requirements", () => {
  const w = world();
  const result = w.runtime.advertiseFromChat(FC, { types: "mining", minSkills: "1234, 5678:3" });
  assert.equal(result.success, false);
  assert.match(result.message, /Choose skills as skillID:level, comma-separated\./);
});

test("the advertise command accepts an optional minimum fitting", () => {
  const w = world();
  w.fittingStore.rows.set(4242, { fittingID: 4242, shipTypeID: 28606 });
  const result = w.runtime.advertiseFromChat(FC, { types: "combat", minFit: 4242 });
  assert.equal(result.success, true);
  const stored = plain(w.rows.get(`_playerBotFleetDoctrine_${FC}`).playerBotFleetDoctrine);
  assert.equal(stored.minFit, 4242);
});

test("the advertise command rejects a fitting that does not exist", () => {
  const w = world();
  const result = w.runtime.advertiseFromChat(FC, { types: "combat", minFit: 9999 });
  assert.equal(result.success, false);
  assert.match(result.message, /Saved fitting 9999 was not found\./);
});

test("set-fit stores the minimum fit when it matches the chosen fitting", () => {
  const w = world();
  w.fittingStore.rows.set(4242, { fittingID: 4242, shipTypeID: 28606 });
  const result = w.runtime.runCommand({
    commanderID: FC,
    action: "set-fit",
    args: { fleetType: "combat", fittingID: 4242, minFit: 4242 },
  });
  assert.equal(result.success, true);
  const stored = plain(w.rows.get(`_playerBotFleetDoctrine_${FC}`).playerBotFleetDoctrine);
  assert.equal(stored.minFit, 4242);
});

test("set-fit ignores a minFit that does not match the fitting being set", () => {
  const w = world();
  w.fittingStore.rows.set(4242, { fittingID: 4242, shipTypeID: 28606 });
  const result = w.runtime.runCommand({
    commanderID: FC,
    action: "set-fit",
    args: { fleetType: "combat", fittingID: 4242, minFit: 5555 },
  });
  assert.equal(result.success, true);
  const stored = plain(w.rows.get(`_playerBotFleetDoctrine_${FC}`).playerBotFleetDoctrine);
  assert.ok(!stored.minFit, "the mismatched minFit is not stored");
});

