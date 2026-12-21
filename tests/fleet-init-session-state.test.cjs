"use strict";

// Regression for issue #62: the real initFleet must seat the leader's session in
// the fleet's default wing/squad, and the leader's fleet member record must hold
// the same placement (so getSessionFleetState/reconnect agree with the session).
// Runs the real fleetRuntime from the combined server tree (EVEJS_ROOT with the
// overlay copied over it); skipped when EVEJS_ROOT is not set.

const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");

const evejsRoot = process.env.EVEJS_ROOT || "";
const runtimePath = evejsRoot
  ? path.join(evejsRoot, "server/src/services/fleets/fleetRuntime.js")
  : "";

const stubs = {
  "../character/characterSettingsState": { getCharacterSetting: () => null, setCharacterSetting: () => {} },
  "../../gameStore": {
    registerShutdownHook: () => {},
    createTableRepository: () => ({
      read: (table, path) => ({ success: true, data: {} }),
      write: (table, path, data) => ({ success: true }),
    }),
    ensureTable: () => {},
    read: (table, path) => ({ success: true, data: {} }),
    write: (table, path, data) => ({ success: true }),
  },
  "../../gameStore/tableRepository": {
    createTableRepository: () => ({
      read: (table, path) => ({ success: true, data: {} }),
      write: (table, path, data) => ({ success: true }),
    }),
  },
  "../../services/structure/structureState": {},
  "../../services/inventory/itemStore": {
    ITEM_FLAGS: { HIDDEN_MODIFIERS: 156 },
    ensureMigrated: () => {},
    getCharacterRecord: () => ({}),
  },
  "../../services/_shared/identityAllocator": {
    reserveFleetSerial: (min) => min + 999,
  },
  "../../abyssal": {
    engineSupport: {
      hostLocation: {
        isAbyssalHostLocationID: () => false,
      },
      sceneKey: {
        resolveAbyssalSceneAuthority: () => null,
      },
    },
  },
  "../../gameStore/persistenceRoles": {
    roleMayDriveWorldState: () => false,
  },
};
const evejsCore = process.env.EVEJS_CORE || "/opt/evejs/server/src";
const originalRequire = Module.prototype.require;
Module.prototype.require = function require(id) {
  if (Object.prototype.hasOwnProperty.call(stubs, id)) {
    return stubs[id];
  }
  if (typeof id === "string") {
    if (id.endsWith("characterSettingsState")) {
      return stubs["../character/characterSettingsState"];
    }
    if (id.includes("gameStore/persistenceRoles")) {
      return stubs["../../gameStore/persistenceRoles"];
    }
    if (id.includes("gameStore/tableRepository")) {
      return stubs["../../gameStore/tableRepository"];
    }
    if (id.includes("gameStore")) {
      return stubs["../../gameStore"];
    }
    if (id.includes("structureState")) {
      return stubs["../../services/structure/structureState"];
    }
    if (id.includes("inventory/itemStore")) {
      return stubs["../../services/inventory/itemStore"];
    }
    if (id.includes("identityAllocator")) {
      return stubs["../../services/_shared/identityAllocator"];
    }
    if (id.includes("abyssal")) {
      return stubs["../../abyssal"];
    }
  }
  try {
    return originalRequire.apply(this, arguments);
  } catch (err) {
    if (err.code !== "MODULE_NOT_FOUND") {
      throw err;
    }
    const corePath = path.join(evejsCore, id);
    if (require("node:fs").existsSync(corePath + ".js")) {
      return originalRequire.call(this, corePath);
    }
    throw err;
  }
};

test("initFleet seats the leader in the default wing/squad and matches the member record", {
  skip: evejsRoot ? false : "EVEJS_ROOT not set",
}, () => {
  const runtime = require(runtimePath);
  const characterID = 990000062;
  const changes = [];
  const session = {
    characterID,
    charid: characterID,
    charID: characterID,
    userid: characterID,
    clientID: 0,
    sendSessionChange(change) { changes.push(change); },
    sendNotification() {},
  };
  const created = runtime.createFleetRecord(session);
  const fleetID = created && typeof created === "object" ? created.fleetID : created;
  try {
    runtime.initFleet(session, fleetID);
    const fleet = runtime.getFleetByID(fleetID);
    const member = runtime.getMemberRecord(fleet, characterID);
    assert.ok(member, "leader has a member record");
    const wings = [...fleet.wings.values()].sort((a, b) => a.wingID - b.wingID);
    assert.ok(wings.length > 0, "a new fleet has a default wing");
    const squads = [...wings[0].squads.values()].sort((a, b) => a.squadID - b.squadID);
    assert.ok(squads.length > 0, "the default wing has a squad");

    assert.equal(session.fleetid, fleetID);
    assert.notEqual(session.wingid, null);
    assert.notEqual(session.squadid, null);
    assert.equal(session.wingid, wings[0].wingID);
    assert.equal(session.squadid, squads[0].squadID);
    assert.equal(member.wingID, session.wingid);
    assert.equal(member.squadID, session.squadid);
    assert.ok(changes.length > 0, "client got a session change");
  } finally {
    runtime.runtimeState.fleets.delete(fleetID);
    runtime.runtimeState.characterToFleet.delete(characterID);
  }
});