import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as c from "@xyzw/contracts";
import { fixture, env, account, key } from "../../test/client.js";
import { h5Login, uploadH5File } from "../../test/h5.js";
import { publicAddress, type Exchange } from "../../infrastructure/remote.js";

test("authorized imports, owner-bound selection, launch and server changes", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  const origin = "https://provider.example.org";
  const grant = key(),
    rawToken = key();
  const items = [
    { id: "a", server: "1", name: "A" },
    { id: "b", server: "2", name: "B" },
  ];
  const scanItems = [
    { ...items[0], power: null },
    { ...items[1], power: 0 },
    { id: "c", server: "3", name: "C", power: 800 },
    { id: "d", server: "4", name: "D", power: 800 },
    { id: "e", server: "5", name: "E" },
  ];
  let calls = 0;
  const exchange: Exchange = async (url, body) => {
    calls++;
    const expiresAt = new Date(Date.now() + 45000).toISOString();
    switch (url.pathname) {
      case "/import":
        return { name: "remote", server: "S1", rawToken };
      case "/bad":
        return {};
      case "/wechat/qr":
        return { handle: key(), qrUrl: origin + "/qr/image", expiresAt };
      case "/wechat/status":
        return { status: "approved" };
      case "/wechat/roles":
        return { items: scanItems, grant };
      case "/roles/list":
        return { items };
      case "/roles/authorize":
        return {
          items: c.ScanImportSchema.shape.ids
            .parse(body && "ids" in body ? body.ids : [])
            .map((id) => ({ id, rawToken: id === "a" ? h5Login() : rawToken })),
        };
      default:
        throw new Error("Unexpected request");
    }
  };
  const client = fixture(t, undefined, {
    exchange,
    env: {
      ...env(),
      AUTHORIZED_GAME_ORIGIN: origin,
      AUTHORIZED_GAME_KEY: key(),
      IMPORT_ALLOWED_HOSTS: "imports.example.org",
    },
  });
  const a = await client(),
    b = await client();
  const path = "/roles/import-url-proxy",
    wx = "/wechat-proxy/";
  await a.call(wx + "qrconnect", 401);
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const base = "https://imports.example.org";
  assert.equal(
    c.ImportUrlSchema.safeParse({ url: "http://imports.example.org" }).success,
    false,
  );
  for (const url of [
    base + "/import?token=x",
    "https://unknown.example.org",
    "https://127.0.0.1",
  ]) {
    await a.call(path, 400, { url });
  }
  assert.equal(calls, 0);
  for (const ip of [
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "::1",
    "192.168.1.1",
  ])
    assert.throws(() => publicAddress([ip]));
  await a.call(path, 502, { url: base + "/bad" });
  const imported = await b.call(path, 200, { url: base + "/import" });
  await b.call(path, 429, { url: base + "/import" });
  assert.ok(!JSON.stringify(imported).includes(rawToken));
  const start = c.ScanStartSchema.parse(await a.call(wx + "qrconnect"));
  const scan = wx + start.scanId;
  await b.call(scan + "/status", 404, undefined, "GET");
  await a.call(scan + "/status", 200, undefined, "GET");
  assert.deepEqual(await a.call(scan + "/roles", 200, undefined, "GET"), {
    items: [
      scanItems[2],
      scanItems[3],
      scanItems[1],
      scanItems[0],
      scanItems[4],
    ],
  });
  await a.call(scan + "/import", 409, { ids: ["other"] });
  const result = c.BatchImportRolesResponseSchema.parse(
    await a.call(scan + "/import", 200, { ids: ["a"] }),
  );
  assert.equal(result.items[0]?.name, "1-A");
  assert.equal(result.items[0]?.gameRoleId, "r1");
  assert.equal(result.items[0]?.serverId, undefined);
  assert.deepEqual(result.outcomes, [
    { candidateId: "a", roleId: result.items[0]?.id, status: "imported" },
  ]);
  await a.call(scan + "/import", 404, { ids: ["a"] });
  const repeatedScan =
    wx + c.ScanStartSchema.parse(await a.call(wx + "qrconnect")).scanId;
  await a.call(repeatedScan + "/status", 200, undefined, "GET");
  assert.deepEqual(await a.call(repeatedScan + "/import", 200, { ids: ["a"] }), {
    items: [],
    importedCount: 0,
    skippedCount: 1,
    outcomes: [
      { candidateId: "a", roleId: result.items[0]?.id, status: "skipped" },
    ],
  });
  const game = "/game/roles/" + result.items[0]?.id;
  await b.call(game + "/h5/status", 404, undefined, "GET");
  await b.call(game + "/h5/launch", 404);
  const status = async () =>
    c.H5StatusSchema.parse(
      await a.call(game + "/h5/status", 200, undefined, "GET"),
    ).state;
  assert.equal(await status(), "ready");
  await b.call(game + "/servers", 404, undefined, "GET");
  await a.call(game + "/servers", 200, undefined, "GET");
  await a.call(game + "/h5/launch", 409);
  assert.equal(await status(), "ready");
  await uploadH5File(a, result.items[0]!.id);
  await a.call(game + "/h5/launch", 200);
  assert.equal(await status(), "busy");
  await a.call(game + "/h5/launch", 409);
  await a.call(game + "/resources/refresh", 409, {}, "POST");
  await a.call("/tasks/" + result.items[0]?.id + "/run", 409, {
    modules: ["lineup-assistant"],
  });
  const second = c.RoleSummarySchema.parse(
    await a.call(game + "/switch", 200, { id: "b" }),
  );
  assert.deepEqual(
    await a.call(
      "/game/roles/" + second.id + "/h5/status",
      200,
      undefined,
      "GET",
    ),
    { state: "ready" },
  );
  t.mock.timers.tick(60001);
  assert.equal(await status(), "ready");
  const back = c.RoleSummarySchema.parse(
    await a.call("/game/roles/" + second.id + "/switch", 200, { id: "a" }),
  );
  assert.equal(back.id, result.items[0]?.id);
  await a.call(
    "/roles/" + result.items[0]?.id,
    200,
    { rawToken: key() },
    "PATCH",
  );
  await a.call(game + "/servers", 409, undefined, "GET");
  assert.equal(await status(), "ready");
});

test("same-name roles require unique roster IDs and an exact authorization set", async (t) => {
  const origin = "https://provider.example.org";
  const grant = key();
  const one = { id: "one", server: "1", name: "same" };
  const two = { id: "two", server: "2", name: "same" };
  let items = [one, { ...two, id: one.id }];
  let issued: string[] = [];
  let attempts = 0;
  const client = fixture(t, undefined, {
    env: {
      ...env(),
      AUTHORIZED_GAME_ORIGIN: origin,
      AUTHORIZED_GAME_KEY: key(),
    },
    exchange: async (url) => {
      switch (url.pathname) {
        case "/wechat/qr":
          return {
            handle: key(),
            qrUrl: origin + "/qr",
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          };
        case "/wechat/status":
          return { status: "approved" };
        case "/wechat/roles":
          return { items, grant };
        case "/roles/list":
          return { items };
        case "/roles/authorize":
          attempts++;
          return { items: issued.map((id) => ({ id, rawToken: key() })) };
        default:
          throw new Error("Unexpected request");
      }
    },
  });
  const { call } = await client();
  await call("register", 200, account());
  const wx = "/wechat-proxy/";
  const { scanId } = c.ScanStartSchema.parse(await call(wx + "qrconnect"));
  const path = wx + scanId + "/import";
  const ids = ["one", "two"];
  await call(wx + scanId + "/status", 200, undefined, "GET");
  await call(wx + scanId + "/roles", 502, undefined, "GET");
  await call(path, 502, { ids });
  assert.equal(attempts, 0);
  items = [one, two];
  for (const invalid of [["one"], ["one", "one"], ["one", "other"]]) {
    issued = invalid;
    await call(path, 502, { ids });
  }
  issued = ["two", "one"];
  const batch = c.BatchImportRolesResponseSchema.parse(
    await call(path, 200, { ids }),
  );
  assert.deepEqual(
    batch.items.map((r) => r.name),
    ["1-same", "2-same"],
  );
  items = [one, { ...two, id: one.id }];
  const game = "/game/roles/" + batch.items[0]!.id;
  await call(game + "/servers", 502, undefined, "GET");
  await call(game + "/switch", 502, { id: one.id });
  items = [one, two, { ...two, id: "three", server: "3" }];
  issued = ["three", "extra"];
  await call(game + "/switch", 502, { id: "three" });
});

test("WeChat configuration is private and unavailable without a provider", async (t) => {
  const { call } = await fixture(t)();
  const path = "/wechat-proxy/availability";
  await call(path, 401, undefined, "GET");
  await call("register", 200, account());
  assert.deepEqual(await call(path, 200, undefined, "GET"), {
    configured: false,
    mode: "unavailable",
    supportsBinImport: false,
    supportsRescanRenewal: false,
  });
  await call("/wechat-proxy/qrconnect", 503);
});

test("WeChat approval is scoped to the current code and expires before import", async (t) => {
  const origin = "https://provider.example.org";
  let status = "pending";
  let roleRequests = 0;
  const { call } = await fixture(t, undefined, {
    env: {
      ...env(),
      AUTHORIZED_GAME_ORIGIN: origin,
      AUTHORIZED_GAME_KEY: key(),
    },
    exchange: async (url) => {
      if (url.pathname === "/wechat/qr")
        return {
          handle: key(),
          qrUrl: origin + "/qr",
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        };
      if (url.pathname === "/wechat/status") return { status };
      roleRequests++;
      return { items: [], grant: key() };
    },
  })();
  await call("register", 200, account());
  const base = "/wechat-proxy/";
  const start = async () =>
    base + c.ScanStartSchema.parse(await call(base + "qrconnect")).scanId;
  const get = (path: string, code = 200) => call(path, code, undefined, "GET");
  assert.deepEqual(await get(base + "availability"), {
    configured: true,
    mode: "authorized_service",
    supportsBinImport: false,
    supportsRescanRenewal: false,
  });
  const first = await start();
  assert.deepEqual(await get(first + "/status"), { status });
  await get(first + "/roles", 409);
  await call(first + "/import", 409, { ids: ["a"] });
  status = "approved";
  await get(first + "/status");
  await call("/roles/import-bin", 503, {
    uploadToken: randomUUID(),
    ids: ["a"],
  });
  const second = await start();
  await get(first + "/roles", 404);
  await get(second + "/roles", 409);
  status = "expired";
  assert.deepEqual(await get(second + "/status"), { status });
  await call(second + "/import", 404, { ids: ["a"] });
  assert.equal(roleRequests, 0);
});
