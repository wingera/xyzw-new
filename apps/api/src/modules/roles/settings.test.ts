import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as next } from "node:timers/promises";
import cron from "node-cron";
import * as c from "@xyzw/contracts";
import { fixture, account, key, env } from "../../test/client.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../db/client.js";
import { paused, readSettings, writeSettings } from "./settings.js";
import { z } from "zod";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";

test("login conflict cooldown survives restart and cannot be cleared by changing the manual pause", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-cooldown-"));
  const config = { ...env(), DB_PATH: join(dir, "test.sqlite") };
  const user = account();
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  let notify: ((id: string) => void) | undefined;
  const connections: string[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    onLoginConflict(fn) {
      notify = fn;
      return () => {
        notify = undefined;
      };
    },
    async connect(id) {
      connections.push(id);
    },
    async sendCommand(id, { command }) {
      if (connections.length === 1) notify?.(id);
      return { command, ok: true, data: { role: { levelId: 35 } } };
    },
  };
  const a = await fixture(t, undefined, { env: config, adapter })();
  await a.call("register", 200, user);
  const create = async (name: string) =>
    c.RoleSummarySchema.parse(
      await a.call("/roles", 200, { name, server: "1", rawToken: key() }),
    ).id;
  const id = await create("first"),
    other = await create("second");
  const path = "/roles/" + id + "/settings";
  const action = "/game/roles/" + id + "/actions";
  await a.saveSettings(path, { values: { "login.kickReconnectDelay": "3" } });
  await a.call(
    "/tasks/configs/" + id,
    200,
    {
      enabled: true,
      cronExpression: "15 4 * * *",
      enabledModules: ["daily-tasks"],
    },
    "PUT",
  );
  await a.call(action, 409, { actionId: "level" });
  const deadline = new Date(Date.now() + 180000).toISOString();
  const state = c.RoleSettingsSchema.parse(
    await a.call(path, 200, undefined, "GET"),
  );
  assert.equal(state.reconnectAfter, deadline);
  assert.equal(state.pausedUntil, null);
  await a.call(path, 400, { reconnectAfter: null }, "PUT");
  await a.saveSettings(
    path,
    { pausedUntil: new Date(Date.now() + 600000).toISOString() },
  );
  await a.saveSettings(
    path,
    { pausedUntil: null, values: { "login.kickReconnectDelay": "1" } },
  );
  await a.call("/game/roles/" + other + "/actions", 200, { actionId: "level" });
  await a.app.close();
  assert.equal(notify, undefined);
  const b = await fixture(t, undefined, { env: config, adapter })();
  t.after(async () => {
    await b.app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await b.call("login", 200, {
    identifier: user.username,
    password: user.password,
  });
  const read = async () =>
    c.RoleSettingsSchema.parse(await b.call(path, 200, undefined, "GET"));
  const summary = async () =>
    c.RoleListSchema.parse(await b.call("/roles", 200, undefined, "GET"))
      .items.find((r) => r.id === id)!.settingsMeta;
  const timer = [...cron.getTasks().values()].find(
    (task) => task.getPattern() === "15 4 * * *",
  );
  assert.ok(timer);
  t.mock.timers.tick(179999);
  assert.equal((await read()).reconnectAfter, deadline);
  assert.equal((await summary()).reconnectAfter, deadline);
  await b.call(action, 409, { actionId: "level" });
  await b.call("/tasks/" + id + "/run", 409, {});
  await timer.execute();
  await next();
  assert.deepEqual(connections, [id, other]);
  t.mock.timers.tick(1);
  assert.equal((await read()).reconnectAfter, null);
  assert.equal((await summary()).reconnectAfter, null);
  await timer.execute();
  await next();
  assert.deepEqual(connections, [id, other, id]);
});

test("the editor catalog and settings contract agree on every key, default and option", async () => {
  const source = new URL(
    "../../../../web/src/features/role-settings/catalog.ts",
    import.meta.url,
  );
  const catalog = z
    .array(
      z.object({
        key: z.string(),
        defaultValue: z.union([z.boolean(), z.string(), z.number()]),
        options: z.array(z.object({ value: z.string() })).optional(),
      }),
    )
    .parse((await import(source.href)).ROLE_TASK_SETTINGS_CATALOG);
  const defaults = c.RoleSettingValuesSchema.parse({});
  assert.deepEqual(
    catalog.map((item) => item.key).sort(),
    Object.keys(defaults).sort(),
  );
  for (const item of catalog) {
    const key = item.key as keyof typeof defaults;
    assert.equal(defaults[key], item.defaultValue, key);
    const field = c.RoleSettingValuesSchema.shape[key].removeDefault();
    if (item.options) {
      assert.ok(field instanceof z.ZodEnum, key);
      assert.deepEqual(
        [...field.options].sort(),
        item.options.map((o) => o.value).sort(),
        key,
      );
    } else assert.ok(field instanceof z.ZodBoolean, key);
    for (const value of item.options?.map((o) => o.value) ?? [false, true]) {
      const patch = {
        values: { [key]: value },
        expectedUpdatedAt: "2026-12-14T04:00:00.000Z",
      };
      assert.deepEqual(
        c.UpdateRoleSettingsRequestSchema.parse(patch),
        patch,
        key,
      );
    }
  }
});

test("settings merge, atomic ownership, scheduled pause and metadata-only restore", async (t) => {
  const client = fixture(t),
    a = await client(),
    b = await client();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Second",
    email: "second@example.org",
  });
  const create = async (user: typeof a, name: string) =>
    c.RoleSummarySchema.parse(
      await user.call("/roles", 200, {
        name,
        server: "1",
        rawToken: key(),
        autoTaskEnabled: true,
      }),
    ).id;
  const id = await create(a, "one"),
    two = await create(a, "two"),
    foreign = await create(b, "one");
  const path = "/roles/" + id + "/settings",
    batch = "/roles/settings/batch";
  const read = async () =>
    c.RoleSettingsSchema.parse(await a.call(path, 200, undefined, "GET"));
  await b.call(path, 404, undefined, "GET");
  await (await client()).call(path, 401, undefined, "GET");
  assert.equal(
    (
      await a.app.inject({
        url: "/api/v1" + path,
        method: "PUT",
        cookies: a.cookies,
        payload: { pausedUntil: null },
      })
    ).statusCode,
    403,
  );
  const initial = await read();
  assert.equal(Object.keys(initial.values).length, 155);
  await a.call(path, 400, { groupLabel: "一组" }, "PUT");
  for (const values of [
    { unknown: true },
    { "daily.loginOnce": "true" },
    { "daily.recruitTimes": "9" },
    {},
  ])
    await a.call(path, 400, { values, expectedUpdatedAt: initial.updatedAt }, "PUT");
  await a.saveSettings(
    path,
    {
      values: { "daily.loginOnce": true, "daily.recruitTimes": "3" },
      groupLabel: "一组",
    },
  );
  const edited = await read();
  const second = c.RoleSettingsSchema.parse(
    await a.call(`/roles/${two}/settings`, 200, undefined, "GET"),
  );
  await a.call(batch, 404, {
    roleIds: [id, foreign], groupLabel: null,
    expectedUpdatedAt: { [id]: edited.updatedAt, [foreign]: initial.updatedAt },
  }, "PUT");
  assert.equal(edited.groupLabel, "一组");
  assert.equal((await read()).groupLabel, "一组");
  await a.call(
    batch,
    200,
    {
      roleIds: [id, two],
      pausedUntil: new Date(Date.now() + 86400000).toISOString(),
      expectedUpdatedAt: { [id]: edited.updatedAt, [two]: second.updatedAt },
    },
    "PUT",
  );
  assert.equal((await read()).values["daily.loginOnce"], true);
  assert.equal((await read()).values["daily.recruitTimes"], "3");
  await a.call("/tasks/" + id + "/run", 409, {});
  for (const timer of cron.getTasks().values()) await timer.execute();
  await next();
  assert.deepEqual(await a.call("/tasks/runs", 200, undefined, "GET"), {
    items: [],
  });
  await a.saveSettings(path, { pausedUntil: null });
  for (const timer of cron.getTasks().values()) await timer.execute();
  await next();
  assert.equal(
    c.TaskRunListSchema.parse(
      await a.call("/tasks/runs", 200, undefined, "GET"),
    ).items.length,
    1,
  );
  const snapshot = c.RoleBackupSnapshotSchema.parse(
    await a.call("/roles/backup/export"),
  );
  assert.equal(snapshot.roles.length, 2);
  const row = snapshot.roles.find((r) => r.name === "one")!;
  assert.deepEqual(Object.keys(row).sort(), [
    "autoTaskEnabled",
    "groupLabel",
    "name",
    "server",
  ]);
  row.autoTaskEnabled = false;
  await a.call("/roles/backup/restore", 400, {
    ...snapshot,
    roles: [{ ...row, rawToken: key() }],
  });
  assert.deepEqual(
    await a.call("/roles/backup/restore", 200, {
      ...snapshot,
      roles: [row, { ...row, name: "missing" }],
    }),
    { updatedCount: 1, skippedCount: 1 },
  );
  assert.equal(
    c.RoleSummarySchema.parse(
      await b.call("/roles/" + foreign, 200, undefined, "GET"),
    ).autoTaskEnabled,
    true,
  );
  assert.equal(
    c.TaskConfigListSchema.parse(
      await a.call("/tasks/configs", 200, undefined, "GET"),
    ).items.find((r) => r.roleId === id)?.enabled,
    false,
  );
  const record = await read();
  record.values["login.noKickSaturdaySalt"] = true;
  assert.ok(paused(record, Date.parse("2026-12-12T19:45:00+08:00")));
  assert.equal(paused(record, Date.parse("2026-12-12T21:10:00+08:00")), false);
});

test("a failed restore rolls back both roles and timers, successful restore survives a new session", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "role-restore-"));
  const config = { ...env(), DB_PATH: join(dir, "restore.sqlite") };
  const user = account();
  const first = await fixture(t, undefined, { env: config })();
  const db = openDatabase(config.DB_PATH);
  t.after(() => {
    db.$client.close();
    rmSync(dir, { force: true, recursive: true });
  });
  await first.call("register", 200, user);
  const entries = ["first", "second"].map((name) => ({
    name,
    server: "1",
    rawToken: key(),
  }));
  const { items } = c.BatchImportRolesResponseSchema.parse(
    await first.call("/roles/import", 200, { entries }),
  );
  const [one, two] = items;
  assert.ok(one && two);
  const pausedUntil = new Date(Date.now() + 3600000).toISOString();
  const path = "/roles/" + one.id + "/settings";
  await first.saveSettings(
    path,
    { pausedUntil, groupLabel: "initial", values: { "club.sign": true } },
  );
  const plan = {
    enabled: false,
    cronExpression: "13 7 * * *",
    enabledModules: ["lineup-assistant"],
  };
  await first.call("/tasks/configs/" + one.id, 200, plan, "PUT");
  const snapshot = {
    version: "3.0",
    exportedAt: new Date().toISOString(),
    roles: items.map(({ name, server }) => ({
      name,
      server,
      autoTaskEnabled: true,
      groupLabel: "restored",
    })),
  };
  db.$client.exec(`CREATE TRIGGER fail_second BEFORE UPDATE ON task_configs
 WHEN NEW.role_id IN (SELECT id FROM roles WHERE name='second')
 BEGIN SELECT RAISE(ABORT, 'test rollback'); END`);
  const timers = () =>
    [...cron.getTasks().values()].filter(
      (task) => task.getPattern() === plan.cronExpression,
    );
  await first.call("/roles/backup/restore", 500, snapshot);
  assert.equal(timers().length, 0);
  assert.ok(
    c.RoleListSchema.parse(
      await first.call("/roles", 200, undefined, "GET"),
    ).items.every((r) => !r.autoTaskEnabled),
  );
  assert.ok(
    c.TaskConfigListSchema.parse(
      await first.call("/tasks/configs", 200, undefined, "GET"),
    ).items.every((r) => !r.enabled),
  );
  assert.equal(
    c.RoleSettingsSchema.parse(await first.call(path, 200, undefined, "GET"))
      .groupLabel,
    "initial",
  );
  db.$client.exec("DROP TRIGGER fail_second");
  await first.call("/roles/backup/restore", 200, snapshot);
  assert.equal(timers().length, 1);
  await first.app.close();
  const second = await fixture(t, undefined, { env: config })();
  await second.call("login", 200, {
    identifier: user.username,
    password: user.password,
  });
  const record = c.RoleSettingsSchema.parse(
    await second.call(path, 200, undefined, "GET"),
  );
  assert.equal(record.pausedUntil, pausedUntil);
  assert.equal(record.groupLabel, "restored");
  assert.equal(record.values["club.sign"], true);
  const saved = c.TaskConfigListSchema.parse(
    await second.call("/tasks/configs", 200, undefined, "GET"),
  ).items.find((r) => r.roleId === one.id);
  assert.equal(saved?.enabled, true);
  assert.equal(saved?.cronExpression, plan.cronExpression);
  assert.deepEqual(saved?.enabledModules, plan.enabledModules);
  assert.equal(timers().length, 1);
  await timers()[0]!.execute();
  await next();
  assert.deepEqual(
    await second.call("/tasks/runs?roleId=" + one.id, 200, undefined, "GET"),
    { items: [] },
  );
  await second.app.close();
});

test("validated settings see same-version updates, rollback, expiry and deletion without sharing mutable values", async (t) => {
  const db = openDatabase(":memory:");
  const a = await fixture(t, undefined, { db })();
  await a.call("register", 200, account());
  const role = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "read", server: "1", rawToken: key() }),
  );
  const initial = readSettings(db, role);
  const setting = "daily.loginOnce";
  const change = !initial.values[setting];
  const written = writeSettings(db, role, { values: { [setting]: change } });
  const record = readSettings(db, role);
  assert.deepEqual(record, written);
  record.values[setting] = !change;
  assert.equal(readSettings(db, role).values[setting], change);

  const update = db.$client.prepare("UPDATE role_settings SET settings=? WHERE role_id=?");
  assert.throws(() => db.transaction(() => {
    update.run(JSON.stringify(initial.values), role.id);
    const edited = readSettings(db, role);
    assert.equal(edited.updatedAt, written.updatedAt);
    assert.equal(edited.values[setting], !change);
    throw new Error("rollback");
  }), /rollback/);
  assert.deepEqual(readSettings(db, role), written);
  update.run(JSON.stringify({ [setting]: "false" }), role.id);
  assert.throws(() => readSettings(db, role), z.ZodError);
  update.run(JSON.stringify({ ...written.values, obsolete: "ignore" }), role.id);
  assert.deepEqual(readSettings(db, role), written);
  const end = Date.now() + 10_000;
  t.mock.timers.enable({ apis: ["Date"], now: end - 1 });
  const expires = new Date(end).toISOString();
  db.$client.prepare("UPDATE role_settings SET reconnect_after=? WHERE role_id=?").run(expires, role.id);
  assert.equal(readSettings(db, role).reconnectAfter, expires);
  t.mock.timers.tick(1);
  assert.equal(readSettings(db, role).reconnectAfter, null);
  db.$client.prepare("DELETE FROM role_settings WHERE role_id=?").run(role.id);
  assert.deepEqual(readSettings(db, role), initial);
});
