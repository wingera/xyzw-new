import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  BarChart3,
  Box,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Coins,
  Compass,
  Copy,
  FileText,
  Flame,
  Gift,
  History,
  Home,
  Layers,
  Mountain, Snowflake,
  PauseCircle,
  Pencil,
  Play,
  PlayCircle,
  RefreshCw,
  Settings,
  ShieldAlert,
  Swords, Ticket, Trash2, TrendingUp, Trophy, Users,
} from "lucide-react";
import type { ResourceKey, RoleSummary } from "@xyzw/contracts";
import { Badge } from "@/components/ui/Badge";
import { BrandMark } from "@/components/ui/BrandMark";
import { Button } from "@/components/ui/Button";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useRoleResourceRefresh } from "@/features/game/useRoleResourceRefresh";
import { ResourceLogsSection } from "@/features/game/components/ResourceLogsSection";
import {
  parseSettingsConflicts,
  useUpdateRoleSettingsMutation,
} from "@/features/role-settings/api";
import {
  CORE_ASSET_METRICS,
  GAMEPLAY_PROP_METRICS,
  GROWTH_MATERIAL_METRICS,
  type ResourceMetricItem,
} from "@/features/tokens/constants/resourceIcons";
import {
  formatRoleCardPower,
  type RoleWithOptionalPower,
} from "@/features/tokens/roleListUtils";
import { hasWxRolePower } from "@/features/tokens/wxRoleDisplay";
import {
  resolveGameRoleId,
  resolveSafeAvatarUrl,
} from "@/features/tokens/roleResourceCache";
import {
  formatResourceNumber,
  formatResourceSampleId,
  formatResourceUnknownLabel,
  formatSignedResourceDelta,
  getResourceSourceMeta,
  type FormattedResourceNumber,
  type ResourceSourceBadgeMeta,
} from "@/features/tokens/resourceRefreshDiff";
import {
  ExactResourceNumber,
  ResourceRefreshSummaryBar,
} from "@/features/tokens/components/ResourceRefreshSummaryBar";
import { focusGameWindow, useH5Window } from "@/features/game/h5Window";
import type { RoleQuickActionId } from "@/features/tokens/components/quick-actions/RoleQuickActionModal";

interface QuickFeatureItem {
  actionId: RoleQuickActionId;
  label: string;
  icon: typeof Users;
  badge?: string;
}

const QUICK_FEATURES: QuickFeatureItem[] = [
  { actionId: "lineup", label: "云端阵容", icon: Users },
  { actionId: "push", label: "推图", icon: Compass, badge: "NEW" },
  { actionId: "salt-report", label: "盐场战报", icon: BarChart3 },
  { actionId: "peach", label: "蟠桃园", icon: Gift },
  { actionId: "snow", label: "雪场假日", icon: Snowflake, badge: "NEW" },
  { actionId: "resource-use", label: "资源消耗", icon: TrendingUp },
  { actionId: "monthly", label: "月度任务", icon: CalendarDays },
  { actionId: "weird-tower", label: "怪异塔", icon: Layers },
  { actionId: "arena", label: "竞技场", icon: Trophy },
  { actionId: "club-pvp", label: "切磋/俱乐部", icon: Swords },
  { actionId: "camp", label: "营地挑战", icon: Home },
  { actionId: "apex", label: "逐鹿盐山", icon: Mountain },
  { actionId: "logs", label: "日志", icon: FileText },
  { actionId: "switch-server", label: "切换区服", icon: ArrowLeftRight },
];

interface DisplayResourceMetric {
  key: ResourceKey;
  label: string;
  icon: string;
  hasSynced: boolean;
  value: FormattedResourceNumber | null;
  unknownLabel: string | null;
  cumulativeDelta: { formatted: FormattedResourceNumber; negative: boolean } | null;
  refreshDelta: { formatted: FormattedResourceNumber; negative: boolean } | null;
  sourceMeta: ResourceSourceBadgeMeta | null;
}

interface RoleOverviewCardProps {
  role: RoleWithOptionalPower;
  selected: boolean;
  isActiveRole: boolean;
  groupLabel?: string;
  pausedUntil?: string | null;
  reconnectAfter?: string | null;
  settingsUpdatedAt?: string;
  updating: boolean;
  onToggleSelect: () => void;
  onSetActive: () => void;
  onToggleAutoTask: (enabled: boolean) => void;
  onEdit: () => void;
  onActivate: () => void;
  onOpenQuickAction: (actionId: RoleQuickActionId) => void;
  onDelete: () => void;
}

function formatCountdown(targetIso: string | null | undefined, nowMs: number): string | null {
  if (!targetIso) return null;
  const diff = new Date(targetIso).getTime() - nowMs;
  if (diff <= 0) return null;
  const totalSec = Math.ceil(diff / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}分${String(secs).padStart(2, "0")}秒`;
}

function ResourceItemRow({
  item,
  spanFullMobile = false,
}: {
  item: DisplayResourceMetric;
  spanFullMobile?: boolean;
}) {
  return (
    <div
      title={
        item.sourceMeta
          ? `${item.label} · ${item.sourceMeta.detail}`
          : item.label
      }
      className={`min-w-0 flex items-start gap-1.5 text-[13px] ${
        spanFullMobile ? "col-span-2 sm:col-span-1" : ""
      }`}
    >
      <img
        src={item.icon}
        alt={item.label}
        className="mt-0.5 h-[18px] w-[18px] shrink-0 object-contain"
        loading="lazy"
      />
      <div className="min-w-0 flex-1 space-y-0.5 leading-tight">
        <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
          {item.value ? (
            <ExactResourceNumber
              formatted={item.value}
              label={item.label}
              className="font-semibold text-[var(--ink-primary)]"
            />
          ) : (
            <span className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
              0
            </span>
          )}
          {item.refreshDelta && (
            <ExactResourceNumber
              formatted={item.refreshDelta.formatted}
              label={`${item.label}本次刷新变动`}
              prefix="本次 "
              className={`text-[11px] font-semibold ${
                item.refreshDelta.negative
                  ? "text-[var(--status-danger)]"
                  : "text-[var(--status-ok)]"
              }`}
            />
          )}
        </div>
        {(item.cumulativeDelta || item.sourceMeta) && (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px]">
            {item.cumulativeDelta && (
              <ExactResourceNumber
                formatted={item.cumulativeDelta.formatted}
                label={`${item.label}累计差值`}
                prefix="累计 "
                className={
                  item.cumulativeDelta.negative
                    ? "text-[var(--status-danger)]"
                    : "text-[var(--status-ok)]"
                }
              />
            )}
            {item.sourceMeta && (
              <span
                className={
                  item.sourceMeta.tone === "danger"
                    ? "text-[var(--status-danger)]"
                    : item.sourceMeta.tone === "warn"
                      ? "text-[var(--status-warn)]"
                      : "text-[var(--ink-muted)]"
                }
              >
                {item.sourceMeta.label}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function RoleAvatar({
  avatarUrl,
  name,
}: {
  avatarUrl?: string | null;
  name: string;
}) {
  const safeUrl = resolveSafeAvatarUrl(avatarUrl);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (!safeUrl || failedUrl === safeUrl) {
    return <BrandMark size="md" />;
  }

  return (
    <img
      src={safeUrl}
      alt={`${name} 游戏头像`}
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailedUrl(safeUrl)}
      className="h-9 w-9 shrink-0 select-none rounded-[22.5%] object-cover ring-1 ring-black/10 dark:ring-white/15 shadow-xs"
    />
  );
}

const CONNECTION_LABELS: Record<
  RoleSummary["connectionState"],
  { text: string; toneClass: string }
> = {
  connected: { text: "已连线", toneClass: "text-[var(--status-ok)]" },
  connecting: { text: "连线中", toneClass: "text-[var(--status-warn)]" },
  error: { text: "异常", toneClass: "text-[var(--status-danger)]" },
  disconnected: { text: "已托管", toneClass: "text-[var(--ink-primary)]" },
  unconfigured: { text: "未配置", toneClass: "text-[var(--ink-muted)]" },
};

export function RoleOverviewCard({
  role,
  selected,
  isActiveRole,
  groupLabel,
  pausedUntil,
  reconnectAfter,
  settingsUpdatedAt,
  updating,
  onToggleSelect,
  onSetActive,
  onToggleAutoTask,
  onEdit,
  onActivate,
  onOpenQuickAction,
  onDelete,
}: RoleOverviewCardProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const h5Session = useH5Window(role.id);
  const updateSettingsMutation = useUpdateRoleSettingsMutation();
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [featuresOpen, setFeaturesOpen] = useState(true);
  const [copiedId, setCopiedId] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pausePanelOpen, setPausePanelOpen] = useState(false);
  const [pauseMinutesInput, setPauseMinutesInput] = useState("60");
  const [pauseFeedback, setPauseFeedback] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!pausedUntil && !reconnectAfter) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pausedUntil, reconnectAfter]);

  const [resourceLogsRefreshToken, setResourceLogsRefreshToken] = useState(0);
  const logsOpenRef = useRef(logsOpen);
  logsOpenRef.current = logsOpen;

  const {
    effectiveResources,
    isRefreshing,
    refreshDiff,
    refreshError,
    handleRefresh: handleReloadResources,
  } = useRoleResourceRefresh({
    role,
    onSuccessAfterDiff: async () => {
      // Refresh role list so updated avatarUrl, gameRoleId, and power (when persisted) stay synced
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles });
      if (logsOpenRef.current) {
        setResourceLogsRefreshToken((n) => n + 1);
      }
    },
  });

  const pauseRemaining = formatCountdown(pausedUntil, nowMs);
  const reconnectRemaining = formatCountdown(reconnectAfter, nowMs);
  const powerText = formatRoleCardPower(role.power);
  const powerKnown = hasWxRolePower(role.power);

  const handleQuickPause = async () => {
    const mins = Number(pauseMinutesInput.trim());
    if (!Number.isInteger(mins) || mins < 1 || mins > 1440) {
      setPauseFeedback("暂停时长须为 1–1440 的整数分钟");
      return;
    }
    const expectedUpdatedAt = settingsUpdatedAt;
    if (!expectedUpdatedAt) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles, exact: true });
      setPauseFeedback("角色配置版本尚未加载完成，请稍后重试");
      return;
    }
    setPauseFeedback(null);
    try {
      const until = new Date(Date.now() + mins * 60_000).toISOString();
      await updateSettingsMutation.mutateAsync({
        roleId: role.id,
        payload: { pausedUntil: until, expectedUpdatedAt },
      });
      setNowMs(Date.now());
      setPausePanelOpen(false);
    } catch (error) {
      if (parseSettingsConflicts(error).length > 0) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.roleSettings(role.id),
        });
        setPauseFeedback("配置已在其他窗口更新，已同步最新状态，请重试");
        return;
      }
      setPauseFeedback(
        error instanceof ApiClientError ? error.message : "设置暂停上号失败"
      );
    }
  };

  const handleQuickResume = async () => {
    const expectedUpdatedAt = settingsUpdatedAt;
    if (!expectedUpdatedAt) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles, exact: true });
      setPauseFeedback("角色配置版本尚未加载完成，请稍后重试");
      return;
    }
    setPauseFeedback(null);
    try {
      await updateSettingsMutation.mutateAsync({
        roleId: role.id,
        payload: { pausedUntil: null, expectedUpdatedAt },
      });
    } catch (error) {
      if (parseSettingsConflicts(error).length > 0) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.roleSettings(role.id),
        });
        setPauseFeedback("配置已在其他窗口更新，已同步最新状态，请重试");
        return;
      }
      setPauseFeedback(
        error instanceof ApiClientError ? error.message : "解除暂停失败"
      );
    }
  };

  const importDateCompact = role.createdAt.slice(0, 10).replace(/-/g, "");
  const gameRoleId = resolveGameRoleId(role);
  const connMeta = CONNECTION_LABELS[role.connectionState];

  const liveMap = useMemo(() => {
    const map = new Map<ResourceKey, { value: number | null; delta: number | null }>();
    for (const item of effectiveResources?.items ?? []) {
      map.set(item.key, { value: item.value, delta: item.delta });
    }
    return map;
  }, [effectiveResources]);

  const mapMetrics = (
    templates: readonly ResourceMetricItem[]
  ): DisplayResourceMetric[] => {
    const hasSynced = Boolean(effectiveResources);
    const sources = effectiveResources?.sources;
    return templates.map((t) => {
      const key = t.key as ResourceKey;
      const sourceMeta = getResourceSourceMeta(key, sources);
      if (!hasSynced) {
        return {
          key,
          label: t.label,
          icon: t.icon,
          hasSynced: false,
          value: null,
          unknownLabel: null,
          cumulativeDelta: null,
          refreshDelta: null,
          sourceMeta: null,
        };
      }
      const live = liveMap.get(key);
      if (!live || live.value === null) {
        return {
          key,
          label: t.label,
          icon: t.icon,
          hasSynced: true,
          value: null,
          unknownLabel: formatResourceUnknownLabel(key, sources),
          cumulativeDelta: null,
          refreshDelta: null,
          sourceMeta,
        };
      }
      const change = refreshDiff?.byKey.get(key);
      const refreshFmt = change ? formatSignedResourceDelta(change.diff) : null;
      const cumulativeFmt =
        live.delta !== null ? formatSignedResourceDelta(live.delta) : null;
      return {
        key,
        label: t.label,
        icon: t.icon,
        hasSynced: true,
        value: formatResourceNumber(live.value),
        unknownLabel: null,
        cumulativeDelta:
          cumulativeFmt && live.delta !== null
            ? { formatted: cumulativeFmt, negative: live.delta < 0 }
            : null,
        refreshDelta:
          refreshFmt && change
            ? { formatted: refreshFmt, negative: change.diff < 0 }
            : null,
        sourceMeta,
      };
    });
  };

  const coreMetrics = useMemo(
    () => mapMetrics(CORE_ASSET_METRICS),
    [effectiveResources, liveMap, refreshDiff]
  );
  const growthMetrics = useMemo(
    () => mapMetrics(GROWTH_MATERIAL_METRICS),
    [effectiveResources, liveMap, refreshDiff]
  );
  const propMetrics = useMemo(
    () => mapMetrics(GAMEPLAY_PROP_METRICS),
    [effectiveResources, liveMap, refreshDiff]
  );

  const handleCopyId = async () => {
    if (!gameRoleId) return;
    await navigator.clipboard.writeText(gameRoleId);
    setCopiedId(true);
    window.setTimeout(() => setCopiedId(false), 1500);
  };

  const handleToggleResources = () => {
    const nextOpen = !resourcesOpen;
    setResourcesOpen(nextOpen);
    if (nextOpen && !isRefreshing) {
      void handleReloadResources();
    }
  };

  return (
    <Panel
      className={`overflow-hidden transition-shadow ${
        isActiveRole ? "ring-2 ring-[var(--accent-primary)]/40" : ""
      }`}
    >
      {/* Top Role Header */}
      <div className="p-4 space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              aria-label={`选择 ${role.name}`}
              className="h-4 w-4 shrink-0 accent-[var(--accent-primary)]"
            />
            <RoleAvatar avatarUrl={role.avatarUrl} name={role.name} />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[16px] font-semibold text-[var(--ink-primary)]">
                  {role.name}
                </span>
                <button
                  type="button"
                  onClick={onEdit}
                  aria-label={`编辑 ${role.name}`}
                  className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--surface-fill)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={isRefreshing}
                  onClick={() => void handleReloadResources()}
                  title="刷新角色资料与资源快照"
                  aria-label={`刷新 ${role.name} 资料与资源`}
                  className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--ink-muted)] hover:bg-[var(--surface-fill)] hover:text-[var(--accent-primary)] disabled:opacity-40 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
                  />
                </button>
                {groupLabel && <Badge tone="neutral">{groupLabel}</Badge>}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)]">
                <span>凭证 {role.tokenMasked}</span>
                {gameRoleId ? (
                  <button
                    type="button"
                    onClick={() => void handleCopyId()}
                    title={`复制游戏内角色 ID：${gameRoleId}`}
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                  >
                    <span>游戏ID {gameRoleId}</span>
                    {copiedId ? (
                      <Check className="h-3 w-3 text-[var(--status-ok)]" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </button>
                ) : (
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    游戏ID 待同步
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-1">
            <Switch
              checked={role.autoTaskEnabled}
              disabled={updating}
              onCheckedChange={onToggleAutoTask}
              label={`切换 ${role.name} 运行状态`}
            />
            <Badge tone={role.autoTaskEnabled ? "ok" : "neutral"}>
              {role.autoTaskEnabled ? "运行中" : "已暂停"}
            </Badge>
          </div>
        </div>

        {/* 4-Column Meta Strip (Server / Power / Connection / Import Date) */}
        <div className="grid grid-cols-2 divide-y divide-[var(--border-subtle)] rounded-[12px] bg-[var(--surface-fill)]/55 text-center text-[12px] sm:grid-cols-4 sm:divide-x sm:divide-y-0">
          <div className="px-2 py-2">
            <span className="font-mono font-semibold text-[var(--ink-primary)]">
              {role.server}
            </span>
          </div>
          <div className="px-2 py-2">
            <span className="text-[var(--ink-secondary)]">战力 </span>
            <span
              className={`font-mono font-semibold tabular-nums ${
                powerKnown
                  ? "text-[var(--ink-primary)]"
                  : "text-[var(--ink-muted)]"
              }`}
              title={
                powerKnown
                  ? `精确战力：${Number(role.power).toLocaleString()}`
                  : "角色摘要暂未下发战力字段"
              }
            >
              {powerText}
            </span>
          </div>
          <div className="px-2 py-2">
            <span className="text-[var(--ink-secondary)]">状态 </span>
            <span className={`font-medium ${connMeta.toneClass}`}>
              {connMeta.text}
            </span>
          </div>
          <div className="px-2 py-2">
            <span className="text-[var(--ink-secondary)]">导入 </span>
            <span className="font-mono text-[var(--ink-primary)] tabular-nums">
              {importDateCompact}
            </span>
          </div>
        </div>

        {/* Pause / Cooldown Status & Quick Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-[var(--surface-fill)]/40 px-3 py-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {reconnectRemaining ? (
              <span className="inline-flex items-center gap-1 font-medium text-[var(--status-warn)] tabular-nums">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                防顶号冷却中 · 剩余 {reconnectRemaining}
              </span>
            ) : pauseRemaining ? (
              <span className="inline-flex items-center gap-1 font-medium text-[var(--status-warn)] tabular-nums">
                <Clock className="h-3.5 w-3.5 shrink-0" />
                暂停上号中 · 剩余 {pauseRemaining}
              </span>
            ) : (
              <span className="text-[var(--ink-secondary)]">
                上号状态：正常可调度
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {pauseRemaining ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={updateSettingsMutation.isPending}
                onClick={() => void handleQuickResume()}
              >
                <PlayCircle className="h-3.5 w-3.5" />
                恢复上号
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={updateSettingsMutation.isPending}
                onClick={() => {
                  setPauseFeedback(null);
                  setPausePanelOpen((v) => !v);
                }}
              >
                <PauseCircle className="h-3.5 w-3.5" />
                {pausePanelOpen ? "取消暂停" : "暂停上号"}
              </Button>
            )}
          </div>
        </div>

        {pausePanelOpen && !pauseRemaining && (
          <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2 text-[12px]">
            <span className="text-[var(--ink-secondary)]">暂停时长</span>
            <input
              type="number"
              min={1}
              max={1440}
              step={1}
              value={pauseMinutesInput}
              onChange={(e) => setPauseMinutesInput(e.target.value)}
              aria-label={`暂停 ${role.name} 上号分钟数`}
              className="h-7 w-16 rounded-[8px] bg-[var(--surface-fill)] px-2 text-center font-mono text-[13px] font-semibold text-[var(--ink-primary)]"
            />
            <span className="text-[var(--ink-muted)]">分钟</span>
            {[30, 60, 120].map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setPauseMinutesInput(String(m))}
                className="rounded-full bg-[var(--surface-fill)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] cursor-pointer"
              >
                {m}分
              </button>
            ))}
            <Button
              type="button"
              size="sm"
              disabled={updateSettingsMutation.isPending}
              onClick={() => void handleQuickPause()}
            >
              确认暂停
            </Button>
            {pauseFeedback && (
              <span className="text-[11px] text-[var(--status-danger)]">
                {pauseFeedback}
              </span>
            )}
          </div>
        )}
        {pauseFeedback && (!pausePanelOpen || Boolean(pauseRemaining)) && (
          <div className="px-1 text-[11px] text-[var(--status-danger)]">
            {pauseFeedback}
          </div>
        )}

        {/* 3 Primary Action Buttons */}
        <div className="grid grid-cols-3 gap-2">
          <Button
            size="md"
            onClick={() => {
              onSetActive();
              navigate(`/workspace/settings/${encodeURIComponent(role.id)}`);
            }}
          >
            <Settings className="h-4 w-4" />
            任务设置
          </Button>
          <Button variant="secondary" size="md" onClick={onActivate}>
            <Ticket className="h-4 w-4" />
            使用卡密
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              onSetActive();
              if (h5Session?.active) {
                focusGameWindow(role.id);
              } else {
                onOpenQuickAction("h5");
              }
            }}
          >
            {h5Session?.active ? (
              <span
                className={
                  h5Session.phase === "ready"
                    ? "h-2 w-2 rounded-full bg-[var(--status-ok-fill)]"
                    : "h-2 w-2 animate-pulse rounded-full bg-[var(--status-warn)]"
                }
                aria-hidden="true"
              />
            ) : (
              <Play className="h-4 w-4" />
            )}
            {h5Session?.active ? "展开H5游戏" : "H5游戏"}
          </Button>
        </div>
      </div>

      {/* Collapsible Resource Overview */}
      <div className="border-t border-[var(--border-subtle)]">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <button
            type="button"
            onClick={handleToggleResources}
            className="flex items-center gap-2 text-left text-[14px] font-semibold text-[var(--ink-primary)] cursor-pointer"
          >
            <Coins className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>资源概览</span>
            {effectiveResources && (
              <span className="text-[11px] font-normal text-[var(--ink-muted)] tabular-nums">
                {`上次更新 ${new Date(effectiveResources.sampledAt).toLocaleString()}${
                  formatResourceSampleId(effectiveResources.sampleId)
                    ? ` · 采样 #${formatResourceSampleId(effectiveResources.sampleId)}`
                    : ""
                }`}
              </span>
            )}
          </button>
          <div className="flex items-center gap-1.5">
            {resourcesOpen && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setLogsOpen((v) => !v)}
                >
                  <History className="h-3.5 w-3.5" />
                  {logsOpen ? "收起变动" : "变动日志"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={isRefreshing}
                  onClick={() => void handleReloadResources()}
                >
                  <RefreshCw
                    className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`}
                  />
                  {isRefreshing ? "同步中" : "刷新"}
                </Button>
              </>
            )}
            <button
              type="button"
              onClick={handleToggleResources}
              className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--accent-primary)] cursor-pointer"
            >
              {resourcesOpen ? "收起" : "展开"}
              {resourcesOpen ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        <ResourceRefreshSummaryBar
          diff={refreshDiff}
          errorMessage={refreshError}
          expandable={true}
          className="mx-4 mb-3"
        />

        {resourcesOpen && (
          <div className="mx-4 mb-4 space-y-3.5 rounded-[14px] bg-[var(--surface-fill)]/55 p-3.5">
            {/* Core Assets (5) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12px] text-[var(--ink-secondary)]">
                <span className="font-medium">核心资产</span>
                <span>{coreMetrics.length} 项</span>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
                {coreMetrics.map((m, idx) => (
                  <ResourceItemRow
                    key={m.key}
                    item={m}
                    spanFullMobile={
                      idx === coreMetrics.length - 1 &&
                      coreMetrics.length % 2 === 1
                    }
                  />
                ))}
              </div>
            </div>

            {/* Growth Materials (10) */}
            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between text-[12px] text-[var(--ink-secondary)]">
                <span className="font-medium">养成材料</span>
                <span>{growthMetrics.length} 项</span>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
                {growthMetrics.map((m) => (
                  <ResourceItemRow key={m.key} item={m} />
                ))}
              </div>
            </div>

            {/* Gameplay Props (8) */}
            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between text-[12px] text-[var(--ink-secondary)]">
                <span className="font-medium">玩法道具</span>
                <span>{propMetrics.length} 项</span>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
                {propMetrics.map((m) => (
                  <ResourceItemRow key={m.key} item={m} />
                ))}
              </div>
            </div>

            {logsOpen && (
              <div className="border-t border-[var(--border-subtle)] pt-3">
                <ResourceLogsSection
                  roleId={role.id}
                  compact
                  refreshToken={resourceLogsRefreshToken}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Collapsible More Features 4-Column Grid */}
      <div className="border-t border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => setFeaturesOpen((v) => !v)}
          className="flex w-full items-center justify-between px-4 py-3 text-left cursor-pointer"
        >
          <span className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
            <Box className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>更多功能</span>
          </span>
          <span className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--accent-primary)]">
            {featuresOpen ? "收起" : "展开"}
            {featuresOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </span>
        </button>

        {featuresOpen && (
          <div className="grid grid-cols-4 gap-1 px-3 pb-4">
            {QUICK_FEATURES.map((feat) => {
              const Icon = feat.icon;
              return (
                <button
                  key={feat.actionId}
                  type="button"
                  onClick={() => {
                    onSetActive();
                    onOpenQuickAction(feat.actionId);
                  }}
                  className="relative flex flex-col items-center justify-center gap-1.5 rounded-[12px] px-1 py-2.5 text-center transition-colors hover:bg-[var(--surface-fill)] active:scale-[0.96] cursor-pointer"
                >
                  {feat.badge && (
                    <span className="absolute right-2 top-1 rounded-full bg-[var(--status-warn)] px-1.5 text-[9px] font-bold text-white">
                      {feat.badge}
                    </span>
                  )}
                  <Icon className="h-5 w-5 text-[var(--accent-primary)]" />
                  <span className="text-[11px] font-medium text-[var(--ink-primary)] sm:text-[12px]">
                    {feat.label}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Destructive Delete Row */}
      <div className="border-t border-[var(--border-subtle)] px-4 py-2.5">
        {!confirmDelete ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--status-danger)] hover:opacity-80 cursor-pointer"
          >
            <Trash2 className="h-4 w-4" />
            <span>移入回收站</span>
          </button>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="flex items-center gap-1.5 font-medium text-[var(--status-danger)]">
              <Flame className="h-3.5 w-3.5" />
              确认将「{role.name}」移入回收站？（自动关闭调度，可在回收站恢复或永久删除）
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setConfirmDelete(false)}
              >
                取消
              </Button>
              <Button variant="danger" size="sm" onClick={onDelete}>
                确认移入
              </Button>
            </div>
          </div>
        )}
      </div>
    </Panel>
  );
}
