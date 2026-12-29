import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { commands } from "@xyzw/protocol";
import { openDatabase } from "../db/client.js";
import { users } from "../db/schema/auth.js";
import { dailyActions } from "../db/schema/game.js";
import { roles } from "../db/schema/roles.js";
import type { Send } from "../modules/game/actions.js";
import { iso } from "../plugins/auth.js";
import type { Definitions, Rules } from "./automation/definitions.js";
import { daily } from "./daily.js";
import { parseDailyRewardConfig } from "./dailyRewards.js";
import { GameFailure } from "./gameFailure.js";

function setupDb() {
  const db = openDatabase(":memory:");
  const id = randomUUID();
  const userId = randomUUID();
  db.insert(users)
    .values({
      id: userId,
      username: "daily-reward-tester",
      usernameKey: "daily-reward-tester",
      passwordHash: randomUUID(),
      email: "daily@example.org",
      createdAt: iso(),
    })
    .run();
  db.insert(roles)
    .values({
      id,
      userId,
      name: "R",
      server: "1",
      encrypted: randomUUID(),
      createdAt: iso(),
    })
    .run();
  return { db, id };
}

function sampleDailyRules(commit = "v-daily-1"): Rules {
  return {
    COMMIT_ID: commit,
    DailyTaskConf: {
      "1": { id: 1, completeCondition: 1, completeValue: 1 },
      "3": { id: 3, completeCondition: 3, completeValue: 3 },
      "7": { id: 7, completeCondition: 7, completeValue: 3 },
      "8": { id: 8, completeCondition: 13, completeValue: 1 },
      "9": { id: 9, completeCondition: 12, completeValue: 1 },
    },
    DayLimitConf: {
      "2": { id: 2, limit: 40 },
      "1": { id: 1, limit: 20 },
      "3": { id: 3, limit: 60 },
    },
    WeekLimitConf: {
      "1": { id: 1, limit: 100 },
      "2": { id: 2, limit: 200 },
    },
  };
}

test("parseDailyRewardConfig validates array and map tables, sorts deterministically, and fails closed on corruption", () => {
  const fromMap = parseDailyRewardConfig(sampleDailyRules());
  assert.deepEqual(
    fromMap.tasks.map((t) => [t.id, t.completeCondition, t.completeValue]),
    [
      [1, 1, 1],
      [3, 3, 3],
      [7, 7, 3],
      [8, 13, 1],
      [9, 12, 1],
    ],
  );
  assert.deepEqual(
    fromMap.dailyRewards.map((r) => [r.id, r.limit]),
    [
      [1, 20],
      [2, 40],
      [3, 60],
    ],
  );
  const fromArray = parseDailyRewardConfig({
    COMMIT_ID: "v2",
    DailyTaskConf: [{ id: 8, completeCondition: 13, completeValue: 1 }],
    DayLimitConf: [{ id: 1, limit: 20 }],
    WeekLimitConf: [{ id: 1, limit: 100 }],
  });
  assert.equal(fromArray.tasks[0]?.id, 8);

  for (const broken of [
    { ...sampleDailyRules(), DailyTaskConf: undefined },
    { ...sampleDailyRules(), DayLimitConf: undefined },
    { ...sampleDailyRules(), WeekLimitConf: [] },
    {
      ...sampleDailyRules(),
      DailyTaskConf: {
        "1": { id: 2, completeCondition: 1, completeValue: 1 },
      },
    },
    {
      ...sampleDailyRules(),
      DailyTaskConf: [
        { id: 1, completeCondition: 3, completeValue: 1 },
        { id: 2, completeCondition: 3, completeValue: 3 },
      ],
    },
    {
      ...sampleDailyRules(),
      DayLimitConf: [{ id: 1, limit: 0 }],
    },
    {
      ...sampleDailyRules(),
      WeekLimitConf: [{ id: 1001, limit: 100 }],
    },
  ]) {
    assert.throws(() => parseDailyRewardConfig(broken));
  }
});

test("daily automatically claims completed task points by table ID and unlocks daily and weekly point chests", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T08:00:00+08:00"),
  });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.loginOnce": true,
    "daily.friendGold": true,
    "daily.blackMarket": true,
  });
  const dailyTime = Date.parse("2026-12-28T00:00:00+08:00") / 1000;
  const state = {
    dailyTime,
    weekTime: dailyTime,
    dailyPoint: 0,
    weekPoint: 80,
    complete: { "1": 1, "13": 1 } as Record<string, number>,
    dailyReward: {} as Record<string, boolean>,
    weekReward: {} as Record<string, boolean>,
  };
  const claims: Array<{ cmd: string; payload: Record<string, unknown> }> = [];
  const logs: string[] = [];
  const rules = sampleDailyRules();
  const defs: Definitions = async () => rules;
  const condByTaskId = new Map([
    [1, "1"],
    [3, "3"],
    [8, "13"],
    [9, "12"],
  ]);
  const send: Send = async (command, payload = {}) => {
    commands[command].payload.parse(payload);
    switch (command) {
      case "role_getroleinfo":
        return { role: { dailyTask: structuredClone(state) } };
      case "system_getdatabundlever":
        return { dataBundleVer: rules.COMMIT_ID };
      case "friend_batch":
        state.complete["3"] = 3;
        return {};
      case "store_getpurchase":
        return {
          purchaseCnt: 1,
          purchaseItemList: [{ itemId: 2002, discount: 7 }],
        };
      case "store_purchase":
        state.complete["12"] = 1;
        return {};
      case "task_claimdailypoint": {
        const taskId = Number(payload.taskId);
        claims.push({ cmd: command, payload });
        const cond = condByTaskId.get(taskId);
        assert.ok(cond, "unexpected taskId " + taskId);
        state.complete[cond] = -1;
        state.dailyPoint += 10;
        state.weekPoint += 10;
        return {};
      }
      case "task_claimdailyreward": {
        const rewardId = Number(payload.rewardId);
        claims.push({ cmd: command, payload });
        state.dailyReward ??= {};
        state.dailyReward[String(rewardId)] = true;
        return {};
      }
      case "task_claimweekreward": {
        const rewardId = Number(payload.rewardId);
        claims.push({ cmd: command, payload });
        state.weekReward ??= {};
        state.weekReward[String(rewardId)] = true;
        return {};
      }
      default:
        assert.fail("unexpected command: " + command);
    }
  };
  await daily(
    db,
    id,
    () => settings,
    send,
    (msg) => logs.push(msg),
    undefined,
    defs,
    undefined,
    async () => {},
  );
  // 4 tasks claimed (login #1, friend #3, arena cond13->#8, blackMarket cond12->#9) => +40 pts.
  // dailyPoint=40 unlocks chests #1(20) and #2(40); weekPoint=120 unlocks weekly chest #1(100).
  assert.deepEqual(claims, [
    { cmd: "task_claimdailypoint", payload: { taskId: 1 } },
    { cmd: "task_claimdailypoint", payload: { taskId: 3 } },
    { cmd: "task_claimdailypoint", payload: { taskId: 8 } },
    { cmd: "task_claimdailypoint", payload: { taskId: 9 } },
    { cmd: "task_claimdailyreward", payload: { rewardId: 1 } },
    { cmd: "task_claimdailyreward", payload: { rewardId: 2 } },
    { cmd: "task_claimweekreward", payload: { rewardId: 1 } },
  ]);
  assert.ok(
    logs.some((m) =>
      m.includes("任务积分 4 项，日常活跃宝箱 2 档，周常活跃宝箱 1 档"),
    ),
  );

  // Re-running on the same day produces zero duplicate claim writes.
  claims.length = 0;
  await daily(
    db,
    id,
    () => settings,
    send,
    () => {},
    undefined,
    defs,
    undefined,
    async () => {},
  );
  assert.deepEqual(claims, []);
});

test("intraday runs claim newly completed tasks and chests without colliding with earlier reservations", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-25T08:00:00+08:00"),
  });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const morningSettings = RoleSettingValuesSchema.parse({
    "daily.loginOnce": true,
    "daily.friendGold": true,
  });
  const noonSettings = RoleSettingValuesSchema.parse({
    "daily.blackMarket": true,
  });
  const dailyTime = Date.parse("2026-12-25T00:00:00+08:00") / 1000;
  const weekTime = Date.parse("2026-12-21T00:00:00+08:00") / 1000;
  const state = {
    dailyTime,
    weekTime,
    dailyPoint: 0,
    weekPoint: 0,
    complete: { "1": 1 } as Record<string, number>,
    dailyReward: {} as Record<string, boolean>,
    weekReward: {} as Record<string, boolean>,
  };
  const rules = sampleDailyRules();
  const defs: Definitions = async () => rules;
  const claims: Array<[string, number]> = [];
  const condByTaskId = new Map([
    [1, "1"],
    [3, "3"],
    [9, "12"],
  ]);
  const send: Send = async (command, payload = {}) => {
    commands[command].payload.parse(payload);
    if (command === "role_getroleinfo")
      return { role: { dailyTask: structuredClone(state) } };
    if (command === "system_getdatabundlever")
      return { dataBundleVer: rules.COMMIT_ID };
    if (command === "friend_batch") {
      state.complete["3"] = 3;
      return {};
    }
    if (command === "store_getpurchase")
      return {
        purchaseCnt: 1,
        purchaseItemList: [{ itemId: 2002, discount: 7 }],
      };
    if (command === "store_purchase") {
      state.complete["12"] = 1;
      return {};
    }
    if (command === "task_claimdailypoint") {
      const taskId = Number(payload.taskId);
      claims.push([command, taskId]);
      state.complete[condByTaskId.get(taskId)!] = -1;
      state.dailyPoint += 20;
      state.weekPoint += 20;
      return {};
    }
    if (command === "task_claimdailyreward") {
      const rewardId = Number(payload.rewardId);
      claims.push([command, rewardId]);
      state.dailyReward[String(rewardId)] = true;
      return {};
    }
    assert.fail("unexpected " + command);
  };

  await daily(
    db,
    id,
    () => morningSettings,
    send,
    () => {},
    undefined,
    defs,
    undefined,
    async () => {},
  );
  assert.deepEqual(claims, [
    ["task_claimdailypoint", 1],
    ["task_claimdailypoint", 3],
    ["task_claimdailyreward", 1],
    ["task_claimdailyreward", 2],
  ]);

  claims.length = 0;
  t.mock.timers.tick(4 * 3600 * 1000 + 5 * 60 * 1000);
  await daily(
    db,
    id,
    () => noonSettings,
    send,
    () => {},
    undefined,
    defs,
    undefined,
    async () => {},
  );
  assert.deepEqual(claims, [
    ["task_claimdailypoint", 9],
    ["task_claimdailyreward", 3],
  ]);
});

test("stale weekTime skips weekly chests while still claiming daily points and daily chests", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T08:00:00+08:00"),
  });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({ "daily.loginOnce": true });
  const dailyTime = Date.parse("2026-12-28T00:00:00+08:00") / 1000;
  const lastWeekTime = Date.parse("2026-12-21T00:00:00+08:00") / 1000;
  const state = {
    dailyTime,
    weekTime: lastWeekTime,
    dailyPoint: 10,
    weekPoint: 200,
    complete: { "1": 1 } as Record<string, number>,
    dailyReward: {} as Record<string, boolean>,
    weekReward: {} as Record<string, boolean>,
  };
  const rules = sampleDailyRules();
  const defs: Definitions = async () => rules;
  const writes: string[] = [];
  const warnings: string[] = [];
  const send: Send = async (command, payload = {}) => {
    commands[command].payload.parse(payload);
    if (command === "role_getroleinfo")
      return { role: { dailyTask: structuredClone(state) } };
    if (command === "system_getdatabundlever")
      return { dataBundleVer: rules.COMMIT_ID };
    writes.push(command);
    if (command === "task_claimdailypoint") {
      state.complete["1"] = -1;
      state.dailyPoint += 10;
      return {};
    }
    if (command === "task_claimdailyreward") {
      state.dailyReward[String(payload.rewardId)] = true;
      return {};
    }
    assert.fail("weekly claim must not fire on stale weekTime: " + command);
  };
  await daily(
    db,
    id,
    () => settings,
    send,
    (msg, level) => {
      if (level === "warn") warnings.push(msg);
    },
    undefined,
    defs,
    undefined,
    async () => {},
  );
  assert.deepEqual(writes, ["task_claimdailypoint", "task_claimdailyreward"]);
  assert.ok(warnings.some((w) => w.includes("周常活跃度周期")));
});

test("benign rejections isolate cleanly and timeouts or unconfirmed readbacks halt without replay", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T08:00:00+08:00"),
  });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({ "daily.loginOnce": true });
  const dailyTime = Date.parse("2026-12-28T00:00:00+08:00") / 1000;
  const state = {
    dailyTime,
    weekTime: dailyTime,
    dailyPoint: 40,
    weekPoint: 0,
    complete: { "1": 1, "3": 3, "13": 1 } as Record<string, number>,
    dailyReward: {} as Record<string, boolean>,
    weekReward: {} as Record<string, boolean>,
  };
  const rules = sampleDailyRules();
  const defs: Definitions = async () => rules;
  const attempts: Array<[string, number]> = [];
  const warnings: string[] = [];
  let failTask3 = true;
  const send: Send = async (command, payload = {}) => {
    commands[command].payload.parse(payload);
    if (command === "role_getroleinfo")
      return { role: { dailyTask: structuredClone(state) } };
    if (command === "system_getdatabundlever")
      return { dataBundleVer: rules.COMMIT_ID };
    if (command === "task_claimdailypoint") {
      const taskId = Number(payload.taskId);
      attempts.push([command, taskId]);
      if (taskId === 1) {
        state.complete["1"] = -1;
        throw new GameFailure("游戏服务拒绝请求（已经领取过这个任务）", true);
      }
      if (taskId === 3 && failTask3) {
        throw new GameFailure("指令超时");
      }
      if (taskId === 8) {
        state.complete["13"] = -1;
        return {};
      }
      return {};
    }
    if (command === "task_claimdailyreward") {
      const rewardId = Number(payload.rewardId);
      attempts.push([command, rewardId]);
      if (rewardId === 1) {
        state.dailyReward["1"] = true;
        throw new GameFailure("游戏服务拒绝请求（今天已经领取过奖励了）", true);
      }
      state.dailyReward[String(rewardId)] = true;
      return {};
    }
    assert.fail("unexpected " + command);
  };

  // Run 1: task #1 returns benign already-claimed -> continues; task #3 times out -> stops run!
  await assert.rejects(
    daily(
      db,
      id,
      () => settings,
      send,
      (msg, level) => {
        if (level === "warn") warnings.push(msg);
      },
      undefined,
      defs,
      undefined,
      async () => {},
    ),
    /指令超时/,
  );
  assert.deepEqual(attempts, [
    ["task_claimdailypoint", 1],
    ["task_claimdailypoint", 3],
  ]);
  assert.ok(warnings.some((w) => w.includes("已经领取过这个任务")));
  assert.ok(
    db
      .select()
      .from(dailyActions)
      .all()
      .some((row) => row.key === "daily.claimPoint.3"),
  );

  // Run 2: task #3 is already reserved today so it is NOT replayed; task #8 and chest #2 complete cleanly.
  attempts.length = 0;
  failTask3 = false;
  await daily(
    db,
    id,
    () => settings,
    send,
    () => {},
    undefined,
    defs,
    undefined,
    async () => {},
  );
  assert.deepEqual(attempts, [
    ["task_claimdailypoint", 8],
    ["task_claimdailyreward", 1],
    ["task_claimdailyreward", 2],
  ]);

  // Unconfirmed readback must throw and halt.
  const b = setupDb();
  t.after(() => b.db.$client.close());
  await assert.rejects(
    daily(
      b.db,
      b.id,
      () => settings,
      async (command) => {
        if (command === "role_getroleinfo")
          return {
            role: {
              dailyTask: {
                dailyTime,
                complete: { "1": 1 },
                dailyPoint: 0,
                dailyReward: {},
                weekPoint: 0,
                weekReward: {},
              },
            },
          };
        if (command === "system_getdatabundlever")
          return { dataBundleVer: rules.COMMIT_ID };
        return {};
      },
      () => {},
      undefined,
      defs,
      undefined,
      async () => {},
    ),
    /Daily task point claim not confirmed/,
  );
});

test("config mismatch or non-daily runs fail closed without issuing claim commands", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T08:00:00+08:00"),
  });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const dailyTime = Date.parse("2026-12-28T00:00:00+08:00") / 1000;
  const calls: string[] = [];
  const warnings: string[] = [];

  // 1. Non-daily switch (e.g. only other.claimMail) never queries config or claims daily rewards.
  const mailOnly = RoleSettingValuesSchema.parse({ "other.claimMail": true });
  await daily(
    db,
    id,
    () => mailOnly,
    async (cmd) => {
      calls.push(cmd);
      if (cmd === "role_getroleinfo")
        return {
          role: {
            dailyTask: {
              dailyTime,
              complete: { "1": 1 },
              dailyPoint: 20,
              dailyReward: {},
            },
          },
        };
      return {};
    },
    () => {},
    undefined,
    async () => sampleDailyRules(),
    undefined,
    async () => {},
  );
  assert.deepEqual(calls, ["role_getroleinfo", "mail_claimallattachment"]);

  // 2. COMMIT_ID mismatch fails closed with warning and 0 writes.
  calls.length = 0;
  const loginOnly = RoleSettingValuesSchema.parse({ "daily.loginOnce": true });
  await daily(
    db,
    id,
    () => loginOnly,
    async (cmd) => {
      calls.push(cmd);
      if (cmd === "role_getroleinfo")
        return {
          role: {
            dailyTask: {
              dailyTime,
              complete: { "1": 1 },
              dailyPoint: 20,
              dailyReward: {},
            },
          },
        };
      if (cmd === "system_getdatabundlever")
        return { dataBundleVer: "v-other" };
      return {};
    },
    (msg, level) => {
      if (level === "warn") warnings.push(msg);
    },
    undefined,
    async () => sampleDailyRules("v-mismatch"),
    undefined,
    async () => {},
  );
  assert.deepEqual(calls, ["role_getroleinfo", "system_getdatabundlever"]);
  assert.ok(warnings.some((w) => w.includes("日常任务领奖配置不可用")));

  // 3. Missing or null dailyReward/weekReward maps fail closed instead of assuming unclaimed.
  const c = setupDb();
  t.after(() => c.db.$client.close());
  const incompleteWrites: string[] = [];
  const incompleteWarnings: string[] = [];
  await daily(
    c.db,
    c.id,
    () => loginOnly,
    async (cmd) => {
      if (cmd === "role_getroleinfo")
        return {
          role: {
            dailyTask: {
              dailyTime,
              weekTime: dailyTime,
              complete: { "1": -1 },
              dailyPoint: 40,
              dailyReward: null,
              weekPoint: 150,
            },
          },
        };
      if (cmd === "system_getdatabundlever")
        return { dataBundleVer: "v-daily-1" };
      incompleteWrites.push(cmd);
      return {};
    },
    (msg, level) => {
      if (level === "warn") incompleteWarnings.push(msg);
    },
    undefined,
    async () => sampleDailyRules("v-daily-1"),
    undefined,
    async () => {},
  );
  assert.deepEqual(incompleteWrites, []);
  assert.ok(
    incompleteWarnings.some((w) => w.includes("缺少日常活跃宝箱领取状态")),
  );
  assert.ok(
    incompleteWarnings.some((w) => w.includes("缺少周常活跃宝箱领取状态")),
  );
});

test("weekly reservations survive lost acknowledgements until Shanghai Monday, independently of daily rewards", async (t) => {
  const start = Date.parse("2026-12-28T09:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({ "daily.loginOnce": true });
  const rules = sampleDailyRules();
  const claims: string[] = [];
  const run = async (days: number) => {
    t.mock.timers.setTime(start + days * 86_400_000);
    const dailyTask = {
      dailyTime: Date.now() / 1000,
      complete: {},
      dailyPoint: 20,
      dailyReward: {} as Record<string, boolean>,
      weekTime: (start + (days >= 7 ? 7 : 0) * 86_400_000) / 1000,
      weekPoint: 100,
      weekReward: {},
    };
    await daily(
      db,
      id,
      () => settings,
      async (command) => {
        if (command === "role_getroleinfo") return { role: { dailyTask } };
        if (command === "system_getdatabundlever")
          return { dataBundleVer: rules.COMMIT_ID };
        claims.push(command);
        if (command === "task_claimweekreward")
          throw new GameFailure("指令超时");
        assert.equal(command, "task_claimdailyreward");
        dailyTask.dailyReward[1] = true;
        return {};
      },
      () => {},
      undefined,
      async () => rules,
      undefined,
      async () => {},
    );
  };
  await assert.rejects(run(0), /指令超时/);
  await run(0);
  await run(1);
  await run(6);
  await assert.rejects(run(7), /指令超时/);
  assert.deepEqual(claims, [
    "task_claimdailyreward",
    "task_claimweekreward",
    "task_claimdailyreward",
    "task_claimdailyreward",
    "task_claimdailyreward",
    "task_claimweekreward",
  ]);
});

test("missing week stamp and malformed or out-of-table flags never authorize a chest or take its reservation", async (t) => {
  const now = Date.parse("2026-12-28T09:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({ "daily.loginOnce": true });
  const rules = sampleDailyRules();
  for (const fields of [
    { weekReward: {}, weekPoint: 100 },
    { weekReward: {}, weekPoint: 100, weekTime: now / 1000 + 1 },
    ...[null, [], { 1: 1 }, { 1: "false" }, { 99: true }, { "01": false }].map(
      (flags) => ({
        dailyReward: flags,
        dailyPoint: 40,
        weekReward: flags,
        weekPoint: 100,
        weekTime: now / 1000,
      }),
    ),
  ]) {
    const dailyTask = { dailyTime: now / 1000, complete: {}, ...fields };
    await daily(
      db,
      id,
      () => settings,
      async (command) => {
        if (command === "role_getroleinfo") return { role: { dailyTask } };
        if (command === "system_getdatabundlever")
          return { dataBundleVer: rules.COMMIT_ID };
        assert.fail(command);
      },
      () => {},
      undefined,
      async () => rules,
    );
    assert.equal(db.select().from(dailyActions).all().length, 0);
  }
});

test("a changed weekly period cannot confirm a write and stale eligibility is rechecked after pacing", async (t) => {
  const now = Date.parse("2026-12-30T09:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({ "daily.loginOnce": true });
  const rules = sampleDailyRules();
  const dailyTask = {
    dailyTime: now / 1000,
    complete: {},
    dailyPoint: 40,
    dailyReward: {} as Record<string, boolean>,
    weekTime: now / 1000 - 2 * 86400,
    weekPoint: 100,
    weekReward: {} as Record<string, boolean>,
  };
  const writes: string[] = [];
  await assert.rejects(
    daily(
      db,
      id,
      () => settings,
      async (command, body) => {
        if (command === "role_getroleinfo") return { role: { dailyTask } };
        if (command === "system_getdatabundlever")
          return { dataBundleVer: rules.COMMIT_ID };
        writes.push(command);
        if (command === "task_claimdailyreward")
          dailyTask.dailyReward[String(body?.rewardId)] = true;
        else {
          dailyTask.weekTime++;
          dailyTask.weekReward[1] = true;
        }
        return {};
      },
      () => {},
      undefined,
      async () => rules,
      undefined,
      async () => {
        dailyTask.dailyReward[2] = true;
      },
    ),
    /Weekly point reward claim not confirmed/,
  );
  assert.deepEqual(writes, ["task_claimdailyreward", "task_claimweekreward"]);
});

test("weekly atomic insert guards a pre-existing midweek row and refuses stale execution days", async (t) => {
  const { reserveOnce } = await import("./automation/reservation.js");
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const key = "daily.claimWeekReward.2";
  db.insert(dailyActions).values({ roleId: id, key, day: "2026/12/30" }).run();
  const now = Date.parse("2027-01-03T23:59:59+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  assert.equal(reserveOnce(db, id, key, "2027/01/03", "week"), false);
  t.mock.timers.tick(1000);
  assert.equal(reserveOnce(db, id, key, "2027/01/03", "week"), false);
  assert.equal(reserveOnce(db, id, key, "2027/01/04", "week"), true);
  assert.equal(reserveOnce(db, id, key, "2027/01/04", "week"), false);
  assert.deepEqual(db.select().from(dailyActions).all(), [
    { roleId: id, key, day: "2027/01/04" },
  ]);
});

test("an explicit rejected daily claim cannot be counted or replayed after an apparent state change", async (t) => {
  const now = Date.parse("2026-12-28T09:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({ "daily.loginOnce": true });
  const rules = sampleDailyRules();
  let tries = 0;
  const run = () =>
    daily(
      db,
      id,
      () => settings,
      async (cmd) => {
        if (cmd === "role_getroleinfo")
          return {
            role: { dailyTask: { dailyTime: now / 1000, complete: { 1: 1 } } },
          };
        if (cmd === "system_getdatabundlever")
          return { dataBundleVer: rules.COMMIT_ID };
        assert.equal(cmd, "task_claimdailypoint");
        tries++;
        return { success: false };
      },
      () => {},
      undefined,
      async () => rules,
    );
  await assert.rejects(run());
  await run();
  assert.equal(tries, 1);
});
