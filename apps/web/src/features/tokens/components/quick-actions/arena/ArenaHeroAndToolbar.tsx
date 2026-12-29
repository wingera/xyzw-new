import { Clock, Play, RefreshCw, Trophy } from "lucide-react";
import {
  ARENA_FIGHT_COUNT_PRESETS,
  type ArenaOverview,
  type ArenaPreferencesPayload,
  type RoleSummary,
} from "@xyzw/contracts";
import { Button } from "@/components/ui/Button";
import type { ArenaApiMode } from "@/features/game/arena/api";
import {
  ARENA_OPEN_WINDOW_LABEL,
  formatArenaRankLabel,
  formatArenaScoreDelta,
  getArenaScoreDeltaTone,
} from "@/features/game/arena/arenaLogic";
import { parseQuickStrictInt } from "../quickActionShared";

export interface ArenaHeroAndToolbarProps {
  role: RoleSummary;
  apiMode: ArenaApiMode;
  activityOpen: boolean;
  overview: ArenaOverview | null;
  hasResources: boolean;
  effectiveTicketCount: number | null;
  todayScoreDelta: number | null;
  preferences: ArenaPreferencesPayload;
  customCountMode: boolean;
  customCountInput: string;
  loading: boolean;
  recordSyncing: boolean;
  resourceRefreshing: boolean;
  batchRunning: boolean;
  stopping: boolean;
  cooling: boolean;
  batchStartLocked: boolean;
  onSetCustomCountMode: (enabled: boolean) => void;
  onSetCustomCountInput: (value: string) => void;
  onUpdatePreferences: (patch: Partial<ArenaPreferencesPayload>) => void;
  onRefresh: () => void;
  onStartBattles: () => void;
}

const controlClass =
  "h-9 w-full rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2.5 text-[12px] font-medium text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none disabled:opacity-50";

export function ArenaHeroAndToolbar({
  role,
  apiMode,
  activityOpen,
  overview,
  hasResources,
  effectiveTicketCount,
  todayScoreDelta,
  preferences,
  customCountMode,
  customCountInput,
  loading,
  recordSyncing,
  resourceRefreshing,
  batchRunning,
  stopping,
  cooling,
  batchStartLocked,
  onSetCustomCountMode,
  onSetCustomCountInput,
  onUpdatePreferences,
  onRefresh,
  onStartBattles,
}: ArenaHeroAndToolbarProps) {
  const statusMeta = stopping || cooling
    ? { label: stopping ? "正在停止" : "防顶号冷却中", dotClass: "bg-[var(--status-warn)]" }
    : batchRunning
    ? { label: "执行中", dotClass: "bg-[var(--status-warn)] animate-pulse" }
    : loading || recordSyncing || resourceRefreshing
      ? { label: "同步中", dotClass: "bg-[var(--status-warn)] animate-pulse" }
      : overview || hasResources
        ? { label: "待命", dotClass: "bg-[var(--status-ok)]" }
        : { label: "未刷新", dotClass: "bg-white/55" };

  const myRank = overview?.self.rank ?? null;
  const isTop20 = myRank !== null && myRank > 0 && myRank <= 20;
  const todayDeltaTone = getArenaScoreDeltaTone(todayScoreDelta);

  return (
    <>
      {/* Hero Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-gradient-to-r from-[var(--accent-hero-from)] via-[var(--accent-hero-via)] to-[var(--accent-hero-to)] px-4 py-3.5 text-white shadow-[0_8px_20px_rgba(7,102,73,0.18)]">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-white/15">
            <Trophy className="h-5 w-5 text-white" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="text-[10px] font-semibold tracking-[0.12em] text-white/75 uppercase">
              ARENA PVP
            </div>
            <div className="text-[18px] font-bold leading-tight text-white">
              竞技场
            </div>
            <div className="mt-0.5 truncate text-[11px] text-white/80">
              {role.name} · {role.server}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-white/25 bg-white/12 px-2.5 py-1 font-mono text-[11px] font-medium text-white">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {activityOpen ? "开放中" : "已关闭"} {ARENA_OPEN_WINDOW_LABEL}
          </span>
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full border border-white/25 bg-white/12 px-2.5 py-1 text-[11px] font-medium text-white"
          >
            <span className={`h-1.5 w-1.5 rounded-full ${statusMeta.dotClass}`} />
            {statusMeta.label}
          </span>
        </div>
      </div>

      {/* 3-Card KPI Strip */}
      <dl className="grid grid-cols-3 gap-2.5">
        <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2.5">
          <dt className="text-[11px] font-medium text-[var(--ink-muted)]">
            当前排名
          </dt>
          <dd
            className={`mt-1 font-mono text-[18px] font-bold leading-tight tabular-nums ${
              isTop20
                ? "text-[var(--accent-primary)]"
                : "text-[var(--ink-primary)]"
            }`}
          >
            {formatArenaRankLabel(myRank)}
          </dd>
        </div>

        <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2.5">
          <dt className="text-[11px] font-medium text-[var(--ink-muted)]">
            竞技场积分
          </dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-1.5">
            <span className="font-mono text-[18px] font-bold leading-tight text-[var(--ink-primary)] tabular-nums">
              {overview?.self.score !== null && overview?.self.score !== undefined
                ? overview.self.score
                : "—"}
            </span>
            {todayScoreDelta !== null && (
              <span
                title="今日积分变化（上海时间）"
                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                  todayDeltaTone === "ok"
                    ? "bg-[var(--status-ok-soft)] text-[var(--status-ok)]"
                    : todayDeltaTone === "danger"
                      ? "bg-[var(--status-danger-soft)] text-[var(--status-danger)]"
                      : "bg-[var(--status-neutral-soft)] text-[var(--status-neutral)]"
                }`}
              >
                今日 {formatArenaScoreDelta(todayScoreDelta, "0")}
              </span>
            )}
          </dd>
        </div>

        <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2.5">
          <dt className="flex items-center gap-1 text-[11px] font-medium text-[var(--ink-muted)]">
            <img
              src="/icons/resources/arena-ticket.png"
              alt=""
              aria-hidden="true"
              className="h-3.5 w-3.5 object-contain"
            />
            <span>竞技场票</span>
          </dt>
          <dd className="mt-1 font-mono text-[18px] font-bold leading-tight text-[var(--ink-primary)] tabular-nums">
            {effectiveTicketCount !== null ? effectiveTicketCount : "—"}
          </dd>
        </div>
      </dl>

      {/* Primary Action Toolbar */}
      <div className="space-y-2.5 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] p-3.5">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end">
          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--ink-secondary)]">
              出战阵容
              {overview?.self.activeTeamId
                ? `（当前 ${overview.self.activeTeamId} 号）`
                : ""}
            </span>
            <select
              aria-label="选择出战阵容"
              disabled={loading || batchRunning}
              value={preferences.formationId ?? 1}
              onChange={(e) =>
                onUpdatePreferences({ formationId: Number(e.target.value) })
              }
              className={controlClass}
            >
              {[1, 2, 3, 4, 5, 6].map((slot) => (
                <option key={slot} value={slot}>
                  {slot} 号阵容
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] font-medium text-[var(--ink-secondary)]">
              挑战次数
            </span>
            {customCountMode ? (
              <div className="flex gap-1">
                <input
                  type="number"
                  min={1}
                  max={100}
                  aria-label="自定义挑战次数"
                  disabled={loading || batchRunning}
                  value={customCountInput}
                  onChange={(e) => {
                    onSetCustomCountInput(e.target.value);
                    const parsed = parseQuickStrictInt(e.target.value, 1, 100);
                    if (parsed !== null) {
                      onUpdatePreferences({ fightCount: parsed });
                    }
                  }}
                  className={`${controlClass} font-mono tabular-nums`}
                />
                <button
                  type="button"
                  onClick={() => onSetCustomCountMode(false)}
                  className="shrink-0 cursor-pointer rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 text-[11px] text-[var(--ink-secondary)]"
                >
                  预设
                </button>
              </div>
            ) : (
              <select
                aria-label="选择挑战次数"
                disabled={loading || batchRunning}
                value={String(preferences.fightCount)}
                onChange={(e) => {
                  if (e.target.value === "custom") {
                    onSetCustomCountMode(true);
                    return;
                  }
                  const val = Number(e.target.value);
                  onSetCustomCountInput(String(val));
                  onUpdatePreferences({ fightCount: val });
                }}
                className={controlClass}
              >
                {ARENA_FIGHT_COUNT_PRESETS.map((n) => (
                  <option key={n} value={String(n)}>
                    {n} 场
                  </option>
                ))}
                <option value="custom">自定义（1–100）…</option>
              </select>
            )}
          </label>

          <Button
            size="sm"
            variant="secondary"
            disabled={loading || batchStartLocked}
            onClick={onRefresh}
            className="h-9"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            刷新数据
          </Button>

          <Button
            size="sm"
            variant="primary"
            disabled={loading || batchStartLocked || !activityOpen}
            onClick={onStartBattles}
            className="h-9"
          >
            <Play className="h-3.5 w-3.5" />
            开始战斗
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)]">
          <span>
            {overview
              ? `更新于 ${new Date(overview.checkedAt).toLocaleString("zh-CN", { hour12: false })}`
              : "未同步"}
          </span>
          {apiMode === "compat" && (
            <span className="text-[var(--status-warn)]">兼容模式</span>
          )}
        </div>
      </div>
    </>
  );
}
