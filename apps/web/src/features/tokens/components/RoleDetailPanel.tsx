import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftRight,
  BarChart3,
  CalendarDays,
  Check,
  Clock,
  Compass,
  Copy,
  FileText,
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
  SlidersHorizontal,
  Swords, Ticket, Trash2, TrendingUp, Trophy, Users, X,
} from "lucide-react";
import type { ResourceKey, RoleSummary } from "@xyzw/contracts";
import { Badge } from "@/components/ui/Badge";
import { BrandMark } from "@/components/ui/BrandMark";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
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

const ALL_METRICS_BY_KEY = new Map<string, ResourceMetricItem>(
  [
    ...CORE_ASSET_METRICS,
    ...GROWTH_MATERIAL_METRICS,
    ...GAMEPLAY_PROP_METRICS,
  ].map((item) => [item.key, item])
);

/** Monster 3x3 default resource summary keys matching 01-角色管理-详情模式.png */
const MONSTER_SUMMARY_KEYS: readonly string[] = [
  "diamond",
  "recruit-token",
  "gold-fishing-rod",
  "gold",
  "white-jade",
  "colored-jade",
  "advance-stone",
  "iron",
  "pearl",
];

interface QuickFeatureButton {
  actionId: RoleQuickActionId;
  label: string;
  icon: typeof Users;
  badge?: string;
}

const MONSTER_QUICK_FEATURES: readonly QuickFeatureButton[] = [
  { actionId: "lineup", label: "云端阵容", icon: Users },
  { actionId: "push", label: "推图", icon: Compass, badge: "NEW" },
  { actionId: "monthly", label: "月度任务", icon: CalendarDays },
  { actionId: "arena", label: "竞技场", icon: Trophy },
  { actionId: "club-pvp", label: "切磋/俱乐部", icon: Swords },
  { actionId: "salt-report", label: "盐场战报", icon: BarChart3 },
  { actionId: "camp", label: "营地挑战", icon: Home },
  { actionId: "peach", label: "蟠桃园", icon: Gift },
  { actionId: "weird-tower", label: "怪异塔", icon: Layers },
  { actionId: "snow", label: "雪场假日", icon: Snowflake, badge: "NEW" },
  { actionId: "resource-use", label: "资源消耗", icon: TrendingUp },
  { actionId: "switch-server", label: "切换区服", icon: ArrowLeftRight },
  { actionId: "logs", label: "日志", icon: FileText },
  { actionId: "apex", label: "逐鹿盐山", icon: Mountain },
];

interface DisplayResourceMetric {
  key: ResourceKey;
  label: string;
  icon: string;
  hasSynced: boolean;
  value: FormattedResourceNumber | null;
  unknownLabel: string | null;
  cumulativeDelta: {
    formatted: FormattedResourceNumber;
    negative: boolean;
  } | null;
  refreshDelta: {
    formatted: FormattedResourceNumber;
    negative: boolean;
  } | null;
  sourceMeta: ResourceSourceBadgeMeta | null;
}

export interface RoleDetailPanelProps {
  role: RoleWithOptionalPower;
  groupLabel?: string;
  pausedUntil?: string | null;
  reconnectAfter?: string | null;
  settingsUpdatedAt?: string;
  updating: boolean;
  onToggleAutoTask: (enabled: boolean) => void;
  onRename: (nextName: string) => Promise<void>;
  onEdit: () => void;
  onActivate: () => void;
  onOpenTaskSettings: () => void;
  onOpenQuickAction: (actionId: RoleQuickActionId) => void;
  onDelete: () => void;
}

function formatCountdown(
  targetIso: string | null | undefined,
  nowMs: number
): string | null {
  if (!targetIso) return null;
  const diff = new Date(targetIso).getTime() - nowMs;
  if (diff <= 0) return null;
  const totalSec = Math.ceil(diff / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}分${String(secs).padStart(2, "0")}秒`;
}

function DetailAvatar({
  avatarUrl,
  name,
}: {
  avatarUrl?: string | null;
  name: string;
}) {
  const safeUrl = resolveSafeAvatarUrl(avatarUrl);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (!safeUrl || failedUrl === safeUrl) {
    return (
      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[18px] font-bold text-[var(--ink-secondary)]">
        {name.trim().slice(0, 1).toUpperCase() || <BrandMark size="md" />}
      </div>
    );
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
      className="h-14 w-14 shrink-0 select-none rounded-full object-cover ring-1 ring-black/10 dark:ring-white/15"
    />
  );
}

function MonsterResourcePillRow({ item }: { item: DisplayResourceMetric }) {
  const deltaToShow = item.refreshDelta ?? item.cumulativeDelta;
  return (
    <div
      title={
        item.sourceMeta
          ? `${item.label} · ${item.sourceMeta.detail}`
          : item.label
      }
      className="flex min-w-0 items-center justify-between gap-2 rounded-[8px] px-1.5 py-1.5 transition-colors hover:bg-[var(--surface-canvas)]"
    >
      <div className="flex min-w-0 items-center gap-2">
        <img
          src={item.icon}
          alt={item.label}
          className="h-[18px] w-[18px] shrink-0 object-contain"
          loading="lazy"
        />
        <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
          {item.label}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {deltaToShow ? (
          <ExactResourceNumber
            formatted={deltaToShow.formatted}
            label={`${item.label}变动`}
            className={`text-[11px] font-semibold ${
              deltaToShow.negative
                ? "text-[var(--status-danger)]"
                : "text-[var(--status-ok)]"
            }`}
          />
        ) : (
          <span className="text-[11px] text-[var(--ink-muted)]">-</span>
        )}
        <span className="inline-flex min-w-[44px] items-center justify-end rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[12px] font-semibold text-[var(--ink-primary)] tabular-nums">
          {item.value ? (
            <ExactResourceNumber formatted={item.value} label={item.label} />
          ) : (
            "0"
          )}
        </span>
      </div>
    </div>
  );
}

const CONNECTION_BADGE: Record<
  RoleSummary["connectionState"],
  { label: string; tone: "ok" | "warn" | "danger" | "neutral" }
> = {
  connected: { label: "已连线", tone: "ok" },
  connecting: { label: "连线中", tone: "warn" },
  error: { label: "异常", tone: "danger" },
  disconnected: { label: "已托管", tone: "neutral" },
  unconfigured: { label: "未配置", tone: "neutral" },
};

export function RoleDetailPanel({
  role,
  groupLabel,
  pausedUntil,
  reconnectAfter,
  settingsUpdatedAt,
  updating,
  onToggleAutoTask,
  onRename,
  onEdit,
  onActivate,
  onOpenTaskSettings,
  onOpenQuickAction,
  onDelete,
}: RoleDetailPanelProps) {
  const queryClient = useQueryClient();
  const h5Session = useH5Window(role.id);
  const updateSettingsMutation = useUpdateRoleSettingsMutation();

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(role.name);
  const [renaming, setRenaming] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const [showAllResources, setShowAllResources] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [resourceLogsRefreshToken, setResourceLogsRefreshToken] = useState(0);
  const logsOpenRef = useRef(logsOpen);
  logsOpenRef.current = logsOpen;

  const [pausePanelOpen, setPausePanelOpen] = useState(false);
  const [pauseMinutesInput, setPauseMinutesInput] = useState("60");
  const [pauseFeedback, setPauseFeedback] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setEditingName(false);
    setNameDraft(role.name);
    setPausePanelOpen(false);
    setPauseFeedback(null);
    setDeleteDialogOpen(false);
  }, [role.id, role.name]);

  useEffect(() => {
    if (!pausedUntil && !reconnectAfter) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pausedUntil, reconnectAfter]);

  const {
    effectiveResources,
    isRefreshing,
    refreshDiff,
    refreshError,
    handleRefresh: handleReloadResources,
  } = useRoleResourceRefresh({
    role,
    onSuccessAfterDiff: async () => {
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
  const importDateCompact = role.createdAt.slice(0, 10).replace(/-/g, "");
  const gameRoleId = resolveGameRoleId(role);
  const connMeta = CONNECTION_BADGE[role.connectionState];

  const liveMap = useMemo(() => {
    const map = new Map<
      ResourceKey,
      { value: number | null; delta: number | null }
    >();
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

  const summaryMetrics = useMemo(() => {
    const templates = MONSTER_SUMMARY_KEYS.map((k) =>
      ALL_METRICS_BY_KEY.get(k)
    ).filter((item): item is ResourceMetricItem => Boolean(item));
    return mapMetrics(templates);
  }, [effectiveResources, liveMap, refreshDiff]);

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

  const handleCommitRename = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === role.name) {
      setNameDraft(role.name);
      setEditingName(false);
      return;
    }
    setRenaming(true);
    try {
      await onRename(trimmed);
      setEditingName(false);
    } finally {
      setRenaming(false);
    }
  };

  const handleCopyId = async () => {
    if (!gameRoleId) return;
    await navigator.clipboard.writeText(gameRoleId);
    setCopiedId(true);
    window.setTimeout(() => setCopiedId(false), 1500);
  };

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

  return (
    <div className="space-y-4">
      {/* Monster Role Detail Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 px-1 pt-1">
        <div className="flex min-w-0 items-center gap-3.5">
          <DetailAvatar avatarUrl={role.avatarUrl} name={role.name} />
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {editingName ? (
                <div className="flex items-center gap-1.5">
                  <input
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleCommitRename();
                      if (e.key === "Escape") {
                        setNameDraft(role.name);
                        setEditingName(false);
                      }
                    }}
                    disabled={renaming}
                    autoFocus
                    aria-label="修改角色名称"
                    className="h-8 w-48 rounded-[8px] border border-[var(--accent-primary)] bg-[var(--surface-panel)] px-2.5 text-[15px] font-semibold text-[var(--ink-primary)] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={renaming}
                    onClick={() => void handleCommitRename()}
                    aria-label="保存角色名称"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] bg-[var(--accent-primary)] text-white cursor-pointer"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={renaming}
                    onClick={() => {
                      setNameDraft(role.name);
                      setEditingName(false);
                    }}
                    aria-label="取消重命名"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] text-[var(--ink-secondary)] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <>
                  <h2 className="truncate text-[21px] font-bold tracking-[-0.02em] text-[var(--ink-primary)]">
                    {role.name}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setNameDraft(role.name);
                      setEditingName(true);
                    }}
                    title="快速重命名"
                    aria-label={`重命名 ${role.name}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-fill)] hover:text-[var(--accent-primary)] cursor-pointer"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={onEdit}
                    title="编辑区服与凭证"
                    aria-label={`编辑 ${role.name} 区服与凭证`}
                    className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent-primary)]/45 hover:text-[var(--accent-primary)] cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>资料</span>
                  </button>
                </>
              )}
              {groupLabel && <Badge tone="accent">{groupLabel}</Badge>}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--ink-secondary)]">
              {gameRoleId ? (
                <button
                  type="button"
                  onClick={() => void handleCopyId()}
                  title={`点击复制游戏 ID：${gameRoleId}`}
                  className="inline-flex items-center gap-1 font-mono font-semibold text-[var(--status-info)] hover:underline cursor-pointer"
                >
                  <span>ID {gameRoleId}</span>
                  {copiedId ? (
                    <Check className="h-3 w-3 text-[var(--status-ok)]" />
                  ) : (
                    <Copy className="h-3 w-3 opacity-70" />
                  )}
                </button>
              ) : (
                <span className="font-mono text-[12px] text-[var(--ink-muted)]">
                  ID 待同步
                </span>
              )}

              <span className="rounded-[5px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-[var(--ink-primary)]">
                {role.server}
              </span>

              <span
                className="text-[12px]"
                title={
                  powerKnown
                    ? `精确战力：${Number(role.power).toLocaleString()}`
                    : "角色摘要暂未下发战力字段"
                }
              >
                战力{" "}
                <strong className="font-mono font-semibold text-[var(--ink-primary)] tabular-nums">
                  {powerText}
                </strong>
              </span>

              <span className="text-[12px] text-[var(--ink-muted)]">
                导入{" "}
                <span className="font-mono tabular-nums">
                  {importDateCompact}
                </span>
              </span>

              <Badge tone={connMeta.tone}>{connMeta.label}</Badge>
            </div>
          </div>
        </div>

        {/* Far Right: Monster Master Auto-Task Switch */}
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
            自动任务总开关
          </span>
          <div className="flex items-center gap-2.5">
            {pauseRemaining ? (
              <Badge tone="warn">暂停中 · {pauseRemaining}</Badge>
            ) : reconnectRemaining ? (
              <Badge tone="warn">冷却中 · {reconnectRemaining}</Badge>
            ) : (
              <Badge tone={role.autoTaskEnabled ? "ok" : "neutral"}>
                {role.autoTaskEnabled ? "运行中" : "已停止"}
              </Badge>
            )}
            <Switch
              checked={role.autoTaskEnabled}
              disabled={updating}
              onCheckedChange={onToggleAutoTask}
              label={`切换 ${role.name} 自动任务总开关`}
            />
          </div>
        </div>
      </div>

      {/* Inline Pause / Cooldown Status Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-3.5 py-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          {reconnectRemaining ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--status-warn)] tabular-nums">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
              防顶号冷却中 · 剩余 {reconnectRemaining}
            </span>
          ) : pauseRemaining ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--status-warn)] tabular-nums">
              <Clock className="h-3.5 w-3.5 shrink-0" />
              暂停上号中 · 剩余 {pauseRemaining}
            </span>
          ) : (
            <span className="text-[var(--ink-secondary)]">
              凭证 <span className="font-mono">{role.tokenMasked}</span> ·
              上号状态正常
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
              {pausePanelOpen ? "取消暂停" : "临时暂停上号"}
            </Button>
          )}
        </div>
      </div>

      {pausePanelOpen && !pauseRemaining && (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3.5 py-2.5 text-[12px]">
          <span className="text-[var(--ink-secondary)]">暂停时长</span>
          <input
            type="number"
            min={1}
            max={1440}
            step={1}
            value={pauseMinutesInput}
            onChange={(e) => setPauseMinutesInput(e.target.value)}
            aria-label={`暂停 ${role.name} 上号分钟数`}
            className="h-7 w-16 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 text-center font-mono text-[12.5px] font-semibold text-[var(--ink-primary)]"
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

      {/* Monster Resource Overview Card */}
      <section className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
              资源概览
            </h3>
            {effectiveResources && (
              <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                {`更新于 ${new Date(effectiveResources.sampledAt).toLocaleString()}${
                  formatResourceSampleId(effectiveResources.sampleId)
                    ? ` · #${formatResourceSampleId(effectiveResources.sampleId)}`
                    : ""
                }`}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-[12.5px] font-medium">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={() => void handleReloadResources()}
              className="inline-flex items-center gap-1 text-[var(--status-info)] hover:underline disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`}
              />
              <span>
                {isRefreshing
                  ? "加载中..."
                  : effectiveResources
                    ? "重新加载"
                    : "加载"}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setLogsOpen((v) => !v)}
              className="inline-flex items-center gap-1 text-[var(--ink-secondary)] hover:text-[var(--accent-primary)] cursor-pointer"
            >
              <History className="h-3 w-3" />
              <span>{logsOpen ? "收起变动" : "变动日志"}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAllResources((v) => !v)}
              className="text-[var(--status-info)] hover:underline cursor-pointer"
            >
              {showAllResources ? "收起" : "查看全部"}
            </button>
          </div>
        </div>

        <ResourceRefreshSummaryBar
          diff={refreshDiff}
          errorMessage={refreshError}
          expandable
        />

        {!showAllResources ? (
          <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-3">
            {summaryMetrics.map((item) => (
              <MonsterResourcePillRow key={item.key} item={item} />
            ))}
          </div>
        ) : (
          <div className="space-y-3.5 pt-1">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11.5px] font-semibold text-[var(--ink-muted)]">
                <span>核心资产</span>
                <span>{coreMetrics.length} 项</span>
              </div>
              <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-3">
                {coreMetrics.map((item) => (
                  <MonsterResourcePillRow key={item.key} item={item} />
                ))}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between text-[11.5px] font-semibold text-[var(--ink-muted)]">
                <span>养成材料</span>
                <span>{growthMetrics.length} 项</span>
              </div>
              <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-3">
                {growthMetrics.map((item) => (
                  <MonsterResourcePillRow key={item.key} item={item} />
                ))}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex items-center justify-between text-[11.5px] font-semibold text-[var(--ink-muted)]">
                <span>玩法道具</span>
                <span>{propMetrics.length} 项</span>
              </div>
              <div className="grid grid-cols-1 gap-x-6 gap-y-1 md:grid-cols-3">
                {propMetrics.map((item) => (
                  <MonsterResourcePillRow key={item.key} item={item} />
                ))}
              </div>
            </div>

          </div>
        )}

        {logsOpen && (
          <div className="border-t border-[var(--border-subtle)] pt-3">
            <ResourceLogsSection
              roleId={role.id}
              compact
              refreshToken={resourceLogsRefreshToken}
            />
          </div>
        )}
      </section>

      {/* Monster 3-Column Quick Actions Grid */}
      <section className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-4 space-y-3">
        <h3 className="text-[13.5px] font-semibold text-[var(--ink-primary)]">
          快捷操作
        </h3>

        <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-3">
          {/* Primary Row: 任务设置 / 使用卡密 / H5 */}
          <button
            type="button"
            onClick={onOpenTaskSettings}
            className="flex h-10 items-center justify-center gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)]/45 hover:text-[var(--accent-primary)] active:scale-[0.99] cursor-pointer"
          >
            <Settings className="h-4 w-4 text-[var(--ink-secondary)]" />
            <span>任务设置</span>
          </button>

          <button
            type="button"
            onClick={onActivate}
            className="flex h-10 items-center justify-center gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)]/45 hover:text-[var(--accent-primary)] active:scale-[0.99] cursor-pointer"
          >
            <Ticket className="h-4 w-4 text-[var(--ink-secondary)]" />
            <span>使用卡密</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (h5Session?.active) {
                focusGameWindow(role.id);
              } else {
                onOpenQuickAction("h5");
              }
            }}
            className="flex h-10 items-center justify-center gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)]/45 hover:text-[var(--accent-primary)] active:scale-[0.99] cursor-pointer"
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
              <Play className="h-4 w-4 text-[var(--ink-secondary)]" />
            )}
            <span>{h5Session?.active ? "展开 H5" : "H5"}</span>
          </button>

          {/* 12 Game Feature Buttons */}
          {MONSTER_QUICK_FEATURES.map((feat) => {
            const Icon = feat.icon;
            return (
              <button
                key={feat.actionId}
                type="button"
                onClick={() => onOpenQuickAction(feat.actionId)}
                className="relative flex h-10 items-center justify-center gap-2 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)]/45 hover:text-[var(--accent-primary)] active:scale-[0.99] cursor-pointer"
              >
                {feat.badge && (
                  <span className="absolute -top-2 right-1.5 rounded-full bg-[var(--status-warn)] px-1.5 py-0.5 text-[9px] font-bold leading-none text-white shadow-2xs">
                    {feat.badge}
                  </span>
                )}
                <Icon className="h-4 w-4 text-[var(--ink-secondary)]" />
                <span>{feat.label}</span>
              </button>
            );
          })}

          {/* Destructive Button matching Monster's red outlined 删除账号 */}
          <button
            type="button"
            onClick={() => setDeleteDialogOpen(true)}
            className="flex h-10 items-center justify-center gap-2 rounded-[9px] border border-[var(--status-danger)]/35 bg-[var(--surface-panel)] px-3 text-[13px] font-medium text-[var(--status-danger)] transition-colors hover:border-[var(--status-danger)] hover:bg-[var(--status-danger-soft)] active:scale-[0.99] cursor-pointer"
          >
            <Trash2 className="h-4 w-4" />
            <span>删除账号</span>
          </button>
        </div>
      </section>

      {/* Monster-style Centered Delete Confirmation Dialog (08-删除角色确认.png) */}
      <Dialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title="删除角色"
        description={`确认将「${role.name}」移入回收站？`}
        maxWidthClassName="sm:max-w-[420px]"
      >
        <div className="space-y-4">
          <p className="text-[13px] leading-6 text-[var(--ink-secondary)]">
            移入回收站后将立即停止定时调度与游戏占用；你仍可随时在「回收站」中恢复该角色，或执行二次确认永久删除。
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDeleteDialogOpen(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={() => {
                setDeleteDialogOpen(false);
                onDelete();
              }}
            >
              确认删除
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
