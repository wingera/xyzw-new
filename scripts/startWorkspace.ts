// 安装前只能依赖 Node 内置模块。所有路径相对于项目根目录。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  globSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

const installStamp = "node_modules/.xyzw-install.sha256";
const buildStamp = "node_modules/.xyzw-build.sha256";
const apiOutputs = [
  "packages/shared/dist/index.js",
  "packages/contracts/dist/index.js",
  "packages/protocol/dist/index.js",
  "apps/api/dist/index.js",
  "apps/api/dist/config/env.js",
];
const outputs = [
  ...apiOutputs,
  "apps/web/dist/index.html",
  "apps/web/dist/game/index.html",
  "apps/web/dist/game/bundle-worker.js",
];

function fingerprint(files: string[], seed: string) {
  const hash = createHash("sha256").update(seed);
  for (const file of files.sort()) {
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return hash.digest("hex");
}

function matches(file: string, expected: string) {
  return existsSync(file) && readFileSync(file, "utf8") === expected;
}

function buildKey(dependencies: string) {
  const files = globSync(
    [
      "tsconfig.base.json",
      "{apps,packages}/*/tsconfig.json",
      "{apps,packages}/*/src/**/*.{ts,tsx,css}",
      "apps/web/public/**/*",
      "apps/web/index.html",
      "apps/web/vite.config.ts",
      "deploy/h5Dev.{html,ts}",
      "deploy/h5Assets.json",
      "deploy/h5-client/**/*",
    ],
    { withFileTypes: true },
  );
  return fingerprint(
    files.filter((f) => f.isFile()).map((f) => f.parentPath + "/" + f.name),
    dependencies,
  );
}

function missingOutput(required = outputs) {
  return required.find((file) => {
    const stat = statSync(file, { throwIfNoEntry: false });
    return !stat?.isFile() || !stat.size;
  });
}

// 仅传固定命令给 shell，兼容 Windows 的 npm.cmd，不拼接路径或用户参数。
function npm(command: "npm ci --include=dev" | "npm run build") {
  if (spawnSync(command, { shell: true, stdio: "inherit" }).status !== 0)
    throw new Error(command + " 失败，已停止启动。");
}

export function checkNpm() {
  const result = spawnSync("npm --version", { shell: true, encoding: "utf8" });
  const version = result.stdout?.trim();
  if (
    result.status !== 0 ||
    !/^\d+\./.test(version) ||
    parseInt(version, 10) < 11
  )
    throw new Error("需要 npm 11 或更高版本，请检查 Node.js 安装及 PATH。");
  console.log(`[1/4] Node ${process.version} · npm ${version}`);
}

export function prepareWorkspace(options: {
  forceInstall: boolean;
  rebuild: boolean;
  skipBuild: boolean;
}) {
  if (options.skipBuild) {
    const missing = missingOutput(apiOutputs);
    if (
      missing ||
      !existsSync("apps/api/.env") ||
      spawnSync("npm ls --depth=0 --omit=dev", { shell: true, stdio: "ignore" })
        .status !== 0
    )
      throw new Error(
        `缺少 ${missing ?? "依赖或 apps/api/.env"}，请先执行 install。`,
      );
    console.log("仅重启，跳过安装、配置生成和构建。");
    return;
  }

  if (!existsSync("package-lock.json"))
    throw new Error("缺少 package-lock.json，请检查源码是否完整。");
  const dependencies = fingerprint(
    [
      "package.json",
      "package-lock.json",
      ...globSync("{apps,packages}/*/package.json"),
    ],
    [process.platform, process.arch, process.versions.modules].join("/"),
  );
  const reinstall =
    options.forceInstall ||
    !matches(installStamp, dependencies) ||
    spawnSync("npm ls --depth=0 --include=dev", {
      shell: true,
      stdio: "ignore",
    }).status !== 0;
  if (reinstall) {
    console.log("[2/4] 按锁文件安装依赖（含构建工具）");
    rmSync(installStamp, { force: true });
    npm("npm ci --include=dev");
    writeFileSync(installStamp, dependencies);
  } else {
    console.log("[2/4] 依赖检查通过，跳过安装。");
  }

  if (!existsSync("apps/api/.env")) {
    if (
      spawnSync(process.execPath, ["scripts/initEnv.ts"], { stdio: "inherit" })
        .status !== 0
    )
      throw new Error("无法初始化 apps/api/.env。");
    console.log(
      "[3/4] 已生成 apps/api/.env 及独立随机密钥，默认用于本地开发。",
    );
  } else {
    console.log("[3/4] 保留已有 apps/api/.env。");
  }

  const key = buildKey(dependencies);
  if (
    !reinstall &&
    !options.rebuild &&
    matches(buildStamp, key) &&
    !missingOutput()
  ) {
    console.log("[4/4] 构建输入未变，复用已有产物。");
    return;
  }
  console.log("[4/4] 正在构建工作区…");
  rmSync(buildStamp, { force: true });
  npm("npm run build");
  const missing = missingOutput();
  if (missing) throw new Error("构建产物不完整，缺少 " + missing);
  writeFileSync(buildStamp, key);
}
