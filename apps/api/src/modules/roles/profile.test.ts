import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import {
  ResourcesSchema,
  RoleListSchema,
  RoleSummarySchema,
} from "@xyzw/contracts";
import { account, env, fixture, key } from "../../test/client.js";
import { readAvatarUrl, safeAvatarUrl } from "../../core/avatar.js";

test("avatars require a well-formed HTTPS domain and bounded URL", () => {
  const image = "https://cdn.example.com/avatar.png";
  const limit = image.padEnd(1024, "a");
  assert.equal(safeAvatarUrl(limit), limit);
  assert.equal(
    readAvatarUrl({ role: { headImg: image }, headImg: limit }),
    image,
  );
  assert.equal(
    readAvatarUrl({ role: { headImg: false }, headImg: image }),
    image,
  );
  for (const value of [
    null,
    42,
    limit + "a",
    "http://cdn.example.com/a",
    "https:/example.com/a",
    "https:///example.com",
    "https://[broken",
    "https://example.com:99999",
    "https://localhost/a",
    "https://host.local/a",
    "https://files.internal/a",
    "https://127.1/a",
    "https://10.0.0.5/a",
    "https://[::1]/a",
    "https://user@cdn.example.com/a",
    "https://cdn.example.com\\a",
    image + "\n",
    image + "%0d",
    image + "%zz",
    image + " ",
  ])
    assert.equal(safeAvatarUrl(value), null);
});

test("role list and detail restore profiles and 23 resources locally after restart", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T15:59:57Z"),
  });
  const dir = mkdtempSync(join(tmpdir(), "xyzw-summary-"));
  const config = { ...env(), DB_PATH: join(dir, "test.sqlite") };
  const user = account();
  const image = "https://cdn.example.com/avatar.png";
  let connections = 0,
    commands = 0;
  let data: unknown = {
    role: { roleId: 456, power: "735000", headImg: image, levelId: 7 },
  };
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {
      connections++;
    },
    async sendCommand(_, { command }) {
      commands++;
      return { ok: true, command, data };
    },
  };
  const start = () => fixture(t, undefined, { env: config, adapter })();
  const first = await start();
  await first.call("register", 200, user);
  const created = RoleSummarySchema.parse(
    await first.call("/roles", 200, {
      name: "One",
      server: "A",
      rawToken: JSON.stringify({ roleId: "00123" }),
    }),
  );
  const path = "/roles/" + created.id;
  const detail = async (client: typeof first) =>
    RoleSummarySchema.parse(await client.call(path, 200, undefined, "GET"));
  const list = async (client: typeof first) =>
    RoleListSchema.parse(await client.call("/roles", 200, undefined, "GET"))
      .items;
  assert.equal((await detail(first)).gameRoleId, "123");
  const settingsMeta = {
    updatedAt: created.createdAt,
    pausedUntil: null,
    reconnectAfter: null,
    groupLabel: null,
  };
  assert.deepEqual(await list(first), [{ ...created, settingsMeta }]);
  assert.equal(created.avatarUrl, null);
  assert.equal(created.lastResources, null);
  assert.deepEqual([connections, commands], [0, 0]);
  await first.call("/game" + path + "/actions", 200, { actionId: "level" });
  const afterAction = await detail(first);
  assert.equal(afterAction.gameRoleId, "456");
  assert.equal(afterAction.avatarUrl, image);
  assert.equal(afterAction.power, 735000);
  assert.equal(afterAction.lastResources, null);
  const sample = async (diamond: number) => {
    data = {
      role: { diamond, gold: 0, items: {}, headImg: "http://bad.example.com" },
    };
    return ResourcesSchema.parse(
      await first.call("/game" + path + "/resources/refresh", 200, {}, "POST"),
    );
  };
  await sample(10);
  t.mock.timers.tick(1000);
  const latest = await sample(7);
  assert.equal(latest.items.find((i) => i.key === "diamond")?.delta, -3);
  assert.equal(latest.sampledAt, "2026-12-14T15:59:58.000Z");
  await first.app.close();
  const second = await start();
  t.after(async () => {
    await second.app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await second.call("login", 200, {
    identifier: user.username,
    password: user.password,
  });
  const restored = await detail(second);
  assert.deepEqual(restored, { ...afterAction, lastResources: latest });
  assert.deepEqual(await list(second), [{ ...restored, settingsMeta }]);
  t.mock.timers.tick(2000);
  assert.deepEqual((await detail(second)).lastResources, latest);
  assert.deepEqual(await list(second), [{ ...restored, settingsMeta }]);
  assert.deepEqual([connections, commands], [3, 3]);
  data = { role: { diamond: 12, gold: 0, items: {} } };
  const refreshed = ResourcesSchema.parse(
    await second.call("/game" + path + "/resources/refresh", 200, {}, "POST"),
  );
  assert.equal(refreshed.items.find((i) => i.key === "diamond")?.delta, 2);
  assert.deepEqual((await detail(second)).lastResources, refreshed);
  assert.deepEqual((await list(second))[0]?.lastResources, refreshed);
  assert.deepEqual([connections, commands], [4, 4]);
  await second.call(path, 200, { rawToken: key() }, "PATCH");
  const reset = await detail(second);
  assert.equal(reset.gameRoleId, null);
  assert.equal(reset.avatarUrl, null);
  assert.equal(reset.power, null);
  assert.equal(reset.lastResources, null);
});
