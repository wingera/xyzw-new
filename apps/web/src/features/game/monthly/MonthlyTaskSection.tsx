import { useState } from "react";
import { Calendar, Play, RefreshCw, SlidersHorizontal } from "lucide-react";
import { MONTHLY_TARGETS, type RoleSummary } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ApiClientError } from "@/lib/api-client";
import { useAutoFetch } from "@/lib/useAutoFetch";
import { useRoleActionMutation, type ActionResponse } from "@/features/game/api";
import { useResourceBatchController } from "@/features/game/components/ResourceBatchCard";
import {
  isActiveResourceBatchStatus,
  isResourceBatchStartLocked,
} from "@/features/game/resourceBatches";
import { formatMonthlyConfirmSummary } from "./monthlyBatch";
import { MonthlyBatchFooter } from "./MonthlyBatchFooter";
import { MonthlyForecast, monthlyRequest, useMonthlyView } from "./MonthlyForecast";

const TEAM_SLOTS = ["", "1", "2", "3", "4", "5", "6"] as const;

function parseStrictInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

export interface MonthlyTaskSectionProps {
  role: RoleSummary;
  /** Automatically fetch monthly progress on mount / role switch. */
  autoFetch?: boolean;
  /** Show an optional collapsed toggle for custom per-run cap inputs (desktop hub). */
  allowCustomCap?: boolean;
  /** Stack cards vertically (modal) or side-by-side on wide screens (desktop hub). */
  layout?: "modal" | "wide";
}

export function MonthlyTaskSection({
  role,
  autoFetch = false,
  allowCustomCap = false,
  layout = "modal",
}: MonthlyTaskSectionProps) {
  const actionMutation = useRoleActionMutation(role.id);
  const [query, setQuery] = useState<ActionResponse | null>(null);
  const [teamId, setTeamId] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [fishCapInput, setFishCapInput] = useState("10");
  const [arenaCapInput, setArenaCapInput] = useState("10");
  const [notice, setNotice] = useState<{
    tone: "warn" | "danger";
    message: string;
  } | null>(null);

  const {
    viewState: batchState,
    controllerRef: batchControllerRef,
    receipts,
    bindReceipts,
    clearReceiptsFilter,
  } = useResourceBatchController({
    roleId: role.id,
  });
  const batchStartLocked = isResourceBatchStartLocked(batchState);

  const {
    result,
    period: monthPeriod,
    fish: fishNeed,
    arena: arenaNeed,
  } = useMonthlyView(query, batchState.batch);

  const handleQuery = async (): Promise<ActionResponse | null> => {
    setNotice(null);
    try {
      const res = await actionMutation.mutateAsync({ actionId: "monthly" });
      setQuery(res);
      return res;
    } catch (error) {
      setNotice({
        tone: "danger",
        message: error instanceof ApiClientError ? error.message : "查询月度任务失败",
      });
      return null;
    }
  };

  useAutoFetch(autoFetch ? role.id : null, handleQuery);

  const requestFill = async (
    kind: "fish" | "arena" | "both",
    caps?: { fish: number; arena: number },
  ) => {
    setNotice(null);
    const snapshot = result?.progress ? result : await handleQuery();
    if (!snapshot) return;
    const slot = kind !== "fish" && teamId ? parseStrictInt(teamId, 1, 6) : undefined;
    if (slot === null) {
      setNotice({ tone: "danger", message: "请选择有效的竞技场卡槽（1–6）。" });
      return;
    }
    const { action, warning } = monthlyRequest(kind, snapshot, slot, caps);
    if (!action) {
      setNotice({ tone: "warn", message: warning! });
      return;
    }
    batchControllerRef.current?.requestConfirmation(action);
  };

  const handleCustomFill = () => {
    const fish = parseStrictInt(fishCapInput, 0, MONTHLY_TARGETS.fish);
    if (fish === null) {
      setNotice({ tone: "danger", message: "钓鱼上限须为 0–320 的整数。" });
      return;
    }
    const arena = monthPeriod.arenaOpen
      ? parseStrictInt(arenaCapInput, 0, MONTHLY_TARGETS.arena)
      : 0;
    if (arena === null) {
      setNotice({ tone: "danger", message: "竞技场上限须为 0–240 的整数。" });
      return;
    }
    if (fish === 0 && arena === 0) {
      setNotice({ tone: "warn", message: "钓鱼与竞技场上限不能同时为 0。" });
      return;
    }
    const kind = fish > 0 && arena > 0 ? "both" : fish > 0 ? "fish" : "arena";
    void requestFill(kind, { fish, arena });
  };

  const fishProgress = result?.progress?.fish ?? null;
  const arenaProgress = result?.progress?.arena ?? null;
  const fishPct =
    fishProgress !== null
      ? Math.min(100, Math.round((fishProgress / MONTHLY_TARGETS.fish) * 100))
      : 0;
  const arenaPct =
    arenaProgress !== null
      ? Math.min(100, Math.round((arenaProgress / MONTHLY_TARGETS.arena) * 100))
      : 0;

  const canFillFish = Boolean(fishNeed && fishNeed.today > 0);
  const canFillArena = Boolean(monthPeriod.arenaOpen && arenaNeed && arenaNeed.today > 0);
  const canFillBoth = canFillFish && canFillArena;
  const bothDoneOrCovered = Boolean(
    fishNeed &&
      arenaNeed &&
      fishNeed.today === 0 &&
      (arenaNeed.today === 0 || !monthPeriod.arenaOpen),
  );

  const batch = batchState.roleId === role.id ? batchState.batch : null;
  const confirmation =
    batchState.roleId === role.id && batchState.confirmation?.roleId === role.id
      ? batchState.confirmation
      : null;
  const hasActiveBatch = batch ? isActiveResourceBatchStatus(batch.status) : false;

  const taskStatusBadge = (
    need: typeof fishNeed,
    closed = false,
  ): { label: string; tone: "ok" | "warn" | "neutral" } | null => {
    if (!need) {
      return {
        label: actionMutation.isPending ? "同步中…" : "待同步",
        tone: "neutral",
      };
    }
    if (need.remaining === 0) return { label: "已满额", tone: "ok" };
    if (need.today === 0) return { label: "免费足够", tone: "ok" };
    if (closed) return { label: "休赛中", tone: "warn" };
    return null;
  };

  const fishBadge = taskStatusBadge(fishNeed);
  const arenaBadge = taskStatusBadge(arenaNeed, !monthPeriod.arenaOpen);

  return (
    <div className="min-w-0 max-w-full space-y-3 text-[var(--ink-primary)]">
      {/* Compact Period & Refresh Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--ink-secondary)] tabular-nums">
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
            <Calendar className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
            本月第 {monthPeriod.day}/{monthPeriod.days} 天
          </span>
          <span>
            {monthPeriod.remainingDays > 0
              ? `余 ${monthPeriod.remainingDays} 天`
              : "本月最后一天"}
          </span>
          {!monthPeriod.arenaOpen && <Badge tone="warn">竞技场 06:00–22:00 开放</Badge>}
        </div>

        <div className="flex items-center gap-1.5">
          {allowCustomCap && (canFillFish || canFillArena) && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setCustomOpen((v) => !v)}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              自定义次数
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={actionMutation.isPending}
            onClick={() => void handleQuery()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-[var(--accent-primary)] ${
                actionMutation.isPending ? "animate-spin" : ""
              }`}
            />
            {result ? "刷新" : "同步进度"}
          </Button>
        </div>
      </div>

      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {/* Two Core Task Cards */}
      <div className={layout === "wide" ? "grid gap-3 lg:grid-cols-2" : "space-y-2.5"}>
        {/* 钓鱼 */}
        <section className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <h3 className="text-[14px] font-semibold">月度钓鱼</h3>
              <span className="font-mono text-[15px] font-bold tabular-nums">
                {fishProgress !== null ? `${fishProgress} / ${MONTHLY_TARGETS.fish}` : `— / ${MONTHLY_TARGETS.fish}`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {fishBadge ? (
                <Badge tone={fishBadge.tone}>{fishBadge.label}</Badge>
              ) : (
                <span className="font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
                  差 {fishNeed!.remaining}
                </span>
              )}
              {canFillFish && !confirmation && (
                <Button
                  type="button"
                  size="sm"
                  variant={canFillBoth ? "secondary" : "primary"}
                  disabled={batchStartLocked || actionMutation.isPending}
                  onClick={() => void requestFill("fish")}
                >
                  {canFillBoth ? `单补 ${fishNeed!.today} 次` : `补钓鱼 ${fishNeed!.today} 次`}
                </Button>
              )}
            </div>
          </div>

          <div className="h-[5px] w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                fishNeed?.today === 0 ? "bg-[var(--status-ok-fill)]" : "bg-[var(--status-info)]"
              }`}
              style={{ width: `${fishPct}%` }}
            />
          </div>

          <MonthlyForecast kind="fish" need={fishNeed} />
        </section>

        {/* 竞技场 */}
        <section className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <h3 className="text-[14px] font-semibold">月度竞技场</h3>
              <span className="font-mono text-[15px] font-bold tabular-nums">
                {arenaProgress !== null
                  ? `${arenaProgress} / ${MONTHLY_TARGETS.arena}`
                  : `— / ${MONTHLY_TARGETS.arena}`}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {arenaBadge ? (
                <Badge tone={arenaBadge.tone}>{arenaBadge.label}</Badge>
              ) : (
                <span className="font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
                  差 {arenaNeed!.remaining}
                </span>
              )}
              {canFillArena && !confirmation && (
                <Button
                  type="button"
                  size="sm"
                  variant={canFillBoth ? "secondary" : "primary"}
                  disabled={batchStartLocked || actionMutation.isPending}
                  onClick={() => void requestFill("arena")}
                >
                  {canFillBoth ? `单补 ${arenaNeed!.today} 场` : `补竞技场 ${arenaNeed!.today} 场`}
                </Button>
              )}
            </div>
          </div>

          <div className="h-[5px] w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                arenaNeed?.today === 0 ? "bg-[var(--status-ok-fill)]" : "bg-[var(--status-warn)]"
              }`}
              style={{ width: `${arenaPct}%` }}
            />
          </div>

          <MonthlyForecast kind="arena" need={arenaNeed} />

          {/* Compact Inline PK Slot Strip — only shown when arena is actionable */}
          {canFillArena && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <span className="text-[12px] text-[var(--ink-secondary)]">PK 阵容</span>
              <div className="flex flex-wrap items-center gap-1" role="group" aria-label="竞技场阵容卡槽">
                {TEAM_SLOTS.map((slot) => {
                  const active = teamId === slot;
                  return (
                    <button
                      key={slot || "default"}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setTeamId(active && slot ? "" : slot)}
                      className={`h-7 min-w-[34px] rounded-[7px] border px-2 text-[12px] font-medium transition-colors cursor-pointer ${
                        active
                          ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                          : "border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {slot ? `${slot}号` : "原槽"}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Optional Custom Cap Row (desktop hub, collapsed by default) */}
      {allowCustomCap && customOpen && (canFillFish || canFillArena) && !confirmation && (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] px-3 py-2 text-[12px]">
          <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
            钓鱼上限
            <input
              type="number"
              min={0}
              max={MONTHLY_TARGETS.fish}
              value={fishCapInput}
              onChange={(e) => setFishCapInput(e.target.value)}
              aria-label="本次钓鱼补齐上限"
              className="h-7 w-16 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 text-center font-mono text-[12px] font-semibold text-[var(--ink-primary)]"
            />
          </label>
          {monthPeriod.arenaOpen && (
            <label className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
              竞技场上限
              <input
                type="number"
                min={0}
                max={MONTHLY_TARGETS.arena}
                value={arenaCapInput}
                onChange={(e) => setArenaCapInput(e.target.value)}
                aria-label="本次竞技场补齐上限"
                className="h-7 w-16 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 text-center font-mono text-[12px] font-semibold text-[var(--ink-primary)]"
              />
            </label>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="ml-auto"
            disabled={batchStartLocked || actionMutation.isPending}
            onClick={handleCustomFill}
          >
            按上限补齐
          </Button>
        </div>
      )}

      {/* Inline Confirmation Bar — immediate, zero scroll */}
      {confirmation && (
        <div
          role="region"
          aria-label="确认开始月度补齐"
          className="rounded-[12px] border border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)]/45 px-3.5 py-3 space-y-2.5"
        >
          <div className="space-y-1">
            <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
              {confirmation.action.actionId === "monthly.fill"
                ? `即将补齐：${formatMonthlyConfirmSummary(confirmation.action)}`
                : confirmation.label}
            </div>
            <p className="text-[12px] text-[var(--ink-secondary)]">
              后台分批执行（可能触发顶号），可随时停止。
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={batchState.starting}
              onClick={() => batchControllerRef.current?.cancelConfirmation()}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={batchState.starting}
              onClick={() => void batchControllerRef.current?.confirmStart()}
            >
              {batchState.starting ? "提交中…" : "确认开始"}
            </Button>
          </div>
        </div>
      )}

      {/* Primary Unified Action Bar (shown directly below tasks when both need fill) */}
      {canFillBoth && !confirmation && (
        <Button
          type="button"
          size="md"
          className="w-full"
          disabled={batchStartLocked || actionMutation.isPending}
          onClick={() => void requestFill("both")}
        >
          <Play className="h-3.5 w-3.5" />
          一键联合补齐（钓 {fishNeed!.today} + 竞 {arenaNeed!.today}）
        </Button>
      )}

      {bothDoneOrCovered &&
        !(fishNeed?.remaining === 0 && arenaNeed?.remaining === 0) &&
        !confirmation &&
        !hasActiveBatch && (
          <p className="text-center text-[12px] text-[var(--ink-secondary)]">
            {!monthPeriod.arenaOpen && arenaNeed && arenaNeed.today > 0
              ? "钓鱼无需补齐，竞技场 06:00–22:00 开放后可补"
              : "后续免费次数已足够，今日无需补齐"}
          </p>
        )}

      <MonthlyBatchFooter
        role={role}
        batchState={batchState}
        controllerRef={batchControllerRef}
        receipts={receipts}
        bindReceipts={bindReceipts}
        clearReceiptsFilter={clearReceiptsFilter}
      />
    </div>
  );
}
