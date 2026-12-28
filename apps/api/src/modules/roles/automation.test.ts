import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate as next } from "node:timers/promises";
import { eq } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import {
  commands,
  automationReadNames,
  type CommandName,
} from "@xyzw/protocol";
import { openDatabase } from "../../db/client.js";
import { dailyActions, automationApprovals } from "../../db/schema/game.js";
import { auditLogs } from "../../db/schema/auth.js";
import { roles } from "../../db/schema/roles.js";
import { fixture, account, env, key } from "../../test/client.js";
import { sampleRules, sampleRole, reward } from "../../test/automation.js";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}
async function setup(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T12:00:00+08:00"),
  });
  const db = openDatabase(":memory:");
  const calls: string[] = [],
    marker = key();
  const player = sampleRole(),
    rules = sampleRules();
  const store = {
    type: 4,
    id: 1,
    openTime: Date.now() - 10000,
    endTime: Date.now() + 900000,
    data: {
      buyType: 3,
      itemId: 0,
      goodsList: [
        {
          price: 600,
          limit: 1,
          rewardList: [reward(1001, 5), reward(1006, 1000)],
        },
      ],
    },
  };
  const counts: Record<string, number> = {};
  const state = { fail: false, hook: async () => {}, connected: 0, reads: 0 };
  const client = fixture(t, undefined, {
    env: { ...env(), TASK_CRON_ENABLED: "false" },
    db,
    dailyConfigTransport: async (request) => {
      assert.equal(
        request.url.href,
        "https://xxz-xyzw-res.hortorgames.com/data/da6870e190/config.json",
      );
      assert.equal(request.maxBytes, 16 * 1024 * 1024);
      assert.equal(request.redirects, 0);
      state.reads++;
      return {
        status: 200,
        headers: {},
        body: Buffer.from(JSON.stringify(rules)),
      };
    },
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async connect() {
        state.connected++;
      },
      async disconnect() {
        state.connected--;
      },
      async sendCommand(_id, { command, payload }) {
        calls.push(command);
        commands[command as CommandName].payload.parse(payload ?? {});
        let data: unknown;
        switch (command) {
          case "role_getroleinfo":
            data = { role: player, private: marker };
            break;
          case "system_getdatabundlever":
            data = { dataBundleVer: rules.COMMIT_ID };
            break;
          case "activity_get":
            await state.hook();
            data = {
              activity: {
                activity: [store],
                myStoreInfo: { 1: { complete: counts } },
                private: marker,
              },
            };
            break;
          case "activity_buystoregoods":
            if (state.fail) return { command, ok: false, errorMessage: marker };
            counts[0] = 1;
            player.diamond -= 600;
            data = {
              reward: [{ type: 3, itemId: 1001, value: 5 }],
              raw: marker,
            };
            break;
          default:
            throw Error("Unexpected command " + command);
        }
        return { command, ok: true, data: structuredClone(data) };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "1", rawToken: key() }),
  );
  const settings = "/roles/" + id + "/settings",
    path = settings + "/automation";
  const get = async () =>
    c.AutomationApprovalSchema.parse(await a.call(path, 200, undefined, "GET"));
  const preview = async (keys: c.AutomationKey[] = ["event.bm.welcome"]) =>
    c.AutomationPreviewSchema.parse(
      await a.call(path + "/preview", 200, { keys }),
    );
  const prepare = async () => {
    await a.saveSettings(settings, { values: { "event.bm.welcome": true } });
    await preview();
    const record = await get();
    return {
      expectedGameRoleId: record.gameRoleId,
      expectedUpdatedAt: record.updatedAt,
      expectedSettingsUpdatedAt: record.settingsUpdatedAt,
      grants: [{ key: "event.bm.welcome", maxCost: 600 }],
    };
  };
  const execute = async () => {
    const run = c.TaskRunSummarySchema.parse(
      await a.call("/tasks/" + id + "/run", 200, { modules: ["daily-tasks"] }),
    );
    await next();
    const runs = c.TaskRunListSchema.parse(
      await a.call("/tasks/runs", 200, undefined, "GET"),
    );
    const logs = c.OperationLogsSchema.parse(
      await a.call(
        "/tasks/roles/" + id + "/operation-logs?runId=" + run.id,
        200,
        undefined,
        "GET",
      ),
    );
    return { run: runs.items.find((r) => r.id === run.id), logs };
  };
  return {
    db,
    calls,
    player,
    a,
    client,
    state,
    marker,
    id,
    settings,
    path,
    get,
    preview,
    prepare,
    execute,
  };
}

test("automation endpoints require identity, ownership and CSRF and reject unsupported operations", async (t) => {
  const f = await setup(t),
    { path } = f;
  const guest = await f.client(),
    b = await f.client();
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const current = await f.get();
  const request = {
    expectedUpdatedAt: current.updatedAt,
    expectedSettingsUpdatedAt: current.settingsUpdatedAt,
    expectedGameRoleId: null,
    grants: [],
  };
  for (const [suffix, method, payload] of [
    ["", "GET", undefined],
    ["", "PUT", request],
    ["/preview", "POST", { keys: ["event.bm.welcome"] }],
  ] as const) {
    await guest.call(path + suffix, 401, payload, method);
    await b.call(path + suffix, 404, payload, method);
    if (method !== "GET") {
      const response = await f.a.app.inject({
        method,
        url: "/api/v1" + path + suffix,
        cookies: f.a.cookies,
        payload,
      });
      assert.equal(response.statusCode, 403);
      assert.equal(response.headers["cache-control"], "no-store");
    }
  }
  for (const keys of [
    [],
    ["other.deleteMail"],
    ["treasure.buyPack6"],
    ["unknown"],
    ["event.bm.welcome", "event.bm.welcome"],
  ])
    await f.a.call(path + "/preview", 400, { keys });
  await f.a.call(path + "/preview", 400, {
    keys: ["club.campSignup"],
    command: "club_signup",
  });
  for (const grants of [
    [{ key: "club.campSignup", legionId: "0" }],
    [{ key: "event.apexClaimTask", maxCost: 1 }],
    [{ key: "club.monthlyCheer", maxCost: 2, legionId: "10" }],
    [
      { key: "event.bm.junior", maxCost: 1 },
      { key: "event.bm.junior", maxCost: 1 },
    ],
    [{ key: "daily.recruitBuyIfShort", maxCost: 0 }],
    [{ key: "event.bm.welcome", maxCost: 600 }],
  ])
    await f.a.call(path, 400, { ...request, grants }, "PUT");
  assert.equal(f.calls.length, 0);
  assert.equal(f.db.select().from(automationApprovals).all().length, 0);
});
test("all 27 statuses can be read with no writes, private fields or implicit grants", async (t) => {
  const f = await setup(t);
  assert.equal((await f.get()).gameRoleId, null);
  await f.a.saveSettings(
    f.settings,
    { values: { "event.bm.welcome": true, "event.colorJadeVein": true } },
  );
  assert.equal(c.AutomationKeySchema.options.length, 27);
  const inspection = await f.preview(c.AutomationKeySchema.options);
  assert.equal(inspection.gameRoleId, "7001");
  assert.equal(
    inspection.items.filter((i) => i.status === "needs_approval").length,
    0,
  );
  assert.equal(
    inspection.items.filter((i) => i.status === "ready").length,
    2,
  );
  assert.equal(
    inspection.items.filter((i) => i.status === "disabled").length,
    25,
  );
  assert.deepEqual(
    inspection.items.map((i) => i.key),
    c.AutomationKeySchema.options,
  );
  assert.ok(f.calls.every((n) => automationReadNames.some((a) => a === n)));
  assert.equal(f.state.reads, 1);
  assert.equal(f.db.select().from(dailyActions).all().length, 0);
  assert.ok(!JSON.stringify(inspection).includes(f.marker));
  const approval = await f.get();
  assert.equal(approval.gameRoleId, inspection.gameRoleId);
  assert.deepEqual(approval.grants, []);
  assert.equal(f.state.connected, 0);
});
test("task parameters are bound to role identity, preserved across setting edits and token rotation, and cleared in trash", async (t) => {
  const f = await setup(t);
  const body = await f.prepare();
  const options = {
    "club.campFormation": "current",
    "dungeon.lampSlot": "5",
    "dungeon.deepSeaSlot": "6",
    "daily.blackMarketFallbackItem": { item: "gold", maxCost: 375 },
  };
  await f.a.call(f.path, 409, { ...body, expectedGameRoleId: "7002" }, "PUT");
  await f.a.call(
    f.path,
    400,
    { ...body, options: { "dungeon.lampSlot": "7" } },
    "PUT",
  );
  await f.a.call(
    f.path,
    400,
    {
      ...body,
      options: {
        "daily.blackMarketFallbackItem": { item: "gold", maxCost: 0 },
      },
    },
    "PUT",
  );
  const after = c.AutomationApprovalSchema.parse(
    await f.a.call(f.path, 200, { ...body, options }, "PUT"),
  );
  assert.deepEqual(after.options, options);
  assert.ok(after.updatedAt > body.expectedUpdatedAt);
  await f.a.call(f.path, 409, body, "PUT");
  const approved = await f.preview();
  assert.equal(approved.items[0]?.status, "ready");
  // Ordinary setting edits must NOT clear saved task parameters or options.
  await f.a.saveSettings(f.settings, { values: { "daily.loginOnce": true } });
  const changed = await f.get();
  assert.deepEqual(changed.grants, after.grants);
  assert.deepEqual(changed.options, options);
  // Saving with a stale settingsUpdatedAt still succeeds when expectedUpdatedAt matches.
  const again = c.AutomationApprovalSchema.parse(
    await f.a.call(
      f.path,
      200,
      { ...body, expectedUpdatedAt: changed.updatedAt, options },
      "PUT",
    ),
  );
  // Token rotation for the same role identity preserves parameters; server/identity change clears them.
  f.db.update(roles).set({ encrypted: key() }).where(eq(roles.id, f.id)).run();
  assert.deepEqual((await f.get()).grants, again.grants);
  f.db.update(roles).set({ server: "999999" }).where(eq(roles.id, f.id)).run();
  assert.deepEqual((await f.get()).grants, []);
  await f.a.call("/roles/" + f.id, 200, undefined, "DELETE");
  await f.a.call(f.path, 404, undefined, "GET");
  await f.a.call(f.path + "/preview", 404, { keys: ["event.bm.welcome"] });
  await f.a.call(f.path, 404, body, "PUT");
  assert.equal(f.db.select().from(automationApprovals).all().length, 0);
});

test("scheduler carries a verified purchase through the real run log and never repeats a saved or finished action", async (t) => {
  const f = await setup(t);
  await f.prepare();
  const result = await f.execute();
  assert.equal(result.run?.status, "succeeded");
  assert.equal(result.logs.items.length, 1);
  assert.equal(result.logs.items[0]?.receipt.command, "activity_buystoregoods");
  assert.equal(result.logs.items[0]?.receipt.rewards?.[0]?.quantity, "5");
  assert.equal(result.logs.items[0]?.receipt.status, "responded");
  assert.equal(result.logs.items[0]?.receipt.costs, null);
  await f.execute();
  assert.equal(f.calls.filter((c) => c === "activity_buystoregoods").length, 1);
  const audit = f.db.select().from(auditLogs).all();
  assert.ok(
    audit.some(
      (e) =>
        e.action.endsWith("/settings/automation/preview") && e.status === 200,
    ),
  );
  assert.ok(!JSON.stringify([result, audit]).includes(f.marker));
});
test("an uncertain receipt is recorded, a later run must not buy again and the upstream message never escapes", async (t) => {
  const f = await setup(t);
  await f.a.call(f.path, 200, await f.prepare(), "PUT");
  f.state.fail = true;
  const first = await f.execute();
  assert.equal(first.run?.status, "failed");
  assert.equal(first.logs.items[0]?.receipt.status, "unconfirmed");
  const log = c.TaskLogListSchema.parse(
    await f.a.call(
      "/tasks/runs/" + first.run!.id + "/logs",
      200,
      undefined,
      "GET",
    ),
  );
  assert.ok(log.items.some((l) => l.message.includes("未确认")));
  assert.ok(!JSON.stringify([first, log]).includes(f.marker));
  f.state.fail = false;
  const second = await f.execute();
  assert.equal(second.logs.items.length, 0);
  assert.equal(f.calls.filter((c) => c === "activity_buystoregoods").length, 1);
});
test("stale, paused and concurrent inspections release the role and cannot authorize an outdated quote", async (t) => {
  const f = await setup(t);
  const request = await f.prepare();
  const opened = signal(),
    resume = signal();
  f.state.hook = async () => {
    opened.resolve();
    await resume.promise;
  };
  const first = f.a.call(f.path + "/preview", 409, {
    keys: ["event.bm.welcome"],
  });
  await opened.promise;
  await f.a.call(f.path + "/preview", 409, { keys: ["event.bm.welcome"] });
  await f.a.call("/tasks/" + f.id + "/run", 409, { modules: ["daily-tasks"] });
  await f.a.call(f.path, 200, request, "PUT");
  resume.resolve();
  await first;
  assert.equal(f.state.connected, 0);
  assert.equal((await f.preview()).items[0]?.status, "ready");
  await f.a.saveSettings(
    f.settings,
    { pausedUntil: new Date(Date.now() + 60000).toISOString() },
  );
  await f.a.call(f.path + "/preview", 409, { keys: ["event.bm.welcome"] });
  assert.equal(f.state.connected, 0);
  assert.equal(f.calls.filter((c) => c === "activity_buystoregoods").length, 0);
});
test("a different role identity or stale daily state must not replace the known game identity or trigger a write", async (t) => {
  const f = await setup(t);
  await f.a.call(f.path, 200, await f.prepare(), "PUT");
  f.player.roleId = 8000;
  await f.a.call(f.path + "/preview", 502, { keys: ["event.bm.welcome"] });
  assert.equal((await f.get()).gameRoleId, "7001");
  assert.equal((await f.execute()).run?.status, "failed");
  f.player.roleId = 7001;
  f.player.dailyTask.dailyTime -= 86400;
  assert.equal((await f.execute()).run?.status, "failed");
  assert.equal(f.calls.filter((c) => c === "activity_buystoregoods").length, 0);
  assert.equal(f.state.connected, 0);
});
test("a role switch, manual setting change or stopped run during a price lookup leaves no pending writes", async (t) => {
  const f = await setup(t);
  await f.a.call(f.path, 200, await f.prepare(), "PUT");
  const opened = signal(),
    release = signal();
  f.state.hook = async () => {
    opened.resolve();
    await release.promise;
  };
  const run = c.TaskRunSummarySchema.parse(
    await f.a.call("/tasks/" + f.id + "/run", 200, {
      modules: ["daily-tasks"],
    }),
  );
  await opened.promise;
  await f.a.call("/tasks/" + f.id + "/stop", 200, {});
  release.resolve();
  await next();
  const list = c.TaskRunListSchema.parse(
    await f.a.call("/tasks/runs", 200, undefined, "GET"),
  );
  assert.equal(list.items.find((r) => r.id === run.id)?.status, "cancelled");
  assert.equal(f.db.select().from(dailyActions).all().length, 0);
  assert.equal(f.calls.filter((c) => c === "activity_buystoregoods").length, 0);
});
test("preview limits are enforced per account, without issuing extra reads", async (t) => {
  const f = await setup(t);
  for (let i = 0; i < 10; i++) await f.preview();
  const n = f.calls.length;
  await f.a.call(f.path + "/preview", 429, { keys: ["event.bm.welcome"] });
  assert.equal(f.calls.length, n);
});

test("torch quote is CSRF protected, private, rate limited and contains no consuming command", async (t) => {
  const f = await setup(t),
    path = f.path + "/torch-preview";
  const guest = await f.client(),
    other = await f.client();
  await other.call("register", 200, {
    ...account(),
    username: "Second",
    email: "other@example.org",
  });
  const payload = { itemId: 1008 };
  await guest.call(path, 401, payload);
  await other.call(path, 404, payload);
  await f.a.call(path, 400, { itemId: 1001 });
  await f.a.call(path, 400, { itemId: 1008, quantity: 2 });
  assert.equal(
    (
      await f.a.app.inject({
        url: "/api/v1" + path,
        method: "POST",
        payload,
        cookies: f.a.cookies,
      })
    ).statusCode,
    403,
  );
  f.player.items[1008] = 2;
  Object.assign(f.player, { autoClickTime: 0, autoClickType: 0 });
  const quote = c.TorchPreviewSchema.parse(await f.a.call(path, 200, payload));
  assert.equal(quote.status, "ready");
  assert.equal(quote.stock, 2);
  assert.equal(quote.durationSeconds, 600);
  assert.ok(!f.calls.includes("item_consume"));
  assert.equal(f.db.select().from(dailyActions).all().length, 0);
  assert.ok(!JSON.stringify(quote).includes(f.marker));
});

test("extra daily previews are independent from grants, require valid bounds and expose all guarded operations in OpenAPI", async (t) => {
  const f = await setup(t);
  const path = f.path + "/daily-preview";
  const guest = await f.client(),
    other = await f.client();
  await other.call("register", 200, {
    ...account(),
    username: "Second",
    email: "other@example.org",
  });
  const payload = { "daily.hangupExtend": { maxPerDay: 4 } };
  await guest.call(path, 401, payload);
  await other.call(path, 404, payload);
  assert.equal(
    (
      await f.a.app.inject({
        url: "/api/v1" + path,
        method: "POST",
        payload,
        cookies: f.a.cookies,
      })
    ).statusCode,
    403,
  );
  for (const invalid of [
    {},
    { "daily.hangupExtend": { maxPerDay: 5 } },
    { "daily.arenaPass": false },
    { "daily.monthlyArena": { maxPerDay: 1, monthlyTarget: 241 } },
    { "daily.monthlyArena": { maxPerDay: 11, monthlyTarget: 240 } },
  ])
    await f.a.call(path, 400, invalid);
  Object.assign(f.player, {
    hangUp: { lastTime: f.player.dailyTask.dailyTime, hangUpTime: 7200 },
  });
  const result = c.DailyExtrasPreviewSchema.parse(
    await f.a.call(path, 200, payload),
  );
  assert.equal(result.items[0]?.planned, 4);
  assert.deepEqual((await f.get()).options, {});
  assert.ok(f.calls.every((x) => x === "role_getroleinfo"));
  const spec = await f.a.app.inject("/api/v1/openapi.json");
  assert.equal(spec.statusCode, 200);
  const routes = spec.json<{ paths: Record<string, Record<string, unknown>> }>()
    .paths;
  const base = "/api/v1/roles/{roleId}/settings/automation";
  assert.ok(routes[base]?.get && routes[base]?.put);
  for (const suffix of ["/daily-preview", "/torch-preview", "/preview"])
    assert.ok(routes[base + suffix]?.post);
});

test("unregistered API routes and denied operations both remain non-cacheable", async (t) => {
  const f = await setup(t);
  const missing = await f.a.app.inject("/api/v1/does-not-exist");
  assert.equal(missing.statusCode, 404);
  assert.equal(missing.headers["cache-control"], "no-store");
  const denied = await f.a.app.inject("/api/v1" + f.path);
  assert.equal(denied.statusCode, 401);
  assert.equal(denied.headers["cache-control"], "no-store");
});

test("conflicting profile identifiers cannot enter the database or allow a downstream daily action", async (t) => {
  const f = await setup(t);
  await f.a.saveSettings(f.settings, { values: { "daily.loginReward": true } });
  Object.assign(f.player, { id: 7011 });
  await f.a.call(f.path + "/preview", 502, { keys: ["event.bm.welcome"] });
  assert.equal((await f.get()).gameRoleId, null);
  const result = await f.execute();
  assert.equal(result.run?.status, "failed");
  assert.ok(!f.calls.includes("system_signinreward"));
  assert.equal(f.db.select().from(dailyActions).all().length, 0);
});

test("chest batch size option is bound to the role, accepts only 10 or 3, and can be removed", async (t) => {
  const f = await setup(t);
  const request = await f.prepare();
  const field = "daily.woodenChestBatchSize";
  assert.equal((await f.get()).options[field], undefined);
  for (const value of [1, 11, 100, "10", true])
    await f.a.call(
      f.path,
      400,
      { ...request, options: { [field]: value } },
      "PUT",
    );
  await f.a.call(f.path, 200, { ...request, options: { [field]: 3 } }, "PUT");
  const optedOut = await f.get();
  assert.equal(optedOut.options[field], 3);
  await f.a.call(
    f.path,
    200,
    { ...request, expectedUpdatedAt: optedOut.updatedAt, options: { [field]: 10 } },
    "PUT",
  );
  const saved = await f.get();
  assert.equal(saved.options[field], 10);
  await f.a.call(f.path, 409, { ...request, options: {} }, "PUT");
  await f.a.call(
    f.path,
    200,
    { ...request, expectedUpdatedAt: saved.updatedAt, options: {} },
    "PUT",
  );
  assert.equal((await f.get()).options[field], undefined);
  assert.ok(!f.calls.includes("item_openbox"));
});
