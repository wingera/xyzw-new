import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as next } from "node:timers/promises";
import cron from "node-cron";
import {
  AutomationApprovalSchema,
  RoleSummarySchema,
  type RoleSettingValues,
} from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { openDatabase } from "../db/client.js";
import { roles } from "../db/schema/roles.js";
import { logs, runs, systemTaskSchedules } from "../db/schema/workbench.js";
import { dailyActions, operations } from "../db/schema/game.js";
import { account, fixture, key } from "../test/client.js";
import { sampleRole } from "../test/automation.js";
import { gachaCheckTime, gachaKey } from "./schedules/gacha.js";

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
  date = "2026-12-28",
) {
  t.mock.timers.enable({
    apis: advanceClock ? ["Date", "setTimeout"] : ["Date"],
    now: Date.parse(date + "T" + time + ":00+08:00"),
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
    hangUp: {
      lastTime: Date.now() / 1000 - 36000,
      hangUpTime: 14400,
      helpFriend: [] as Array<{ slot: number; helpTime: number }>,
    },
    signInReward: {} as Record<string, unknown>,
  };
  const failure = new Map<string, string>();
  let discountState = 2;
  const failReadAfter = new Map<string, string>();
  let connections = 0;
  const a = await fixture(t, undefined, {
    db,
    dailyConfigTransport: async () => ({
      status: 200, headers: {},
      body: Buffer.from(JSON.stringify({
        COMMIT_ID: "fixture", GachaConstant: { gachaFreeDay: [2, 4, 6], gachaFreeNum: 1 },
      })),
    }),
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async connect() {
        connections++;
      },
      async sendCommand(_id, { command, payload }) {
        calls.push(command);
        if (command === "role_getroleinfo") {
          for (const [write, errorMessage] of failReadAfter) {
            if (!calls.includes(write)) continue;
            failReadAfter.delete(write);
            return { command, ok: false, errorMessage };
          }
        }
        if (failure.has(command))
          return { command, ok: false, errorMessage: failure.get(command) };
        let data: unknown = {};
        if (command === "role_getroleinfo")
          data = { role: structuredClone(player) };
        if (command === "system_getdatabundlever" && values["event.gachaWorkshop"])
          data = { dataBundleVer: "fixture" };
        if (command === "gacha_drawreward") {
          assert.deepEqual(payload, { num: 1, isGroup: false });
          player.statisticsTime["gacha:free"] = Math.floor(Date.now() / 1000);
        }
        if (command === "discount_getdiscountinfo")
          data = { discountList: [{ discountId: 1, discountState }] };
        if (command === "discount_claimreward") discountState = 3;
        if (command === "system_signinreward")
          data = { role: { signInReward: { 2: Date.now() / 1000 } } };
        if (command === "system_mysharecallback" && payload?.type === 2) {
          player.hangUp.helpFriend.push({
            slot: player.hangUp.helpFriend.length,
            helpTime: 7200,
          });
          player.hangUp.hangUpTime += 7200;
        }
        if (command === "system_claimhangupreward") {
          player.hangUp = {
            lastTime: Date.now() / 1000,
            hangUpTime: 14400,
            helpFriend: [],
          };
          const prev = player.dailyTask.complete[5];
          if (typeof prev === "number" && prev >= 0)
            player.dailyTask.complete[5] = prev + 1;
        }
        if (command === "legacy_getinfo")
          data = { roleLegacy: { hangUpBeginTime: 0 } };
        if (command === "apex_getroleinfo")
          data = { apexRoleInfo: { guessMap: {} } };
        if (command === "item_openbox") {
          const n = Number(payload?.number);
          player.items[2001]! -= n;
          player.dailyTask.complete[7] =
            (player.dailyTask.complete[7] ?? 0) + n;
        }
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
    failReadAfter,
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
  f.player.items[2001] = 14;
  f.player.signInReward = { 1: -1798387200, 2: -2 };
  await f.trigger(morning);
  assert.equal(f.history()[0]?.status, "succeeded", f.messages().join(" | "));
  assert.equal(f.player.items[2001], 4);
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
  assert.deepEqual(f.calls, [
    "role_getroleinfo",
    "system_claimhangupreward",
    "role_getroleinfo",
  ]);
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
  assert.deepEqual(f.calls, [
    "role_getroleinfo",
    "friend_batch",
    "role_getroleinfo",
  ]);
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

test("400122 rejects only chest opening, never retries singles, and reports partial failure", async (t) => {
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
  f.player.items[2001] = 50;
  f.failure.set("item_openbox", "游戏服务拒绝请求（错误码 400122）");
  await f.trigger(morning);
  assert.equal(
    f.calls.filter((command) => command === "item_openbox").length,
    1,
  );
  assert.equal(f.player.items[2001], 50);
  assert.ok(f.calls.includes("friend_batch"));
  assert.equal(f.history()[0]?.status, "failed");
  assert.match(f.history()[0]!.summary, /部分.*400122/);
  assert.ok(f.attempts().includes("daily.openBoxes3"));
});

test("old dream stock is not evidence of an active dungeon, even on a Monday", async (t) => {
  const f = await setup(
    t,
    "09:00",
    {
      "dungeon.dreamEnable": true,
      "dungeon.dreamBuyGoldItems": true,
      "dungeon.dreamAutoClear": true,
    },
    [
      ["dungeon.dreamEnable", "0 9 * * 0,1,3,4"],
      ["dungeon.dreamBuyGoldItems", "0 9 * * 0,1,3,4"],
      ["dungeon.dreamAutoClear", "0 9 * * 0,1,3,4"],
    ],
  );
  Object.assign(f.player, {
    dungeon: {
      id: 141,
      beginTime: Date.parse("2026-03-29T12:00:00+08:00") / 1000,
      activeHeroId: 0,
      currMerchantId: 0,
      battleTeam: {},
      merchant: { 1: [5], 2: [6] },
    },
  });
  await f.trigger("0 9 * * 0,1,3,4");
  assert.ok(!f.calls.includes("dungeon_buymerchant"));
  assert.ok(!f.calls.includes("fight_startdungeon"));
  assert.deepEqual(f.attempts(), []);
  assert.ok(f.messages().some((message) => message.includes("本期梦境")));
  assert.equal(f.history()[0]?.status, "succeeded");
});

test("a dream session must start in the current two-day period and remain stable", async (t) => {
  const { currentDreamSession } = await import("./dungeon.js");
  const now = Date.parse("2026-12-28T09:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const start = Date.parse("2026-12-27T00:00:00+08:00") / 1000;
  const profile = (beginTime?: number) => ({
    role: { dungeon: { beginTime } },
  });
  const send = async () => profile(start + 1);
  for (const x of [undefined, 0, start - 1, now / 1000 + 1])
    assert.equal(currentDreamSession(send, profile(x)), undefined);
  const current = currentDreamSession(send, profile(start));
  assert.ok(current);
  await assert.rejects(current("role_getroleinfo"), /Dream session changed/);
  t.mock.timers.tick(86400000);
  assert.equal(currentDreamSession(send, profile(start + 1)), undefined);
  await assert.rejects(current("dungeon_buymerchant"), /Dream day changed/);
});

test("default 10-chest batch opens ten once without opt-in and records the receipt", async (t) => {
  const f = await setup(
    t,
    "07:59",
    {
      "daily.openBoxes3": true,
      "daily.openBoxType": "wood",
      "daily.loginOnce": true,
    },
    [
      ["daily.openBoxes3", morning],
      ["daily.loginOnce", "59 7 * * *"],
    ],
  );
  f.player.items[2001] = 120;
  await f.trigger("59 7 * * *");
  assert.ok(!f.calls.includes("item_openbox"));
  t.mock.timers.tick(60000);
  await f.trigger(morning);
  await f.trigger(morning);
  assert.equal(f.player.items[2001], 110);
  assert.deepEqual(
    f.calls.filter((c) => c === "item_openbox"),
    ["item_openbox"],
  );
  const receipts = f.db.select().from(operations).all();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]!.receipt.requestedCount, 10);
  assert.equal(receipts[0]!.receipt.status, "responded");
  assert.ok(
    f
      .messages()
      .some((m) => m.includes("消耗 10 个") && m.includes("目标已达成")),
  );
  assert.equal(f.history().at(-1)?.status, "succeeded");
});

test("unknown keys persisted in role_settings are stripped on read so scheduling never halts", async (t) => {
  const f = await setup(
    t,
    "08:00",
    {
      "daily.friendGold": true,
    },
    [["daily.friendGold", morning]],
  );
  // Simulate stray/legacy key persisted directly in role_settings.settings JSON
  const raw = f.db.$client
    .prepare("select settings from role_settings limit 1")
    .pluck()
    .get() as string;
  const corrupted = {
    ...(JSON.parse(raw) as Record<string, unknown>),
    "daily.woodenChestBatchSize": 10,
    "legacy.unknownFlag": true,
  };
  f.db.$client
    .prepare("update role_settings set settings = ?")
    .run(JSON.stringify(corrupted));

  // Reading via API and dispatching scheduled tasks must both succeed without ZodError
  const loaded = (await f.a.call(f.path, 200, undefined, "GET")) as {
    values: Record<string, unknown>;
  };
  assert.equal(loaded.values["daily.friendGold"], true);
  assert.equal("daily.woodenChestBatchSize" in loaded.values, false);
  assert.equal("legacy.unknownFlag" in loaded.values, false);

  await f.trigger(morning);
  assert.ok(f.calls.includes("friend_batch"));
  assert.equal(f.history().length, 1);
  assert.equal(f.history()[0]?.status, "succeeded");
});

test("dispatch failure logs include roleId and safe error summary instead of bare 调度失败", async (t) => {
  const f = await setup(
    t,
    "08:00",
    {
      "daily.friendGold": true,
    },
    [["daily.friendGold", morning]],
  );
  // Corrupt a known key's type so RoleSettingsSchema still rejects it even after unknown-key stripping
  const raw = f.db.$client
    .prepare("select settings from role_settings limit 1")
    .pluck()
    .get() as string;
  const invalidKnown = {
    ...(JSON.parse(raw) as Record<string, unknown>),
    "daily.openBoxType": "invalid_chest_type",
  };
  f.db.$client
    .prepare("update role_settings set settings = ?")
    .run(JSON.stringify(invalidKnown));

  const logged: unknown[][] = [];
  const origError = f.a.app.log.error.bind(f.a.app.log);
  f.a.app.log.error = ((...args: unknown[]) => {
    logged.push(args);
    return (origError as (...a: unknown[]) => unknown)(...args);
  }) as typeof f.a.app.log.error;

  await f.trigger(morning);
  assert.equal(f.history().length, 0);
  assert.ok(logged.length >= 1, "expected dispatch error log");
  const joined = logged.map((entry) => JSON.stringify(entry)).join("\n");
  assert.match(joined, /调度失败/);
  assert.match(joined, /roleId/);
  assert.match(joined, /ZodError|invalid_value|daily\.openBoxType/);
});

test("scheduled daily wrap-up claims completed points and chests, records receipts, and updates daily snapshot", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T08:00:00+08:00"),
  });
  const db = openDatabase(":memory:");
  db.insert(systemTaskSchedules)
    .values([
      {
        taskKey: "daily.openBoxes3",
        cronExpression: morning,
        enabled: true,
        updatedAt: new Date().toISOString(),
      },
      {
        taskKey: "daily.friendGold",
        cronExpression: morning,
        enabled: true,
        updatedAt: new Date().toISOString(),
      },
    ])
    .run();
  const dailyTime = Date.parse("2026-12-28T00:00:00+08:00") / 1000;
  const player = {
    ...sampleRole(),
    gold: 1000,
    items: { ...sampleRole().items, 2001: 20 },
    dailyTask: {
      dailyTime,
      weekTime: dailyTime,
      dailyPoint: 0,
      weekPoint: 80,
      complete: { "1": 1 } as Record<string, number>,
      dailyReward: {} as Record<string, boolean>,
      weekReward: {} as Record<string, boolean>,
    },
  };
  const configBody = Buffer.from(
    JSON.stringify({
      COMMIT_ID: "v-e2e-1",
      DailyTaskConf: {
        "1": { id: 1, completeCondition: 1, completeValue: 1 },
        "3": { id: 3, completeCondition: 3, completeValue: 3 },
        "7": { id: 7, completeCondition: 7, completeValue: 3 },
      },
      DayLimitConf: {
        "1": { id: 1, limit: 20 },
        "2": { id: 2, limit: 40 },
      },
      WeekLimitConf: {
        "1": { id: 1, limit: 100 },
      },
    }),
  );
  const condByTaskId = new Map([
    [1, "1"],
    [3, "3"],
    [7, "7"],
  ]);
  const a = await fixture(t, undefined, {
    db,
    dailyConfigTransport: async () => ({
      status: 200,
      headers: {},
      body: configBody,
    }),
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async connect() {},
      async sendCommand(_id, { command, payload }) {
        if (command === "role_getroleinfo")
          return { command, ok: true, data: { role: structuredClone(player) } };
        if (command === "system_getdatabundlever")
          return { command, ok: true, data: { dataBundleVer: "v-e2e-1" } };
        if (command === "item_openbox") {
          const n = Number(payload?.number);
          player.items[2001]! -= n;
          player.dailyTask.complete["7"] =
            (player.dailyTask.complete["7"] ?? 0) + n;
          return { command, ok: true, data: {} };
        }
        if (command === "friend_batch") {
          player.dailyTask.complete["3"] = 3;
          return { command, ok: true, data: {} };
        }
        if (command === "task_claimdailypoint") {
          const cond = condByTaskId.get(Number(payload?.taskId))!;
          player.dailyTask.complete[cond] = -1;
          player.dailyTask.dailyPoint += 10;
          player.dailyTask.weekPoint += 10;
          return { command, ok: true, data: {} };
        }
        if (command === "task_claimdailyreward") {
          player.dailyTask.dailyReward[String(payload?.rewardId)] = true;
          return {
            command,
            ok: true,
            data: { reward: [{ type: 2, value: 20 }] },
          };
        }
        if (command === "task_claimweekreward") {
          player.dailyTask.weekReward[String(payload?.rewardId)] = true;
          return {
            command,
            ok: true,
            data: { reward: [{ type: 3, itemId: 1001, value: 1 }] },
          };
        }
        return { command, ok: true, data: {} };
      },
    },
  })();
  await a.call("register", 200, account());
  const { id } = RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "WrapUp",
      server: "1",
      rawToken: key(),
      autoTaskEnabled: true,
    }),
  );
  await a.saveSettings("/roles/" + id + "/settings", {
    values: {
      "daily.openBoxes3": true,
      "daily.openBoxType": "wood",
      "daily.friendGold": true,
    },
  });
  const timer = [...cron.getTasks().values()].find(
    (entry) => entry.getPattern() === morning,
  );
  assert.ok(timer);
  await timer.execute();
  await next();

  const history = db.select().from(runs).all();
  assert.equal(history[0]?.status, "succeeded", history[0]?.summary ?? "");
  const receipts = db.select().from(operations).all();
  assert.deepEqual(
    receipts.map((r) => r.receipt.command),
    [
      "item_openbox",
      "task_claimdailypoint",
      "task_claimdailypoint",
      "task_claimdailypoint",
      "task_claimdailyreward",
      "task_claimweekreward",
    ],
  );
  const status = (await a.call(
    "/tasks/roles/" + id + "/daily-status",
    200,
    undefined,
    "GET",
  )) as { items: Array<{ key: string; claimState: string }> };
  for (const keyName of [
    "daily.loginOnce",
    "daily.friendGold",
    "daily.openBoxes3",
  ]) {
    assert.equal(
      status.items.find((item) => item.key === keyName)?.claimState,
      "claimed",
    );
  }
});

test("a rate-limited role query backs off once without replaying a write", async (t) => {
  const f = await setup(
    t,
    "08:00",
    { "daily.openBoxes3": true, "daily.openBoxType": "wood" },
    [["daily.openBoxes3", morning]],
  );
  f.player.items[2001] = 20;
  f.failReadAfter.set(
    "item_openbox",
    "游戏服务拒绝请求（操作太快，请稍后再试）",
  );
  await f.trigger(morning);
  assert.equal(f.failReadAfter.size, 0);
  assert.ok(f.messages().some((text) => text.includes("仅重试本次查询")));
  assert.equal(f.history()[0]?.status, "succeeded", f.messages().join(" | "));
  assert.equal(f.calls.filter((cmd) => cmd === "item_openbox").length, 1);
  assert.equal(f.player.items[2001], 10);
});

for (const claimDue of [false, true]) {
  test("hangup extend runs 4 times right after each hang-up claim and never before: " + claimDue, async (t) => {
    const f = await setup(t, "08:00", {
      "daily.claimHangup": true,
      "daily.hangupDuration": "6h5m",
      "daily.dailyDeal": true,
      "other.claimHangupMilestone": true,
      "other.claimMail": true,
    }, [
      ["daily.dailyDeal", morning],
      ["daily.claimHangup", claimDue ? morning : hangup],
      ["other.claimHangupMilestone", morning],
      ["other.claimMail", morning],
    ]);
    f.db.update(roles).set({ gameRoleId: "7001" }).run();
    const path = f.path + "/automation";
    const approval = AutomationApprovalSchema.parse(await f.a.call(path, 200, undefined, "GET"));
    await f.a.call(path, 200, {
      expectedGameRoleId: approval.gameRoleId,
      expectedSettingsUpdatedAt: approval.settingsUpdatedAt,
      expectedUpdatedAt: approval.updatedAt,
      grants: [],
      options: { "daily.hangupExtend": { maxPerDay: 2 } },
    }, "PUT");
    if (!claimDue) f.failReadAfter.set("discount_claimreward", "游戏服务拒绝请求（操作太快，请稍后再试）");
    await f.trigger(morning);
    assert.equal(f.history()[0]?.status, "succeeded", f.messages().join(" | "));
    assert.equal(f.calls.filter((cmd) => cmd === "discount_claimreward").length, 1);
    if (claimDue) {
      assert.equal(f.player.hangUp.hangUpTime, 43200);
      assert.equal(f.calls.filter((cmd) => cmd === "system_mysharecallback").length, 4);
      const claim = f.calls.indexOf("system_claimhangupreward");
      const extend = f.calls.indexOf("system_mysharecallback");
      assert.ok(claim >= 0 && claim < extend);
      assert.ok(extend < f.calls.indexOf("mail_claimallattachment"));
      // A second claim later the same day extends 4 times again.
      t.mock.timers.tick(8 * 3600_000);
      await f.trigger(morning);
      assert.equal(f.calls.filter((cmd) => cmd === "system_claimhangupreward").length, 2);
      assert.equal(f.calls.filter((cmd) => cmd === "system_mysharecallback").length, 8);
      assert.equal(f.player.hangUp.hangUpTime, 43200);
    } else {
      assert.equal(f.calls.indexOf("system_claimhangupreward"), -1);
      assert.equal(f.calls.filter((cmd) => cmd === "system_mysharecallback").length, 0);
      assert.ok(f.messages().some((m) => m.includes("仅重试本次查询")));
      // At 08:05 hangup timer: claim first, then 4 extends immediately after.
      t.mock.timers.tick(5 * 60_000);
      await f.trigger(hangup);
      assert.equal(f.player.hangUp.hangUpTime, 43200);
      assert.equal(f.calls.filter((cmd) => cmd === "system_claimhangupreward").length, 1);
      assert.equal(f.calls.filter((cmd) => cmd === "system_mysharecallback").length, 4);
      const claim = f.calls.indexOf("system_claimhangupreward");
      const extend = f.calls.indexOf("system_mysharecallback");
      assert.ok(claim >= 0 && claim < extend);
      // Skipping an unready claim does not trigger extra extends.
      t.mock.timers.tick(60_000);
      await f.trigger(hangup);
      assert.equal(f.calls.filter((cmd) => cmd === "system_claimhangupreward").length, 1);
      assert.equal(f.calls.filter((cmd) => cmd === "system_mysharecallback").length, 4);
      // At 16:05 hangup timer: second claim followed by 4 more extends.
      t.mock.timers.tick(8 * 3600_000 - 60_000);
      await f.trigger(hangup);
      assert.equal(f.calls.filter((cmd) => cmd === "system_claimhangupreward").length, 2);
      assert.equal(f.calls.filter((cmd) => cmd === "system_mysharecallback").length, 8);
      assert.equal(f.player.hangUp.hangUpTime, 43200);
    }
  });
}

test("daily.claimHangup5 triggers 4 extends once immediately after the 5th claim finishes", async (t) => {
  const f = await setup(t, "08:05", {
    "daily.claimHangup": true,
    "daily.claimHangup5": true,
    "daily.hangupDuration": "8h5m",
  }, [
    ["daily.claimHangup", hangup],
    ["daily.claimHangup5", hangup],
  ]);
  f.player.dailyTask.complete[5] = 4;
  f.db.update(roles).set({ gameRoleId: "7001" }).run();
  const path = f.path + "/automation";
  const approval = AutomationApprovalSchema.parse(await f.a.call(path, 200, undefined, "GET"));
  await f.a.call(path, 200, {
    expectedGameRoleId: approval.gameRoleId,
    expectedSettingsUpdatedAt: approval.settingsUpdatedAt,
    expectedUpdatedAt: approval.updatedAt,
    grants: [],
    options: { "daily.hangupExtend": { maxPerDay: 4 } },
  }, "PUT");
  await f.trigger(hangup);
  assert.equal(f.history()[0]?.status, "succeeded", f.messages().join(" | "));
  const claim = f.calls.lastIndexOf("system_claimhangupreward");
  const extend = f.calls.indexOf("system_mysharecallback");
  assert.ok(claim >= 0 && claim < extend);
  assert.equal(f.calls.filter((cmd) => cmd === "system_mysharecallback").length, 4);
  assert.equal(f.player.hangUp.hangUpTime, 43200);
});

test("the default Friday tower switches move together to Shanghai noon without replaying morning work", async (t) => {
  const f = await setup(t, "08:00", {
    "event.skinEnable": true, "event.skinUseItems": true, "daily.friendGold": true,
  }, [
    ["event.skinEnable", morning], ["event.skinUseItems", morning], ["daily.friendGold", morning],
  ]);
  const at = (stamp: string) => {
    const now = Date.parse(stamp + ":00+08:00");
    t.mock.timers.setTime(now);
    f.player.dailyTask.dailyTime = now / 1000;
  };
  at("2027-01-01T08:00");
  await f.trigger(morning);
  assert.ok(f.calls.includes("friend_batch"));
  assert.ok(!f.calls.includes("system_getdatabundlever"));
  const clock = (pattern: string) => [...cron.getTasks().values()].find((x) => x.getPattern() === pattern)!;
  const nonFriday = "0 8 * * 0-4,6", noon = "0 12 * * 5";
  assert.equal(clock(nonFriday).match(new Date()), false);
  at("2027-01-01T12:00");
  assert.equal(clock(noon).match(new Date()), true);
  await f.trigger(noon);
  await f.trigger(noon);
  assert.equal(f.calls.filter((c) => c === "system_getdatabundlever").length, 1);
  assert.equal(f.calls.filter((c) => c === "friend_batch").length, 1);
  assert.equal(f.history().length, 2);
  at("2027-01-02T08:00");
  assert.equal(clock(nonFriday).match(new Date()), true);
  await f.trigger(nonFriday);
  assert.equal(f.calls.filter((c) => c === "system_getdatabundlever").length, 2);
  assert.equal(f.calls.filter((c) => c === "friend_batch").length, 2);
  at("2027-01-02T12:00");
  assert.equal(clock(noon).match(new Date()), false);
  assert.ok(f.db.select().from(systemTaskSchedules).all().every((v) => v.cronExpression === morning));
});

test("disabled or explicitly timed tower schedules never acquire a default noon timer", async (t) => {
  const f = await setup(t, "13:15", { "event.skinEnable": true, "event.skinUseItems": true },
    [["event.skinEnable", "15 13 * * *"], ["event.skinUseItems", morning, false]]);
  assert.ok(![...cron.getTasks().values()].some((x) => x.getPattern() === "0 12 * * 5"));
  await f.trigger("15 13 * * *");
  assert.equal(f.calls.filter((c) => c === "system_getdatabundlever").length, 1);
});

for (const mode of ["missing", "manualDraw", "timeout", "disabled", "success", "nextDay"] as const) {
  test("the Shanghai 12:15 check only recovers unattempted morning draws: " + mode, async (t) => {
    const f = await setup(t, "08:00", {
      "event.gachaWorkshop": true, "daily.dailyDeal": true, "daily.blackMarket": true,
      "other.claimMail": true, "event.skinEnable": true,
    }, [
      [gachaKey, morning], ["daily.dailyDeal", morning], ["daily.blackMarket", "5 12 * * *"],
      ["other.claimMail", morning], ["event.skinEnable", morning],
    ], false, "2026-12-31");
    const start = Date.now();
    if (mode === "timeout") f.failure.set("gacha_drawreward", "指令超时");
    else if (mode !== "success") f.failure.set("discount_claimreward", "指令超时");
    await f.trigger(morning);
    assert.equal(f.history()[0]?.status, mode === "success" ? "succeeded" : "failed");
    assert.equal(f.attempts().includes(gachaKey), mode === "timeout" || mode === "success");
    f.failure.clear();
    f.calls.length = 0;
    if (mode === "manualDraw") f.player.statisticsTime["gacha:free"] = start / 1000 + 60;
    if (mode === "disabled")
      await f.a.saveSettings(f.path, { values: { "event.gachaWorkshop": false } });
    t.mock.timers.setTime(start + (mode === "nextDay" ? 86400000 : 0) + 255 * 60_000);
    await f.trigger(gachaCheckTime);
    await f.trigger(gachaCheckTime);
    if (mode === "missing") {
      assert.deepEqual(f.calls, ["role_getroleinfo", "system_getdatabundlever", "role_getroleinfo",
        "gacha_drawreward", "role_getroleinfo"]);
      assert.ok(f.messages().some((m) => m.includes("免费扭蛋已抽取 1 次")));
      assert.ok(f.attempts().includes(gachaKey));
    } else if (mode === "manualDraw") {
      assert.deepEqual(f.calls, ["role_getroleinfo"]);
      assert.ok(!f.attempts().includes(gachaKey));
    } else assert.deepEqual(f.calls, []);
    assert.ok(!f.calls.includes("store_purchase"));
    assert.ok(!f.calls.includes("towers_fight"));
  });
}

for (const enabled of [true, false]) {
  test((enabled ? "custom" : "disabled") + " gacha timer does not register a second check", async (t) => {
    await setup(t, "08:00", { "event.gachaWorkshop": true },
      [[gachaKey, enabled ? "15 10 * * *" : morning, enabled]]);
    assert.ok(![...cron.getTasks().values()].some((task) => task.getPattern() === gachaCheckTime));
  });
}
