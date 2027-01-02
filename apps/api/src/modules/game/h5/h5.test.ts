import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { EventEmitter, once } from "node:events";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import * as c from "@xyzw/contracts";
import { H5_BIN_MAX_BYTES } from "@xyzw/protocol";
import { fixture, account, key } from "../../../test/client.js";
import { h5Login, h5File, uploadH5File as upload } from "../../../test/h5.js";

async function setup(t: TestContext, linked = false) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  const client = fixture(t, undefined, {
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
  if (linked) await upload(a, id);
  const base = "/game/roles/" + id + "/h5/";
  const status = async () =>
    c.H5StatusSchema.parse(await a.call(base + "status", 200, undefined, "GET"))
      .state;
  return { ...a, client, owner, id, base, status };
}

test("local H5 checks auth, CSRF, role ownership, saved preset and pause", async (t) => {
  const { saveSettings, app, call, cookies, client, base, id, status } = await setup(t, true);
  const b = await client();
  const path = base + "launch";
  await b.call(path, 401);
  const noCsrf = await app.inject({
    method: "POST",
    url: "/api/v1" + path,
    cookies,
  });
  assert.equal(noCsrf.statusCode, 403);
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  await b.call(path, 404);
  await b.call(base + "close", 404, { leaseId: randomUUID() });
  await call(path, 400, { enabled: [], url: "https://example.org" });
  const preset = { enabled: ["d1"] };
  await call(path, 409, preset);
  await call(base + "preset", 200, preset, "PUT");
  const ticket = c.H5LaunchSchema.parse(await call(path, 200, preset));
  assert.deepEqual(ticket.role, { id, name: "Test", server: "1" });
  assert.equal(await status(), "busy");
  await saveSettings(
    "/roles/" + id + "/settings",
    { pausedUntil: new Date(Date.now() + 60000).toISOString() },
  );
  assert.equal(await status(), "paused");
  await call(path, 409);
  await call(base + "renew", 409, { leaseId: ticket.leaseId });
});

test("only the launching login may renew or release a local player", async (t) => {
  const { call, client, owner, base, status } = await setup(t, true);
  const b = await client();
  await b.call("login", 200, {
    identifier: owner.username,
    password: owner.password,
  });
  const { leaseId } = c.H5LaunchSchema.parse(await call(base + "launch"));
  await b.call(base + "renew", 409, { leaseId });
  await b.call(base + "close", 200, { leaseId });
  assert.equal(await status(), "busy");
  await call("refresh");
  await call(base + "renew", 200, { leaseId });
  await call(base + "close", 200, { leaseId });
  assert.equal(await status(), "ready");
});

test("H5 expiry, delayed close and renew cannot take over a newer player", async (t) => {
  const { call, base, status } = await setup(t, true);
  const open = async () => c.H5LaunchSchema.parse(await call(base + "launch"));
  const { leaseId } = await open();
  t.mock.timers.tick(40000);
  const renewed = c.H5LaunchSchema.parse(
    await call(base + "renew", 200, { leaseId }),
  );
  assert.equal(Date.parse(renewed.expiresAt), Date.now() + 60000);
  t.mock.timers.tick(20001);
  assert.equal(await status(), "busy");
  t.mock.timers.tick(40000);
  assert.equal(await status(), "ready");
  const next = await open();
  assert.notEqual(next.leaseId, leaseId);
  await call(base + "renew", 409, { leaseId });
  await call(base + "close", 200, { leaseId });
  assert.equal(await status(), "busy");
  await call(base + "close", 200, { leaseId: next.leaseId });
  assert.equal(await status(), "ready");
});

test("a task stop cannot free the player and the arena protection window blocks renewal", async (t) => {
  const { saveSettings, call, base, id, status } = await setup(t, true);
  await saveSettings(
    "/roles/" + id + "/settings",
    {
      values: { "login.noKickArenaWindow": true },
    },
  );
  t.mock.timers.tick((9 * 60 + 44) * 60000 + 59000);
  await call("refresh");
  const { leaseId } = c.H5LaunchSchema.parse(await call(base + "launch"));
  await call("/tasks/" + id + "/stop");
  assert.equal(await status(), "busy");
  t.mock.timers.tick(1000);
  assert.equal(await status(), "paused");
  await call(base + "renew", 409, { leaseId });
  await call(base + "launch", 409);
});

type Client = Awaited<ReturnType<typeof setup>>;

const secondFile = h5File("r1", 28, { revision: 2 });

function collect(a: Client, leaseId: string) {
  return a.app.inject({
    method: "POST",
    url: "/api/v1" + a.base + "bin",
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token },
    payload: { leaseId },
  });
}

test("H5 binary delivery is private, single use and stable across refresh and renew", async (t) => {
  const a = await setup(t);
  const { app, base, call, client, owner, cookies } = a;
  const binId = await upload(a, a.id);
  const launch = c.H5LaunchSchema.parse(await call(base + "launch"));
  assert.equal(launch.binId, binId);
  const lease = { leaseId: launch.leaseId };
  const path = base + "bin";
  const b = await client();
  await b.call(path, 401, lease);
  const missingCsrf = await app.inject({
    method: "POST",
    url: "/api/v1" + path,
    cookies,
    payload: lease,
  });
  assert.equal(missingCsrf.statusCode, 403);
  await b.call("login", 200, {
    identifier: owner.username,
    password: owner.password,
  });
  await b.call(path, 409, lease);
  await call(path, 400, { ...lease, binId });
  await call(path, 409, { leaseId: randomUUID() });
  await call("refresh");
  const downloads = await Promise.all([
    collect(a, lease.leaseId),
    collect(a, lease.leaseId),
  ]);
  assert.deepEqual(downloads.map((res) => res.statusCode).sort(), [200, 409]);
  const res = downloads.find((res) => res.statusCode === 200)!;
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["content-type"], "application/octet-stream");
  assert.match(String(res.headers["content-disposition"]), /^attachment/);
  assert.ok(c.H5BinSchema.safeParse(res.rawPayload).success);
  assert.equal(res.rawPayload.readUInt16BE(), 0x706c);
  const renewed = c.H5LaunchSchema.parse(
    await call(base + "renew", 200, lease),
  );
  assert.equal(renewed.binId, binId);
  await call(path, 409, lease);
  await call(base + "close", 200, lease);
  const nextId = await upload(a, a.id, res.rawPayload);
  const next = c.H5LaunchSchema.parse(
    await call(base + "launch", 200, { binId: nextId, enabled: [] }),
  );
  const second = await collect(a, next.leaseId);
  assert.equal(second.statusCode, 200);
  assert.ok(second.rawPayload.equals(res.rawPayload));
});

test("H5 selection requires both ownership and a role link and never changes on renew", async (t) => {
  const a = await setup(t);
  const { base, call, id, client } = a;
  const other = c.RoleSummarySchema.parse(
    await call("/roles", 200, { name: "Other", server: "1", rawToken: key() }),
  );
  const unlinked = await upload(a, null);
  const wrongRole = await upload(a, other.id);
  for (const binId of [unlinked, wrongRole, randomUUID()])
    await call(base + "launch", 404, { binId });
  await call(base + "launch", 400, { binId: "invalid" });
  const b = await client();
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const binId = await upload(a, id);
  await b.call(base + "launch", 404, { binId });
  const bRole = c.RoleSummarySchema.parse(
    await b.call("/roles", 200, { name: "Test", server: "1", rawToken: key() }),
  );
  await b.call("/game/roles/" + bRole.id + "/h5/launch", 404, { binId });
  const second = await upload(a, id, secondFile);
  assert.notEqual(second, binId);
  await call(base + "launch", 409);
  assert.equal(await a.status(), "ready");
  const manual = c.H5LaunchSchema.parse(
    await call(base + "launch", 200, { binId }),
  );
  const lease = { leaseId: manual.leaseId };
  await call("/bins/" + second, 200, undefined, "DELETE");
  const renewed = c.H5LaunchSchema.parse(
    await call(base + "renew", 200, lease),
  );
  assert.equal(renewed.binId, binId);
  assert.equal((await collect(a, lease.leaseId)).statusCode, 200);
  await call(base + "close", 200, lease);
  const pinned = c.H5LaunchSchema.parse(await call(base + "launch"));
  assert.equal(pinned.binId, binId);
  await b.call(base + "bin", 404, { leaseId: pinned.leaseId });
  await upload(a, id, secondFile);
  await call("/bins/" + binId, 200, undefined, "DELETE");
  await call(base + "bin", 409, { leaseId: pinned.leaseId });
  assert.equal(await a.status(), "ready");
});

test("H5 BIN rejects malformed data and stale or paused leases", async (t) => {
  const a = await setup(t);
  const { saveSettings, base, call, id } = a;
  const start = async (binId: string) => {
    const { leaseId } = c.H5LaunchSchema.parse(
      await call(base + "launch", 200, { binId }),
    );
    return { leaseId };
  };
  const oversized = await upload(a, id, Buffer.alloc(H5_BIN_MAX_BYTES + 1));
  await call(base + "launch", 413, { binId: oversized });
  const bad = await upload(a, id, Buffer.from("invalid"));
  await call(base + "launch", 409, { binId: bad });
  assert.equal(await a.status(), "ready");
  const binId = await upload(a, id);
  const old = await start(binId);
  t.mock.timers.tick(60000);
  await call(base + "bin", 409, old);
  const current = await start(binId);
  await call(base + "bin", 409, old);
  await saveSettings(
    "/roles/" + id + "/settings",
    { pausedUntil: new Date(Date.now() + 60000).toISOString() },
  );
  await call(base + "bin", 409, current);
});

test("H5 OpenAPI describes a binary success and JSON failures", async (t) => {
  const { app } = await setup(t);
  const spec = await app.inject("/api/v1/openapi.json");
  assert.equal(spec.statusCode, 200);
  const route = spec.json().paths["/api/v1/game/roles/{roleId}/h5/bin"].post;
  assert.equal(
    route.responses["200"].content["application/octet-stream"].schema.format,
    "binary",
  );
  assert.ok(route.responses["4XX"].content["application/json"]);
});

test("H5 context pins the selected role, preset and BIN until a new launch", async (t) => {
  const a = await setup(t);
  const { base, call, id } = a;
  const binId = await upload(a, id);
  const preset = { enabled: ["e2", "d3"] };
  await call(base + "preset", 200, preset, "PUT");
  const first = c.H5LaunchSchema.parse(await call(base + "launch"));
  const lease = { leaseId: first.leaseId };
  await call(base + "preset", 200, { enabled: [] }, "PUT");
  await call("/roles/" + id, 200, { name: "Renamed" }, "PATCH");
  await upload(a, id, secondFile);
  const read = async () =>
    c.H5ContextSchema.parse(await call(base + "context", 200, lease));
  t.mock.timers.tick(20000);
  assert.deepEqual(await read(), {
    role: first.role,
    preset,
    binId,
    expiresAt: first.expiresAt,
  });
  const renewed = c.H5LaunchSchema.parse(
    await call(base + "renew", 200, lease),
  );
  assert.deepEqual(renewed.role, first.role);
  assert.equal((await read()).expiresAt, renewed.expiresAt);
  assert.equal((await collect(a, first.leaseId)).statusCode, 200);
  await read();
  await call(base + "bin", 409, lease);
  t.mock.timers.tick(59999);
  await read();
  t.mock.timers.tick(1);
  await call(base + "context", 409, lease);
  await call(base + "launch", 409);
  const next = c.H5LaunchSchema.parse(
    await call(base + "launch", 200, { binId }),
  );
  const current = await call(base + "context", 200, { leaseId: next.leaseId });
  assert.deepEqual(current, {
    role: { ...first.role, name: "Renamed" },
    binId,
    expiresAt: next.expiresAt,
    preset: { enabled: [] },
  });
  await call(base + "context", 409, lease);
});

test("H5 context requires CSRF, current lease, role owner and login family", async (t) => {
  const { saveSettings, app, call, cookies, base, client, owner, id } = await setup(t, true);
  const path = base + "context";
  const { leaseId } = c.H5LaunchSchema.parse(await call(base + "launch"));
  const lease = { leaseId };
  const b = await client();
  await b.call(path, 401, lease);
  await b.call("register", 200, {
    ...account(),
    username: "Second",
    email: "second@example.org",
  });
  await b.call(path, 404, lease);
  const otherLogin = await client();
  await otherLogin.call("login", 200, {
    identifier: owner.username,
    password: owner.password,
  });
  await otherLogin.call(path, 409, lease);
  const rejected = await app.inject({
    method: "POST",
    url: "/api/v1" + path,
    cookies,
    payload: lease,
  });
  assert.equal(rejected.statusCode, 403);
  await call(path, 400, { ...lease, enabled: [] });
  await call(path, 409, { leaseId: randomUUID() });
  await call("refresh");
  await call(path, 200, lease);
  await saveSettings(
    "/roles/" + id + "/settings",
    {
      pausedUntil: new Date(Date.now() + 60000).toISOString(),
    },
  );
  await call(path, 409, lease);
});

test("linked upload retries keep one H5 choice and preserve the complete original", async (t) => {
  const a = await setup(t);
  const { base, call, id } = a;
  const data = h5File("r1", 28, { payload: new Uint8Array(8192).fill(42) });
  const first = await upload(a, id, data);
  t.mock.timers.tick(250);
  assert.equal(await upload(a, id, data), first);
  const files = c.BinListSchema.parse(
    await call("/bins", 200, undefined, "GET"),
  );
  assert.equal(files.items.length, 1);
  assert.equal(files.items[0]?.sizeBytes, data.length);
  const original = await a.app.inject({
    url: "/api/v1/bins/" + first + "/download",
    cookies: a.cookies,
  });
  assert.ok(original.rawPayload.equals(data));
  const launch = c.H5LaunchSchema.parse(await call(base + "launch"));
  assert.equal(launch.binId, first);
  const context = c.H5ContextSchema.parse(
    await call(base + "context", 200, { leaseId: launch.leaseId }),
  );
  assert.equal(context.binId, first);
});

test("H5 rejects missing, unverified, mismatched and ambiguous identities before reserving", async (t) => {
  const a = await setup(t);
  const launch = a.base + "launch";
  const identity = (binId?: string) =>
    a
      .call(
        a.base + "identity" + (binId ? "?binId=" + binId : ""),
        200,
        undefined,
        "GET",
      )
      .then((data) => c.H5IdentitySchema.parse(data).state);
  assert.equal(await identity(), "missing");
  await a.call(launch, 409);
  const unknown = await upload(
    a,
    a.id,
    h5File("r1", 28, { platform: "unknown" }),
  );
  const other = await upload(a, a.id, h5File("r2"));
  const valid = await upload(a, a.id);
  for (const [binId, state] of [
    [unknown, "unverified"],
    [other, "mismatch"],
  ] as const) {
    assert.equal(await identity(binId), state);
    await a.call(launch, 409, { binId });
    assert.equal(await a.status(), "ready");
  }
  await a.call(launch, 409);
  assert.equal(await identity(valid), "matched");
  await a.call("/roles/" + a.id, 200, { rawToken: key() }, "PATCH");
  assert.equal(await identity(valid), "unverified");
  await a.call(launch, 409, { binId: valid });
  assert.equal(await a.status(), "ready");
});

test("H5 simultaneous starts create exactly one reservation and never release a successor", async (t) => {
  const a = await setup(t, true);
  const launch = () =>
    a.app.inject({
      method: "POST",
      url: "/api/v1" + a.base + "launch",
      cookies: a.cookies,
      headers: { "x-csrf-token": a.token },
    });
  const results = await Promise.all([launch(), launch(), launch()]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409, 409]);
  const first = c.H5LaunchSchema.parse(
    results.find((r) => r.statusCode === 200)!.json().data,
  );
  const stale = { leaseId: first.leaseId };
  await a.call(a.base + "close", 200, stale);
  const next = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  await a.call(a.base + "session", 409, stale);
  await a.call(a.base + "close", 200, stale);
  await a.call(a.base + "renew", 200, { leaseId: next.leaseId });
  assert.equal(await a.status(), "busy");
});

test("manual role credentials pin the full server and slot, not just the displayed label", async (t) => {
  const a = await setup(t);
  await a.call(
    "/roles/" + a.id,
    200,
    {
      server: "1服",
      rawToken: JSON.stringify({ roleId: "r1", serverId: "28", roleIndex: 1 }),
    },
    "PATCH",
  );
  const other = await upload(a, a.id, h5File("r1", 28));
  const valid = await upload(a, a.id, h5File("r1", 1_000_028));
  const check = async (binId: string) =>
    c.H5IdentitySchema.parse(
      await a.call(a.base + "identity?binId=" + binId, 200, undefined, "GET"),
    );
  assert.equal((await check(other)).state, "mismatch");
  await a.call(a.base + "launch", 409, { binId: other });
  assert.equal((await check(valid)).serverId, 1_000_028);
  const launch = c.H5LaunchSchema.parse(
    await a.call(a.base + "launch", 200, { binId: valid }),
  );
  await a.call(a.base + "close", 200, { leaseId: launch.leaseId });
  await a.call(
    "/roles/" + a.id,
    200,
    {
      rawToken: JSON.stringify({
        roleId: "r1",
        serverId: 2_000_028,
        roleIndex: 1,
      }),
    },
    "PATCH",
  );
  await a.call(a.base + "launch", 409, { binId: valid });
  assert.equal(await a.status(), "ready");
});

test(
  "a launch whose body arrives after logout cannot create an orphan reservation",
  { timeout: 5000 },
  async (t) => {
    const a = await setup(t, true);
    let start!: () => void;
    let resume!: () => void;
    const reading = new Promise<void>((resolve) => {
      start = resolve;
    });
    const delayed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const payload = Readable.from(
      (async function* () {
        start();
        await delayed;
        yield Buffer.from(JSON.stringify({ enabled: [] }));
      })(),
    );
    const request = a.app
      .inject({
        method: "POST",
        url: "/api/v1" + a.base + "launch",
        cookies: { ...a.cookies },
        headers: {
          "x-csrf-token": a.token,
          "content-type": "application/json",
        },
        payload,
      })
      .then((response) => response.statusCode);
    await reading;
    await a.call("logout");
    resume();
    assert.equal(await request, 401);
    await a.call("login", 200, {
      identifier: a.owner.username,
      password: a.owner.password,
    });
    assert.equal(await a.status(), "ready");
  },
);

test(
  "a client lost before the launch response finishes releases only its undelivered lease",
  { timeout: 8000 },
  async (t) => {
    const signals = new EventEmitter();
    let drop = true;
    const a = await fixture(t, undefined, {}, (app) => {
      app.addHook("onSend", async (req, reply, body) => {
        if (
          drop &&
          req.routeOptions.url?.endsWith("/h5/launch") &&
          reply.statusCode === 200
        ) {
          drop = false;
          const closed = once(reply.raw, "close");
          signals.emit("reserved");
          await closed;
          signals.emit("disconnected");
        }
        return body;
      });
    })();
    await a.call("register", 200, account());
    const { id } = c.RoleSummarySchema.parse(
      await a.call("/roles", 200, {
        name: "Disconnect",
        server: "1",
        rawToken: h5Login(),
      }),
    );
    await upload(a, id);
    const base = "/game/roles/" + id + "/h5/";
    const address = await a.app.listen({ host: "127.0.0.1", port: 0 });
    const controller = new AbortController();
    const reserved = once(signals, "reserved");
    const lost = once(signals, "disconnected");
    const pending = fetch(address + "/api/v1" + base + "launch", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "x-csrf-token": a.token,
        cookie: Object.entries(a.cookies)
          .map(([name, value]) => name + "=" + value)
          .join("; "),
      },
    });
    await reserved;
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await lost;
    assert.deepEqual(await a.call(base + "status", 200, undefined, "GET"), {
      state: "ready",
    });
    await a.call(base + "launch", 200);
  },
);

test("duplicate records of one game identity share a lock within that owner only", async (t) => {
  const a = await setup(t, true);
  const add = async (client: Awaited<ReturnType<typeof a.client>>) => {
    const { id } = c.RoleSummarySchema.parse(
      await client.call("/roles", 200, {
        name: "Duplicate",
        server: "1",
        rawToken: h5Login(),
      }),
    );
    await upload(client, id);
    return "/game/roles/" + id + "/h5/";
  };
  const copy = await add(a);
  const b = await a.client();
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const independent = await add(b);
  const first = c.H5LaunchSchema.parse(await a.call(a.base + "launch"));
  await a.call(copy + "launch", 409);
  await b.call(independent + "launch", 200);
  await a.call(a.base + "close", 200, { leaseId: first.leaseId });
  await a.call(copy + "launch", 200);
  await a.call(a.base + "launch", 409);
  t.mock.timers.tick(60001);
  await a.call(a.base + "launch", 200);
});
