import { useEffect, useState } from "react";
import {
  monthlyNeed,
  monthlyPeriodAt,
  planMonthlyCompletion,
  MONTHLY_DAILY_FREE,
  type MonthlyKind,
  type ResourceAction,
  type ResourceBatch,
} from "@xyzw/contracts";
import type { ActionResponse } from "../api";

type Need = ReturnType<typeof monthlyNeed>;
type Mode = MonthlyKind | "both";
type Fill = Extract<ResourceAction, { actionId: "monthly.fill" }>;

// Only use a newer monthly read from this Shanghai day. A generic resource
// batch is not evidence of either counter. Never carry yesterday's freebies.
export function monthlyView(
  query: ActionResponse | null,
  batch: ResourceBatch | null,
  now = Date.now(),
) {
  const period = monthlyPeriodAt(now);
  const live =
    query?.actionId === "monthly" &&
    query.period?.date === period.date &&
    query.period.arenaOpen === period.arenaOpen
      ? query
      : null;
  const fresh =
    batch?.action.actionId === "monthly.fill" &&
    batch.progress &&
    monthlyPeriodAt(Date.parse(batch.startedAt)).date === period.date &&
    batch.reason !== "period_changed" &&
    (!live ||
      (!batch.lines.some((line) => line.reconciledAt) && batch.updatedAt > live.executedAt));
  let result = fresh && batch?.lines.some((l) => l.unconfirmed) ? null : live;
  if (fresh && batch?.progress && !batch.lines.some((l) => l.unconfirmed)) {
    const remaining = (kind: MonthlyKind) => {
      const line = batch.lines.find(
        (l) => l.key === (kind === "fish" ? "normal-fishing-rod" : "arena-ticket"),
      );
      if (!line?.completed) return live?.monthlyFree?.[kind] ?? null;
      const evidence = line.fishing ?? line.arena;
      return evidence ? evidence.freeRemaining : live?.monthlyFree?.[kind] === 0 ? 0 : null;
    };
    result = {
      actionId: "monthly",
      executedAt: batch.updatedAt,
      period,
      progress: batch.progress,
      monthlyFree: { fish: remaining("fish"), arena: remaining("arena") },
    };
  }
  const forecast = (kind: MonthlyKind) =>
    result?.progress
      ? monthlyNeed(kind, result.progress[kind], period, result.monthlyFree?.[kind])
      : null;
  return {
    result,
    fish: forecast("fish"),
    arena: forecast("arena"),
    period: { ...period, remainingDays: period.days - period.day },
  };
}

export function useMonthlyView(query: ActionResponse | null, batch: ResourceBatch | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return monthlyView(query, batch);
}

export function monthlyRequest(
  kind: Mode,
  snapshot: ActionResponse | null,
  teamId?: number | null,
  caps?: { fish: number; arena: number },
  now = Date.now(),
): { action?: Fill; warning?: string } {
  const fish = planMonthlyCompletion("fish", snapshot, null, now);
  const arena = planMonthlyCompletion("arena", snapshot, teamId, now);
  if (
    fish.status === "refresh_required" ||
    (kind !== "fish" && arena.status === "refresh_required")
  )
    return { warning: "北京时间日期或竞技场时段已变化，请刷新月度进度。" };
  const casts = kind === "arena" ? 0 : Math.min(fish.action?.fish ?? 0, caps?.fish ?? Infinity);
  const fights = kind === "fish" ? 0 : Math.min(arena.action?.arena ?? 0, caps?.arena ?? Infinity);
  if (!casts && !fights) {
    if (kind !== "fish" && arena.status === "arena_closed")
      return { warning: "竞技场每日北京时间 06:00–22:00 开放，当前没有可补的项目。" };
    return { warning: "已达目标或余下免费次数已足够，今天无需补齐。" };
  }
  const source = casts ? fish.action : arena.action;
  return {
    action: {
      actionId: "monthly.fill",
      fish: casts,
      arena: fights,
      monthEnd: source!.monthEnd,
      ...(fights && teamId != null ? { teamId } : {}),
    },
  };
}

export function monthlyButton(kind: MonthlyKind, need: Need | null) {
  if (!need) return "查询并计算补齐量";
  if (!need.remaining) return "本月已满额";
  if (!need.today) return "余下免费次数已足够";
  return "按月底补 " + need.today + (kind === "fish" ? " 次" : " 场");
}

export function MonthlyForecast({ need, kind }: { need: Need | null; kind: MonthlyKind }) {
  if (!need || !need.remaining) return null;
  const unit = kind === "fish" ? " 根普通鱼竿" : " 张挑战券";
  return (
    <div className="space-y-0.5 rounded-[10px] bg-[var(--surface-tinted)] px-3 py-2 text-[12px] leading-5 tabular-nums text-[var(--ink-secondary)]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span>
          {need.today > 0 ? `今日补 ${need.today} 次` : "今日无需补"} · 今日免费剩余{" "}
          {need.freeToday === null ? "未知" : need.freeToday + " 次"}
        </span>
        {need.today > 0 && (
          <strong className="text-[var(--ink-primary)]">
            {need.paid === null ? "最多用 " + need.today : "预计用 " + need.paid}
            {unit}
          </strong>
        )}
      </div>
      <div className="text-[11px] text-[var(--ink-muted)]">
        {need.futureDays
          ? `后续预留 ${need.futureDays} 天 × ${MONTHLY_DAILY_FREE} 次免费，共 ${need.futureFree} 次`
          : "今日为本月最后一天"}
      </div>
    </div>
  );
}
