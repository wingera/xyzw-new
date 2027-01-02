import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { parseOptions } from "./start.ts";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "xyzw 启动-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = (file: string) => join(cwd, file);
  function put(file: string, text: string) {
    mkdirSync(dirname(path(file)), { recursive: true });
    writeFileSync(path(file), text, { mode: 0o700 });
  }
  put("package.json", '{"type":"module"}');
  put("package-lock.json", "{}");
  put("apps/api/package.json", "{}");
  put("apps/api/.env", "existing=preserve\n");
  mkdirSync(path("scripts"));
  for (const file of [
    "start.ts",
    "startWorkspace.ts",
    "start.sh",
    "start.bat",
    "initEnv.ts",
  ])
    copyFileSync(join(import.meta.dirname, file), path("scripts/" + file));
  copyFileSync(
    join(import.meta.dirname, "../apps/api/.env.example"),
    path("apps/api/.env.example"),
  );

  // 只有隔离目录里的命令会收到测试参数。禁止访问真实 PM2 或安装依赖。
  put(
    "bin/stub.ts",
    `
    import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
    import { dirname, resolve } from "node:path";
    const command = process.argv.slice(2).join(" ");
    appendFileSync(resolve(import.meta.dirname, "../commands"), command + "\\n");
    if (command === process.env.FAIL) process.exit(2);
    if (command === "npm --version") console.log(process.env.VERSION || "11.0.0");
    if (command === "npm ci --include=dev") mkdirSync("node_modules", { recursive: true });
    if (command === "npm run build") {
      for (const file of [
        "packages/shared/dist/index.js", "packages/contracts/dist/index.js",
        "packages/protocol/dist/index.js", "apps/api/dist/index.js",
        "apps/api/dist/config/env.js", "apps/web/dist/index.html",
        "apps/web/dist/game/index.html", "apps/web/dist/game/bundle-worker.js",
      ]) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "fixture");
      }
    }
    if (command === "pm2 --silent jlist") console.log(JSON.stringify([{
      name: "xyzw-new-api", pm2_env: { pm_cwd: resolve(process.env.OTHER || "apps/api") }
    }]));
  `,
  );
  const windows = process.platform === "win32";
  for (const name of ["npm", "pm2"]) {
    if (windows)
      put(
        "bin/" + name + ".cmd",
        '@echo off\r\nnode "%~dp0stub.ts" ' + name + " %*\r\n",
      );
    else
      put(
        "bin/" + name,
        '#!/bin/sh\nexec node "$(dirname "$0")/stub.ts" ' + name + ' "$@"\n',
      );
  }
  function run(args: string[], input = "", extra: Record<string, string> = {}) {
    put("commands", "");
    const result = spawnSync(
      windows ? "cmd.exe" : "bash",
      windows
        ? ["/d", "/c", "scripts\\start.bat", ...args]
        : ["scripts/start.sh", ...args],
      {
        cwd,
        encoding: "utf8",
        input,
        timeout: 15000,
        env: {
          ...process.env,
          PATH: path("bin") + delimiter + process.env.PATH,
          PM2_HOME: path("pm2"),
          ...extra,
        },
      },
    );
    return { ...result, commands: readFileSync(path("commands"), "utf8") };
  }
  return { path, put, run };
}

test("launcher rejects conflicting modes and never restarts on EOF, cancel or invalid input", (t) => {
  assert.equal(parseOptions(["--pm2"]).mode, "prod");
  assert.equal(parseOptions(["dev", "--force-install"]).forceInstall, true);
  for (const args of [
    ["--pm2", "dev"],
    ["install", "prod"],
    ["--skip-build"],
    ["--pm2", "--skip-build", "--rebuild"],
    ["--unknown"],
  ])
    assert.throws(() => parseOptions(args));
  const { run } = fixture(t);
  for (const input of ["", "0\n", "bad\n"]) {
    const result = run([], input);
    assert.equal(result.status, input === "bad\n" ? 1 : 0);
    assert.equal(result.commands, "");
  }
});

test("install reuses unchanged builds, detects dependency, source and H5 changes, and preserves config", (t) => {
  const { run, put, path } = fixture(t);
  const first = run([], "6\n");
  assert.equal(first.status, 0);
  assert.match(first.commands, /npm ci --include=dev\nnpm run build/);
  assert.doesNotMatch(first.commands, /pm2|dev:/);
  assert.doesNotMatch(run(["install"]).commands, /npm ci|npm run build/);
  put("packages/protocol/src/index.ts", "export {};");
  const changed = run(["install"]);
  assert.match(changed.commands, /npm run build/);
  assert.doesNotMatch(changed.commands, /npm ci/);
  rmSync(path("apps/web/dist/game/index.html"));
  assert.match(run(["install"]).commands, /npm run build/);
  put("package-lock.json", "{ }");
  assert.match(
    run(["install"]).commands,
    /npm ci --include=dev\nnpm run build/,
  );
  put("apps/api/package.json", "{ }");
  assert.match(
    run(["install"]).commands,
    /npm ci --include=dev\nnpm run build/,
  );
  assert.ok(
    readFileSync(path("apps/api/.env"), "utf8") === "existing=preserve\n",
  );
});

test("old npm, installation and build failures stop the launcher without fallback or stale success", (t) => {
  const { path, run } = fixture(t);
  rmSync(path("apps/api/.env"));
  const old = run(["install"], "", { VERSION: "10.9.8" });
  assert.equal(old.status, 1);
  assert.equal(old.commands, "npm --version\n");
  const failed = run(["install"], "", { FAIL: "npm ci --include=dev" });
  assert.equal(failed.status, 1);
  assert.doesNotMatch(failed.commands, /npm install|npm run build/);
  assert.equal(existsSync(path("apps/api/.env")), false);
  assert.equal(run(["install"]).status, 0);
  assert.ok(existsSync(path("apps/api/.env")));
  assert.equal(
    run(["install", "--rebuild"], "", { FAIL: "npm run build" }).status,
    1,
  );
  assert.match(run(["install"]).commands, /npm run build/);
});

test("PM2 restart protects other workspaces and never repairs missing files in restart-only mode", (t) => {
  const { path, run } = fixture(t);
  const other = run([], "\n", { OTHER: "scripts" });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /工作目录/);
  assert.doesNotMatch(other.commands, /npm ci|pm2 restart/);
  rmSync(path("apps/api/.env"));
  const restart = run([], "4\n");
  assert.equal(restart.status, 1);
  assert.doesNotMatch(
    restart.commands,
    /npm ci|npm run build|pm2 restart|pm2 save/,
  );
  assert.equal(existsSync(path("apps/api/.env")), false);
});

test("PM2 checks production settings before restarting and reports only invalid field names", (t) => {
  const { path, put, run } = fixture(t);
  const source = pathToFileURL(
    join(import.meta.dirname, "../apps/api/src/config/env.ts"),
  );
  put(
    "apps/api/src/config/env.ts",
    "export { readEnv } from " + JSON.stringify(source.href),
  );
  rmSync(path("apps/api/.env"));
  const result = run(["--pm2"], "", {
    NODE_ENV: "development",
    CORS_ORIGINS: "http://fixture.invalid",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /配置无效 .*CORS_ORIGINS/);
  assert.doesNotMatch(
    result.stdout + result.stderr,
    /fixture\.invalid|[a-f0-9]{64}/,
  );
  assert.doesNotMatch(result.commands, /pm2 restart|pm2 save/);
});
