import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as next } from "node:timers/promises";
import cron from "node-cron";
import { RoleSummarySchema, type RoleSettingValues } from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { openDatabase } from "../db/client.js";
import { logs, runs, systemTaskSchedules } from "../db/schema/workbench.js";
import { dailyActions } from "../db/schema/game.js";
import { account, fixture, key } from "../test/client.js";
import { sampleRole } from "../test/automation.js";

const morning = "0 8 * * *";
const everyTwoHours = "0 */2 * * *";
const hangup = "5 */8 * * *";
const monday = "15 8 * * 1";

async function setup(
  t: TestContext,
  time: string,
  values: Partial<RoleSettingValues>,
  schedules: [string, string, boolean?][],
  advanceClock = false,
) {
  t.mock.timers.enable({
    apis: advanceClock ? ["Date", "setTimeout"] : ["Date"],
    now: Date.parse("2026-12-28T" + time + ":00+08:00"),
  });
  const db = openDatabase(":memory:");
  for (const [taskKey, cronExpression, enabled = true] of schedules)
    db.insert(systemTaskSchedules)
      .values({
        taskKey,
        cronExpression,
        enabled,
        updatedAt: new Date().toISOString(),
      })
      .run();
  const calls: string[] = [];
  const player = {
    ...sampleRole(),
    gold: 1000,
    hangUp: { lastTime: Date.now() / 1000 - 36000 },
    signInReward: {} as Record<string, unknown>,
  };
  const failure = new Map<string, string>();
  let connections = 0;
  const a = await fixture(t, undefined, {
    db,
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async connect() {
        connections++;
      },
      async sendCommand(_id, { command, payload }) {
        calls.push(command);
        if (failure.has(command))
          return { command, ok: false, errorMessage: failure.get(command) };
        let data: unknown = {};
        if (command === "role_getroleinfo")
          data = { role: structuredClone(player) };
        if (command === "legacy_getinfo")
          data = { roleLegacy: { hangUpBeginTime: 0 } };
        if (command === "apex_getroleinfo")
          data = { apexRoleInfo: { guessMap: {} } };
        if (command === "item_openbox")
          player.items[2001]! -= Number(payload?.number);
        if (command === "activity_get")
          data = { activity: { activity: [], myStoreInfo: {} } };
        return { command, ok: true, data };
      },
    },
  })();
  await a.call("register", 200, account());
  const { id } = RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "Test",
      server: "1",
      rawToken: key(),
      autoTaskEnabled: true,
    }),
  );
  const path = "/roles/" + id + "/settings";
  if (Object.keys(values).length) await a.saveSettings(path, { values });
  const trigger = async (pattern: string) => {
    const timer = [...cron.getTasks().values()].find(
      (entry) => entry.getPattern() === pattern,
    );
    assert.ok(timer);
    await timer.execute();
    await next();
  };
  return {
    a,
    id,
    path,
    db,
    calls,
    player,
    failure,
    trigger,
    connections: () => connections,
    history: () => db.select().from(runs).all(),
    messages: () =>
      db
        .select()
        .from(logs)
        .all()
        .map((row) => row.message),
    attempts: () =>
      db
        .select()
        .from(dailyActions)
        .all()
        .map((row) => row.key),
  };
}

test("a signed sign-in map does not stop unrelated daily work before the first chest", async (t) => {
  const f = await setup(
    t,
    "08:00",
    {
      "daily.openBoxes3": true,
      "daily.openBoxType": "wood",
      "daily.friendGold": true,
    },
    [
      ["daily.openBoxes3", morning],
      ["daily.friendGold", morning],
    ],
  );
  f.player.items[2001] = 4;
  f.player.signInReward = { 1: -1798387200, 2: -2 };
  await f.trigger(morning);
  assert.equal(f.history()[0]?.status, "succeeded", f.messages().join(" | "));
  assert.equal(f.player.items[2001], 1);
  assert.ok(f.calls.includes("friend_batch"));
  assert.ok(!f.calls.includes("system_signinreward"));
});

test("an 08:05 hangup timer never runs the market, other daily settings or a disabled timer", async (t) => {
  const f = await setup(
    t,
    "08:05",
    {
      "daily.claimHangup": true,
      "other.claimMail": true,
      "daily.friendGold": true,
      "event.bm.rods": true,
      "daily.dailyDeal": true,
    },
    [
      ["daily.claimHangup", hangup],
      ["event.bm.rods", "5 12 * * 5"],
      ["daily.friendGold", morning],
      ["other.claimMail", hangup, false],
    ],
  );
  await f.trigger(hangup);
  assert.deepEqual(f.calls, ["role_getroleinfo", "system_claimhangupreward"]);
  assert.deepEqual(f.attempts(), []);
  assert.equal(f.history()[0]?.status, "succeeded");
});

test("different expressions due at 08:00 share one reservation even if Apex ticks first", async (t) => {
  const f = await setup(
    t,
    "08:00",
    {
      "daily.friendGold": true,
      "daily.dailyDeal": true,
      "other.claimMail": true,
      "event.apexEnable": true,
      "event.apexAutoBet": true,
      "event.apexClaimTask": true,
      "daily.loginReward": true,
    },
    [
      ["event.apexAutoBet", everyTwoHours],
      ["event.apexClaimTask", "30 8 * * *"],
      ["event.apexEnable", "30 8 * * *"],
      ["daily.friendGold", morning],
      ["daily.dailyDeal", morning],
      ["other.claimMail", morning, false],
      ["daily.loginReward", monday],
    ],
  );
  await f.trigger(everyTwoHours);
  await f.trigger(morning);
  assert.equal(f.connections(), 1);
  assert.equal(f.history().length, 1);
  assert.equal(f.history()[0]?.status, "succeeded");
  assert.equal(f.calls.filter((x) => x === "friend_batch").length, 1);
  assert.ok(f.calls.includes("discount_claimreward"));
  assert.ok(f.calls.includes("apex_getroleinfo"));
  assert.ok(!f.calls.includes("mail_claimallattachment"));
  assert.ok(!f.calls.includes("system_signinreward"));
  assert.ok(!f.messages().some((m) => m.includes("event.apexClaimTask")));
});

test("an empty role plan does not open a game session when switch timers manage daily work", async (t) => {
  const f = await setup(t, "08:00", {}, [["daily.friendGold", morning]]);
  for (const timer of cron.getTasks().values()) await timer.execute();
  await next();
  assert.equal(f.connections(), 0);
  assert.equal(f.history().length, 0);
});

test("a disabled role cannot queue switch jobs", async (t) => {
  const f = await setup(t, "08:05", { "daily.claimHangup": true }, [
    ["daily.claimHangup", hangup],
  ]);
  await f.a.call(
    "/tasks/configs/" + f.id,
    200,
    {
      enabled: false,
      cronExpression: morning,
      enabledModules: ["daily-tasks"],
    },
    "PUT",
  );
  await f.trigger(hangup);
  assert.deepEqual(f.history(), []);
  assert.equal(f.connections(), 0);
});

test("only a validated negative sign-in entry can trigger a claim, once per day", async (t) => {
  const f = await setup(
    t,
    "08:00",
    { "daily.loginReward": true, "daily.friendGold": true },
    [["daily.loginReward", morning]],
  );
  const manual = async () => {
    await f.a.call("/tasks/" + f.id + "/run", 200, {
      modules: ["daily-tasks"],
    });
    await next();
  };
  f.player.signInReward = { 1: 1798300800 };
  await manual();
  f.player.signInReward = { 1: "-1" };
  await manual();
  assert.equal(f.calls.includes("system_signinreward"), false);
  assert.ok(f.calls.includes("friend_batch"));
  assert.ok(f.messages().some((m) => m.includes("signInReward")));
  f.player.signInReward = { 1: 1798300800, 2: -1798387200 };
  await manual();
  await manual();
  assert.equal(
    f.calls.filter((cmd) => cmd === "system_signinreward").length,
    1,
  );
});

test("only the due automation key runs, even when the role has other daily tasks", async (t) => {
  const f = await setup(
    t,
    "08:15",
    {
      "daily.friendGold": true,
      "event.tenPalacePack": true,
      "event.bm.rods": true,
    },
    [
      ["event.tenPalacePack", monday],
      ["event.bm.rods", "5 12 * * 5"],
    ],
  );
  f.player.statistics["night:mare:buy:17"] = 1;
  f.player.statisticsTime["night:mare:buy:17"] = Math.floor(Date.now() / 1000);
  await f.trigger(monday);
  assert.ok(f.messages().some((m) => m.includes("本周已领取")));
  assert.deepEqual(f.calls, ["role_getroleinfo", "role_getroleinfo"]);
  assert.match(f.history()[0]!.summary, /未下发/);
});

test("invalid daily progress stops before any write with a safe diagnostic", async (t) => {
  const f = await setup(t, "08:00", { "daily.friendGold": true }, [
    ["daily.friendGold", morning],
  ]);
  f.player.dailyTask.complete = { PRIVATE_MARKER: -9 };
  await f.trigger(morning);
  assert.deepEqual(f.calls, ["role_getroleinfo"]);
  assert.equal(f.history()[0]?.status, "failed");
  assert.match(f.history()[0]!.summary, /dailyTask/);
  assert.ok(!f.messages().join(" ").includes("PRIVATE_MARKER"));
});

test("an already claimed free reward cannot block subsequent independent work", async (t) => {
  const f = await setup(
    t,
    "08:00",
    {
      "daily.dailyDeal": true,
      "other.claimMail": true,
    },
    [
      ["daily.dailyDeal", morning],
      ["other.claimMail", morning],
    ],
  );
  f.failure.set(
    "discount_claimreward",
    "游戏服务拒绝请求（今天已经领取过奖励了）",
  );
  await f.trigger(morning);
  assert.equal(f.history()[0]?.status, "succeeded");
  assert.ok(
    f
      .messages()
      .some((m) => m.includes("daily.dailyDeal") && m.includes("今天已经领取")),
  );
  assert.equal(f.calls.filter((c) => c === "discount_claimreward").length, 1);
  assert.ok(f.calls.includes("mail_claimallattachment"));
});

test("a timed-out write stops the batch and is not replayed by the next timer", async (t) => {
  const f = await setup(
    t,
    "08:00",
    {
      "daily.dailyDeal": true,
      "other.claimMail": true,
    },
    [
      ["daily.dailyDeal", "0 * * * *"],
      ["other.claimMail", morning],
    ],
  );
  f.failure.set("discount_claimreward", "指令超时");
  await f.trigger(morning);
  assert.equal(f.history()[0]?.status, "failed");
  assert.match(f.history()[0]!.summary, /discount_claimreward.*指令超时/);
  assert.ok(!f.calls.includes("mail_claimallattachment"));
  t.mock.timers.tick(3600000);
  await f.trigger("0 * * * *");
  assert.equal(f.calls.filter((c) => c === "discount_claimreward").length, 1);
  assert.ok(!f.calls.includes("mail_claimallattachment"));
});

test("the role cron covers unconfigured actions and leaves managed tasks alone, manual runs remain explicit", async (t) => {
  const f = await setup(
    t,
    "08:00",
    {
      "daily.friendGold": true,
      "daily.dailyDeal": true,
      "other.claimMail": true,
    },
    [
      ["daily.dailyDeal", hangup],
      ["other.claimMail", morning, false],
    ],
  );
  await f.trigger(morning);
  assert.deepEqual(f.calls, ["role_getroleinfo", "friend_batch"]);
  await f.a.call("/tasks/" + f.id + "/run", 200, { modules: ["daily-tasks"] });
  await next();
  assert.equal(f.history().length, 2);
  assert.equal(f.calls.filter((c) => c === "friend_batch").length, 1);
  assert.ok(f.calls.includes("discount_claimreward"));
  assert.ok(f.calls.includes("mail_claimallattachment"));
});

test("the scheduled role gate still enforces a pause and an in-flight manual reservation", async (t) => {
  const f = await setup(t, "08:05", { "daily.claimHangup": true }, [
    ["daily.claimHangup", hangup],
  ]);
  await f.a.saveSettings(f.path, {
    pausedUntil: new Date(Date.now() + 60000).toISOString(),
  });
  await f.trigger(hangup);
  assert.deepEqual(f.history(), []);
  await f.a.saveSettings(f.path, { pausedUntil: null });
  await f.a.call("/tasks/" + f.id + "/run", 200, { modules: ["daily-tasks"] });
  await f.trigger(hangup);
  assert.equal(f.history().length, 1);
  assert.equal(f.history()[0]?.trigger, "manual");
});

test("the Shanghai minute boundary coalesces the real cron callbacks across two roles", async (t) => {
  const f = await setup(
    t,
    "07:59",
    {
      "daily.friendGold": true,
      "event.apexEnable": true,
      "event.apexAutoBet": true,
    },
    [
      ["daily.friendGold", morning],
      ["other.claimMail", morning],
      ["event.apexAutoBet", everyTwoHours],
    ],
    true,
  );
  const other = RoleSummarySchema.parse(
    await f.a.call("/roles", 200, {
      name: "Second",
      server: "2",
      rawToken: key(),
      autoTaskEnabled: true,
    }),
  );
  await f.a.saveSettings("/roles/" + other.id + "/settings", {
    values: { "other.claimMail": true },
  });
  assert.equal(
    [...cron.getTasks().values()].filter((x) => x.getPattern() === morning)
      .length,
    1,
  );
  t.mock.timers.tick(59999);
  await next();
  assert.deepEqual(f.calls, []);
  t.mock.timers.tick(1);
  await next();
  await next();
  assert.equal(f.connections(), 2);
  assert.deepEqual(
    new Set(f.history().map((run) => run.roleId)),
    new Set([f.id, other.id]),
  );
  assert.equal(f.calls.filter((c) => c === "friend_batch").length, 1);
  assert.equal(
    f.calls.filter((c) => c === "mail_claimallattachment").length,
    1,
  );
  assert.equal(f.calls.filter((c) => c === "apex_getroleinfo").length, 1);
  assert.ok(f.history().every((run) => run.status === "succeeded"));
});

test("a power-scroll inspection with no available reward is not a completed claim", async (t) => {
  const f = await setup(
    t,
    "04:00",
    {
      "daily.claimGongfa": true,
      "daily.gongfaRaiseCap": true,
    },
    [
      ["daily.claimGongfa", "0 */4 * * *"],
      ["daily.gongfaRaiseCap", morning],
    ],
  );
  await f.trigger("0 */4 * * *");
  assert.deepEqual(f.calls, ["role_getroleinfo", "legacy_getinfo"]);
  assert.match(f.history()[0]!.summary, /未下发/);
  assert.deepEqual(f.attempts(), []);
});
