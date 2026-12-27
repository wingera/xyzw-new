<div align="center">
  <img src="apps/web/public/icon-192.png" alt="XYZW Logo" width="76" height="76" />
  <h1>XYZW 控制台（XYZW Web Workbench）</h1>
  <p>基于 React 19 + Fastify 5 + Drizzle ORM + Zod v4 构建的全栈 TypeScript 游戏工作台与自动化管理平台</p>

  <p>
    <img src="https://img.shields.io/badge/Version-3.0.0-2563EB?style=flat-square" alt="Version 3.0.0" />
    <img src="https://img.shields.io/badge/Node.js-24_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24" />
    <img src="https://img.shields.io/badge/TypeScript-5.9_Strict-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.9" />
    <img src="https://img.shields.io/badge/Monorepo-npm_Workspaces-CB3837?style=flat-square&logo=npm&logoColor=white" alt="npm Workspaces" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-DC2626?style=flat-square" alt="License: MITNC-1.0" /></a>
  </p>
</div>

---

## 简介

**XYZW 控制台** 是面向多角色管理、自动化任务编排与游戏战术协同设计的全栈 TypeScript Monorepo 项目。前后端通过 `@xyzw/contracts` 共享唯一的 Zod v4 数据契约，游戏二进制协议（BON / LZ4 / WebSocket）完整收口于服务端独立包 `@xyzw/protocol`，在保持前端轻量化与强类型约束的同时，默认提供全链路加密与零信任会话防护。

### 核心特性

- **加密角色凭证与 BIN 仓库**：集中托管多区服角色，支持微信扫码直连导入、外部授权接入、BIN 数据包上传与解析、拖拽排序及脱敏快照备份恢复，敏感凭证采用 AES-256-GCM 密文存储。
- **精细化任务配置与系统调度**：支持按角色配置 10 大业务分类的任务开关、多角色差异对比、批量同步与配置分享；后端基于 `node-cron` 提供防重入系统定时调度队列（支持管理后台集中编排与角色页内联查看/启用），并通过 WebSocket 实时推送执行日志。
- **游戏战术中心、竞技场与 H5 同源工作区**：聚合日常进度总览、战报拆解与月度分析、宝箱积分规划器、盐场态势与前排对比、云端阵容助手及独立竞技场工作台（榜单/目标挑选/偏好策略/战绩导出）；核对角色信息后可在工作台内直接启动同源 H5 游戏窗口（支持帧率控制与自动续期占用）。
- **H5 共享资源中心与 KTX2 纹理（默认关闭）**：内置面向公开静态图片的共享资源中心与 Basis/KTX2 纹理转码链路，提供离线清单核验、受控同步打包与管理后台三段式更新（检查版本 → 确认许可同步候选 → 核对发布），异常或未命中时自动降级回原路径。
- **默认安全基线与管理后台**：全站默认采用 Argon2 密码哈希、HttpOnly Cookie + CSRF 双重校验、敏感接口限流、TOTP 二次验证（MFA）与多端会话吊销；内置管理后台支持账号管理与安全随机临时密码重置、注册邀请码与按角色卡密激活开关、公告与维护模式、任务调度、共享资源及操作日志管理。

---

## 技术栈

### 前端应用 (`@xyzw/web`)

<p>
  <img src="https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-7-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite 7" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
  <img src="https://img.shields.io/badge/React_Router-v7-CA4245?style=flat-square&logo=reactrouter&logoColor=white" alt="React Router v7" />
  <img src="https://img.shields.io/badge/TanStack_Query-v5-FF4154?style=flat-square&logo=reactquery&logoColor=white" alt="TanStack Query v5" />
  <img src="https://img.shields.io/badge/Zustand-v5-443E38?style=flat-square" alt="Zustand v5" />
  <img src="https://img.shields.io/badge/Radix_UI-Primitives-161618?style=flat-square&logo=radixui&logoColor=white" alt="Radix UI" />
  <img src="https://img.shields.io/badge/Lucide-Icons-F56565?style=flat-square&logo=lucide&logoColor=white" alt="Lucide Icons" />
</p>

### 后端服务与数据层 (`@xyzw/api`)

<p>
  <img src="https://img.shields.io/badge/Node.js-24_LTS-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 24" />
  <img src="https://img.shields.io/badge/Fastify-5-000000?style=flat-square&logo=fastify&logoColor=white" alt="Fastify 5" />
  <img src="https://img.shields.io/badge/Drizzle_ORM-0.45-C5F74F?style=flat-square&logo=drizzle&logoColor=black" alt="Drizzle ORM" />
  <img src="https://img.shields.io/badge/SQLite-better--sqlite3-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite" />
  <img src="https://img.shields.io/badge/Zod-v4-3E67B1?style=flat-square&logo=zod&logoColor=white" alt="Zod v4" />
  <img src="https://img.shields.io/badge/OpenAPI-3.1_Swagger-85EA2D?style=flat-square&logo=swagger&logoColor=black" alt="OpenAPI 3.1" />
  <img src="https://img.shields.io/badge/Pino-Logger-687634?style=flat-square" alt="Pino" />
  <img src="https://img.shields.io/badge/Sharp-0.35-99CC00?style=flat-square&logo=sharp&logoColor=black" alt="Sharp" />
  <img src="https://img.shields.io/badge/node--cron-v4-D97706?style=flat-square" alt="node-cron" />
</p>

### 协议、安全与部署 (`@xyzw/protocol` · `@xyzw/contracts` · `deploy`)

<p>
  <img src="https://img.shields.io/badge/WebSocket-ws-0EA5E9?style=flat-square" alt="WebSocket" />
  <img src="https://img.shields.io/badge/Protocol-BON_%2B_LZ4-F59E0B?style=flat-square" alt="BON + LZ4" />
  <img src="https://img.shields.io/badge/Texture-KTX2_%2F_Basis_WASM-654FF0?style=flat-square&logo=webassembly&logoColor=white" alt="KTX2 / Basis WASM" />
  <img src="https://img.shields.io/badge/Auth-Argon2_%2B_TOTP_MFA-10B981?style=flat-square" alt="Argon2 + TOTP MFA" />
  <img src="https://img.shields.io/badge/Crypto-AES--256--GCM-0284C7?style=flat-square" alt="AES-256-GCM" />
  <img src="https://img.shields.io/badge/Proxy-Nginx-009639?style=flat-square&logo=nginx&logoColor=white" alt="Nginx" />
</p>

---

## 目录结构

```text
xyzw/
├── apps/
│   ├── web/                # @xyzw/web — React 19 + Vite + Tailwind CSS v4 前端工作台
│   └── api/                # @xyzw/api — Fastify 5 + Drizzle ORM + Zod v4 后端服务
├── packages/
│   ├── contracts/          # @xyzw/contracts — 前后端共享 Zod Schema、错误码与 WS 契约
│   ├── protocol/           # @xyzw/protocol — 服务端独立游戏协议包（BON / LZ4 / WS）
│   └── shared/             # @xyzw/shared — 跨端纯 TypeScript 工具与协议抽象接口
├── .github/                # CI 工作流、Dependabot、PR 自动指派/标签与中文 Issue/PR 模板
├── deploy/                 # 生产部署指南、Nginx 配置示例与内置 H5 客户端（含 Basis/KTX2 解码器）
└── scripts/                # 一键安装启动脚本（sh/bat）、结构校验、发布校验及共享资源离线/同步工具
```

---

## 安装方法

### 环境要求

- **Node.js**：`>= 24.0.0 < 25.0.0`（项目锁定的参考版本见 `.node-version`：`24.16.0`）
- **npm**：`>= 11`（本项目使用 npm Workspaces，请勿混用 `pnpm` 或 `yarn`）
- **编译环境**：后端依赖 `better-sqlite3`、`@node-rs/argon2`、`sharp` 等原生扩展，如本地无预编译产物，需具备基础 C/C++ 编译工具链

### 一键安装与启动（推荐）

仓库内置了跨平台的一体化安装与启动脚本（自动校验 Node 24、安装依赖、首次创建 `apps/api/.env` 并生成独立随机密钥、编译工作区并启动服务）。**无参数直接运行会进入 `0–5` 中文交互菜单**（直接回车默认执行 `2`：重新构建并重启生产后端 PM2）：

```bash
# macOS / Linux（无参数进入交互菜单）
./scripts/start.sh

# 也可带参数非交互执行：
./scripts/start.sh dev                  # 开发联调模式（同时启动前后端）
./scripts/start.sh prod                 # 生产模式前台启动后端
./scripts/start.sh --pm2 --rebuild      # 重新构建并由 PM2 重启后端
```

```bat
REM Windows（双击运行或命令行无参数执行，进入交互菜单）
scripts\start.bat

REM 也可带参数非交互执行：
scripts\start.bat dev
scripts\start.bat prod
```

> 可选参数：`--pm2` 使用 PM2 托管后端，`--rebuild` 强制重新构建，`--force-install` 强制重新安装依赖。

### 1. 克隆仓库并安装依赖

```bash
git clone https://github.com/wingera/xyzw-new.git
cd xyzw-new
npm ci
```

### 2. 编译工作区共享包

首次启动前需先编译 `@xyzw/shared`、`@xyzw/contracts`、`@xyzw/protocol` 等工作区包，直接执行全量构建即可：

```bash
npm run build
```

### 3. 配置后端环境变量

复制示例配置文件为 `apps/api/.env`：

```bash
cp apps/api/.env.example apps/api/.env
```

编辑 `apps/api/.env`，将示例中的 4 个密钥占位符替换为**互不相同的高熵随机值**（API 启动时会通过 Zod 严格校验，未替换占位值或密钥重复将直接中止启动）。可使用以下命令生成 32 字节随机十六进制密钥（运行 4 次分别填入）：

```bash
node -e 'console.log(require("node:crypto").randomBytes(32).toString("hex"))'
```

核心环境变量说明：

| 变量名 | 必填 | 说明 |
| --- | --- | --- |
| `HOST` / `PORT` | 否 | 监听地址与端口，默认 `127.0.0.1` / `3001` |
| `DB_PATH` | 否 | SQLite 数据库文件路径，默认 `./data/xyzw.sqlite`（启动时自动创建目录并执行 Drizzle 迁移） |
| `CORS_ORIGINS` | 是 | 允许跨域访问的前端 Origin 白名单（逗号分隔，生产环境强制 `https://`） |
| `JWT_ACCESS_SECRET` | 是 | 访问令牌签名密钥（至少 32 字符，不可复用） |
| `JWT_REFRESH_SECRET` | 是 | 刷新令牌签名密钥（至少 32 字符，不可复用） |
| `CSRF_SECRET` | 是 | CSRF 令牌签名密钥（至少 32 字符，不可复用） |
| `TOKEN_ENCRYPTION_KEY` | 是 | 角色凭证与 BIN 文件加密主密钥（64 位十六进制或 44 位 Base64，不可复用） |
| `WECHAT_DIRECT_SCAN` | 否 | 是否启用内置微信扫码直连导入，默认 `true` |
| `GAME_DIRECT_RENEWAL` | 否 | 是否在直连扫码模式下启用游戏会话自动续期，默认 `true` |
| `AUTHORIZED_GAME_ORIGIN` / `AUTHORIZED_GAME_KEY` | 否 | 外部受信任授权服务的 HTTPS 源站与鉴权密钥（成对配置，启用后替代内置直连） |
| `TASK_CRON_ENABLED` | 否 | 是否启用定时任务调度器（开发与测试默认 `true`，生产默认 `false`） |
| `GAME_WS_ENDPOINT` / `GAME_WS_ALLOWED_HOSTS` | 否 | 游戏服 WSS 连接地址及允许的主机白名单，移除后可禁用游戏直连 |
| `IMPORT_ALLOWED_HOSTS` | 否 | 远程角色 JSON 导入允许的受信任 HTTPS 域名白名单，留空默认关闭 |
| `SMTP_URL` / `SMTP_FROM` | 否 | 邮件重置密码所需的 SMTPS 连接与发件人地址（需成对配置） |
| `STUDY_ANSWERS_PATH` | 否 | 可选的每周咸鱼学堂题库 JSON 文件路径（默认不加载本地文件，`.env.example` 与 `initEnv` 默认指向 `./data/answer.json`；需自备该文件或在角色设置中开启「同版游戏题表」） |
| `H5_FEATURE_MANIFEST` | 否 | 可选的 H5 扩展功能清单文件路径 |
| `GAME_ASSETS_ROOT` | 否 | 可选的 H5 共享静态资源根目录（须位于 Web 根目录与数据库目录之外且不含符号链接） |
| `GAME_ASSETS_REMOTE_SYNC` | 否 | 是否允许管理员在后台触发固定官方源的受控资源同步，默认 `false`（需配合 `GAME_ASSETS_ROOT`） |
| `LOG_LEVEL` | 否 | Pino 日志级别（`silent` / `fatal` / `error` / `warn` / `info` / `debug` / `trace`），默认 `info` |

> 请勿提交或泄露 `apps/api/.env`、数据库文件与任何密钥原文。

### 4. 启动开发服务

在两个终端中分别启动后端与前端：

```bash
# 终端 1：启动后端 API（默认 http://127.0.0.1:3001）
npm run dev:api

# 终端 2：启动前端工作台（默认 http://localhost:5173，自动代理 /api 与 /ws）
npm run dev:web
```

联调阶段如需保留数据并临时关闭定时任务调度，可运行：

```bash
TASK_CRON_ENABLED=false npm run dev:api
```

---

## 使用说明

### 本地访问入口

- **前端工作台**：`http://localhost:5173`
- **系统健康检查**：`http://127.0.0.1:3001/api/v1/system/health`
- **OpenAPI 3.1 契约文档（仅非生产环境）**：`http://127.0.0.1:3001/api/v1/openapi.json`

### 工作台基本流程

1. **账号注册与安全加固**：访问 `/register` 注册账号并登录，在 `/workspace/account` 可开启 TOTP 二次验证（MFA）、查看安全日志或一键吊销其他设备会话。
2. **角色接入、快捷操作与 BIN 管理**（`/workspace/tokens`）：通过微信扫码直连导入或上传 BIN 文件关联角色，支持快捷查看状态、调整排序、导出/恢复脱敏配置备份，并可直接打开竞技场工作台及各项快捷操作弹窗。
3. **角色任务设置与定时调度**（`/workspace/settings/:roleId`）：针对单个或多个角色配置任务参数、内联查看或启用系统调度策略、对比差异并批量同步，支持导出分享码供其他角色快速导入；原 `/workspace/task-control` 路径已收敛并重定向至 `/workspace/tokens`。
4. **管理后台运维**（`/workspace/admin`）：管理员可通过页签切换「账号」「发码」「工单」「任务日志」「广播与联系」「共享资源」「任务调度」「维护与状态」等模块，支持生成 **20 位随机强临时密码**重置用户密码（同时吊销全部会话）、一键开关**注册邀请码**与**按角色卡密激活**、统一编排系统定时调度与 H5 共享资源同步/发布/回滚。
5. **游戏战术中心与 H5 窗口**（`/workspace/game`）：查看日常进度、战报拆解与 Canvas 导出、宝箱积分规划、阵容方案、盐场态势与前排对比；核对角色身份后，可直接在工作台内打开同源 H5 游戏窗口（支持帧率调节，切换工作台页面时保持运行与自动续期）。

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev:api` | 启动后端开发服务（支持文件热重载与自动加载 `.env`） |
| `npm run dev:web` | 启动前端 Vite 开发服务器（含内置 H5 开发入口与 API/WS 代理） |
| `npm run build` | 按依赖顺序编译全部共享包与前后端生产产物 |
| `npm run typecheck` | 全仓严格 TypeScript 类型检查 |
| `npm run test` | 运行根目录脚本测试、部署测试及各子工作区单元测试 |
| `npm run check:structure` | 校验目录边界、文件体量与反腐化工程约束 |
| `npm run release:check` | 发布前检查源码清单、H5 资源完整性及敏感凭据泄露风险 |
| `npm run release:source` | 将当前 `HEAD` 打包为纯净源码归档至 `deploy/build/` |
| `npm run clean` | 清理所有应用与子包的 `dist` 构建产物 |
| `npm -w @xyzw/api run db:generate` | 根据 Drizzle Schema 生成新的 SQL 迁移文件 |
| `npm -w @xyzw/api run db:migrate` | 手动执行数据库迁移（API 启动时也会自动应用） |
| `node --import tsx scripts/gameAssets.ts status <root>` | 查看 H5 共享资源中心状态、版本指针与当前修订号 |
| `node --import tsx scripts/gameAssetsSync.ts --root <root> --source <id> --release <id> --bundles <names>` | 离线受控同步打包，可附加 `--ktx2 etc1s`（详情见 `deploy/README.md`） |

### 生产部署

生产环境采用 **Node.js 24 + Nginx** 方案：

1. 在仓库根目录执行 `npm ci && npm run build && npm run test`。
2. 备份现有 SQLite 数据库，并通过进程管理器注入生产环境变量（`NODE_ENV=production`、HTTPS 域名 `CORS_ORIGINS`、持久化 `DB_PATH` 及独立密钥），以单实例运行 `npm -w @xyzw/api start`；生产环境如需后台定时任务，请显式设置 `TASK_CRON_ENABLED=true`（每周自动答题本地题库可配 `STUDY_ANSWERS_PATH=./data/answer.json`）。
3. 部署前端静态构建产物 `apps/web/dist/`（包含自动生成的 `game/` 目录），并在 HTTPS 站点中参考引入 [deploy/nginx/xyzw.conf](deploy/nginx/xyzw.conf)。

完整的上线检查、H5 内嵌策略、可选外部授权上游及共享资源中心配置请参阅 [deploy/README.md](deploy/README.md)。

---

## 许可证

本项目基于 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)（`LicenseRef-MITNC-1.0`，参见 [the-shop/mitnc](https://github.com/the-shop/mitnc)）发布。
