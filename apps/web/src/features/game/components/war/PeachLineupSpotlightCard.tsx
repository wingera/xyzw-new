import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Flame, RefreshCw, Shield, Sparkles, Swords } from "lucide-react";
import type { PeachTeam } from "@xyzw/contracts";
import { getPearlSlotColor } from "@xyzw/shared";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  executeRoleActionRaw,
  fetchBattleReportDetailRaw,
} from "@/features/game/api";
import { DuelReportDetailCard } from "@/features/game/components/DuelReportDetailCard";
import {
  DuelSeriesControls,
  useDuelSeries,
} from "@/features/game/components/DuelSeriesControls";
import {
  HeroSkinPortrait,
  formatCompactSkinTag,
} from "@/features/game/components/hero/HeroSkinPortrait";
import type { SparringFormationHero } from "@/features/game/rankings/SparringFormationCards";
import {
  createDuelFlowController,
  createEmptyDuelFlowState,
  formatPowerCompact,
  parseSafeDuelTargetId,
  type DuelFlowController,
  type DuelFlowState,
} from "@/features/game/rankings";
import {
  getFactionStyle,
  getHeroMonogram,
} from "@/features/game/rankings/OpponentFormationBoard";
import { formatHolyBeastBadge } from "@/features/game/rankings/duelMetrics";
import {
  formatLosslessPower,
  formatShanghaiDateTime,
  type PeachLineupState,
} from "@/features/game/warAnalytics";
import { queryKeys } from "@/lib/query-keys";
import {
  formatPeachTeamInline,
  type PeachHeroTag,
} from "./peachLineupBatch";

const PEARL_DOT_CLASS: Readonly<Record<string, string>> = {
  white: "bg-zinc-200 ring-1 ring-zinc-400/70 dark:bg-zinc-300",
  green: "bg-emerald-500",
  blue: "bg-sky-500",
  purple: "bg-violet-500",
  orange: "bg-amber-500",
  red: "bg-rose-500",
};

function PeachOpponentDuelSection({
  roleId,
  targetId,
  targetName,
  opponentHeroes,
}: {
  roleId: string;
  targetId: number;
  targetName: string | null;
  opponentHeroes?: readonly SparringFormationHero[];
}) {
  const queryClient = useQueryClient();
  const targetStr = String(targetId);
  const duels = useDuelSeries(roleId);
  const [duelState, setDuelState] = useState<DuelFlowState>(() =>
    createEmptyDuelFlowState(roleId, targetStr)
  );
  const duelCtrlRef = useRef<DuelFlowController | null>(null);

  useEffect(() => {
    const ctrl = createDuelFlowController({
      initialRoleId: roleId,
      initialTargetInput: targetStr,
      submitDuel: (reqRoleId, reqTargetId) =>
        executeRoleActionRaw(reqRoleId, {
          actionId: "duel",
          targetId: reqTargetId,
        }),
      fetchDuelDetail: (reportId, signal) =>
        fetchBattleReportDetailRaw(reportId, signal),
      onDuelSubmitted: (reqRoleId, meta) => {
        const refetchType = meta.stale ? "none" : "active";
        for (const queryKey of [
          queryKeys.gameBattleReports(reqRoleId, "duel"),
          queryKeys.gameBattleReports(reqRoleId, undefined),
          queryKeys.gameBattleReports(undefined, "duel"),
          queryKeys.gameBattleReports(undefined, undefined),
        ]) {
          void queryClient.invalidateQueries({ queryKey, refetchType });
        }
      },
      onStateChange: setDuelState,
    });
    duelCtrlRef.current = ctrl;
    setDuelState(ctrl.getState());
    return () => {
      ctrl.dispose();
      if (duelCtrlRef.current === ctrl) {
        duelCtrlRef.current = null;
      }
    };
  }, [roleId, targetStr, queryClient]);

  const singleRunning =
    duelState.actionInFlight ||
    duelState.phase === "submitting" ||
    duelState.phase === "loading_detail";
  const busy = duels.busy || singleRunning;
  const isCurrentDuel =
    duelState.roleId === roleId && duelState.targetInput === targetStr;
  const matchedDuel =
    isCurrentDuel &&
    duelState.phase === "success" &&
    duelState.data &&
    duelState.data.roleId === roleId &&
    duelState.data.expectedTargetId === targetStr
      ? duelState.data
      : null;

  const handleDuel = () => {
    duels.start(targetStr, () => {
      void duelCtrlRef.current?.submit(targetStr);
    });
  };

  return (
    <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-secondary)]">
          <Swords className="h-3.5 w-3.5 text-[var(--status-danger)]" aria-hidden="true" />
          <span className="font-semibold text-[var(--ink-primary)]">
            快速切磋
          </span>
          <span className="text-[10px] text-[var(--ink-muted)]">
            （1 场直接出战报，2–500 场自动统计胜率）
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <label className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-secondary)]">
            <span>次数</span>
            <Input
              aria-label="对手切磋次数"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              step={1}
              value={duels.count}
              disabled={busy}
              onChange={(e) => duels.setCount(e.target.value)}
              className="h-7 w-16 px-2 text-center font-mono text-[11px] tabular-nums"
            />
          </label>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={handleDuel}
          >
            <Swords className="h-3.5 w-3.5" aria-hidden="true" />
            {singleRunning
              ? "切磋中..."
              : duels.active
                ? "队列切磋中..."
                : "切磋"}
          </Button>
        </div>
      </div>

      {isCurrentDuel && duelState.notice && !duelState.error && (
        <Alert tone={duelState.phase === "warning" ? "warn" : "info"}>
          {duelState.notice}
        </Alert>
      )}

      {isCurrentDuel && duelState.error && (
        <Alert tone="danger">{duelState.error}</Alert>
      )}

      {matchedDuel && (
        <DuelReportDetailCard
          report={matchedDuel.report}
          expectedRoleId={roleId}
          expectedReportId={matchedDuel.report.id}
          expectedTargetId={targetStr}
          opponentFallback={{ name: targetName }}
          opponentHeroes={opponentHeroes}
          compact
        />
      )}

      <DuelSeriesControls
        control={duels}
        hideCountInput
        targetIdFilter={targetId}
      />
    </div>
  );
}

function PeachHeroDetailGrid({
  heroes,
  hasHeroDetails,
}: {
  heroes: readonly PeachHeroTag[];
  hasHeroDetails: boolean;
}) {
  const showGearSection =
    hasHeroDetails ||
    heroes.some(
      (h) =>
        h.fishName !== undefined ||
        h.pearlSkillName !== undefined ||
        h.pearlId !== undefined ||
        (h.pearlSlotColors && h.pearlSlotColors.length > 0)
    );

  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-5">
      {heroes.map((hero) => {
        const style = getFactionStyle(hero.heroId);
        const hb = formatHolyBeastBadge(hero);
        const compactSkin = formatCompactSkinTag(hero.skinName, hero.name);
        const slotDots = (hero.pearlSlotColors ?? []).map((colorId, idx) => {
          const entry = getPearlSlotColor(colorId);
          return {
            key: `${idx}-${colorId}`,
            dotClass: entry
              ? PEARL_DOT_CLASS[entry.value]
              : "bg-[var(--ink-muted)]/40",
            label: entry ? `${idx + 1}:${entry.label}` : `${idx + 1}:${colorId}`,
          };
        });
        const pearlLabel =
          hero.pearlSkillName ??
          (hero.pearlId !== undefined || slotDots.length > 0 ? "已佩戴" : "无");
        const pearlMetaParts = [
          ...(hero.pearlSkillId !== undefined ? [`ID ${hero.pearlSkillId}`] : []),
          ...slotDots.map((d) => d.label),
        ];
        const pearlTitle =
          pearlMetaParts.length > 0
            ? `鱼珠：${pearlLabel}（${pearlMetaParts.join(" · ")}）`
            : `鱼珠：${pearlLabel}`;
        const metaSummary = [
          hero.level !== undefined ? `Lv.${hero.level}` : null,
          hero.redQuench !== undefined ? `${hero.redQuench}红` : null,
          hb?.active ? `四圣 ${hb.level}级` : null,
          hero.fishName ? `鱼灵：${hero.fishName}` : null,
          pearlLabel !== "无" ? `鱼珠：${pearlLabel}` : null,
        ]
          .filter(Boolean)
          .join(" · ");

        return (
          <div
            key={hero.heroId}
            className="flex min-w-0 flex-col items-center gap-1 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-2 text-center"
          >
            <HeroSkinPortrait
              heroId={hero.heroId}
              heroName={hero.name}
              skinId={hero.skinId}
              className="aspect-square w-full max-w-[56px] rounded-[10px]"
              fallbackClassName={`${style.surface} ${style.border}`}
              monogramClassName={`text-[13px] font-bold sm:text-[15px] ${style.monogram}`}
              monogramText={getHeroMonogram(hero.name)}
              metaSummary={metaSummary || undefined}
              slotBadge={
                hero.slot !== undefined ? (
                  <span className="pointer-events-none absolute right-0.5 bottom-0.5 rounded-full bg-[var(--accent-primary)] px-1 py-0 font-mono text-[8px] font-bold leading-[12px] text-white tabular-nums">
                    {hero.slot}号
                  </span>
                ) : undefined
              }
            />
            <span className="w-full truncate text-[11px] font-semibold leading-[15px] text-[var(--ink-primary)]">
              {hero.name}
            </span>
            {compactSkin && (
              <span
                title={hero.skinName}
                className="max-w-full truncate rounded-full bg-[var(--accent-primary-soft)] px-1.5 py-[1px] text-[9px] font-medium leading-[13px] text-[var(--accent-primary)]"
              >
                {compactSkin}
              </span>
            )}
            {hero.level !== undefined && (
              <span className="font-mono text-[9.5px] leading-tight text-[var(--ink-muted)] tabular-nums">
                Lv.{hero.level}
              </span>
            )}
            <div className="flex flex-col items-center gap-0.5 text-[9.5px] leading-tight">
              {hero.redQuench !== undefined && (
                <span className="rounded-full bg-[var(--status-danger-soft)] px-1.5 py-[1px] font-mono font-semibold text-[var(--status-danger)] tabular-nums">
                  {hero.redQuench}红
                </span>
              )}
              {hb &&
                (hb.active ? (
                  <span
                    title={hb.title}
                    className="rounded-full bg-[var(--status-warn-soft)] px-1.5 py-[1px] font-mono font-semibold text-[var(--status-warn)] tabular-nums"
                  >
                    四圣 {hb.level}级
                  </span>
                ) : (
                  <span className="text-[9px] text-[var(--ink-muted)]">
                    未开四圣
                  </span>
                ))}
            </div>

            {showGearSection && (
              <div className="mt-0.5 w-full space-y-1 border-t border-[var(--border-subtle)] pt-1.5 text-[10px] leading-[14px]">
                <div
                  className="flex items-center justify-between gap-1"
                  title={
                    hero.fishName
                      ? hero.artifactId !== undefined
                        ? `佩戴鱼灵：${hero.fishName}（ID ${hero.artifactId}）`
                        : `佩戴鱼灵：${hero.fishName}`
                      : "未佩戴鱼灵"
                  }
                >
                  <span className="shrink-0 text-[var(--ink-muted)]">鱼灵</span>
                  <span
                    className={`truncate font-medium ${
                      hero.fishName
                        ? "text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {hero.fishName ?? "无"}
                  </span>
                </div>
                <div
                  className="flex items-center justify-between gap-1"
                  title={pearlTitle}
                >
                  <span className="shrink-0 text-[var(--ink-muted)]">鱼珠</span>
                  <span
                    className={`truncate font-medium ${
                      pearlLabel !== "无"
                        ? "text-[var(--accent-primary)]"
                        : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {pearlLabel}
                  </span>
                </div>
                {slotDots.length > 0 && (
                  <div
                    className="flex flex-wrap items-center justify-center gap-1 pt-0.5"
                    aria-label={`鱼珠洗练 ${slotDots.map((d) => d.label).join(" ")}`}
                  >
                    {slotDots.map((dot) => (
                      <span
                        key={dot.key}
                        title={dot.label}
                        className={`inline-block h-2 w-2 rounded-full ${dot.dotClass}`}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function PeachLineupSpotlightCard({
  roleId,
  lineupState,
  queriedMemberName,
  inspected,
  onClear,
  onRefreshSingle,
  onRefreshReport,
}: {
  roleId?: string;
  lineupState: PeachLineupState;
  queriedMemberName: string | null;
  inspected: {
    memberId: string;
    memberName: string;
    team: PeachTeam;
    checkedAt: string;
  } | null;
  onClear: () => void;
  onRefreshSingle?: () => void;
  onRefreshReport?: () => void;
}) {
  const showSingle =
    lineupState.loading || Boolean(lineupState.error) || Boolean(lineupState.data);
  if (!showSingle && !inspected) return null;

  const activeMemberId = showSingle
    ? lineupState.activeMemberId
    : inspected?.memberId ?? null;
  const activeName = showSingle
    ? queriedMemberName ?? lineupState.activeMemberId
    : inspected?.memberName ?? inspected?.memberId ?? null;
  const activeTeam = showSingle
    ? lineupState.data?.team ?? null
    : inspected?.team ?? null;
  const activeCheckedAt = showSingle
    ? lineupState.data?.checkedAt ?? null
    : inspected?.checkedAt ?? null;
  const summary = activeTeam ? formatPeachTeamInline(activeTeam) : null;
  const safeTargetId = parseSafeDuelTargetId(activeMemberId);

  return (
    <div className="space-y-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Shield className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
          <span className="font-semibold text-[var(--ink-primary)]">
            对手当前阵容
          </span>
          <Badge tone="accent">当前阵容（实时）</Badge>
          {activeMemberId && (
            <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
              {activeName} (#{activeMemberId})
            </span>
          )}
        </div>
        {!lineupState.loading && (
          <div className="flex items-center gap-2">
            {onRefreshSingle && activeMemberId && (
              <button
                type="button"
                onClick={onRefreshSingle}
                className="cursor-pointer text-[11px] text-[var(--accent-primary)] hover:underline"
              >
                单独重查
              </button>
            )}
            <button
              type="button"
              onClick={onClear}
              className="cursor-pointer text-[11px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              清除结果
            </button>
          </div>
        )}
      </div>

      {lineupState.loading ? (
        <div className="py-2 text-xs text-[var(--ink-muted)]">
          正在连接游戏服查询该对手当前阵容（可能顶号，请勿重复点击）...
        </div>
      ) : lineupState.error ? (
        <Alert tone="danger">
          <div className="space-y-2">
            <p>{lineupState.error}</p>
            {lineupState.staleReport && onRefreshReport && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={onRefreshReport}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                重新读取战报
              </Button>
            )}
          </div>
        </Alert>
      ) : activeCheckedAt ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
            <span>查询时间：{formatShanghaiDateTime(activeCheckedAt)}</span>
            <span>来源：实时当前阵容（非比赛当日历史）</span>
          </div>
          {activeTeam === null ? (
            <Alert tone="warn">
              无法确认该对手的当前阵容（服务端返回空或未核实到可用阵容数据）。
            </Alert>
          ) : (
            <div className="space-y-2.5 rounded-[10px] bg-[var(--surface-panel)] p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-[var(--ink-secondary)]">
                    阵容战力：
                  </span>
                  <span
                    title={`精确战力：${formatLosslessPower(activeTeam.teamPower)}`}
                    className="font-mono text-[13px] font-semibold text-[var(--accent-primary)] tabular-nums"
                  >
                    {formatPowerCompact(activeTeam.teamPower)}
                  </span>
                  {summary && summary.lineupType !== "其他" && (
                    <Badge tone="neutral" className="text-[10px]">
                      流派：{summary.lineupType}
                    </Badge>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {summary && summary.redQuenchTotal !== null && (
                    <Badge tone="danger" className="font-mono text-[11px] tabular-nums">
                      <Flame className="h-3 w-3" aria-hidden="true" />
                      总红淬 {summary.redQuenchTotal}
                    </Badge>
                  )}
                  {summary && summary.holyBeastCount !== null && (
                    <Badge tone="warn" className="font-mono text-[11px] tabular-nums">
                      <Sparkles className="h-3 w-3" aria-hidden="true" />
                      四圣 {summary.holyBeastCount}/{summary.heroes.length}
                    </Badge>
                  )}
                </div>
              </div>
              {summary && (
                <PeachHeroDetailGrid
                  heroes={summary.heroes}
                  hasHeroDetails={summary.hasHeroDetails}
                />
              )}
              {roleId && safeTargetId !== null && (
                <PeachOpponentDuelSection
                  roleId={roleId}
                  targetId={safeTargetId}
                  targetName={activeName}
                  opponentHeroes={summary?.heroes.map((h, idx) => ({
                    slot: h.slot ?? idx + 1,
                    heroId: h.heroId,
                    name: h.name,
                    ...(h.level !== undefined ? { level: h.level } : {}),
                    ...(h.power !== undefined ? { power: h.power } : {}),
                    ...(h.skinId !== undefined ? { skinId: h.skinId } : {}),
                    ...(h.star !== undefined ? { star: h.star } : {}),
                    ...(h.redQuench !== undefined ? { redQuench: h.redQuench } : {}),
                    ...(h.quenchHoles !== undefined ? { quenchHoles: h.quenchHoles } : {}),
                    ...(h.holyBeastActive !== undefined
                      ? { holyBeastActive: h.holyBeastActive }
                      : {}),
                    ...(h.holyBeastLevel !== undefined
                      ? { holyBeastLevel: h.holyBeastLevel }
                      : {}),
                    ...(h.holyBeastStars !== undefined
                      ? { holyBeastStars: h.holyBeastStars }
                      : {}),
                  }))}
                />
              )}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
