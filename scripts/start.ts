import { spawn, spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import { checkNpm, prepareWorkspace } from "./startWorkspace.ts";

const usage = `用法：scripts/start.sh [dev|prod|install] [--pm2] [--rebuild] [--force-install]
      scripts/start.sh --pm2 --skip-build
Windows 使用 scripts\\start.bat，参数相同。无参数进入菜单。
  dev              启动开发 API 和前端
  prod             前台运行生产 API（需配置 HTTPS 来源）
  install          仅安装、初始化配置和构建
  --pm2            用 PM2 托管生产 API
  --rebuild        强制重新构建
  --force-install  重新安装依赖并构建
  --skip-build     仅通过 PM2 重启已有服务`;

const choices = new Map([
  ["0", []],
  ["1", ["dev"]],
  ["2", ["--pm2", "--rebuild"]],
  ["3", ["--pm2", "--force-install"]],
  ["4", ["--pm2", "--skip-build"]],
  ["5", ["prod"]],
  ["6", ["install"]],
]);

async function menu() {
  console.log(`XYZW · 安装与启动
  1) 开发联调（前后端）
  2) 重新构建并启动或重启生产 API（PM2）
  3) 重装依赖、重新构建并启动或重启生产 API（PM2）
  4) 仅重启已有生产 API（PM2）
  5) 前台启动生产 API
  6) 仅安装和构建（不启动服务）
  0) 退出`);
  process.stdout.write("请选择 [0-6]，回车默认 2：");
  const input = createInterface({ input: process.stdin });
  for await (const line of input) {
    const args = choices.get(line.trim() || "2");
    if (!args) throw new Error("选项无效，请输入 0–6。");
    return args;
  }
  return []; // 输入流关闭时不可触发默认重启
}

export function parseOptions(args: string[]) {
  const flags = new Set(args.map((s) => s.toLowerCase()));
  const modes = ["dev", "prod", "install"].filter((name) => flags.has(name));
  const pm2 = flags.has("--pm2");
  const mode = modes[0] ?? (pm2 ? "prod" : "dev");
  const rebuild = flags.has("--rebuild");
  const forceInstall = flags.has("--force-install");
  const skipBuild = flags.has("--skip-build");
  const known = [
    ...modes,
    "--pm2",
    "--rebuild",
    "--force-install",
    "--skip-build",
  ];
  if (
    [...flags].some((s) => !known.includes(s)) ||
    modes.length > 1 ||
    (pm2 && mode !== "prod") ||
    (skipBuild && (!pm2 || rebuild || forceInstall))
  )
    throw new Error("参数无效或冲突。\n" + usage);
  return { mode, pm2, rebuild, forceInstall, skipBuild };
}

const api = "apps/api";
const appName = "xyzw-new-api";

// PM2 的进程清单可能含有私有配置，始终捕获输出，只检查同名进程及工作目录。
function existingService() {
  const result = spawnSync("pm2 --silent jlist", {
    shell: true,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error("无法访问 PM2，请检查服务或执行 npm install -g pm2。");
  try {
    const list: unknown = JSON.parse(result.stdout);
    if (Array.isArray(list)) {
      const matches = list.filter((p) => p?.name === appName);
      if (!matches.length) return false;
      if (
        matches.length === 1 &&
        realpathSync(matches[0].pm2_env.pm_cwd) === realpathSync(api)
      )
        return true;
    }
  } catch {
    // 不透出 JSON 解析错误中的环境片段。
  }
  throw new Error("无法确认 PM2 中的单实例属于本项目，请检查进程及工作目录。");
}

async function startPm2(restart: boolean, host: string, port: number) {
  const health = `http://${host.includes(":") ? "[" + host + "]" : host}:${port}/api/v1/system/health`;
  const { createSuccessSchema, SystemHealthSchema } = await import(
    "@xyzw/contracts"
  );
  const schema = createSuccessSchema(SystemHealthSchema);
  if (!restart) {
    // 避免把同端口上另一个实例的健康响应当作新服务启动成功。
    await new Promise<void>((done, reject) => {
      const probe = createServer();
      probe.once("error", () =>
        reject(new Error("API 地址不可用，请检查 HOST 和端口占用。")),
      );
      probe.listen(port, host, () => probe.close(() => done()));
    });
  }
  // API 以 import.meta.main 判断入口。PM2 默认的 JS 包装器会使该判断为 false。
  const command = restart
    ? "pm2 restart xyzw-new-api --update-env"
    : "pm2 start node --interpreter none --name xyzw-new-api -- --env-file=.env dist/index.js";
  const result = spawnSync(command, {
    shell: true,
    cwd: api,
    stdio: "inherit",
    env: { ...process.env, NODE_ENV: "production" },
  });
  if (result.status !== 0) throw new Error("PM2 启动或重启失败。");

  for (let attempt = 0; attempt < 30; attempt++) {
    await delay(500);
    const response = await fetch(health, {
      signal: AbortSignal.timeout(1000),
      redirect: "error",
    }).catch(() => undefined);
    if (!response?.ok) continue;
    const parsed = schema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!parsed.success || parsed.data.data.status !== "ok") continue;
    if (spawnSync("pm2 save", { shell: true, stdio: "inherit" }).status !== 0)
      throw new Error("API 已健康运行，但 PM2 保存失败。");
    console.log("PM2 服务已就绪，健康检查通过：" + health);
    return;
  }
  throw new Error(
    "API 健康检查未通过，未执行 pm2 save，请检查 xyzw-new-api 日志。",
  );
}

async function foreground(dev: boolean) {
  const windows = process.platform === "win32";
  const options = { stdio: "inherit", detached: !windows } as const;
  const children = dev
    ? ["npm run dev:api", "npm run dev:web"].map((command) =>
        spawn(command, { ...options, shell: true }),
      )
    : [
        spawn(process.execPath, ["--env-file=.env", "dist/index.js"], {
          ...options,
          cwd: api,
          env: { ...process.env, NODE_ENV: "production" },
        }),
      ];
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    for (const child of children) {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null)
        continue;
      if (windows)
        spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          stdio: "ignore",
        });
      else {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          /* 已结束 */
        }
      }
    }
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await Promise.all(
    children.map(
      (child) =>
        new Promise<void>((done) => {
          child.once("error", () => {
            process.exitCode = 1;
            stop();
            done();
          });
          child.once("exit", (code) => {
            if (!stopping) process.exitCode = code ?? 1;
            stop();
            done();
          });
        }),
    ),
  );
}

async function main() {
  process.chdir(resolve(import.meta.dirname, ".."));
  const args = process.argv.length > 2 ? process.argv.slice(2) : await menu();
  if (!args.length) return;
  if (args.includes("--help") || args.includes("-h")) return console.log(usage);
  const options = parseOptions(args);
  checkNpm();
  const restart = options.pm2 && existingService();
  if (options.skipBuild && !restart)
    throw new Error("未找到已有 PM2 服务，请先用 --pm2 启动。");
  prepareWorkspace(options);
  if (options.mode === "install")
    return console.log("安装和构建完成，未启动服务。");
  if (options.mode === "dev") {
    console.log("启动前后端开发服务，按 Ctrl+C 同时停止。");
    return foreground(true);
  }

  const { readEnv } = await import("../apps/api/src/config/env.ts");
  const config = {
    ...parseEnv(readFileSync("apps/api/.env", "utf8")),
    ...process.env,
  };
  const { HOST, PORT } = readEnv({ ...config, NODE_ENV: "production" });
  const host = HOST === "0.0.0.0" ? "127.0.0.1" : HOST === "::" ? "::1" : HOST;
  console.log("生产 API 端口：" + PORT);
  console.log("前端产物位于 apps/web/dist，需单独发布到静态站点。");
  if (options.pm2) return startPm2(restart, host, PORT);
  return foreground(false);
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "启动失败";
    console.error("[错误] " + message);
    if (message.startsWith("配置无效"))
      console.error(
        "请检查 apps/api/.env，生产模式要求 CORS_ORIGINS 全部为 HTTPS 来源，DB_PATH 使用持久化路径。",
      );
    process.exitCode = 1;
  });
}
