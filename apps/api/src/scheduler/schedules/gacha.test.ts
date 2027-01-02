import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { automationFixture } from "../../test/automation.js";
import { dailyActions } from "../../db/schema/game.js";
import { daily } from "../daily.js";
import { GameFailure } from "../../core/gameCommand.js";
import { gachaKey } from "./gacha.js";

function setup(t: TestContext) {
  const f = automationFixture(t, "2026-12-31T12:15:00+08:00");
  const settings = RoleSettingValuesSchema.parse({ [gachaKey]: true });
  const run = () => daily(f.db, f.role.id, () => settings, f.send, (m) => f.logs.push(m),
    undefined, async () => f.rules);
  const reserved = () => f.db.select().from(dailyActions).all().some((row) => row.key === gachaKey);
  return { ...f, settings, run, reserved };
}

test("the free draw is confirmed before a later codex timeout and is never replayed", async (t) => {
  const f = setup(t);
  f.settings["other.claimCodex"] = true;
  f.rules.bookStages = async () => ({ 1: { id: 1, start: 0, stage: 20 } });
  Object.assign(f.actor, { book: { bookPoint: 20, bookLastReward: 0 } });
  f.handlers.gacha_drawreward = () => {
    f.actor.statisticsTime["gacha:free"] = f.actor.dailyTask.dailyTime;
    return {};
  };
  f.handlers.book_claimpointreward = () => { throw new GameFailure("指令超时"); };
  await assert.rejects(f.run(), /指令超时/);
  await f.run();
  assert.deepEqual(f.actions.map((a) => a.command), ["gacha_drawreward", "book_claimpointreward"]);
  assert.ok(f.logs.some((m) => m.includes("免费扭蛋已抽取 1 次")));
});

for (const mode of ["manual", "disabled", "newDay", "undated", "negative", "wrongBuild",
  "noAllowance", "badDay", "missingMaps"] as const) {
  test("the fresh free-draw check refuses " + mode + " without consuming an attempt", async (t) => {
    const f = setup(t);
    let reads = 0;
    f.handlers.role_getroleinfo = () => {
      if (++reads === 1) return { role: f.actor };
      if (mode === "manual") f.actor.statisticsTime["gacha:free"] = f.actor.dailyTask.dailyTime;
      if (mode === "disabled") f.settings[gachaKey] = false;
      if (mode === "newDay") t.mock.timers.tick(86400000);
      if (mode === "undated") f.actor.statistics["gacha:free"] = 1;
      if (mode === "negative") f.actor.statistics["gacha:free"] = -1;
      if (mode === "missingMaps") return { role: { dailyTask: f.actor.dailyTask } };
      return { role: f.actor };
    };
    if (mode === "wrongBuild") f.handlers.system_getdatabundlever = () => ({ dataBundleVer: "stale" });
    if (mode === "noAllowance") f.rules.GachaConstant = { gachaFreeDay: [4], gachaFreeNum: 0 };
    if (mode === "badDay") f.rules.GachaConstant = { gachaFreeDay: [2, 6], gachaFreeNum: 1 };
    await f.run();
    assert.deepEqual(f.actions, []);
    assert.equal(f.reserved(), false);
  });
}

test("a missing confirmation leaves a partial failure and blocks another draw despite stale stats", async (t) => {
  const f = setup(t);
  f.settings["other.claimMail"] = true;
  f.handlers.gacha_drawreward = () => ({});
  f.handlers.mail_claimallattachment = () => ({});
  assert.match((await f.run())!, /部分失败.*扭蛋.*今日不再尝试/);
  assert.equal(f.reserved(), true);
  await f.run();
  assert.deepEqual(f.actions.map((a) => a.command),
    ["gacha_drawreward", "mail_claimallattachment", "mail_claimallattachment"]);
});
