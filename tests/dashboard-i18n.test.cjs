"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const activity = require("../integration/server/server/src/services/playerbots/playerBotActivityState.js");
const base = "../addons/playerbots/dashboard/js/";

test("English is the default without browser storage", async () => {
  const { locale, translator } = await import(base + "i18n.js?default");
  assert.equal(locale, "en");
  assert.equal(translator("app")("Activity"), "Activity");
});

test("Simplified Chinese preserves names and treats values as opaque data", async (t) => {
  globalThis.location = { href: "http://localhost/?lang=zh-CN" };
  t.after(() => { delete globalThis.location; });
  const { locale, activityText, translator, translations, enumText } = await import(base + "i18n.js");
  const { serverMessage, fleetWork, dutyMessage } = await import(base + "server-messages.js");
  assert.equal(locale, "zh-CN");
  assert.equal(translator("app")("Activity"), "飞行员动态");
  assert.equal(translator("missing")("Unknown {0}", "Venture {1} $&"), "Unknown Venture {1} $&");
  assert.equal(activityText("Exploring: scanning, charting wormholes, hacking: scan"), "探索：扫描、绘制虫洞地图和破解：扫描中");
  assert.equal(activityText("Relocating: travelling"), "迁移中：航行中");
  assert.equal(serverMessage("Leaving the crowded system for station 60000001 in system 30000001; regular work will resume there."), "正离开拥挤的星系，前往星系 30000001 的空间站 60000001，到达后恢复常规作业。");
  assert.equal(serverMessage("Route PB1 to system 30000001 (3 jumps); risk 1 low-sec, 0 null-sec systems."), "航线 PB1 前往星系 30000001，共 3 跳，途经 1 个低安星系和 0 个零安星系。");
  assert.equal(serverMessage("Launching probes in Jita."), "正在 Jita 发射探针。");
  assert.equal(serverMessage("Relocation complete: arrived at station 60000001 in system 30000001 to spread autonomous work across systems."), "迁移完成：已抵达星系 30000001 的空间站 60000001，以分散各星系的自主作业负载。");
  assert.equal(serverMessage("Last director note: Example Pilot will relocate to station 60000001 to continue work in a less crowded system."), "调度器上次备注：Example Pilot 将前往较空闲星系的空间站 60000001 继续作业。");
  assert.equal(enumText("Planetary"), "行星开发");
  assert.equal(translator("view-brain")("required"), "必填");
  assert.equal(translator("view-projects")("you"), "你");
  assert.equal(translator("view-settings")("starting"), "正在启动");
  for (const key of ["leaving", "fighting/patrolling", "lost", "ready"]) {
    assert.notEqual(translator("view-economy")(key), key);
  }
  for (const label of ["Mining", "Combat", "Hauling", "Escort"]) {
    assert.notEqual(enumText(label), label);
    assert.equal(enumText(label.toLowerCase()), enumText(label));
  }
  assert.equal(fleetWork("mine (to-belt)"), "采矿：飞往小行星带");
  assert.equal(fleetWork("mine (unknown-stage)"), "mine (unknown-stage)");
  assert.equal(fleetWork("unknown (to-belt)"), "unknown (to-belt)");
  assert.equal(dutyMessage("Guarding the mining fleet."), "正在护卫采矿舰队。");
  assert.equal(dutyMessage("The refit could not start."), "无法开始改装。");
  assert.equal(dutyMessage("Unrecognized note: Venture"), "Unrecognized note: Venture");
  assert.equal(dutyMessage("Could not start fleet duty: Venture"), "无法开始舰队执勤，Venture");
  assert.equal(dutyMessage("Fetching a mining ship (to-belt)."), "正在调取采矿舰船（飞往小行星带）。");
  assert.equal(dutyMessage("Fetching a combat ship: Venture"), "正在调取战斗舰船，Venture");
  assert.match(dutyMessage("Finishing its own mine work (to-belt) first. \"Call in busy bots\" brings it now."), /采矿.*飞往小行星带/);
  assert.equal(activityText("North Star: Venture"), "North Star: Venture");
  assert.equal(serverMessage("An unrecognized error: Venture"), "An unrecognized error: Venture");
  assert.equal(serverMessage("Venture: {0}"), "Venture: {0}");
  for (const [key, value] of Object.entries(translations.server)) assert.equal(serverMessage(key), value);
  for (const [key, value] of Object.entries(translations.messages)) {
    const sample = text => text.replace(/\{(\d+)\}/g, (_, i) => "Venture" + i);
    assert.equal(serverMessage(sample(key)), sample(value), key);
  }
  // Some kind labels (notably exploration) contain a colon themselves.
  const source = fs.readFileSync(require.resolve("../integration/server/server/src/services/playerbots/playerBotActivityState.js"), "utf8");
  const stageBlock = source.split("const STAGE_LABELS = Object.freeze({")[1].split("});")[0];
  const stages = [...stageBlock.matchAll(/^\s*"([^"]+)":/gm)].map(match => match[1]);
  assert.ok(stages.length > 0);
  for (const kind of Object.keys(activity.KIND_LABELS)) {
    for (const stage of stages) {
      const text = activity.describeWork(kind, stage);
      assert.notEqual(activityText(text), text, text);
      assert.match(activityText("Paused during: " + text), /^已暂停：/);
    }
  }
  for (const reason of Object.values(activity.REASONS)) assert.notEqual(activityText(reason), reason);
});
