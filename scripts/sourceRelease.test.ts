import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "xyzw-release-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  for (const name of Object.keys(env)) {
    if (
      name.startsWith("GIT_") &&
      !["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"].includes(name)
    )
      Reflect.deleteProperty(env, name);
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" });
  const run = (mode: string) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "sourceRelease.ts"), mode],
      { cwd, env, encoding: "utf8" },
    );
  const put = (name: string, value: string) =>
    writeFileSync(join(cwd, name), value);
  const commit = () => {
    git("add", "-A");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      "fixture",
    );
  };
  git("init", "-q");
  mkdirSync(join(cwd, "apps/api/src"), { recursive: true });
  copyFileSync(
    join(import.meta.dirname, "../.gitignore"),
    join(cwd, ".gitignore"),
  );
  put("apps/api/src/app.ts", "export const example = true;");
  return { git, run, put, commit, cwd };
}

test("first release checks candidates and ignores runtime files without a commit", (t) => {
  const { git, run, put } = fixture(t);
  for (const file of [
    "apps/api/.env",
    "session.BIN",
    "tmp.db-wal",
    "app.sqlite3-shm",
    "log.har",
    "dump.zip",
    "backup.key",
  ])
    put(file, "fixture");
  put("apps/api/.env.example", "CSRF_SECRET=change-me");
  assert.deepEqual(
    git("ls-files", "-o", "--exclude-standard").trim().split("\n"),
    [".gitignore", "apps/api/.env.example", "apps/api/src/app.ts"],
  );
  assert.equal(run("check").status, 0);
  assert.equal(run("archive").status, 1);
});

test("archive contains only the checked commit and never overwrites an existing package", (t) => {
  const { run, put, commit, cwd } = fixture(t);
  commit();
  put("apps/api/src/uncommitted.ts", "export const extra = 1;");
  put("apps/api/.env", "fixture");
  assert.equal(run("archive").status, 0);
  const dir = join(cwd, "deploy/build");
  const [file] = readdirSync(dir);
  assert.ok(file);
  const zip = readFileSync(join(dir, file));
  assert.ok(zip.includes("xyzw/apps/api/src/app.ts"));
  assert.ok(!zip.includes("uncommitted.ts") && !zip.includes("apps/api/.env"));
  assert.equal(run("archive").status, 1);
});

test("only reviewed GitHub metadata and startup scripts are eligible for release", (t) => {
  const { cwd, put, run, commit } = fixture(t);
  for (const dir of ["scripts", ".github/workflows", ".github/ISSUE_TEMPLATE"])
    mkdirSync(join(cwd, dir), { recursive: true });
  for (const name of [
    ".github/dependabot.yml", ".github/labeler.yml", ".github/pull_request_template.md",
    ".github/ISSUE_TEMPLATE/bug_report.yml", ".github/ISSUE_TEMPLATE/config.yml",
    ".github/ISSUE_TEMPLATE/feature_request.yml", ".github/ISSUE_TEMPLATE/question.yml",
    ".github/workflows/ci.yml", ".github/workflows/pr-triage.yml",
    "scripts/start.sh", "scripts/start.bat",
  ]) put(name, "fixture");
  commit();
  assert.equal(run("check").status, 0);
  assert.equal(run("archive").status, 0);
  for (const name of [".github/workflows/other.yml", "scripts/start.local.sh"]) {
    put(name, "fixture");
    assert.equal(run("check").status, 1);
    rmSync(join(cwd, name));
  }
  put("scripts/start.sh", "CSRF_SECRET=" + "synthetic-value");
  assert.equal(run("check").status, 1);
});

test("both launchers initialize independent secrets once without logging values", (t) => {
  const { cwd, put } = fixture(t);
  const names = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "CSRF_SECRET", "TOKEN_ENCRYPTION_KEY"];
  const run = () => spawnSync(process.execPath, [join(import.meta.dirname, "initEnv.ts")], {
    cwd, encoding: "utf8",
  });
  put("apps/api/.env.example", "NODE_ENV=test\n");
  assert.notEqual(run().status, 0);
  put("apps/api/.env.example", [...names, names[0]].map((n) => n + "=placeholder").join("\n"));
  assert.notEqual(run().status, 0);
  put("apps/api/.env.example", names.map((n) => n + "=placeholder").join("\r\n"));
  const first = run();
  assert.equal(first.status, 0);
  assert.equal(first.stdout + first.stderr, "");
  const read = () => readFileSync(join(cwd, "apps/api/.env"), "utf8");
  const before = read();
  const values = [...before.matchAll(/^[A-Z_]+=([a-f0-9]{64})$/gm)].map((m) => m[1]);
  assert.equal(new Set(values).size, names.length);
  assert.notEqual(run().status, 0);
  assert.ok(before === read());
});

test("forced additions of ignored files block staged checks and committed archives", (t) => {
  const { git, put, run, commit } = fixture(t);
  put("apps/api/.env", "fixture");
  git("add", "-f", "apps/api/.env");
  assert.equal(run("check").status, 1);
  commit();
  assert.equal(run("archive").status, 1);
});

test("staged contents are checked even after the working copy is cleaned", (t) => {
  const { git, run, put, commit } = fixture(t);
  const marker = "synthetic-only-for-test";
  put("apps/api/.env.example", "CSRF_SECRET=" + marker);
  git("add", ".");
  put("apps/api/.env.example", "CSRF_SECRET=change-me");
  const result = run("check");
  assert.equal(result.status, 1);
  assert.ok(!(result.stdout + result.stderr).includes(marker));
  commit();
  assert.equal(run("check").status, 0);
});

test("database signatures, credential literals and symlinks are rejected", (t) => {
  const { run, put, cwd } = fixture(t);
  for (const value of [
    "SQLite format 3\0fixture",
    'const rawToken = "' + "synthetic-only-for-test" + '";',
  ]) {
    put("apps/api/src/app.ts", value);
    assert.equal(run("check").status, 1);
  }
  put("apps/api/src/app.ts", "export {};");
  symlinkSync("app.ts", join(cwd, "apps/api/src/link.ts"));
  assert.equal(run("check").status, 1);
});

test("the source archive requires the vetted game files and rejects unrelated additions", (t) => {
  const { run, cwd, put, commit } = fixture(t);
  const deploy = join(cwd, "deploy");
  mkdirSync(deploy);
  for (const name of ["h5-client", "h5Assets.json", "h5Dev.html", "h5Dev.ts"]) {
    cpSync(join(import.meta.dirname, "../deploy", name), join(deploy, name), {
      recursive: true,
    });
  }
  assert.equal(run("check").status, 0);
  commit();
  assert.equal(run("archive").status, 0);
  const dir = join(deploy, "build");
  const zip = readFileSync(join(dir, readdirSync(dir)[0]!));
  assert.ok(zip.includes("xyzw/deploy/h5-client/assets/internal/config.json"));
  const extra = "deploy/h5-client/extra.js";
  put(extra, "/* unrelated */");
  assert.equal(run("check").status, 1);
  rmSync(join(cwd, extra));
  const file = "deploy/h5-client/assets/internal/config.json";
  put(file, "{}");
  assert.equal(run("check").status, 1);
  rmSync(join(cwd, file));
  commit();
  assert.equal(run("archive").status, 1);
});

test("an unstaged H5 upgrade checks both releases but rejects partial or unapproved staging", (t) => {
  const { git, run, cwd, put, commit } = fixture(t);
  const deploy = join(cwd, "deploy");
  mkdirSync(deploy);
  for (const name of ["h5-client", "h5Assets.json", "h5Dev.html", "h5Dev.ts"]) {
    cpSync(join(import.meta.dirname, "../deploy", name), join(deploy, name), {
      recursive: true,
    });
  }
  const name = "main.2a00e.js";
  const script = "deploy/h5-client/" + name;
  const manifest = "deploy/h5Assets.json";
  const current = readFileSync(join(cwd, script), "utf8");
  const approved = readFileSync(join(cwd, manifest), "utf8");
  const change = (source: string) => {
    put(script, source);
    put(
      manifest,
      JSON.stringify({
        ...JSON.parse(approved),
        [name]: createHash("sha256").update(source).digest("hex"),
      }),
    );
  };
  change("/* previous release */");
  commit();
  put(script, current);
  put(manifest, approved);
  assert.equal(run("check").status, 0);
  git("add", script);
  assert.equal(run("check").status, 1);
  git("restore", "--staged", script);
  git("add", manifest);
  assert.equal(run("check").status, 1);
  git("add", script);
  assert.equal(run("check").status, 0);
  change("/* unapproved intermediate release */");
  git("add", manifest, script);
  put(script, current);
  put(manifest, approved);
  assert.equal(run("check").status, 1);
});

test("bundled h5-scripts manifest and scripts are accepted by release check while arbitrary deploy files are rejected", (t) => {
  const { run, cwd, put } = fixture(t);
  const scriptsDir = join(cwd, "deploy/h5-scripts");
  mkdirSync(scriptsDir, { recursive: true });
  put("deploy/h5-scripts/manifest.json", "{}");
  put("deploy/h5-scripts/runtime.js", "/* runtime */");
  put("deploy/h5-scripts/d2.js", "/* d2 */");
  put("deploy/study-answers.json", '[{"name":"q1","value":1}]');
  assert.equal(run("check").status, 0);

  put("deploy/h5-scripts/d1.js", "/* removed monster bundle */");
  assert.equal(run("check").status, 1);
  rmSync(join(cwd, "deploy/h5-scripts/d1.js"));

  put("deploy/h5-scripts/evil.js", "/* unexpected */");
  assert.equal(run("check").status, 1);
  rmSync(join(cwd, "deploy/h5-scripts/evil.js"));
});

test("hero portrait PNGs under apps/web/public/team are allowed while non-png or nested paths are rejected", (t) => {
  const { run, cwd, put } = fixture(t);
  mkdirSync(join(cwd, "apps/web/public/team/nested"), { recursive: true });
  put("apps/web/public/team/simayi.png", "png-bytes");
  assert.equal(run("check").status, 0);

  put("apps/web/public/team/evil.js", "console.log(1)");
  assert.equal(run("check").status, 1);
  rmSync(join(cwd, "apps/web/public/team/evil.js"));

  put("apps/web/public/team/nested/simayi.png", "png-bytes");
  assert.equal(run("check").status, 1);
});
