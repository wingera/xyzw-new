import test from "node:test";
import assert from "node:assert/strict";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { commands } from "@xyzw/protocol";
import type { Send } from "../modules/game/actions.js";
import { runLegacy, runMatch, runProgress, towerClub } from "./progress.js";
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
