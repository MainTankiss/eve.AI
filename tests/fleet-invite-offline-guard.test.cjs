"use strict";

// Fleet invite guard: Handle_Invite throws FleetCandidateOffline for invitees
// who are not online, UNLESS they are managed bots listed by playerBotRuntime.
// This test verifies the relaxed guard that exempts managed bots from the
// offline check.

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const SOURCE = path.resolve(__dirname, "../integration/server/server/src/services/fleets/fleetObjectHandlerService.js");

const FC = 900001;
const BOT = 800001;
const UNKNOWN = 900999;
const STATION = 60003760;
const SYSTEM = 30000142;
const FC_SHIP = 5001;

function world(overrides = {}) {
  const calls = [];
  const log = (name, ...args) => calls.push([name, ...args]);

  const fleets = new Map();
  const fleet = {
    fleetID: 77,
    members: new Map([[FC, { charID: FC }]]),
  };
  fleets.set(77, fleet);

  const fcSession = {
    characterID: FC,
    solarsystemid2: SYSTEM,
    shipID: FC_SHIP,
    fleetid: 77,
  };

  const services = {
    "path": path,
    [path.resolve(__dirname, "../integration/server/server/src/services/baseService")]: class { constructor(name) { this.name = name; } },
    [path.resolve(__dirname, "../integration/server/server/src/config")]: {},
    [path.resolve(__dirname, "../integration/server/server/src/network/protocolProfile")]: { PROXY_NODE_ID: 1 },
    [path.resolve(__dirname, "../integration/server/server/src/utils/logger")]: { warn: (m) => log("warn", m), info: (m) => log("info", m) },
    [path.resolve(__dirname, "../integration/server/server/src/common/machoErrors")]: {
      throwWrappedUserError: (code, data) => {
        const error = new Error(`${code}: ${JSON.stringify(data)}`);
        error.code = code;
        error.data = data;
        throw error;
      },
    },
    [path.resolve(__dirname, "../integration/server/server/src/services/fleets/fleetPayloads")]: {
      buildCompositionPayload: () => ({}),
      buildAdvertPayload: () => ({}),
      buildFleetStatePayload: () => ({}),
      buildJoinRequestsPayload: () => ({}),
      buildWingPayload: () => ({}),
    },
    [path.resolve(__dirname, "../integration/server/server/src/services/_shared/serviceHelpers")]: {
      buildDict: () => ({}),
      currentFileTime: () => "2026-12-21T00:00:00Z",
      normalizeText: (t) => t,
      unwrapMarshalValue: (v) => v,
    },
    [path.resolve(__dirname, "../integration/server/server/src/services/fleets/fleetRuntime")]: {
      toInteger: (value, fallback = 0) => {
        const num = Number(value);
        return Number.isFinite(num) ? Math.trunc(num) : fallback;
      },
      inviteCharacter: (session, fleetID, inviteeID) => {
        log("inviteCharacter", inviteeID);
        if (overrides.inviteFails) {
          const error = new Error("FleetInviteFailed");
          error.code = "FleetInviteFailed";
          throw error;
        }
        return { success: true, fleetID };
      },
      massInvite: (session, fleetID, ...args) => { log("massInvite", fleetID, args); return { success: true }; },
    },
    [path.resolve(__dirname, "../integration/server/server/src/services/chat/sessionRegistry")]: {
      findSessionByCharacterID: (id) => {
        log("findSessionByCharacterID", id);
        if (Number(id) === FC) return fcSession;
        return overrides.sessionRegistryReturnsNull ? null : { characterID: id };
      },
    },
    [path.resolve(__dirname, "../integration/server/server/src/services/playerbots/playerBotRuntime")]: {
      listBots: () => {
        log("listBots");
        return overrides.bots || [];
      },
    },
  };

  const module = { exports: {} };
  const sourceDir = path.dirname(SOURCE);
  vm.runInNewContext(fs.readFileSync(SOURCE, "utf8"), {
    module,
    __dirname: sourceDir,
    Map, Set, Date, Math, Number, String, Object, Array, JSON, Promise, Error,
    setImmediate: () => {},
    setInterval: () => ({ unref() {} }),
    clearInterval() {},
    require(id) {
      if (!Object.hasOwn(services, id)) throw new Error(`Unexpected dependency: ${id}`);
      return services[id];
    },
  }, { filename: SOURCE });

  const FleetObjectHandlerService = module.exports;
  const handler = new FleetObjectHandlerService();

  return { handler, calls, fcSession, fleets, fleet, log };
}

test("Handle_Invite throws FleetCandidateOffline for unknown offline character", () => {
  const { handler, fcSession, calls } = world({ sessionRegistryReturnsNull: true });
  calls.length = 0;

  assert.throws(
    () => handler.Handle_Invite([UNKNOWN], fcSession),
    (err) => {
      assert.equal(err.code, "FleetCandidateOffline");
      assert.equal(err.data.invitee[0], 2);
      assert.equal(err.data.invitee[1], UNKNOWN);
      return true;
    },
  );

  const inviteCalls = calls.filter(([name]) => name === "inviteCharacter");
  assert.equal(inviteCalls.length, 0, "inviteCharacter should not be called");
});

test("Handle_Invite does NOT throw FleetCandidateOffline for managed bot even when offline", () => {
  const { handler, fcSession, calls } = world({
    sessionRegistryReturnsNull: true,
    bots: [{ characterID: BOT, characterName: "Test Bot" }],
  });
  calls.length = 0;

  const result = handler.Handle_Invite([BOT], fcSession);
  assert.equal(result.success, true);

  const listBotsCalls = calls.filter(([name]) => name === "listBots");
  assert.ok(listBotsCalls.length > 0, "listBots should be called to check managed bot status");

  const inviteCalls = calls.filter(([name]) => name === "inviteCharacter");
  assert.equal(inviteCalls.length, 1, "inviteCharacter should be called");
  assert.equal(inviteCalls[0][1], BOT, "inviteCharacter should receive the bot ID");
});

test("Handle_Invite throws FleetCandidateOffline for bot not in managed list", () => {
  const { handler, fcSession, calls } = world({
    sessionRegistryReturnsNull: true,
    bots: [],
  });
  calls.length = 0;

  assert.throws(
    () => handler.Handle_Invite([BOT], fcSession),
    (err) => {
      assert.equal(err.code, "FleetCandidateOffline");
      return true;
    },
  );
});

test("Handle_Invite allows invite when session registry has the invitee", () => {
  const { handler, fcSession } = world({ sessionRegistryReturnsNull: false });
  const result = handler.Handle_Invite([UNKNOWN], fcSession);
  assert.equal(result.success, true);
});

test("Handle_Invite skips offline check for inviter themselves", () => {
  const { handler, fcSession } = world({ sessionRegistryReturnsNull: true });
  const result = handler.Handle_Invite([FC], fcSession);
  assert.equal(result.success, true, "inviter inviting themselves should bypass guard");
});
