import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { commands } from "@xyzw/protocol";
import type { Send } from "../../modules/game/actions.js";
import { automationFixture } from "../../test/automation.js";
import { operations } from "../../db/schema/game.js";
import { operationBatch } from "../../modules/task-control/operationLogs.js";
import { daily } from "../daily.js";
import { GameFailure } from "../gameFailure.js";

const denied = "游戏服务拒绝请求（错误码 7800008）";

test("daily operation receipts distinguish a tower battle from preparation and count only actual actions", async (t) => {
  const f = automationFixture(t);
  const send = operationBatch(f.db, f.role.id).wrap(async (command) => {
    if (command === "legacy_claimgifttask") throw new GameFailure("指令超时");
    return { battleData: { id: "private" } };
  }, "daily-tasks");
  await send("evotower_readyfight");
  await send("evotower_fight", { battleNum: 1, winNum: 1, isSkip: false });
  await send("evotower_getinfo");
  await send("bottlehelper_start", { bottleType: -1 });
  await send("legacy_claimhangup");
  await assert.rejects(send("legacy_claimgifttask", { id: 1 }));
  const records = f.db.select().from(operations).all();
  assert.deepEqual(
    records.map(({ receipt }) => [receipt.command, receipt.status]),
    [
      ["evotower_fight", "responded"],
      ["bottlehelper_start", "responded"],
      ["legacy_claimhangup", "responded"],
      ["legacy_claimgifttask", "unconfirmed"],
    ],
  );
  assert.ok(!JSON.stringify(records).includes("private"));
});

function setup(t: TestContext) {
  const f = automationFixture(t, "2026-12-29T12:05:00+08:00");
  const settings = RoleSettingValuesSchema.parse({
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerClimb": true,
    "dungeon.weirdTowerFormation": "2",
    "dungeon.weirdTowerBox": true,
    "dungeon.weirdTowerKey": true,
  });
  const counters = {
    energy: 2,
    towerId: 1,
    rewardTowerId: 0,
    taskMap: { 261228: { 1: 3 } },
    taskClaimMap: {} as Record<string, Record<string, number>>,
  };
  const state = {
    team: 1,
    ready: 0,
    fights: 0,
    free: 1,
    restoring: true,
    prepareError: new GameFailure(denied, true) as Error | undefined,
    onWait: () => {},
    onDenied: () => {},
    battleError: false,
  };
  const calls: string[] = [],
    logs: string[] = [],
    waits: number[] = [];
  const send: Send = async (command, payload) => {
    calls.push(command);
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "role_getroleinfo":
        return { role: f.actor };
      case "presetteam_getinfo":
        return { presetTeamInfo: { useTeamId: state.team } };
      case "presetteam_saveteam":
        if (payload?.teamId !== 1 || state.restoring)
          state.team = Number(payload?.teamId);
        break;
      case "evotower_getinfo":
        return { evoTower: structuredClone(counters) };
      case "evotower_readyfight":
        if (++state.ready === 2 && state.prepareError) {
          state.onDenied();
          throw state.prepareError;
        }
        return { battleData: { id: state.ready } };
      case "evotower_fight":
        if (state.battleError) throw new GameFailure(denied, true);
        state.fights++;
        counters.towerId++;
        counters.energy--;
        break;
      case "mergebox_getinfo":
        return { mergeBox: { freeEnergy: state.free } };
      case "mergebox_claimfreeenergy":
        assert.equal(state.team, 1);
        state.free--;
        break;
      case "evotower_claimtask":
        counters.taskClaimMap["261228"] = { 1: 1 };
        break;
      default:
        assert.fail(command);
    }
    return {};
  };
  const run = () =>
    daily(
      f.db,
      f.role.id,
      () => settings,
      send,
      (msg) => logs.push(msg),
      undefined,
      undefined,
      undefined,
      async (ms) => {
        waits.push(ms);
        t.mock.timers.tick(ms);
        state.onWait();
      },
    );
  return { state, run, settings, calls, waits, logs, counters };
}

test("tower separates consecutive preparations and never claims yesterday's progress", async (t) => {
  const f = setup(t);
  f.state.prepareError = undefined;
  assert.equal(await f.run(), undefined);
  assert.deepEqual(f.waits, [1200]);
  assert.equal(f.state.fights, 2);
  assert.ok(!f.calls.includes("evotower_claimtask"));
  assert.equal(f.state.team, 1);
});

test("a refused second tower preparation preserves the confirmed fight, restores and continues independent work", async (t) => {
  const f = setup(t);
  assert.match((await f.run()) ?? "", /部分失败.*7800008/);
  assert.deepEqual(
    [f.state.ready, f.state.fights, f.state.team, f.state.free],
    [2, 1, 1, 0],
  );
  assert.ok(f.logs.some((line) => /爬塔.*已回读确认 1 次.*7800008/.test(line)));
  assert.ok(!f.logs.some((line) => /本次操作结果未确认/.test(line)));
});

test("tower rechecks the switch and current counters after pacing", async (t) => {
  for (const reason of ["disabled", "progress", "day", "team"])
    await t.test(reason, async (child) => {
      const f = setup(child);
      f.state.onWait = () => {
        if (reason === "day") child.mock.timers.tick(86400000);
        else if (reason === "disabled")
          f.settings["dungeon.weirdTowerClimb"] = false;
        else if (reason === "team") f.state.team = 3;
        else f.counters.energy = 0;
      };
      await f.run();
      assert.equal(f.state.ready, 1);
      assert.equal(f.state.team, 1);
    });
});

test("tower never proceeds after uncertain progress, other refusals or a failed restoration", async (t) => {
  for (const reason of ["timeout", "other", "fight", "changed", "restore"])
    await t.test(reason, async (child) => {
      const f = setup(child);
      if (reason === "timeout")
        f.state.prepareError = new GameFailure("指令超时");
      if (reason === "other")
        f.state.prepareError = new GameFailure(
          "游戏服务拒绝请求（错误码 123）",
          true,
        );
      if (reason === "fight") f.state.battleError = true;
      if (reason === "changed")
        f.state.onDenied = () => {
          f.counters.energy--;
        };
      if (reason === "restore") f.state.restoring = false;
      await assert.rejects(f.run());
      assert.equal(f.state.free, 1);
      assert.ok(!f.calls.includes("mergebox_getinfo"));
      assert.equal(f.state.ready, reason === "fight" ? 1 : 2);
    });
});
