import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Files, Loader2, RefreshCw, RotateCw } from "lucide-react";
import type { GameFileCacheRefresh, GameFileCacheState } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import {
  fetchAdminGameCacheFile,
  fetchAdminGameFileCache,
  refreshAdminGameFileCache,
} from "@/features/admin/api";
import {
  formatGameAssetBytes,
  type GameAssetNotice,
} from "./gameAssetsViewModel";

type FileRow = GameFileCacheState["files"][number];
type RefreshTarget = GameFileCacheRefresh["target"];
type Action = RefreshTarget | `download-${FileRow["name"]}`;
const queryKey = queryKeys.adminGameFileCache;
const versionLabel = (value: string) =>
  /^\d/.test(value) ? "v" + value : value;

function CacheSummary({ state }: { state: GameFileCacheState }) {
  const files = state.files.flatMap((file) =>
    file.cached ? [file.cached] : [],
  );
  const versions = new Set(files.map((file) => versionLabel(file.version)));
  const summary = [
    [
      "当前版本",
      !files.length
        ? "未缓存"
        : versions.size > 1
          ? "混合版本"
          : versionLabel(files[0]!.version),
    ],
    ["游戏版本", state.gameVersion ? versionLabel(state.gameVersion) : "—"],
    ["文件数", `${files.length} / ${state.files.length}`],
    [
      "缓存大小",
      formatGameAssetBytes(files.reduce((sum, file) => sum + file.bytes, 0)),
    ],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-[10px] bg-[var(--surface-fill)]/55 px-3.5 py-3 @min-[540px]:grid-cols-4">
      {summary.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[11px] text-[var(--ink-secondary)]">{label}</dt>
          <dd className="mt-1 break-all font-mono text-[13px] font-semibold tabular-nums text-[var(--ink-primary)]">
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CacheStatus({
  cached,
  damaged,
  upstreamHash,
  gameVersion,
}: FileRow & { gameVersion: string | null }) {
  if (damaged) return <Badge tone="danger">已损坏</Badge>;
  if (!cached) return <Badge>未缓存</Badge>;
  if (!upstreamHash) return <Badge>已缓存</Badge>;
  if (cached.hash !== upstreamHash) return <Badge tone="warn">可更新</Badge>;
  if (gameVersion && versionLabel(gameVersion) !== versionLabel(cached.version))
    return <Badge tone="warn">版本不同</Badge>;
  return <Badge tone="ok">已同步</Badge>;
}

interface GameFileCachePanelProps {
  enabled: boolean;
  configured: boolean;
  remoteSyncEnabled: boolean;
}

export function GameFileCachePanel({
  enabled,
  configured,
  remoteSyncEnabled,
}: GameFileCachePanelProps) {
  const client = useQueryClient();
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<GameAssetNotice | null>(null);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchAdminGameFileCache(signal),
    enabled: enabled && configured && !action,
    refetchOnWindowFocus: false,
    staleTime: 30_000,
    retry: false,
  });
  const state = configured ? query.data : undefined;
  const busy = action !== null || query.isFetching;
  const canRefresh = configured && remoteSyncEnabled && !busy && !!state;
  const missingHash =
    !!state?.gameVersion && state.files.some((file) => !file.upstreamHash);
  const refresh = async (target: RefreshTarget) => {
    setAction(target);
    setNotice(null);
    try {
      const next = await refreshAdminGameFileCache(target);
      client.setQueryData(queryKey, next);
      void client.invalidateQueries({
        queryKey: queryKeys.adminGameAssets,
        exact: true,
      });
      setNotice({
        tone: "ok",
        message:
          target === "all" ? "已更新全部 3 个缓存文件。" : `已刷新 ${target}。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError
            ? error.message
            : "无法确认更新结果，请重新检查缓存状态。",
      });
      void query.refetch();
    } finally {
      setAction(null);
    }
  };

  const download = async ({ name, cached }: FileRow) => {
    if (!cached) return;
    setAction(`download-${name}`);
    setNotice(null);
    try {
      const blob = await fetchAdminGameCacheFile(name, cached);
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = `${name}.${cached.hash}.jsc`;
        link.click();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError
            ? error.message
            : "下载失败，请稍后重试。",
      });
      if (error instanceof ApiClientError && error.code === "CONFLICT")
        void query.refetch();
    } finally {
      setAction(null);
    }
  };

  return (
    <Panel
      className="@container space-y-3.5 p-4 sm:p-5"
      role="region"
      aria-label="文件缓存"
      aria-busy={busy}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
          <Files className="h-4 w-4 text-[var(--accent-primary)]" />
          文件缓存
          {state?.runtime && (
            <Badge tone={state.runtime.enabled ? "ok" : "neutral"}>
              {state.runtime.enabled ? "H5 优先使用" : "H5 未启用"}
            </Badge>
          )}
        </h3>
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            disabled={!configured || busy}
            onClick={() => {
              setNotice(null);
              void query.refetch();
            }}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`}
            />
            检查状态
          </Button>
          <Button
            size="sm"
            disabled={!canRefresh || missingHash}
            onClick={() => void refresh("all")}
          >
            {action === "all" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCw className="h-3.5 w-3.5" />
            )}
            {action === "all" ? "更新中…" : "全部更新"}
          </Button>
        </div>
      </div>
      {!configured ? (
        <p className="text-xs text-[var(--ink-secondary)]">
          配置服务器共享资源根目录 GAME_ASSETS_ROOT 后即可管理缓存文件。
        </p>
      ) : query.isError ? (
        <Alert tone="danger">无法读取文件缓存，请点击「检查状态」重试。</Alert>
      ) : !state ? (
        <p role="status" className="text-xs text-[var(--ink-secondary)]">
          正在读取缓存并检查游戏版本…
        </p>
      ) : !remoteSyncEnabled ? (
        <Alert tone="info">
          在线同步已关闭，仍可下载本地缓存。更新文件需开启
          GAME_ASSETS_REMOTE_SYNC。
        </Alert>
      ) : !state.gameVersion ? (
        <Alert tone="warn">
          暂时无法获取游戏版本。可下载已有缓存，或稍后重新检查。
        </Alert>
      ) : missingHash ? (
        <Alert tone="warn">
          游戏清单缺少部分文件的哈希值，可单独刷新其他文件。
        </Alert>
      ) : null}
      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}
      {state && (
        <>
          <CacheSummary state={state} />
          <ul className="divide-y divide-[var(--border-subtle)] text-xs">
            {state.files.map((file) => {
              const { name, cached, upstreamHash } = file;
              return (
                <li
                  key={name}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 py-3 first:pt-0 @min-[650px]:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)_6rem_auto] @min-[650px]:gap-x-4"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="break-all font-mono font-semibold text-[var(--ink-primary)]">
                      {name}
                    </span>
                    <CacheStatus {...file} gameVersion={state.gameVersion} />
                    {cached && (
                      <span className="break-all font-mono text-[11px] text-[var(--ink-secondary)]">
                        {versionLabel(cached.version)}
                      </span>
                    )}
                  </div>
                  <div className="col-start-1 row-start-2 min-w-0 break-all text-[var(--ink-secondary)] @min-[650px]:col-auto @min-[650px]:row-auto">
                    <span>{cached ? "哈希值" : "游戏哈希"} </span>
                    <code
                      title={cached ? `SHA-256  ${cached.sha256}` : undefined}
                    >
                      {cached?.hash ?? upstreamHash ?? "—"}
                    </code>
                    {cached && upstreamHash && upstreamHash !== cached.hash && (
                      <span className="text-[var(--status-warn)]">
                        {" "}
                        → <code>{upstreamHash}</code>
                      </span>
                    )}
                  </div>
                  <div className="col-start-2 row-start-2 text-right font-mono tabular-nums text-[var(--ink-secondary)] @min-[650px]:col-auto @min-[650px]:row-auto">
                    {cached ? formatGameAssetBytes(cached.bytes) : "—"}
                  </div>
                  <div className="col-start-2 row-start-1 flex items-center justify-end gap-1 @min-[650px]:col-auto @min-[650px]:row-auto">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`刷新 ${name}`}
                      title={`刷新 ${name}`}
                      disabled={
                        !canRefresh || (!!state.gameVersion && !upstreamHash)
                      }
                      onClick={() => void refresh(name)}
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${action === name ? "animate-spin" : ""}`}
                      />
                    </Button>
                    <Button
                      size="icon"
                      variant="secondary"
                      aria-label={`下载 ${name}`}
                      title={`下载 ${name}`}
                      disabled={!cached || busy}
                      onClick={() => void download(file)}
                    >
                      {action === `download-${name}` ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] pt-3 text-xs leading-5 text-[var(--ink-secondary)]">
            {state.runtime?.enabled ? (
              <>
                <p>
                  新开的 H5
                  窗口优先使用同版文件，版本不符或校验失败时回退官方源。
                </p>
                <p className="tabular-nums">
                  本次服务启动以来 · 发送 {state.runtime.delivered} 次 ·
                  浏览器复用 {state.runtime.revalidated} 次 · 未命中{" "}
                  {state.runtime.missed} 次
                </p>
              </>
            ) : (
              <p>
                JSC 文件仅供管理员下载。开启 GAME_ASSETS_H5_FILE_CACHE
                后，授权的 H5 窗口可优先使用同版缓存。
              </p>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}
