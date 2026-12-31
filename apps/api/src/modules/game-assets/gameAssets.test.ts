import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import * as c from "@xyzw/contracts";
import { openDatabase } from "../../db/client.js";
import { auditLogs, users } from "../../db/schema/auth.js";
import { fixture, account, env } from "../../test/client.js";
import { sampleSources, sampleTarget } from "../../test/gameAssets.js";
import { h5File, h5Login, uploadH5File } from "../../test/h5.js";
import { readEnv } from "../../config/env.js";
import { UPSTREAM_MANIFEST_URL, UPSTREAM_REMOTE_BASE } from "./remoteSync.js";
import { digest } from "./files.js";
import { canonicalIndex } from "./manifest.js";

const base = "/admin/game-assets";
const indexUrl =
  "/api/v1/game-assets/index?" + new URLSearchParams(sampleTarget);
async function setup(
  t: TestContext,
  configured: boolean | "unavailable" = true,
  gameAssetFetch?: typeof fetch,
) {
  const root = mkdtempSync(join(tmpdir(), "xyzw-game-assets-api-"));
  const sample = sampleSources(root);
  const db = openDatabase(":memory:");
  const client = fixture(t, undefined, {
    db,
    gameAssetFetch,
    env: {
      ...env(),
      GAME_ASSETS_REMOTE_SYNC: gameAssetFetch ? "true" : "false",
      GAME_ASSETS_ROOT:
        configured === "unavailable"
          ? join(root, "state", "approvals.json")
          : configured
            ? root
            : undefined,
      TASK_CRON_ENABLED: "false",
    },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = await client(),
    b = await client(),
    guest = await client();
  const { user } = c.RegisterResponseSchema.parse(
    await a.call("register", 200, account()),
  );
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  await guest.call(base, 401, undefined, "GET");
  await b.call(base, 403, undefined, "GET");
  db.update(users).set({ role: "admin" }).where(eq(users.id, user.id)).run();
  if (gameAssetFetch) await a.call(base + "/file-cache", 403, undefined, "GET");
  assert.deepEqual(
    ((await a.call(base, 403, undefined, "GET")) as c.ApiErrorBody["error"])
      .code,
    "AUTH_MFA_REQUIRED",
  );
  const { secret } = c.MfaSetupResponseSchema.parse(await a.call("mfa/setup"));
  await a.call("mfa/confirm", 200, {
    totpCode: new TOTP({ secret }).generate(),
  });
  const get = (path = "") => a.call(base + path, 200, undefined, "GET");
  const post = (path: string, payload: object, code = 200) =>
    a.call(base + path, code, payload);
  const status = async () => c.GameAssetStateSchema.parse(await get());
  const job = async (path: string, payload: object) => {
    let active = c.GameAssetJobSchema.parse(await post(path, payload));
    for (
      let i = 0;
      i < 100 && ["running", "cancelling"].includes(active.state);
      i++
    ) {
      await delay(20);
      active = c.GameAssetJobSchema.parse(await get("/jobs/" + active.jobId));
    }
    assert.equal(active.state, "completed", String(active.reason));
    return active;
  };
  const open = async () => {
    const done = await job("/imports", { sourceId: "sample-a" });
    assert.equal(done.completed, 2);
    await post("/publish", { revision: 1, releaseId: "sample-1" });
    await post("/mapping", { revision: 2, enabled: true });
  };
  return { db, sample, a, b, guest, get, post, status, job, open };
}

test("resource service defaults to off, does not need asset paths to run H5, and exposes strict OpenAPI", async (t) => {
  const { a, status, post } = await setup(t, false);
  assert.equal((await status()).configured, false);
  assert.equal((await a.app.inject({ url: indexUrl })).statusCode, 404);
  assert.equal(
    (await a.app.inject({ url: "/api/v1/system/health" })).statusCode,
    200,
  );
  await post("/imports", { sourceId: "sample-a" }, 503);
  await a.call(base + "/file-cache", 503, undefined, "GET");
  const openapi = await a.app.inject({ url: "/api/v1/openapi.json" });
  assert.equal(openapi.statusCode, 200);
  const paths = openapi.json<{ paths: Record<string, object> }>().paths;
  assert.ok(paths["/api/v1/game-assets/index"]);
  assert.ok(paths["/api/v1/admin/game-assets/cleanup"]);
  assert.ok(paths["/api/v1/admin/game-assets/file-cache/{name}/download"]);
  for (const path of ["relative", "/", "", "a\0b"])
    assert.throws(() => readEnv({ ...env(), GAME_ASSETS_ROOT: path }));
});

test("file cache is admin-only, checks CSRF, pins downloads and never publishes JSC", async (t) => {
  const requests: string[] = [];
  const bytes = new Uint8Array([0, 8, 31, 224, 255]);
  const { a, b, guest, db, get, post, status } = await setup(
    t,
    true,
    async (input, init) => {
      const url = String(input);
      requests.push(url);
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).has("cookie"), false);
      if (url === UPSTREAM_MANIFEST_URL) {
        return Response.json({
          body: {
            bundleVers: JSON.stringify({
              codeVersion: "v2.58.1",
              game: "637cb",
              launcher: "e1798",
              TEST_REMOTE_MODULE: "f396c",
            }),
          },
        });
      }
      assert.equal(url, UPSTREAM_REMOTE_BASE + "launcher/index.e1798.jsc");
      return new Response(bytes, {
        headers: { "Content-Type": "application/octet-stream" },
      });
    },
  );
  const path = "/file-cache";
  const refresh = path + "/refresh";
  const download = path + "/main/download?sha256=" + digest(Buffer.from(bytes));
  for (const [user, code] of [
    [guest, 401],
    [b, 403],
  ] as const) {
    for (const endpoint of [path, download])
      await user.call(base + endpoint, code, undefined, "GET");
    await user.call(base + refresh, code, { target: "all" });
  }
  const noCsrf = await a.app.inject({
    method: "POST",
    url: "/api/v1" + base + refresh,
    cookies: a.cookies,
    payload: { target: "all" },
  });
  assert.equal(noCsrf.statusCode, 403);
  await a.call(base + path + "?url=external", 400, undefined, "GET");
  await a.call(
    base + path + "/other/download?sha256=" + "0".repeat(64),
    400,
    undefined,
    "GET",
  );
  await a.call(base + path + "/main/download", 400, undefined, "GET");
  await a.call(base + download, 404, undefined, "GET");
  await post(refresh, { target: "main", url: "https://example.invalid" }, 400);
  await post(refresh, { target: "../game" }, 400);
  assert.equal(requests.length, 0);
  const before = c.GameFileCacheStateSchema.parse(await get(path));
  assert.equal(before.gameVersion, "v2.58.1");
  assert.equal(
    before.files.every((f) => f.cached === null),
    true,
  );
  const result = c.GameFileCacheStateSchema.parse(
    await post(refresh, { target: "main" }),
  );
  assert.deepEqual(
    result.files.filter((f) => !!f.cached).map((f) => f.name),
    ["main"],
  );
  assert.equal(result.files[1]?.cached?.sha256, digest(Buffer.from(bytes)));
  assert.equal((await status()).objects, 0);
  assert.equal((await status()).revision, 0);
  await a.call(
    base + path + "/main/download?sha256=" + "a".repeat(64),
    409,
    undefined,
    "GET",
  );
  const file = await a.app.inject({
    url: "/api/v1" + base + download,
    cookies: a.cookies,
  });
  assert.equal(file.statusCode, 200);
  assert.equal(
    file.headers["content-disposition"],
    'attachment; filename="main.e1798.jsc"',
  );
  assert.equal(file.headers["content-type"], "application/octet-stream");
  assert.equal(file.headers["cache-control"], "no-store");
  assert.equal(file.headers["x-content-type-options"], "nosniff");
  assert.deepEqual(file.rawPayload, Buffer.from(bytes));
  assert.equal(requests.length, 3);
  const audits = db
    .select()
    .from(auditLogs)
    .all()
    .filter((r) => r.action.includes("/file-cache"));
  assert.ok(
    audits.some((r) => r.action.endsWith("/refresh") && r.status === 200),
  );
  assert.ok(
    audits.some((r) => r.action.endsWith("/download") && r.status === 200),
  );
  assert.ok(audits.every((r) => !r.action.includes("?")));
});

test("offline file cache remains inspectable and refuses refresh", async (t) => {
  const { get, post } = await setup(t);
  const data = c.GameFileCacheStateSchema.parse(await get("/file-cache"));
  assert.equal(data.gameVersion, null);
  assert.equal(data.files.length, 3);
  await post("/file-cache/refresh", { target: "all" }, 409);
});

test("admin guard, MFA, CSRF, strict local identifiers, rate limits and sanitized audit cover every write", async (t) => {
  const { db, a, b, guest, post, status } = await setup(t);
  const payload = { sourceId: "sample-a" };
  for (const route of [
    "imports",
    "verify",
    "publish",
    "rollback",
    "revoke",
    "mapping",
    "jobs/cancel",
    "cleanup",
  ]) {
    await guest.call(base + "/" + route, 401, payload);
    await b.call(base + "/" + route, 403, payload);
    const res = await a.app.inject({
      method: "POST",
      url: "/api/v1" + base + "/" + route,
      cookies: a.cookies,
      payload,
    });
    assert.equal(res.statusCode, 403);
    assert.equal(
      c.ApiErrorBodySchema.parse(res.json()).error.code,
      "CSRF_INVALID",
    );
  }
  for (const sourceId of [
    "../secrets",
    "/tmp/foo",
    "https://example.org/image.png",
    "a?x=1",
    "a%2Fb",
  ])
    await post("/imports", { sourceId }, 400);
  await post("/imports", { ...payload, path: "file" }, 400);
  await post("/imports?url=untrusted", payload, 400);
  await post("/imports", { sourceId: "unknown" }, 404);
  await post("/publish", { releaseId: "a", revision: -1 }, 400);
  await post("/jobs/cancel", { jobId: "invalid" }, 400);
  await a.call(base + "/jobs/not-valid", 400, undefined, "GET");
  await a.call(base + "/diff?releaseId=unknown", 404, undefined, "GET");
  assert.equal((await status()).jobs.length, 0);
  const attempts = await Promise.all(
    Array.from({ length: 14 }, () =>
      a.app.inject({
        method: "POST",
        url: "/api/v1" + base + "/rollback",
        cookies: a.cookies,
        headers: { "x-csrf-token": a.token },
        payload: { revision: 0 },
      }),
    ),
  );
  assert.ok(attempts.some((x) => x.statusCode === 429));
  const audits = db
    .select()
    .from(auditLogs)
    .all()
    .filter((r) => r.action.includes("admin/game-assets"));
  assert.ok(audits.some((r) => r.status === 403));
  assert.ok(audits.some((r) => r.status === 429));
  assert.ok(audits.some((r) => r.status === 400));
  assert.ok(
    audits.every(
      (r) =>
        !r.action.includes("unknown") &&
        !r.action.includes("?") &&
        !r.action.includes("file"),
    ),
  );
});

test("public index and proxy gate exclude private, candidate, inactive, invalid and revoked mappings", async (t) => {
  const { sample, a, b, guest, get, post, status, job, open } = await setup(t);
  const image = sample.a.bundles[0]!.files[0]!;
  const objectPath = c.gameAssetObjectPath(image);
  for (const url of [indexUrl, objectPath])
    assert.equal((await a.app.inject({ url })).statusCode, 404);
  await open();
  for (const client of [a, b, guest]) {
    const r = await client.app.inject({
      url: indexUrl,
      cookies: client.cookies,
    });
    assert.equal(r.statusCode, 200);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.cookies.length, 0);
    assert.equal(
      c.GameAssetIndexSchema.parse(r.json().data).releaseId,
      "sample-1",
    );
    assert.doesNotMatch(
      r.body,
      /sourceId|reviewer|sample-a|offline|roleId|token|secret|cookie|binId/i,
    );
    const response = await client.app.inject({
      url: objectPath,
      cookies: client.cookies,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body, "");
    assert.equal(response.headers["cache-control"], undefined);
    assert.match(
      String(response.headers["x-accel-redirect"]),
      /^\/_xyzw-assets\/86400\/[0-9a-f]{2}\/[a-f0-9]{64}\.png$/,
    );
  }
  assert.equal((await status()).delivery.allowed, 3);
  const url = indexUrl + "&revalidate=1";
  const cold = await a.app.inject({ url });
  assert.equal(cold.statusCode, 200);
  assert.equal(cold.headers["cache-control"], "private, no-cache, must-revalidate");
  const tag = String(cold.headers.etag);
  assert.match(tag, /^W\/"h5-1-[a-f0-9]{64}-(base|ktx2)"$/);
  const warm = () => a.app.inject({ url, headers: { "if-none-match": tag } });
  const confirmed = await warm();
  assert.equal(confirmed.statusCode, 304);
  assert.equal(confirmed.headers.etag, tag);
  assert.equal(confirmed.body, "");
  assert.equal((await a.app.inject({ url: indexUrl + "&revalidate=0" })).statusCode, 400);
  for (const url of [
    "/api/v1/game-assets/index",
    indexUrl + "&device=1",
    indexUrl + "&build=1",
  ])
    assert.equal((await a.app.inject({ url })).statusCode, 400);
  assert.equal(
    (await a.app.inject({ url: indexUrl.replace("sample-1", "wrong") }))
      .statusCode,
    404,
  );
  // inject normalizes an empty query away. Check the unmodified request target on a socket.
  const address = new URL(await a.app.listen({ host: "127.0.0.1", port: 0 }));
  const emptyQuery = await new Promise<number | undefined>(
    (resolve, reject) => {
      httpGet(
        { host: address.hostname, port: address.port, path: objectPath + "?" },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      ).on("error", reject);
    },
  );
  assert.equal(emptyQuery, 404);
  for (const url of [
    objectPath + "?test",
    objectPath.replace(".png", ".js"),
    objectPath.replace(".png", ".webp"),
    objectPath.replace("/5f/", "/aa/"),
    "/game-assets/state/approvals.json",
    "/game-assets/objects/ab/offline.png",
  ]) {
    const r = await a.app.inject({ url });
    assert.equal(r.statusCode, 404, url);
    assert.equal(r.headers["x-accel-redirect"], undefined);
  }
  await job("/imports", { sourceId: "sample-delta" });
  const other = c.gameAssetObjectPath(sample.b.bundles[0]!.files[1]!);
  assert.equal((await a.app.inject({ url: other })).statusCode, 404);
  const diff = c.GameAssetDiffSchema.parse(
    await get("/diff?releaseId=sample-2"),
  );
  assert.equal(diff.bundles[0]?.changed, 1);
  await post("/publish", { revision: 3, releaseId: "sample-2" }, 409);
  await post("/publish", { revision: 4, releaseId: "sample-2" });
  const changed = await warm();
  assert.equal(changed.statusCode, 200);
  assert.notEqual(changed.headers.etag, tag);
  assert.equal((await a.app.inject({ url: other })).statusCode, 200);
  await job("/verify", { releaseId: "sample-2", repair: false });
  await post("/rollback", { revision: 5 });
  await post("/revoke", { revision: 6, releaseId: "sample-2" });
  assert.equal((await a.app.inject({ url: other })).statusCode, 404);
  const plan = c.GameAssetCleanupSchema.parse(await get("/cleanup"));
  assert.equal(plan.bytes, sample.second.length);
  await post("/cleanup", { planId: "0".repeat(64) }, 409);
  assert.deepEqual(await post("/cleanup", { planId: plan.planId }), plan);
  await post("/mapping", { revision: 8, enabled: false });
  const disabled = await warm();
  assert.equal(disabled.statusCode, 404);
  assert.equal(disabled.headers["cache-control"], "no-store");
  assert.equal((await a.app.inject({ url: objectPath })).statusCode, 404);
  assert.equal((await a.app.inject({ url: indexUrl })).statusCode, 404);
});

test("shared images never consume or transfer a role lease, and live H5 windows protect cleanup", async (t) => {
  const { a, b, guest, get, open, sample } = await setup(t);
  await open();
  const leases = [];
  for (const id of ["r1", "r2", "r3"]) {
    const { id: roleId } = c.RoleSummarySchema.parse(
      await b.call("/roles", 200, {
        name: id,
        server: "1",
        rawToken: h5Login(id),
      }),
    );
    await uploadH5File(b, roleId, h5File(id, 28));
    const path = "/game/roles/" + roleId + "/h5/";
    const launch = c.H5LaunchSchema.parse(
      await b.call(path + "launch", 200, { enabled: [] }),
    );
    const lease = { leaseId: launch.leaseId };
    await a.call(path + "bin", 404, lease);
    await guest.call(path + "bin", 401, lease);
    const object = c.gameAssetObjectPath(sample.a.bundles[0]!.files[0]!);
    assert.equal(
      (await b.app.inject({ url: object, cookies: b.cookies })).statusCode,
      200,
    );
    const download = await b.app.inject({
      method: "POST",
      url: "/api/v1" + path + "bin",
      cookies: b.cookies,
      headers: { "x-csrf-token": b.token },
      payload: lease,
    });
    assert.equal(download.statusCode, 200);
    assert.equal(download.headers["cache-control"], "no-store");
    await b.call(path + "bin", 409, lease);
    leases.push({ path, lease });
  }
  assert.equal(
    c.GameAssetCleanupSchema.parse(await get("/cleanup")).activeWindows,
    true,
  );
  for (const { path, lease } of leases)
    await b.call(path + "renew", 200, lease);
  await b.call("logout");
  assert.equal(
    c.GameAssetCleanupSchema.parse(await get("/cleanup")).activeWindows,
    false,
  );
  assert.equal((await a.app.inject({ url: indexUrl })).statusCode, 200);
});

test("unavailable asset storage fails closed without preventing workbench startup or H5 use", async (t) => {
  const { a, b } = await setup(t, "unavailable");
  await a.call(base, 503, undefined, "GET");
  assert.equal((await a.app.inject({ url: indexUrl })).statusCode, 404);
  assert.equal(
    (await a.app.inject({ url: "/api/v1/system/health" })).statusCode,
    200,
  );
  const role = c.RoleSummarySchema.parse(
    await b.call("/roles", 200, {
      name: "Offline",
      server: "1",
      rawToken: h5Login(),
    }),
  );
  await uploadH5File(b, role.id);
  const path = "/game/roles/" + role.id + "/h5/";
  const { leaseId } = c.H5LaunchSchema.parse(await b.call(path + "launch"));
  await b.call(path + "renew", 200, { leaseId });
  await b.call(path + "close", 200, { leaseId });
});

test("admin cancellation ends only the pending batch and the same source can be retried without publishing", async (t) => {
  const { open, a, b, get, post, job, status } = await setup(t);
  await open();
  const pending = c.GameAssetJobSchema.parse(
    await post("/imports", { sourceId: "sample-delta" }),
  );
  const target = { jobId: pending.jobId };
  assert.equal(pending.state, "running");
  const cancelling = c.GameAssetJobSchema.parse(
    await post("/jobs/cancel", target),
  );
  assert.equal(cancelling.state, "cancelling");
  let result = cancelling;
  for (let i = 0; i < 20 && result.state !== "cancelled"; i++) {
    await delay(10);
    result = c.GameAssetJobSchema.parse(await get("/jobs/" + pending.jobId));
  }
  assert.equal(result.state, "cancelled");
  assert.equal((await status()).revision, 3);
  await post("/jobs/cancel", target, 409);
  await b.call(base + "/jobs/" + pending.jobId, 403, undefined, "GET");
  const retried = await job("/imports", { sourceId: "sample-delta" });
  assert.notEqual(retried.jobId, pending.jobId);
  assert.equal((await status()).current, "sample-1");
  const active = await a.app.inject({ url: indexUrl });
  assert.equal(
    c.GameAssetIndexSchema.parse(active.json().data).releaseId,
    "sample-1",
  );
});

test("cached index preserves the contract, HEAD and distinct metadata across concurrent clients", async (t) => {
  const { a, sample, open, post } = await setup(t);
  await open();
  const url = indexUrl + "&revalidate=1";
  const envelope = c.createSuccessSchema(c.GameAssetIndexSchema);
  const responses = await Promise.all(Array.from({ length: 8 }, () => a.app.inject({ url })));
  const ids = new Set<string>();
  for (const result of responses) {
    assert.equal(result.statusCode, 200);
    const parsed = envelope.parse(result.json());
    assert.equal(result.body, JSON.stringify(parsed));
    assert.equal(Number(result.headers["content-length"]), result.rawPayload.length);
    assert.match(String(result.headers["content-type"]), /^application\/json; charset=utf-8$/);
    assert.deepEqual(parsed.data, canonicalIndex(sample.a));
    ids.add(parsed.meta.requestId);
  }
  assert.equal(ids.size, responses.length);
  const first = responses[0]!;
  const head = await a.app.inject({ method: "HEAD", url });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, "");
  assert.equal(head.headers["content-length"], first.headers["content-length"]);
  await post("/mapping", { revision: 3, variantsEnabled: true });
  const changed = await a.app.inject({
    url, headers: { "if-none-match": String(first.headers.etag) },
  });
  assert.equal(changed.statusCode, 200);
  assert.notEqual(changed.headers.etag, first.headers.etag);
  assert.deepEqual(envelope.parse(changed.json()).data, canonicalIndex(sample.a));
});
