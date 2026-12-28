import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  Play,
  RefreshCw,
  Square,
} from "lucide-react";
import type { TaskRunSummary } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { ApiClientError } from "@/lib/api-client";
import {
  fetchRoleDailyStatusRaw,
  fetchTaskRunLogsPageRaw,
  fetchTaskRunsPageRaw,
  useStopTaskRunMutation,
  useTaskConfigsQuery,
  useTaskRunsQuery,
  useTriggerTaskRunMutation,
} from "@/features/task-control/api";
import {
  createDailyStatusController,
  createInitialDailyStatusState,
  type DailyStatusController,
  type DailyStatusViewState,
} from "@/features/task-control/dailyStatus";
import {
  createInitialTaskRunLogsState,
  createInitialTaskRunsState,
  createTaskRunLogsController,
  createTaskRunsController,
  resolveSyncedRunSelection,
  type TaskRunLogsController,
  type TaskRunLogsViewState,
  type TaskRunsController,
  type TaskRunsViewState,
} from "@/features/task-control/taskRunsPagination";
import { OperationLogsSection } from "@/features/task-control/components/OperationLogsSection";
import { ResourceLogsSection } from "@/features/game/components/ResourceLogsSection";
import { getTodayShanghaiDate } from "@/features/game/reportCanvasExport";
import { realtimeWsClient } from "@/lib/ws-client";
import { RoleLogsDailySection } from "./RoleLogsDailySection";
import {
  ROLE_RUN_STATUS_META,
  type QuickActionProps,
} from "./quickActionShared";

export function RoleLogsContent({
  role,
  onClose,
  initialTab = "records",
}: QuickActionProps & {
  initialTab?: "records" | "receipts" | "inventory" | "daily";
}) {
  const todayShanghai = getTodayShanghaiDate();
  const [tab, setTab] = useState<"records" | "receipts" | "inventory" | "daily">(
    initialTab
  );
  const [runDateFilter, setRunDateFilter] = useState<string>("");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [receiptRunIdFilter, setReceiptRunIdFilter] = useState<string>("");
  const [receiptDateFilter, setReceiptDateFilter] = useState<string>("");
  const [receiptsRefreshToken, setReceiptsRefreshToken] = useState(0);
  const [inventoryRefreshToken, setInventoryRefreshToken] = useState(0);
  const [dailyDetailOpen, setDailyDetailOpen] = useState(false);
  const [dailyStatusState, setDailyStatusState] =
    useState<DailyStatusViewState>(() =>
      createInitialDailyStatusState(role.id)
    );
  const dailyStatusControllerRef = useRef<DailyStatusController | null>(null);
  const [lastUpdatedTime, setLastUpdatedTime] = useState(() =>
    new Date().toLocaleTimeString("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour12: false,
    })
  );
  const [notice, setNotice] = useState<{
    tone: "ok" | "info" | "danger";
    message: string;
  } | null>(null);

  useEffect(() => {
    const controller = createDailyStatusController({
      initialRoleId: role.id,
      getTodayShanghai: getTodayShanghaiDate,
      fetchDailyStatus: fetchRoleDailyStatusRaw,
      onStateChange: (next) => {
        setDailyStatusState(next);
        if (!next.loading && !next.refreshing && next.data?.sampledAt) {
          setLastUpdatedTime(
            new Date().toLocaleTimeString("zh-CN", {
              timeZone: "Asia/Shanghai",
              hour12: false,
            })
          );
        }
      },
    });
    dailyStatusControllerRef.current = controller;
    setDailyStatusState(controller.getState());
    void controller.loadSnapshot();
    return () => {
      controller.dispose();
      if (dailyStatusControllerRef.current === controller) {
        dailyStatusControllerRef.current = null;
      }
    };
  }, [role.id]);

  const dailyControllerBridge = useMemo<DailyStatusController>(
    () => ({
      getState: () =>
        dailyStatusControllerRef.current?.getState() ??
        createInitialDailyStatusState(role.id),
      setRole: (nextRoleId) =>
        dailyStatusControllerRef.current?.setRole(nextRoleId) ??
        Promise.resolve(false),
      setDate: (nextDate) =>
        dailyStatusControllerRef.current?.setDate(nextDate) ??
        Promise.resolve(false),
      clearDate: () =>
        dailyStatusControllerRef.current?.clearDate() ?? Promise.resolve(false),
      loadSnapshot: () =>
        dailyStatusControllerRef.current?.loadSnapshot() ??
        Promise.resolve(false),
      refreshTodayVerified: () =>
        dailyStatusControllerRef.current?.refreshTodayVerified() ??
        Promise.resolve(false),
      dispose: () => {},
    }),
    [role.id]
  );

  const configsQuery = useTaskConfigsQuery();
  const { data: roleRuns, refetch: refetchRoleRuns } = useTaskRunsQuery(role.id);
  const triggerRunMutation = useTriggerTaskRunMutation();
  const stopRunMutation = useStopTaskRunMutation();

  const [runsState, setRunsState] = useState<TaskRunsViewState>(() =>
    createInitialTaskRunsState(role.id, 10)
  );
  const runsControllerRef = useRef<TaskRunsController | null>(null);

  const [runLogsState, setRunLogsState] = useState<TaskRunLogsViewState>(() =>
    createInitialTaskRunLogsState(null, role.id, 20)
  );
  const runLogsControllerRef = useRef<TaskRunLogsController | null>(null);

  useEffect(() => {
    const controller = createTaskRunsController({
      initialRoleId: role.id,
      pageSize: 10,
      fetchPage: fetchTaskRunsPageRaw,
      onStateChange: setRunsState,
    });
    runsControllerRef.current = controller;
    setRunDateFilter("");
    setSelectedRunId(null);
    setReceiptRunIdFilter("");
    setReceiptDateFilter("");
    void controller.refresh();
    return () => {
      controller.dispose();
      if (runsControllerRef.current === controller) {
        runsControllerRef.current = null;
      }
    };
  }, [role.id]);

  useEffect(() => {
    const controller = createTaskRunLogsController({
      pageSize: 20,
      fetchPage: fetchTaskRunLogsPageRaw,
      onStateChange: setRunLogsState,
    });
    runLogsControllerRef.current = controller;
    return () => {
      controller.dispose();
      if (runLogsControllerRef.current === controller) {
        runLogsControllerRef.current = null;
      }
    };
  }, [role.id]);

  useEffect(() => {
    return realtimeWsClient.subscribe((event) => {
      if (event.type === "task.log.appended") {
        runLogsControllerRef.current?.appendWsEntry(event.payload);
      } else if (
        event.type === "task.run.updated" &&
        event.payload.roleId === role.id
      ) {
        void refetchRoleRuns();
        const status = event.payload.status;
        if (
          (status === "succeeded" ||
            status === "failed" ||
            status === "cancelled") &&
          !dailyStatusControllerRef.current?.getState().refreshing
        ) {
          void dailyStatusControllerRef.current?.loadSnapshot();
        }
      }
    });
  }, [refetchRoleRuns, role.id]);

  const runs = runsState.roleId === role.id ? runsState.items : [];
  const statusFilter = runsState.roleId === role.id ? runsState.status : "all";
  const schedule = (configsQuery.data?.items ?? []).find(
    (c) => c.roleId === role.id
  );
  const activeRun = roleRuns?.items.find(
    (r) => r.status === "queued" || r.status === "running"
  );

  const { filteredRuns, selectedRun, effectiveReceiptRunId } = useMemo(
    () =>
      resolveSyncedRunSelection({
        runs,
        statusFilter,
        selectedRunId,
        receiptRunIdFilter,
      }),
    [runs, statusFilter, selectedRunId, receiptRunIdFilter]
  );

  useEffect(() => {
    if (runsState.loading) return;
    if (filteredRuns.length === 0) {
      if (selectedRunId !== null) setSelectedRunId(null);
      if (receiptRunIdFilter) setReceiptRunIdFilter("");
      return;
    }
    const nextId =
      selectedRunId && filteredRuns.some((r) => r.id === selectedRunId)
        ? selectedRunId
        : filteredRuns[0]!.id;
    if (nextId !== selectedRunId) {
      setSelectedRunId(nextId);
    }
    if (receiptRunIdFilter && receiptRunIdFilter !== nextId) {
      setReceiptRunIdFilter(nextId);
    }
  }, [filteredRuns, runsState.loading, selectedRunId, receiptRunIdFilter]);

  useEffect(() => {
    void runLogsControllerRef.current?.setTarget(
      selectedRun?.id ?? null,
      role.id,
      ""
    );
  }, [selectedRun?.id, role.id]);

  const handleSelectRun = (run: TaskRunSummary) => {
    setSelectedRunId(run.id);
    setReceiptRunIdFilter((prev) => (prev ? run.id : ""));
  };

  const handleInspectRunReceipts = (run: TaskRunSummary) => {
    setSelectedRunId(run.id);
    setReceiptRunIdFilter(run.id);
    setReceiptDateFilter("");
    setTab("receipts");
  };

  const handleRunDateChange = (nextDate: string) => {
    setRunDateFilter(nextDate);
    setSelectedRunId(null);
    setReceiptRunIdFilter("");
    setReceiptDateFilter(nextDate);
    void runsControllerRef.current?.setFilters({ date: nextDate });
  };

  const handleStatusFilterChange = (
    nextStatus: "all" | TaskRunSummary["status"]
  ) => {
    if (statusFilter === nextStatus) return;
    setSelectedRunId(null);
    setReceiptRunIdFilter("");
    void runsControllerRef.current?.setFilters({ status: nextStatus });
  };

  const handleRefresh = () => {
    setNotice(null);
    setLastUpdatedTime(
      new Date().toLocaleTimeString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    );
    void configsQuery.refetch();
    void refetchRoleRuns();
    void dailyStatusControllerRef.current?.loadSnapshot();
    void runsControllerRef.current?.refresh();
    if (selectedRun) {
      void runLogsControllerRef.current?.refresh();
    }
    if (tab === "receipts") {
      setReceiptsRefreshToken((n) => n + 1);
    } else if (tab === "inventory") {
      setInventoryRefreshToken((n) => n + 1);
    }
  };

  const handleTrigger = async () => {
    setNotice(null);
    const modules =
      schedule && schedule.enabledModules.length > 0
        ? schedule.enabledModules
        : (["daily-tasks"] as const);
    try {
      const created = await triggerRunMutation.mutateAsync({
        roleId: role.id,
        payload: { modules: [...modules] },
      });
      setSelectedRunId(created.id);
      setReceiptRunIdFilter(created.id);
      setReceiptDateFilter("");
      setTab("records");
      void runsControllerRef.current?.refresh();
      setNotice({
        tone: "ok",
        message: `已触发「${role.name}」执行任务，状态：${ROLE_RUN_STATUS_META[created.status].label}。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "触发运行失败",
      });
    }
  };

  const handleStop = async () => {
    setNotice(null);
    try {
      const res = await stopRunMutation.mutateAsync(role.id);
      void runsControllerRef.current?.refresh();
      setNotice({
        tone: res.stopped ? "ok" : "info",
        message: res.stopped
          ? `已请求停止「${role.name}」当前任务。`
          : "当前无正在运行的任务。",
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "停止任务失败",
      });
    }
  };

  const formatMonthDayLabel = (dateStr: string) => {
    const parts = dateStr.split("-");
    if (parts.length !== 3) return dateStr;
    const label = `${Number(parts[1])}月${Number(parts[2])}日`;
    return dateStr === todayShanghai ? `今天 · ${label}` : label;
  };

  const formatTimeOnly = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleTimeString("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour12: false,
    });
  };

  const displayDateHeading = formatMonthDayLabel(runDateFilter || todayShanghai);

  return (
    <div className="min-w-0 max-w-full space-y-3">
      {/* Top Date & Realtime Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="font-semibold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
          {displayDateHeading}
        </span>
        <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
          <span className="inline-flex items-center gap-1 text-[var(--accent-primary)] dark:text-[var(--accent-primary)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-primary)]" />
            实时更新
          </span>
          <span className="text-[var(--border-strong)]">|</span>
          <span>更新于 {lastUpdatedTime}</span>
        </div>
      </div>

      <RoleLogsDailySection
        roleId={role.id}
        todayShanghai={todayShanghai}
        dailyStatusState={dailyStatusState}
        dailyController={dailyControllerBridge}
        detailOpen={dailyDetailOpen}
        onToggleDetail={() => setDailyDetailOpen((v) => !v)}
      />

      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {runsState.error && tab === "records" && (
        <Alert tone="danger" title="加载失败">
          {runsState.error}
        </Alert>
      )}

      {/* 任务动态 Heading + Date Picker + Quick Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          <h3 className="m-0 text-[16px] font-bold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
            任务动态
          </h3>
          <div className="inline-flex items-center gap-1 rounded-[8px] bg-[var(--surface-tinted)] p-0.5 text-[11px] dark:bg-[var(--surface-fill)]">
            {(
              [
                { value: "records" as const, label: "批次" },
                { value: "receipts" as const, label: "奖励回执" },
                { value: "inventory" as const, label: "库存" },
              ] as const
            ).map((v) => (
              <button
                key={v.value}
                type="button"
                onClick={() => setTab(v.value)}
                className={`cursor-pointer rounded-[6px] px-2 py-0.5 font-medium transition-colors ${
                  tab === v.value
                    ? "bg-white text-[var(--accent-primary)] shadow-2xs dark:bg-[var(--surface-panel)] dark:text-[var(--accent-primary)]"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] dark:text-[var(--ink-secondary)]"
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="date"
            aria-label="选择日志日期"
            value={runDateFilter}
            max={todayShanghai}
            onChange={(e) => handleRunDateChange(e.target.value)}
            className="h-8 rounded-[9px] border border-[var(--border-strong)] bg-white px-2 font-mono text-[11px] text-[var(--ink-primary)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-elevated)] dark:text-[var(--ink-primary)]"
          />
          {activeRun ? (
            <Button
              size="sm"
              variant="danger"
              disabled={stopRunMutation.isPending}
              onClick={() => void handleStop()}
            >
              <Square className="h-3.5 w-3.5" />
              停止
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={triggerRunMutation.isPending}
              onClick={() => void handleTrigger()}
            >
              <Play className="h-3.5 w-3.5" />
              {triggerRunMutation.isPending ? "提交中..." : "执行"}
            </Button>
          )}
          <Button size="sm" variant="secondary" onClick={handleRefresh}>
            <RefreshCw
              className={`h-3.5 w-3.5 ${
                runsState.loading || runLogsState.loading ? "animate-spin" : ""
              }`}
            />
          </Button>
        </div>
      </div>

      {tab === "receipts" ? (
        <OperationLogsSection
          roleId={role.id}
          dateFilter={effectiveReceiptRunId ? "" : receiptDateFilter}
          runIdFilter={effectiveReceiptRunId}
          onClearExternalFilter={() => {
            setReceiptRunIdFilter("");
            setReceiptDateFilter("");
          }}
          refreshToken={receiptsRefreshToken}
          compact
        />
      ) : tab === "inventory" ? (
        <ResourceLogsSection
          roleId={role.id}
          refreshToken={inventoryRefreshToken}
          compact
        />
      ) : (
        <div className="min-w-0 max-w-full space-y-2.5">
          {/* 3-Pill Status Filter */}
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { value: "all" as const, label: "全部" },
                { value: "succeeded" as const, label: "已完成" },
                { value: "failed" as const, label: "异常" },
              ] as const
            ).map((opt) => {
              const active = statusFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => handleStatusFilterChange(opt.value)}
                  className={`h-8 cursor-pointer rounded-full text-[12px] font-semibold transition-colors ${
                    active
                      ? "bg-[var(--accent-primary)] text-white shadow-[0_2px_8px_rgba(41,119,86,0.2)]"
                      : "border border-[var(--border-subtle)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-canvas)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)] dark:text-[var(--ink-secondary)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between text-[12px] text-[var(--ink-secondary)] dark:text-[var(--ink-secondary)]">
            <span className="font-medium">{displayDateHeading}</span>
            {runDateFilter && (
              <button
                type="button"
                onClick={() => handleRunDateChange("")}
                className="cursor-pointer text-[11px] font-medium text-[var(--accent-primary)] hover:underline"
              >
                全部日期
              </button>
            )}
          </div>

          {runsState.loading ? (
            <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white p-6 text-center text-[12px] text-[var(--ink-muted)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
              正在加载日志...
            </div>
          ) : filteredRuns.length === 0 ? (
            <div className="rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-tinted)] p-6 text-center text-[12px] text-[var(--ink-muted)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-elevated)]">
              暂无执行记录
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredRuns.map((run) => {
                const isSelected = run.id === selectedRun?.id;
                const isFailed =
                  run.status === "failed" || run.status === "cancelled";
                const isRunning =
                  run.status === "running" || run.status === "queued";
                const statusLabel = isFailed
                  ? "异常"
                  : isRunning
                    ? ROLE_RUN_STATUS_META[run.status].label
                    : "已完成";
                const timeText = formatTimeOnly(run.startedAt);

                return (
                  <div
                    key={run.id}
                    className={`overflow-hidden rounded-[14px] border bg-white transition-colors dark:bg-[var(--surface-panel)] ${
                      isSelected
                        ? "border-[var(--border-strong)] shadow-[0_4px_14px_rgba(41,119,86,0.08)] dark:border-[var(--accent-primary)]/50"
                        : "border-[var(--border-subtle)] dark:border-[var(--border-subtle)]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5 dark:border-[var(--border-subtle)]">
                      <div className="flex items-center gap-2">
                        <Clock className="h-4 w-4 text-[var(--ink-secondary)]" />
                        <span className="text-[13px] font-bold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                          执行批次
                        </span>
                        <span className="rounded bg-[var(--surface-tinted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)] dark:bg-[var(--surface-fill)] dark:text-[var(--ink-muted)]">
                          {run.trigger === "schedule" ? "定时" : "手动"}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                        {timeText}
                      </span>
                    </div>

                    <div className="px-4 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span
                            className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                              isFailed
                                ? "bg-[var(--status-danger)]"
                                : isRunning
                                  ? "animate-pulse bg-[var(--status-warn)]"
                                  : "bg-[var(--accent-primary)]"
                            }`}
                          />
                          <span className="shrink-0 font-mono text-[11px] leading-5 text-[var(--ink-muted)] tabular-nums">
                            {timeText}
                          </span>
                          <div className="min-w-0 flex-1 border-l border-[var(--border-subtle)] pl-3 dark:border-[var(--border-subtle)]">
                            <div className="text-[13px] font-semibold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                              {run.summary}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <span
                            className={`text-[12px] font-semibold ${
                              isFailed
                                ? "text-[var(--status-danger)]"
                                : isRunning
                                  ? "text-[var(--status-warn)]"
                                  : "text-[var(--accent-primary)] dark:text-[var(--accent-primary)]"
                            }`}
                          >
                            {statusLabel}
                          </span>
                          <div className="flex items-center gap-2 text-[11px]">
                            <button
                              type="button"
                              onClick={() => handleInspectRunReceipts(run)}
                              className="cursor-pointer font-medium text-[var(--accent-primary)] hover:underline dark:text-[var(--accent-primary)]"
                            >
                              奖励
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSelectRun(run)}
                              className="inline-flex cursor-pointer items-center gap-0.5 text-[var(--ink-secondary)] hover:text-[var(--accent-primary)] dark:text-[var(--ink-secondary)]"
                            >
                              <span>查看详情</span>
                              <ChevronDown
                                className={`h-3 w-3 transition-transform ${
                                  isSelected ? "rotate-180" : ""
                                }`}
                              />
                            </button>
                          </div>
                        </div>
                      </div>

                      {isSelected && (
                        <div className="mt-3 space-y-2 border-t border-[var(--border-subtle)] pt-2.5 dark:border-[var(--border-subtle)]">
                          {runLogsState.error && (
                            <Alert tone="danger">{runLogsState.error}</Alert>
                          )}
                          <div className="max-h-48 divide-y divide-[var(--border-subtle)] overflow-y-auto rounded-[10px] bg-[var(--surface-tinted)] font-mono text-[11px] dark:divide-[var(--border-subtle)] dark:bg-[var(--surface-elevated)]">
                            {runLogsState.loading ? (
                              <div className="p-3 text-center text-[var(--ink-muted)]">
                                正在加载明细...
                              </div>
                            ) : runLogsState.items.length === 0 ? (
                              <div className="p-3 text-center text-[var(--ink-muted)]">
                                暂无明细日志
                              </div>
                            ) : (
                              [
                                ...runLogsState.pagedItems,
                                ...runLogsState.liveItems,
                              ].map((entry) => (
                                <div
                                  key={entry.id}
                                  className="flex items-start justify-between gap-2 px-3 py-1.5"
                                >
                                  <div className="flex min-w-0 items-start gap-2">
                                    <span
                                      className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                                        entry.level === "error"
                                          ? "bg-[var(--status-danger)]"
                                          : entry.level === "warn"
                                            ? "bg-[var(--status-warn)]"
                                            : "bg-[var(--accent-primary)]"
                                      }`}
                                    />
                                    <span className="break-all text-[var(--ink-primary)]">
                                      {entry.message}
                                    </span>
                                  </div>
                                  <span className="shrink-0 text-[10px] text-[var(--ink-muted)] tabular-nums">
                                    {formatTimeOnly(entry.createdAt)}
                                  </span>
                                </div>
                              ))
                            )}
                          </div>
                          {runLogsState.pagination?.hasMore && (
                            <div className="flex justify-end">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={runLogsState.loadingMore}
                                onClick={() =>
                                  void runLogsControllerRef.current?.loadMore()
                                }
                              >
                                {runLogsState.loadingMore
                                  ? "加载中..."
                                  : "加载更多明细"}
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {runsState.pagination && (
                <div className="flex items-center justify-center pt-1 text-[11px] text-[var(--ink-muted)]">
                  {runsState.pagination.hasMore ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={runsState.loadingMore}
                      onClick={() => void runsControllerRef.current?.loadMore()}
                    >
                      {runsState.loadingMore ? "加载中..." : "加载更多批次"}
                    </Button>
                  ) : (
                    <span>已显示全部日志</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
        <Button variant="secondary" onClick={onClose}>
          <CheckCircle2 className="h-4 w-4" />
          完成
        </Button>
      </div>
    </div>
  );
}
