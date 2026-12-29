import test from "node:test";
import assert from "node:assert/strict";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { commands } from "@xyzw/protocol";
import type { Send } from "../modules/game/actions.js";
import {
  GOLD_TOUCH_PACE_MS,
  GOLD_TOUCH_RETRY_DELAYS_MS,
  runDailyArena,
  runFishPointExchange,
  runFreeGacha,
  runLegacy,
  runMatch,
  runProgress,
  towerClub,
} from "./progress.js";
import { GameFailure } from "./gameFailure.js";
import { runGenie } from "./genie.js";
import { runSkin } from "./skin.js";
import { runStay, stayKeys } from "./stay.js";

test("skin tower skips reserved attempts and restores the preset after a loss", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T11:00:00+08:00"),
  });
  const v = RoleSettingValuesSchema.parse({
    "event.skinEnable": true,
    "event.skinUseItems": true,
    "event.skinKeepTimes": "1",
    "event.skinFormation": "2",
  });
  const towerData = {
    actId: 2612111,
    todayUseTickCnt: 10,
    useTickCnt: 48,
    levelRewardMap: {},
    towerData: { 4: { fighting: false } },
  };
  let team = 1,
    attempts = 0;
  const send = checked(async (cmd, p) => {
    if (cmd === "towers_getinfo") return { towerData };
    if (cmd === "presetteam_getinfo")
      return { presetTeamInfo: { useTeamId: team } };
    if (cmd === "presetteam_saveteam") {
      team = Number(p?.teamId);
      return {};
    }
    assert.equal(team, 2);
    assert.equal(p?.towerType, 4);
    if (cmd === "towers_start") {
      attempts++;
      towerData.todayUseTickCnt++;
      towerData.towerData[4].fighting = true;
      return {};
    }
    assert.equal(cmd, "towers_fight");
    return { battleData: { result: { accept: { ext: { curHP: 10 } } } } };
  });
  await runSkin(
    send,
    () => v,
    () => true,
  );
  assert.equal(attempts, 0);
  v["event.skinKeepTimes"] = "0";
  await runSkin(
    send,
    () => v,
    () => true,
  );
  assert.deepEqual([attempts, team], [1, 1]);
});

test("seven-day and stay rewards require server progress and sufficient knowledge coins", async () => {
  const v = RoleSettingValuesSchema.parse(
    Object.fromEntries(stayKeys.map((k) => [k, true])),
  );
  const dailyTime = stamp();
  const role = {
    dailyTask: { dailyTime },
    sevenReward: { 1: dailyTime - 86400, 2: 0 },
    hangUp: { activeOrder: 3, lastClaimedOrder: 1, stayId: 1 },
    items: { 1024: 2, 101: 7, 107: 40 },
    heroes: { 101: { star: 0 }, 107: { star: 5 } },
    levelId: 21,
  };
  const calls: string[] = [];
  const send = checked(async (cmd, p) => {
    if (cmd === "role_getroleinfo") return { role };
    calls.push(cmd);
    if (cmd === "hero_heroupgradestar") {
      assert.equal(p?.heroId, 107);
      role.heroes[107].star++;
      role.items[107] -= 40;
    }
    if (cmd === "system_sevenreward") {
      assert.equal(p?.day, 2);
      role.sevenReward[2] = dailyTime;
    }
    if (cmd === "system_claimhanguporder") role.hangUp.lastClaimedOrder = 3;
    if (cmd === "system_hangupupgrade") {
      role.hangUp.stayId++;
      role.items[1024]--;
    }
    return {};
  });
  for (let i = 0; i < 2; i++)
    for (const key of stayKeys)
      await runStay(
        send,
        () => v,
        dailyTime,
        key,
        () => true,
      );
  assert.deepEqual(calls, [
    "hero_heroupgradestar",
    "system_sevenreward",
    "system_claimhanguporder",
    "system_hangupupgrade",
  ]);
});

const stamp = () => Math.floor(Date.now() / 1000);
function checked(mock: Send): Send {
  return async (cmd, payload) => {
    commands[cmd].payload.parse(payload ?? {});
    return mock(cmd, payload);
  };
}
test("daily progress requires current, increasing counts and stops on opt-out", async () => {
  const v = RoleSettingValuesSchema.parse({
    "daily.claimHangup5": true,
    "daily.goldTouch": true,
  });
  const dailyTime = stamp(),
    complete: Record<number, number> = { 5: 4, 6: 1 };
  let lastTime = dailyTime - 10,
    claims = 0,
    gold = 0;
  const send = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return {
        role: { dailyTask: { dailyTime, complete }, hangUp: { lastTime } },
      };
    if (cmd === "system_claimhangupreward") {
      claims++;
      lastTime = dailyTime;
      complete[5] = -1;
    } else if (cmd === "system_buygold") {
      gold++;
      complete[6] = 2;
      v["daily.goldTouch"] = false;
    } else assert.fail(cmd);
    return {};
  });
  for (const key of ["daily.claimHangup5", "daily.goldTouch"] as const)
    await runProgress(
      send,
      () => v,
      key,
      dailyTime,
      () => true,
    );
  assert.deepEqual([claims, gold], [1, 1]);
  v["daily.goldTouch"] = true;
  await assert.rejects(
    runProgress(
      send,
      () => v,
      "daily.goldTouch",
      dailyTime,
      () => true,
    ),
    /not confirmed/,
  );
  delete complete[6];
  v["daily.goldTouch"] = true;
  let unconfirmedGold = false;
  const resetSend = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return {
        role: { dailyTask: { dailyTime, complete }, hangUp: { lastTime } },
      };
    if (cmd === "system_buygold") {
      gold++;
      if (!unconfirmedGold) complete[6] = (complete[6] ?? 0) + 1;
      return {};
    }
    assert.fail(cmd);
  });
  await runProgress(
    resetSend,
    () => v,
    "daily.goldTouch",
    dailyTime,
    () => true,
    async () => {},
  );
  assert.equal(gold, 5);
  delete complete[6];
  unconfirmedGold = true;
  await assert.rejects(
    runProgress(
      resetSend,
      () => v,
      "daily.goldTouch",
      dailyTime,
      () => true,
      async () => {},
    ),
    /not confirmed/,
  );
  assert.equal(gold, 6);
});

test("genie honors slots and counters, stops on defeat and confirms weekly sweep", async () => {
  const v = RoleSettingValuesSchema.parse({
    "dungeon.lampEnable": true,
    "dungeon.lampAuto": true,
    "dungeon.lampSlot": "2",
    "dungeon.lampFaction": "wu",
    "dungeon.deepSeaAuto": true,
    "dungeon.deepSeaSweep": true,
    "dungeon.lampSweepPaid": true,
  });
  const dailyTime = stamp(),
    statisticsTime: Record<string, number> = {
      "genie:daily:free:3": dailyTime,
    };
  const role = {
    dailyTask: { dailyTime },
    genie: { 3: 1, 5: 2 },
    genieBattleNum: 2,
    pearlGenieBattleNum: 9,
    lordWeaponId: 0,
    items: { 1021: 2 },
    statisticsTime,
  };
  const calls: number[] = [];
  const send = checked(async (cmd, p) => {
    if (cmd === "role_getroleinfo") return { role };
    if (cmd === "presetteam_getinfo")
      return {
        presetTeamInfo: {
          useTeamId: 1,
          presetTeamInfo: {
            1: { teamInfo: { 0: 107 } },
            2: { unlocked: true, teamInfo: { 0: 205 } },
          },
        },
      };
    calls.push(Number(p?.genieId));
    if (cmd === "fight_startgenie") {
      assert.deepEqual(p?.battleTeam, { 0: p?.genieId === 3 ? 205 : 107 });
      if (p?.genieId === 3) role.genieBattleNum++;
      else {
        role.pearlGenieBattleNum++;
        role.genie[5]++;
      }
    } else if (cmd === "genie_sweep") {
      if (p?.genieId === 3) role.items[1021]--;
      else statisticsTime["genie:daily:free:5"] = dailyTime;
    } else assert.fail(cmd);
    return {};
  });
  await runGenie(
    send,
    () => v,
    dailyTime,
    () => true,
  );
  v["dungeon.lampEnable"] = false;
  await runGenie(
    send,
    () => v,
    dailyTime,
    () => true,
  );
  assert.deepEqual(calls, [3, 5, 3, 5]);
});

test("book and claim only the same room, including negative claimed IDs", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T10:00:00+08:00"),
  });
  const v = RoleSettingValuesSchema.parse({ "event.reserveMatchGold": true });
  const dailyTime = stamp(),
    startTime = dailyTime + 10;
  let room = 0;
  const actions: string[] = [];
  const send = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          dailyTask: { dailyTime },
          statistics: { "pk:appoint:room:id": room },
        },
      };
    if (cmd === "pkroom_getfightroominfo")
      return { roomInfo: { roomId: "42", startTime } };
    actions.push(cmd);
    room = cmd === "pkroom_appoint" ? 42 : -42;
    return {};
  });
  for (let i = 0; i < 4; i++) {
    await runMatch(
      send,
      () => v,
      dailyTime,
      () => true,
    );
    t.mock.timers.tick(5000);
  }
  assert.deepEqual(actions, ["pkroom_appoint", "pkroom_appointreward"]);

  const notes: string[] = [];
  for (const inactive of [
    {},
    { roomInfo: null },
    { roomInfo: {} },
    { roomId: 0, startTime: 0 },
  ]) {
    await runMatch(
      checked(async (cmd) => {
        assert.equal(cmd, "pkroom_getfightroominfo");
        return inactive;
      }),
      () => v,
      dailyTime,
      () => true,
      (text) => notes.push(text),
    );
  }
  assert.equal(notes.length, 4);
  await assert.rejects(() =>
    runMatch(
      checked(async () => ({ roomId: 42 })),
      () => v,
      dailyTime,
      () => true,
    ),
  );
});

test("legacy and tower reward thresholds exclude claimed and incomplete tasks", async () => {
  const v = RoleSettingValuesSchema.parse({
    "daily.gongfaRaiseCap": true,
    "daily.claimGongfa": true,
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerClubReward": true,
  });
  const roleLegacy = {
    hangUpBeginTime: stamp() - 100,
    giftTask: { 1: 1, 2: 1, 5: 9 },
    giftTaskClaim: { 1: 1, 2: 0 },
  };
  const evoTower = {
    legionTaskMap: { 4: 5, 5: 9, 9: 5 },
    legionTaskClaimMap: { 4: true, 9: false },
  };
  const calls: string[] = [];
  const send = checked(async (cmd, p) => {
    if (cmd === "legacy_getinfo") return { roleLegacy };
    if (cmd === "evotower_getinfo") return { evoTower };
    calls.push(cmd);
    if (cmd === "legacy_claimgifttask") {
      assert.equal(p?.id, 2);
      roleLegacy.giftTaskClaim[2]++;
    }
    if (cmd === "legacy_claimhangup") roleLegacy.hangUpBeginTime = 0;
    if (cmd === "evotower_claimlegiontask") {
      assert.equal(p?.taskId, 9);
      evoTower.legionTaskClaimMap[9] = true;
    }
    return {};
  });
  for (let i = 0; i < 2; i++) {
    await runLegacy(
      send,
      () => v,
      "daily.claimGongfa",
      () => true,
    );
    await runLegacy(
      send,
      () => v,
      "daily.gongfaRaiseCap",
      () => true,
    );
    await towerClub(
      send,
      () => v,
      () => true,
    );
  }
  assert.deepEqual(calls, [
    "legacy_claimhangup",
    "legacy_claimgifttask",
    "evotower_claimlegiontask",
  ]);
});

test("skin reserves include the new maximum and respect both daily and event caps", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T11:00:00+08:00"),
  });
  const v = RoleSettingValuesSchema.parse({
    "event.skinEnable": true,
    "event.skinUseItems": true,
    "event.skinKeepTimes": "10",
    "event.skinFormation": "1",
  });
  const state: {
    actId: number;
    todayUseTickCnt: number;
    useTickCnt: number;
    levelRewardMap: Record<string, number> | null;
    towerData: { 4: { fighting: boolean } };
  } = {
    actId: 2612111,
    todayUseTickCnt: 1,
    useTickCnt: 5,
    levelRewardMap: null,
    towerData: { 4: { fighting: false } },
  };
  const calls: string[] = [];
  const run = () =>
    runSkin(
      checked(async (cmd) => {
        if (cmd === "towers_getinfo") return { towerData: state };
        calls.push(cmd);
        if (cmd === "presetteam_getinfo")
          return { presetTeamInfo: { useTeamId: 1 } };
        if (cmd === "towers_start") {
          state.todayUseTickCnt++;
          state.towerData[4].fighting = true;
          return {};
        }
        assert.equal(cmd, "towers_fight");
        return { battleData: { result: { accept: { ext: { curHP: 1 } } } } };
      }),
      () => v,
      () => true,
    );
  await run();
  state.todayUseTickCnt = 0;
  await run();
  state.todayUseTickCnt = 1;
  state.useTickCnt = 56;
  v["event.skinKeepTimes"] = "4";
  await run();
  state.useTickCnt = 55;
  v["event.skinUseItems"] = false;
  await run();
  assert.deepEqual(calls, []);
  v["event.skinUseItems"] = true;
  await run();
  assert.deepEqual(calls, [
    "presetteam_getinfo",
    "towers_start",
    "towers_fight",
  ]);
});

test("genie and deep sea use confirmed fifth and sixth presets, never unverified or locked copies", async () => {
  const settings = RoleSettingValuesSchema.parse({
    "dungeon.lampEnable": true,
    "dungeon.lampAuto": true,
    "dungeon.deepSeaAuto": true,
  });
  const dailyTime = stamp();
  const used: number[] = [];
  const role = {
    dailyTask: { dailyTime },
    genie: { 1: 1, 5: 0 },
    genieBattleNum: 0,
    pearlGenieBattleNum: 0,
    lordWeaponId: 9,
  };
  let state: "missing" | "locked" | "open" = "missing";
  const send = checked(async (cmd, p) => {
    if (cmd === "role_getroleinfo") return { role };
    if (cmd === "presetteam_getinfo") {
      const entry = (id: number) => ({
        teamInfo: { 0: id },
        ...(state === "missing" ? {} : { unlocked: state === "open" }),
      });
      return {
        presetTeamInfo: {
          useTeamId: 1,
          presetTeamInfo: { 1: entry(101), 5: entry(105), 6: entry(106) },
        },
      };
    }
    assert.equal(cmd, "fight_startgenie");
    const sea = p?.genieId === 5;
    assert.deepEqual(p?.battleTeam, { 0: sea ? 106 : 105 });
    used.push(Number(p?.genieId));
    if (sea) role.pearlGenieBattleNum++;
    else role.genieBattleNum++;
    return {};
  });
  const run = () =>
    runGenie(
      send,
      () => settings,
      dailyTime,
      () => true,
      () => ({ "dungeon.lampSlot": "5", "dungeon.deepSeaSlot": "6" }),
    );
  await run();
  state = "locked";
  await run();
  assert.equal(used.length, 0);
  state = "open";
  await run();
  assert.deepEqual(used, [1, 5]);
  settings["dungeon.lampEnable"] = false;
  await run();
  assert.deepEqual(used, [1, 5]);
});

test("legacy claim supports 13-digit millisecond hangUpBeginTime", async () => {
  const v = RoleSettingValuesSchema.parse({ "daily.claimGongfa": true });
  const roleLegacy = { hangUpBeginTime: Date.now() - 120_000 };
  let claimed = 0;
  const send = checked(async (cmd) => {
    if (cmd === "legacy_getinfo") return { roleLegacy };
    if (cmd === "legacy_claimhangup") {
      claimed++;
      roleLegacy.hangUpBeginTime = Date.now();
      return {};
    }
    assert.fail(cmd);
  });
  await runLegacy(
    send,
    () => v,
    "daily.claimGongfa",
    () => true,
  );
  assert.equal(claimed, 1);
});

test("goldTouch paces consecutive calls and backs off on 200400 after verifying count", async () => {
  const v = RoleSettingValuesSchema.parse({ "daily.goldTouch": true });
  const dailyTime = stamp();
  let count = 0;
  let attempts = 0;
  const waits: number[] = [];
  const send = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return { role: { dailyTask: { dailyTime, complete: { 6: count } } } };
    if (cmd === "system_buygold") {
      attempts++;
      if (attempts === 2)
        throw new GameFailure("游戏服务拒绝请求（操作太快，请稍后再试）", true);
      count++;
      return {};
    }
    assert.fail(cmd);
  });
  await runProgress(
    send,
    () => v,
    "daily.goldTouch",
    dailyTime,
    () => true,
    async (ms) => {
      waits.push(ms);
    },
  );
  assert.equal(count, 3);
  assert.equal(attempts, 4);
  assert.deepEqual(waits, [
    GOLD_TOUCH_PACE_MS,
    GOLD_TOUCH_RETRY_DELAYS_MS[0],
    GOLD_TOUCH_PACE_MS,
  ]);
});

test("skin respects weekly 60-ticket cap, daily open window, and isolates 7900021 rejection", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T07:30:00+08:00"),
  });
  const v = RoleSettingValuesSchema.parse({
    "event.skinEnable": true,
    "event.skinUseItems": false,
    "event.skinKeepTimes": "0",
    "event.skinFormation": "1",
  });
  const logs: string[] = [];
  let starts = 0;
  const defs = async () => ({
    COMMIT_ID: "v1",
    ConstantConf: {
      actMultiTowerDailyStartTime: 8,
      actMultiTowerDailyEndTime: 22,
    },
  });
  const towerData = {
    actId: 2612111,
    todayUseTickCnt: 0,
    useTickCnt: 60,
    levelRewardMap: {},
    towerData: { 4: { fighting: false } },
  };
  const send = checked(async (cmd) => {
    if (cmd === "system_getdatabundlever") return { dataBundleVer: "v1" };
    if (cmd === "towers_getinfo") return { towerData };
    if (cmd === "presetteam_getinfo") return { presetTeamInfo: { useTeamId: 1 } };
    if (cmd === "towers_start") {
      starts++;
      throw new GameFailure("游戏服务拒绝请求（换皮闯关当前不可开启（错误码 7900021））", true);
    }
    assert.fail(cmd);
  });
  // Before daily window (07:30 < 08:00): skipped before towers_getinfo
  await runSkin(send, () => v, () => true, defs, (m) => logs.push(m));
  assert.equal(starts, 0);
  assert.match(logs[0] ?? "", /不在每日开放时段/);
  // Inside daily window (10:00), but useTickCnt=60 even with todayUseTickCnt=0: skipped
  t.mock.timers.setTime(Date.parse("2026-12-14T10:00:00+08:00"));
  await runSkin(send, () => v, () => true, defs, (m) => logs.push(m));
  assert.equal(starts, 0);
  // Inside daily window with remaining tickets, 7900021 rejection isolated after readback
  towerData.useTickCnt = 10;
  await runSkin(send, () => v, () => true, defs, (m) => logs.push(m));
  assert.equal(starts, 1);
  assert.match(logs.at(-1) ?? "", /7900021/);
});

test("fishPointExchange checks artifact:point >= 20 and isolates 400180", async () => {
  const v = RoleSettingValuesSchema.parse({ "living.fishPointExchange": true });
  let points = 15;
  let exchanges = 0;
  let reject400180 = false;
  const logs: string[] = [];
  const send = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return { role: { statistics: { "artifact:point": points } } };
    if (cmd === "artifact_exchange") {
      exchanges++;
      if (reject400180)
        throw new GameFailure("游戏服务拒绝请求（钓鱼积分不足，暂无法兑换（错误码 400180））", true);
      return {};
    }
    assert.fail(cmd);
  });
  assert.equal(
    await runFishPointExchange(send, () => v, () => true, (m) => logs.push(m)),
    "skipped",
  );
  assert.equal(exchanges, 0);
  points = 20;
  reject400180 = true;
  assert.equal(
    await runFishPointExchange(send, () => v, () => true, (m) => logs.push(m)),
    "skipped",
  );
  assert.equal(exchanges, 1);
  reject400180 = false;
  assert.equal(
    await runFishPointExchange(send, () => v, () => true, (m) => logs.push(m)),
    "done",
  );
  assert.equal(exchanges, 2);
});

test("free gacha supports wrapped GachaConstant, statisticsTime confirmation and clear weekday skip logs", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T11:00:00+08:00"), // Monday (weekday=1)
  });
  const v = RoleSettingValuesSchema.parse({ "event.gachaWorkshop": true });
  const dailyTime = stamp();
  const logs: string[] = [];
  let drawn = 0;
  const role: {
    dailyTask: { dailyTime: number; complete: Record<string, number> };
    statistics: Record<string, number>;
    statisticsTime: Record<string, number>;
  } = {
    dailyTask: { dailyTime, complete: {} },
    statistics: { "gacha:free": 0 },
    statisticsTime: {},
  };
  const send = checked(async (cmd) => {
    if (cmd === "system_getdatabundlever") return { dataBundleVer: "v1" };
    if (cmd === "role_getroleinfo") return { role };
    if (cmd === "gacha_drawreward") {
      drawn++;
      role.statistics["gacha:free"] = 1;
      role.statisticsTime["gacha:free"] = Math.floor(Date.now() / 1000);
      return {};
    }
    assert.fail(cmd);
  });
  // Non-open weekday logs explicit reason
  assert.equal(
    await runFreeGacha(
      send,
      () => v,
      dailyTime,
      1,
      () => true,
      (m) => logs.push(m),
      async () => ({ COMMIT_ID: "v1", GachaConstant: { gachaFreeDay: [2, 4, 6], gachaFreeNum: 1 } }),
    ),
    "skipped",
  );
  assert.match(logs[0] ?? "", /非免费扭蛋开放日/);
  // Wrapped table + statisticsTime confirmation succeeds
  assert.equal(
    await runFreeGacha(
      send,
      () => v,
      dailyTime,
      1,
      () => true,
      (m) => logs.push(m),
      async () => ({ COMMIT_ID: "v1", GachaConstant: { 1: { gachaFreeDay: [1], gachaFreeNum: 1 } } }),
    ),
    "done",
  );
  assert.equal(drawn, 1);
});

test("daily arena skips cleanly on null target list, 4100020 or null areaArena", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T11:00:00+08:00"),
  });
  const v = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "daily.arenaFormation": "1",
  });
  const logs: string[] = [];
  const baseSend = (overrides: Record<string, () => unknown>) =>
    checked(async (cmd) => {
      if (cmd in overrides) return overrides[cmd]!();
      if (cmd === "presetteam_getinfo") return { presetTeamInfo: { useTeamId: 1 } };
      if (cmd === "role_getroleinfo")
        return { role: { diamond: 0, gold: 0, levelId: 500, items: { 1007: 5 }, statistics: {}, statisticsTime: {} } };
      if (cmd === "fight_startlevel") return { version: 7 };
      if (cmd === "arena_startarea") return { areaArena: { phase: 1 } };
      if (cmd === "arena_getareatarget") return { list: null };
      assert.fail(cmd);
    });
  assert.equal(
    await runDailyArena(baseSend({}), () => v, "1", "2026/12/28", (m) => logs.push(m)),
    "skipped",
  );
  assert.equal(
    await runDailyArena(
      baseSend({
        arena_getareatarget: () => {
          throw new GameFailure("游戏服务拒绝请求（当前暂无可匹配的竞技场对手）", true);
        },
      }),
      () => v,
      "1",
      "2026/12/28",
      (m) => logs.push(m),
    ),
    "skipped",
  );
  assert.equal(
    await runDailyArena(
      baseSend({ arena_startarea: () => ({ areaArena: null }) }),
      () => v,
      "1",
      "2026/12/28",
      (m) => logs.push(m),
    ),
    "skipped",
  );
  // Real live Arena_StartAreaResp with phaseInfo and weekRank=0 authorizes the free fights.
  const nowSec = Math.floor(Date.parse("2026-12-28T11:00:00+08:00") / 1000);
  let fought = 0;
  let tickets = 5;
  assert.equal(
    await runDailyArena(
      checked(async (cmd) => {
        if (cmd === "presetteam_getinfo")
          return { presetTeamInfo: { useTeamId: 1 } };
        if (cmd === "role_getroleinfo")
          return {
            role: {
              diamond: 0,
              gold: 0,
              levelId: 500,
              items: { 1007: tickets },
              statistics: fought > 0 ? { "area:arena:last": fought } : {},
              statisticsTime: fought > 0 ? { "area:arena:last": nowSec } : {},
            },
          };
        if (cmd === "fight_startlevel") return { version: 7 };
        if (cmd === "arena_startarea")
          return {
            areaArena: {
              roleId: 440462810,
              level: 2,
              phaseInfo: {
                "261221": {
                  phase: "261221",
                  seasonIdx: 2,
                  areaId: 37,
                  weekRank: 0,
                  groupId: 89,
                  level: 2,
                  score: 1000.3201743129,
                  createTime: 1798256871,
                },
              },
            },
          };
        if (cmd === "arena_getareatarget") return { roleList: [{ roleId: 88 }] };
        if (cmd === "fight_startareaarena") {
          fought++;
          return { battleId: 900 + fought, targetId: 88 };
        }
        assert.fail(cmd);
      }),
      () => v,
      "1",
      "2026/12/28",
      (m) => logs.push(m),
      async () => {},
    ),
    "done",
  );
  assert.equal(fought, 3);
  assert.equal(tickets, 5);
});

test("fishPointExchange tolerates unrelated non-int stats and free gacha tolerates slight server clock skew", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-29T11:00:00+08:00"), // Tuesday (weekday=2)
  });
  const fishSettings = RoleSettingValuesSchema.parse({
    "living.fishPointExchange": true,
  });
  let exchanged = 0;
  const fishRes = await runFishPointExchange(
    checked(async (cmd) => {
      if (cmd === "role_getroleinfo")
        return {
          role: {
            statistics: {
              "artifact:point": "25",
              "unrelated:float": 1.5,
            },
          },
        };
      if (cmd === "artifact_exchange") {
        exchanged++;
        return {};
      }
      assert.fail(cmd);
    }),
    () => fishSettings,
    () => true,
    () => {},
  );
  assert.equal(fishRes, "done");
  assert.equal(exchanged, 1);

  const gachaSettings = RoleSettingValuesSchema.parse({
    "event.gachaWorkshop": true,
  });
  const dailyTime = stamp();
  const role: {
    dailyTask: { dailyTime: number; complete: Record<string, number> };
    statistics: Record<string, number>;
    statisticsTime: Record<string, number>;
  } = {
    dailyTask: { dailyTime, complete: {} },
    statistics: { "gacha:free": 0 },
    statisticsTime: {},
  };
  const gachaRes = await runFreeGacha(
    checked(async (cmd) => {
      if (cmd === "system_getdatabundlever") return { dataBundleVer: "v1" };
      if (cmd === "role_getroleinfo") return { role };
      if (cmd === "gacha_drawreward") {
        role.statistics["gacha:free"] = 1;
        // Simulate game server clock 5s ahead of local host
        role.statisticsTime["gacha:free"] = Math.floor(Date.now() / 1000) + 5;
        return {};
      }
      assert.fail(cmd);
    }),
    () => gachaSettings,
    dailyTime,
    2,
    () => true,
    () => {},
    async () => ({
      COMMIT_ID: "v1",
      GachaConstant: { gachaFreeDay: [2, 4, 6], gachaFreeNum: 1 },
    }),
  );
  assert.equal(gachaRes, "done");
});

test("daily arena confirms free battles via area:arena:last without deducting arena tickets", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T13:15:00+08:00"),
  });
  const v = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "daily.arenaFormation": "1",
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const yesterdaySec = nowSec - 86400;
  const makeSend = (
    initialTickets: number,
    initialStats: Record<string, number>,
    initialTimes: Record<string, number>,
  ) => {
    let tickets = initialTickets;
    const statistics = { ...initialStats };
    const statisticsTime = { ...initialTimes };
    let fought = 0;
    const send = checked(async (cmd) => {
      if (cmd === "presetteam_getinfo")
        return { presetTeamInfo: { useTeamId: 1 } };
      if (cmd === "role_getroleinfo")
        return {
          role: {
            diamond: 0,
            gold: 0,
            levelId: 500,
            items: { 1007: tickets },
            statistics: { ...statistics },
            statisticsTime: { ...statisticsTime },
          },
        };
      if (cmd === "fight_startlevel") return { version: 7 };
      if (cmd === "arena_startarea")
        return {
          areaArena: {
            roleId: 440462810,
            level: 2,
            phaseInfo: {
              "261228": {
                phase: "261228",
                seasonIdx: 2,
                areaId: 37,
                weekRank: 0,
                groupId: 89,
                score: 1000,
                createTime: nowSec,
              },
            },
          },
        };
      if (cmd === "arena_getareatarget") return { roleList: [{ roleId: 88 }] };
      if (cmd === "fight_startareaarena") {
        fought++;
        const usedToday =
          statisticsTime["area:arena:last"] &&
          statisticsTime["area:arena:last"] >= nowSec - 43200
            ? (statistics["area:arena:last"] ?? 0)
            : 0;
        if (usedToday < 3) {
          statistics["area:arena:last"] = usedToday + 1;
          statisticsTime["area:arena:last"] = nowSec;
        } else {
          tickets--;
        }
        return { battleId: 900 + fought, targetId: 88 };
      }
      assert.fail(cmd);
    });
    return { send, getTickets: () => tickets, getFought: () => fought };
  };

  // Case A: Yesterday had 3 used -> today has 3 free battles remaining, ticket count stays 5
  const prevDay = makeSend(
    5,
    { "area:arena:last": 3 },
    { "area:arena:last": yesterdaySec },
  );
  const prevWaits: number[] = [];
  assert.equal(
    await runDailyArena(
      prevDay.send,
      () => v,
      "1",
      "2026/12/28",
      () => {},
      async (ms) => {
        prevWaits.push(ms);
      },
    ),
    "done",
  );
  assert.equal(prevDay.getFought(), 3);
  assert.equal(prevDay.getTickets(), 5);
  assert.equal(prevWaits.length, 2);

  // Case B: First-ever arena battle (area:arena:last absent before fight, appears as 1 -> 2 -> 3)
  const firstEver = makeSend(5, {}, {});
  assert.equal(
    await runDailyArena(firstEver.send, () => v, "1", "2026/12/28", () => {}, async () => {}),
    "done",
  );
  assert.equal(firstEver.getFought(), 3);
  assert.equal(firstEver.getTickets(), 5);

  // Case C: 0 tickets in bag, 2 free battles left today -> fights remaining 2 for free
  const zeroTickets = makeSend(
    0,
    { "area:arena:last": 1 },
    { "area:arena:last": nowSec - 60 },
  );
  assert.equal(
    await runDailyArena(zeroTickets.send, () => v, "1", "2026/12/28", () => {}, async () => {}),
    "done",
  );
  assert.equal(zeroTickets.getFought(), 2);
  assert.equal(zeroTickets.getTickets(), 0);

  // Case D: 3 free battles already used today -> skips without fighting or spending tickets
  const exhausted = makeSend(
    5,
    { "area:arena:last": 3 },
    { "area:arena:last": nowSec - 60 },
  );
  assert.equal(
    await runDailyArena(exhausted.send, () => v, "1", "2026/12/28", () => {}, async () => {}),
    "skipped",
  );
  assert.equal(exhausted.getFought(), 0);
  assert.equal(exhausted.getTickets(), 5);
});
