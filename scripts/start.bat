@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
node -e "process.exit(Number(process.versions.node.split('.')[0] !== '24'))" 2>nul
if errorlevel 1 (
  echo [错误] 请先安装 Node.js 24 和 npm 11 或更高版本的 npm。
  goto failed
)
node "%~dp0start.ts" %*
if errorlevel 1 goto failed
exit /b 0

:failed
if "%~1"=="" pause
exit /b 1
