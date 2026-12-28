import { useMemo } from "react";
import { ChevronDown, ChevronUp, Info, RefreshCw } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { DailyTaskStatusCard } from "@/features/role-settings/components/DailyTaskStatusCard";
import {
  isHistoricalShanghaiDate,
  summarizeDailyStatus,
  type DailyStatusController,
  type DailyStatusViewState,
} from "@/features/task-control/dailyStatus";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";

export interface RoleLogsDailySectionProps {
  roleId: string;
  todayShanghai: string;
  dailyStatusState: DailyStatusViewState;
  dailyController: DailyStatusController | null;
  detailOpen: boolean;
  onToggleDetail: () => void;
}

export function RoleLogsDailySection({
  roleId,
  todayShanghai,
  dailyStatusState,
  dailyController,
  detailOpen,
  onToggleDetail,
}: RoleLogsDailySectionProps) {
  const expectedDate = dailyStatusState.selectedDate || todayShanghai;
  const dailySnapshot =
    dailyStatusState.roleId === roleId &&
    dailyStatusState.data &&
    dailyStatusState.data.roleId === roleId &&
    dailyStatusState.data.date === expectedDate
      ? dailyStatusState.data
      : null;

  const dailySummary = useMemo(
    () => summarizeDailyStatus(dailySnapshot),
    [dailySnapshot]
  );

  const isHistorical = isHistoricalShanghaiDate(
    dailyStatusState.selectedDate,
    todayShanghai
  );
  const dailyTotalCount = dailySummary.hasSnapshot ? dailySummary.total : 0;
  const dailyCompletedCount = dailySummary.hasSnapshot
    ? dailySummary.completed
    : 0;
  const dailyPercent =
    dailyTotalCount > 0
      ? Math.round((dailyCompletedCount / dailyTotalCount) * 100)
      : 0;

  return (
    <div className="space-y-3">
      {/* 今日任务 Progress Card */}
      <div className="rounded-[14px] border border-[var(--border-strong)] bg-white p-4 space-y-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold text-[var(--ink-secondary)] dark:text-[var(--ink-secondary)]">
              今日任务
            </span>
            {isHistorical && (
              <span className="rounded bg-[var(--surface-tinted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] dark:bg-[var(--surface-fill)]">
                {dailyStatusState.selectedDate}
              </span>
            )}
            {dailySnapshot?.sampledAt && (
              <span className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                采样 {formatShanghaiDateTime(dailySnapshot.sampledAt)}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={dailyStatusState.refreshing || isHistorical}
            title={
              isHistorical
                ? "历史日期仅支持查询站内快照，请先在明细中切回今天"
                : "连接游戏服读取今日实时进度并核验版本领奖配置"
            }
            onClick={() => void dailyController?.refreshTodayVerified()}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-tinted)] px-2.5 text-[11px] font-semibold text-[var(--accent-primary)] transition-colors hover:bg-[var(--accent-primary-soft)] disabled:cursor-not-allowed disabled:opacity-50 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-fill)] dark:text-[var(--accent-primary)]"
          >
            <RefreshCw
              className={`h-3 w-3 ${dailyStatusState.refreshing ? "animate-spin" : ""}`}
            />
            {dailyStatusState.refreshing ? "同步中..." : "同步任务"}
          </button>
        </div>

        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1 font-mono tabular-nums">
            <span className="text-[28px] font-bold leading-none text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
              {dailyCompletedCount}
            </span>
            <span className="text-[14px] font-medium text-[var(--ink-muted)]">
              / {dailyTotalCount}
            </span>
            <span className="ml-1 font-sans text-[12px] text-[var(--ink-secondary)] dark:text-[var(--ink-muted)]">
              已完成
            </span>
          </div>
          <span className="font-mono text-[13px] font-bold text-[var(--accent-primary)] tabular-nums dark:text-[var(--accent-primary)]">
            {dailyPercent}%
          </span>
        </div>

        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)] dark:bg-[var(--surface-fill)]">
          <div
            className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-200 dark:bg-[var(--accent-primary)]"
            style={{ width: `${dailyPercent}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5 font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums dark:text-[var(--ink-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
            已领 {dailySummary.hasSnapshot ? dailySummary.claimed : 0}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]" />
            待领 {dailySummary.hasSnapshot ? dailySummary.claimable : 0}
          </span>
          {dailySummary.hasSnapshot && dailySummary.reached > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warn)]" />
              已达标 {dailySummary.reached}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-muted)]" />
            未完 {dailySummary.hasSnapshot ? dailySummary.incomplete : 0}
          </span>
          {dailySummary.hasSnapshot && dailySummary.unknown > 0 && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-muted)]" />
              未知 {dailySummary.unknown}
            </span>
          )}
        </div>
      </div>

      {!detailOpen && dailyStatusState.error && (
        <Alert tone="danger">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{dailyStatusState.error}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void dailyController?.loadSnapshot()}
            >
              重试读取
            </Button>
          </div>
        </Alert>
      )}

      {/* Slim Sync Tip Strip */}
      <div className="flex items-center gap-2 rounded-[10px] bg-[var(--surface-tinted)] px-3 py-2 text-[11px] text-[var(--ink-secondary)] dark:bg-[var(--surface-elevated)] dark:text-[var(--ink-muted)]">
        <Info className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)] dark:text-[var(--accent-primary)]" />
        <span>点击同步会立即连接游戏，可能顶掉正在任务程序。</span>
      </div>

      {/* Collapsible 今日任务明细 Bar */}
      <div className="overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-white dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
        <button
          type="button"
          onClick={onToggleDetail}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-[var(--surface-tinted)] dark:hover:bg-[var(--surface-fill)]/40"
        >
          <span className="text-[13px] font-semibold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
            今日任务明细
          </span>
          <span className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-muted)]">
            <span>
              {dailyStatusState.loading && !dailySummary.hasSnapshot
                ? "正在读取..."
                : dailySummary.hasSnapshot
                  ? `已同步 ${dailyTotalCount} 项 · 完成 ${dailyCompletedCount} 项`
                  : "尚未官方同步"}
            </span>
            {detailOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </span>
        </button>
        {detailOpen && (
          <div className="border-t border-[var(--border-subtle)] p-3 dark:border-[var(--border-subtle)]">
            <DailyTaskStatusCard
              roleId={roleId}
              compact
              todayShanghai={todayShanghai}
              externalState={dailyStatusState}
              externalController={dailyController}
            />
          </div>
        )}
      </div>
    </div>
  );
}
