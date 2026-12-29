import { useEffect, useRef, useState } from "react";
import {
  Database,
  FolderSync,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  UploadCloud,
  XCircle,
} from "lucide-react";
import type {
  GameAssetCleanup,
  GameAssetJob,
  GameAssetRemoteSyncRequest,
  GameAssetUpstream,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { ApiClientError } from "@/lib/api-client";
import {
  cancelAdminGameAssetJob,
  executeAdminGameAssetCleanup,
  fetchAdminGameAssetDiff,
  fetchAdminGameAssetJob,
  fetchAdminGameAssetsUpstream,
  previewAdminGameAssetCleanup,
  publishAdminGameAssetRelease,
  revokeAdminGameAssetRelease,
  rollbackAdminGameAssetRelease,
  startAdminGameAssetImport,
  startAdminGameAssetRemoteSync,
  startAdminGameAssetVerify,
  toggleAdminGameAssetMapping,
  toggleAdminGameAssetVariants,
  useAdminGameAssetsQuery,
  type GameAssetDiff,
} from "@/features/admin/api";
import {
  GameAssetsCleanupPreviewPanel,
  GameAssetsDiffDialog,
  GameAssetsJobsPanel,
} from "./game-assets/GameAssetsJobsAndDialogs";
import { GameAssetsReleasesTable } from "./game-assets/GameAssetsReleasesTable";
import { GameFileCachePanel } from "./game-assets/GameFileCachePanel";
import { GameAssetsRemoteSyncPanel } from "./game-assets/GameAssetsRemoteSyncPanel";
import {
  JOB_OP_LABELS,
  JOB_STATE_META,
  buildCleanupFinishedNotice,
  buildJobFinishedNotice,
  describeGameAssetReleaseId,
  formatGameAssetBytes,
  isGameAssetJobActive,
  resolveGameAssetError,
  type GameAssetNotice,
} from "./game-assets/gameAssetsViewModel";

interface GameAssetsAdminSectionProps {
  enabled: boolean;
}

export function GameAssetsAdminSection({
  enabled,
}: GameAssetsAdminSectionProps) {
  const stateQuery = useAdminGameAssetsQuery(enabled);
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<GameAssetNotice | null>(null);

  const [trackedJob, setTrackedJob] = useState<GameAssetJob | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const [diffModal, setDiffModal] = useState<GameAssetDiff | null>(null);
  const [cleanupPreview, setCleanupPreview] = useState<GameAssetCleanup | null>(
    null,
  );
  const [upstream, setUpstream] = useState<GameAssetUpstream | null>(null);

  const state = stateQuery.data;

  useEffect(() => {
    if (state && state.sources.length > 0 && !selectedSourceId) {
      setSelectedSourceId(state.sources[0]!);
    }
  }, [state, selectedSourceId]);

  const activeJob =
    (trackedJob && isGameAssetJobActive(trackedJob) ? trackedJob : null) ??
    state?.jobs.find((job) => isGameAssetJobActive(job)) ??
    null;

  useEffect(() => {
    if (!activeJob) {
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    pollTimerRef.current = window.setTimeout(() => {
      void fetchAdminGameAssetJob(activeJob.jobId, controller.signal)
        .then((next) => {
          if (cancelled) return;
          setTrackedJob(next);
          if (!isGameAssetJobActive(next)) {
            void stateQuery.refetch();
            setNotice(buildJobFinishedNotice(next));
          }
        })
        .catch(() => {
          // Next manual refresh can inspect jobs list
        });
    }, 1500);

    return () => {
      cancelled = true;
      controller.abort();
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [activeJob, stateQuery]);

  const handleError = (error: unknown, label: string) => {
    const resolved = resolveGameAssetError(error, label);
    if (resolved.shouldRefetch) void stateQuery.refetch();
    if (resolved.shouldClearCleanupPreview) setCleanupPreview(null);
    setNotice(resolved.notice);
  };

  const runAction = async (
    actionKey: string,
    label: string,
    fn: () => Promise<void>,
  ) => {
    setNotice(null);
    setBusyAction(actionKey);
    try {
      await fn();
    } catch (error) {
      handleError(error, label);
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleMapping = (nextEnabled: boolean) => {
    if (!state) return;
    if (nextEnabled && !state.current) {
      setNotice({
        tone: "warn",
        message: "请先在下方版本列表点击「发布」一个候选版，再开启资源分发。",
      });
      return;
    }
    void runAction("mapping", "切换资源分发", async () => {
      await toggleAdminGameAssetMapping(state.revision, nextEnabled);
      await stateQuery.refetch();
      setNotice({
        tone: nextEnabled ? "ok" : "warn",
        message: nextEnabled
          ? "已开启资源分发。"
          : "已关闭资源分发，游戏自动回退原路径。",
      });
    });
  };

  const handleToggleVariants = (nextVariants: boolean) => {
    if (!state) return;
    void runAction("variants-mapping", "切换 KTX2 加速", async () => {
      await toggleAdminGameAssetVariants(state.revision, nextVariants);
      await stateQuery.refetch();
      setNotice({
        tone: nextVariants ? "ok" : "warn",
        message: nextVariants
          ? "已开启 KTX2 压缩贴图加速。"
          : "已关闭 KTX2，仅使用原图共享分发。",
      });
    });
  };

  const handleInspectUpstream = () => {
    void runAction("upstream", "检查上游更新", async () => {
      const result = await fetchAdminGameAssetsUpstream();
      setUpstream(result);
      setNotice({
        tone: "info",
        message: `上游 ${result.codeVersion}：共 ${result.totalBundles} 个分包，${result.changedCount} 项有更新。`,
      });
    });
  };

  const handleStartRemoteSync = (input: GameAssetRemoteSyncRequest) => {
    void runAction("remote-sync", "同步候选版", async () => {
      const job = await startAdminGameAssetRemoteSync(input);
      setTrackedJob(job);
      await stateQuery.refetch();
      setNotice({
        tone: "info",
        message: `已开始同步 ${input.bundles.length} 个分包，完成后请在下方核对并发布。`,
      });
    });
  };

  const handleImportSource = () => {
    if (!selectedSourceId) return;
    void runAction("import", "导入本地来源", async () => {
      const job = await startAdminGameAssetImport(selectedSourceId);
      setTrackedJob(job);
      await stateQuery.refetch();
      setNotice({
        tone: "info",
        message: `已开始导入「${selectedSourceId}」生成候选版。`,
      });
    });
  };

  const handleVerifyRelease = (releaseId: string, repair: boolean) => {
    void runAction(
      `${repair ? "repair" : "verify"}:${releaseId}`,
      repair ? "修复版本" : "复验版本",
      async () => {
        const job = await startAdminGameAssetVerify(releaseId, repair);
        setTrackedJob(job);
        await stateQuery.refetch();
        setNotice({
          tone: "info",
          message: `已启动「${releaseId}」${repair ? "修复" : "复验"}任务。`,
        });
      },
    );
  };

  const handleCancelJob = (jobId: string) => {
    void runAction(`cancel:${jobId}`, "取消任务", async () => {
      const job = await cancelAdminGameAssetJob(jobId);
      setTrackedJob(job);
      await stateQuery.refetch();
      setNotice({
        tone: "warn",
        message: `已请求取消任务（${JOB_STATE_META[job.state].label}）。`,
      });
    });
  };

  const handleShowDiff = (releaseId: string) => {
    void runAction(`diff:${releaseId}`, "查看分包差异", async () => {
      setDiffModal(await fetchAdminGameAssetDiff(releaseId));
    });
  };

  const handlePublish = (releaseId: string) => {
    if (!state) return;
    void runAction(`publish:${releaseId}`, "发布版本", async () => {
      await publishAdminGameAssetRelease(releaseId, state.revision);
      await stateQuery.refetch();
      setCleanupPreview(null);
      setNotice({
        tone: "ok",
        message: `已发布版本「${releaseId}」，新开游戏窗口即生效。`,
      });
    });
  };

  const handleRevoke = (releaseId: string) => {
    if (!state) return;
    void runAction(`revoke:${releaseId}`, "撤回版本", async () => {
      await revokeAdminGameAssetRelease(releaseId, state.revision);
      await stateQuery.refetch();
      setCleanupPreview(null);
      setNotice({
        tone: "warn",
        message: `已撤回版本「${releaseId}」。`,
      });
    });
  };

  const handleRollback = () => {
    if (!state) return;
    void runAction("rollback", "回退版本", async () => {
      await rollbackAdminGameAssetRelease(state.revision);
      await stateQuery.refetch();
      setCleanupPreview(null);
      setNotice({ tone: "warn", message: "已回退至上一版本。" });
    });
  };

  const handlePreviewCleanup = () => {
    void runAction("cleanup-preview", "预览清理空间", async () => {
      setCleanupPreview(await previewAdminGameAssetCleanup());
    });
  };

  const handleExecuteCleanup = () => {
    if (!cleanupPreview) return;
    const planId = cleanupPreview.planId;
    void runAction("cleanup-exec", "执行清理", async () => {
      const done = await executeAdminGameAssetCleanup(planId);
      setCleanupPreview(null);
      await stateQuery.refetch();
      setNotice(buildCleanupFinishedNotice(done));
    });
  };

  const busy = busyAction !== null;
  const currentMeta = describeGameAssetReleaseId(state?.current);
  const previousMeta = describeGameAssetReleaseId(state?.previous);
  const activePct =
    activeJob && activeJob.total > 0
      ? Math.min(100, Math.round((activeJob.completed / activeJob.total) * 100))
      : null;

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {stateQuery.isError && (
        <Alert tone="danger" title="无法读取共享资源状态">
          {stateQuery.error instanceof ApiClientError
            ? stateQuery.error.message
            : "请求 /api/v1/admin/game-assets 失败"}
        </Alert>
      )}

      {stateQuery.isPending ? (
        <Panel className="p-8 text-center text-xs text-[var(--ink-muted)]">
          正在读取共享资源状态...
        </Panel>
      ) : !state ? null : (
        <>
          {/* Overview & Toggles */}
          {state.configured &&
            !state.current &&
            state.releases.some((r) => r.status === "candidate") && (
              <Alert tone="info">
                候选版本已就绪：请先在下方「版本列表」点击「发布」，再开启「资源分发」开关生效。
              </Alert>
            )}
          <Panel className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                  <Database className="h-4 w-4 text-[var(--accent-primary)]" />
                  <span>H5 共享资源中心</span>
                  <Badge tone={state.configured ? "ok" : "warn"}>
                    {state.configured ? "已配置" : "未配置根目录"}
                  </Badge>
                  <Badge tone={state.enabled ? "ok" : "neutral"}>
                    {state.enabled ? "分发开启" : "分发关闭"}
                  </Badge>
                  {state.enabled && (
                    <Badge tone={state.variantsEnabled ? "ok" : "neutral"}>
                      {state.variantsEnabled ? "KTX2 开启" : "仅原图"}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-[var(--ink-secondary)]">
                  支持公开静态图片与 KTX2 压缩贴图加速，未命中或异常时自动回退原路径。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label
                  className="flex items-center gap-2 text-xs text-[var(--ink-secondary)]"
                  title={!state.current && !state.enabled ? "请先发布一个版本" : undefined}
                >
                  <span>资源分发</span>
                  <Switch
                    checked={state.enabled}
                    disabled={
                      !state.configured ||
                      (!state.enabled && !state.current) ||
                      busy
                    }
                    onCheckedChange={handleToggleMapping}
                    label="切换 H5 共享资源分发"
                  />
                </label>
                <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)]">
                  <span>KTX2 加速</span>
                  <Switch
                    checked={state.variantsEnabled}
                    disabled={!state.configured || !state.enabled || busy}
                    onCheckedChange={handleToggleVariants}
                    label="切换 KTX2 压缩贴图加速"
                  />
                </label>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={stateQuery.isFetching}
                  onClick={() => void stateQuery.refetch()}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${stateQuery.isFetching ? "animate-spin" : ""}`}
                  />
                  刷新
                </Button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 font-mono text-xs tabular-nums">
              <div className="rounded-[12px] bg-[var(--surface-fill)]/55 p-3 space-y-1">
                <div className="font-sans text-[11px] text-[var(--ink-muted)]">
                  当前版本
                </div>
                <div className="font-semibold text-[var(--ink-primary)] break-all">
                  {currentMeta.codeVersion ?? state.current ?? "未发布"}
                </div>
                {currentMeta.codeVersion && state.current && (
                  <div className="text-[10px] text-[var(--ink-muted)] break-all">
                    {state.current}
                  </div>
                )}
                <div className="text-[11px] text-[var(--ink-secondary)] break-all">
                  上一版：{previousMeta.codeVersion ?? state.previous ?? "—"}
                </div>
              </div>
              <div className="rounded-[12px] bg-[var(--surface-fill)]/55 p-3 space-y-1">
                <div className="font-sans text-[11px] text-[var(--ink-muted)]">
                  对象存储
                </div>
                <div className="font-semibold text-[var(--ink-primary)]">
                  {state.objects} 个 · {formatGameAssetBytes(state.bytes)}
                </div>
                <div className="text-[11px] text-[var(--ink-secondary)]">
                  磁盘可用 {formatGameAssetBytes(state.freeBytes)}
                </div>
              </div>
              <div className="rounded-[12px] bg-[var(--surface-fill)]/55 p-3 space-y-1">
                <div className="font-sans text-[11px] text-[var(--ink-muted)]">
                  命中统计
                </div>
                <div className="font-semibold text-[var(--ink-primary)]">
                  命中 {state.delivery.allowed} · 未命中 {state.delivery.missed}
                </div>
                <div className="text-[11px] text-[var(--ink-secondary)]">
                  累计流量 {formatGameAssetBytes(state.delivery.allowedBytes)}
                </div>
              </div>
              <div className="rounded-[12px] bg-[var(--surface-fill)]/55 p-3 space-y-1.5">
                <div className="font-sans text-[11px] text-[var(--ink-muted)]">
                  版本运维
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!state.previous || busy}
                    onClick={handleRollback}
                  >
                    <RotateCcw className="h-3 w-3" />
                    回退
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!state.configured || busy}
                    onClick={handlePreviewCleanup}
                  >
                    <Trash2 className="h-3 w-3" />
                    清理
                  </Button>
                </div>
              </div>
            </div>

            {state.sources.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
                <FolderSync className="h-4 w-4 text-[var(--accent-primary)]" />
                <span className="text-xs font-medium text-[var(--ink-primary)]">
                  本地来源导入：
                </span>
                <select
                  aria-label="选择本地来源"
                  value={selectedSourceId}
                  disabled={busy}
                  onChange={(e) => setSelectedSourceId(e.target.value)}
                  className="h-8 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 font-mono text-xs text-[var(--ink-primary)]"
                >
                  {state.sources.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!selectedSourceId || busy}
                  onClick={handleImportSource}
                >
                  <UploadCloud className="h-3.5 w-3.5" />
                  {busyAction === "import" ? "导入中..." : "导入候选版"}
                </Button>
              </div>
            )}
          </Panel>

          {/* Active Job Live Progress Banner */}
          {activeJob && (
            <Panel className="border border-[var(--accent-primary)]/35 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink-primary)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
                  <span>
                    {JOB_OP_LABELS[activeJob.operation]} ·{" "}
                    <code className="font-mono">{activeJob.target}</code>
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
                    {activeJob.completed}/{activeJob.total}
                    {activePct !== null ? ` (${activePct}%)` : ""}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy || activeJob.state === "cancelling"}
                  onClick={() => handleCancelJob(activeJob.jobId)}
                >
                  <XCircle className="h-3 w-3" />
                  {activeJob.state === "cancelling" ? "取消中..." : "取消任务"}
                </Button>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-fill)]">
                <div
                  className="h-full rounded-full bg-[var(--accent-primary)] transition-all duration-300"
                  style={{ width: `${activePct ?? 15}%` }}
                />
              </div>
            </Panel>
          )}

          <GameFileCachePanel
            enabled={enabled}
            configured={state.configured}
            remoteSyncEnabled={state.remoteSyncEnabled}
          />

          <GameAssetsRemoteSyncPanel
            state={state}
            upstream={upstream}
            busyAction={busyAction}
            onInspectUpstream={handleInspectUpstream}
            onStartRemoteSync={handleStartRemoteSync}
          />

          {cleanupPreview && (
            <GameAssetsCleanupPreviewPanel
              plan={cleanupPreview}
              busy={busy}
              onDismiss={() => setCleanupPreview(null)}
              onExecute={handleExecuteCleanup}
            />
          )}

          <GameAssetsReleasesTable
            currentReleaseId={state.current}
            releases={state.releases}
            busy={busy}
            onShowDiff={handleShowDiff}
            onVerify={handleVerifyRelease}
            onPublish={handlePublish}
            onRevoke={handleRevoke}
          />

          <GameAssetsJobsPanel
            jobs={state.jobs}
            busy={busy}
            onCancelJob={handleCancelJob}
          />
        </>
      )}

      <GameAssetsDiffDialog
        diff={diffModal}
        onClose={() => setDiffModal(null)}
      />
    </div>
  );
}
