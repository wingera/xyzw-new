// From the repository root after building the workspaces:
// node apps/api/dist/scripts/performance.js [--disk]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../app.js";
import { openDatabase } from "../db/client.js";
import { readSettings } from "../modules/roles/settings.js";
import { skinEvent } from "../scheduler/skin/event.js";
import { quizTable, resolveQuiz } from "../scheduler/study.js";
import { env } from "../test/client.js";
import { seedAccount, seedAssets, seedRules } from "./performanceFixtures.js";

const warmups = 5, samples = 31;
const disk = process.argv.includes("--disk");
const milliseconds = (n: number) => Number(n.toFixed(4));
const results: Record<string, unknown> = {};
function record(name: string, times: number[]) {
  const first = times[0]!;
  const sorted = times.slice(warmups).sort((a, b) => a - b);
  const percentile = (p: number) => milliseconds(sorted[Math.ceil(p * sorted.length) - 1]!);
  results[name] = { first: milliseconds(first), p50: percentile(0.5), p95: percentile(0.95) };
}
function measure(name: string, run: () => void, batch = 1) {
  const times = [];
  for (let i = 0; i < samples + warmups; i++) {
    const start = performance.now();
    for (let j = 0; j < batch; j++) run();
    times.push((performance.now() - start) / batch);
  }
  record(name, times);
}

async function run(dir: string) {
  const db = openDatabase(disk ? join(dir, "bench.sqlite") : ":memory:");
  const source = env();
  const small = seedAccount(db, source.JWT_ACCESS_SECRET, 12, 419);
  const large = seedAccount(db, source.JWT_ACCESS_SECRET, 100, 100_000);
  const assets = join(dir, "assets");
  mkdirSync(assets, { mode: 0o700 });
  const { catalog, cache, file, root, url } = seedAssets(assets);
  const rules = await seedRules();
  const start = performance.now();
  const app = buildApp({
    env: { ...source, TASK_CRON_ENABLED: "false", GAME_ASSETS_ROOT: root }, db,
  });
  // A single request is in flight. Record work through serialization separately
  // from the in-process HTTP client's copying of the response body.
  let sent = 0;
  app.addHook("onSend", async () => { sent = performance.now(); });
  try {
    await app.ready();
    results.appReadyMs = milliseconds(performance.now() - start);
    let client = 0;
    async function request(name: string, path: string, cookies?: typeof small.cookies,
      etag?: string) {
      // One synthetic client per scenario, each below the normal request limit.
      const remoteAddress = "192.0.2." + ++client;
      const times = [], beforeSend = [];
      let tag: string | undefined, bytes = 0;
      for (let i = 0; i < warmups + samples; i++) {
        const start = performance.now();
        const res = await app.inject({
          url: path, remoteAddress, cookies, headers: etag ? { "if-none-match": etag } : undefined,
        });
        times.push(performance.now() - start);
        assert.equal(res.statusCode, etag ? 304 : 200, name);
        assert.ok(sent >= start);
        beforeSend.push(sent - start);
        tag = res.headers.etag?.toString();
        bytes = res.rawPayload.length;
        if (etag) assert.equal(bytes, 0);
        else assert.ok(bytes);
      }
      record(name, times);
      if (name === "index200") {
        record("indexToSend", beforeSend);
        results.indexBytes = bytes;
        assert.ok(tag);
      }
      return tag;
    }
    await request("health", "/api/v1/system/health");
    await request("roles12", "/api/v1/roles", small.cookies);
    await request("roles100", "/api/v1/roles?pageSize=100", large.cookies);
    await request("roleSettings", "/api/v1/roles/" + small.roleId + "/settings", small.cookies);
    await request("allRuns419", "/api/v1/tasks/runs?page=1&pageSize=20", small.cookies);
    for (const [size, account] of [[419, small], [100000, large]] as const)
      await request("runs" + size, "/api/v1/tasks/runs?pageSize=20&roleId=" + account.roleId, account.cookies);
    // Sequential read workload. Do not infer a page load or a game start
    // from these three API requests, which have no network or UI overhead.
    const workbench = [];
    for (let i = 0; i < samples + warmups; i++) {
      const start = performance.now();
      for (const path of [
        "/api/v1/roles?pageSize=50",
        "/api/v1/roles/" + small.roleId + "/settings",
        "/api/v1/tasks/runs?pageSize=20&roleId=" + small.roleId,
      ]) {
        const response = await app.inject({
          remoteAddress: "192.0.2.100", url: path, cookies: small.cookies,
        });
        assert.equal(response.statusCode, 200);
      }
      workbench.push(performance.now() - start);
    }
    record("workbench", workbench);
    const tag = await request("index200", url);
    await request("index304", url, undefined, tag);
    measure("game16MiB", () => {
      const result = cache.runtimeFile("game", file);
      assert.equal(result?.bytes?.length, file.bytes);
    });
    measure("game304", () => {
      assert.equal(cache.runtimeFile("game", file, '"' + file.sha256 + '"')?.bytes, null);
    }, 10);
    const role = { id: small.roleId, createdAt: new Date().toISOString() };
    measure("settingsRead", () => { readSettings(db, role); }, 20);
    const questions = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1, question: "Question " + (i + 1),
    }));
    const answers = new Map<string, number>();
    measure("quizLookup", () => {
      assert.equal(resolveQuiz(questions, answers, quizTable(rules)).options?.length, 10);
    });
    measure("eventLookup", () => {
      assert.equal(skinEvent(rules, 1_780_000_000_000)?.actId, 1234567);
    });
    console.log(JSON.stringify({
      node: process.version, database: disk ? "disk" : "memory",
      unit: "ms", warmups, samples, results,
    }, null, 2));
  } finally {
    await app.close();
    catalog.db.close();
  }
}

const dir = mkdtempSync(join(tmpdir(), "xyzw-benchmark-"));
try {
  await run(dir);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
