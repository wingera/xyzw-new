@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

REM ==============================================================================
REM XYZW 一键安装与启动脚本（Windows）
REM 用法：
REM   双击运行 scripts\start.bat        -> 默认开发模式：安装依赖 + 初始化 .env + 构建 + 启动前后端
REM   scripts\start.bat prod            -> 生产模式：启动编译后后端 API（apps\api\dist\index.js）
REM   scripts\start.bat --rebuild       -> 强制重新构建后再启动
REM   scripts\start.bat --force-install -> 强制重新安装依赖
REM ==============================================================================

set "MODE=dev"
set "USE_PM2=0"
set "FORCE_REBUILD=0"
set "FORCE_INSTALL=0"
set "SKIP_BUILD=0"

if "%~1"=="" goto interactive_menu

:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="dev" (set "MODE=dev") else if /I "%~1"=="prod" (set "MODE=prod") else if /I "%~1"=="--pm2" (set "MODE=prod" & set "USE_PM2=1") else if /I "%~1"=="--rebuild" (set "FORCE_REBUILD=1") else if /I "%~1"=="--force-install" (set "FORCE_INSTALL=1") else if /I "%~1"=="-h" (goto show_help) else if /I "%~1"=="--help" (goto show_help) else (
  echo [错误] 未知参数: %~1
  goto show_help
)
shift
goto parse_args

:interactive_menu
echo ==========================================
echo   XYZW 控制台 · 请选择操作
echo ==========================================
echo   1) 一键安装并启动（开发模式：前后端联调）
echo   2) 重新构建并重启生产后端（PM2 · 推荐日常更新）
echo   3) 重装依赖 + 重新构建 + 重启生产后端（PM2）
echo   4) 仅重启生产后端（跳过构建，PM2）
echo   5) 生产模式前台启动（不使用 PM2）
echo   0) 退出
echo ==========================================
set "CHOICE="
set /p "CHOICE=请输入选项编号 [0-5] (默认 2): "
if "%CHOICE%"=="" set "CHOICE=2"
if "%CHOICE%"=="1" (
  set "MODE=dev"
) else if "%CHOICE%"=="2" (
  set "MODE=prod"
  set "USE_PM2=1"
  set "FORCE_REBUILD=1"
) else if "%CHOICE%"=="3" (
  set "MODE=prod"
  set "USE_PM2=1"
  set "FORCE_INSTALL=1"
  set "FORCE_REBUILD=1"
) else if "%CHOICE%"=="4" (
  set "MODE=prod"
  set "USE_PM2=1"
  set "SKIP_BUILD=1"
) else if "%CHOICE%"=="5" (
  set "MODE=prod"
  set "USE_PM2=0"
) else if "%CHOICE%"=="0" (
  echo 已取消。
  exit /b 0
) else (
  echo [错误] 无效选项: %CHOICE%
  pause
  exit /b 1
)
goto args_done

:show_help
echo 用法: scripts\start.bat [dev^|prod] [--pm2] [--rebuild] [--force-install]
echo       不带参数直接运行将进入交互菜单。
exit /b 0

:args_done
cd /d "%~dp0\.."
set "ROOT_DIR=%CD%"

echo ==========================================
echo   XYZW 控制台 · 一键安装与启动 (Windows)
echo   模式: %MODE%
echo ==========================================

REM 1. 检查 Node.js 与 npm
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 24 LTS (^>=24 ^<25^)。
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 24 (
  echo [错误] 当前 Node.js 主版本为 %NODE_MAJOR%，本项目要求 Node.js 24 LTS。
  pause
  exit /b 1
)
if %NODE_MAJOR% GEQ 25 (
  echo [错误] 当前 Node.js 主版本为 %NODE_MAJOR%，本项目要求 Node.js 24 LTS。
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 npm，请确保 Node.js 安装完整。
  pause
  exit /b 1
)
for /f "delims=" %%v in ('node -v') do set "NODE_VER=%%v"
for /f "delims=" %%v in ('npm -v') do set "NPM_VER=%%v"
echo [1/4] 环境检查通过: Node %NODE_VER%, npm %NPM_VER%

REM 2. 安装依赖
if "%FORCE_INSTALL%"=="1" (
  echo [2/4] 正在安装依赖（npm ci）...
  call npm ci || call npm install
) else if not exist "%ROOT_DIR%\node_modules" (
  echo [2/4] 正在安装依赖（npm ci）...
  call npm ci || call npm install
) else (
  echo [2/4] 已检测到 node_modules，跳过安装（如需重装请加 --force-install）
)
if errorlevel 1 (
  echo [错误] 依赖安装失败，请检查网络或编译工具链。
  pause
  exit /b 1
)

REM 3. 初始化 apps\api\.env
if not exist "%ROOT_DIR%\apps\api\.env" (
  echo [3/4] 首次运行，正在创建 apps\api\.env 并生成独立随机密钥...
  node scripts/initEnv.ts
  if errorlevel 1 (
    echo [错误] 生成 apps\api\.env 失败。
    pause
    exit /b 1
  )
  echo       已生成 apps\api\.env（密钥已随机化，未打印明文）
) else (
  echo [3/4] 已检测到 apps\api\.env，保持现有配置不变
)

REM 4. 构建工作区
set "NEED_BUILD=%FORCE_REBUILD%"
if "%SKIP_BUILD%"=="0" (
  if not exist "%ROOT_DIR%\apps\api\dist\index.js" set "NEED_BUILD=1"
  if not exist "%ROOT_DIR%\apps\web\dist\index.html" set "NEED_BUILD=1"
)
if "%NEED_BUILD%"=="1" (
  echo [4/4] 正在构建工作区（npm run build）...
  call npm run build
  if errorlevel 1 (
    echo [错误] 项目构建失败。
    pause
    exit /b 1
  )
) else (
  echo [4/4] 跳过构建（如需重编请选择重构选项或加 --rebuild）
)

echo.
if /I "%MODE%"=="prod" (
  if "%USE_PM2%"=="1" (
    where pm2 >nul 2>nul
    if errorlevel 1 (
      echo [错误] 未检测到 pm2，请先运行: npm i -g pm2
      pause
      exit /b 1
    )
    echo 正在通过 PM2 启动/重启后端 (xyzw-new-api)...
    call pm2 describe xyzw-new-api >nul 2>nul
    if errorlevel 1 (
      call pm2 start node --name xyzw-new-api --cwd "%ROOT_DIR%\apps\api" -- --env-file-if-exists=.env dist\index.js
    ) else (
      call pm2 restart xyzw-new-api
    )
    call pm2 save
    echo 后端已由 PM2 托管：http://127.0.0.1:3001/api/v1/system/health
    echo 前端静态产物目录：%ROOT_DIR%\apps\web\dist
  ) else (
    echo 正在启动生产后端 API：http://127.0.0.1:3001
    echo 前端静态产物目录：%ROOT_DIR%\apps\web\dist（请通过 Nginx 托管）
    cd /d "%ROOT_DIR%\apps\api"
    node --env-file-if-exists=.env dist\index.js
  )
) else (
  echo 正在新窗口启动后端 API 与前端工作台...
  echo   前端地址：http://localhost:5173
  echo   后端地址：http://127.0.0.1:3001
  echo 关闭对应命令行窗口即可停止服务。
  start "XYZW-API" cmd /k "cd /d ""%ROOT_DIR%"" && npm run dev:api"
  start "XYZW-WEB" cmd /k "cd /d ""%ROOT_DIR%"" && npm run dev:web"
)

endlocal
