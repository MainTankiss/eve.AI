"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const mod = require(path.join(__dirname, "../integration/server/server/src/services/playerbots/playerBotUnitBasePrice.js"));
const fn = typeof mod === "function"
  ? mod
  : Object.values(mod || {}).find((value) => typeof value === "function");

function unitPrice(basePrice, portionSize, hasPortion = true) {
  const type = hasPortion ? { basePrice, portionSize } : { basePrice };
  return fn.length >= 2 ? fn(basePrice, hasPortion ? portionSize : undefined) : fn(type);
}

test("helper exports a function", () => {
  assert.equal(typeof fn, "function");
});

test("portionSize 100 divides the base price", () => {
  assert.equal(unitPrice(1000, 100), 10);
});

test("null, 0 and absent portionSize are treated as 1", () => {
  assert.equal(unitPrice(1000, null), 1000);
  assert.equal(unitPrice(1000, 0), 1000);
  assert.equal(unitPrice(1000, undefined, false), 1000);
});
