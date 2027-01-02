import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { dependencyGraph } from "./dependencyGraph.ts";
import { runStructureCheck } from "./structureCheck.ts";

function makeWorkspace(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "xyzw-structure-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const put = (rel: string, content: string) => {
    const full = join(root, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  };
  put("apps/web/src/main.tsx", "export const ok = true;\n");
  put("apps/api/src/index.ts", "export const ok = true;\n");
  put("packages/contracts/src/index.ts", "export const ok = true;\n");
  put("packages/shared/src/index.ts", "export const ok = true;\n");
  put("packages/protocol/src/index.ts", "export const ok = true;\n");
  put("docs/architecture.md", "# Architecture\n");
  put("docs/engineering-constraints.md", "# Constraints\n");
  return { root, put };
}

test("clean workspace passes structure check", (t) => {
  const { root } = makeWorkspace(t);
  const res = runStructureCheck(root, { lineCeilings: {}, dirCeilings: {} });
  assert.equal(res.ok, true);
  assert.equal(res.violations.length, 0);
  assert.equal(res.checkedFiles, 5);
});

test("rejects forbidden cross-package imports and business .js files", (t) => {
  const { root, put } = makeWorkspace(t);
  put(
    "apps/web/src/badImport.ts",
    'import { something } from "@xyzw/protocol";\nexport const x = something;\n'
  );
  put("apps/web/src/legacy.js", "export const bad = 1;\n");

  const res = runStructureCheck(root, { lineCeilings: {}, dirCeilings: {} });
  assert.equal(res.ok, false);
  assert.ok(res.violations.some((v) => v.rule === "boundary-import"));
  assert.ok(res.violations.some((v) => v.rule === "js-business-file"));
});

test("enforces new file line limits and legacy ratchet ceilings", (t) => {
  const { root, put } = makeWorkspace(t);
  put("apps/web/src/BigComponent.tsx", "export const a = 1;\n".repeat(605));
  put("apps/web/src/LegacyFile.tsx", "export const b = 1;\n".repeat(705));

  const res = runStructureCheck(root, {
    lineCeilings: { "apps/web/src/LegacyFile.tsx": 700 },
    dirCeilings: {},
  });
  assert.equal(res.ok, false);
  assert.equal(
    res.violations.filter((v) => v.rule === "file-line-limit").length,
    2
  );
});

test("rejects overcrowded flat directories, unapproved docs, and root drafts", (t) => {
  const { root, put } = makeWorkspace(t);
  for (let i = 0; i < 21; i += 1) {
    put(`apps/web/src/features/demo/file${i}.ts`, `export const n = ${i};\n`);
  }
  put("docs/random-draft.md", "# draft\n");
  put("findings.md", "# old draft\n");

  const res = runStructureCheck(root, { lineCeilings: {}, dirCeilings: {} });
  assert.equal(res.ok, false);
  assert.ok(res.violations.some((v) => v.rule === "dir-density"));
  assert.ok(res.violations.some((v) => v.rule === "unapproved-doc"));
  assert.ok(res.violations.some((v) => v.rule === "forbidden-root-file"));
});

test("rejects hardcoded Tailwind hex colors in workspace features while allowing canvas/public exceptions", (t) => {
  const { root, put } = makeWorkspace(t);
  put(
    "apps/web/src/features/game/BadCard.tsx",
    'export const BadCard = () => <div className="text-[#297756]" />;\n'
  );
  put(
    "apps/web/src/features/public/Landing.tsx",
    'export const Landing = () => <div className="bg-[#05070b]" />;\n'
  );
  put(
    "apps/web/src/features/game/components/SaltMapSnapshot.tsx",
    'export const PALETTE = ["#006EE6"];\n'
  );

  const res = runStructureCheck(root, { lineCeilings: {}, dirCeilings: {} });
  assert.equal(res.ok, false);
  const hexViolations = res.violations.filter(
    (v) => v.rule === "hardcoded-hex-color"
  );
  assert.equal(hexViolations.length, 1);
  assert.equal(hexViolations[0]?.path, "apps/web/src/features/game/BadCard.tsx");
});

test("resolves actual TypeScript syntax, package subpaths, import types and lazy references", (t) => {
  const { root, put } = makeWorkspace(t);
  put("apps/web/src/boundary.tsx", [
    '// import fake from "@xyzw/api";',
    'const label = "require(\'@xyzw/api\')";',
    'export { type Client } from "@xyzw/protocol/transport";',
    'type Token = import("@xyzw/api").Token;',
    'const lazy = () => import(/* split */ `@xyzw/protocol`);',
    'const server = require("../../api/src/app.js");',
    'import x = require("@xyzw/api");',
  ].join("\n"));
  const res = runStructureCheck(root);
  const imports = res.violations.filter((item) => item.rule === "boundary-import");
  assert.equal(imports.length, 5);
  assert.ok(imports.every((item) => item.path === "apps/web/src/boundary.tsx"));
});

test("workspace package manifests and imports obey the same one-way boundary", (t) => {
  const { root, put } = makeWorkspace(t);
  put("packages/shared/package.json", JSON.stringify({ dependencies: { "@xyzw/contracts": "*" } }));
  put("packages/shared/src/other.ts", 'import type { Payload } from "@xyzw/contracts";');
  put("packages/protocol/src/reader.ts", 'export * from "../../contracts/src/index.js";');
  put("apps/api/src/bad.ts", 'import "@xyzw/web";');
  put("apps/web/src/hidden.ts", 'import "@/../../api/src/index.ts";');
  put("apps/api/src/private.ts", 'import "../../../packages/shared/src/index.js";');
  put("packages/contracts/src/hidden.ts", 'import "@xyzw/shared/src/constants";');
  const errors = runStructureCheck(root).violations.filter((v) => v.rule === "boundary-import");
  assert.deepEqual(errors.map((v) => v.path).sort(), [
    "apps/api/src/bad.ts",
    "apps/api/src/private.ts",
    "apps/web/src/hidden.ts",
    "packages/contracts/src/hidden.ts",
    "packages/protocol/src/reader.ts",
    "packages/shared/package.json",
    "packages/shared/src/other.ts",
  ]);
});

test("production imports must be direct dependencies, including scoped packages and types", (t) => {
  const { root, put } = makeWorkspace(t);
  put("apps/api/package.json", JSON.stringify({
    dependencies: { "@xyzw/shared": "*", "drizzle-orm": "*", "@fastify/cors": "*" },
    devDependencies: { tsx: "*" },
  }));
  put("apps/api/src/index.ts", [
    'import "@xyzw/shared"; import "@fastify/cors";',
    'import "drizzle-orm/better-sqlite3"; import "node:os"; import "path";',
    'import "@xyzw/contracts"; import type { z } from "zod"; import "tsx";',
  ].join("\n"));
  put("apps/api/src/check.test.ts", 'import "tsx";');
  const errors = runStructureCheck(root).violations;
  assert.equal(errors.length, 3);
  assert.ok(errors.every((e) => e.rule === "undeclared-dependency"));
  for (const dep of ["@xyzw/contracts", "zod", "tsx"])
    assert.ok(errors.some((e) => e.message.endsWith(dep)));
});

test("prevents API dependency inversions with and without a file cycle", (t) => {
  const { root, put } = makeWorkspace(t);
  const invalid = new Map([
    ["core/clock.ts", 'import "../plugins/auth.js";'],
    ["core/storage.ts", 'import type { Table } from "drizzle-orm";'],
    ["core/ws.ts", 'import { createGameProtocolAdapter } from "@xyzw/protocol";'],
    ["ports/runtime.ts", 'import { value } from "../core/value.js";'],
    ["config/env.ts", 'import "../modules/wechat/direct.js";'],
    ["db/read.ts", 'import "../app.js";'],
    ["plugins/auth.ts", 'import "../modules/admin/accessCodes.js";'],
    ["scheduler/runner.ts", 'import type { FastifyInstance } from "fastify";'],
    ["scheduler/send.ts", 'import "../modules/game/game.routes.js";'],
    ["modules/roles/profile.ts", 'import "../../http/identity.js";'],
    ["modules/roles/roles.routes.ts", 'import "../auth/auth.routes.js";'],
    ["modules/game/game.routes.ts", 'import type { Scheduler } from "../../scheduler/tasks.js";'],
    ["modules/game/service.ts", 'import "./game.routes.js";'],
    ["modules/game/stub.ts", 'import "../../test/client.js";'],
  ]);
  for (const [file, content] of invalid) put("apps/api/src/" + file, content);
  const errors = runStructureCheck(root).violations;
  for (const file of invalid.keys())
    assert.ok(errors.some((e) => e.rule === "boundary-import" && e.path === "apps/api/src/" + file), file);
});

test("permits app composition, local route groups, typed ports and the protocol adapter", (t) => {
  const { root, put } = makeWorkspace(t);
  put("apps/api/src/app.ts", 'import "./modules/game/game.routes.js"; import "./scheduler/tasks.js";');
  put("apps/api/src/modules/game/game.routes.ts", 'import "./arena/arena.routes.js"; import type { Game } from "../../ports/game.js";');
  put("apps/api/src/modules/game/arena/arena.routes.ts", 'import "fastify";');
  put("apps/api/src/ports/game.ts", 'export type { Role } from "../db/schema/roles.js";');
  put("apps/api/src/scheduler/tasks.ts", 'import "../modules/game/action.js";');
  put("apps/api/src/modules/game/action.ts", 'import type { Send } from "../../core/commands.js";');
  put("apps/api/src/core/commands.ts", 'import type { CommandName } from "@xyzw/protocol";');
  put("packages/protocol/src/transport/client.ts", 'import "../bon/reader.js"; import "../commands/list.js";');
  put("packages/protocol/src/commands/list.ts", 'import "@xyzw/shared";');
  assert.deepEqual(runStructureCheck(root).violations, []);
});

test("detects server cycles through .js source resolution and domain cycles across unrelated files", (t) => {
  const { root, put } = makeWorkspace(t);
  put("apps/api/src/modules/a/first.ts", 'export type { B } from "./second.js";');
  put("apps/api/src/modules/a/second.ts", 'import type { A } from "./first.js";');
  put("apps/api/src/modules/a/service.ts", 'import "../b/view.js";');
  put("apps/api/src/modules/b/service.ts", 'import "../a/view.js";');
  put("apps/api/src/modules/b/view.ts", "export const ok = 1;");
  put("apps/api/src/modules/a/view.ts", "export const ok = 1;");
  const errors = runStructureCheck(root).violations.filter((v) => v.rule === "dependency-cycle");
  assert.equal(errors.length, 2);
  assert.ok(errors.some((v) => v.message.includes("second.ts")));
  assert.ok(errors.some((v) => v.message.includes("modules/a, modules/b")));
});

test("web type-only and lazy runtime cycles through @/ are both blocked", (t) => {
  const { root, put } = makeWorkspace(t);
  put("apps/web/src/a.ts", 'import type { B } from "@/b";');
  put("apps/web/src/b/index.tsx", 'export * from "../a";');
  const typeErrors = runStructureCheck(root).violations;
  assert.equal(typeErrors.length, 1);
  assert.equal(typeErrors[0]?.rule, "dependency-cycle");
  assert.match(typeErrors[0]!.message, /b\/index\.tsx/);
  put("apps/web/src/a.ts", 'export const load = () => import("@/b");');
  const errors = runStructureCheck(root).violations;
  assert.equal(errors.length, 1);
  assert.equal(errors[0]?.rule, "dependency-cycle");
  assert.match(errors[0]!.message, /b\/index\.tsx/);
});

test("BON codecs and commands do not reach into higher protocol layers", (t) => {
  const { root, put } = makeWorkspace(t);
  put("packages/protocol/src/bon/codec.ts", 'import "../commands/registry.js";');
  put("packages/protocol/src/commands/registry.ts", 'import "../transport/client.js";');
  const errors = runStructureCheck(root).violations;
  assert.equal(errors.length, 2);
  assert.ok(errors.every((e) => e.rule === "boundary-import"));
});

test("browser-reachable runtime code stays free of Node built-ins", (t) => {
  const { root, put } = makeWorkspace(t);
  put("packages/contracts/src/client.ts", 'import { join } from "node:path";');
  put("packages/shared/src/client.ts", 'import { createHash } from "crypto";');
  put("apps/web/src/lib/test.test.ts", 'import test from "node:test";');
  const errors = runStructureCheck(root).violations;
  assert.equal(errors.length, 2);
  assert.ok(errors.every((e) => e.rule === "boundary-import"));
});

test("report separates type-only syntax, emitted imports and lazy edges, including self loops", () => {
  const graph = dependencyGraph(new Map([
    ["apps/api/src/a.ts", [
      'import type { B } from "./b.js";',
      'export type * from "./b.js";',
      'type Query = typeof import("./b.js");',
      'import type Ref = require("./b.js");',
      'import { type RuntimeBinding } from "./b.js";',
      'const load = () => import("./b.js");',
      'const self = require("./a.js");',
    ].join("\n")],
    ["apps/api/src/b.ts", "export type B = string;"],
    ["apps/api/src/a.test.ts", 'import "./a.js";'],
    ["apps/api/src/test/client.ts", "export const stub = 1;"],
    ["apps/api/src/stub.d.ts", "declare const stub: true;"],
  ]));
  assert.deepEqual(graph.files, ["apps/api/src/a.ts", "apps/api/src/b.ts"]);
  const kinds = graph.edges.filter((e) => e.from === "apps/api/src/a.ts").map((e) => e.kind);
  assert.deepEqual(kinds.sort(), ["dynamic", "runtime", "runtime", "type", "type", "type", "type"]);
  assert.deepEqual(graph.runtimeCycles, [["apps/api/src/a.ts"]]);
  assert.deepEqual(graph.allCycles, graph.runtimeCycles);
});
