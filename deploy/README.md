# 生产部署

## 公开源码前

在仓库根目录运行 `npm run release:check`。首次提交前也可以运行。它分别检查 Git 索引和当前工作区内已跟踪或未忽略的文件。遇到清单外的路径、符号链接、数据库特征或常见凭据格式会停止。新增源码目录或资源类型时，请先核对用途，再更新 `scripts/sourceRelease.ts` 的发布清单。

审核并提交后，运行 `npm run release:source`。命令检查当前 HEAD 的文件内容，将该提交的源码写入 `deploy/build/xyzw-source-<提交短编号>.zip`。同名文件不会覆盖。包里不含 Git 历史、未提交改动和本地运行目录。请勿直接压缩工作目录。

上述命令手动运行，不会自动阻止 Git 提交或推送。公开整个仓库还需审核历史提交和其他分支。格式检查无法识别所有凭据，也无法判断截图里是否有账号信息。发布前请复核最终文件，确保使用合成测试数据，生产密钥和备份单独保管。

## 安装与运行

本期使用 Node.js 24、npm 11 和 Nginx。Docker 为后续可选方案，本期不交付 Dockerfile、Compose 或镜像，不依赖 Docker 运行。若日后容器化，保持 SQLite 持久卷和单实例调度，密钥由部署环境注入。

1. 在独立构建目录执行 `npm ci --include=dev` 和 `npm run build`，也可用[一键安装脚本](../README.md#一键安装与启动推荐)的 `install` 模式完成这两步并初始化缺失的配置。随后执行 `npm run test`。部署时保留工作区依赖、各包 dist 和 `apps/api/src/db/migrations`，API 启动会应用迁移。迁移前备份 SQLite。
2. 由进程管理器注入生产环境变量。设置 `NODE_ENV=production`、`HOST=127.0.0.1`、`PORT=3001`、持久化 DB_PATH、HTTPS 白名单 CORS_ORIGINS 和独立密钥。密钥、数据库和日志均放在 Web 根目录之外。通过 `npm -w @xyzw/api start` 启动一个 API 实例。
3. 在已有证书的 HTTPS server 块内 include [nginx/xyzw.conf](nginx/xyzw.conf)，按实际安装目录调整 root。配置 HTTP 到 HTTPS 跳转。测试 `nginx -t` 后重载。20 MiB 请求上限包含 multipart 开销，后端对 BIN 文件另限 16 MiB。
4. 探测 `GET /healthz` 应得到 200 和 data.status。使用已登录浏览器确认 /ws 返回 101、心跳持续，验证穿过代理的 BIN 上传和 SPA 深链接。游戏 WSS 的 ready 表示配置就绪。邮件重置依赖 SMTP_URL 和 SMTP_FROM，需用授权的测试邮箱验收投递。不要记录查询串、Cookie 或请求体。

使用 PM2 时，先在 `apps/api/.env` 或进程环境中配置 HTTPS 来源和持久化数据库。运行 `./scripts/start.sh --pm2` 或 `scripts\start.bat --pm2` 启动单实例 `xyzw-new-api`。脚本会设置生产模式，检查同名进程的工作目录，并在 API 健康响应通过契约校验后保存 PM2 进程清单。若检查失败，请查看 API 日志和端口占用，脚本不会自动回滚迁移或切换静态目录。

## 从工作区静态目录迁移

站点模板的 Web 根目录改为 `/srv/xyzw/web/current`。首次采用前先将一份经过验证的完整构建放进独立发布目录，确认 Nginx 账号可读取，再切换站点根目录。不要把 `current` 指向开发工作区。启动脚本仍负责本地构建和启动，重新构建不会自动切换站点。

本次升级先发布 API，确认 `0031_task_logs_created` 已完成，随后切换工作台。索引建立期间应预留写入维护窗口。新版列表依赖 `GET /api/v1/roles` 返回的 `settingsMeta`，管理页通过 `POST /api/v1/admin/users/search` 按游标加载账号。运行日志不传分页参数时最多返回 100 条，按响应的 `pagination.hasMore` 继续读取。旧版客户端依然可以调用原有的管理员 GET 接口。

下面是 Linux 和 macOS 上的静态发布示例。在受控发布账号下运行，确保目标目录仅允许发布账号写入。先检查构建内容，避免把任何私有文件放进站点目录。

```sh
set -eu
site=/srv/xyzw/web
version=$(git rev-parse --verify HEAD)
release="$site/releases/$version"
mkdir -p "$site/releases"
mkdir "$release"
cp -R apps/web/dist/. "$release/"
test -s "$release/index.html"
test -s "$release/game/index.html"
test -d "$release/assets"
node --input-type=module - "$site" "$release" <<'NODE'
import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
const [site, release] = process.argv.slice(2);
const pending = join(site, ".next-" + process.pid);
symlinkSync(release, pending, "dir");
renameSync(pending, join(site, "current"));
NODE
```

保留旧版本。需要回退时把 `release` 指到原版本，核对入口和资源，再重复最后的链接切换步骤。切换期间保留上一版页面仍需加载的哈希文件，或安排工作台刷新。回退 API 前先回退工作台，避免新页面调用旧契约。

模板只给带内容哈希的工作台 JS 和 CSS 设置长期缓存，SPA 入口与 H5 启动文件继续禁止存储。确保 Nginx 加载的 MIME 表包含 `application/wasm`，并核对 WASM 的 gzip 和 `Vary: Accept-Encoding`。代理保留 API 自己的 CSP，尤其是战报 SVG 的沙箱。若站点外还有代理，核对每层返回的安全头，避免重复添加。代理链上的来源地址和限流配置应按实际拓扑核实。

## H5 同源内嵌

角色卡片和 `/workspace/game/:roleId` 共用启动面板：已关联合法 BIN 时无需用户逐项勾选确认 BIN，直接勾选需要的 H5 扩展脚本即可点击「启动游戏」在当前工作台内加载本站 `/game/index.html`。工作台负责续期，收起面板或切换工作台路由时游戏继续运行。移动端采用紧凑单行顶栏 + 可收起沉浸模式，次级媒体与多开控制收口在控制抽屉中。点击「结束游戏」、退出登录、离开工作台文档或占用失效时结束游戏。

生产 Nginx 在 `/game/` 的 CSP 沙箱中允许 `allow-same-origin`，工作台按来源和 iframe 窗口引用校验启动消息。反向代理如果另加缺少 `allow-same-origin` 的沙箱，浏览器会将游戏来源标为 `null`，启动校验会失败。部署后检查 `/game/index.html` 的实际响应头，并在工作台验证游戏能在当前页启动和收起。

### 项目内的 H5 客户端

仓库中的 `deploy/h5-client/` 存放客户端发布文件。开发服务和生产构建共用 `deploy/h5Dev.ts`、`deploy/h5Dev.html` 生成的工作台入口。无需下载目录、外部挂载或 `h5-client.path`。请勿另放 `apps/web/public/game/`，也不要把账号、BIN 或个人配置放入客户端目录。

- 开发时从项目根目录运行 `npm run dev:web`，使用 localhost 或 127.0.0.1 访问工作台。
- 将 `apps/web/dist/` 的完整内容复制到同一发布版本，包括自动生成的 `game/`。Nginx 的 `/game/` 必须保留缺失文件返回 404 的规则。直接打开游戏入口不会自动获得角色授权。
- 发布前运行 `npm run release:check`。Git 和源码 ZIP 应包含客户端、入口模板和 `deploy/h5Assets.json`。清单逐项记录 SHA-256，构建及发布会校验内容。更新客户端时请审核其来源、分发许可和每个文件，再同步修改清单、布局与测试。切勿直接导入整个下载目录。
- H5 仍依赖游戏服务及其在线资源。随附 Nginx 示例仅对 `/game/` 放行客户端所用的资源域名、游戏连接和动态脚本执行。客户端与工作台同源，远程脚本必须可信。仅在确认有权分发并信任该版本及其资源来源时公开和部署。

### H5 头像加载

Cocos 在移动端通常用图片标签，在支持 ImageBitmap 的桌面浏览器上还会通过 XHR 读取图片。仅在游戏页的 `img-src` 和 `connect-src` 里允许已核实的 HTTPS 头像来源，包括 `thirdwx.qlogo.cn`、`thirdqq.qlogo.cn`、`mars-face.hortorgames.com`、`p3.douyinpic.com` 和 `p6.douyinpic.com`。这些域名不用于加载脚本。工作台和共享资源代理规则不变。

部署时同时核对开发服务和实际入口 `/game/index.html` 的 CSP。若外层代理也发送 CSP，浏览器会同时执行各层限制。修改并重载 Nginx 后，已打开的游戏窗口需要关闭再重新启动，才能使用新策略。排查只记录域名、指令、状态码及是否允许匿名跨域读取，避免记录头像路径、查询串或登录参数。

### H5 启动与帧率

发布时将生成的 `game/bundle-worker.js` 与同版主启动文件、桥接及预览脚本一起切换。Worker 复用本地启动器处理三个既有静态分包系列，游戏代码仍在页面中执行。保持 `worker-src 'self'`。Worker 不可用时退回原加载路径，不把登录上下文、角色凭据或设备头传给 Worker。

可选扩展只在一次性取件成功后下载，同时最多预取三个已满足依赖的文件，仍按预设顺序初始化。强制版本清单完成后，Cocos 首次绘制触发共享图片索引的后台请求，避免大索引占用首帧所需的连接。缺少绘制事件的旧运行时在清单核对完成后发起请求。索引未到、校验失败或超时的请求直接使用原下载路径，后续请求才复用匹配的映射。同版本图片索引使用 `revalidate=1` 每次向服务端复核，命中 304 时复用浏览器缓存。发布器按分包名和文件相对路径升序排列，运行页按需二分查找，仍逐张验证大小和 SHA-256。

发布前备份 SQLite，先更新 API 并确认 `0032_h5_game_preferences` 迁移完成，再切换静态目录并刷新工作台。每次新开 H5 均默认总静音，工具栏可以单独恢复当前窗口的声音。游戏内的音乐、音效、振动、点击特效、简化飘字、隐私、画质、挂机间隔和目标帧率按工作台账号、完整区服和游戏角色 ID 保存，下一次取件时恢复。仅保存契约中的枚举值，游戏服管理的开关仍由游戏服处理。设置写入失败时工具栏会提示并自动重试，断网时强制关页可能丢失最后一次更改。

新角色从首次绘制起默认以 60 FPS 为目标。已保存的 15、30、60 或 120 档优先，旧版浏览器共用的档位不会批量套用到其他角色。游戏设置面板只提供 30 和 60 两档，工具栏支持全部四档。实际帧率还取决于屏幕刷新率、当前场景和设备性能。低功耗设备可以保留 30 档。使用前台单窗口比较首帧、进入场景后十秒内的最长绘制间隔和稳定期帧数，避免把后台浏览器节流或帧率选项本身当作实测值。

### H5 游戏版本同步

每次打开新的游戏页，启动器都会向游戏服请求 `platform=hortor&version=0.1.0-androidh5` 对应的清单。这个参数选择 H5 渠道，实际游戏版本由响应中的 `bundleVers.codeVersion` 决定。不要把某次返回的游戏版本填入请求参数。应用新清单时保留本地 internal 包，其余分包按同一份响应更新。旧窗口不会在运行中切换版本，结束后重新打开即可取新清单。

请求不携带凭据，禁止缓存和重定向。缺少 launcher、game 或 codeVersion 时停止本次启动，避免新旧分包混用。排查版本时先核对站内发布的 `main.2a00e.js` 与 `deploy/h5Assets.json`，再对照启动日志的 codeVersion 和分包摘要。不要修改登录平台、手工更换单个分包或使用资源生成快照覆盖远程清单。共享图片分发开关与此版本请求相互独立。

### H5 启动排查

发布自有或授权扩展时，将脚本与 `H5_FEATURE_MANIFEST` 放在同一目录。使用 `requires` 声明前置扩展，使用 `clientBuilds` 列出通过验收的内置客户端构建编号。可在同一源码工作区读取构建编号。

```bash
node --input-type=module -e 'import { bundledH5ClientBuild } from "./deploy/h5Dev.ts"; process.stdout.write(bundledH5ClientBuild + "\n")'
```

预设中须显式选中所需的前置扩展。基础游戏可在扩展版本不兼容、依赖初始化失败时继续启动，具体原因在游戏顶栏查看。

从工作台启动时需要当前角色的 H5 运行时授权和已关联的 BIN。微信直连扫码导入时，服务端会在当前用户已上传的未关联 BIN 中核对角色身份与完整区服编号。仅有一个匹配项时自动关联。扫码生成的临时账号数据在导入结束后清除。

服务端只允许身份匹配的 BIN 启动。没有关联文件或存在多个文件但未指定时返回 409，不占用角色。提供文件 ID 时仍需核对所有者、角色和完整区服编号。角色卡片与游戏工作区共享占用。同一用户的重复角色记录也不能同时进入同一游戏身份。

工作台桥接先请求授权，等待入口脚本加载完成后才领取本次 BIN。每个游戏页面使用独立内存存储。必要脚本失败时检查开发服务或 Nginx 的 `/game/` 文件状态、版本与清单。不要用直接改摘要的方式绕过校验。用 `node --test deploy/h5Dev.test.ts` 验证本地资源和启动入口。场景就绪仅说明引擎已加载。

工作台续期和游戏页心跳每 20 秒各发一次，任一有效期到达 60 秒都会回收角色。运行时 Cookie 的路径为 `/api/h5`，生产环境须使用 HTTPS。首次心跳 401 会等待工作台刷新登录，短暂故障只在有效期内重试心跳。取件不会重放。失败后重新启动或核对 BIN，不要在日志、录屏和问题报告中附带会话信息。

示例 Nginx 仅对清单里的两张带版本号且没有查询参数的 PNG 使用浏览器默认缓存。其余游戏页文件和授权响应禁止缓存。升级时同时核对 `h5Assets.json`、Nginx 图片路径和 `h5Dev.test.ts`，整套保留可回退的发行文件。当前按单个 API 进程管理占用，重启后需要重新启动游戏。

## 可选上游

联调需要保留账号数据并暂停自动调度时，可在项目根目录执行 `TASK_CRON_ENABLED=false npm run dev:api`。该开关仅作用于本次服务进程，开发与测试默认开启，生产默认关闭。实服验收后显式设置 `TASK_CRON_ENABLED=true` 并重启生产服务。关闭计划时手动操作仍然有效。每个数据库只启动一个 API 实例。

- 游戏连接配置见 `apps/api/.env.example`。只配置地址和主机，禁止在环境地址附带账号信息。调整环境变量后重启 API。生产环境仅启动一个调度器。
- 远程导入默认关闭。IMPORT_ALLOWED_HOSTS 接受逗号分隔的精确域名。仅接入受信任且支持公网 IPv4 的 HTTPS JSON 服务，响应须符合 CreateRoleRequestSchema 去掉 autoTaskEnabled 后的严格结构。
- 微信扫码默认使用内置直连链路（`WECHAT_DIRECT_SCAN=true`，未配置外部授权服务时生效）。服务端直接请求 open.weixin.qq.com、comb-platform.hortorgames.com 和 xxz-xyzw.hortorgames.com 完成二维码、扫码状态、combUser 换取、角色列表与每个角色的 WS token 生成；直连导入不写授权绑定，`/servers` 与 `/switch` 仍依赖外部授权服务。设置 `AUTHORIZED_GAME_ORIGIN` 为受信 HTTPS 源站并单独注入 `AUTHORIZED_GAME_KEY` 后改用外部授权服务，直连不再启用；设置 `WECHAT_DIRECT_SCAN=false` 可关闭直连。两者都不可用时接口返回 503。

配置外部授权服务时，它接收 POST JSON，服务间以 Bearer 鉴权。下表是接入所需的上游协议，公开 API 详见 [接口文档](../docs/api-contract-spec.md)。

| 上游路径 | 请求 | 响应 |
| --- | --- | --- |
| /wechat/qr | 空对象 | handle、qrUrl 和 expiresAt |
| /wechat/status | handle | status 为 pending、approved 或 expired |
| /wechat/roles | 已批准的 handle | items 内含 id、name、server，另含服务端专用 grant |
| /roles/list | grant | 同账号可用角色 items |
| /roles/authorize | grant、ids | 已授权 items，每项含 id 和仅供 API 加密入库的 rawToken |

二维码必须与授权服务同源，无查询参数、片段和用户信息。所有凭据类字段不得写入日志或前端持久化存储。

## H5 服务器共享资源中心

该模块默认关闭。未设置 `GAME_ASSETS_ROOT` 或分发开关关闭时不创建目录且不接管图片请求，不影响角色授权或单次取件。首期只允许审核通过且可以公开分发的静态 PNG、WebP、JPEG；没有远程下载、请求回填、账号透传或自动更新。`deploy/h5Dev.ts` 已在 iframe 内置共享图片挂接（请求 `/api/v1/game-assets/index` 精确匹配并在命中时改走 `/game-assets/objects/*`，单对象请求超时、页面校验不符或错误时最多回退原有路径一次）；因此生产端在未配置 Nginx 对象路径、未取得合法素材分发许可及未完成收益对照前，须保持开关关闭。

### 用合成样本验证

在项目根目录使用 Node 24、npm 11，先执行 `npm ci` 和 `npm run build`。离线工具通过项目已有的 tsx 执行，不需要工作台账号、数据库或环境密钥。以下示例在新建的临时目录运行，`sample` 拒绝写入已有目录。

```bash
sandbox="$(mktemp -d)"
root="$sandbox/game-assets"
node --import tsx scripts/gameAssets.ts sample "$root"
node --import tsx scripts/gameAssets.ts import "$root" sample-a
node --import tsx scripts/gameAssets.ts publish "$root" sample-1 1
node --import tsx scripts/gameAssets.ts enable "$root" 2
node --import tsx scripts/gameAssets.ts import "$root" sample-delta
node --import tsx scripts/gameAssets.ts publish "$root" sample-2 4
node --import tsx scripts/gameAssets.ts verify "$root" sample-2
node --import tsx scripts/gameAssets.ts rollback "$root" 5
node --import tsx scripts/gameAssets.ts disable "$root" 6
node --import tsx scripts/gameAssets.ts status "$root"
```

末尾数字是操作前的 `revision`，只适用于上述顺序和全新的目录。其他场景先用 `status` 读取版本号。旧版本号不能覆盖新操作。样本提供 sample-a、sample-b 两份整包和一份等价的 sample-delta。后两者生成同一发布编号，择一导入。每个版本包含一张共用图片、一张同名换图、一个空分包和一组仅用于离线检查的自制图集、骨骼占位文件及图页。两版共三个线上对象。首次导入只生成候选，发布与启用要分别执行。

`node --import tsx scripts/gameAssets.ts inventory <快照目录> [相邻快照目录]` 只读 versions.json 和 bundles，输出计数与差异。没有实体、完整摘要或授权的状态文件无法发布。缺记录、非空 failed、gone 均不会触发自动删除。

### 离线受控同步打包与可选 KTX2 转码

在具备合法素材分发许可的前提下，可使用固定上游白名单的离线同步打包工具 `scripts/gameAssetsSync.ts`（显式指定 `--bundles`，支持 `--mode delta --base <releaseId>` 与 `--resume` 断点续传，且绝不自动写入 `state/approvals.json`）：

```bash
node --import tsx scripts/gameAssetsSync.ts \
  --root /srv/xyzw/data/game-assets \
  --source sync-20261224 \
  --release rel-20261224 \
  --bundles ui_chat,icons \
  --ktx2 etc1s
```

附加 `--ktx2 etc1s`（或 `uastc`）时，工具会自动探测跨平台开源 CLI `toktx`（macOS 可用 `brew install ktx-software`，Linux 安装 Khronos KTX-Software）或 `basisu`，按 95% 体积收益门槛离线生成并校验 KTX2 变体写入 `sources/<sourceId>/variants/`。导入发布后，KTX2 变体默认仍关闭，须在管理后台或通过 `scripts/gameAssets.ts enable-ktx2 <root> <revision>` 独立开启；关闭总开关或 `disable-ktx2` 会立即停止 `.ktx2` 读取并自动降级至同版原图或原路径。

如需在管理后台「共享资源」页签通过网页按钮完成三段式更新（① 检查上游版本 → ② 勾选变更分包并显式确认分发许可后同步生成候选版，支持随时取消与可选 KTX2 转码 → ③ 核对分包差异后手动发布），须在后端同时配置 `GAME_ASSETS_ROOT` 与 `GAME_ASSETS_REMOTE_SYNC=true`（默认关闭）。网页端不接受任意 URL 输入，仅连接固定官方白名单源，且同步完成后绝不自动发布或开启线上分发开关。

同页「文件缓存」单独管理 `game`、`main`（对应 `launcher`）和 `TEST_REMOTE_MODULE` 三份 JSC 原件。配置上述两项后，进入页面会检查游戏版本。点击「全部更新」可首次填充或替换整批，也可单独刷新一行。文件存放在 `GAME_ASSETS_ROOT/state/file-cache/`，每个最多 32 MiB，元数据存放在资源目录的 `state/catalog.sqlite`。更新失败保留原缓存。关闭远程同步后仍可查看和下载已有文件。管理员经 MFA 验证后可下载原件。服务端不执行这些文件，不向公共图片目录写入脚本。请保持 `state/` 目录私有。

在已获授权的站点设置 `GAME_ASSETS_H5_FILE_CACHE=true` 并重启 API，可让新开的 H5 窗口优先使用上述缓存。此开关默认关闭，独立于图片发布和在线更新。每次启动仍须取得官方版本清单，逐个匹配代码版本、分包名、短哈希和精确 URL。运行时仅在当前登录、设备、H5 占用和启动快照全部有效时读取对应文件。未命中、超时或完整性校验失败时走官方路径。关闭此开关并重启 API 可停止分发。

浏览器按文件名最多保留三份原件，每份上限 32 MiB。可用时使用同源 Cache Storage 的 `xyzw-h5-files-v1`，只写入原件和校验所需的类型、摘要。每次使用前重新计算 SHA-256 并向 API 复验 ETag。浏览器存储不可用时仍可从服务器取回文件。管理页显示本次服务启动后的完整发送、304 复用和未命中次数，未进入本站请求的版本失配不计数。

### 审核和导入真实材料

1. 在 Web 根目录（`apps/web/dist`）和工作台业务数据库目录（`apps/api/data/`）之外配置专用绝对路径，且路径链路不得包含符号链接（后端强制校验真实路径，Nginx 开启 `disable_symlinks on`；挂载数据盘请使用真实挂载点，macOS 本地演练避免使用 `/tmp` 软链）。推荐放在项目内的 `data/game-assets`（生产示例为 `/srv/xyzw/data/game-assets`，由 `.gitignore` 的 `/data/` 与 `scripts/sourceRelease.ts` 双重屏蔽，绝不会提交 Git 或打入源码包；代码升级时保留 `data/` 目录即可）。API 与离线工具使用同一个本地文件系统和服务账号。后端已按最小权限落盘：新建根目录 `0710`（同组仅遍历）、`objects/` 及分片子目录 `0750`、对象文件 `0440`；其余非公开目录（`state/`、`sources/`、`releases/`、`staging/`、`quarantine/`）均为 `0700`，索引文件 `0400`，`catalog.sqlite` 为 `0600`。因此即使同组部署或配合 ACL，Nginx 也只能遍历根目录并只读 `objects/`。禁止把整个资源根目录设为网站根或上传目录，也不要给普通用户、其他进程或网站账号写权限。备份 `state/` 元数据和不可变的 `releases/`、`objects/`、受信来源，使用 SQLite 一致性备份或停服复制。
2. 由受信审核人员在 `sources/<sourceId>/manifest.json` 放入清单，公开图片放在 `sources/<sourceId>/files/<分包名>/<逻辑路径>`，离线校验用的 Spine 三件套与 DDS/KTX2 变体样本放在 `sources/<sourceId>/offline/`（严禁进入公开索引）。来源编号、发布编号分别唯一。离线样本展示完整结构。整包声明 `schemaVersion=1`、`mode=full`、`releaseId`、`platform`、`build`、`manifestVersion` 和 `bundles`。每个分包有 name、version、files，图片含 path、format、bytes、sha256。逻辑路径只用相对路径，格式为 png、jpeg 或 webp。授权须覆盖完整索引和目标用户，图片不得携带身份参数、来源 URL、脚本或敏感元数据。
3. 增量清单使用 `mode=delta`、当前 `baseReleaseId`、`changes` 和 `targetSha256`。add 提供完整 bundle，replace 提供旧版本 from、新 bundle 和明确的 removed 文件列表，remove 提供 name 和 from。用 `node --import tsx scripts/gameAssets.ts index-hash <目标整包清单所在目录>` 从独立审核的目标整包生成标准摘要。无变化的引用复用已验证对象。审核目标包括复用部分。每个发布使用独立来源编号，不能覆盖旧版审核记录。
4. 将审核登记在 `state/approvals.json` 的数组中，每项为 `{ "sourceId": "review-01", "manifestSha256": "<原始清单的64位小写SHA-256>", "scope": "public", "reviewer": "reviewer-01", "expiresAt": "<UTC ISO 时间>" }`。通过临时文件原子替换，保留仍在使用的旧版。审核清单必须来自独立可信来源，不能直接认可上传方自报的摘要。许可到期、移除登记、撤回发布或关闭映射会停止相应的新读取。需要即时远程删除所有副本的素材不得进入公共缓存。
5. 单图不超过 16 MiB、单边 8,192、总像素 16,777,216。清单最多 8 MiB、4,096 个分包、20,000 条图片引用，批次按声明字节计最多 512 MiB。预留 256 MiB，最多保留 128 个版本。单写任务独占，取消或中断不移动指针。失联任务超过 120 秒后由下一次启动或导入回收。重新导入时重新校验，已发布对象按摘要复用。失败详情只保存原因分类。校验或修复通过 `verify <root> <releaseId>`、`repair <root> <releaseId>` 执行，修复只恢复原摘要。增量索引重建仍需要已核验的基线。
6. 设置 `GAME_ASSETS_ROOT` 后启动 API。同步调整 [Nginx 配置](nginx/xyzw.conf) 中的 `alias`，指向同一根目录的 objects 子目录，检查配置后重载。外部只请求 `/game-assets/objects/<前两位>/<摘要>.<扩展名>`。代理不转发客户端凭据与请求体。Fastify 检查开关、发布、许可、文件和摘要，Nginx 通过内部位置发送图片。请通过 Nginx 验证，直连 Fastify 的对象响应不包含图片正文。当前 Vite 代理只处理工作台 API 和 WS。
7. 启用后用 `GET /api/v1/game-assets/index?platform=h5web&build=sample-1&manifestVersion=test-1` 检查上述样本。使用原分包版本和相对路径精确查找，单窗口固定索引。索引和错误禁止缓存。摘要对象最多缓存一天，且不超过许可剩余整秒。未命中或校验失败仅回原路径一次。不得重复申请角色或领取 BIN。紧急停用执行 `disable <root> <revision>`。单版撤回执行 `revoke <root> <releaseId> <revision>`。旧窗口如已在本地缓存内容，服务器无法清除其设备上的副本。

管理端 API 在 `/api/v1/admin/game-assets` 下，需管理员、MFA，写操作还需 CSRF。详情见 [共享契约](../packages/contracts/src/gameAssets.ts)。先查清理预览，再提交相同 planId。当前、回退和有效候选均受保护，有活动 H5 窗口时保守保留其余未撤回的有效发布。只允许在负责该站点 H5 占用的单一 API 实例执行清理。禁止直接清空 objects 或删除用户目录。

监测时分开记录状态中的 `delivery.allowed`、`missed`、`allowedBytes` 与 Nginx 实际发送量。前者是本进程作出的对象许可决定和对应整文件字节数，包含 HEAD、304、范围请求。实际出口使用 Nginx 的 `$status $body_bytes_sent $request_time` 三字段专用日志，必要时在 http 块定义 log_format 并仅为内部图片位置启用。不要记录 URI、查询、来源、Cookie、账号、IP 或请求头。浏览器命中缓存时服务器可能收不到请求。默认关闭静态访问日志。
