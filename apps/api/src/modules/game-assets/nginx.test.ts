import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import sharp from "sharp";
import { GameAssetIndexSchema, gameAssetObjectPath } from "@xyzw/contracts";
import { buildApp } from "../../app.js";
import { env } from "../../test/client.js";
import {
  descriptor,
  sampleSources,
  sampleTarget,
  put,
} from "../../test/gameAssets.js";
import { manifestSchema } from "./manifest.js";
import { digest } from "./files.js";
import { GameAssetStore } from "./store.js";

test("real Nginx only serves released image bytes, strips credentials, caches successes and denies internal and unapproved paths", async (t) => {
  if (
    (spawnSync("nginx", ["-v"]).error as NodeJS.ErrnoException | undefined)
      ?.code === "ENOENT"
  )
    return t.skip("nginx executable unavailable");
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "xyzw-asset-nginx-")));
  const root = join(tmp, "private");
  const sample = sampleSources(root);
  const manifest = manifestSchema.parse(
    JSON.parse(
      readFileSync(join(root, "sources/sample-a/manifest.json"), "utf8"),
    ),
  );
  assert.equal(manifest.mode, "full");
  if (manifest.mode !== "full") return;
  for (const format of ["webp", "jpeg"] as const) {
    const path = "images/pixel." + (format === "jpeg" ? "jpg" : format);
    const content = await sharp(sample.shared).toFormat(format).toBuffer();
    manifest.bundles[0]!.files.push({ ...descriptor(path, content), format });
    put(root, "sources/sample-a/files/images/" + path, content);
  }
  const encoded = JSON.stringify(manifest);
  put(root, "sources/sample-a/manifest.json", encoded);
  sample.approvals[0]!.manifestSha256 = digest(encoded);
  put(root, "state/approvals.json", JSON.stringify(sample.approvals));
  const store = new GameAssetStore(root);
  const app = buildApp({
    env: { ...env(), GAME_ASSETS_ROOT: root, TASK_CRON_ENABLED: "false" },
  });
  t.after(async () => {
    await app.close();
    await store.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  const address = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const listener = probe.address();
  assert.ok(listener && typeof listener !== "string");
  probe.close();
  await once(probe, "close");
  const base = "http://127.0.0.1:" + listener.port;
  const template = readFileSync(
    new URL("../../../../../deploy/nginx/xyzw.conf", import.meta.url),
    "utf8",
  );
  const config = template
    .replaceAll("/srv/xyzw/data/game-assets", root)
    .replaceAll("/srv/xyzw/web/current", join(tmp, "site"))
    .replaceAll("127.0.0.1:3001", address.host);
  assert.match(config, /proxy_pass_request_headers off;/);
  assert.match(config, /disable_symlinks on;/);
  mkdirSync(join(tmp, "logs"));
  mkdirSync(join(tmp, "site"));
  mkdirSync(join(tmp, "site/assets"));
  mkdirSync(join(tmp, "site/game"));
  writeFileSync(join(tmp, "site/assets/index-aB12_3-x.js"), "test");
  writeFileSync(join(tmp, "site/assets/entry.js"), "test");
  writeFileSync(join(tmp, "site/game/sample.wasm"), Buffer.alloc(8192, 1));
  writeFileSync(join(tmp, "site/index.html"), "workbench");
  const path = join(tmp, "nginx.conf");
  const args = ["-p", tmp, "-c", path];
  writeFileSync(
    path,
    `pid nginx.pid; error_log logs/error.log warn;
    events { worker_connections 64; }
    http { types { application/wasm wasm; } access_log off; server { listen 127.0.0.1:${listener.port}; ${config} } }`,
  );
  execFileSync("nginx", ["-t", ...args], { stdio: "pipe" });
  const child = spawn(
    "nginx",
    [...args, "-g", "daemon off; master_process off;"],
    { stdio: "ignore" },
  );
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exit = once(child, "exit");
      child.kill("SIGTERM");
      await exit;
    }
  });
  for (let tries = 0; tries < 100; tries++) {
    try {
      const response = await fetch(base + "/healthz");
      if (response.ok) {
        await response.arrayBuffer();
        break;
      }
    } catch {
      /* Await the foreground test worker only. */
    }
    await delay(15);
  }
  const indexPath =
    "/api/v1/game-assets/index?" + new URLSearchParams(sampleTarget);
  const image = sample.a.bundles[0]!.files[0]!;
  const object = gameAssetObjectPath(image);
  const load = (path: string) => fetch(base + path);
  const html = await load("/workspace/tokens");
  assert.equal(await html.text(), "workbench");
  assert.equal(html.headers.get("cache-control"), "no-store");
  assert.match(html.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  const hashed = await load("/assets/index-aB12_3-x.js");
  assert.equal(hashed.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(hashed.headers.get("x-frame-options"), "DENY");
  for (const name of ["entry.js", "missing-aB12_3-x.js"]) {
    const file = await load("/assets/" + name);
    assert.equal(file.status, name === "entry.js" ? 200 : 404);
    assert.doesNotMatch(file.headers.get("cache-control") ?? "", /immutable/);
  }
  const wasm = await load("/game/sample.wasm");
  assert.equal(wasm.headers.get("cache-control"), "no-store");
  assert.equal(wasm.headers.get("content-encoding"), "gzip");
  assert.match(wasm.headers.get("vary") ?? "", /accept-encoding/i);
  assert.equal(wasm.headers.get("x-frame-options"), "SAMEORIGIN");
  assert.deepEqual(Buffer.from(await wasm.arrayBuffer()), Buffer.alloc(8192, 1));
  for (const path of ["/healthz", "/api/v1/system/health"]) {
    const probe = await load(path);
    assert.equal(probe.headers.get("cache-control"), "no-store");
    assert.equal(probe.headers.get("x-frame-options"), "DENY");
    assert.equal(probe.headers.get("x-content-type-options"), "nosniff");
    assert.equal(probe.headers.get("referrer-policy"), "no-referrer");
    assert.equal(probe.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
    const csp = probe.headers.get("content-security-policy") ?? "";
    assert.equal(csp.match(/default-src/g)?.length, 1);
    assert.match(csp, /object-src 'none'/);
  }
  const reject = async (path: string) => {
    const response = await load(path);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.notEqual(await response.text(), "workbench");
  };
  await reject(indexPath);
  await reject(object);
  assert.equal(
    (await store.wait(store.start("import", "sample-a").jobId)).state,
    "completed",
  );
  await reject(object);
  store.change(1, { op: "publish", releaseId: "sample-1" });
  store.change(2, { op: "mapping", enabled: true });
  const r = await load(indexPath);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const result = (await r.json()) as { data: unknown };
  assert.equal(GameAssetIndexSchema.parse(result.data).releaseId, "sample-1");
  for (const file of manifest.bundles[0]!.files) {
    const res = await load(gameAssetObjectPath(file));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/" + file.format);
    assert.equal(digest(Buffer.from(await res.arrayBuffer())), file.sha256);
  }
  let etag = "";
  for (const label of ["first", "second"]) {
    // A deliberately disallowed Origin would fail at the API if forwarded.
    const response = await fetch(base + object, {
      headers: {
        cookie: "synthetic=" + label,
        origin: "https://invalid.example.org",
      },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal(
      response.headers.get("cache-control"),
      "public, max-age=86400, immutable",
    );
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(
      response.headers.get("cross-origin-resource-policy"),
      "same-origin",
    );
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("x-accel-redirect"), null);
    assert.equal(
      digest(Buffer.from(await response.arrayBuffer())),
      image.sha256,
    );
    etag = response.headers.get("etag")!;
    assert.ok(etag);
  }
  const cached = await fetch(base + object, {
    headers: { "If-None-Match": etag },
  });
  assert.equal(cached.status, 304);
  assert.equal(
    cached.headers.get("cache-control"),
    "public, max-age=86400, immutable",
  );
  const range = await fetch(base + object, { headers: { range: "bytes=0-9" } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get("cache-control"), "no-store");
  assert.deepEqual(
    Buffer.from(await range.arrayBuffer()),
    sample.shared.subarray(0, 10),
  );
  const unsatisfied = await fetch(base + object, {
    headers: { range: "bytes=99999999-" },
  });
  assert.equal(unsatisfied.status, 416);
  assert.equal(unsatisfied.headers.get("cache-control"), "no-store");
  const head = await fetch(base + object, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get("content-length")), image.bytes);
  for (const path of [
    object + "?x=1",
    object.replace(".png", ".js"),
    object.replace("/5f/", "/aa/"),
    object.replace("/game-assets/objects/", "/_xyzw-assets/86400/"),
    object.replace("/objects/", "//objects/"),
    "/game-assets/",
    "/game-assets/state/catalog.sqlite",
    "/game-assets/releases/sample-1.json",
    "/game-assets/quarantine/foo.png",
    "/game-assets/staging/unused",
  ])
    await reject(path);
  assert.equal((await fetch(base + object, { method: "POST" })).status, 405);

  // Verify KTX2 variant gating & real Nginx image/ktx2 streaming
  const ktx2Buf = Buffer.alloc(104 + 64);
  Buffer.from("ab4b5458203230bb0d0a1a0a", "hex").copy(ktx2Buf, 0);
  ktx2Buf.writeUInt32LE(64, 20);
  ktx2Buf.writeUInt32LE(64, 24);
  ktx2Buf.writeUInt32LE(1, 40);
  ktx2Buf.writeBigUInt64LE(104n, 80);
  ktx2Buf.writeBigUInt64LE(64n, 88);
  ktx2Buf.fill(0x2a, 104);
  const ktx2Sha = digest(ktx2Buf);
  const ktx2Path = `/game-assets/objects/${ktx2Sha.slice(0, 2)}/${ktx2Sha}.ktx2`;
  const ktxSrcDir = join(root, "sources/sample-ktx");
  mkdirSync(join(ktxSrcDir, "files/images"), { recursive: true });
  mkdirSync(join(ktxSrcDir, "variants/images"), { recursive: true });
  writeFileSync(join(ktxSrcDir, "files/images/shared.png"), sample.shared);
  writeFileSync(join(ktxSrcDir, "variants/images/shared.png.ktx2"), ktx2Buf);
  const ktxManifest = {
    schemaVersion: 1,
    mode: "full",
    releaseId: "sample-ktx-1",
    ...sampleTarget,
    bundles: [
      {
        name: "images",
        version: "v-ktx",
        files: [
          {
            path: "shared.png",
            format: "png",
            sha256: image.sha256,
            bytes: image.bytes,
            variants: [
              {
                format: "ktx2",
                encoding: "etc1s",
                sha256: ktx2Sha,
                bytes: ktx2Buf.length,
              },
            ],
          },
        ],
      },
    ],
  };
  const ktxManifestRaw = JSON.stringify(ktxManifest);
  writeFileSync(join(ktxSrcDir, "manifest.json"), ktxManifestRaw);
  const approvalsPath = join(root, "state/approvals.json");
  const currentApprovals = JSON.parse(
    readFileSync(approvalsPath, "utf8"),
  ) as unknown[];
  currentApprovals.push({
    sourceId: "sample-ktx",
    manifestSha256: digest(ktxManifestRaw),
    scope: "public",
    reviewer: "reviewer-01",
    expiresAt: new Date(Date.now() + 172_800_000).toISOString(),
  });
  writeFileSync(approvalsPath, JSON.stringify(currentApprovals));
  assert.equal(
    (await store.wait(store.start("import", "sample-ktx").jobId)).state,
    "completed",
  );
  const pubKtx = store.change(store.state().revision, {
    op: "publish",
    releaseId: "sample-ktx-1",
  });
  // Still disabled for KTX2 variants -> 404 on .ktx2, 200 on .png
  await reject(ktx2Path);
  const enKtx = store.change(pubKtx.revision, {
    op: "mapping",
    variantsEnabled: true,
  });
  const ktxRes = await fetch(base + ktx2Path, {
    headers: { cookie: "synthetic=ktx-test" },
  });
  assert.equal(ktxRes.status, 200);
  assert.equal(ktxRes.headers.get("content-type"), "image/ktx2");
  assert.equal(
    ktxRes.headers.get("cache-control"),
    "public, max-age=86400, immutable",
  );
  assert.equal(ktxRes.headers.get("set-cookie"), null);
  assert.equal(digest(Buffer.from(await ktxRes.arrayBuffer())), ktx2Sha);

  store.change(enKtx.revision, { op: "mapping", enabled: false });
  await reject(indexPath);
  await reject(object);
  await reject(ktx2Path);
});
