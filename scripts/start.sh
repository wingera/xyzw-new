#!/usr/bin/env bash
set -euo pipefail

if ! command -v node >/dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0] !== "24"))'; then
  echo "[错误] 请先安装 Node.js 24 和 npm 11 或更高版本的 npm。" >&2
  exit 1
fi
exec node "$(dirname "${BASH_SOURCE[0]}")/start.ts" "$@"
