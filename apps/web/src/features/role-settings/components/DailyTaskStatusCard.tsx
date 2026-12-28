import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { fetchRoleDailyStatusRaw } from "@/features/task-control/api";
import {
  createDailyStatusController,
  createInitialDailyStatusState,
  DAILY_CLAIM_STATE_META,
  DAILY_EXEC_STATUS_META,
  DAILY_STATUS_CONNECT_WARNING,
  formatDailyItemProgress,
  isHistoricalShanghaiDate,
  summarizeDailyStatus,
  type DailyStatusController,
  type DailyStatusViewState,
} from "@/features/task-control/dailyStatus";
import { ROLE_TASK_SETTINGS_CATALOG } from "@/features/role-settings/catalog";
import { getTodayShanghaiDate } from "@/features/game/reportCanvasExport";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";

const SETTING_LABEL_MAP = new Map(
  ROLE_TASK_SETTINGS_CATALOG.map((item) => [item.key, item.label])
);

export interface DailyTaskStatusCardProps {
  roleId: string;
  compact?: boolean;
  /** Optional preloaded state for SSR / component tests. */
  initialState?: DailyStatusViewState;
  /** Optional externally managed state + controller for synchronized parent views. */
  externalState?: DailyStatusViewState;
  externalController?: DailyStatusController | null;
  /** Optional fixed Shanghai today for deterministic tests. */
  todayShanghai?: string;
}

export function DailyTaskStatusCard({
  roleId,
  compact = false,
  initialState,
  externalState,
  externalController,
  todayShanghai,
}: DailyTaskStatusCardProps) {
  const dateInputId = useId();
  const effectiveToday = todayShanghai ?? getTodayShanghaiDate();
  const isExternallyControlled = externalState !== undefined;
  const [internalState, setInternalState] = useState<DailyStatusViewState>(
    () => initialState ?? createInitialDailyStatusState(roleId)
  );
  const controllerRef = useRef<DailyStatusController | null>(null);

  useEffect(() => {
    if (initialState || isExternallyControlled) return;
    const controller = createDailyStatusController({
      initialRoleId: roleId,
      getTodayShanghai: () => todayShanghai ?? getTodayShanghaiDate(),
      fetchDailyStatus: fetchRoleDailyStatusRaw,
      onStateChange: setInternalState,
    });
    controllerRef.current = controller;
    setInternalState(controller.getState());
    if (roleId) {
      void controller.loadSnapshot();
    }
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [roleId, todayShanghai, initialState, isExternallyControlled]);

  const viewState = isExternallyControlled ? externalState : internalState;
  const activeController = isExternallyControlled
    ? (externalController ?? null)
    : controllerRef.current;

  const expectedViewDate = viewState.selectedDate || effectiveToday;
  const data =
    viewState.roleId === roleId &&
    viewState.data &&
    viewState.data.roleId === roleId &&
    viewState.data.date === expectedViewDate
      ? viewState.data
      : null;
  const items = data?.items ?? [];
  const isHistorical = isHistoricalShanghaiDate(
    viewState.selectedDate,
    effectiveToday
  );
  const summary = useMemo(() => summarizeDailyStatus(data), [data]);

  const Wrapper = compact ? "div" : Panel;
  const wrapperClass = compact
    ? "min-w-0 max-w-full rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5 space-y-2.5"
    : "min-w-0 max-w-full p-4 space-y-3";

  return (
    <Wrapper className={wrapperClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <ClipboardCheck className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <span className="text-[14px] font-semibold text-[var(--ink-primary)]">
            官方日常进度
          </span>
          <Badge tone="neutral" className="font-mono text-[11px] tabular-nums">
            {data?.date ?? (viewState.selectedDate || effectiveToday)}（上海）
          </Badge>
          {data?.sampledAt && (
            <Badge tone="neutral" className="font-mono text-[10px] tabular-nums">
              采样 {formatShanghaiDateTime(data.sampledAt)}
            </Badge>
          )}
          {data && summary.hasSnapshot && (
            <Badge
              tone={summary.isConfigVerified ? "accent" : "warn"}
              className="font-mono text-[10px]"
            >
              {summary.isConfigVerified
                ? `已核验配置 ${data.configVersion}`
                : "未核验配置（仅参考目标）"}
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1">
            <label htmlFor={dateInputId} className="sr-only">
              按上海日期查询日常进度快照
            </label>
            <input
              id={dateInputId}
              type="date"
              aria-label="日常进度上海日期"
              value={viewState.selectedDate}
              max={effectiveToday}
              onChange={(e) => {
                void activeController?.setDate(e.target.value);
              }}
              className="h-8 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-fill)] px-2 font-mono text-[11px] text-[var(--ink-primary)]"
            />
            {viewState.selectedDate && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="清空日期并回到今天"
                onClick={() => void activeController?.clearDate()}
              >
                <X className="h-3.5 w-3.5" />
                今天
              </Button>
            )}
          </div>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={viewState.loading || viewState.refreshing}
            onClick={() => void activeController?.loadSnapshot()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${viewState.loading ? "animate-spin" : ""}`}
            />
            重读快照
          </Button>

          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={isHistorical || viewState.refreshing}
            title={
              isHistorical
                ? "历史日期仅支持查询站内快照，禁止触发连服刷新"
                : "连接游戏服读取今日实时进度并核验版本领奖配置（可能顶号，不自动领奖）"
            }
            onClick={() => void activeController?.refreshTodayVerified()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${viewState.refreshing ? "animate-spin" : ""}`}
            />
            {viewState.refreshing ? "连服核验中..." : "刷新并核验今日"}
          </Button>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-[var(--ink-muted)]">
        {DAILY_STATUS_CONNECT_WARNING}
      </p>

      {isHistorical && (
        <Alert tone="info">
          当前正在查看历史上海日期（{viewState.selectedDate}）站内快照；历史日期已禁用连服刷新与联网核验。
        </Alert>
      )}

      {viewState.error && (
        <Alert tone="danger">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{viewState.error}</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void activeController?.loadSnapshot()}
            >
              重试读取
            </Button>
          </div>
        </Alert>
      )}

      {summary.hasSnapshot && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <Badge tone="ok" className="tabular-nums">
            已领取 {summary.claimed}
          </Badge>
          <Badge tone="accent" className="tabular-nums">
            已核实可领取 {summary.claimable}
          </Badge>
          {summary.reached > 0 && (
            <Badge tone="warn" className="tabular-nums">
              已达参考目标 {summary.reached}
            </Badge>
          )}
          <Badge tone="neutral" className="tabular-nums">
            未完成 {summary.incomplete}
          </Badge>
          {summary.unknown > 0 && (
            <Badge tone="neutral" className="tabular-nums">
              进度未知 {summary.unknown}
            </Badge>
          )}
          {summary.failed > 0 && (
            <Badge tone="danger" className="tabular-nums">
              执行失败 {summary.failed}
            </Badge>
          )}
          {summary.skipped > 0 && (
            <Badge tone="warn" className="tabular-nums">
              执行跳过 {summary.skipped}
            </Badge>
          )}
        </div>
      )}

      {summary.hasSnapshot && !summary.isConfigVerified && summary.reached > 0 && (
        <Alert tone="warn">
          当前快照未核实游戏版本配置（核验不可用或仅使用参考目标），标记为「已达参考目标」的条目不可视为可领取；如需确认请点击「刷新并核验今日」。
        </Alert>
      )}

      {viewState.loading ? (
        <div className="py-3 text-center text-[12px] text-[var(--ink-muted)]">
          正在读取站内日常进度快照...
        </div>
      ) : !summary.hasSnapshot ? (
        <div className="rounded-[10px] bg-[var(--surface-fill)]/55 px-3 py-2.5 text-[12px] text-[var(--ink-secondary)]">
          {isHistorical
            ? `上海日期 ${viewState.selectedDate} 暂无站内日常进度快照。`
            : "待同步：今日尚未采集官方日常进度快照（不自动生成未完成项，不主动连接游戏服）；请点击「刷新并核验今日」读取最新进度。"}
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2">
          {items.map((item) => {
            const claimMeta = DAILY_CLAIM_STATE_META[item.claimState];
            const execMeta = DAILY_EXEC_STATUS_META[item.status];
            const label = SETTING_LABEL_MAP.get(item.key) ?? item.key;
            const progressText = formatDailyItemProgress(item);
            return (
              <div
                key={`${item.key}-${item.condition}`}
                className="min-w-0 flex flex-col justify-between gap-1.5 rounded-[10px] border border-[var(--border-subtle)]/70 bg-[var(--surface-fill)]/45 px-3 py-2 text-[12px]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {item.claimState === "claimed" && (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                      )}
                      {item.claimState === "claimable" && (
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                      )}
                      {item.claimState === "unknown" && (
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
                      )}
                      <span className="truncate font-medium text-[var(--ink-primary)]">
                        {label}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                      <span>条件 #{item.condition}</span>
                      <span>
                        领奖 ID {item.rewardId !== null ? `#${item.rewardId}` : "未核验"}
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <Badge
                      tone={claimMeta.tone}
                      title={claimMeta.description}
                      className="text-[10px]"
                    >
                      {claimMeta.label}
                    </Badge>
                    <span className="font-mono text-[11px] font-semibold text-[var(--ink-primary)] tabular-nums">
                      {progressText}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)]/60 pt-1.5 text-[10px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={execMeta.tone} className="text-[10px]">
                      {execMeta.label}
                    </Badge>
                    {item.detail && (
                      <span className="truncate text-[var(--ink-muted)]">
                        {item.detail}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                    {formatShanghaiDateTime(item.updatedAt)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Wrapper>
  );
}
