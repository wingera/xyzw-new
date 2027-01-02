import { globSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/sync";
import * as ts from "typescript/ast";

export const workspaces = {
  web: "apps/web",
  api: "apps/api",
  contracts: "packages/contracts",
  protocol: "packages/protocol",
  shared: "packages/shared",
} as const;
export type Workspace = keyof typeof workspaces;
export const workspaceNames = Object.keys(workspaces) as Workspace[];

export function workspaceOf(path: string) {
  return workspaceNames.find((name) => path.startsWith(workspaces[name] + "/"));
}

export function productionSource(path: string) {
  return !/\.(?:test\.tsx?|d\.ts)$|\/src\/(?:test|scripts)\//.test(path);
}

export interface Dependency {
  from: string;
  specifier: string;
  kind: "runtime" | "dynamic" | "type";
  // Keep the normalized destination for diagnostics even when it doesn't exist.
  target?: string;
}

function importKind(node: ts.Node): Dependency["kind"] {
  const parent = node.parent;
  if (ts.isCallExpression(parent)) return "dynamic";
  // With verbatimModuleSyntax, "import { type T }" can still emit "import {}".
  if (
    (ts.isImportDeclaration(parent) && parent.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword) ||
    (ts.isExportDeclaration(parent) && parent.isTypeOnly) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
    (ts.isExternalModuleReference(parent) &&
      ts.isImportEqualsDeclaration(parent.parent) && parent.parent.isTypeOnly)
  ) return "type";
  return "runtime";
}

function resolveTarget(from: string, spec: string, files: ReadonlySet<string>) {
  const path = spec.replaceAll("\\", "/").split(/[?#]/, 1)[0]!;
  if (path.startsWith("@xyzw/")) {
    const name = workspaceNames.find((key) => key === path.split("/")[1]);
    return name && workspaces[name] + "/src/index.ts";
  }
  let base: string;
  if (path.startsWith(".")) base = posix.join(posix.dirname(from), path);
  else if (path.startsWith("@/") && workspaceOf(from) === "web")
    base = posix.join("apps/web/src", path.slice(2));
  else if (/^\/?(?:apps|packages)\//.test(path))
    base = posix.normalize(path.replace(/^\//, ""));
  else return;
  const stem = base.replace(/\.jsx?$/, "");
  return [
    base, stem + ".ts", stem + ".tsx", stem + "/index.ts", stem + "/index.tsx",
  ].find((candidate) => files.has(candidate)) ?? base.replace(/\.jsx?$/, ".ts");
}

function readImports(sources: ReadonlyMap<string, string>) {
  const files = new Set(sources.keys());
  const edges: Dependency[] = [];
  const api = new API();
  try {
    for (const [from, text] of sources) {
      const lease = api.createSourceFile(from, text);
      try {
        const file = lease.sourceFile;
        function add(specifier: string, kind: Dependency["kind"]) {
          edges.push({ from, specifier, kind, target: resolveTarget(from, specifier, files) });
        }
        for (const node of file.imports) {
          if (ts.isStringLiteralLikeNode(node)) add(node.text, importKind(node));
        }
        // TypeScript excludes ordinary require() calls in TS from file.imports.
        if (/\brequire\b/.test(text)) {
          function visit(node: ts.Node): void {
            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
                node.expression.text === "require") {
              const arg = node.arguments[0];
              if (arg && ts.isStringLiteralLikeNode(arg)) add(arg.text, "runtime");
            }
            node.forEachChild(visit);
          }
          visit(file);
        }
      } finally {
        lease.dispose();
      }
    }
  } finally {
    api.close();
  }
  return edges;
}

// Tarjan's algorithm returns one group per strongly connected component.
// Its sorted members describe the group, not an invented path through it.
function cycles(graph: ReadonlyMap<string, Set<string>>) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  const groups: string[][] = [];
  function visit(node: string) {
    const id = index.size;
    index.set(node, id);
    low.set(node, id);
    stack.push(node);
    active.add(node);
    for (const next of graph.get(node) ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(node, Math.min(low.get(node)!, low.get(next)!));
      } else if (active.has(next)) {
        low.set(node, Math.min(low.get(node)!, index.get(next)!));
      }
    }
    if (low.get(node) !== id) return;
    const group = [];
    let member: string;
    do {
      member = stack.pop()!;
      group.push(member);
      active.delete(member);
    } while (member !== node);
    if (group.length > 1 || graph.get(node)?.has(node)) groups.push(group.sort());
  }
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return groups.sort((a, b) => a[0]!.localeCompare(b[0]!));
}

export function apiDomain(file: string) {
  const match = /^apps\/api\/src\/((?:modules\/[^/]+)|[^/]+)\//.exec(file);
  return match?.[1];
}

export function dependencyGraph(sources: ReadonlyMap<string, string>) {
  const files = [...sources.keys()].filter(productionSource).sort();
  const edges = readImports(sources);
  const live = new Set(files);
  const graph = new Map<string, Set<string>>();
  const runtime = new Map<string, Set<string>>();
  const domains = new Map<string, Set<string>>();
  function link(map: Map<string, Set<string>>, a: string, b: string) {
    if (!map.has(a)) map.set(a, new Set());
    map.get(a)!.add(b);
  }
  for (const { from, target, kind } of edges) {
    if (!target || !live.has(from) || !live.has(target)) continue;
    link(graph, from, target);
    if (kind !== "type") link(runtime, from, target);
    const a = apiDomain(from), b = apiDomain(target);
    if (a && b && a !== b) link(domains, a, b);
  }
  return {
    files, edges,
    runtimeCycles: cycles(runtime),
    allCycles: cycles(graph),
    apiDomainCycles: cycles(domains),
    apiDependencies: Object.fromEntries(
      [...domains].sort(([a], [b]) => a.localeCompare(b)).map(([a, deps]) => [a, [...deps].sort()]),
    ),
  };
}
export type DependencyGraph = ReturnType<typeof dependencyGraph>;

function report(root: string) {
  const sources = new Map<string, string>();
  for (const pattern of ["apps/*/src/**/*.ts", "apps/*/src/**/*.tsx", "packages/*/src/**/*.ts", "packages/*/src/**/*.tsx"]) {
    for (const path of globSync(pattern, { cwd: root })) {
      const file = path.replaceAll("\\", "/");
      if (productionSource(file)) sources.set(file, readFileSync(join(root, path), "utf8"));
    }
  }
  const graph = dependencyGraph(sources);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(graph, null, 2));
    return;
  }
  console.log(`业务源码 ${graph.files.length} 个文件，排除测试、声明和运维脚本`);
  console.log("直接导入（引用方 → 被引用方，含类型）");
  for (const name of workspaceNames) {
    const used = new Set<string>();
    const vendors = new Set<string>();
    for (const edge of graph.edges) {
      if (workspaceOf(edge.from) !== name) continue;
      const to = edge.target && workspaceOf(edge.target);
      if (to && to !== name) used.add(to);
      if (!edge.target && !edge.specifier.startsWith("node:"))
        vendors.add(packageName(edge.specifier));
    }
    const size = graph.files.filter((path) => workspaceOf(path) === name).length;
    console.log(`  ${name} (${size}) → ${[...used].sort().join(", ") || "无内部依赖"}`);
    if (vendors.size) console.log("    第三方  " + [...vendors].sort().join(", "));
  }
  console.log("API 目录间直接引用（含类型）");
  for (const [name, targets] of Object.entries(graph.apiDependencies))
    console.log(`  ${name} → ${targets.join(", ")}`);
  for (const [label, groups] of [
    ["运行时文件", graph.runtimeCycles],
    ["含类型的文件", graph.allCycles],
    ["API 目录", graph.apiDomainCycles],
  ] as const) {
    console.log(`${label}循环依赖组 ${groups.length}`);
    for (const group of groups) console.log("  " + group.join(", "));
  }
}

export function packageName(spec: string) {
  return spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  report(fileURLToPath(new URL("..", import.meta.url)));
}
