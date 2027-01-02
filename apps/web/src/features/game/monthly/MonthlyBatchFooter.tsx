import { useRef, useState } from "react";
import { ChevronDown, SearchCheck, ShieldAlert, Square } from "lucide-react";
import type { RoleSummary } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  ResourceBatchCard,
  ResourceBatchReceiptsSlot,
  type ResourceBatchReceiptsBinding,
} from "@/features/game/components/ResourceBatchCard";
import {
  formatResourceBatchActionLabel,
  getResourceBatchReasonMeta,
  isActiveResourceBatchStatus,
  isTerminalResourceBatchStatus,
  RESOURCE_BATCH_STATUS_META,
  type ResourceBatchController,
  type ResourceBatchViewState,
} from "@/features/game/resourceBatches";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";
import {
  formatMonthlyBatchCompactSummary,
  reconciledFishing,
  rodSummary,
} from "./monthlyBatch";

export interface MonthlyBatchFooterProps {
  role: RoleSummary;
  batchState: ResourceBatchViewState;
  controllerRef: React.RefObject<ResourceBatchController | null>;
  receipts: ResourceBatchReceiptsBinding;
  bindReceipts: (batchId: string) => void;
  clearReceiptsFilter: () => void;
}

export function MonthlyBatchFooter({
  role,
  batchState,
  controllerRef,
  receipts,
  bindReceipts,
  clearReceiptsFilter,
}: MonthlyBatchFooterProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const opLogsRef = useRef<HTMLDivElement | null>(null);

  const batch = batchState.roleId === role.id ? batchState.batch : null;
  const pendingStart =
    batchState.roleId === role.id && batchState.pendingStart?.roleId === role.id
      ? batchState.pendingStart
      : null;

  const isMonthlyBatch = batch?.action.actionId === "monthly.fill";
  const isActiveBatch = batch ? isActiveResourceBatchStatus(batch.status) : false;
  const reconciled = batch && isMonthlyBatch ? reconciledFishing(batch) : null;
  const reasonMeta = batch && isMonthlyBatch ? getResourceBatchReasonMeta(batch) : null;
  const hasUnconfirmed = Boolean(
    batch && isMonthlyBatch && batch.lines.some((line) => line.unconfirmed > 0),
  );
  const needsAttention = Boolean(
    batchState.error ||
      (isMonthlyBatch &&
        batch &&
        (batch.status === "failed" || hasUnconfirmed || reconciled || reasonMeta)),
  );
  const showLiveBatchCard = Boolean(
    batch && (isActiveBatch || (isMonthlyBatch && needsAttention)),
  );
  const batchStatusMeta = batch ? RESOURCE_BATCH_STATUS_META[batch.status] : null;
  const monthlySummaryText =
    batch && isMonthlyBatch ? formatMonthlyBatchCompactSummary(batch) : "";
  const verifyingThisBatch = Boolean(
    batch && batchState.verifying && batchState.verifyingBatchId === batch.batchId,
  );
  const hasVerification = Boolean(
    batch && batchState.verification && batchState.verification.batchId === batch.batchId,
  );

  const handleViewBatchReceipts = (batchId: string) => {
    bindReceipts(batchId);
    setDetailsOpen(true);
    window.setTimeout(() => {
      opLogsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 0);
  };

  return (
    <div className="space-y-2.5">
      {pendingStart && (
        <Alert tone="warn">
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 font-semibold">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>启动响应丢失（#{pendingStart.requestId.slice(0, 8)}），请先核实状态</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={batchState.recovering}
                onClick={() => void controllerRef.current?.recoverPendingStart()}
              >
                {batchState.recovering ? "查询中…" : "按原请求号查询"}
              </Button>
              {pendingStart.notFoundOnce && !pendingStart.serverAcknowledged && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={batchState.recovering}
                  onClick={() => controllerRef.current?.dismissPendingStart()}
                >
                  确认未受理，解除锁定
                </Button>
              )}
            </div>
          </div>
        </Alert>
      )}

      {batchState.error && !detailsOpen && (
        <Alert tone="danger">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{batchState.error}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={batchState.loading || batchState.polling}
              onClick={() => void controllerRef.current?.loadLatest()}
            >
              重试
            </Button>
          </div>
        </Alert>
      )}

      {showLiveBatchCard && batch && batchStatusMeta && (
        <div
          role="status"
          className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] px-3.5 py-2.5 space-y-2 text-[12px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={batchStatusMeta.badgeTone}>
                {reconciled ? "已停止 · 已核对" : batchStatusMeta.label}
              </Badge>
              <span className="font-medium text-[var(--ink-primary)]">
                {isMonthlyBatch
                  ? monthlySummaryText || "月度补齐初查中…"
                  : formatResourceBatchActionLabel(batch.action)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {batch.status === "running" && (
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  disabled={batchState.stopping}
                  onClick={() => void controllerRef.current?.stopCurrentBatch()}
                >
                  <Square className="h-3 w-3" />
                  {batchState.stopping ? "停止中…" : "停止"}
                </Button>
              )}
              {batch.status === "stopping" && (
                <span className="font-medium text-[var(--status-warn)]">正在收尾…</span>
              )}
              {isTerminalResourceBatchStatus(batch.status) && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={verifyingThisBatch || batchState.loading}
                  onClick={() => {
                    setDetailsOpen(true);
                    void controllerRef.current?.verifyCurrentBatch();
                  }}
                >
                  <SearchCheck className="h-3.5 w-3.5" />
                  {verifyingThisBatch ? "核对中…" : "回读核对"}
                </Button>
              )}
            </div>
          </div>

          {isMonthlyBatch &&
            batch.lines.some((line) => line.unconfirmed > 0 || line.rodsReturned) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums">
                {batch.lines.map((line) => (
                  <span key={line.key} className="inline-flex items-center gap-1.5">
                    {line.unconfirmed > 0 && (
                      <span className="font-semibold text-[var(--status-danger)]">
                        {line.key === "normal-fishing-rod" ? "钓鱼" : "竞技场"}待核对{" "}
                        {line.unconfirmed}
                      </span>
                    )}
                    {line.rodsReturned ? (
                      <span className="font-medium text-[var(--accent-primary)]">
                        {rodSummary(line)}
                      </span>
                    ) : null}
                  </span>
                ))}
              </div>
            )}

          {reasonMeta && (
            <Alert tone={reasonMeta.tone} title={reasonMeta.title}>
              {reasonMeta.detail}
            </Alert>
          )}
        </div>
      )}

      <div className="border-t border-[var(--border-subtle)] pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--ink-secondary)]">
          <button
            type="button"
            aria-expanded={detailsOpen}
            onClick={() => setDetailsOpen((v) => !v)}
            className="inline-flex items-center gap-1 font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform ${detailsOpen ? "rotate-180" : ""}`}
            />
            <span>
              {isMonthlyBatch && batch && !isActiveBatch && !needsAttention
                ? `最近补齐已完成（${monthlySummaryText || "0 次"} · ${formatShanghaiDateTime(batch.updatedAt).slice(5, 16)}）`
                : "批次详情与操作回执"}
            </span>
          </button>

          {isMonthlyBatch && batch && isTerminalResourceBatchStatus(batch.status) && !detailsOpen && (
            <button
              type="button"
              disabled={verifyingThisBatch || batchState.loading}
              onClick={() => {
                setDetailsOpen(true);
                void controllerRef.current?.verifyCurrentBatch();
              }}
              className="text-[12px] font-medium text-[var(--accent-primary)] hover:underline disabled:opacity-45 cursor-pointer"
            >
              {verifyingThisBatch ? "核对中…" : "回读核对"}
            </button>
          )}
        </div>

        {(detailsOpen || hasVerification || receipts.suspended) && (
          <div className="mt-2.5 space-y-2.5">
            <ResourceBatchCard
              roleId={role.id}
              roleName={`${role.name} · ${role.server}`}
              state={{
                ...batchState,
                confirmation: null,
                pendingStart: null,
              }}
              compact
              onRefreshLatest={() => {
                const current = controllerRef.current?.getState().batch;
                if (current && (current.status === "running" || current.status === "stopping")) {
                  void controllerRef.current?.pollNow();
                } else {
                  void controllerRef.current?.loadLatest();
                }
              }}
              onConfirmStart={() => void controllerRef.current?.confirmStart()}
              onCancelConfirmation={() => controllerRef.current?.cancelConfirmation()}
              onRecoverPendingStart={() => void controllerRef.current?.recoverPendingStart()}
              onDismissPendingStart={() => controllerRef.current?.dismissPendingStart()}
              onStopBatch={() => void controllerRef.current?.stopCurrentBatch()}
              onVerifyBatch={() => void controllerRef.current?.verifyCurrentBatch()}
              onViewReceipts={handleViewBatchReceipts}
            />
            <div ref={opLogsRef}>
              <ResourceBatchReceiptsSlot
                roleId={role.id}
                receipts={receipts}
                onClearExternalFilter={clearReceiptsFilter}
                compact
                title="操作回执"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
