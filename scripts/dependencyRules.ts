import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import {
  apiDomain,
  dependencyGraph,
  packageName,
  productionSource,
  workspaceNames,
  workspaceOf,
  workspaces,
  type Dependency,
  type Workspace,
} from "./dependencyGraph.ts";

export type DependencyViolation = {
  rule: "boundary-import" | "dependency-cycle" | "undeclared-dependency";
  path: string;
  message: string;
};

const allowedWorkspaces: Record<Workspace, readonly Workspace[]> = {
  shared: [],
  contracts: ["shared"],
  protocol: ["shared"],
  web: ["contracts", "shared"],
  api: ["contracts", "protocol", "shared"],
};

function workspaceViolation(from: Workspace, name: string) {
  if (!name.startsWith("@xyzw/")) return;
  const target = name.slice("@xyzw/".length);
  if (!allowedWorkspaces[from].some((workspace) => workspace === target))
    return `${from} 不允许依赖 ${name}`;
}

const lowerLayers: Record<string, readonly string[]> = {
  core: [],
  ports: ["core", "db"],
  db: ["core"],
  infrastructure: ["core"],
  config: ["core", "infrastructure"],
  http: ["core", "db", "ports"],
  plugins: ["core", "db", "http", "config", "ports", "infrastructure"],
  realtime: ["core", "db", "http", "config", "ports", "infrastructure"],
};

const isRoute = (path: string) => path.endsWith(".routes.ts");
const isHttp = /^(?:fastify(?:$|-)|@fastify\/)/;
const isStorage = /^(?:drizzle-orm|better-sqlite3)(?:\/|$)/;

// Route handlers are the HTTP adapters colocated in each feature. Domain
// services, scheduling, and the lower layers cannot load them, even for types.
function apiViolation(edge: Dependency) {
  const { from, specifier, target, kind } = edge;
  const domain = apiDomain(from);
  if (!domain) return;
  const to = target && apiDomain(target);
  const route = isRoute(from);
  const service = domain.startsWith("modules/") && !route;
  if (target === "apps/api/src/app.ts" || target === "apps/api/src/index.ts")
    return "下层禁止反向依赖应用装配入口";
  if (target && isRoute(target) && (!route || domain !== to))
    return "路由仅由应用入口或本域的路由注册，复用逻辑请抽取到服务或 HTTP 公共层";
  if (domain.startsWith("modules/") && to === "scheduler")
    return "业务模块通过 ports 使用调度能力，由 app.ts 注入实现";
  if ((domain === "scheduler" || service) &&
      (isHttp.test(specifier) || ["http", "plugins", "realtime"].includes(to ?? "")))
    return "调度和业务服务禁止依赖 HTTP、Fastify 插件或 WebSocket 实现";
  if (domain === "ports" && kind !== "type")
    return "ports 仅定义类型，使用 import type 或 export type";
  if (domain === "core" || domain === "ports") {
    if (isHttp.test(specifier) || isStorage.test(specifier) || isBuiltin(specifier) ||
        (specifier === "@xyzw/protocol" && kind !== "type"))
      return "核心类型和纯逻辑禁止加载平台、存储、HTTP 或游戏协议实现";
  }
  if (["config", "db", "infrastructure"].includes(domain) && isHttp.test(specifier))
    return "基础层禁止引入 Fastify";
  if (!to || domain === to) return;
  if (Object.hasOwn(lowerLayers, domain) && !lowerLayers[domain]!.includes(to))
    return `${domain} 禁止反向依赖 ${to}`;
}

function protocolViolation({ from, target }: Dependency) {
  if (!target) return;
  const dir = (path: string) => path.split("/")[3];
  if (dir(from) === "bon" && dir(target) !== "bon")
    return "BON 编解码层禁止依赖指令与传输层";
  if (dir(from) === "commands" && !["commands", "bon"].includes(dir(target) ?? ""))
    return "指令层禁止依赖网络传输";
}

function names(value: unknown) {
  return value && typeof value === "object" ? Object.keys(value) : [];
}

export function checkDependencies(root: string, sources: ReadonlyMap<string, string>) {
  const violations: DependencyViolation[] = [];
  function add(path: string, message: string, rule: DependencyViolation["rule"] = "boundary-import") {
    violations.push({ path, rule, message });
  }
  const manifests = new Map<Workspace, Set<string>>();
  for (const name of workspaceNames) {
    const path = workspaces[name] + "/package.json";
    if (!existsSync(join(root, path))) continue;
    const manifest: unknown = JSON.parse(readFileSync(join(root, path), "utf8"));
    if (!manifest || typeof manifest !== "object") throw new Error(`无效的 ${path}`);
    const declared = new Set([
      ...names("dependencies" in manifest && manifest.dependencies),
      ...names("optionalDependencies" in manifest && manifest.optionalDependencies),
      ...names("peerDependencies" in manifest && manifest.peerDependencies),
    ]);
    manifests.set(name, declared);
    for (const dep of [...declared, ...names("devDependencies" in manifest && manifest.devDependencies)]) {
      const message = workspaceViolation(name, dep);
      if (message) add(path, message);
    }
  }

  const graph = dependencyGraph(sources);
  for (const edge of graph.edges) {
    const { from, specifier, target } = edge;
    const source = workspaceOf(from);
    if (!source) continue;
    const dest = target && workspaceOf(target);
    const name = packageName(specifier);
    const boundary = workspaceViolation(source, name);
    if (boundary) {
      add(from, boundary + " (" + specifier + ")");
      continue;
    }
    if ((dest && dest !== source && specifier !== "@xyzw/" + dest) ||
        (name.startsWith("@xyzw/") && name !== specifier)) {
      add(from, "跨工作区请使用包的公开入口，禁止源码路径和内部子路径：" + specifier);
      continue;
    }
    if (!productionSource(from)) continue;
    if (target && !productionSource(target)) {
      add(from, "业务文件禁止引用测试或运维脚本：" + specifier);
      continue;
    }
    if (["web", "shared", "contracts"].includes(source) && isBuiltin(specifier)) {
      add(from, "浏览器可达的业务源码禁止引入 Node 内置模块：" + specifier);
      continue;
    }
    const declared = manifests.get(source);
    if (declared && (!target || name.startsWith("@xyzw/")) &&
        !isBuiltin(specifier) && !declared.has(name))
      add(from, `请在 ${workspaces[source]}/package.json 声明直接依赖 ${name}`, "undeclared-dependency");
    let message: string | undefined;
    if (source === "api") message = apiViolation(edge);
    if (source === "protocol" && dest === source) message = protocolViolation(edge);
    if (message) add(from, message + "：" + specifier);
  }

  // The web workspace has existing type-only back references. Report them,
  // but enforce its runtime graph and both graphs in server/shared code.
  for (const group of [
    ...graph.runtimeCycles.filter(([first]) => first && workspaceOf(first) === "web"),
    ...graph.allCycles.filter(([first]) => first && workspaceOf(first) !== "web"),
  ]) add(group[0]!, "循环引用涉及 " + group.join(", "), "dependency-cycle");
  for (const group of graph.apiDomainCycles)
    add("apps/api/src", "后端目录相互依赖 " + group.join(", "), "dependency-cycle");
  return violations;
}
