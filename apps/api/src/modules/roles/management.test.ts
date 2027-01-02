import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as c from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { account, env, fixture, key } from "../../test/client.js";
import { shanghaiDay } from "../../core/gameCalendar.js";

test("owner sorting, trash, restore conflicts and permanent removal keep inactive roles out of all plans", async (t) => {
  const client = fixture(t),
    a = await client(),
    b = await client();
  await a.call("/roles/order", 401, undefined, "GET");
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Second",
    email: "s@example.org",
  });
  const create = async (who: typeof a, name: string) =>
    c.RoleSummarySchema.parse(
      await who.call("/roles", 200, {
        name,
        server: "S",
        rawToken: key(),
        autoTaskEnabled: true,
      }),
    ).id;
  const one = await create(a, "one"),
    two = await create(a, "two"),
    other = await create(b, "three");
  const path = "/roles/" + one;
  const order = (roleIds: string[], status: number) =>
    a.call("/roles/order", status, { roleIds }, "PUT");
  await order([one, one], 400);
  await order([one, randomUUID()], 404);
  await order([one, other], 403);
  await order([two], 409);
  const saved = c.RoleOrderSchema.parse(await order([two, one], 200));
  assert.deepEqual(saved.order, [two, one]);
  assert.deepEqual(await a.call("/roles/order", 200, undefined, "GET"), saved);
  assert.deepEqual(
    c.RoleListSchema.parse(
      await a.call("/roles", 200, undefined, "GET"),
    ).items.map((r) => r.id),
    [two, one],
  );
  await a.call(path + "/permanent", 404, undefined, "DELETE");
  await a.call(path, 200, undefined, "DELETE");
  for (const target of [
    path,
    path + "/settings",
    "/game" + path + "/h5/status",
    "/tasks/roles/" + one + "/daily-status",
  ])
    await a.call(target, 404, undefined, "GET");
  assert.deepEqual(
    c.TaskConfigListSchema.parse(
      await a.call("/tasks/configs", 200, undefined, "GET"),
    ).items.map((x) => x.roleId),
    [two],
  );
  const trash = async () =>
    c.RoleTrashSchema.parse(await a.call("/roles/trash", 200, undefined, "GET"))
      .items;
  assert.equal((await trash())[0]?.id, one);
  await b.call(path + "/restore", 404);
  assert.equal(
    (
      await a.app.inject({
        method: "POST",
        url: "/api/v1" + path + "/restore",
        cookies: a.cookies,
      })
    ).statusCode,
    403,
  );
  const duplicate = await create(a, "one");
  await a.call(path + "/restore", 409);
  await a.call("/roles/" + duplicate, 200, undefined, "DELETE");
  assert.equal(
    c.RoleSummarySchema.parse(await a.call(path + "/restore")).autoTaskEnabled,
    false,
  );
  await b.call("/roles/" + duplicate + "/permanent", 404, undefined, "DELETE");
  await a.call("/roles/" + duplicate + "/permanent", 200, undefined, "DELETE");
  assert.equal((await trash()).length, 0);
});

test("settings preview is read-only, versions advance within a millisecond and stale batches roll back", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T10:00:00+08:00"),
  });
  const a = await fixture(t)();
  await a.call("register", 200, account());
  const roleIds = c.BatchImportRolesResponseSchema.parse(
    await a.call("/roles/import", 200, {
      entries: ["A", "B"].map((name) => ({
        name,
        server: "S",
        rawToken: key(),
      })),
    }),
  ).items.map((r) => r.id);
  const batch = "/roles/settings/batch",
    preview = batch + "/preview",
    values = { "daily.loginOnce": true };
  await a.call(preview, 400, { roleIds, patch: { unknown: true } });
  await a.call(preview, 400, {
    roleIds: Array.from({ length: 101 }, () => randomUUID()),
    patch: values,
  });
  await a.call(preview, 404, {
    roleIds: [roleIds[0], randomUUID()],
    patch: values,
  });
  const before = c.SettingsPreviewSchema.parse(
    await a.call(preview, 200, { roleIds, patch: values }),
  );
  assert.deepEqual(before.keyDiffs["daily.loginOnce"], {
    currentValues: [false, false],
    changedCount: 2,
    sameCount: 0,
  });
  const last = roleIds[1]!,
    path = "/roles/" + last + "/settings",
    expectedUpdatedAt = before.versions[last];
  await a.call(path, 400, { expectedUpdatedAt }, "PUT");
  const update = c.RoleSettingsSchema.parse(
    await a.call(path, 200, { values, expectedUpdatedAt }, "PUT"),
  );
  assert.notEqual(update.updatedAt, expectedUpdatedAt);
  await a.call(path, 409, { values, expectedUpdatedAt }, "PUT");
  const failure = c.ApiErrorBodySchema.shape.error.parse(
    await a.call(
      batch,
      409,
      {
        roleIds,
        expectedUpdatedAt: before.versions,
        values: { "daily.loginOnce": false, "daily.shareOnce": true },
      },
      "PUT",
    ),
  );
  const detail = c.SettingsConflictSchema.parse(failure.details?.[0]);
  assert.equal(detail.roleId, last);
  assert.equal(detail.latest.updatedAt, update.updatedAt);
  assert.ok(detail.conflictKeys.includes("daily.loginOnce"));
  const after = c.SettingsPreviewSchema.parse(
    await a.call(preview, 200, { roleIds, patch: values }),
  );
  assert.equal(after.affectedRoles, 1);
  assert.equal(after.versions[roleIds[0]!], before.versions[roleIds[0]!]);
  await a.call(batch, 400, { roleIds, values }, "PUT");
  await a.call(batch, 400, { roleIds, expectedUpdatedAt, values }, "PUT");
  await a.call(batch, 400, { roleIds, expectedUpdatedAt: {}, values }, "PUT");
  await a.call(
    batch,
    200,
    { roleIds, expectedUpdatedAt: after.versions, values },
    "PUT",
  );
});

test("Shanghai daily status captures official progress and never carries it into tomorrow", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T15:59:58Z"),
  });
  const day = shanghaiDay();
  const data = {
    role: {
      power: 0,
      dailyTask: {
        dailyTime: Math.floor(Date.now() / 1000),
        complete: { 1: -1, 4: 2, 7: 2 },
      },
    },
  };
  const a = await fixture(t, undefined, {
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, r) {
        return { ok: true, command: r.command, data };
      },
    },
  })();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "S", rawToken: key() }),
  );
  const path = "/tasks/roles/" + id + "/daily-status";
  const read = async (q = "") =>
    c.DailyStatusSchema.parse(await a.call(path + q, 200, undefined, "GET"));
  assert.deepEqual((await read()).items, []);
  const now = c.DailyStatusSchema.parse(await a.call(path + "/refresh", 200, {}));
  assert.equal(now.items.length, 10);
  assert.equal(
    now.items.find((i) => i.key === "daily.loginOnce")?.status,
    "done",
  );
  assert.equal(
    now.items.find((i) => i.key === "daily.openBoxes3")?.status,
    "pending",
  );
  assert.equal(
    c.RoleSummarySchema.parse(
      await a.call("/roles/" + id, 200, undefined, "GET"),
    ).power,
    0,
  );
  t.mock.timers.tick(3000);
  assert.deepEqual((await read()).items, []);
  assert.deepEqual(await read("?date=" + day), now);
  await a.call(path + "/refresh", 400, { date: day });
  await a.call(path + "/refresh", 502, {});
});

test("OpenAPI lists the supported role import routes with an authorization provider configured", async (t) => {
  const { app } = await fixture(t, undefined, {
    env: {
      ...env(),
      AUTHORIZED_GAME_ORIGIN: "https://provider.example.org",
      AUTHORIZED_GAME_KEY: key(),
    },
  })();
  const spec = await app.inject("/api/v1/openapi.json");
  assert.equal(spec.statusCode, 200);
  const { paths } = spec.json<{ paths: Record<string, { post?: unknown }> }>();
  const imports = Object.keys(paths).filter((path) =>
    path.startsWith("/api/v1/roles/import"),
  );
  assert.deepEqual(imports.sort(), [
    "/api/v1/roles/import",
    "/api/v1/roles/import-bin",
    "/api/v1/roles/import-bin/batch/preview",
    "/api/v1/roles/import-bin/preview",
    "/api/v1/roles/import-url-proxy",
  ]);
  assert.ok(paths["/api/v1/wechat-proxy/{scanId}/import"]?.post);
});

test("a failed task stays failed until the official read confirms completion", async (t) => {
  const complete: Record<string, number> = { 2: 0, 14: 0 };
  const a = await fixture(t, undefined, {
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command }) {
        if (command === "system_mysharecallback") return { ok: false, command };
        return {
          ok: true,
          command,
          data: {
            role: {
              dailyTask: { dailyTime: Math.floor(Date.now() / 1000), complete },
            },
          },
        };
      },
    },
  })();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "S", rawToken: key() }),
  );
  await a.saveSettings(
    "/roles/" + id + "/settings",
    { values: { "daily.shareOnce": true } },
  );
  await a.call("/tasks/" + id + "/run", 200, { modules: ["daily-tasks"] });
  await new Promise<void>((resolve) => setImmediate(resolve));
  const read = async (refresh = false) =>
    c.DailyStatusSchema.parse(
      refresh
        ? await a.call(`/tasks/roles/${id}/daily-status/refresh`, 200, {})
        : await a.call(`/tasks/roles/${id}/daily-status`, 200, undefined, "GET"),
    ).items.find((i) => i.key === "daily.shareOnce")?.status;
  assert.equal(await read(), "failed");
  complete[2] = -1;
  assert.equal(await read(true), "done");
});

test("all 100 batch targets are previewed in request order, including unchanged roles", async (t) => {
  const { saveSettings, call } = await fixture(t)();
  await call("register", 200, account());
  const entries = Array.from({ length: 100 }, (_, i) => ({
    name: `role-${i}`,
    server: "S",
    rawToken: key(),
  }));
  const roleIds = c.BatchImportRolesResponseSchema.parse(
    await call("/roles/import", 200, { entries }),
  )
    .items.map((r) => r.id)
    .reverse();
  const patch = { "daily.shareOnce": true };
  await saveSettings("/roles/" + roleIds[0] + "/settings", { values: patch });
  const result = c.SettingsPreviewSchema.parse(
    await call("/roles/settings/batch/preview", 200, { roleIds, patch }),
  );
  assert.equal(result.totalRoles, 100);
  assert.equal(result.affectedRoles, 99);
  assert.equal(result.keyDiffs["daily.shareOnce"]?.currentValues[0], true);
  assert.equal(Object.keys(result.versions).length, 100);
});

test("A2 settings round-trip through template, versioned single write and 100-role batch", async (t) => {
  const { call } = await fixture(t)();
  await call("register", 200, account());
  const roleIds = c.BatchImportRolesResponseSchema.parse(
    await call("/roles/import", 200, {
      entries: Array.from({ length: 100 }, (_, i) => ({
        name: `A${i}`,
        server: "S",
        rawToken: key(),
      })),
    }),
  ).items.map((row) => row.id);
  const path = "/roles/" + roleIds[0] + "/settings";
  const read = async () =>
    c.RoleSettingsSchema.parse(await call(path, 200, undefined, "GET"));
  const defaults = await read();
  assert.deepEqual(
    [
      defaults.values["login.kickReconnectDelay"],
      defaults.values["daily.hangupDuration"],
      defaults.values["event.skinKeepTimes"],
    ],
    ["5", "8h5m", "0"],
  );
  const initial = {
    "login.kickReconnectDelay": "20",
    "daily.hangupDuration": "3h5m",
    "event.skinKeepTimes": "4",
    "daily.loginOnce": true,
  };
  await call(
    path,
    200,
    { values: initial, expectedUpdatedAt: defaults.updatedAt },
    "PUT",
  );
  const row = await read();
  assert.deepEqual(row.values, { ...defaults.values, ...initial });
  const values = {
    "login.kickReconnectDelay": "60",
    "daily.hangupDuration": "3h5m",
    "event.skinKeepTimes": "10",
  };
  const tpl = c.RoleTaskTemplateSchema.parse(
    await call("/tasks/templates", 200, { name: "A2", values }),
  );
  assert.deepEqual(tpl.values, values);
  const batch = "/roles/settings/batch";
  const preview = c.SettingsPreviewSchema.parse(
    await call(batch + "/preview", 200, { roleIds, patch: tpl.values }),
  );
  assert.equal(preview.keyDiffs["daily.hangupDuration"]?.sameCount, 1);
  assert.equal(preview.affectedRoles, 100);
  const body = {
    roleIds,
    values: tpl.values,
    expectedUpdatedAt: preview.versions,
  };
  const result = c.BatchRoleSettingsResponseSchema.parse(
    await call(batch, 200, body, "PUT"),
  );
  assert.equal(result.items.length, 100);
  for (const target of result.items)
    assert.deepEqual(target.values, {
      ...defaults.values,
      ...values,
      "daily.loginOnce": target.roleId === roleIds[0],
    });
  assert.deepEqual((await read()).values, { ...row.values, ...values });
  await call(batch, 409, body, "PUT");
  for (const invalid of [
    { "login.kickReconnectDelay": 60 },
    { "login.kickReconnectDelay": "61" },
    { "daily.hangupDuration": "3h" },
    { "event.skinKeepTimes": "11" },
    { "event.skinKeepTimes": "04" },
    { "event.skinKeepTimes": 4 },
  ])
    await call(path, 400, { values: invalid, expectedUpdatedAt: row.updatedAt }, "PUT");
  for (let n = 0; n <= 10; n++)
    assert.equal(
      c.RoleSettingValuesSchema.shape["event.skinKeepTimes"].parse(String(n)),
      String(n),
    );
});
