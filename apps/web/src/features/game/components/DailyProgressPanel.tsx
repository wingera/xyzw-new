import { useMemo, useState } from "react";
import { Link } from "react-router";
import {
  Clock,
  Coins,
  Flame,
  Gift,
  PlusCircle,
  RefreshCw,
  Settings,
} from "lucide-react";
import type { ResourceKey, RoleSummary } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { ApiClientError } from "@/lib/api-client";
import {
  useRoleActionMutation,
  type ActionResponse,
} from "@/features/game/api";
import { useRoleResourceRefresh } from "@/features/game/useRoleResourceRefresh";
import { ResourceLogsSection } from "@/features/game/components/ResourceLogsSection";
import { MonthlyTaskSection } from "@/features/game/monthly/MonthlyTaskSection";
import {
  CORE_ASSET_METRICS,
  GROWTH_MATERIAL_METRICS,
} from "@/features/tokens/constants/resourceIcons";
import {
  formatResourceNumber,
  formatResourceSampleId,
  formatResourceUnknownLabel,
  formatSignedResourceDelta,
  getResourceSourceMeta,
} from "@/features/tokens/resourceRefreshDiff";
import {
  ExactResourceNumber,
  ResourceRefreshSummaryBar,
} from "@/features/tokens/components/ResourceRefreshSummaryBar";
import { DailyTaskStatusCard } from "@/features/role-settings/components/DailyTaskStatusCard";

function formatDurationSec(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h} 小时 ${String(m).padStart(2, "0")} 分`;
  if (m > 0) return `${m} 分 ${String(sec).padStart(2, "0")} 秒`;
  return `${sec} 秒`;
}

interface DailyProgressPanelProps {
  role: RoleSummary;
}

export function DailyProgressPanel({ role }: DailyProgressPanelProps) {
  const [resourceLogsRefreshToken, setResourceLogsRefreshToken] = useState(0);
  const {
    effectiveResources,
    isRefreshing,
    refreshDiff,
    refreshError,
    handleRefresh: handleSyncResources,
  } = useRoleResourceRefresh({
    role,
    onSuccessAfterDiff: async () => {
      setResourceLogsRefreshToken((n) => n + 1);
    },
  });
  const actionMutation = useRoleActionMutation(role.id);

  const [hangupState, setHangupState] = useState<ActionResponse["hangup"] | null>(
    null
  );
  const [consumptionList, setConsumptionList] = useState<
    NonNullable<ActionResponse["consumption"]> | null
  >(null);
  const [notice, setNotice] = useState<{
    tone: "ok" | "warn" | "danger";
    message: string;
  } | null>(null);

  const resourceMap = useMemo(() => {
    const map = new Map<ResourceKey, { value: number | null; delta: number | null }>();
    for (const item of effectiveResources?.items ?? []) {
      map.set(item.key, { value: item.value, delta: item.delta });
    }
    return map;
  }, [effectiveResources]);

  const hangupPct =
    hangupState && hangupState.hangUpTime > 0
      ? Math.min(
          100,
          Math.round((hangupState.elapsed / hangupState.hangUpTime) * 100)
        )
      : 0;

  const handleHangupAction = async (
    actionId: "hangup.status" | "hangup.extend" | "hangup.claim"
  ) => {
    setNotice(null);
    const label =
      actionId === "hangup.status"
        ? "查询挂机状态"
        : actionId === "hangup.extend"
          ? "挂机加钟"
          : "领取挂机收益";
    try {
      const res = await actionMutation.mutateAsync({ actionId });
      if (res.hangup) {
        setHangupState(res.hangup);
      }
      setNotice({
        tone: "ok",
        message: res.hangup
          ? `${label}成功：已挂机 ${formatDurationSec(res.hangup.elapsed)}，剩余上限 ${formatDurationSec(res.hangup.remaining)}。`
          : `${label}已完成。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : `${label}失败`,
      });
    }
  };

  const handleQueryConsumption = async () => {
    setNotice(null);
    try {
      const res = await actionMutation.mutateAsync({ actionId: "consumption" });
      const items = res.consumption ?? [];
      setConsumptionList(items);
      setNotice({
        tone: "ok",
        message:
          items.length > 0
            ? `已同步 ${items.length} 项含金砖任务的活动消费进度。`
            : "当前没有进行中的金砖消费活动。",
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "查询活动消费进度失败",
      });
    }
  };

  return (
    <div className="space-y-5">
      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      <DailyTaskStatusCard roleId={role.id} compact />

      {/* 1. 月度任务 */}
      <Panel className="p-4 sm:p-5">
        <MonthlyTaskSection role={role} allowCustomCap layout="wide" />
      </Panel>

      {/* 2. 挂机状态、加钟与领取 */}
      <div className="grid gap-4 lg:grid-cols-1">
        <Panel className="flex flex-col justify-between p-4 gap-3.5">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <Clock className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>挂机收益与加钟</span>
              </div>
              <Badge
                tone={
                  hangupState
                    ? hangupState.remaining === 0
                      ? "warn"
                      : "ok"
                    : "neutral"
                }
                className="tabular-nums"
              >
                {hangupState ? `${hangupPct}%` : "未同步"}
              </Badge>
            </div>

            {hangupState ? (
              <div className="space-y-2.5">
                <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-fill)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-300"
                    style={{ width: `${hangupPct}%` }}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                  <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--ink-muted)]">已累计</div>
                    <div className="font-semibold text-[var(--ink-primary)]">
                      {formatDurationSec(hangupState.elapsed)}
                    </div>
                  </div>
                  <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--ink-muted)]">剩余上限</div>
                    <div className="font-semibold text-[var(--ink-primary)]">
                      {formatDurationSec(hangupState.remaining)}
                    </div>
                  </div>
                </div>
                <div className="text-[11px] text-[var(--ink-muted)] font-mono tabular-nums">
                  上限 {formatDurationSec(hangupState.hangUpTime)} · 上次领取{" "}
                  {hangupState.lastTime > 0
                    ? new Date(hangupState.lastTime * 1000).toLocaleString()
                    : "—"}
                </div>
              </div>
            ) : (
              <p className="text-[12px] leading-5 text-[var(--ink-secondary)]">
                实时查询当前挂机累计时长与剩余上限，支持一键加钟（最多 4 次，无增长即停）与领取挂机收益。
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="secondary"
              disabled={actionMutation.isPending}
              onClick={() => void handleHangupAction("hangup.status")}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              查状态
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={actionMutation.isPending}
              onClick={() => void handleHangupAction("hangup.extend")}
            >
              <PlusCircle className="h-3.5 w-3.5" />
              加钟
            </Button>
            <Button
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() => void handleHangupAction("hangup.claim")}
            >
              <Gift className="h-3.5 w-3.5" />
              领取
            </Button>
            <Button variant="ghost" size="sm" asChild>
              <Link
                to={`/workspace/settings/${encodeURIComponent(role.id)}?cat=daily`}
                className="no-underline"
              >
                <Settings className="h-3.5 w-3.5" />
                开关
              </Link>
            </Button>
          </div>
        </Panel>
      </div>

      {/* 2.5 金砖消费活动进度 */}
      <Panel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
            <Flame className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>金砖与活动消费进度</span>
            {consumptionList && (
              <Badge tone="neutral" className="tabular-nums">
                {consumptionList.length} 项活动
              </Badge>
            )}
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={actionMutation.isPending}
            onClick={() => void handleQueryConsumption()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${actionMutation.isPending ? "animate-spin" : ""}`}
            />
            查询消费进度
          </Button>
        </div>
        <div className="p-4">
          {consumptionList === null ? (
            <div className="text-center text-xs text-[var(--ink-muted)] py-2">
              点击右上角「查询消费进度」读取当前含金砖任务的活动进度（金砖消耗、招募、宝箱、钓鱼与盐罐）。
            </div>
          ) : consumptionList.length === 0 ? (
            <div className="text-center text-xs text-[var(--ink-secondary)] py-2">
              当前没有进行中的金砖消费任务活动。
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {consumptionList.map((act) => (
                <div
                  key={act.activityId}
                  className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-fill)]/40 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12px] font-semibold text-[var(--ink-primary)]">
                      活动 #{act.activityId}
                    </span>
                    <Badge tone="accent" className="font-mono tabular-nums">
                      金砖 {act.gold.toLocaleString()}
                    </Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                    <div className="rounded-[8px] bg-[var(--surface-panel)] px-2 py-1">
                      <span className="text-[var(--ink-muted)]">招募：</span>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {act.recruit !== null ? act.recruit.toLocaleString() : "—"}
                      </span>
                    </div>
                    <div className="rounded-[8px] bg-[var(--surface-panel)] px-2 py-1">
                      <span className="text-[var(--ink-muted)]">宝箱：</span>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {act.chest !== null ? act.chest.toLocaleString() : "—"}
                      </span>
                    </div>
                    <div className="rounded-[8px] bg-[var(--surface-panel)] px-2 py-1">
                      <span className="text-[var(--ink-muted)]">钓鱼：</span>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {act.catch !== null ? act.catch.toLocaleString() : "—"}
                      </span>
                    </div>
                    <div className="rounded-[8px] bg-[var(--surface-panel)] px-2 py-1">
                      <span className="text-[var(--ink-muted)]">盐罐：</span>
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {act.jar !== null ? act.jar.toLocaleString() : "—"}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Panel>

      {/* 3. 核心资源实时快照 + 最近资源变动日志 */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
            <div className="flex flex-wrap items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
              <Coins className="h-4 w-4 text-[var(--accent-primary)]" />
              <span>核心资源与核实项快照</span>
              {effectiveResources && (
                <span className="font-mono text-[11px] font-normal text-[var(--ink-muted)] tabular-nums">
                  {new Date(effectiveResources.sampledAt).toLocaleString()}
                  {formatResourceSampleId(effectiveResources.sampleId)
                    ? ` · 采样 #${formatResourceSampleId(effectiveResources.sampleId)}`
                    : ""}
                </span>
              )}
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={isRefreshing}
              onClick={() => void handleSyncResources()}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              />
              {isRefreshing ? "同步中..." : "同步 23 项资源"}
            </Button>
          </div>
          <ResourceRefreshSummaryBar
            diff={refreshDiff}
            errorMessage={refreshError}
            expandable={true}
            className="mx-4 mt-3"
          />
          <div className="grid grid-cols-2 gap-2.5 p-4 sm:grid-cols-3">
            {[
              ...CORE_ASSET_METRICS,
              ...GROWTH_MATERIAL_METRICS.filter(
                (m) =>
                  m.key === "spirit-shell" ||
                  m.key === "fish-pearl" ||
                  m.key === "pearl"
              ),
            ].map((metric) => {
              const key = metric.key as ResourceKey;
              const live = resourceMap.get(key);
              const sourceMeta = getResourceSourceMeta(
                key,
                effectiveResources?.sources
              );
              const change = refreshDiff?.byKey.get(key);
              const refreshFmt = change
                ? formatSignedResourceDelta(change.diff)
                : null;
              const cumulativeFmt =
                live && live.delta !== null
                  ? formatSignedResourceDelta(live.delta)
                  : null;
              return (
                <div
                  key={metric.key}
                  title={sourceMeta?.detail ?? metric.label}
                  className="flex items-start gap-2 rounded-[10px] bg-[var(--surface-fill)]/55 px-3 py-2"
                >
                  <img
                    src={metric.icon}
                    alt={metric.label}
                    className="mt-0.5 h-5 w-5 shrink-0 object-contain"
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1 text-[11px] text-[var(--ink-muted)]">
                      <span>{metric.label}</span>
                      {sourceMeta && (
                        <span
                          className={`text-[10px] ${
                            sourceMeta.tone === "danger"
                              ? "text-[var(--status-danger)]"
                              : sourceMeta.tone === "warn"
                                ? "text-[var(--status-warn)]"
                                : "text-[var(--ink-muted)]"
                          }`}
                        >
                          · {sourceMeta.label}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[13px]">
                      {live && live.value !== null ? (
                        <ExactResourceNumber
                          formatted={formatResourceNumber(live.value)}
                          label={metric.label}
                          className="font-semibold text-[var(--ink-primary)]"
                        />
                      ) : effectiveResources ? (
                        <span
                          className={`font-mono text-[12px] font-semibold ${
                            sourceMeta?.source === "conflict"
                              ? "text-[var(--status-danger)]"
                              : "text-[var(--status-warn)]"
                          }`}
                        >
                          {formatResourceUnknownLabel(
                            key,
                            effectiveResources.sources
                          )}
                        </span>
                      ) : (
                        <span className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
                          —
                        </span>
                      )}
                      {refreshFmt && change && (
                        <ExactResourceNumber
                          formatted={refreshFmt}
                          label={`${metric.label}本次刷新变动`}
                          prefix="本次 "
                          className={`text-[11px] font-semibold ${
                            change.diff < 0
                              ? "text-[var(--status-danger)]"
                              : "text-[var(--status-ok)]"
                          }`}
                        />
                      )}
                    </div>
                    {cumulativeFmt && live && live.delta !== null && (
                      <div className="text-[10px]">
                        <ExactResourceNumber
                          formatted={cumulativeFmt}
                          label={`${metric.label}累计差值`}
                          prefix="累计 "
                          className={
                            live.delta < 0
                              ? "text-[var(--status-danger)]"
                              : "text-[var(--status-ok)]"
                          }
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>

        <ResourceLogsSection
          roleId={role.id}
          refreshToken={resourceLogsRefreshToken}
        />
      </div>
    </div>
  );
}
