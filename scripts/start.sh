#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# XYZW 一键安装与启动脚本（macOS / Linux）
# 用法：
#   ./scripts/start.sh          # 默认开发联调：自动安装依赖 + 构建 + 初始化 .env + 启动前后端
#   ./scripts/start.sh prod     # 生产模式：自动安装 + 构建 + 初始化 .env + 启动编译后 API
#   ./scripts/start.sh --pm2    # 生产模式并通过 PM2 托管后端（进程名 xyzw-new-api）
#   ./scripts/start.sh --rebuild # 强制重新构建后再启动
# ==============================================================================

MODE="dev"
USE_PM2=0
FORCE_REBUILD=0
FORCE_INSTALL=0
SKIP_BUILD=0

if [ "$#" -eq 0 ]; then
  echo "=========================================="
  echo "  XYZW 控制台 · 请选择操作"
  echo "=========================================="
  echo "  1) 一键安装并启动（开发模式：前后端联调）"
  echo "  2) 重新构建并重启生产后端（PM2 · 推荐日常更新）"
  echo "  3) 重装依赖 + 重新构建 + 重启生产后端（PM2）"
  echo "  4) 仅重启生产后端（跳过构建，PM2）"
  echo "  5) 生产模式前台启动（不使用 PM2）"
  echo "  0) 退出"
  echo "=========================================="
  read -r -p "请输入选项编号 [0-5] (默认 2): " CHOICE
  CHOICE="${CHOICE:-2}"
  case "$CHOICE" in
    1) MODE="dev" ;;
    2) MODE="prod"; USE_PM2=1; FORCE_REBUILD=1 ;;
    3) MODE="prod"; USE_PM2=1; FORCE_INSTALL=1; FORCE_REBUILD=1 ;;
    4) MODE="prod"; USE_PM2=1; SKIP_BUILD=1 ;;
    5) MODE="prod"; USE_PM2=0 ;;
    0) echo "已取消。"; exit 0 ;;
    *)
      echo "[错误] 无效选项: $CHOICE"
      exit 1
      ;;
  esac
fi

for arg in "$@"; do
  case "$arg" in
    dev) MODE="dev" ;;
    prod) MODE="prod" ;;
    --pm2) MODE="prod"; USE_PM2=1 ;;
    --rebuild) FORCE_REBUILD=1 ;;
    --force-install) FORCE_INSTALL=1 ;;
    -h|--help)
      echo "用法: ./scripts/start.sh [dev|prod] [--pm2] [--rebuild] [--force-install]"
      echo "      不带参数直接运行将进入交互菜单。"
      exit 0
      ;;
    *)
      echo "[错误] 未知参数: $arg"
      echo "用法: ./scripts/start.sh [dev|prod] [--pm2] [--rebuild] [--force-install]"
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

echo "=========================================="
echo "  XYZW 控制台 · 一键安装与启动"
echo "  模式: $MODE"
echo "=========================================="

# 1. 检查 Node.js 与 npm
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 24 LTS (>=24 <25)。"
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 24 ] || [ "$NODE_MAJOR" -ge 25 ]; then
  echo "[错误] 当前 Node.js 版本为 $(node -v)，本项目要求 Node.js 24 (>=24 <25)。"
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "[错误] 未检测到 npm，请确保 Node.js 安装完整。"
  exit 1
fi
echo "[1/4] 环境检查通过: Node $(node -v), npm $(npm -v)"

# 2. 安装依赖
if [ "$FORCE_INSTALL" -eq 1 ] || [ ! -d "$ROOT_DIR/node_modules" ]; then
  echo "[2/4] 正在安装依赖（npm ci）..."
  npm ci || npm install
else
  echo "[2/4] 已检测到 node_modules，跳过安装（如需重装请加 --force-install）"
fi

# 3. 初始化 apps/api/.env（若不存在则复制示例并自动生成高熵随机密钥，不打印密钥明文）
ENV_FILE="$ROOT_DIR/apps/api/.env"
if [ ! -f "$ENV_FILE" ]; then
  echo "[3/4] 首次运行，正在创建 apps/api/.env 并生成独立随机密钥..."
  node scripts/initEnv.ts
  echo "      已生成 apps/api/.env（权限 600，密钥已随机化）"
else
  echo "[3/4] 已检测到 apps/api/.env，保持现有配置不变"
fi

# 4. 构建工作区
NEED_BUILD="$FORCE_REBUILD"
if [ "$SKIP_BUILD" -eq 0 ]; then
  if [ ! -f "$ROOT_DIR/apps/api/dist/index.js" ] || [ ! -f "$ROOT_DIR/apps/web/dist/index.html" ]; then
    NEED_BUILD=1
  fi
fi
if [ "$NEED_BUILD" -eq 1 ]; then
  echo "[4/4] 正在构建工作区（npm run build）..."
  npm run build
else
  echo "[4/4] 跳过构建（如需重编请选择重构选项或加 --rebuild）"
fi

echo ""
if [ "$MODE" = "prod" ]; then
  if [ "$USE_PM2" -eq 1 ]; then
    if ! command -v pm2 >/dev/null 2>&1; then
      echo "[错误] 未检测到 pm2，请先运行: npm i -g pm2"
      exit 1
    fi
    echo "正在通过 PM2 启动/重启后端 (xyzw-new-api)..."
    if pm2 describe xyzw-new-api >/dev/null 2>&1; then
      pm2 restart xyzw-new-api
    else
      pm2 start "$(command -v node)" --name xyzw-new-api --cwd "$ROOT_DIR/apps/api" -- --env-file-if-exists=.env dist/index.js
    fi
    pm2 save
    echo "后端已由 PM2 托管：http://127.0.0.1:3001/api/v1/system/health"
    echo "前端静态产物目录：$ROOT_DIR/apps/web/dist"
  else
    echo "正在启动生产后端 API：http://127.0.0.1:3001"
    echo "前端静态产物目录：$ROOT_DIR/apps/web/dist（请通过 Nginx 托管）"
    cd "$ROOT_DIR/apps/api"
    exec node --env-file-if-exists=.env dist/index.js
  fi
else
  echo "正在启动前后端开发服务..."
  echo "  前端地址：http://localhost:5173"
  echo "  后端地址：http://127.0.0.1:3001"
  echo "按 Ctrl+C 可同时停止前后端服务。"
  echo ""
  API_PID=""
  WEB_PID=""
  cleanup() {
    echo ""
    echo "正在停止服务..."
    [ -n "$API_PID" ] && kill -TERM "$API_PID" 2>/dev/null || true
    [ -n "$WEB_PID" ] && kill -TERM "$WEB_PID" 2>/dev/null || true
    wait 2>/dev/null || true
    echo "已退出。"
  }
  trap cleanup INT TERM EXIT

  npm run dev:api &
  API_PID=$!
  npm run dev:web &
  WEB_PID=$!
  wait "$API_PID" "$WEB_PID"
fi
