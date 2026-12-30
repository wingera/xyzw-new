import { useState } from "react";
import { Clock, Play, RefreshCw, Square } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Switch } from "@/components/ui/Switch";
import { ApiClientError } from "@/lib/api-client";
import { useAutoFetch } from "@/lib/useAutoFetch";
import {
  usePushStatusQuery,
  useRoleActionMutation,
} from "@/features/game/api";
import { PushLineupsCard } from "@/features/game/components/PushLineupsCard";
import { PushLogsCard } from "@/features/game/components/PushLogsCard";
import {
  useRoleSettingsQuery,
  useUpdateRoleSettingsMutation,
} from "@/features/role-settings/api";
import {
  extractPushLogsRunSnapshot,
  getPushLogsSyncKey,
} from "@/features/game/pushSpecial";
import {
  resolveDisplayedPushLevel,
  useSyncedPushLevel,
} from "@/features/game/push/pushLevelSync";
import {
  ROLE_RUN_STATUS_META,
  type QuickActionProps,
} from "./quickActionShared";

const PUSH_MAX_STAGE = 10000;
const PUSH_AVOID_ITEMS = [
  {
    key: "login.noKickSaturdaySalt" as const,
    name: "盐场",
    schedule: "周六 19:45–21:10",
  },
  {
    key: "login.noKickSundayPeach" as const,
    name: "蟠桃",
    schedule: "周日 19:45–20:35",
  },
  {
    key: "login.noKickSundayMonthly" as const,
    name: "月赛",
    schedule: "周日 19:45–21:35",
  },
  {
    key: "login.noKickArenaWindow" as const,
    name: "竞技场",
    schedule: "每日 21:45–22:00",
  },
] as const;

export function PushStageContent({ role, onClose }: QuickActionProps) {
  const pushQuery = usePushStatusQuery(role.id, true);
  const syncedLevel = useSyncedPushLevel(role.id);
  const settingsQuery = useRoleSettingsQuery(role.id, true);
  const updateSettingsMutation = useUpdateRoleSettingsMutation();
  const actionMutation = useRoleActionMutation(role.id);
  const [logsRefreshToken, setLogsRefreshToken] = useState(0);
  const [activeTab, setActiveTab] = useState<"logs" | "settings" | "avoid">(
    "logs"
  );
  const [notice, setNotice] = useState<{
    tone: "ok" | "info" | "danger";
    message: string;
  } | null>(null);

  const status = pushQuery.data;
  const settingsData = settingsQuery.data;
  const currentLevel = resolveDisplayedPushLevel(status, syncedLevel);
  const syncingInitialLevel = currentLevel === null && actionMutation.isPending;
  const passedStages =
    currentLevel !== null ? Math.max(0, currentLevel - 1) : null;
  const progressPct =
    passedStages !== null
      ? Math.min(100, (passedStages / PUSH_MAX_STAGE) * 100)
      : 0;

  const toggleAvoid = async (
    settingKey: (typeof PUSH_AVOID_ITEMS)[number]["key"],
    next: boolean
  ) => {
    if (!settingsData) return;
    setNotice(null);
    try {
      await updateSettingsMutation.mutateAsync({
        roleId: role.id,
        payload: {
          values: { [settingKey]: next },
          expectedUpdatedAt: settingsData.updatedAt,
        },
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError
            ? error.message
            : "保存活动避让开关失败",
      });
    }
  };

  const runAction = async (
    actionId: "level" | "push.start" | "push.stop" | "push.logs",
    options?: { silentSuccess?: boolean }
  ) => {
    setNotice(null);
    try {
      const res = await actionMutation.mutateAsync({ actionId });
      if (actionId === "push.logs" || actionId === "level") {
        void pushQuery.refetch();
      }
      if (actionId === "push.logs") {
        setLogsRefreshToken((n) => n + 1);
      }
      if (actionId === "level") {
        if (!options?.silentSuccess) {
          setNotice({
            tone: "ok",
            message: `已同步最新关卡：第 ${res.level ?? "未知"} 关。`,
          });
        }
      } else if (actionId === "push.start") {
        setNotice({
          tone: "ok",
          message:
            "后台推图任务已启动（单次最多推进 100 关，关闭弹窗不影响后台执行）。",
        });
      } else if (actionId === "push.stop") {
        setNotice({
          tone: "info",
          message:
            "已下发停止推图指令；任务停止后请手动核对角色当前卡槽，不承诺已自动恢复。",
        });
      } else {
        setNotice({ tone: "info", message: "已刷新推图日志。" });
      }
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "推图操作失败",
      });
    }
  };

  useAutoFetch(role.id, () => runAction("level", { silentSuccess: true }));

  return (
    <div className="min-w-0 max-w-full bg-white text-[var(--ink-primary)] dark:bg-[var(--surface-panel)] dark:text-[var(--ink-primary)]">
      {notice && (
        <div className="mb-3">
          <Alert tone={notice.tone}>{notice.message}</Alert>
        </div>
      )}
      {pushQuery.isError && (
        <div className="mb-3">
          <Alert tone="danger">
            {pushQuery.error instanceof ApiClientError
              ? pushQuery.error.message
              : "加载推图状态失败"}
          </Alert>
        </div>
      )}

      {/* Hero Stage + Countdown Row */}
      <div className="pb-[14px]">
        <div className="grid grid-cols-[minmax(0,1fr)_120px] items-center gap-[16px]">
          <div className="min-w-0">
            <div className="flex items-baseline gap-[5px] text-[17px] font-medium leading-[1.3] text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
              <span>第</span>
              <strong className="font-mono text-[34px] font-bold tracking-[-1px] text-[var(--accent-primary)] tabular-nums">
                {currentLevel ?? "—"}
              </strong>
              <span>关</span>
            </div>
            <div className="mt-1 text-[11px] text-[var(--ink-secondary)] dark:text-[var(--ink-muted)]">
              普通关 ·{" "}
              {status?.running
                ? "推图运行中"
                : syncingInitialLevel
                  ? "同步关卡中..."
                  : "待机中"}
            </div>
          </div>

          <div className="flex min-w-0 flex-col items-start gap-[5px] border-l border-[var(--border-strong)] pl-[15px] dark:border-[var(--border-subtle)]">
            <span className="inline-flex items-center gap-[5px] text-[11px] text-[var(--ink-muted)]">
              <Clock className="h-[14px] w-[14px]" />
              <span>运行状态</span>
            </span>
            <strong className="font-mono text-[18px] font-bold leading-[1.3] text-[var(--accent-primary)] tabular-nums">
              {status?.running ? "推进中" : "已停止"}
            </strong>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="mt-[16px] h-[6px] w-full overflow-hidden rounded-[6px] bg-[var(--surface-subtle)]">
          <div
            className="h-full rounded-[6px] bg-[var(--accent-primary)] transition-[width] duration-250"
            style={{ width: `${progressPct}%` }}
          />
        </div>
        <div className="mt-[6px] flex items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)] tabular-nums">
          <span>
            已通过 {passedStages ?? "—"} / {PUSH_MAX_STAGE} 关
          </span>
          <b className="font-mono font-semibold text-[var(--accent-primary)]">
            {passedStages !== null ? `${progressPct.toFixed(2)}%` : "0.00%"}
          </b>
        </div>
      </div>

      {/* 4-Column Metric Strip */}
      <div className="grid grid-cols-4 border-y border-[var(--border-subtle)] bg-white dark:border-[var(--border-subtle)] dark:bg-transparent">
        <div className="px-1 py-[11px] text-center">
          <span className="block text-[11px] text-[var(--ink-secondary)]">当前关卡</span>
          <strong className="mt-[3px] block font-mono text-[20px] font-semibold leading-[1.25] text-[var(--accent-primary)] tabular-nums">
            {currentLevel ?? "—"}
            <small className="ml-[3px] text-[11px] font-normal text-[var(--ink-secondary)]">
              关
            </small>
          </strong>
        </div>
        <div className="relative px-1 py-[11px] text-center before:absolute before:top-[12px] before:bottom-[12px] before:left-0 before:w-px before:bg-[var(--border-subtle)]">
          <span className="block text-[11px] text-[var(--ink-secondary)]">最近日志</span>
          <strong className="mt-[3px] block font-mono text-[20px] font-semibold leading-[1.25] text-[var(--accent-primary)] tabular-nums">
            {status?.logs.length ?? 0}
            <small className="ml-[3px] text-[11px] font-normal text-[var(--ink-secondary)]">
              条
            </small>
          </strong>
        </div>
        <div className="relative px-1 py-[11px] text-center before:absolute before:top-[12px] before:bottom-[12px] before:left-0 before:w-px before:bg-[var(--border-subtle)]">
          <span className="block text-[11px] text-[var(--ink-secondary)]">单次上限</span>
          <strong className="mt-[3px] block font-mono text-[20px] font-semibold leading-[1.25] text-[var(--accent-primary)] tabular-nums">
            100
            <small className="ml-[3px] text-[11px] font-normal text-[var(--ink-secondary)]">
              关
            </small>
          </strong>
        </div>
        <div className="relative px-1 py-[11px] text-center before:absolute before:top-[12px] before:bottom-[12px] before:left-0 before:w-px before:bg-[var(--border-subtle)]">
          <span className="block text-[11px] text-[var(--ink-secondary)]">运行状态</span>
          <strong className="mt-[3px] block text-[15px] font-semibold leading-[1.5] text-[var(--accent-primary)]">
            {status?.run ? ROLE_RUN_STATUS_META[status.run.status].label : "暂无"}
          </strong>
        </div>
      </div>

      {status?.run?.status === "failed" && (
        <div className="mt-3">
          <Alert tone="danger" title="最近一次推图异常停止">
            {status.run.summary}（请手动核对当前卡槽，不承诺已自动恢复）
          </Alert>
        </div>
      )}

      {/* 3-Tab Underline Nav */}
      <div
        role="tablist"
        aria-label="推图子页面"
        className="grid h-[44px] grid-cols-3 border-b border-[var(--border-subtle)] bg-white dark:border-[var(--border-subtle)] dark:bg-transparent"
      >
        {(
          [
            { id: "logs", label: "运行日志" },
            { id: "settings", label: "推图设置" },
            { id: "avoid", label: "活动避让" },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setActiveTab(tab.id)}
              className={`relative flex h-full items-center justify-center text-[13px] transition-colors cursor-pointer ${
                active
                  ? "font-semibold text-[var(--accent-primary)]"
                  : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {tab.label}
              {active && (
                <span className="absolute bottom-0 left-1/2 h-[2px] w-[64px] -translate-x-1/2 bg-[var(--accent-primary)]" />
              )}
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="py-[14px]">
        {activeTab === "logs" && (
          <PushLogsCard
            roleId={role.id}
            roleName={role.name}
            compact
            refreshToken={logsRefreshToken}
            runSnapshot={extractPushLogsRunSnapshot(role.id, status)}
          />
        )}

        {activeTab === "settings" && (
          <PushLineupsCard
            roleId={role.id}
            roleName={role.name}
            pushRunning={Boolean(status?.running)}
            compact
            onNavigateAway={onClose}
          />
        )}

        {activeTab === "avoid" && (
          <div>
            <h3 className="m-0 border-b border-[var(--border-subtle)] pb-[12px] text-[15px] font-semibold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
              活动时段不上号
            </h3>
            <div className="divide-y divide-[var(--border-subtle)]">
              {PUSH_AVOID_ITEMS.map((item) => (
                <div
                  key={item.key}
                  className="flex min-h-[58px] items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-[14px] text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                      {item.name}
                    </div>
                    <div className="mt-[3px] text-[11px] text-[var(--ink-muted)]">
                      {item.schedule}
                    </div>
                  </div>
                  <Switch
                    checked={Boolean(settingsData?.values[item.key])}
                    disabled={
                      settingsQuery.isPending ||
                      updateSettingsMutation.isPending ||
                      !settingsData
                    }
                    onCheckedChange={(checked) =>
                      void toggleAvoid(item.key, checked)
                    }
                    label={`活动避让：${item.name}`}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Action Footer */}
      <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.3fr)] gap-[8px] border-t border-[var(--border-subtle)] pt-[12px]">
        <button
          type="button"
          disabled={pushQuery.isFetching || actionMutation.isPending}
          onClick={() => {
            const prevSyncKey = getPushLogsSyncKey(
              extractPushLogsRunSnapshot(role.id, status)
            );
            void runAction("level");
            void pushQuery.refetch().then((result) => {
              const nextSyncKey = getPushLogsSyncKey(
                extractPushLogsRunSnapshot(role.id, result.data)
              );
              if (!nextSyncKey || nextSyncKey === prevSyncKey) {
                setLogsRefreshToken((n) => n + 1);
              }
            });
          }}
          className="inline-flex h-[40px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-strong)] bg-white px-2 text-[13px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-canvas)] disabled:opacity-45 cursor-pointer"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${pushQuery.isFetching || actionMutation.isPending ? "animate-spin" : ""}`}
          />
          <span>刷新</span>
        </button>

        {status?.running ? (
          <button
            type="button"
            disabled={actionMutation.isPending}
            onClick={() => void runAction("push.stop")}
            className="inline-flex h-[40px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--status-danger)] bg-[var(--status-danger)] px-2 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            <Square className="h-3.5 w-3.5" />
            <span>关闭推图</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={actionMutation.isPending}
            onClick={() => void runAction("push.start")}
            className="inline-flex h-[40px] items-center justify-center gap-1.5 rounded-[8px] border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-2 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45 cursor-pointer"
          >
            <Play className="h-3.5 w-3.5" />
            <span>开启推图</span>
          </button>
        )}
      </div>
    </div>
  );
}
