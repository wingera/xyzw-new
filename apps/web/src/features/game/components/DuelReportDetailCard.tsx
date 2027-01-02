import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import type { SparringSideSummary } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import {
  formatDefeatedCount,
  formatDuelResult,
  formatDuelTimeSource,
  formatPowerCompact,
  formatPowerDisplay,
  isValidDuelReportForSvg,
  validateDuelDetailReport,
  type MatchReport,
} from "@/features/game/rankings";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";
import {
  CorsAvatarImage,
  SideCultivationBadges,
  SparringFormationArena,
  type SparringFormationHero,
} from "@/features/game/components/LineupFormationBoard";
import { SparringPetStrip } from "@/features/game/rankings/SparringPetCard";
import { captureElementToPng } from "@/features/game/rankings/domScreenshot";
import { resolveSafeAvatarUrl } from "@/features/tokens/roleResourceCache";

export interface DuelReportDetailCardProps {
  report: MatchReport;
  expectedRoleId?: string;
  expectedReportId?: string;
  expectedTargetId?: string;
  compact?: boolean;
  selfFallback?: {
    name?: string | null;
    server?: string | null;
    gameRoleId?: string | null;
    avatarUrl?: string | null;
  };
  opponentFallback?: {
    name?: string | null;
    server?: string | null;
    avatarUrl?: string | null;
  };
  selfHeroes?: readonly SparringFormationHero[];
  opponentHeroes?: readonly SparringFormationHero[];
  selfProfile?: SparringSideSummary | null;
  opponentProfile?: SparringSideSummary | null;
}

export function DuelReportDetailCard({
  report,
  expectedRoleId,
  expectedReportId,
  expectedTargetId,
  compact = false,
  selfFallback,
  opponentFallback,
  selfHeroes,
  opponentHeroes,
  selfProfile,
  opponentProfile,
}: DuelReportDetailCardProps) {
  const [downloading, setDownloading] = useState(false);
  const [downloadFeedback, setDownloadFeedback] = useState<{
    tone: "ok" | "danger";
    message: string;
  } | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const captureRootRef = useRef<HTMLDivElement | null>(null);

  const check = validateDuelDetailReport(report, {
    id: expectedReportId ?? report.id,
    roleId: expectedRoleId ?? report.roleId,
    expectedTargetId,
  });

  useEffect(() => {
    mountedRef.current = true;
    setDownloadFeedback(null);
    setDownloading(false);
    inFlightRef.current = false;
    return () => {
      mountedRef.current = false;
      inFlightRef.current = false;
    };
  }, [report.id, report.roleId, expectedRoleId, expectedReportId, expectedTargetId]);

  if (!check.ok) {
    return <Alert tone="danger">{check.error}</Alert>;
  }

  const detail = check.data;
  const duel = detail.duel;
  const mergeFormationHeroes = (
    primary?: readonly SparringFormationHero[],
    fallback?: readonly SparringFormationHero[]
  ): readonly SparringFormationHero[] => {
    if (primary && primary.length > 0) {
      if (!fallback || fallback.length === 0) return primary;
      const byHero = new Map(fallback.map((h) => [h.heroId, h]));
      return primary.map((hero) => {
        const extra = byHero.get(hero.heroId);
        if (!extra) return hero;
        return {
          ...hero,
          ...(hero.skinId === undefined && extra.skinId !== undefined
            ? { skinId: extra.skinId }
            : {}),
          ...(hero.level === undefined && extra.level !== undefined
            ? { level: extra.level }
            : {}),
        };
      });
    }
    return fallback ?? [];
  };
  const resolvedSelfHeroes = mergeFormationHeroes(selfHeroes, duel?.selfHeroes);
  const resolvedOpponentHeroes = mergeFormationHeroes(
    opponentHeroes,
    duel?.opponentHeroes
  );
  const resolvedSelfPet =
    selfProfile?.pet !== undefined ? selfProfile.pet : duel?.selfPet;
  const resolvedOpponentPet =
    opponentProfile?.pet !== undefined ? opponentProfile.pet : duel?.opponentPet;
  const resultMeta = formatDuelResult(detail.result);
  const canDownloadSvg = isValidDuelReportForSvg(detail, {
    roleId: expectedRoleId ?? detail.roleId,
    reportId: expectedReportId ?? detail.id,
    expectedTargetId,
  });

  const handleDownloadScreenshot = async () => {
    if (!canDownloadSvg || inFlightRef.current) return;
    const targetEl = captureRootRef.current;
    if (!targetEl) return;
    inFlightRef.current = true;
    setDownloading(true);
    setDownloadFeedback(null);

    try {
      const targetTag = duel?.targetId ?? detail.id.slice(0, 8);
      const dateStamp = detail.foughtAt.slice(0, 10);
      const res = await captureElementToPng(targetEl, {
        filename: `切磋战果-${targetTag}-${dateStamp}`,
      });
      if (!mountedRef.current) return;
      setDownloadFeedback({
        tone: "ok",
        message: `已保存切磋战果截图（${res.filename}）。`,
      });
    } catch (error) {
      if (!mountedRef.current) return;
      setDownloadFeedback({
        tone: "danger",
        message:
          error instanceof Error && error.message
            ? error.message
            : "生成切磋截图失败，请稍后重试。",
      });
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setDownloading(false);
      }
    }
  };

  const isWin = detail.result === "win";
  const isLoss = detail.result === "loss";
  const winCount = isWin ? 1 : 0;
  const lossCount = isLoss ? 1 : 0;
  const winRateText = isWin ? "100.00%" : isLoss ? "0.00%" : "—";
  const selfDropRateText =
    duel && duel.selfDefeated !== null
      ? `${Math.min(100, (duel.selfDefeated / 5) * 100).toFixed(2)}%`
      : "—";
  const oppDropRateText =
    duel && duel.opponentDefeated !== null
      ? `${Math.min(100, (duel.opponentDefeated / 5) * 100).toFixed(2)}%`
      : "—";

  const selfDisplayName = duel?.selfName ?? selfFallback?.name ?? "本方角色";
  const selfDisplayServer = duel?.selfServer
    ? `${duel.selfServer}服`
    : selfFallback?.server ?? "区服未知";
  const oppDisplayName =
    detail.opponentName ??
    opponentFallback?.name ??
    opponentProfile?.name ??
    "未知对手";
  const oppDisplayServer = detail.opponentServer
    ? `${detail.opponentServer}服`
    : opponentFallback?.server ?? opponentProfile?.server ?? "区服未知";
  const selfSafeAvatar = resolveSafeAvatarUrl(
    selfFallback?.avatarUrl ?? duel?.selfAvatarUrl ?? null
  );
  const oppSafeAvatar = resolveSafeAvatarUrl(
    opponentFallback?.avatarUrl ??
      opponentProfile?.avatarUrl ??
      duel?.opponentAvatarUrl ??
      null
  );
  const selfPowerRaw = formatPowerDisplay(detail.powerSelf);
  const selfPowerShort = formatPowerCompact(detail.powerSelf);
  const oppPowerRaw = formatPowerDisplay(detail.powerOpponent);
  const oppPowerShort = formatPowerCompact(detail.powerOpponent);

  return (
    <div
      ref={captureRootRef}
      className={`min-w-0 max-w-full space-y-3 ${
        compact ? "" : ""
      }`}
    >
      {/* Unified Arena Card (Self Emerald VS Opponent Crimson + 5v5 Formation) */}
      <div className="rounded-[14px] border border-[var(--border-strong)] bg-white p-3 space-y-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
        <div className="grid grid-cols-1 items-stretch gap-2 sm:grid-cols-[minmax(0,1fr)_34px_minmax(0,1fr)]">
          {/* Self Side */}
          <div className="min-w-0 rounded-[12px] border border-[var(--border-strong)] bg-gradient-to-b from-[var(--accent-primary-soft)] to-white p-3 space-y-2 dark:border-[var(--accent-primary)]/30 dark:bg-[var(--accent-primary-soft)]/30">
            <div className="flex items-center gap-2.5">
              <CorsAvatarImage
                src={selfSafeAvatar}
                alt={selfDisplayName}
                tone="self"
                className="h-9 w-9 shrink-0 rounded-full border border-[var(--border-strong)] object-cover"
                fallbackClassName="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[13px] font-bold text-white"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[10px] font-bold text-[var(--accent-primary)] dark:text-[var(--accent-primary)]">
                  <span>己方</span>
                  <span className="font-normal text-[var(--ink-secondary)] dark:text-[var(--ink-muted)]">
                    · {selfDisplayServer}
                  </span>
                </div>
                <div className="truncate text-[14px] font-bold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                  {selfDisplayName}
                </div>
                {selfFallback?.gameRoleId && (
                  <div className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                    ID {selfFallback.gameRoleId}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1.5 border-t border-[var(--border-strong)] pt-2 text-[11px] dark:border-[var(--border-subtle)]">
              <div className="grid grid-cols-2 gap-2">
                <div title={selfPowerRaw}>
                  <span className="text-[var(--ink-secondary)]">战力 </span>
                  <span className="font-mono font-bold text-[var(--accent-primary)] tabular-nums dark:text-[var(--accent-primary)]">
                    {selfPowerShort}
                  </span>
                </div>
                {duel && (
                  <div className="text-right">
                    <span className="text-[var(--ink-secondary)]">掉将 </span>
                    <span className="font-mono font-bold text-[var(--ink-primary)] tabular-nums dark:text-[var(--ink-primary)]">
                      {formatDefeatedCount(duel.selfDefeated)}
                    </span>
                  </div>
                )}
              </div>
              <SideCultivationBadges heroes={resolvedSelfHeroes} profile={selfProfile} />
              <SparringPetStrip pet={resolvedSelfPet} side="self" align="left" />
            </div>
          </div>

          {/* Center VS */}
          <div className="flex items-center justify-center">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[var(--status-warn)] to-[var(--status-danger)] font-mono text-[11px] font-black text-white shadow-[0_4px_10px_rgba(216,79,97,0.28)] ring-2 ring-white dark:ring-[var(--surface-panel)]">
              VS
            </span>
          </div>

          {/* Opponent Side */}
          <div className="min-w-0 rounded-[12px] border border-[var(--status-danger)]/30 bg-gradient-to-b from-[var(--status-danger-soft)] to-white p-3 space-y-2 dark:border-[var(--status-danger)]/30 dark:bg-[var(--status-danger-soft)]/30">
            <div className="flex items-center justify-end gap-2.5 text-right">
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-end gap-1.5 text-[10px] font-bold text-[var(--status-danger)] dark:text-[var(--status-danger)]">
                  <span className="font-normal text-[var(--ink-muted)] dark:text-[var(--ink-muted)]">
                    {oppDisplayServer} ·
                  </span>
                  <span>敌方</span>
                </div>
                <div className="truncate text-[14px] font-bold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                  {oppDisplayName}
                </div>
                {duel?.targetId && (
                  <div className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                    ID {duel.targetId}
                    {opponentProfile?.clubName ? ` · ${opponentProfile.clubName}` : ""}
                  </div>
                )}
              </div>
              <CorsAvatarImage
                src={oppSafeAvatar}
                alt={oppDisplayName}
                tone="opponent"
                className="h-9 w-9 shrink-0 rounded-full border border-[var(--status-danger)]/30 object-cover"
                fallbackClassName="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--status-danger)] text-[13px] font-bold text-white"
              />
            </div>

            <div className="space-y-1.5 border-t border-[var(--status-danger)]/30 pt-2 text-[11px] dark:border-[var(--border-subtle)]">
              <div className="grid grid-cols-2 gap-2">
                <div title={oppPowerRaw}>
                  <span className="text-[var(--ink-muted)]">战力 </span>
                  <span className="font-mono font-bold text-[var(--status-danger)] tabular-nums dark:text-[var(--status-danger)]">
                    {oppPowerShort}
                  </span>
                </div>
                {duel && (
                  <div className="text-right">
                    <span className="text-[var(--ink-muted)]">掉将 </span>
                    <span className="font-mono font-bold text-[var(--ink-primary)] tabular-nums dark:text-[var(--ink-primary)]">
                      {formatDefeatedCount(duel.opponentDefeated)}
                    </span>
                  </div>
                )}
              </div>
              <SideCultivationBadges
                heroes={resolvedOpponentHeroes}
                profile={opponentProfile}
                align="right"
              />
              <SparringPetStrip pet={resolvedOpponentPet} side="opponent" align="right" />
            </div>
          </div>
        </div>

        {/* Embedded 5v5 Formation Lanes */}
        {(resolvedSelfHeroes.length > 0 || resolvedOpponentHeroes.length > 0) && (
          <SparringFormationArena
            selfHeroes={resolvedSelfHeroes}
            opponentHeroes={resolvedOpponentHeroes}
          />
        )}

        {/* Target Verification + Download Action */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[11px] dark:border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-2">
            {duel ? (
              duel.targetVerified ? (
                <span className="font-medium text-[var(--accent-primary)] dark:text-[var(--accent-primary)]">
                  已核对对手 ID{" "}
                  <code className="font-mono tabular-nums">{duel.targetId}</code>
                </span>
              ) : (
                <span className="font-medium text-[var(--status-warn)]">
                  请求目标 ID{" "}
                  <code className="font-mono tabular-nums">{duel.targetId}</code>
                  （未核实目标身份）
                </span>
              )
            ) : (
              <span className="text-[var(--ink-secondary)]">旧版切磋记录</span>
            )}
            {duel && (
              <span className="text-[var(--ink-muted)]">
                · {formatDuelTimeSource(duel.timeSource)}{" "}
                {formatShanghaiDateTime(detail.foughtAt)}
              </span>
            )}
          </div>
          {canDownloadSvg && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={downloading}
              data-capture-ignore="true"
              onClick={() => void handleDownloadScreenshot()}
              className="shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              {downloading ? "生成截图中..." : "下载切磋摘要图"}
            </Button>
          )}
        </div>

        {downloadFeedback && (
          <div data-capture-ignore="true">
            <Alert tone={downloadFeedback.tone}>{downloadFeedback.message}</Alert>
          </div>
        )}
      </div>

      {/* 1:1 Screenshot 2 — 切磋结果总结 (4 Metric Boxes) */}
      <div className="rounded-[12px] border border-[var(--border-subtle)] bg-white p-3.5 space-y-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span className="text-[14px] font-bold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
              切磋结果总结
            </span>
            <span className="text-[11px] text-[var(--ink-muted)]">共完成 1 场</span>
          </div>
          <span className="font-mono text-[12px] font-bold tabular-nums">
            {isWin || isLoss ? (
              <>
                <span className="text-[var(--accent-primary)]">{winCount} 胜</span>
                <span className="mx-1 text-[var(--ink-muted)]">·</span>
                <span className="text-[var(--status-danger)]">{lossCount} 负</span>
              </>
            ) : (
              <span className="text-[var(--ink-secondary)]">结果未知</span>
            )}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
            <div className="text-[10px] text-[var(--ink-muted)]">胜 / 负</div>
            <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums dark:text-[var(--accent-primary)]">
              {isWin || isLoss ? `${winCount} / ${lossCount}` : "—"}
            </div>
          </div>
          <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
            <div className="text-[10px] text-[var(--ink-muted)]">胜率</div>
            <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums dark:text-[var(--accent-primary)]">
              {winRateText}
            </div>
          </div>
          <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
            <div className="text-[10px] text-[var(--ink-muted)]">我方掉将率</div>
            <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums dark:text-[var(--accent-primary)]">
              {selfDropRateText}
            </div>
          </div>
          <div className="rounded-[10px] bg-[var(--surface-canvas)] px-2.5 py-2 text-center dark:bg-[var(--surface-fill)]">
            <div className="text-[10px] text-[var(--ink-muted)]">敌方掉将率</div>
            <div className="mt-0.5 font-mono text-[14px] font-bold text-[var(--accent-primary)] tabular-nums dark:text-[var(--accent-primary)]">
              {oppDropRateText}
            </div>
          </div>
        </div>
      </div>

      {/* 1:1 Screenshot 2 — 切磋完成进度条 + 战斗日志 */}
      <div className="rounded-[12px] border border-[var(--border-subtle)] bg-white p-3.5 space-y-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-bold text-[var(--accent-primary)] dark:text-[var(--accent-primary)]">
              切磋完成
            </span>
            <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
              1 / 1 场
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)] dark:bg-[var(--surface-fill)]">
            <div className="h-full w-full rounded-full bg-[var(--accent-primary)]" />
          </div>
        </div>

        <div className="flex items-center justify-between text-[12px]">
          <span className="font-semibold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
            战斗日志
          </span>
          <span className="font-mono text-[11px] text-[var(--ink-muted)]">1 条</span>
        </div>

        <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] px-3 py-2.5 text-[12px] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-elevated)]">
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
            <span className="text-[var(--ink-muted)]">#1</span>
            <span
              className={`font-sans font-bold ${
                isWin
                  ? "text-[var(--accent-primary)]"
                  : isLoss
                    ? "text-[var(--status-danger)]"
                    : "text-[var(--ink-secondary)]"
              }`}
            >
              {resultMeta.label}
            </span>
            {duel && (
              <span className="text-[var(--ink-secondary)] dark:text-[var(--ink-secondary)]">
                掉将 {duel.selfDefeated ?? "—"} : {duel.opponentDefeated ?? "—"}
              </span>
            )}
            <span className="text-[var(--ink-muted)]">
              {detail.rounds !== null ? `${detail.rounds} 回合` : "回合未知"}
            </span>
          </div>
          {detail.notes && (
            <div className="mt-1.5 text-[11px] text-[var(--ink-secondary)] break-words dark:text-[var(--ink-secondary)]">
              {detail.notes}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
