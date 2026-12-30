import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BarChart3, Building2, ChevronDown, ChevronUp, Flame, History, Mountain, RefreshCw, Search, Swords, Users } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useAutoFetch } from "@/lib/useAutoFetch";
import { executeRoleActionRaw, fetchBattleReportDetailRaw, useRoleActionMutation, type ActionResponse } from "@/features/game/api";
import { DuelReportDetailCard } from "@/features/game/components/DuelReportDetailCard";
import { DuelSeriesControls, useDuelSeries } from "@/features/game/components/DuelSeriesControls";
import { GameOperationWorkbench } from "@/features/game/components/GameOperationWorkbench";
import { GameContactsCard } from "@/features/game/components/GameReadQueriesPanel";
import { SparringPreviewArenaCard } from "@/features/game/components/LineupFormationBoard";
import { RankingBoardsSection, type RankingBoardTab } from "@/features/game/components/RankingBoardsSection";
import {
  createDuelFlowController, createEmptyDuelFlowState, createEmptyOpponentQueryState,
  createOpponentQueryController, formatPowerCompact, formatPowerDisplay, parseSafeDuelTargetId,
  type DuelFlowController, type DuelFlowState, type OpponentQueryController, type OpponentQueryState,
} from "@/features/game/rankings";
import { resolveSafeAvatarUrl } from "@/features/tokens/roleResourceCache";
import type { QuickActionProps } from "./quickActionShared";
import { ReportListSection } from "./QuickReportListSection";

export interface ClubPvpContentProps extends QuickActionProps {
  initialTargetId?: string;
  initialOpponentState?: OpponentQueryState;
  initialDuelState?: DuelFlowState;
}

export function ClubPvpContent({
  role,
  onClose,
  initialTargetId = "",
  initialOpponentState,
  initialDuelState,
}: ClubPvpContentProps) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<
    "duel" | "arena" | "rankings" | "greatRoute" | "friends" | "club"
  >("duel");
  const [rankingBoard, setRankingBoard] = useState<RankingBoardTab>("peak");
  const [targetId, setTargetId] = useState(initialTargetId);
  const [targetMeta, setTargetMeta] = useState<{
    id: string;
    name?: string | null;
    server?: string | null;
    power?: string | number | null;
    avatarUrl?: string | null;
  } | null>(null);
  const [duelHistoryOpen, setDuelHistoryOpen] = useState(false);
  const [listKeyword, setListKeyword] = useState("");
  const [actionResult, setActionResult] = useState<ActionResponse | null>(null);
  const [friendsSynced, setFriendsSynced] = useState(false);
  const [opponentState, setOpponentState] = useState<OpponentQueryState>(
    () =>
      initialOpponentState ??
      createEmptyOpponentQueryState(role.id, initialTargetId)
  );
  const [duelState, setDuelState] = useState<DuelFlowState>(
    () =>
      initialDuelState ?? createEmptyDuelFlowState(role.id, initialTargetId)
  );
  const [notice, setNotice] = useState<{
    tone: "ok" | "info" | "warn" | "danger";
    message: string;
  } | null>(null);

  const actionMutation = useRoleActionMutation(role.id);
  const opponentControllerRef = useRef<OpponentQueryController | null>(null);
  const duelControllerRef = useRef<DuelFlowController | null>(null);

  useEffect(() => {
    setTargetId(initialTargetId);
    setActionResult(null);
    setNotice(null);

    const opponentController = createOpponentQueryController({
      initialRoleId: role.id,
      initialTargetInput: initialTargetId,
      fetchOpponent: (reqRoleId, reqTargetId, signal) =>
        executeRoleActionRaw(
          reqRoleId,
          { actionId: "opponent", targetId: reqTargetId },
          signal
        ),
      onStateChange: setOpponentState,
    });
    const duelController = createDuelFlowController({
      initialRoleId: role.id,
      initialTargetInput: initialTargetId,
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

    opponentControllerRef.current = opponentController;
    duelControllerRef.current = duelController;
    if (!initialOpponentState) {
      setOpponentState(opponentController.getState());
    }
    if (!initialDuelState) {
      setDuelState(duelController.getState());
    }

    return () => {
      opponentController.dispose();
      duelController.dispose();
      if (opponentControllerRef.current === opponentController) {
        opponentControllerRef.current = null;
      }
      if (duelControllerRef.current === duelController) {
        duelControllerRef.current = null;
      }
    };
  }, [role.id, queryClient]);

  const duels = useDuelSeries(role.id);
  const duelBusy =
    duels.busy ||
    duelState.actionInFlight ||
    duelState.phase === "submitting" ||
    duelState.phase === "loading_detail";
  const opponentLoading =
    opponentState.status === "loading" &&
    opponentState.roleId === role.id &&
    opponentState.targetInput === targetId;
  const currentSafeTargetId = parseSafeDuelTargetId(targetId);
  const isOpponentScopeCurrent =
    opponentState.roleId === role.id && opponentState.targetInput === targetId;
  const matchedOpponent =
    isOpponentScopeCurrent &&
    opponentState.status === "success" &&
    opponentState.data &&
    opponentState.data.roleId === role.id &&
    currentSafeTargetId !== null &&
    opponentState.data.targetId === currentSafeTargetId
      ? opponentState.data
      : null;
  const isDuelScopeCurrent =
    duelState.roleId === role.id && duelState.targetInput === targetId;
  const matchedDuel =
    isDuelScopeCurrent &&
    duelState.phase === "success" &&
    duelState.data &&
    duelState.data.roleId === role.id &&
    currentSafeTargetId !== null &&
    duelState.data.expectedTargetId === String(currentSafeTargetId)
      ? duelState.data
      : null;

  const filteredListItems = useMemo(() => {
    const raw = actionResult?.items ?? [];
    const q = listKeyword.trim().toLowerCase();
    if (!q) return raw;
    return raw.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        String(item.id).toLowerCase().includes(q) ||
        (item.server?.toLowerCase().includes(q) ?? false)
    );
  }, [actionResult?.items, listKeyword]);

  const handleTargetInputChange = (nextValue: string) => {
    setTargetId(nextValue);
    if (targetMeta && targetMeta.id !== nextValue.trim()) {
      setTargetMeta(null);
    }
    opponentControllerRef.current?.setScope(role.id, nextValue);
    duelControllerRef.current?.setScope(role.id, nextValue);
    setNotice(null);
  };

  const handleFillDuelTarget = (
    nextTargetId: string,
    playerName: string | null,
    meta?: {
      server?: string | null;
      power?: string | number | null;
      avatarUrl?: string | null;
    }
  ) => {
    const safeId = parseSafeDuelTargetId(nextTargetId);
    if (safeId === null) {
      setNotice({
        tone: "warn",
        message: "该玩家 ID 无法无损转换为正安全整数，不允许填入切磋对象。",
      });
      return;
    }
    const nextValue = String(safeId);
    setTargetId(nextValue);
    setTargetMeta({
      id: nextValue,
      name: playerName,
      server: meta?.server ?? null,
      power: meta?.power ?? null,
      avatarUrl: meta?.avatarUrl ?? null,
    });
    setActionResult(null);
    opponentControllerRef.current?.setScope(role.id, nextValue);
    opponentControllerRef.current?.invalidate();
    duelControllerRef.current?.setScope(role.id, nextValue);
    duelControllerRef.current?.invalidate();
    setTab("duel");
    setNotice(null);
    void opponentControllerRef.current?.query(nextValue);
  };

  const handleQueryOpponent = () => {
    setNotice(null);
    void opponentControllerRef.current?.query(targetId);
  };

  const handleSubmitDuel = () => {
    setNotice(null);
    duels.start(targetId, () =>
      void duelControllerRef.current?.submit(targetId)
    );
  };

  const handleClose = () => {
    opponentControllerRef.current?.dispose();
    duelControllerRef.current?.dispose();
    onClose();
  };

  const runSimpleAction = async (
    actionId: "friends" | "club" | "arena.records" | "rank.greatRoute",
    label: string,
    silentSuccess = false
  ) => {
    setNotice(null);
    setActionResult(null);
    if (actionId === "friends") setFriendsSynced(false);
    try {
      const res = await actionMutation.mutateAsync({ actionId });
      setActionResult(res);
      const count =
        actionId === "rank.greatRoute"
          ? (res.greatRoute?.items.length ?? 0)
          : (res.items?.length ?? res.count ?? 0);
      if (!silentSuccess) {
        setNotice({
          tone: "ok",
          message:
            actionId === "rank.greatRoute" && res.greatRoute
              ? `已同步伟大航路积分榜（${res.greatRoute.date} · 岛屿类型 ${res.greatRoute.warType} · 共 ${count} 条）。`
              : `已同步${label}（共 ${count} 条）。`,
        });
      }
    } catch (error) {
      setActionResult(null);
      if (
        actionId === "rank.greatRoute" &&
        error instanceof ApiClientError &&
        error.status === 409
      ) {
        setNotice({
          tone: "warn",
          message:
            "尚未到本月首个周六或当前岛屿类型超出范围（18–25），暂无法查询伟大航路积分榜。",
        });
      } else {
        setNotice({
          tone: "danger",
          message:
            error instanceof ApiClientError ? error.message : `同步${label}失败`,
        });
      }
    } finally {
      if (actionId === "friends") setFriendsSynced(true);
    }
  };

  useAutoFetch(
    tab === "club" || tab === "greatRoute" || tab === "arena"
      ? `${role.id}:${tab}`
      : null,
    () => {
      if (tab === "club") return runSimpleAction("club", "本俱乐部成员", true);
      if (tab === "greatRoute") return runSimpleAction("rank.greatRoute", "伟大航路积分榜", true);
      return runSimpleAction("arena.records", "竞技场历史战报", true);
    }
  );
  useAutoFetch(
    !initialOpponentState && initialTargetId.trim() && parseSafeDuelTargetId(initialTargetId) !== null
      ? `${role.id}:init:${initialTargetId.trim()}`
      : null,
    () => void opponentControllerRef.current?.query(initialTargetId)
  );

  const greatRoute = actionResult?.greatRoute;

  return (
    <div className="min-w-0 max-w-full space-y-3.5">
      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {/* Horizontal Underline Tab Bar with Icons */}
      <div
        role="tablist"
        aria-label="切磋与俱乐部导航"
        className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border-subtle)] no-scrollbar dark:border-[var(--border-subtle)]"
      >
        {(
          [
            { value: "duel" as const, label: "切磋", icon: Flame },
            { value: "friends" as const, label: "游戏好友", icon: Users },
            { value: "club" as const, label: "俱乐部信息", icon: Building2 },
            { value: "rankings" as const, label: "榜单查询", icon: BarChart3 },
            { value: "greatRoute" as const, label: "伟大航路", icon: Mountain },
            { value: "arena" as const, label: "竞技场历史", icon: History },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.value;
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setTab(item.value);
                setActionResult(null);
                setListKeyword("");
                setNotice(null);
                opponentControllerRef.current?.invalidate();
                duelControllerRef.current?.invalidate();
              }}
              className={`relative flex shrink-0 cursor-pointer items-center gap-1.5 px-3 py-2.5 text-[13px] transition-colors ${
                active
                  ? "font-semibold text-[var(--accent-primary)] dark:text-[var(--accent-primary)]"
                  : "font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] dark:text-[var(--ink-secondary)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{item.label}</span>
              {active && (
                <span className="absolute right-3 bottom-0 left-3 h-[2.5px] rounded-full bg-[var(--accent-primary)] dark:bg-[var(--accent-primary)]" />
              )}
            </button>
          );
        })}
      </div>

      {tab === "arena" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-tinted)] px-3.5 py-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-elevated)]">
            <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
              竞技场历史
            </span>
            <Button
              size="sm"
              disabled={actionMutation.isPending || duelBusy}
              onClick={() =>
                void runSimpleAction("arena.records", "竞技场历史战报")
              }
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${actionMutation.isPending ? "animate-spin" : ""}`}
              />
              刷新战报
            </Button>
          </div>
          <ReportListSection
            roleId={role.id}
            mode="arena"
            emptyText="暂无竞技场战报"
          />
        </div>
      )}

      {tab === "duel" && (
        <div className="space-y-3">
          {/* Opponent ID Input Card */}
          <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white px-4 py-3 space-y-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="w-14 shrink-0 text-[13px] font-medium text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                对手 ID
              </span>
              <Input
                inputMode="numeric"
                value={targetId}
                disabled={duelBusy}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !duelBusy && !opponentLoading)
                    handleQueryOpponent();
                }}
                onChange={(e) => handleTargetInputChange(e.target.value)}
                placeholder="请输入对手 ID"
                className="h-9 min-w-[160px] flex-1 rounded-[9px] border-[var(--border-strong)] bg-[var(--surface-tinted)] font-mono text-[13px] dark:bg-[var(--surface-elevated)]"
              />
            </div>
          </div>

          {opponentLoading && (
            <div className="rounded-[12px] border border-[var(--border-strong)] bg-white p-4 text-center text-[12px] text-[var(--ink-muted)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
              正在读取对手阵容...
            </div>
          )}
          {isOpponentScopeCurrent && opponentState.status === "error" && opponentState.error && (
            <Alert tone="danger">{opponentState.error}</Alert>
          )}
          {isDuelScopeCurrent && duelState.phase === "loading_detail" && (
            <div className="rounded-[12px] border border-[var(--border-strong)] bg-white p-4 text-center text-[12px] text-[var(--ink-muted)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
              {duelState.notice ?? "正在读取切磋战报..."}
            </div>
          )}
          {isDuelScopeCurrent && duelState.phase === "warning" && duelState.notice && (
            <Alert tone="warn">{duelState.notice}</Alert>
          )}
          {isDuelScopeCurrent && duelState.phase === "error" && duelState.error && (
            <Alert tone="danger">{duelState.error}</Alert>
          )}

          <DuelSeriesControls
            control={duels}
            disabled={opponentLoading || duelState.actionInFlight}
            includeChildrenInCapture={Boolean(
              !matchedDuel &&
                matchedOpponent &&
                duels.series?.selection.source === "player" &&
                duels.series.selection.targetId === matchedOpponent.targetId
            )}
          >
            {!matchedDuel && matchedOpponent && (
              <SparringPreviewArenaCard
                selfRole={role}
                opponent={{
                  targetId: matchedOpponent.targetId,
                  name: targetMeta?.name,
                  server: targetMeta?.server,
                  avatarUrl: targetMeta?.avatarUrl,
                  power: targetMeta?.power,
                }}
                selfHeroes={matchedOpponent.selfHeroes ?? []}
                opponentHeroes={matchedOpponent.heroes}
                opponentVerified={matchedOpponent.verified}
                selfProfile={matchedOpponent.selfProfile}
                opponentProfile={matchedOpponent.opponentProfile}
              />
            )}
          </DuelSeriesControls>

          {matchedDuel && (
            <DuelReportDetailCard
              key={`${matchedDuel.roleId}:${matchedDuel.report.id}:${matchedDuel.expectedTargetId}`}
              report={matchedDuel.report}
              expectedRoleId={role.id}
              expectedReportId={matchedDuel.report.id}
              expectedTargetId={matchedDuel.expectedTargetId}
              compact
              selfFallback={role}
              opponentFallback={{
                name: targetMeta?.name,
                server: targetMeta?.server,
                avatarUrl: targetMeta?.avatarUrl,
              }}
              selfHeroes={matchedOpponent?.selfHeroes ?? []}
              opponentHeroes={matchedOpponent?.heroes ?? []}
              selfProfile={matchedOpponent?.selfProfile}
              opponentProfile={matchedOpponent?.opponentProfile}
            />
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={duelBusy || opponentLoading}
              onClick={handleQueryOpponent}
              className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-[var(--border-strong)] bg-white text-[13px] font-semibold text-[var(--ink-primary)] transition-colors hover:bg-[var(--surface-canvas)] disabled:opacity-50 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)] dark:text-[var(--ink-primary)]"
            >
              <Search className="h-3.5 w-3.5" />
              {opponentLoading ? "查询中..." : "查询对手"}
            </button>
            <button
              type="button"
              disabled={duelBusy || opponentLoading}
              onClick={handleSubmitDuel}
              className="inline-flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] bg-[var(--accent-primary)] text-[13px] font-semibold text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              <Swords className="h-3.5 w-3.5" />
              {duelBusy
                ? "切磋中..."
                : duels.count !== "1"
                  ? "开始切磋（" + duels.count + " 场）"
                  : matchedDuel
                    ? "再次切磋"
                    : "开始切磋"}
            </button>
          </div>

          <div className="overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-white dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
            <button
              type="button"
              onClick={() => setDuelHistoryOpen((v) => !v)}
              className="flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-[12px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-tinted)] dark:text-[var(--ink-secondary)]"
            >
              <span>历史切磋记录</span>
              {duelHistoryOpen ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
            {duelHistoryOpen && (
              <div className="border-t border-[var(--border-subtle)] p-3 dark:border-[var(--border-subtle)]">
                <ReportListSection
                  roleId={role.id}
                  mode="duel"
                  emptyText="暂无切磋记录"
                />
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "rankings" && (
        <RankingBoardsSection
          roleId={role.id}
          board={rankingBoard}
          onBoardChange={setRankingBoard}
          showBoardSelector
          onFillDuelTarget={handleFillDuelTarget}
          compact
          autoLoad={!actionMutation.isPending}
        />
      )}

      {tab === "greatRoute" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-tinted)] px-3.5 py-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-elevated)]">
            <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
              伟大航路积分榜
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={actionMutation.isPending || duelBusy}
              onClick={() =>
                void runSimpleAction("rank.greatRoute", "伟大航路积分榜")
              }
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${actionMutation.isPending ? "animate-spin" : ""}`}
              />
              查询
            </Button>
          </div>

          {greatRoute ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 text-[11px] font-mono">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone="accent">日期 {greatRoute.date}</Badge>
                  <Badge tone="neutral">岛屿类型 {greatRoute.warType}</Badge>
                </div>
                <span className="text-[var(--ink-muted)] tabular-nums">
                  共 {greatRoute.items.length} 条
                </span>
              </div>
              {greatRoute.items.length === 0 ? (
                <div className="rounded-[12px] border border-[var(--border-subtle)] p-5 text-center text-[12px] text-[var(--ink-muted)]">
                  当前伟大航路积分榜暂无上榜数据。
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[12px]">
                  {greatRoute.items.map((row) => (
                    <div
                      key={`${row.id}-${row.rank}`}
                      className="flex items-center justify-between gap-2 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge
                          tone={row.rank <= 3 ? "accent" : "neutral"}
                          className="font-mono tabular-nums"
                        >
                          #{row.rank}
                        </Badge>
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--ink-primary)]">
                            {row.name}
                          </div>
                          <div className="font-mono text-[10px] text-[var(--ink-muted)]">
                            {row.serverId ? `区服 ${row.serverId} · ` : ""}
                            ID {row.id}
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] font-semibold text-[var(--accent-primary)] tabular-nums">
                        积分 {row.score.toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-[12px] border border-[var(--border-subtle)] p-5 text-center text-[12px] text-[var(--ink-muted)]">
              点击右上角「查询伟大航路」读取本月积分榜。
            </div>
          )}
        </div>
      )}

      {tab === "friends" && (
        <GameContactsCard
          roleId={role.id}
          compact
          autoLoad
          onFillDuelTarget={(id, name, meta) => handleFillDuelTarget(id, name, meta)}
        />
      )}

      {tab === "club" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--border-subtle)] bg-white px-4 py-3 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
            <div className="min-w-0">
              <div className="text-[14px] font-bold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                俱乐部信息
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--ink-muted)]">
                {role.server}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="relative w-36 sm:w-44">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                <input
                  value={listKeyword}
                  onChange={(e) => setListKeyword(e.target.value)}
                  placeholder="搜索昵称/ID"
                  className="h-8 w-full rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] pl-8 pr-2 text-[12px] text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none dark:border-[var(--border-subtle)] dark:bg-[var(--surface-fill)]"
                />
              </div>
              <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-tinted)] px-2.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums dark:border-[var(--border-subtle)] dark:bg-[var(--surface-fill)] dark:text-[var(--ink-secondary)]">
                {actionResult?.items?.length ?? 0} 人
              </span>
            </div>
          </div>

          {actionResult?.items && actionResult.items.length > 0 ? (
            filteredListItems.length === 0 ? (
              <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white p-6 text-center text-[12px] text-[var(--ink-muted)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
                没有匹配「{listKeyword}」的条目
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[14px] border border-[var(--border-subtle)] bg-white dark:divide-[var(--border-subtle)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
                {filteredListItems.map((item) => {
                  const safeTargetId = parseSafeDuelTargetId(item.id);
                  const monogram = item.name.trim().slice(0, 1) || "?";
                  const itemAvatarUrl = resolveSafeAvatarUrl(
                    (item as { avatarUrl?: string | null }).avatarUrl ?? null
                  );
                  const powerDisplay = item.power
                    ? formatPowerCompact(item.power)
                    : item.score !== undefined
                      ? `积分 ${item.score}`
                      : null;
                  const powerRaw = item.power
                    ? formatPowerDisplay(item.power)
                    : undefined;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-tinted)] dark:hover:bg-[var(--surface-fill)]/40"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        {itemAvatarUrl ? (
                          <img
                            src={itemAvatarUrl}
                            alt={item.name}
                            className="h-10 w-10 shrink-0 rounded-full border border-[var(--border-strong)] object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--accent-primary-soft)] text-[14px] font-bold text-[var(--accent-primary)] dark:border-[var(--border-subtle)] dark:bg-[var(--accent-primary-soft)] dark:text-[var(--accent-primary)]">
                            {monogram}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[14px] font-semibold text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                              {item.name}
                            </span>
                            {item.rank !== undefined && item.rank > 0 && (
                              <span className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-primary)] tabular-nums">
                                #{item.rank}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                            ID {item.id}
                            {item.server ? ` · ${item.server}` : ""}
                            {powerDisplay && (
                              <>
                                {" · "}
                                <span
                                  title={powerRaw}
                                  className="font-semibold text-[var(--accent-primary)] dark:text-[var(--accent-primary)]"
                                >
                                  {powerDisplay}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      {safeTargetId !== null && (
                        <button
                          type="button"
                          onClick={() =>
                            handleFillDuelTarget(
                              String(safeTargetId),
                              item.name,
                              {
                                server: item.server ?? null,
                                power: item.power ?? null,
                                avatarUrl: itemAvatarUrl,
                              }
                            )
                          }
                          className="shrink-0 cursor-pointer rounded-[8px] border border-[var(--accent-primary)] bg-white px-3.5 py-1 text-[12px] font-semibold text-[var(--accent-primary)] transition-colors hover:bg-[var(--accent-primary-soft)] dark:border-[var(--accent-primary)] dark:bg-[var(--surface-panel)] dark:text-[var(--accent-primary)]"
                        >
                          切磋
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white p-6 text-center text-[12px] text-[var(--ink-muted)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
              暂无俱乐部成员数据
            </div>
          )}

          <div className="flex justify-center pt-1">
            <button
              type="button"
              disabled={actionMutation.isPending || duelBusy}
              onClick={() => void runSimpleAction("club", "本俱乐部成员")}
              className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-[10px] bg-[var(--accent-primary)] px-6 text-[13px] font-semibold text-white shadow-[0_6px_16px_rgba(41,119,86,0.22)] transition-colors hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 ${actionMutation.isPending ? "animate-spin" : ""}`}
              />
              <span>刷新俱乐部信息</span>
            </button>
          </div>

          <GameOperationWorkbench
            role={role}
            allowedGroups={["research_camp"]}
            defaultKind="research.upgrade"
            title="俱乐部科技与营地手动操作"
            compact
          />
        </div>
      )}

      <div className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
        <Button variant="secondary" onClick={handleClose}>
          关闭
        </Button>
      </div>
    </div>
  );
}
