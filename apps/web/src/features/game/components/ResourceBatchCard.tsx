import { useCallback, useEffect, useRef, useState } from "react";
import { rodSummary } from "../monthly/monthlyBatch";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Layers,
  RefreshCw,
  SearchCheck,
  ShieldAlert,
  Square,
} from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import {
  fetchLatestResourceBatchRaw,
  fetchResourceBatchByIdRaw,
  startResourceBatchRaw,
  stopResourceBatchRaw,
  verifyResourceBatchRaw,
} from "@/features/game/api";
import {
  BATCH_RESOURCE_LABELS,
  createInitialResourceBatchState,
  createResourceBatchController,
  formatFishingLineSummary,
  formatResourceBatchActionLabel,
  formatShanghaiYearMonth,
  formatVerificationFishingSummary,
  getResourceBatchReasonMeta,
  isActiveResourceBatchStatus,
  isMonthlyProgressUnknown,
  isTerminalResourceBatchStatus,
  RESOURCE_BATCH_STATUS_META,
  type ResourceBatch,
  type ResourceBatchController,
  type ResourceBatchViewState,
} from "@/features/game/resourceBatches";
import { OperationLogsSection } from "@/features/task-control/components/OperationLogsSection";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";
import { getBatchTeamSlotId } from "@/features/game/arena/arenaBatchFormat";

/**
 * Receipt binding shared by every C3 entry (desktop panels + 390px quick modal).
 * `suspended` means a 400/401/404 cleared the batch: the receipts list must be
 * unmounted (aborting in-flight requests, dropping rows and pagination) and
 * must not silently fall back to an unfiltered query.
 */
export interface ResourceBatchReceiptsBinding {
  batchId: string;
  clearDateToken: number;
  refreshToken: number;
  suspended: boolean;
  /** Number of times a batch was bound (start, recover, latest switch, view). */
  bindSeq: number;
}

const INITIAL_RECEIPTS_BINDING: ResourceBatchReceiptsBinding = {
  batchId: "",
  clearDateToken: 0,
  refreshToken: 0,
  suspended: false,
  bindSeq: 0,
};

export function useResourceBatchController(options: {
  roleId: string;
  onBatchStarted?: (batch: ResourceBatch) => void;
  onBatchTerminal?: (batch: ResourceBatch) => void;
}) {
  const { roleId, onBatchStarted, onBatchTerminal } = options;
  const [viewState, setViewState] = useState<ResourceBatchViewState>(() =>
    createInitialResourceBatchState(roleId)
  );
  const [receipts, setReceipts] = useState<ResourceBatchReceiptsBinding>(
    INITIAL_RECEIPTS_BINDING
  );
  const suspendedRef = useRef(false);
  const controllerRef = useRef<ResourceBatchController | null>(null);
  const callbacksRef = useRef({ onBatchStarted, onBatchTerminal });
  callbacksRef.current = { onBatchStarted, onBatchTerminal };

  const bindReceipts = useCallback((batchId: string) => {
    suspendedRef.current = false;
    setReceipts((prev) => ({
      batchId,
      clearDateToken: prev.clearDateToken + 1,
      refreshToken: prev.refreshToken + 1,
      suspended: false,
      bindSeq: prev.bindSeq + 1,
    }));
  }, []);

  const clearReceiptsFilter = useCallback(() => {
    setReceipts((prev) => ({ ...prev, batchId: "" }));
  }, []);

  const refreshReceipts = useCallback(() => {
    setReceipts((prev) =>
      prev.suspended ? prev : { ...prev, refreshToken: prev.refreshToken + 1 }
    );
  }, []);

  useEffect(() => {
    suspendedRef.current = false;
    setReceipts((prev) => ({
      ...INITIAL_RECEIPTS_BINDING,
      clearDateToken: prev.clearDateToken,
      refreshToken: prev.refreshToken,
    }));
    const controller = createResourceBatchController({
      initialRoleId: roleId,
      fetchLatest: fetchLatestResourceBatchRaw,
      fetchById: fetchResourceBatchByIdRaw,
      startBatch: startResourceBatchRaw,
      stopBatch: stopResourceBatchRaw,
      verifyBatch: verifyResourceBatchRaw,
      onStateChange: setViewState,
      onBatchStarted: (batch) => {
        bindReceipts(batch.batchId);
        callbacksRef.current.onBatchStarted?.(batch);
      },
      onBatchTerminal: (batch) => {
        if (!suspendedRef.current) {
          // Always follow the batch that just finished, never an older filter.
          setReceipts((prev) => ({
            ...prev,
            batchId: batch.batchId,
            refreshToken: prev.refreshToken + 1,
          }));
        }
        callbacksRef.current.onBatchTerminal?.(batch);
      },
      onLatestResolved: (batch, info) => {
        if (info.recoveredPending) return; // already bound via onBatchStarted
        if (suspendedRef.current) {
          // Visibility restored: reload strictly by the valid role / batch.
          if (batch) {
            bindReceipts(batch.batchId);
          } else {
            suspendedRef.current = false;
            setReceipts((prev) => ({
              ...prev,
              batchId: "",
              suspended: false,
              refreshToken: prev.refreshToken + 1,
            }));
          }
          return;
        }
        if (batch && info.previousBatchId && batch.batchId !== info.previousBatchId) {
          bindReceipts(batch.batchId);
          return;
        }
        if (batch) {
          setReceipts((prev) =>
            prev.batchId && prev.batchId !== batch.batchId
              ? {
                  batchId: batch.batchId,
                  clearDateToken: prev.clearDateToken + 1,
                  refreshToken: prev.refreshToken + 1,
                  suspended: false,
                  bindSeq: prev.bindSeq + 1,
                }
              : prev
          );
        } else if (info.previousBatchId) {
          setReceipts((prev) =>
            prev.batchId === info.previousBatchId
              ? { ...prev, batchId: "", refreshToken: prev.refreshToken + 1 }
              : prev
          );
        }
      },
      onDataCleared: () => {
        suspendedRef.current = true;
        setReceipts((prev) => ({ ...prev, batchId: "", suspended: true }));
      },
    });
    controllerRef.current = controller;
    setViewState(controller.getState());
    if (roleId) {
      void controller.loadLatest();
    }
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [roleId, bindReceipts]);

  return {
    viewState,
    controllerRef,
    receipts,
    bindReceipts,
    clearReceiptsFilter,
    refreshReceipts,
  };
}

export function ResourceBatchReceiptsSlot({
  roleId,
  receipts,
  onClearExternalFilter,
  compact = false,
  title,
}: {
  roleId: string;
  receipts: ResourceBatchReceiptsBinding;
  onClearExternalFilter: () => void;
  compact?: boolean;
  title: string;
}) {
  if (receipts.suspended) {
    return (
      <div
        role="status"
        aria-label="操作回执已清除"
        className="min-w-0 max-w-full rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-fill)]/45 px-3.5 py-3 text-[12px] leading-relaxed text-[var(--ink-secondary)]"
      >
        <div className="font-semibold text-[var(--ink-primary)]">{title}</div>
        登录已失效或目标角色/批次不可见，已清除本区回执、批次筛选与分页。恢复后请在上方点击「刷新最近批次」，将按有效角色和批次重新加载。
      </div>
    );
  }
  return (
    <OperationLogsSection
      roleId={roleId}
      batchIdFilter={receipts.batchId}
      clearDateToken={receipts.clearDateToken}
      onClearExternalFilter={onClearExternalFilter}
      refreshToken={receipts.refreshToken}
      compact={compact}
      title={title}
    />
  );
}

export interface ResourceBatchCardProps {
  roleId: string;
  roleName?: string;
  state: ResourceBatchViewState;
  compact?: boolean;
  onRefreshLatest: () => void;
  onConfirmStart: () => void;
  onCancelConfirmation: () => void;
  onRecoverPendingStart: () => void;
  onDismissPendingStart: () => void;
  onStopBatch: () => void;
  onVerifyBatch: () => void;
  onViewReceipts: (batchId: string) => void;
}

export function ResourceBatchCard({
  roleId,
  roleName,
  state,
  compact = false,
  onRefreshLatest,
  onConfirmStart,
  onCancelConfirmation,
  onRecoverPendingStart,
  onDismissPendingStart,
  onStopBatch,
  onVerifyBatch,
  onViewReceipts,
}: ResourceBatchCardProps) {
  const batch = state.roleId === roleId ? state.batch : null;
  const verification =
    state.roleId === roleId &&
    batch &&
    state.verification &&
    state.verification.batchId === batch.batchId
      ? state.verification
      : null;
  const verificationStale = Boolean(verification && state.verificationStale);
  const verifyingThisBatch = Boolean(
    batch && state.verifying && state.verifyingBatchId === batch.batchId
  );
  const confirmation =
    state.roleId === roleId &&
    state.confirmation &&
    state.confirmation.roleId === roleId
      ? state.confirmation
      : null;
  const pendingStart =
    state.roleId === roleId &&
    state.pendingStart &&
    state.pendingStart.roleId === roleId
      ? state.pendingStart
      : null;

  const statusMeta = batch ? RESOURCE_BATCH_STATUS_META[batch.status] : null;
  const reasonMeta = batch ? getResourceBatchReasonMeta(batch) : null;
  const isMonthly = batch?.action.actionId === "monthly.fill";
  const monthlyUnknown = batch ? isMonthlyProgressUnknown(batch) : false;
  const batchActive = batch ? isActiveResourceBatchStatus(batch.status) : false;
  const teamSlotId = batch ? getBatchTeamSlotId(batch.action) : undefined;
  const showTeamSlot = teamSlotId !== undefined;
  const batchMonth = batch ? formatShanghaiYearMonth(batch.startedAt) : null;
  const verifyMonth = verification
    ? formatShanghaiYearMonth(verification.checkedAt)
    : null;
  const showCrossMonthComparison = Boolean(
    batch &&
      isMonthly &&
      (batch.reason === "period_changed" ||
        (batchMonth && verifyMonth && batchMonth !== verifyMonth))
  );

  const Wrapper = compact ? "section" : Panel;
  const wrapperClass = compact
    ? "min-w-0 max-w-full rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5 space-y-3"
    : "min-w-0 max-w-full p-4 space-y-3.5";

  return (
    <Wrapper className={wrapperClass} aria-label="资源批次执行与核对">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Layers
            className="h-4 w-4 shrink-0 text-[var(--accent-primary)]"
            aria-hidden="true"
          />
          <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
            长批次执行状态与核对
          </h3>
          {batch && statusMeta && (
            <Badge tone={statusMeta.badgeTone} className="text-[11px]">
              {batch?.lines.some((line) => line.reconciledAt) ? "已停止 · 已核对" : statusMeta.label}
            </Badge>
          )}
          {batch && (
            <span
              className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums"
              title={`batchId: ${batch.batchId} / requestId: ${batch.requestId}`}
            >
              #{batch.batchId.slice(0, 8)} · v{batch.version}
            </span>
          )}
          {state.pollStale && batch && (
            <Badge tone="warn" className="text-[10px]">
              状态待刷新
            </Badge>
          )}
        </div>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={state.loading || state.polling || state.starting}
          onClick={onRefreshLatest}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${
              state.loading || state.polling ? "animate-spin" : ""
            }`}
            aria-hidden="true"
          />
          {batch && isActiveResourceBatchStatus(batch.status)
            ? "刷新状态"
            : "刷新最近批次"}
        </Button>
      </div>

      {/* Confirmation step before POST /resource-batches */}
      {confirmation && (
        <div
          role="region"
          aria-label="确认发起资源批次"
          className="rounded-[12px] border border-[var(--accent-primary)]/45 bg-[var(--accent-soft)]/35 p-3.5 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
              确认发起后台资源批次
            </span>
            <span className="font-mono text-[10px] text-[var(--ink-muted)]">
              请求号 #{confirmation.requestId.slice(0, 8)}
            </span>
          </div>
          <div className="rounded-[10px] bg-[var(--surface-panel)] px-3 py-2 text-[12px] space-y-1">
            {roleName && (
              <div className="text-[var(--ink-secondary)]">
                目标角色：
                <strong className="text-[var(--ink-primary)]">{roleName}</strong>
              </div>
            )}
            <div className="font-medium text-[var(--ink-primary)]">
              {confirmation.label}
            </div>
          </div>
          <ul className="list-disc pl-4 space-y-1 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
            <li>确认后将在服务端持久化运行，离开或关闭页面后仍会继续执行。</li>
            <li>
              执行过程会连接游戏服（可能触发顶号）；按组提交（每组至多 10 次，竞技场每组 1 次），中途可随时点击「停止」。
            </li>
            <li>发生异常时将立即停止且禁止自动重发，后续可按本批次回读核对。</li>
          </ul>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={state.starting}
              onClick={onCancelConfirmation}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={state.starting}
              onClick={onConfirmStart}
            >
              {state.starting ? "正在提交..." : "确认发起批次"}
            </Button>
          </div>
        </div>
      )}

      {/* Lost start response recovery banner */}
      {pendingStart && (
        <div
          role="alert"
          className="rounded-[12px] border border-[var(--status-warn)]/40 bg-[var(--status-warn-soft)]/55 p-3 space-y-2 text-[12px]"
        >
          <div className="flex items-start gap-2 font-semibold text-[var(--status-warn)]">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              启动响应丢失 · 已锁定同角色重复提交（原请求号 #
              {pendingStart.requestId.slice(0, 8)}）
            </span>
          </div>
          <div className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
            待确认操作：{pendingStart.label}。请先按原请求号查询服务端是否已受理，禁止换号重发或回退到同步动作。
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={state.recovering}
              onClick={onRecoverPendingStart}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${state.recovering ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {state.recovering ? "查询原请求号中..." : "按原请求号查询状态"}
            </Button>
            {pendingStart.notFoundOnce && !pendingStart.serverAcknowledged && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={state.recovering}
                onClick={onDismissPendingStart}
              >
                确认未受理，解除锁定
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Notice & Errors */}
      {state.notice && (
        <div role="status" aria-live="polite">
          <Alert tone={state.notice.tone}>{state.notice.message}</Alert>
        </div>
      )}
      {state.error && (
        <Alert tone="danger">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{state.error}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={state.loading || state.polling}
              onClick={onRefreshLatest}
            >
              重试刷新
            </Button>
          </div>
        </Alert>
      )}

      {/* Body */}
      {state.loading && !batch ? (
        <div className="rounded-[12px] bg-[var(--surface-fill)]/45 px-3.5 py-4 text-center text-[12px] text-[var(--ink-muted)]">
          正在读取本站最近资源批次（不连接游戏服）...
        </div>
      ) : !batch ? (
        <div className="rounded-[12px] bg-[var(--surface-fill)]/45 px-3.5 py-3 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
          当前角色暂无近期资源批次记录（本查询仅读本站数据，不连接游戏服）。选择上方资源操作并确认后即可在此实时跟踪长批次进度、主动停止或回读核对。
        </div>
      ) : (
        <div className="space-y-3">
          {/* Batch metadata header */}
          <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-fill)]/35 px-3 py-2.5 space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-[var(--ink-primary)]">
                <span>{formatResourceBatchActionLabel(batch.action)}</span>
                {showTeamSlot && teamSlotId !== undefined && (
                  <Badge tone="neutral" className="font-mono text-[10px]">
                    卡槽 {teamSlotId} 号槽
                  </Badge>
                )}
              </div>
              <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                更新于 {formatShanghaiDateTime(batch.updatedAt)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
              <span>开始：{formatShanghaiDateTime(batch.startedAt)}</span>
              <span>批次：{batch.batchId.slice(0, 8)}</span>
              <span>请求：{batch.requestId.slice(0, 8)}</span>
              {isActiveResourceBatchStatus(batch.status) && (
                <span>
                  {state.pollDelayMs > 2000
                    ? `轮询退避中（每 ${Math.round(state.pollDelayMs / 1000)} 秒）`
                    : "每 2 秒自动读取本站状态"}
                </span>
              )}
            </div>
          </div>

          {/* Stopping hint */}
          {batch.status === "stopping" && (
            <Alert tone="warn" title="正在停止收尾">
              已禁止发起下一组消耗，正在等待当前已发出的一组回读收尾（如切换过阵容将尝试恢复原卡槽）。请勿重复提交新批次。
            </Alert>
          )}

          {/* Reason detail (failed / stopped) */}
          {reasonMeta && (
            <Alert tone={reasonMeta.tone} title={reasonMeta.title}>
              <div className="space-y-1">
                <div>{reasonMeta.detail}</div>
                {batch.reason === "lineup_unconfirmed" && (
                  <div className="font-semibold">
                    重要提醒：请立即检查当前激活卡槽，确认无误后再进行后续挑战或调度。
                  </div>
                )}
                {batch.reason === "period_changed" && (
                  <div className="font-semibold">
                    跨日/跨月提示：原批次开始于{" "}
                    <span className="font-mono">
                      {formatShanghaiDateTime(batch.startedAt)}
                    </span>
                    （所属月份{" "}
                    <span className="font-mono">{batchMonth ?? "原月"}</span>
                    ）；点击「回读核对」将独立展示当前周期状态，请勿跨日或跨月混算。
                  </div>
                )}
              </div>
            </Alert>
          )}

          {/* Monthly progress summary (original batch month) */}
          {isMonthly && (
            <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3 space-y-1.5 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-semibold text-[var(--ink-primary)]">
                  原批次月度进度
                  {batchMonth ? `（${batchMonth}）` : ""}
                </span>
                {monthlyUnknown ? (
                  <Badge tone={batchActive ? "neutral" : "warn"} className="text-[10px]">
                    {batchActive ? "初查中（进度未知）" : "未取得进度"}
                  </Badge>
                ) : (
                  <Badge tone="neutral" className="font-mono text-[10px]">
                    目标 320 / 240
                  </Badge>
                )}
              </div>
              {batch.initial && batch.progress ? (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 font-mono text-[11px] tabular-nums">
                  <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-secondary)]">月度钓鱼</span>
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {batch.initial.fish} → {batch.progress.fish} / 320
                    </span>
                  </div>
                  <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-[var(--ink-secondary)]">月度竞技场</span>
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {batch.initial.arena} → {batch.progress.arena} / 240
                    </span>
                  </div>
                </div>
              ) : batchActive ? (
                <div className="text-[11px] text-[var(--ink-muted)]">
                  正在初查本月钓鱼与竞技场起始进度，确认后将计算本次计划与剩余次数。
                </div>
              ) : (
                <div className="text-[11px] text-[var(--ink-secondary)]">
                  批次在取得本月起始进度前已结束，未取得进度；计划与剩余次数保持未知。如需了解当前进度，请手动点击「回读核对」并查看本批回执。
                </div>
              )}
            </div>
          )}

          {/* Lines breakdown: strictly separating completed / unconfirmed / remaining / inventory balance */}
          <div className="space-y-2.5">
            {batch.lines.map((line) => {
              const resourceLabel = BATCH_RESOURCE_LABELS[line.key];
              const isAtGoalZero = line.planned === 0;
              const isPlanUnknown = line.planned === null;
              return (
                <div
                  key={line.key}
                  className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                      {resourceLabel}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isPlanUnknown && (
                        <Badge tone="neutral" className="text-[10px]">
                          {batchActive ? "初查中 · 计划未知" : "未取得进度 · 计划未知"}
                        </Badge>
                      )}
                      {isAtGoalZero && (
                        <Badge tone="ok" className="text-[10px]">
                          {batch.action.actionId === "monthly.fill" && batch.action.monthEnd ? "今日无需补齐" : "已达目标 · 计划 0（无消耗）"}
                        </Badge>
                      )}
                      {line.unconfirmed > 0 && (
                        <Badge tone="danger" className="font-mono text-[10px] tabular-nums">
                          待核对 {line.unconfirmed}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Counts: planned, completed, unconfirmed, remaining (unsent) */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono tabular-nums">
                    <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5">
                      <div className="text-[10px] text-[var(--ink-muted)]">
                        计划次数
                      </div>
                      <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                        {line.planned === null ? "未知" : line.planned}
                      </div>
                    </div>
                    <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5">
                      <div className="text-[10px] text-[var(--ink-muted)]">
                        已确认完成
                      </div>
                      <div className="text-[13px] font-semibold text-[var(--status-ok)]">
                        {line.completed}
                      </div>
                    </div>
                    <div
                      className={`rounded-[8px] px-2.5 py-1.5 ${
                        line.unconfirmed > 0
                          ? "bg-[var(--status-danger-soft)]/70"
                          : "bg-[var(--surface-fill)]/55"
                      }`}
                    >
                      <div className="text-[10px] text-[var(--ink-muted)]">
                        待核对（已发出）
                      </div>
                      <div
                        className={`text-[13px] font-semibold ${
                          line.unconfirmed > 0
                            ? "text-[var(--status-danger)]"
                            : "text-[var(--ink-primary)]"
                        }`}
                      >
                        {line.unconfirmed}
                      </div>
                    </div>
                    <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5">
                      <div className="text-[10px] text-[var(--ink-muted)]">
                        未发送次数
                      </div>
                      <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                        {line.remaining === null ? "未知" : line.remaining}
                      </div>
                    </div>
                  </div>

                  {line.rodsReturned && <div className="text-[12px] font-semibold text-[var(--accent-primary)]">{rodSummary(line)}</div>}
                  {(() => {
                    const fishingSummary = formatFishingLineSummary(line);
                    if (!fishingSummary) return null;
                    return (
                      <div className="rounded-[8px] border border-[var(--accent-primary)]/30 bg-[var(--accent-soft)]/25 px-2.5 py-2 text-[11px] space-y-1">
                        <div className="font-semibold text-[var(--ink-primary)]">
                          {line.rodsReturned ? "普通钓鱼已确认 " + line.completed + " 次" : "普通钓鱼免费与实扣统计 · " + fishingSummary.headline}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10px] text-[var(--ink-secondary)] tabular-nums">
                          <span>上海日期：{fishingSummary.date}</span>
                          <span>起始免费：{fishingSummary.freeBefore} 次</span>
                          <span>剩余免费：{fishingSummary.freeRemainingText}</span>
                          <span>免费完成：{fishingSummary.freeCompleted} 次</span>
                          {!line.rodsReturned && <span>实扣鱼竿：{fishingSummary.rodsUsed} 根</span>}
                          <span>钓鱼进度：{fishingSummary.progressText}</span>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Inventory balances strictly separated from unsent remaining */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-[var(--surface-fill)]/35 px-2.5 py-1.5 text-[11px]">
                    <span className="text-[var(--ink-secondary)]">
                      库存余额（与未发送次数分开）：
                    </span>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono tabular-nums text-[var(--ink-primary)]">
                      <span>
                        起始库存：
                        <strong>
                          {line.before === null
                            ? isAtGoalZero
                              ? "未读取（无需消耗）"
                              : "未读取"
                            : line.before}
                        </strong>
                      </span>
                      <span>
                        最近核对库存：
                        <strong>
                          {line.balance === null
                            ? isAtGoalZero
                              ? "未读取（无需消耗）"
                              : "未读取"
                            : line.balance}
                        </strong>
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {batch.status === "running" && (
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={state.stopping}
                onClick={onStopBatch}
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                {state.stopping ? "正在提交停止..." : "停止"}
              </Button>
            )}

            {batch.status === "stopping" && (
              <Button type="button" size="sm" variant="danger" disabled>
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                停止收尾中（等待当前组回读）
              </Button>
            )}

            {isTerminalResourceBatchStatus(batch.status) && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={verifyingThisBatch || state.loading}
                onClick={onVerifyBatch}
              >
                <SearchCheck
                  className={`h-3.5 w-3.5 ${verifyingThisBatch ? "animate-pulse" : ""}`}
                  aria-hidden="true"
                />
                {verifyingThisBatch ? "回读核对中..." : "回读核对"}
              </Button>
            )}

            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onViewReceipts(batch.batchId)}
            >
              <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
              查看本批回执
            </Button>
          </div>

          {isTerminalResourceBatchStatus(batch.status) && (
            <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
              「回读核对」仅在手动点击时连接游戏服（可能触发顶号），结果独立展示且不改写上方历史数量；未发送次数不会自动续跑。空回执不代表未执行，跨日回执可在下方取消日期限制查看。
            </p>
          )}

          {/* Verification error (keeps original batch completely intact) */}
          {state.verifyError && (
            <Alert tone="danger">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>{state.verifyError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={verifyingThisBatch || state.loading}
                  onClick={onVerifyBatch}
                >
                  重试核对
                </Button>
              </div>
            </Alert>
          )}

          {/* Independent manual verification result */}
          {verification && (
            <div
              role="region"
              aria-label="手动回读核对结果"
              className={`rounded-[12px] border p-3 space-y-2.5 text-[12px] ${
                verificationStale
                  ? "border-[var(--status-warn)]/40 bg-[var(--surface-fill)]/45"
                  : "border-[var(--status-ok)]/35 bg-[var(--status-ok-soft)]/30"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
                  {verificationStale ? (
                    <AlertTriangle
                      className="h-4 w-4 shrink-0 text-[var(--status-warn)]"
                      aria-hidden="true"
                    />
                  ) : (
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-[var(--status-ok)]"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {verificationStale
                      ? "上次成功核对结果（非实时值）"
                      : "手动回读核对结果（实时值）"}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                  {verificationStale ? "上次核对时间" : "核对时间"}：
                  {formatShanghaiDateTime(verification.checkedAt)}
                </span>
              </div>

              {verificationStale && (
                <p className="text-[11px] leading-relaxed text-[var(--status-warn)]">
                  {verifyingThisBatch
                    ? "正在重新回读核对，以下仅为上次成功核对时的数值，不代表当前库存。"
                    : "最近一次核对未成功，以下仅为上次成功核对时的数值，不代表当前库存。"}
                </p>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 font-mono text-[11px] tabular-nums">
                {verification.balances.map((row) => (
                  <div
                    key={row.key}
                    className="rounded-[8px] bg-[var(--surface-panel)] px-2.5 py-1.5 flex items-center justify-between gap-2"
                  >
                    <span className="text-[var(--ink-secondary)]">
                      {BATCH_RESOURCE_LABELS[row.key]}
                      {verificationStale ? "上次核对库存" : "当前库存"}
                    </span>
                    <strong className="text-[13px] text-[var(--ink-primary)]">
                      {row.value}
                    </strong>
                  </div>
                ))}
              </div>

              {verification.progress && (
                <div className="space-y-2">
                  {showCrossMonthComparison ? (
                    <div className="rounded-[10px] border border-[var(--status-warn)]/40 bg-[var(--surface-panel)] p-2.5 space-y-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--status-warn)]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>跨月进度分开展示（切勿跨月混算）</span>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 font-mono text-[11px] tabular-nums">
                        <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5 space-y-0.5">
                          <div className="text-[10px] text-[var(--ink-muted)]">
                            原批次月份（{batchMonth ?? "原月"}）
                          </div>
                          <div className="text-[var(--ink-primary)]">
                            钓鱼 {batch.progress?.fish ?? "未知"} / 320 · 竞技场{" "}
                            {batch.progress?.arena ?? "未知"} / 240
                          </div>
                        </div>
                        <div className="rounded-[8px] bg-[var(--status-warn-soft)]/45 px-2.5 py-1.5 space-y-0.5">
                          <div className="text-[10px] text-[var(--ink-muted)]">
                            核对新月份（{verifyMonth ?? "新月"}）
                          </div>
                          <div className="font-semibold text-[var(--ink-primary)]">
                            钓鱼 {verification.progress.fish} / 320 · 竞技场{" "}
                            {verification.progress.arena} / 240
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-[8px] bg-[var(--surface-panel)] px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                      <span className="text-[var(--ink-secondary)]">
                        {verificationStale ? "上次核对月度进度" : "当前月度进度"}
                        {verifyMonth ? `（${verifyMonth}）` : ""}
                      </span>
                      <strong className="text-[var(--ink-primary)]">
                        钓鱼 {verification.progress.fish} / 320 · 竞技场{" "}
                        {verification.progress.arena} / 240
                      </strong>
                    </div>
                  )}
                </div>
              )}

              {(() => {
                const verifyFishing = formatVerificationFishingSummary(
                  verification.fishing
                );
                if (!verifyFishing) return null;
                return (
                  <div className="rounded-[8px] bg-[var(--surface-panel)] px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-[var(--ink-secondary)]">
                      普通钓鱼核对（上海日 {verifyFishing.date}）
                    </span>
                    <strong className="text-[var(--ink-primary)]">
                      剩余免费 {verifyFishing.freeRemainingText} · 当月钓鱼进度{" "}
                      {verifyFishing.progress}
                    </strong>
                  </div>
                );
              })()}

              <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
                {verificationStale
                  ? "以上为上次成功回读时的库存与进度，已可能变化；不会修改原批次的已确认或待核对数量。"
                  : "以上为本次手动回读的实时库存与进度，不可直接按余额差追溯归因，且不会修改原批次的已确认或待核对数量。"}
              </p>
            </div>
          )}
        </div>
      )}
    </Wrapper>
  );
}
