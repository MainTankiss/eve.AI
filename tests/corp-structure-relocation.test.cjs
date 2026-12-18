"use strict";

// Issue #90: corporation-owned structures must be valid relocation
// destinations, not just NPC stations. The gate in startRelocation() used to
// resolve a structure only when the caller passed { home: true }, so director
// rearm assignments and HQ steward moves toward a corp HQ were refused with
// "not a supported station" and bots drifted back to their old offices.
// (Reviewer round 2 broadened the refusal wording accordingly.)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const text = fs.readFileSync(path.resolve(__dirname, "../integration/server/server/src/services/playerbots/playerBotOperationRuntime.js"), "utf8");

function sliceFunction(name) {
  const start = text.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `slice start found for ${name}`);
  const end = text.indexOf("\n}\n", start);
  assert.ok(end > start, `slice end found for ${name}`);
  return text.slice(start, end + 3);
}

const NPC_STATION_ID = 30000142; // Jita IV - Moon 4 - Caldari Navy Assembly Plant
const CORP_STRUCTURE_ID = 1000000000001;
const ORIGIN_SYSTEM_ID = 30002510;

function makeSandbox({ station, structure, character }) {
  const savedOperations = [];
  const records = [];
  const bot = { characterName: "Pilot One", characterID: 9001 };
  const context = {
    Number,
    Math,
    String,
    Object,
    Array,
    worldData: {
      getStationByID: (id) => (Number(id) === NPC_STATION_ID ? station : null),
      getStructureByID: (id) => (structure && Number(id) === CORP_STRUCTURE_ID ? structure : null),
    },
    getPlayerBots: () => ({ resolveBot: () => bot }),
    assertCanStart: () => null,
    getCharacterRecord: () => character,
    baseOperation: (kind, resolvedBot, fields) => Object.assign({ kind, characterName: resolvedBot.characterName }, fields),
    record: (_operation, message) => records.push(message),
    saveOperation: (operation) => savedOperations.push(operation),
  };
  vm.runInNewContext(
    `${sliceFunction("normalizePositiveInteger")}\n${sliceFunction("startRelocation")}\nthis.start = startRelocation;`,
    context
  );
  return { context, records, savedOperations };
}

const DEFAULT_CHARACTER = { solarSystemID: ORIGIN_SYSTEM_ID + 1, stationID: 30002516 };
const AT_STRUCTURE_CHARACTER = { solarSystemID: ORIGIN_SYSTEM_ID, structureID: CORP_STRUCTURE_ID };

test("relocation to an NPC station works", () => {
  const { context } = makeSandbox({
    station: { stationID: NPC_STATION_ID, solarSystemID: ORIGIN_SYSTEM_ID },
    structure: null,
    character: DEFAULT_CHARACTER,
  });
  const result = context.start("Pilot One", NPC_STATION_ID, {});
  assert.equal(result.success, true);
  assert.equal(Number(result.operation.destinationStationID), NPC_STATION_ID);
  assert.ok(!result.operation.returningHome);
});

test("relocation to a corp-owned structure works without { home: true }", () => {
  // Director rearm assignments and HQ steward moves do not pass home: true.
  const { context, records } = makeSandbox({
    station: null,
    structure: { structureID: CORP_STRUCTURE_ID, solarSystemID: ORIGIN_SYSTEM_ID },
    character: DEFAULT_CHARACTER,
  });
  const result = context.start("Pilot One", CORP_STRUCTURE_ID, {});
  assert.equal(result.success, true, `expected success, got: ${result.message}`);
  assert.equal(Number(result.operation.destinationStationID), CORP_STRUCTURE_ID);
  assert.ok(!result.operation.returningHome, "rearm/patrol moves must not be marked returning home");
  assert.match(records[0], /station 1000000000001/);
});

test("an unknown destination ID is still refused", () => {
  const { context } = makeSandbox({ station: null, structure: null, character: DEFAULT_CHARACTER });
  const result = context.start("Pilot One", 999999, {});
  assert.equal(result.success, false);
  assert.match(result.message, /not a supported station or structure/);
});

test("{ home: true } still marks the operation returningHome", () => {
  const { context, records } = makeSandbox({
    station: null,
    structure: { structureID: CORP_STRUCTURE_ID, solarSystemID: ORIGIN_SYSTEM_ID },
    character: DEFAULT_CHARACTER,
  });
  const result = context.start("Pilot One", CORP_STRUCTURE_ID, { home: true });
  assert.equal(result.success, true);
  assert.equal(result.operation.returningHome, true);
  assert.match(records[0], /flying home to corporation headquarters/i);
});

test("a bot already docked at the destination is refused", () => {
  const { context } = makeSandbox({
    station: null,
    structure: { structureID: CORP_STRUCTURE_ID, solarSystemID: ORIGIN_SYSTEM_ID },
    character: AT_STRUCTURE_CHARACTER,
  });
  const result = context.start("Pilot One", CORP_STRUCTURE_ID, {});
  assert.equal(result.success, false);
  assert.match(result.message, /is already at station/);
});