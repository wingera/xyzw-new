import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import * as c from "@xyzw/contracts";
import { commands, type CommandName } from "@xyzw/protocol";
import { fixture, account, env, key } from "../../test/client.js";
import { openDatabase } from "../../db/client.js";
import { changes } from "../../db/schema/game.js";
import { runs, logs } from "../../db/schema/workbench.js";
import { roles } from "../../db/schema/roles.js";
import { eq } from "drizzle-orm";

async function setup(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T15:59:58Z"),
  });
  const db = openDatabase(":memory:"),
    calls: string[] = [];
  const state: {
    version: string;
    complete: Record<string, number>;
    rows: unknown;
    role: Record<string, unknown>;
    failureAt: number;
    midnight: boolean;
    badConfig: boolean;
  } = {
    version: "test_20",
    complete: { 1: -1, 2: 1, 3: 0, 4: 2, 7: 3, 13: 1 },
    rows: [
      { id: 8, completeCondition: 13, completeValue: 1 },
      { id: 7, completeCondition: 7, completeValue: 5 },
    ],
    role: {
      diamond: 10,
      gold: 750,
      coin: 0,
      items: { 1033: 15, 1034: 2, 1013: 27, 1019: 38 },
    },
    failureAt: 0,
    midnight: false,
    badConfig: false,
  };
  let boxes = 100,
    tickets = 50;
  let downloads = 0,
    opens = 0;
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async sendCommand(_, { command, payload }) {
      calls.push(command);
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: unknown = {};
      switch (command) {
        case "system_getdatabundlever":
          data = { dataBundleVer: state.version };
          break;
        case "role_getroleinfo":
          data = {
            role: {
              ...state.role,
              items: Array.isArray(state.role.items)
                ? state.role.items
                : {
                    ...(state.role.items as object),
                    2001: boxes,
                    1001: tickets,
                  },
              dailyTask: {
                dailyTime: Math.floor(Date.now() / 1000),
                complete: state.complete,
              },
            },
          };
          break;
        case "item_openbox": {
          opens++;
          boxes -= Number(payload?.number);
          if (state.failureAt === opens)
            return { command, ok: false, errorMessage: "指令超时" };
          data = {
            success: true,
            reward: [
              { type: 3, itemId: 1033, value: 2 },
              {
                type: 52,
                itemId: 100001,
                value: 9007199254740993n,
                private: "omit-me",
              },
              { type: 3, itemId: 1019, value: 1 },
            ],
            cost: [{ type: 3, itemId: 2001, value: payload?.number }],
          };
          break;
        }
        case "hero_recruit":
          tickets -= Number(payload?.recruitNumber);
          data = { role: { items: { 1001: 8 } } };
          break;
        case "mail_claimallattachment":
          data = { reward: [{ type: 3, itemId: 1034, value: "5" }] };
          break;
      }
      return { command, ok: true, data };
    },
  };
  const client = fixture(t, undefined, {
    db,
    env: { ...env(), TASK_CRON_ENABLED: "false" },
    adapter,
    dailyConfigTransport: async (request) => {
      assert.equal(
        request.url.href,
        "https://xxz-xyzw-res.hortorgames.com/data/" +
          state.version +
          "/config.json",
      );
      assert.equal(request.redirects, 0);
      downloads++;
      if (state.midnight) t.mock.timers.tick(3000);
      return {
        status: state.badConfig ? 503 : 200,
        headers: {},
        body: Buffer.from(JSON.stringify({ DailyTaskConf: state.rows })),
      };
    },
  });
  const a = await client(),
    b = await client(),
    guest = await client();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "OtherUser",
    email: "other@example.org",
  });
  const add = async (name: string) =>
    c.RoleSummarySchema.parse(
      await a.call("/roles", 200, { name, server: "S1", rawToken: key() }),
    ).id;
  const id = await add("甲"),
    other = await add("乙"),
    game = "/game/roles/" + id,
    task = "/tasks/roles/" + id;
  const daily = async (q = "") =>
    c.DailyStatusSchema.parse(
      await a.call(task + "/daily-status" + q, 200, undefined, "GET"),
    );
  const refreshDaily = async (verifyRewards = false) =>
    c.DailyStatusSchema.parse(
      await a.call(task + "/daily-status/refresh", 200, { verifyRewards }),
    );
  const sample = async () =>
    c.ResourcesSchema.parse(
      await a.call(game + "/resources/refresh", 200, {}),
    );
  const history = async (q = "") =>
    c.ResourceLogsSchema.parse(
      await a.call(game + "/resource-logs" + q, 200, undefined, "GET"),
    );
  const receipts = async (q = "") =>
    c.OperationLogsSchema.parse(
      await a.call(task + "/operation-logs" + q, 200, undefined, "GET"),
    );
  const action = async (body: c.RoleAction) =>
    c.ActionResponseSchema.parse(await a.call(game + "/actions", 200, body));
  return {
    a,
    b,
    guest,
    id,
    other,
    game,
    task,
    db,
    state,
    daily,
    refreshDaily,
    sample,
    history,
    receipts,
    action,
    calls,
    downloads: () => downloads,
  };
}
test("C2 progress separates claimed, reference completion, confirmed eligibility, zero and absent counters", async (t) => {
  const { daily, refreshDaily, downloads, calls, id, state } = await setup(t);
  const empty = await daily();
  assert.equal(empty.roleId, id);
  assert.equal(empty.sampledAt, null);
  assert.deepEqual(empty.items, []);
  const base = await refreshDaily();
  assert.equal(
    base.items.find((x) => x.condition === 13)?.claimState,
    "reached",
  );
  assert.equal(downloads(), 0);
  const checked = await refreshDaily(true);
  assert.equal(checked.configVersion, state.version);
  const get = (n: number) => checked.items.find((x) => x.condition === n)!;
  assert.deepEqual(
    [get(1).claimState, get(1).progress, get(1).status],
    ["claimed", null, "done"],
  );
  assert.deepEqual([get(13).claimState, get(13).rewardId], ["claimable", 8]);
  assert.deepEqual([get(7).claimState, get(7).rewardId], ["reached", null]);
  assert.deepEqual([get(3).claimState, get(3).progress], ["incomplete", 0]);
  assert.deepEqual([get(5).claimState, get(5).progress], ["unknown", null]);
  await refreshDaily(true);
  assert.equal(downloads(), 1);
  assert.ok(
    calls.every((x) =>
      ["system_getdatabundlever", "role_getroleinfo"].includes(x),
    ),
  );
  t.mock.timers.tick(3000);
  assert.deepEqual((await daily()).items, []);
  assert.deepEqual(await daily("?date=2026-12-15"), checked);
});
test("C2 reward verification rejects ambiguous, stale, unmatched or unavailable configuration", async (t) => {
  const { daily, refreshDaily, state, a, task, downloads } = await setup(t);
  await a.call(
    task + "/daily-status?verifyRewards=true",
    400,
    undefined,
    "GET",
  );
  await a.call(task + "/daily-status?refresh=true", 400, undefined, "GET");
  await a.call(task + "/daily-status/refresh", 400, {
    date: "2026-12-14", verifyRewards: true,
  });
  const read = () => refreshDaily(true);
  state.version = "../bad";
  assert.equal((await read()).configVersion, null);
  assert.equal(downloads(), 0);
  state.version = "v2";
  state.badConfig = true;
  assert.equal((await read()).configVersion, null);
  state.badConfig = false;
  state.rows = [
    { id: 8, completeCondition: 13, completeValue: 1 },
    { id: 9, completeCondition: 13, completeValue: 1 },
  ];
  assert.equal((await read()).configVersion, null);
  state.rows = { 8: { id: 8, completeCondition: 13, completeValue: 1 } };
  assert.equal((await read()).configVersion, "v2");
  assert.equal((await refreshDaily()).configVersion, null);
  state.version = "v3";
  state.midnight = true;
  await a.call(task + "/daily-status/refresh", 409, { verifyRewards: true });
  assert.deepEqual((await daily()).items, []);
});
test("snapshot GETs avoid game reads and incidental resource reads retain unchanged daily verification", async (t) => {
  const { daily, refreshDaily, sample, state, a, b, guest, game, task, calls } = await setup(t);
  const resources = game + "/resources";
  assert.equal(await a.call(resources, 200, undefined, "GET"), null);
  for (const path of [task + "/daily-status/refresh", resources + "/refresh"]) {
    await guest.call(path, 401, {});
    await b.call(path, 404, {});
    const missingCsrf = await a.app.inject({
      method: "POST", url: "/api/v1" + path, payload: {}, cookies: a.cookies,
    });
    assert.equal(missingCsrf.statusCode, 403);
  }
  assert.deepEqual(calls, []);
  const verified = await refreshDaily(true);
  const observed = await sample();
  const count = calls.length;
  assert.equal((await daily()).configVersion, verified.configVersion);
  assert.deepEqual(await a.call(resources, 200, undefined, "GET"), observed);
  assert.equal(calls.length, count);
  state.complete[13] = -1;
  await sample();
  const changed = await daily();
  assert.equal(changed.configVersion, null);
  assert.equal(changed.items.find((item) => item.condition === 13)?.claimState, "claimed");
});
test("C2 coin, shell, pearl sources preserve zero, gaps and conflicts across role summary reads", async (t) => {
  const { a, id, state, sample, history } = await setup(t);
  const first = await sample();
  assert.deepEqual(first.sources, {
    "salty-fish-coin": "coin",
    "spirit-shell": "item",
    "fish-pearl": "item",
  });
  assert.equal(first.items.find((x) => x.key === "salty-fish-coin")?.value, 0);
  state.role = {
    diamond: 10,
    gold: 750,
    coin: 5,
    saltyFishCoin: 8,
    spiritShell: 4,
    items: { 1033: 5, 1019: 9 },
  };
  const unknown = await sample();
  assert.deepEqual(unknown.sources, {
    "salty-fish-coin": "conflict",
    "spirit-shell": "conflict",
    "fish-pearl": "unknown",
  });
  for (const k of ["salty-fish-coin", "spirit-shell", "fish-pearl"])
    assert.equal(unknown.items.find((x) => x.key === k)?.value, null);
  assert.deepEqual(
    c.RoleSummarySchema.parse(
      await a.call("/roles/" + id, 200, undefined, "GET"),
    ).lastResources,
    unknown,
  );
  t.mock.timers.tick(3000);
  state.role = {
    diamond: 10,
    gold: 750,
    coin: 9,
    items: { 1033: 10, 1034: 0 },
  };
  const last = await sample();
  const rows = (await history("?date=2026-12-16")).items;
  assert.equal(rows.length, 3);
  assert.ok(rows.every((x) => x.sampleId === last.sampleId));
  assert.deepEqual(
    rows.map((x) => x.delta).sort((a, b) => a - b),
    [-5, -2, 9],
  );
  assert.equal((await history("?key=salty-fish-coin")).items[0]?.delta, 9);
});
test("C2 inventory anchors keep page boundaries stable with simultaneous timestamps and new inserts", async (t) => {
  const { db, id, other, history, calls } = await setup(t);
  const row = {
    roleId: id,
    key: "gold" as const,
    delta: 1,
    value: 10,
    createdAt: new Date().toISOString(),
  };
  db.insert(changes)
    .values([
      ...Array.from({ length: 105 }, () => row),
      { ...row, roleId: other },
    ])
    .run();
  const first = await history();
  assert.equal(first.items.length, 100);
  assert.equal(first.pagination.total, 105);
  assert.ok(first.pagination.hasMore);
  db.insert(changes).values(row).run();
  const second = await history("?page=2&pageSize=100&anchor=" + first.anchor);
  assert.equal(second.items.length, 5);
  assert.ok(!second.pagination.hasMore);
  assert.equal(
    new Set([...first.items, ...second.items].map((x) => x.id)).size,
    105,
  );
  assert.equal((await history("?anchor=0")).pagination.total, 0);
  assert.equal(calls.length, 0);
});
test("C2 one manual batch groups 10+10+1 and never treats a request or inventory as actual spending", async (t) => {
  const { id, other, action, receipts, task, a, calls } = await setup(t);
  const result = await action({ actionId: "chest", itemId: 2001, count: 21 });
  assert.ok(result.batchId);
  const first = await receipts("?pageSize=2");
  assert.equal(first.pagination.total, 3);
  assert.deepEqual(
    first.items.map((x) => x.sequence),
    [3, 2],
  );
  const row = first.items[0]!;
  assert.equal(row.batchId, result.batchId);
  assert.equal(row.runId, null);
  assert.deepEqual(
    row.receipt.rewards?.map((x) => x.key),
    ["spirit-shell", "salty-fish-coin", null],
  );
  assert.equal(row.receipt.rewards?.[1]?.quantity, "9007199254740993");
  assert.deepEqual(
    row.receipt.costs?.map((x) => [x.key, x.quantity]),
    [["wooden-chest", "1"]],
  );
  assert.doesNotMatch(JSON.stringify(first), /omit-me/);
  const recruit = await action({ actionId: "recruit", count: 1 });
  const second = await receipts("?page=2&pageSize=2&anchor=" + first.anchor);
  assert.deepEqual(
    second.items.map((x) => x.sequence),
    [1],
  );
  const only = await receipts("?batchId=" + recruit.batchId);
  assert.equal(only.items[0]?.receipt.costs, null);
  assert.equal(only.items[0]?.receipt.rewards, null);
  assert.equal(only.items[0]?.receipt.requestedCount, 1);
  assert.equal(
    c.OperationLogsSchema.parse(
      await a.call(
        task.replace(id, other) + "/operation-logs",
        200,
        undefined,
        "GET",
      ),
    ).pagination.total,
    0,
  );
  assert.deepEqual(
    calls.filter((c) => c !== "role_getroleinfo"),
    ["item_openbox", "item_openbox", "item_openbox", "hero_recruit"],
  );
  assert.equal(calls.filter((c) => c === "role_getroleinfo").length, 6);
});
test("C2 middle command failure records uncertainty without retrying or continuing", async (t) => {
  const { a, state, game, receipts, calls } = await setup(t);
  state.failureAt = 2;
  await a.call(game + "/actions", 502, {
    actionId: "chest",
    itemId: 2001,
    count: 21,
  });
  const list = await receipts();
  assert.equal(list.items.length, 2);
  assert.equal(list.items[0]?.receipt.status, "unconfirmed");
  assert.equal(list.items[0]?.receipt.rewards, null);
  assert.equal(list.items[1]?.receipt.status, "responded");
  assert.equal(list.items[0]?.batchId, list.items[1]?.batchId);
  assert.deepEqual(calls, [
    "role_getroleinfo",
    "item_openbox",
    "role_getroleinfo",
    "item_openbox",
    "role_getroleinfo",
  ]);
});
test("C2 task run and log pages keep the run identity, preserve legacy list behavior and attach receipts", async (t) => {
  const { a, b, id, other, receipts, calls } = await setup(t);
  await a.saveSettings(
    "/roles/" + id + "/settings",
    { values: { "other.claimMail": true } },
  );
  const run = c.TaskRunSummarySchema.parse(
    await a.call("/tasks/" + id + "/run", 200, { modules: ["daily-tasks"] }),
  );
  await setImmediate();
  const n = calls.length,
    records = await receipts("?runId=" + run.id);
  const mail = records.items.find(
    (x) => x.receipt.command === "mail_claimallattachment",
  );
  assert.ok(mail);
  assert.equal(mail.source, "manual");
  assert.equal(mail.batchId, run.id);
  assert.equal(mail.receipt.rewards?.[0]?.key, "fish-pearl");
  const path = "/tasks/runs/" + run.id + "/logs";
  const old = c.TaskLogListSchema.parse(
    await a.call(path, 200, undefined, "GET"),
  );
  const page = c.TaskLogListSchema.parse(
    await a.call(
      path + "?page=2&pageSize=2&roleId=" + id,
      200,
      undefined,
      "GET",
    ),
  );
  assert.equal(page.pagination?.total, old.items.length);
  assert.deepEqual(page.items, old.items.slice(2, 4));
  await a.call(path + "?roleId=" + other, 404, undefined, "GET");
  await b.call(path, 404, undefined, "GET");
  const list = c.TaskRunListSchema.parse(
    await a.call(
      "/tasks/runs?page=1&date=2026-12-15&roleId=" + id,
      200,
      undefined,
      "GET",
    ),
  );
  assert.equal(list.items[0]?.id, run.id);
  assert.equal(list.pagination?.total, 1);
  assert.equal(calls.length, n);
});
test("C2 local reads reject invalid pages, wrong roles, unowned runs and missing sessions", async (t) => {
  const { a, b, guest, task, game, calls } = await setup(t);
  for (const path of [
    task + "/daily-status",
    task + "/operation-logs",
    game + "/resource-logs",
  ]) {
    await guest.call(path, 401, undefined, "GET");
    await b.call(path, 404, undefined, "GET");
  }
  for (const q of [
    "page=0",
    "page=01",
    "pageSize=101",
    "pageSize=1.5",
    "date=2026-02-30",
    "extra=1",
    "anchor=-1",
  ]) {
    for (const path of [task + "/operation-logs", game + "/resource-logs"])
      await a.call(path + "?" + q, 400, undefined, "GET");
  }
  await a.call(
    task + "/operation-logs?runId=" + randomUUID(),
    404,
    undefined,
    "GET",
  );
  assert.deepEqual(calls, []);
});
test("C2 a run crossing Shanghai midnight has separately dated lines and local paging beyond 100 runs", async (t) => {
  const { db, id, other, a, calls } = await setup(t);
  const owner = db
    .select({ userId: roles.userId })
    .from(roles)
    .where(eq(roles.id, id))
    .get()!;
  const startedAt = new Date().toISOString(),
    runId = randomUUID();
  const record = {
    ...owner,
    roleId: id,
    roleName: "甲",
    startedAt,
    trigger: "schedule" as const,
    status: "succeeded" as const,
    summary: "完成",
  };
  db.insert(runs)
    .values([
      { ...record, id: runId },
      ...Array.from({ length: 100 }, (_, i) => ({
        ...record, id: randomUUID(),
        status: i < 2 ? "failed" as const : "succeeded" as const,
      })),
      { ...record, id: randomUUID(), roleId: other },
    ])
    .run();
  db.insert(logs)
    .values(
      [0, 1].map((position) => ({
        id: randomUUID(),
        runId,
        position,
        level: "info" as const,
        message: "步骤 " + position,
        createdAt: new Date(Date.now() + position * 3000).toISOString(),
      })),
    )
    .run();
  const page = c.TaskRunListSchema.parse(
    await a.call(
      "/tasks/runs?roleId=" + id + "&date=2026-12-15&page=2&pageSize=100",
      200,
      undefined,
      "GET",
    ),
  );
  assert.equal(page.pagination?.total, 101);
  assert.equal(page.items.length, 1);
  for (const pageNumber of [1, 2]) {
    const filtered = c.TaskRunListSchema.parse(await a.call(
      `/tasks/runs?roleId=${id}&date=2026-12-15&status=failed&page=${pageNumber}&pageSize=1`,
      200, undefined, "GET",
    ));
    assert.equal(filtered.status, "failed");
    assert.equal(filtered.pagination?.total, 2);
    assert.equal(filtered.pagination?.hasMore, pageNumber === 1);
    assert.deepEqual(filtered.items.map((run) => run.status), ["failed"]);
  }
  await a.call("/tasks/runs?status=unknown", 400, undefined, "GET");
  for (const i of [0, 1]) {
    const data = c.TaskLogListSchema.parse(
      await a.call(
        "/tasks/runs/" + runId + "/logs?page=1&date=2026-12-" + (15 + i),
        200,
        undefined,
        "GET",
      ),
    );
    assert.equal(data.runId, runId);
    assert.deepEqual(
      data.items.map((x) => x.message),
      ["步骤 " + i],
    );
  }
  db.insert(logs).values(Array.from({ length: 99 }, (_, i) => ({
    id: randomUUID(), runId, position: i + 2, level: "info" as const,
    message: "步骤 " + (i + 2), createdAt: startedAt,
  }))).run();
  const path = "/tasks/runs/" + runId + "/logs";
  const first = c.TaskLogListSchema.parse(await a.call(path, 200, undefined, "GET"));
  assert.equal(first.items.length, 100);
  assert.deepEqual(first.pagination, { page: 1, pageSize: 100, total: 101, hasMore: true });
  const last = c.TaskLogListSchema.parse(
    await a.call(path + "?page=2&pageSize=100", 200, undefined, "GET"),
  );
  assert.deepEqual(last.items.map((x) => x.message), ["步骤 100"]);
  assert.equal(last.pagination?.hasMore, false);
  assert.deepEqual(calls, []);
});
test("C2 typed coin never falls back to salt ingots, or to an item name with a contradictory ID", async (t) => {
  const { state, sample } = await setup(t);
  state.role = {
    diamond: 1,
    gold: 1,
    items: [
      { id: 1019, name: "咸鱼币", num: 33 },
      { id: 1033, name: "灵珠", num: 66 },
    ],
  };
  const data = await sample();
  assert.deepEqual(data.sources, {
    "salty-fish-coin": "conflict",
    "spirit-shell": "conflict",
    "fish-pearl": "conflict",
  });
  state.role = {
    diamond: 1,
    gold: 1,
    items: [
      { id: 100001, num: 99 },
      { id: 1019, num: 33 },
      { name: "灵珠", num: 0 },
    ],
  };
  const next = await sample();
  assert.equal(next.sources?.["salty-fish-coin"], "unknown");
  assert.equal(next.sources?.["fish-pearl"], "name");
});

test("C2 shared contracts reject stale days, impossible claims and misbound paged records", async (t) => {
  const { id, other, refreshDaily, action, receipts, sample, history, state } =
    await setup(t);
  const day = await refreshDaily(true);
  for (const edit of [
    { date: "2026-12-14" },
    { sampledAt: "2026-12-14T13:00:00.000Z" },
    { configVersion: null },
    { items: [day.items[0], day.items[0]] },
  ]) {
    assert.equal(
      c.DailyStatusSchema.safeParse({ ...day, ...edit }).success,
      false,
    );
  }
  const fabricated = structuredClone(day);
  const task = fabricated.items.find((x) => x.condition === 13)!;
  task.progress = 0;
  assert.equal(c.DailyStatusSchema.safeParse(fabricated).success, false);
  await sample();
  state.role.coin = 90;
  await sample();
  const inventory = await history("?key=salty-fish-coin");
  for (const edit of [
    { date: "2026-12-14" },
    { anchor: 0 },
    { key: "gold" },
    { items: [] },
  ]) {
    assert.equal(
      c.ResourceLogsSchema.safeParse({ ...inventory, ...edit }).success,
      false,
    );
  }
  await action({ actionId: "chest", itemId: 2001, count: 21 });
  const page = await receipts("?page=2&pageSize=2");
  assert.ok(
    !c.OperationLogsSchema.safeParse({
      ...page,
      pagination: { ...page.pagination, pageSize: 1 },
    }).success,
  );
  const runId = randomUUID(),
    at = "2026-12-15T15:59:58.000Z",
    pagination = { page: 1, pageSize: 20, total: 1, hasMore: false };
  const line = {
    id: randomUUID(),
    runId,
    level: "info",
    message: "x",
    createdAt: at,
  };
  const detail = {
    runId,
    roleId: id,
    pagination,
    date: "2026-12-15",
    items: [line],
  };
  assert.ok(c.TaskLogListSchema.safeParse(detail).success);
  assert.ok(
    !c.TaskLogListSchema.safeParse({ ...detail, runId: randomUUID() }).success,
  );
  assert.ok(
    !c.TaskLogListSchema.safeParse({ ...detail, date: "2026-12-16" }).success,
  );
  const run = {
    id: runId,
    roleId: id,
    roleName: "甲",
    status: "succeeded",
    trigger: "manual",
    startedAt: at,
    finishedAt: at,
    summary: "完成",
  };
  assert.ok(
    !c.TaskRunListSchema.safeParse({
      roleId: other,
      pagination,
      date: null,
      items: [run],
    }).success,
  );
});
