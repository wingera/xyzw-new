import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type DailyExtras } from "@xyzw/contracts";
import { automationFixture, mapById, reward } from "../../test/automation.js";
import { previewExtras, runExtras } from "./extras.js";

function setup(t: TestContext, at?: string) {
  const f = automationFixture(t, at);
  const sec = Math.floor(Date.now() / 1000),
    start = 1667167200,
    round = Math.floor((sec - start) / 2419200) + 1;
  const pass = {
    purchased: false,
    rewardClaimed: { 1: 1 } as Record<number, number>,
    phaseTh: round,
    phaseEndTime: start + round * 2419200,
  };
  f.rules.BattlePassBaseConf = {
    1: {
      id: 1,
      battlePassType: 2,
      itemId: 4203,
      start,
      end: 1924876800,
      periodType: 6,
      parameters: [4000, 2419200, 3, 3],
    },
  };
  f.rules.ConstantConf = { NewServerBattlePassActivationTime: 1749420000 };
  f.rules.BattlePassConf = mapById(
    [1, 2, 3].map((id) => ({
      id,
      actId: 1,
      level: id,
      exp: 40 * id,
      loopId: [1, 99],
      newFreeReward: [reward(1001, 1)],
      newPayRewardV2: [reward(1001, 2)],
    })),
  );
  const helpFriend: Array<{ slot: number; helpTime: number }> = [];
  const hang = { lastTime: sec - 1, hangUpTime: 7200, helpFriend };
  Object.assign(f.actor, { hangUp: hang });
  f.actor.items[1007] = 3;
  f.actor.items[4203] = 80;
  const activity = {
    warOrderActivityInfo: { 1: pass },
    myMonthInfo: { 2: { num: 32 } },
    myArenaInfo: { num: 115 },
  };
  f.handlers.activity_get = () => ({ activity });
  f.handlers.activity_recyclewarorderrewardclaim = () => {
    pass.rewardClaimed[1] = pass.purchased ? 2 : 1;
    pass.rewardClaimed[2] = pass.purchased ? 2 : 1;
  };
  f.handlers.system_mysharecallback = () => {
    helpFriend.push({ slot: helpFriend.length, helpTime: 3600 });
    hang.hangUpTime += 3600;
  };
  f.handlers.fight_startlevel = () => ({ version: 7 });
  f.handlers.arena_startarea = () => ({ areaArena: { phase: 1 } });
  f.handlers.arena_getareatarget = () => ({ rankList: [{ roleId: 101 }] });
  f.handlers.fight_startareaarena = () => {
    f.actor.items[1007]!--;
    return { battleId: ++activity.myArenaInfo.num };
  };
  const run = () =>
    runExtras(
      f.db,
      f.role,
      f.send,
      async () => f.rules,
      (text) => f.logs.push(text),
    );
  const preview = (options: DailyExtras) =>
    previewExtras(f.db, f.role, f.send, async () => f.rules, options);
  return { ...f, run, preview, pass, hang, activity };
}
test("extras require user opt-in, preview is read-only and hangup extends 4 times per session", async (t) => {
  const f = setup(t);
  const options = {
    "daily.arenaPass": true,
    "daily.hangupExtend": { maxPerDay: 2 },
    "daily.monthlyArena": { monthlyTarget: 240, maxPerDay: 8 },
  } as const;
  await f.run();
  assert.equal(f.reads.length, 0);
  const quote = await f.preview(options);
  assert.ok(quote.items.every((r) => r.status === "ready"));
  assert.deepEqual(
    quote.items.map((r) => r.planned),
    [1, 4, 2],
  );
  assert.equal(f.actions.length, 0);
  f.approve([], options);
  await f.run();
  await f.run();
  assert.deepEqual(
    f.actions.map((x) => x.command),
    [
      "activity_recyclewarorderrewardclaim",
      "system_mysharecallback",
      "system_mysharecallback",
      "system_mysharecallback",
      "system_mysharecallback",
      "fight_startlevel",
      "arena_startarea",
      "arena_getareatarget",
      "fight_startareaarena",
      "arena_getareatarget",
      "fight_startareaarena",
    ],
  );
  assert.equal(f.actor.items[1007], 1);
  assert.equal(f.activity.myArenaInfo.num, 117);
  assert.equal(f.hang.hangUpTime, 21600);
  const after = await f.preview(options);
  assert.deepEqual(
    after.items.map((i) => [i.key, i.status]),
    [
      ["daily.arenaPass", "attempted"],
      ["daily.hangupExtend", "unavailable"],
      ["daily.monthlyArena", "attempted"],
    ],
  );
  // A fresh hang-up claim resets slots and allows 4 extensions again on the same day.
  f.hang.helpFriend.length = 0;
  f.hang.lastTime = Math.floor(Date.now() / 1000);
  f.hang.hangUpTime = 7200;
  await f.run();
  assert.equal(
    f.actions.filter((x) => x.command === "system_mysharecallback").length,
    8,
  );
  assert.equal(f.hang.hangUpTime, 21600);
});
test("arena pass distinguishes purchased tiers from free, enforces period, and never buys", async (t) => {
  const f = setup(t),
    options = { "daily.arenaPass": true } as const;
  f.approve([], options);
  f.pass.phaseTh--;
  await f.run();
  f.pass.phaseTh++;
  f.pass.phaseEndTime--;
  await f.run();
  f.pass.phaseEndTime++;
  f.pass.rewardClaimed[2] = 1;
  await f.run();
  assert.equal(f.actions.length, 0);
  f.pass.purchased = true;
  assert.equal((await f.preview(options)).items[0]?.planned, 2);
  await f.run();
  assert.deepEqual(f.actions, [
    { command: "activity_recyclewarorderrewardclaim", payload: { actId: 1 } },
  ]);
});
test("a missing pass claim and mismatched monthly ticket change stop with no automatic retry", async (t) => {
  const f = setup(t);
  f.approve([], { "daily.arenaPass": true });
  f.handlers.activity_recyclewarorderrewardclaim = () => {};
  await assert.rejects(f.run(), /not confirmed/);
  await f.run();
  f.approve([], { "daily.monthlyArena": { monthlyTarget: 240, maxPerDay: 5 } });
  f.handlers.fight_startareaarena = () => {
    return { battleId: ++f.activity.myArenaInfo.num };
  };
  await assert.rejects(f.run(), /not confirmed/);
  await f.run();
  assert.equal(
    f.actions.filter((x) => x.command === "fight_startareaarena").length,
    1,
  );
  assert.equal(
    f.actions.filter((x) => x.command === "activity_recyclewarorderrewardclaim")
      .length,
    1,
  );
});
test("the last opponent lookup checks revocation and the 22:00 boundary again", async (t) => {
  const f = setup(t, "2026-12-15T21:59:59+08:00");
  f.approve([], { "daily.monthlyArena": { monthlyTarget: 240, maxPerDay: 5 } });
  f.handlers.arena_getareatarget = () => {
    t.mock.timers.tick(1000);
    return { rankList: [{ roleId: 101 }] };
  };
  await assert.rejects(f.run());
  await f.run();
  assert.ok(!f.actions.some((x) => x.command === "fight_startareaarena"));
});
test("hang-up stops at the first unchanged timer and locks retries only after an unconfirmed session change", async (t) => {
  const f = setup(t);
  f.approve([], { "daily.hangupExtend": { maxPerDay: 4 } });
  f.handlers.system_mysharecallback = () => {};
  await f.run();
  assert.equal(f.actions.length, 1);
  // Confirmed stop does not leave a pending error lock; a subsequent unconfirmed error does.
  f.handlers.system_mysharecallback = () => {
    f.hang.lastTime++;
  };
  await assert.rejects(f.run());
  await f.run();
  assert.equal(f.actions.length, 2);
});
test("changing the hang-up session or revoking while looking up the next opponent halts the job", async (t) => {
  const f = setup(t);
  f.approve([], { "daily.hangupExtend": { maxPerDay: 4 } });
  f.handlers.system_mysharecallback = () => {
    f.hang.lastTime++;
  };
  await assert.rejects(f.run());
  assert.equal(f.actions.length, 1);
  assert.equal((await f.preview({ "daily.hangupExtend": { maxPerDay: 4 } })).items[0]?.status, "attempted");
  f.approve([], { "daily.monthlyArena": { monthlyTarget: 240, maxPerDay: 5 } });
  f.handlers.arena_getareatarget = () => {
    f.approve([]);
    return { rankList: [{ roleId: 101 }] };
  };
  await assert.rejects(f.run());
  assert.ok(!f.actions.some((x) => x.command === "fight_startareaarena"));
});

test("arena pass handles omitted 4203 (0 progress), omitted purchased/rewardClaimed, and surfaces specific missing reason", async (t) => {
  const f = setup(t),
    options = { "daily.arenaPass": true } as const;
  delete f.actor.items[4203];
  delete (f.pass as { purchased?: boolean }).purchased;
  (f.pass as { rewardClaimed?: Record<number, number> | null }).rewardClaimed =
    null;
  const zeroPreview = await f.preview(options);
  assert.equal(zeroPreview.items[0]?.status, "unavailable");
  assert.equal(zeroPreview.items[0]?.reason, "本期没有待领的已达标奖励");

  f.actor.items[4203] = 80;
  f.activity.warOrderActivityInfo = {} as typeof f.activity.warOrderActivityInfo;
  const missingPass = await f.preview(options);
  assert.equal(missingPass.items[0]?.status, "incomplete");
  assert.match(missingPass.items[0]?.reason ?? "", /缺少竞技场通行证进度/);

  f.actor.levelId = 300;
  const lowLevel = await f.preview(options);
  assert.equal(lowLevel.items[0]?.status, "incomplete");
  assert.match(lowLevel.items[0]?.reason ?? "", /401/);
});

test("arena pass accepts live server zeroed phaseTh/phaseEndTime/dailyTime and rejects stale non-zero dailyTime", async (t) => {
  const f = setup(t),
    options = { "daily.arenaPass": true } as const;
  f.pass.phaseTh = 0;
  f.pass.phaseEndTime = 0;

  // Stale non-zero dailyTime from an earlier round is still rejected
  (f.pass as { dailyTime?: number }).dailyTime = 1667167200;
  const stalePreview = await f.preview(options);
  assert.equal(stalePreview.items[0]?.status, "incomplete");
  assert.match(stalePreview.items[0]?.reason ?? "", /记录时间与当前周期未对齐/);

  // Zeroed phaseTh / phaseEndTime / dailyTime (real live server response) is accepted
  (f.pass as { dailyTime?: number }).dailyTime = 0;
  const livePreview = await f.preview(options);
  assert.equal(livePreview.items[0]?.status, "ready");
  assert.equal(livePreview.items[0]?.planned, 1);

  f.approve([], options);
  await f.run();
  assert.deepEqual(f.actions, [
    { command: "activity_recyclewarorderrewardclaim", payload: { actId: 1 } },
  ]);
});

test("monthly arena uses only confirmed free challenges when ahead of pace", async (t) => {
  const f = setup(t, "2027-01-03T12:00:00+08:00");
  const options = { "daily.monthlyArena": { monthlyTarget: 240, maxPerDay: 5 } } as const;
  f.activity.myArenaInfo.num = 153;
  f.actor.statistics["area:arena:last"] = 0;
  f.actor.statisticsTime["area:arena:last"] = Math.floor(Date.now() / 1000);
  f.handlers.fight_startareaarena = () => {
    f.actor.statistics["area:arena:last"]!++;
    return { battleId: ++f.activity.myArenaInfo.num };
  };
  f.approve([], options);
  assert.equal((await f.preview(options)).items[0]?.planned, 3);
  await f.run();
  assert.equal(f.activity.myArenaInfo.num, 156);
  assert.equal(f.actor.items[1007], 3);
});
