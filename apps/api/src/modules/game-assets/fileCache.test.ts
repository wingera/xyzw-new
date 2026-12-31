import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  GAME_FILE_CACHE_MAX_BYTES,
  GameFileCacheStateSchema,
} from "@xyzw/contracts";
import { AssetCatalog } from "./catalog.js";
import { GameFileCache } from "./fileCache.js";
import { digest, storageRoot } from "./files.js";
import {
  readRemoteBytes,
  UPSTREAM_MANIFEST_URL,
  UPSTREAM_REMOTE_BASE,
} from "./remoteSync.js";

const headers = { "Content-Type": "application/octet-stream" };
const manifest = (game = "637cb", version = "v2.58.1") =>
  Response.json({
    body: JSON.stringify({
      bundleVers: JSON.stringify({
        game,
        launcher: "e1798",
        TEST_REMOTE_MODULE: "f396c",
        codeVersion: version,
      }),
    }),
  });

function createCatalog(t: TestContext) {
  const root = storageRoot(mkdtempSync(join(tmpdir(), "xyzw-file-cache-")));
  const catalog = new AssetCatalog(root);
  t.after(() => {
    catalog.db.close();
    rmSync(root, { force: true, recursive: true });
  });
  return catalog;
}

test("all three private files are durable, refreshed atomically and downloadable offline", async (t) => {
  const catalog = createCatalog(t);
  const folder = join(catalog.root, "state/file-cache");
  const requests: string[] = [];
  let revision = 1;
  let failLast = false;
  const cache = new GameFileCache(catalog, true, async (input, init) => {
    const url = String(input);
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.cache, "no-store");
    assert.ok(init?.signal);
    if (url === UPSTREAM_MANIFEST_URL)
      return manifest("637cb", "v2.58." + revision);
    requests.push(url);
    if (failLast && url.includes("/TEST_REMOTE_MODULE/"))
      return new Response("", { status: 503 });
    return new Response("opaque-" + revision + url, { headers });
  });
  const first = GameFileCacheStateSchema.parse(
    await cache.refresh("all", "first"),
  );
  assert.deepEqual(
    requests,
    [
      "game/index.637cb.jsc",
      "launcher/index.e1798.jsc",
      "TEST_REMOTE_MODULE/index.f396c.jsc",
    ].map((path) => UPSTREAM_REMOTE_BASE + path),
  );
  const old = first.files[0]!.cached!;
  assert.equal(old.sha256, digest("opaque-1" + requests[0]));
  assert.deepEqual(readdirSync(join(catalog.root, "objects")), []);
  assert.equal(catalog.control().revision, 0);
  assert.equal(catalog.releases().length, 0);
  const originals = readdirSync(folder);
  assert.equal(originals.length, 3);
  revision++;
  failLast = true;
  await assert.rejects(cache.refresh("all", "failed"));
  assert.deepEqual(readdirSync(folder), originals);
  assert.deepEqual((await cache.inspect()).files, first.files);
  const next = await cache.refresh("game", "single");
  assert.equal(next.gameVersion, "v2.58.2");
  assert.deepEqual(next.files.slice(1), first.files.slice(1));
  assert.equal(next.files[0]!.cached!.hash, old.hash);
  assert.notEqual(next.files[0]!.cached!.sha256, old.sha256);
  assert.throws(() => cache.download("game", old.sha256), /conflict/);
  assert.equal(readdirSync(folder).length, 3);

  const reopened = new AssetCatalog(catalog.root);
  t.after(() => reopened.db.close());
  let outbound = 0;
  const offline = new GameFileCache(reopened, false, async () => {
    outbound++;
    throw new Error();
  });
  const saved = await offline.inspect();
  assert.equal(saved.gameVersion, null);
  assert.deepEqual(
    saved.files.map((f) => f.cached),
    next.files.map((f) => f.cached),
  );
  assert.equal(
    offline.download("game", saved.files[0]!.cached!.sha256)?.bytes.toString(),
    "opaque-2" + requests[0],
  );
  await assert.rejects(offline.refresh("game", "locked"), /unapproved/);
  assert.equal(outbound, 0);
});

test("cache detects same-size corruption and links, rechecks downloads and permits repair", async (t) => {
  const catalog = createCatalog(t);
  const fetcher: typeof fetch = async (input) =>
    String(input) === UPSTREAM_MANIFEST_URL
      ? manifest()
      : new Response("opaque", { headers });
  const cache = new GameFileCache(catalog, true, fetcher);
  const { files } = await cache.refresh("game", "first");
  const { sha256 } = files[0]!.cached!;
  const path = join(catalog.root, "state/file-cache/game." + sha256 + ".jsc");
  chmodSync(path, 0o600);
  writeFileSync(path, "broken");
  assert.throws(() => cache.download("game", sha256), /integrity/);
  assert.equal((await cache.inspect()).files[0]?.damaged, true);
  rmSync(path);
  symlinkSync(join(catalog.root, "state/catalog.sqlite"), path);
  assert.throws(() => cache.download("game", sha256), /integrity/);
  assert.equal((await cache.inspect()).files[0]?.cached, null);
  const fixed = await cache.refresh("game", "repair");
  assert.equal(fixed.files[0]?.damaged, false);
  assert.equal(cache.download("game", sha256)?.bytes.toString(), "opaque");

  const disconnected = new GameFileCache(catalog, true, async () => {
    throw new Error("offline");
  });
  const local = await disconnected.inspect();
  assert.equal(local.gameVersion, null);
  assert.equal(local.files[0]?.cached?.sha256, sha256);
});

test("unsafe or missing hashes, partial responses and oversized bodies cannot populate the cache", async (t) => {
  const catalog = createCatalog(t);
  let fileRequests = 0;
  for (const hash of [
    "..",
    "x?secret",
    "bad/name",
    "not-a-digest",
    "abc",
    "f".repeat(65),
  ]) {
    const cache = new GameFileCache(catalog, true, async (url) => {
      if (String(url) !== UPSTREAM_MANIFEST_URL) fileRequests++;
      return manifest(hash);
    });
    await assert.rejects(cache.refresh("all", "invalid"));
  }
  assert.equal(fileRequests, 0);
  for (const response of [
    new Response("error page", { headers: { "content-type": "text/html" } }),
    new Response(null, {
      status: 302,
      headers: { Location: "https://example.invalid" },
    }),
    new Response("", { headers }),
    new Response("partial", { headers, status: 206 }),
    new Response("short", { headers: { ...headers, "Content-Length": "99" } }),
    new Response("large", {
      headers: {
        ...headers,
        "Content-Length": String(GAME_FILE_CACHE_MAX_BYTES + 1),
      },
    }),
  ]) {
    const cache = new GameFileCache(catalog, true, async (url) =>
      String(url) === UPSTREAM_MANIFEST_URL ? manifest() : response,
    );
    await assert.rejects(cache.refresh("main", "broken"));
    assert.equal(
      (await cache.inspect()).files.every((f) => f.cached === null),
      true,
    );
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(4));
      controller.enqueue(new Uint8Array(5));
      controller.close();
    },
  });
  await assert.rejects(
    readRemoteBytes(new Response(stream, { headers }), 8),
    /capacity/,
  );
});

test("overlapping refreshes cannot roll a newly committed file back", async (t) => {
  const catalog = createCatalog(t);
  let finish!: (value: Response) => void;
  const gate = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const slow = new GameFileCache(catalog, true, async (url) =>
    String(url) === UPSTREAM_MANIFEST_URL ? manifest() : gate,
  );
  const fast = new GameFileCache(catalog, true, async (url) =>
    String(url) === UPSTREAM_MANIFEST_URL
      ? manifest("e0000")
      : new Response("new", { headers }),
  );
  const pending = slow.refresh("game", "slow");
  await assert.rejects(slow.refresh("main", "busy"), /conflict/);
  await fast.refresh("game", "fast");
  finish(new Response("old", { headers }));
  await assert.rejects(pending, /conflict/);
  assert.equal(slow.download("game", digest("new"))?.bytes.toString(), "new");
  assert.equal(readdirSync(join(catalog.root, "state/file-cache")).length, 1);
});

test("H5 reuses verified bytes but rejects replacement, stale versions and same-size corruption", async (t) => {
  const catalog = createCatalog(t);
  let body = "first";
  const fetcher: typeof fetch = async (input) => String(input) === UPSTREAM_MANIFEST_URL
    ? manifest()
    : new Response(body, { headers });
  const cache = new GameFileCache(catalog, true, fetcher, true);
  const original = (await cache.refresh("game", "start")).files[0]!.cached!;
  const first = cache.runtimeFile("game", original)!;
  assert.equal(first.bytes?.toString(), body);
  assert.equal(cache.runtimeFile("game", original)?.bytes, first.bytes);
  assert.equal(cache.runtimeFile("game", original, first.etag)?.bytes, null);
  cache.download("game", original.sha256)!.bytes.fill(0);
  assert.equal(cache.runtimeFile("game", original)?.bytes?.toString(), body);

  const path = join(catalog.root, "state/file-cache/game." + original.sha256 + ".jsc");
  chmodSync(path, 0o600);
  writeFileSync(path, "other");
  assert.equal(cache.runtimeFile("game", original), undefined);
  assert.equal(cache.runtimeFile("game", original, first.etag), undefined);
  assert.equal(cache.runtimeIndex(), undefined);

  const other = new AssetCatalog(catalog.root);
  t.after(() => other.db.close());
  const writer = new GameFileCache(other, true, fetcher);
  body = "later";
  const next = (await writer.refresh("game", "replace")).files[0]!.cached!;
  assert.equal(cache.runtimeFile("game", original, first.etag), undefined);
  assert.equal(cache.runtimeFile("game", next, first.etag)?.bytes?.toString(), body);
  assert.equal(cache.runtimeFile("game", { ...next, version: "wrong" }), undefined);
  assert.equal(cache.runtimeFile("game", { ...next, hash: "00000" }), undefined);
  assert.equal(cache.runtimeFile("game", next)?.bytes?.toString(), body);
});

test("runtime byte eviction preserves verified 304s and reloads the next complete response", async (t) => {
  const catalog = createCatalog(t);
  const dir = join(catalog.root, "state/file-cache");
  const file = Buffer.alloc(GAME_FILE_CACHE_MAX_BYTES / 2 + 1, 43);
  const entry = {
    bytes: file.length, version: "v1", hash: "123ab", sha256: digest(file),
    updatedAt: new Date().toISOString(),
  };
  mkdirSync(dir);
  for (const name of ["game", "main"]) {
    writeFileSync(join(dir, name + "." + entry.sha256 + ".jsc"), file);
    catalog.db.prepare("INSERT INTO file_cache VALUES (?,?)").run(name, JSON.stringify(entry));
  }
  const cache = new GameFileCache(catalog, false, undefined, true);
  const first = cache.runtimeFile("game", entry)!;
  const second = cache.runtimeFile("main", entry)!;
  assert.ok(first.bytes?.equals(file) && second.bytes?.equals(file));
  assert.equal(cache.runtimeFile("game", entry, first.etag)?.bytes, null);
  const again = cache.runtimeFile("game", entry)!;
  assert.notEqual(again.bytes, first.bytes);
  assert.ok(again.bytes?.equals(file));
  assert.deepEqual((await cache.inspect()).runtime, {
    enabled: true, delivered: 3, revalidated: 1, missed: 0,
  });
});
