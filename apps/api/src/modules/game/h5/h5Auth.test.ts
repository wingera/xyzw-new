import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as c from "@xyzw/contracts";
import { bon, unpack, prepareH5Bin } from "@xyzw/protocol";
import { fixture, account, key, env } from "../../../test/client.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readEnv } from "../../../config/env.js";
import { gameData } from "../../../config/gameData.js";
import { openDatabase } from "../../../db/client.js";
import { auditLogs } from "../../../db/schema/auth.js";
import { presets } from "../../../db/schema/game.js";
import { h5Login, h5File, uploadH5File as upload } from "../../../test/h5.js";
import { AssetCatalog } from "../../game-assets/catalog.js";
import { GameFileCache } from "../../game-assets/fileCache.js";
import { storageRoot } from "../../game-assets/files.js";
import { UPSTREAM_MANIFEST_URL } from "../../game-assets/remoteSync.js";

const DEVICE = "device-0123456789abcdef";
const OTHER_DEVICE = "device-fedcba9876543210";
const origin = "http://localhost:5173";

async function setup(t: TestContext, manifest?: string, assets?: string) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  const db = openDatabase(":memory:");
  const client = fixture(t, undefined, {
    db,
    env: { ...env(), H5_FEATURE_MANIFEST: manifest, GAME_ASSETS_ROOT: assets,
      GAME_ASSETS_H5_FILE_CACHE: assets ? "true" : "false" },
    exchange: async () => assert.fail("H5 must be local"),
  });
  const a = await client();
  const owner = account();
  await a.call("register", 200, owner);
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "Test",
      server: "1",
      rawToken: h5Login(),
    }),
  );
  return { ...a, db, client, owner, id, base: "/game/roles/" + id + "/h5/" };
}

type Client = Awaited<ReturnType<typeof setup>>;

test("H5 runtime session delivers one BIN and heartbeats within the lease", async (t) => {
  const a = await setup(t);
  const binId = await upload(a, a.id);
  const launch = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const lease = { leaseId: launch.leaseId };
  const path = "/api/v1" + a.base + "session";
  const noCsrf = await a.app.inject({
    method: "POST",
    url: path,
    cookies: a.cookies,
    payload: lease,
  });
  assert.equal(noCsrf.statusCode, 403);
  const res = await a.app.inject({
    method: "POST",
    url: path,
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token, origin },
    payload: lease,
  });
  assert.equal(res.statusCode, 200);
  const bootstrap = c.H5SessionBootstrapSchema.parse(res.json().data);
  assert.equal(bootstrap.type, "xyfb-h5-session-bootstrap");
  const { cookieName } = bootstrap.session;
  assert.equal(bootstrap.session.serverId, "28");
  assert.equal(bootstrap.session.heartbeatIntervalSeconds, 20);
  assert.deepEqual(bootstrap.session.scripts, []);
  assert.equal(bootstrap.session.expiresAt, Date.now() + 60000);
  const cookie = res.cookies.find((item) => item.name === cookieName);
  assert.ok(cookie);
  assert.equal(cookie.path, "/api/h5");
  assert.ok(cookie.httpOnly);
  const jars = { ...a.cookies, [cookieName]: cookie.value };
  const headers = {
    origin,
    "x-h5-cookie": cookieName,
    "x-h5-device": DEVICE,
  };

  // The workbench session is what authorises /api/h5, not the H5 cookie alone.
  const anonymous = await a.app.inject({
    method: "GET",
    url: "/api/h5/sessions/context",
    cookies: { [cookieName]: cookie.value },
    headers,
  });
  assert.equal(anonymous.statusCode, 401);

  const read = () =>
    a.app.inject({
      method: "GET",
      url: "/api/h5/sessions/context",
      cookies: jars,
      headers,
    });
  const first = await read();
  assert.equal(first.statusCode, 200);
  const context = c.H5AuthContextSchema.parse(first.json());
  assert.equal(context.data.filename, binId + ".bin");
  assert.deepEqual(context.data.scripts, []);
  const delivered = Buffer.from(context.data.accountBase64, "base64");
  assert.equal(delivered.readUInt16BE(), 0x706c);
  // prepareH5Bin validates the BON payload and keeps an existing LX intact.
  assert.ok(prepareH5Bin(delivered).equals(delivered));
  assert.equal((await read()).statusCode, 409);

  // The workbench download shares the same single-read allowance.
  await a.call(a.base + "bin", 409, lease);

  t.mock.timers.tick(20000);
  const heartbeat = () =>
    a.app.inject({
      method: "POST",
      url: "/api/h5/sessions/heartbeat",
      cookies: jars,
      headers,
      payload: {},
    });
  const beat = await heartbeat();
  assert.equal(beat.statusCode, 200);
  assert.equal(
    c.H5AuthHeartbeatSchema.parse(beat.json()).data.expiresAt,
    Date.now() + 60000,
  );
  t.mock.timers.tick(61000);
  assert.equal((await heartbeat()).statusCode, 401);
  assert.equal((await read()).statusCode, 401);
});

test("H5 runtime session requires the launching login, an active lease and a linked BIN", async (t) => {
  const a = await setup(t);
  await upload(a, a.id);
  const launch = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const mint = (client: Pick<Client, "app" | "cookies" | "token">) =>
    client.app.inject({
      method: "POST",
      url: "/api/v1" + a.base + "session",
      cookies: client.cookies,
      headers: { "x-csrf-token": client.token, origin },
      payload: { leaseId: launch.leaseId },
    });
  const b = await a.client();
  await b.call("login", 200, {
    identifier: a.owner.username,
    password: a.owner.password,
  });
  assert.equal((await mint(b)).statusCode, 409);
  const first = await mint(a);
  assert.equal(first.statusCode, 200);
  const cookieName = c.H5SessionBootstrapSchema.parse(first.json().data).session
    .cookieName;
  const cookie = first.cookies.find((item) => item.name === cookieName)!;
  const headers = { origin, "x-h5-cookie": cookieName, "x-h5-device": DEVICE };
  const jars = { ...a.cookies, [cookieName]: cookie.value };

  // A missing device header is a validation failure, not an auth assumption.
  assert.equal(
    (
      await a.app.inject({
        method: "GET",
        url: "/api/h5/sessions/context",
        cookies: jars,
        headers: { origin, "x-h5-cookie": cookieName },
      })
    ).statusCode,
    400,
  );

  const context = await a.app.inject({
    method: "GET",
    url: "/api/h5/sessions/context",
    cookies: jars,
    headers,
  });
  assert.equal(context.statusCode, 200);

  // Device binding: a different frame cannot keep the session alive, and a
  // mismatch revokes the whole runtime session.
  const stolen = await a.app.inject({
    method: "POST",
    url: "/api/h5/sessions/heartbeat",
    cookies: jars,
    headers: { ...headers, "x-h5-device": OTHER_DEVICE },
    payload: {},
  });
  assert.equal(stolen.statusCode, 401);
  assert.equal(
    (
      await a.app.inject({
        method: "GET",
        url: "/api/h5/sessions/context",
        cookies: jars,
        headers,
      })
    ).statusCode,
    401,
  );

  const noBin = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "NoBin",
      server: "2",
      rawToken: key(),
    }),
  );
  await a.call("/game/roles/" + noBin.id + "/h5/launch", 409);

  // Pausing revokes the player, which also drops its runtime session.
  const paused = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "Paused",
      server: "3",
      rawToken: h5Login("r3"),
    }),
  );
  await upload(a, paused.id, h5File("r3", 30));
  const pausedLease = c.H5LaunchSchema.parse(
    await a.call("/game/roles/" + paused.id + "/h5/launch"),
  );
  const third = await a.app.inject({
    method: "POST",
    url: "/api/v1/game/roles/" + paused.id + "/h5/session",
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token, origin },
    payload: { leaseId: pausedLease.leaseId },
  });
  assert.equal(third.statusCode, 200);
  const thirdCookie = c.H5SessionBootstrapSchema.parse(third.json().data)
    .session.cookieName;
  const thirdValue = third.cookies.find((item) => item.name === thirdCookie)!;
  await a.saveSettings(
    "/roles/" + paused.id + "/settings",
    { pausedUntil: new Date(Date.now() + 60000).toISOString() },
  );
  const pausedBeat = await a.app.inject({
    method: "POST",
    url: "/api/h5/sessions/heartbeat",
    cookies: { ...a.cookies, [thirdCookie]: thirdValue.value },
    headers: { origin, "x-h5-cookie": thirdCookie, "x-h5-device": DEVICE },
    payload: {},
  });
  assert.equal(pausedBeat.statusCode, 401);
});

test("H5 runtime context rejects unknown cookies and closed leases", async (t) => {
  const a = await setup(t);
  await upload(a, a.id);
  const launch = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const res = await a.app.inject({
    method: "POST",
    url: "/api/v1" + a.base + "session",
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token, origin },
    payload: { leaseId: launch.leaseId },
  });
  const bootstrap = c.H5SessionBootstrapSchema.parse(res.json().data);
  const cookieName = bootstrap.session.cookieName;
  const cookie = res.cookies.find((item) => item.name === cookieName)!;
  const headers = { origin, "x-h5-cookie": cookieName, "x-h5-device": DEVICE };
  const jars = { ...a.cookies, [cookieName]: cookie.value };
  await a.call(a.base + "close", 200, { leaseId: launch.leaseId });
  assert.equal(
    (
      await a.app.inject({
        method: "GET",
        url: "/api/h5/sessions/context",
        cookies: jars,
        headers,
      })
    ).statusCode,
    401,
  );
  assert.equal(
    (
      await a.app.inject({
        method: "GET",
        url: "/api/h5/sessions/context",
        cookies: { ...a.cookies },
        headers: { ...headers, "x-h5-cookie": "XYFB_H5_AAAAAAAAAAAAAAAA" },
      })
    ).statusCode,
    401,
  );
});

test("H5 feature bundles are disabled and invalid names are rejected", async (t) => {
  const a = await setup(t);
  const feature = (name: string) =>
    a.app.inject({
      method: "GET",
      url: "/api/h5/features/" + name + "/bundle",
      cookies: a.cookies,
      headers: { origin },
    });
  assert.equal((await feature("d1.js")).statusCode, 404);
  assert.equal((await feature("no-extension")).statusCode, 400);
});

test("H5 serves the approved preset intersection during an active launch", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-h5-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, "approved.json");
  const script = "/* test feature */";
  const hash = createHash("sha256").update(script).digest("hex");
  for (const id of ["e1", "e2"]) writeFileSync(join(dir, id + ".js"), script);
  writeFileSync(manifest, JSON.stringify({ e1: hash, e2: hash }));
  const a = await setup(t, manifest);
  const features = c.H5FeaturesSchema.parse(
    await a.call("/game/h5/features", 200, undefined, "GET"),
  );
  assert.deepEqual(
    features.items.map((f) => f.id),
    ["e1", "e2"],
  );
  assert.ok(!JSON.stringify(features).includes(hash));
  await upload(a, a.id);
  await a.call(a.base + "preset", 200, { enabled: ["e1", "e3"] }, "PUT");
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const issued = await a.app.inject({
    method: "POST",
    url: "/api/v1" + a.base + "session",
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token, origin },
    payload: { leaseId },
  });
  const { session } = c.H5SessionBootstrapSchema.parse(issued.json().data);
  assert.deepEqual(session.scripts, ["e1.js"]);
  const cookie = issued.cookies.find((v) => v.name === session.cookieName)!;
  const read = (id: string) =>
    a.app.inject({
      url: "/api/h5/features/" + id + ".js/bundle",
      cookies: { ...a.cookies, [cookie.name]: cookie.value },
      headers: { origin, "x-h5-cookie": cookie.name, "x-h5-device": DEVICE },
    });
  assert.equal((await read("e1")).statusCode, 409);
  const initialized = await a.app.inject({
    url: "/api/h5/sessions/context",
    cookies: { ...a.cookies, [cookie.name]: cookie.value },
    headers: { origin, "x-h5-cookie": cookie.name, "x-h5-device": DEVICE },
  });
  assert.equal(initialized.statusCode, 200);
  const file = await read("e1");
  assert.equal(file.statusCode, 200);
  assert.equal(file.body, script);
  assert.equal((await read("e2")).statusCode, 404);
  assert.equal((await read("e3")).statusCode, 404);
  await a.call(a.base + "close", 200, { leaseId });
  assert.equal((await read("e1")).statusCode, 401);
  writeFileSync(join(dir, "e1.js"), "changed");
  assert.throws(() => gameData({ H5_FEATURE_MANIFEST: manifest }));
});

test("H5 runtime routes are part of the generated OpenAPI document", async (t) => {
  const a = await setup(t);
  const spec = await a.app.inject("/api/v1/openapi.json");
  assert.equal(spec.statusCode, 200);
  const paths = spec.json().paths as Record<string, Record<string, unknown>>;
  assert.ok(paths["/api/h5/sessions/context"]?.get);
  assert.ok(paths["/api/h5/sessions/heartbeat"]?.post);
  assert.ok(paths["/api/h5/features/{name}/bundle"]?.get);
  for (const [path, method] of [
    ["/api/h5/features/{name}/bundle", "get"],
    ["/api/h5/sessions/context", "get"],
    ["/api/h5/sessions/heartbeat", "post"],
    ["/api/h5/sessions/preferences", "put"],
  ] as const) {
    const route = spec.json().paths[path][method];
    for (const name of ["x-h5-cookie", "x-h5-device"]) {
      assert.ok(
        route.parameters.some(
          (param: { in: string; name: string; required: boolean }) =>
            param.in === "header" && param.name === name && param.required,
        ),
      );
    }
  }
  for (const endpoint of ["launch", "context", "renew"]) {
    const route =
      spec.json().paths["/api/v1/game/roles/{roleId}/h5/" + endpoint].post;
    assert.ok(
      route.responses["200"].content[
        "application/json"
      ].schema.properties.data.required.includes("binId"),
    );
  }
});

async function issue(a: Client, leaseId: string, base = a.base) {
  const result = await a.app.inject({
    method: "POST",
    url: "/api/v1" + base + "session",
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token, origin },
    payload: { leaseId },
  });
  assert.equal(result.statusCode, 200);
  const { session } = c.H5SessionBootstrapSchema.parse(result.json().data);
  const cookie = result.cookies.find((c) => c.name === session.cookieName);
  assert.ok(cookie);
  const request = (
    method: "HEAD" | "GET" | "POST" = "GET",
    device = DEVICE,
    clientBuild?: string,
  ) =>
    a.app.inject({
      method,
      url: "/api/h5/sessions/" + (method === "POST" ? "heartbeat" : "context"),
      cookies: { ...a.cookies, [cookie.name]: cookie.value },
      headers: {
        origin,
        "x-h5-cookie": cookie.name,
        "x-h5-device": device,
        ...(clientBuild ? { "x-h5-client-build": clientBuild } : {}),
      },
      ...(method === "POST" && { payload: {} }),
    });
  return { session, cookie, request, cookies: result.cookies };
}

test("runtime HEAD is inert, reissue revokes the old page and two collection paths share one allowance", async (t) => {
  const a = await setup(t);
  await upload(a, a.id);
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const first = await issue(a, leaseId);
  const second = await issue(a, leaseId);
  assert.equal((await first.request()).statusCode, 401);
  assert.equal((await second.request("HEAD", OTHER_DEVICE)).statusCode, 404);
  assert.equal(second.cookie.maxAge, 60);
  assert.equal(
    second.cookies.find((c) => c.name === first.cookie.name)?.maxAge,
    0,
  );
  const reads = await Promise.all([
    second.request(),
    a.app.inject({
      method: "POST",
      url: "/api/v1" + a.base + "bin",
      cookies: a.cookies,
      headers: { "x-csrf-token": a.token },
      payload: { leaseId },
    }),
  ]);
  assert.deepEqual(reads.map((r) => r.statusCode).sort(), [200, 409]);
  for (const result of reads)
    assert.match(String(result.headers["cache-control"]), /no-store/);
  await a.call(a.base + "session", 409, { leaseId });
  const beat = await second.request("POST");
  assert.equal(beat.statusCode, 200);
  assert.equal(
    beat.cookies.find((c) => c.name === second.cookie.name)?.maxAge,
    60,
  );
  const closed = await a.app.inject({
    method: "POST",
    url: "/api/v1" + a.base + "close",
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token },
    payload: { leaseId },
  });
  assert.equal(closed.statusCode, 200);
  assert.equal(
    closed.cookies.find((c) => c.name === second.cookie.name)?.maxAge,
    0,
  );
  assert.equal((await second.request("POST")).statusCode, 401);
});

test("unlink and relink cannot revive a pinned BIN or affect a different launch", async (t) => {
  const a = await setup(t);
  const binId = await upload(a, a.id);
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const old = await issue(a, leaseId);
  const link = "/bins/" + binId;
  await a.call(link, 200, { roleId: null }, "PATCH");
  await a.call(link, 200, { roleId: a.id, requireH5Match: true }, "PATCH");
  assert.equal((await old.request()).statusCode, 401);
  await a.call(a.base + "renew", 409, { leaseId });
  const next = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const current = await issue(a, next.leaseId);
  assert.equal((await current.request()).statusCode, 200);
  await a.call(link, 200, undefined, "DELETE");
  assert.equal((await current.request("POST")).statusCode, 401);
  await a.call(a.base + "renew", 409, { leaseId: next.leaseId });
});

test("a renewed workbench lease cannot outlive a failed or expired runtime", async (t) => {
  const a = await setup(t);
  await upload(a, a.id);
  for (const mode of ["expired", "device"] as const) {
    const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
    const page = await issue(a, leaseId);
    assert.equal((await page.request()).statusCode, 200);
    t.mock.timers.tick(35000);
    await a.call(a.base + "renew", 200, { leaseId });
    if (mode === "expired") t.mock.timers.tick(25000);
    else
      assert.equal((await page.request("POST", OTHER_DEVICE)).statusCode, 401);
    await a.call(a.base + "renew", 409, { leaseId });
    assert.equal((await page.request("POST")).statusCode, 401);
    assert.deepEqual(await a.call(a.base + "status", 200, undefined, "GET"), {
      state: "ready",
    });
  }
});

test("a workbench logout frees just that login family, revoke-all frees every role", async (t) => {
  const a = await setup(t);
  const b = await a.client();
  await b.call("login", 200, {
    identifier: a.owner.username,
    password: a.owner.password,
  });
  const other = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "Other",
      server: "1",
      rawToken: h5Login("r2"),
    }),
  );
  const two = "/game/roles/" + other.id + "/h5/";
  await upload(a, a.id);
  await upload(a, other.id, h5File("r2", 1_000_028));
  const one = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const old = await issue(a, one.leaseId);
  const active = c.H5LaunchSchema.parse(await b.call(two + "launch"));
  await a.call("refresh");
  assert.equal((await old.request()).statusCode, 200);
  await a.call("logout");
  assert.deepEqual(await b.call(a.base + "status", 200, undefined, "GET"), {
    state: "ready",
  });
  await b.call(two + "renew", 200, { leaseId: active.leaseId });
  await a.call("login", 200, {
    identifier: a.owner.username,
    password: a.owner.password,
  });
  await a.call(a.base + "launch");
  await a.call("logout-all");
  await b.call("login", 200, {
    identifier: a.owner.username,
    password: a.owner.password,
  });
  for (const base of [a.base, two])
    assert.deepEqual(await b.call(base + "status", 200, undefined, "GET"), {
      state: "ready",
    });
});

test("runtime contracts bound large base64 without a RegExp stack overflow", () => {
  const schema = c.H5AuthContextSchema.shape.data.shape.accountBase64;
  const large = Buffer.alloc(8 * 1024 * 1024, 42).toString("base64");
  assert.ok(schema.safeParse(large).success);
  for (const malformed of [
    "",
    "a",
    "a===",
    "AB=C",
    "AB==\n",
    "AAAA====",
    "A".repeat(12 * 1024 * 1024),
  ])
    assert.ok(!schema.safeParse(malformed).success);
  for (const name of [
    "../d1.js",
    "e10.js",
    "feature-d1.js",
    "d1.js?debug",
    "f1.JS",
  ])
    assert.ok(!c.H5RuntimeScriptSchema.safeParse(name).success);
});

test("three same-server slots use distinct full server IDs, devices, scripts and live leases", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-multi-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, "approved.json");
  const ids = ["d1", "e2", "f3"];
  const approved: Record<string, string> = {};
  for (const id of ids) {
    const script = "/* " + id + " */";
    approved[id] = createHash("sha256").update(script).digest("hex");
    writeFileSync(join(dir, id + ".js"), script);
  }
  writeFileSync(manifest, JSON.stringify(approved));
  const a = await setup(t, manifest);
  const windows = await Promise.all(
    ids.map(async (id, slot) => {
      const gameRoleId = "slot" + slot;
      const serverId = 28 + slot * 1_000_000;
      const role = c.RoleSummarySchema.parse(
        await a.call("/roles", 200, {
          name: "Player" + slot,
          server: "1服",
          rawToken: h5Login(gameRoleId),
        }),
      );
      const binId = await upload(a, role.id, h5File(gameRoleId, serverId));
      const base = "/game/roles/" + role.id + "/h5/";
      await a.call(base + "preset", 200, { enabled: [id] }, "PUT");
      const launch = c.H5LaunchSchema.parse(
        await a.call(base + "launch", 200, { binId }),
      );
      const lease = { leaseId: launch.leaseId };
      const page = await issue(a, launch.leaseId, base);
      const device = DEVICE + slot;
      assert.equal(page.session.serverId, String(serverId));
      assert.deepEqual(page.session.scripts, [id + ".js"]);
      const result = await page.request("GET", device);
      assert.equal(result.statusCode, 200);
      const data = c.H5AuthContextSchema.parse(result.json()).data;
      assert.equal(data.filename, binId + ".bin");
      const file = bon.decode(
        unpack(Buffer.from(data.accountBase64, "base64"), 8192),
      );
      assert.ok(
        file &&
          typeof file === "object" &&
          "roleId" in file &&
          file.roleId === gameRoleId,
      );
      assert.ok("serverId" in file && file.serverId === serverId);
      return { page, base, lease, device, id };
    }),
  );
  assert.equal(new Set(windows.map((w) => w.page.session.cookieName)).size, 3);
  const cookies = {
    ...a.cookies,
    ...Object.fromEntries(
      windows.map(({ page }) => [page.cookie.name, page.cookie.value]),
    ),
  };
  for (const { page, device, id } of windows) {
    for (const candidate of ids) {
      const bundle = await a.app.inject({
        url: "/api/h5/features/" + candidate + ".js/bundle",
        cookies,
        headers: {
          origin,
          "x-h5-device": device,
          "x-h5-cookie": page.session.cookieName,
        },
      });
      assert.equal(bundle.statusCode, candidate === id ? 200 : 404);
      assert.match(String(bundle.headers["cache-control"]), /no-store/);
    }
  }
  for (let round = 0; round < 5; round++) {
    t.mock.timers.tick(20000);
    await Promise.all(
      windows.map(async ({ page, base, lease, device }) => {
        const [beat, renew] = await Promise.all([
          page.request("POST", device),
          a.call(base + "renew", 200, lease),
        ]);
        assert.equal(beat.statusCode, 200);
        assert.equal(c.H5LaunchSchema.parse(renew).leaseId, lease.leaseId);
      }),
    );
  }
  const middle = windows[1]!;
  await a.call(middle.base + "close", 200, middle.lease);
  assert.equal(
    (await middle.page.request("POST", middle.device)).statusCode,
    401,
  );
  for (const slot of [0, 2]) {
    const current = windows[slot]!;
    assert.equal(
      (await current.page.request("POST", current.device)).statusCode,
      200,
    );
    await a.call(current.base + "close", 200, current.lease);
  }
});

test("authentication revocation on refresh replay releases only the affected family", async (t) => {
  const a = await setup(t);
  const second = await a.client();
  await second.call("login", 200, {
    identifier: a.owner.username,
    password: a.owner.password,
  });
  await upload(a, a.id);
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const page = await issue(a, leaseId);
  const stale = { ...a.cookies };
  await a.call("refresh");
  assert.equal((await page.request()).statusCode, 200);
  const replay = await a.app.inject({
    url: "/api/v1/auth/refresh",
    method: "POST",
    cookies: stale,
    headers: { origin, "x-csrf-token": a.token },
  });
  assert.equal(replay.statusCode, 401);
  await second.call(a.base + "launch", 200);
  assert.equal((await page.request("POST")).statusCode, 401);
});

test("H5 limits apply per account even behind one reverse proxy", async (t) => {
  const a = await setup(t);
  const b = await a.client();
  await b.call("register", 200, {
    ...account(),
    username: "Second",
    email: "second@example.org",
  });
  const role = c.RoleSummarySchema.parse(
    await b.call("/roles", 200, {
      name: "Other",
      server: "1",
      rawToken: h5Login(),
    }),
  );
  await upload(b, role.id);
  for (let i = 0; i < 12; i++) await a.call(a.base + "launch", 409);
  await a.call(a.base + "launch", 429);
  await b.call("/game/roles/" + role.id + "/h5/launch", 200);
});

test("feature manifests accept all 27 bounded metadata entries and reject desktop bytecode", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-manifest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, "manifest.json");
  const ids = Object.entries({ d: 13, e: 9, f: 5 }).flatMap(([prefix, count]) =>
    Array.from({ length: count }, (_, i) => prefix + (i + 1)),
  );
  const bytes = Buffer.from("/* harmless local sample */");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  for (const id of ids) writeFileSync(join(dir, id + ".js"), bytes);
  writeFileSync(
    manifest,
    JSON.stringify(
      Object.fromEntries(
        ids.map((id) => [
          id,
          {
            sha256,
            name: "名".repeat(64),
            category: "类".repeat(32),
            version: "test",
          },
        ]),
      ),
    ),
  );
  const load = () => gameData({ H5_FEATURE_MANIFEST: manifest });
  assert.equal(load().features.length, 27);
  for (const invalid of [
    Buffer.from("EVBC0001" + " ".repeat(64)),
    Buffer.from([0xff, 0xfe]),
    Buffer.from("MZ\x00binary"),
    Buffer.alloc(512 * 1024 + 1, 0x61),
  ]) {
    writeFileSync(join(dir, "d1.js"), invalid);
    writeFileSync(
      manifest,
      JSON.stringify({
        d1: createHash("sha256").update(invalid).digest("hex"),
      }),
    );
    assert.throws(load, /清单/);
  }
});

test("H5 audit contains route templates and outcomes only, including denied reads", async (t) => {
  const a = await setup(t);
  const binId = await upload(a, a.id);
  await a.call(a.base + "identity?binId=" + binId, 200, undefined, "GET");
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const page = await issue(a, leaseId);
  const first = await page.request();
  assert.equal(first.statusCode, 200);
  assert.equal((await page.request()).statusCode, 409);
  const denied = await a.app.inject({
    url: "/api/h5/sessions/heartbeat",
    method: "POST",
    cookies: { ...a.cookies, [page.cookie.name]: page.cookie.value },
    headers: {
      origin: "https://other.example.org",
      "x-h5-device": DEVICE,
      "x-h5-cookie": page.cookie.name,
    },
    payload: {},
  });
  assert.equal(denied.statusCode, 403);
  assert.equal((await page.request("POST")).statusCode, 200);
  const audit = a.db
    .select()
    .from(auditLogs)
    .all()
    .filter((log) => log.action.includes("/h5/"));
  assert.ok(
    audit.some(
      (log) =>
        log.action === "GET /api/v1/game/roles/:roleId/h5/identity" &&
        log.status === 200,
    ),
  );
  assert.deepEqual(
    audit
      .filter((log) => log.action === "GET /api/h5/sessions/context")
      .map((log) => log.status)
      .sort(),
    [200, 409],
  );
  const payload = JSON.stringify(audit);
  for (const excluded of [
    binId,
    leaseId,
    page.cookie.name,
    page.cookie.value,
    DEVICE,
    first.json().data.accountBase64,
  ])
    assert.ok(!payload.includes(excluded));
});

test(
  "H5 rotation closes only the old WS normally while logout still rejects connections",
  { timeout: 8000 },
  async (t) => {
    const a = await setup(t);
    await upload(a, a.id);
    const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
    const page = await issue(a, leaseId);
    assert.equal((await page.request()).statusCode, 200);
    const previous = await a.connect();
    const rotated = once(previous, "close");
    await a.call("refresh");
    assert.equal((await rotated)[0], c.WS_CLOSE_CODES.rotated);
    assert.equal((await page.request("POST")).statusCode, 200);
    await a.call(a.base + "renew", 200, { leaseId });
    const current = await a.connect();
    const revoked = once(current, "close");
    await a.call("logout");
    assert.equal((await revoked)[0], c.WS_CLOSE_CODES.policy);
    assert.equal((await page.request("POST")).statusCode, 401);
  },
);

test("workbench status, files, preset and feature reads have independent budgets", async (t) => {
  const a = await setup(t);
  const other = await a.client();
  await other.call("register", 200, {
    ...account(),
    username: "Second",
    email: "second@example.org",
  });
  const role = c.RoleSummarySchema.parse(
    await other.call("/roles", 200, {
      name: "B",
      server: "1",
      rawToken: h5Login(),
    }),
  );
  for (let i = 0; i < 60; i++)
    await a.call(a.base + "status", 200, undefined, "GET");
  await a.call(a.base + "status", 429, undefined, "GET");
  for (const path of [a.base + "preset", "/bins", "/game/h5/features"])
    await a.call(path, 200, undefined, "GET");
  await other.call(
    "/game/roles/" + role.id + "/h5/status",
    200,
    undefined,
    "GET",
  );
});

test("a large valid BIN survives protocol conversion and the complete HTTP serializer once", async (t) => {
  const a = await setup(t);
  const payload = randomBytes(7 * 1024 * 1024);
  await upload(a, a.id, h5File("r1", 28, { payload }));
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const page = await issue(a, leaseId);
  const response = await page.request();
  assert.equal(response.statusCode, 200);
  const data = c.H5AuthContextSchema.parse(response.json()).data;
  const raw = unpack(
    Buffer.from(data.accountBase64, "base64"),
    8 * 1024 * 1024,
  );
  try {
    const file = bon.decode(raw);
    assert.ok(
      file &&
        typeof file === "object" &&
        "payload" in file &&
        file.payload instanceof Uint8Array,
    );
    assert.ok(payload.equals(file.payload));
  } finally {
    raw.fill(0);
    payload.fill(0);
  }
  assert.equal((await page.request()).statusCode, 409);
});

test("published incompatibilities work in either order and stale saved presets cannot reserve the role", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-conflicts-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, "features.json");
  const sample = "/* offline only */";
  const sha256 = createHash("sha256").update(sample).digest("hex");
  for (const id of ["d1", "f1", "e3"])
    writeFileSync(join(dir, id + ".js"), sample);
  const write = (conflictsWith: string[]) =>
    writeFileSync(
      manifest,
      JSON.stringify({
        d1: { sha256, name: "test 1", category: "d", conflictsWith },
        f1: sha256,
        e3: sha256,
      }),
    );
  for (const ids of [["d1"], ["e1"], ["f1", "f1"], ["../e3"]]) {
    write(ids);
    assert.throws(() => gameData({ H5_FEATURE_MANIFEST: manifest }), /清单/);
  }
  write(["f1"]);
  const a = await setup(t, manifest);
  await upload(a, a.id);
  const features = c.H5FeaturesSchema.parse(
    await a.call("/game/h5/features", 200, undefined, "GET"),
  );
  assert.deepEqual(
    features.items.map((f) => f.conflictsWith),
    [["f1"], ["d1"], undefined],
  );
  for (const enabled of [
    ["d1", "f1"],
    ["f1", "e3", "d1"],
  ]) {
    await a.call(a.base + "preset", 409, { enabled }, "PUT");
  }
  assert.deepEqual(await a.call(a.base + "preset", 200, undefined, "GET"), {
    enabled: [],
  });
  a.db
    .insert(presets)
    .values({ roleId: a.id, enabled: ["d1", "f1"] })
    .run();
  await a.call(a.base + "launch", 409);
  assert.deepEqual(await a.call(a.base + "status", 200, undefined, "GET"), {
    state: "ready",
  });
  await a.call(a.base + "preset", 200, { enabled: ["d1", "e3"] }, "PUT");
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const page = await issue(a, leaseId);
  const bundle = (device: string) =>
    a.app.inject({
      url: "/api/h5/features/d1.js/bundle",
      cookies: { ...a.cookies, [page.cookie.name]: page.cookie.value },
      headers: {
        origin,
        "x-h5-cookie": page.cookie.name,
        "x-h5-device": device,
      },
    });
  // A premature read must not claim a device or unlock the bundle.
  assert.equal((await bundle(OTHER_DEVICE)).statusCode, 409);
  assert.equal((await page.request("POST")).statusCode, 200);
  assert.equal((await bundle(DEVICE)).statusCode, 409);
  const bytes = await a.app.inject({
    method: "POST",
    url: "/api/v1" + a.base + "bin",
    cookies: a.cookies,
    headers: { origin, "x-csrf-token": a.token },
    payload: { leaseId },
  });
  assert.equal(bytes.statusCode, 200);
  assert.equal((await page.request()).statusCode, 409);
  assert.equal((await bundle(DEVICE)).statusCode, 409);
  await a.call(a.base + "close", 200, { leaseId });
  assert.equal((await bundle(DEVICE)).statusCode, 401);
});

test("H5 requires explicit prerequisites, orders them and pins compatibility to the running page", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-feature-plan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifest = join(dir, "features.json");
  const sample = "/* offline only */";
  const sha256 = createHash("sha256").update(sample).digest("hex");
  const supported = "a".repeat(64);
  const metadata = { sha256, name: "Offline feature", category: "offline" };
  for (const id of ["d1", "d2", "d3"])
    writeFileSync(join(dir, id + ".js"), sample);
  function publish(entries: Record<string, unknown>) {
    writeFileSync(manifest, JSON.stringify(entries));
  }
  for (const invalid of [
    { d1: { ...metadata, requires: ["d2"] } },
    { d1: { ...metadata, requires: ["d2"] }, d2: { ...metadata, requires: ["d1"] } },
    { d1: { ...metadata, requires: ["d2"] }, d2: { ...metadata, conflictsWith: ["d1"] } },
  ]) {
    publish(invalid);
    assert.throws(() => gameData({ H5_FEATURE_MANIFEST: manifest }), /清单/);
  }
  publish({
    d1: { ...metadata, clientBuilds: [supported] },
    d2: { ...metadata, requires: ["d1"] },
    d3: sha256,
  });
  const a = await setup(t, manifest);
  await upload(a, a.id);
  await a.call(a.base + "preset", 409, { enabled: ["d2", "d3"] }, "PUT");
  await a.call(a.base + "preset", 200, { enabled: ["d2", "d1", "d3"] }, "PUT");

  const launch = async () => {
    const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
    return { leaseId, page: await issue(a, leaseId) };
  };
  const read = (page: Awaited<ReturnType<typeof issue>>, script: string) =>
    a.app.inject({
      url: `/api/h5/features/${script}/bundle`,
      cookies: { ...a.cookies, [page.cookie.name]: page.cookie.value },
      headers: {
        origin,
        "x-h5-cookie": page.cookie.name,
        "x-h5-device": DEVICE,
        "x-h5-client-build": supported,
      },
    });
  const first = await launch();
  assert.deepEqual(first.page.session.scripts, ["d1.js", "d2.js", "d3.js"]);
  const response = await first.page.request("GET", DEVICE, "b".repeat(64));
  assert.equal(response.statusCode, 200);
  assert.deepEqual(c.H5AuthContextSchema.parse(response.json()).data.featurePlan, {
    requires: { "d2.js": ["d1.js"] },
    blocked: [
      { name: "d1.js", reason: "incompatible-build" },
      { name: "d2.js", reason: "dependency-failed" },
    ],
  });
  assert.equal((await read(first.page, "d1.js")).statusCode, 404);
  assert.equal((await read(first.page, "d2.js")).statusCode, 404);
  assert.equal((await read(first.page, "d3.js")).statusCode, 200);
  await a.call(a.base + "close", 200, { leaseId: first.leaseId });

  const second = await launch();
  const compatible = await second.page.request("GET", DEVICE, supported);
  assert.equal(compatible.statusCode, 200);
  assert.deepEqual(c.H5AuthContextSchema.parse(compatible.json()).data.featurePlan, {
    requires: { "d2.js": ["d1.js"] },
    blocked: [],
  });
  assert.equal((await read(second.page, "d1.js")).statusCode, 200);
  assert.equal((await read(second.page, "d2.js")).statusCode, 200);
});

test("bundled deploy/h5-scripts/manifest.json loads all 26 H5 scripts cleanly without d1", () => {
  const manifest = join(import.meta.dirname, "../../../../../../deploy/h5-scripts/manifest.json");
  const loaded = gameData({ H5_FEATURE_MANIFEST: manifest });
  assert.equal(loaded.features.length, 26);
  assert.equal(loaded.bundles.size, 26);
  assert.equal(
    loaded.features.some((f) => f.id === "d1"),
    false,
  );
  const f4 = loaded.features.find((f) => f.id === "f4");
  const f5 = loaded.features.find((f) => f.id === "f5");
  assert.deepEqual(f4?.conflictsWith, ["f5"]);
  assert.deepEqual(f5?.conflictsWith, ["f4"]);
});

test("bundled deploy/study-answers.json loads cleanly by default outside test env and allows empty opt-out", () => {
  const answersPath = join(import.meta.dirname, "../../../../../../deploy/study-answers.json");
  const loaded = gameData({ STUDY_ANSWERS_PATH: answersPath });
  assert.equal(loaded.answers.size, 581);

  const devEnv = readEnv({
    ...env(),
    NODE_ENV: "development",
    STUDY_ANSWERS_PATH: undefined,
  });
  assert.ok(devEnv.STUDY_ANSWERS_PATH?.endsWith("study-answers.json"));
  const optOut = readEnv({
    ...env(),
    NODE_ENV: "development",
    STUDY_ANSWERS_PATH: "",
  });
  assert.equal(optOut.STUDY_ANSWERS_PATH, undefined);
});

test("H5 cache binds authenticated context, exact manifest, ETag and active lease without a second BIN", async (t) => {
  const root = storageRoot(mkdtempSync(join(tmpdir(), "xyzw-h5-cache-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const catalog = new AssetCatalog(root);
  const payload = new Uint8Array([17, 2, 43, 77, 88]);
  const cache = new GameFileCache(catalog, true, async (url) => {
    if (String(url) === UPSTREAM_MANIFEST_URL)
      return Response.json({
        body: {
          bundleVers: {
            game: "1aa11",
            launcher: "52a6c",
            codeVersion: "v2.8.1",
          },
        },
      });
    return new Response(payload, {
      headers: { "Content-Type": "application/octet-stream" },
    });
  });
  const state = await cache.refresh("main", "test");
  assert.equal(
    cache.runtimeIndex(),
    undefined,
    "runtime delivery defaults off",
  );
  const entry = state.files.find((f) => f.name === "main")!.cached!;
  catalog.db.close();
  const a = await setup(t, undefined, root);
  await upload(a, a.id);
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const page = await issue(a, leaseId);
  const { version, hash, sha256, bytes } = entry;
  const path =
    "/api/h5/file-cache/main?" + new URLSearchParams({ version, hash, sha256 });
  const cookies = { ...a.cookies, [page.cookie.name]: page.cookie.value };
  const headers = {
    origin,
    "x-h5-cookie": page.cookie.name,
    "x-h5-device": DEVICE,
  };
  const request = (url = path, etag?: string) =>
    a.app.inject({
      url,
      cookies,
      headers: { ...headers, ...(etag ? { "if-none-match": etag } : {}) },
    });
  assert.equal((await a.app.inject(path)).statusCode, 401);
  assert.equal(
    (await a.app.inject({ url: path, headers, cookies: a.cookies })).statusCode,
    401,
  );
  assert.equal((await request()).statusCode, 409);
  assert.equal(
    (await a.app.inject({ method: "HEAD", url: path, headers, cookies }))
      .statusCode,
    404,
  );
  const context = await page.request("GET", DEVICE, "a".repeat(64));
  assert.equal(context.statusCode, 200);
  assert.deepEqual(c.H5AuthContextSchema.parse(context.json()).data.fileCache, [
    { name: "main", version, hash, sha256, bytes },
  ]);
  assert.equal((await request(path + "&url=test")).statusCode, 400);
  assert.equal(
    (await request(path.replace("/main?", "/other?"))).statusCode,
    400,
  );
  for (const wrong of [
    path.replace(hash, "33333"),
    path.replace(version, "v2.8.2"),
    path.replace(sha256, "1".repeat(64)),
    path.replace("/main?", "/game?"),
  ]) {
    assert.equal((await request(wrong)).statusCode, 404);
  }
  const got = await request();
  assert.equal(got.statusCode, 200);
  assert.deepEqual(got.rawPayload, Buffer.from(payload));
  assert.equal(got.headers["content-type"], "application/octet-stream");
  assert.equal(
    got.headers["cache-control"],
    "private, no-cache, must-revalidate",
  );
  assert.equal(got.headers.etag, '"' + sha256 + '"');
  assert.equal(got.cookies.length, 0);
  const confirmed = await request(path, got.headers.etag as string);
  assert.equal(confirmed.statusCode, 304);
  assert.equal(confirmed.rawPayload.length, 0);
  assert.equal(confirmed.headers.etag, got.headers.etag);
  assert.equal((await request(path, '"old"')).statusCode, 200);
  assert.equal((await page.request("POST")).statusCode, 200);
  assert.equal((await page.request()).statusCode, 409);
  rmSync(join(root, "state/file-cache/main." + sha256 + ".jsc"));
  const gone = await request(path, got.headers.etag as string);
  assert.equal(gone.statusCode, 404);
  assert.equal(gone.headers["cache-control"], "no-store");
  await a.call(a.base + "close", 200, { leaseId });
  assert.equal(
    (await request(path, got.headers.etag as string)).statusCode,
    401,
  );
});

test("only initialized, live H5 sessions can replace their own finite settings", async (t) => {
  const a = await setup(t);
  await upload(a, a.id);
  const other = await a.client();
  await other.call("register", 200, { ...account(), username: "Other", email: "other@example.org" });
  const url = "/api/h5/sessions/preferences";
  const { leaseId } = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  const page = await issue(a, leaseId);
  const { name, value } = page.cookie;
  const write = (payload: object, client = a as Pick<Client, "cookies" | "token">,
    device = DEVICE, csrf = true) => a.app.inject({
    url,
    method: "PUT",
    cookies: { ...client.cookies, [name]: value },
    headers: { origin, "x-h5-cookie": name, "x-h5-device": device,
      ...(csrf && { "x-csrf-token": client.token }) },
    payload,
  });
  const values = {
    MUSIC_OPEN: "false", SOUND_OPEN: "true", VIBRATE_OPEN: "false",
    CLICK_EFFECT_OPEN: "true", SIMPLIFY_FLY_NUMBER: "true", PRIVACY_OPEN: "false",
    ClientFPS: "120", PIXEL_LEVEL: "2", AFK_GAP: "3",
  };
  assert.equal((await write(values, a, OTHER_DEVICE)).statusCode, 409);
  const first = c.H5AuthContextSchema.parse((await page.request()).json()).data;
  assert.deepEqual(first.preferences, { gameRoleId: "r1", values: {} });
  assert.equal((await write(values, a, DEVICE, false)).statusCode, 403);
  assert.equal((await write(values, other)).statusCode, 401);
  const guest = await a.client();
  assert.equal((await write(values, guest)).statusCode, 401);
  for (const bad of [
    { gameRoleId: "r2" }, { bin_file_list: "true" }, { token: "false" },
    { MUSIC_OPEN: true }, { SOUND_OPEN: "on" }, { ClientFPS: "144" },
    { PIXEL_LEVEL: "-1" }, { AFK_GAP: "4" }, { VIBRATE_OPEN: { enabled: true } },
  ]) assert.equal((await write(bad)).statusCode, 400);
  assert.equal((await write({ SOUND_OPEN: "0".repeat(1100) })).statusCode, 413);
  const saved = await write(values);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.headers["cache-control"], "no-store");
  assert.equal(saved.cookies.length, 0);
  c.H5PreferencesSavedSchema.parse(saved.json());
  assert.equal((await page.request()).statusCode, 409);
  await a.call(a.base + "close", 200, { leaseId });
  assert.equal((await write({})).statusCode, 401);

  async function read(client: typeof other, base: string) {
    const lease = c.H5LaunchSchema.parse(await client.call(base + "launch"));
    const launched = await issue({ ...a, ...client }, lease.leaseId, base);
    const response = await launched.request("GET", OTHER_DEVICE);
    const data = c.H5AuthContextSchema.parse(response.json()).data;
    await client.call(base + "close", 200, { leaseId: lease.leaseId });
    return data.preferences?.values;
  }
  assert.deepEqual(await read(a, a.base), values);
  for (const [client, role, server] of [
    [other, "r1", 28], [a, "r2", 28], [a, "r1", 29],
  ] as const) {
    const { id } = c.RoleSummarySchema.parse(await client.call("/roles", 200, {
      name: role + "-" + server, server: String(server - 27), rawToken: h5Login(role),
    }));
    await upload(client, id, h5File(role, server));
    assert.deepEqual(await read(client, "/game/roles/" + id + "/h5/"), {});
  }
  assert.deepEqual(await read(a, a.base), values);
  assert.ok(a.db.select().from(auditLogs).all().some(
    (row) => row.action === "PUT " + url && row.status === 200,
  ));
});
