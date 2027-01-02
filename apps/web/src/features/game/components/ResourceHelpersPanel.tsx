import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import {
  Box,
  Fish,
  FlaskConical,
  Gift,
  Moon,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Sparkles,
  Swords,
  Trash2,
} from "lucide-react";
import { monthlyPeriodAt, type ResourceKey, type RoleSummary } from "@xyzw/contracts";
import { formatHeroLabel, getHeroInfo } from "@xyzw/shared";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Panel";
import { ApiClientError } from "@/lib/api-client";
import {
  useRoleActionMutation,
  type ActionResponse,
  type ResourceAction,
} from "@/features/game/api";
import { ResourceBatchCard, ResourceBatchReceiptsSlot, useResourceBatchController } from "@/features/game/components/ResourceBatchCard";
import { ChestPointsPlannerCard } from "@/features/game/components/resources/ChestPointsPlannerCard";
import { isResourceBatchStartLocked } from "@/features/game/resourceBatches";
import { useRoleResourceRefresh } from "@/features/game/useRoleResourceRefresh";
import { useTriggerTaskRunMutation } from "@/features/task-control/api";
import {
  FISH_TYPE_OPTIONS,
  isDreamDungeonOpen,
} from "@/features/task-control/constants";
import {
  formatResourceNumber,
  formatSignedResourceDelta,
} from "@/features/tokens/resourceRefreshDiff";
import {
  ExactResourceNumber,
  ResourceRefreshSummaryBar,
} from "@/features/tokens/components/ResourceRefreshSummaryBar";

const CHEST_SPECS = [
  { itemId: 2001, resourceKey: "wooden-chest", label: "木质宝箱", points: 1 },
  { itemId: 2002, resourceKey: "bronze-chest", label: "青铜宝箱", points: 10 },
  { itemId: 2003, resourceKey: "golden-chest", label: "黄金宝箱", points: 20 },
  { itemId: 2004, resourceKey: "platinum-chest", label: "铂金宝箱", points: 50 },
  { itemId: 2005, resourceKey: "diamond-chest", label: "钻石宝箱", points: 0 },
] as const;

interface RewardPickRow {
  id: number;
  index: string;
  count: string;
}

function formatDurationSec(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h} 小时 ${String(m).padStart(2, "0")} 分`;
  if (m > 0) return `${m} 分 ${String(sec).padStart(2, "0")} 秒`;
  return `${sec} 秒`;
}

function parseStrictIntInRange(
  raw: string,
  min: number,
  max: number
): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

interface ResourceHelpersPanelProps {
  role: RoleSummary;
}

export function ResourceHelpersPanel({ role }: ResourceHelpersPanelProps) {
  const {
    effectiveResources,
    isRefreshing,
    refreshDiff,
    refreshError,
    handleRefresh: handleRefreshInventory,
  } = useRoleResourceRefresh({ role });
  const actionMutation = useRoleActionMutation(role.id);
  const triggerRunMutation = useTriggerTaskRunMutation();

  const [selectedBoxType, setSelectedBoxType] = useState<number>(2001);
  const [openBoxCount, setOpenBoxCount] = useState("10");
  const [boxPoint, setBoxPoint] = useState<number | null>(null);

  const [recruitCount, setRecruitCount] = useState("10");
  const [recruitWeek, setRecruitWeek] = useState<
    ActionResponse["recruitWeek"] | undefined
  >(undefined);
  const [rewardRows, setRewardRows] = useState<RewardPickRow[]>([
    { id: 1, index: "0", count: "1" },
  ]);

  const [fishType, setFishType] = useState<1 | 2>(1);
  const [fishCount, setFishCount] = useState("10");

  const [jarState, setJarState] = useState<ActionResponse["jar"] | null>(null);
  const [dreamHeroId, setDreamHeroId] = useState("101");
  const [dreamResult, setDreamResult] = useState<{
    level?: number;
    isWin?: boolean;
  } | null>(null);

  const [notice, setNotice] = useState<{
    tone: "ok" | "warn" | "danger";
    message: string;
  } | null>(null);
  const opLogsSectionRef = useRef<HTMLDivElement | null>(null);
  const batchCardRef = useRef<HTMLDivElement | null>(null);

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

  const dreamOpen = isDreamDungeonOpen();

  const resourceMap = useMemo(() => {
    const map = new Map<ResourceKey, number | null>();
    for (const item of effectiveResources?.items ?? []) {
      map.set(item.key, item.value);
    }
    return map;
  }, [effectiveResources]);

  const syncedBoxPoints = useMemo(() => {
    if (!effectiveResources) return null;
    let total = 0;
    for (const spec of CHEST_SPECS) {
      const val = resourceMap.get(spec.resourceKey);
      if (typeof val === "number") {
        total += val * spec.points;
      }
    }
    return total;
  }, [effectiveResources, resourceMap]);

  const selectClass =
    "h-10 w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] px-3 text-[13px] text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none";

  const requestResourceBatch = (action: ResourceAction) => {
    setNotice(null);
    const ok = batchControllerRef.current?.requestConfirmation(action) ?? false;
    if (ok) {
      batchCardRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  };

  const handleRequestOpenChest = () => {
    const count = parseStrictIntInRange(openBoxCount, 1, 100);
    if (count === null) {
      setNotice({
        tone: "danger",
        message: "开箱数量无效：请输入 1 至 100 的整数。",
      });
      return;
    }
    requestResourceBatch({
      actionId: "chest",
      itemId: selectedBoxType,
      count,
    });
  };

  const handleRequestRecruit = () => {
    const count = parseStrictIntInRange(recruitCount, 1, 100);
    if (count === null) {
      setNotice({
        tone: "danger",
        message: "招募次数无效：请输入 1 至 100 的整数。",
      });
      return;
    }
    requestResourceBatch({
      actionId: "recruit",
      count,
    });
  };

  const handleRequestFish = () => {
    const count = parseStrictIntInRange(fishCount, 1, 100);
    if (count === null) {
      setNotice({
        tone: "danger",
        message: "钓鱼次数无效：请输入 1 至 100 的整数。",
      });
      return;
    }
    requestResourceBatch({
      actionId: "fish",
      type: fishType,
      count,
    });
  };

  const handleRequestMonthlyFish = () => {
    const fish = parseStrictIntInRange(fishCount, 1, 320);
    if (fish === null) {
      setNotice({
        tone: "danger",
        message: "月度钓鱼补齐次数无效：请输入 1 至 320 的整数（沿用普通鱼竿，arena=0）。",
      });
      return;
    }
    requestResourceBatch({
      actionId: "monthly.fill",
      monthEnd: { date: monthlyPeriodAt(Date.now()).date, fish: null, arena: null },
      fish,
      arena: 0,
    });
  };

  const handleViewBatchReceipts = (batchId: string) => {
    bindReceipts(batchId);
    opLogsSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  };

  const handleChestPointsAction = async (
    actionId: "chest.points" | "chest.claim"
  ) => {
    setNotice(null);
    const label = actionId === "chest.points" ? "查询宝箱积分" : "领取宝箱积分奖";
    try {
      const res = await actionMutation.mutateAsync({ actionId });
      if (res.boxPoint !== undefined) {
        setBoxPoint(res.boxPoint);
      }
      setNotice({
        tone: "ok",
        message: `${label}完成：当前剩余宝箱积分 ${res.boxPoint ?? "未知"}。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : `${label}失败`,
      });
    }
  };

  const handleQueryRecruitWeek = async () => {
    setNotice(null);
    try {
      const res = await actionMutation.mutateAsync({ actionId: "recruit.week" });
      setRecruitWeek(res.recruitWeek ?? null);
      if (res.recruitWeek) {
        setNotice({
          tone: "ok",
          message: `招募周活动 #${res.recruitWeek.activityId}：已完成 ${res.recruitWeek.completedRounds} 轮，当前可领 ${res.recruitWeek.unclaimedRounds} 轮。`,
        });
      } else {
        setNotice({
          tone: "warn",
          message: "当前不在招募周活动期间。",
        });
      }
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "查询招募周进度失败",
      });
    }
  };

  const handleClaimRecruitWeek = async () => {
    if (!recruitWeek || recruitWeek.unclaimedRounds <= 0) return;
    setNotice(null);
    const selectRewardsMap: Record<string, number> = {};
    let totalPicked = 0;

    for (const row of rewardRows) {
      const idx = row.index.trim();
      const qty = Number(row.count);
      if (!/^(?:0|[1-9]\d?)$/.test(idx)) {
        setNotice({
          tone: "danger",
          message: `自选奖品序号「${row.index}」无效，请输入 0 至 99 的非负整数。`,
        });
        return;
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
        setNotice({
          tone: "danger",
          message: `序号 ${idx} 的领取数量须为 1 至 100 的整数。`,
        });
        return;
      }
      selectRewardsMap[idx] = (selectRewardsMap[idx] ?? 0) + qty;
      totalPicked += qty;
    }

    if (totalPicked <= 0 || totalPicked > recruitWeek.unclaimedRounds) {
      setNotice({
        tone: "danger",
        message: `所选奖品总数（${totalPicked}）必须在可领取轮数（1 至 ${recruitWeek.unclaimedRounds}）范围内。`,
      });
      return;
    }

    try {
      const res = await actionMutation.mutateAsync({
        actionId: "recruit.claim",
        activityId: recruitWeek.activityId,
        selectRewardsMap,
      });
      if (res.recruitWeek !== undefined) {
        setRecruitWeek(res.recruitWeek);
      }
      setNotice({
        tone: "ok",
        message: `招募周自选奖品已提交领取（共 ${totalPicked} 份），剩余可领 ${res.recruitWeek?.unclaimedRounds ?? 0} 轮。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "领取招募周奖品失败",
      });
    }
  };

  const handleJarAction = async (actionId: "jar.status" | "jar.reset") => {
    setNotice(null);
    const label = actionId === "jar.status" ? "查询盐罐计时" : "重置盐罐计时";
    try {
      const res = await actionMutation.mutateAsync({ actionId });
      if (res.jar) {
        setJarState(res.jar);
      }
      setNotice({
        tone: "ok",
        message: res.jar
          ? `${label}成功：剩余 ${formatDurationSec(res.jar.remaining)}。`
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

  const handleDreamChallenge = async () => {
    setNotice(null);
    const heroId = Number(dreamHeroId.trim());
    if (!Number.isInteger(heroId) || heroId < 101 || heroId > 599) {
      setNotice({
        tone: "danger",
        message: "请输入有效的出战武将 ID（101 至 599 的整数）。",
      });
      return;
    }
    try {
      const res = await actionMutation.mutateAsync({
        actionId: "dream.challenge",
        heroId,
      });
      setDreamResult({ level: res.level, isWin: res.isWin });
      const outcome =
        res.isWin === true
          ? "挑战胜利"
          : res.isWin === false
            ? "挑战战败"
            : "已回读结果";
      setNotice({
        tone: res.isWin === false ? "warn" : "ok",
        message: `梦境单步挑战（${formatHeroLabel(heroId)}）${outcome}，当前梦境层数：${res.level ?? "未知"}。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "梦境单步挑战失败",
      });
    }
  };

  const handleRunDailyModule = async () => {
    setNotice(null);
    try {
      const run = await triggerRunMutation.mutateAsync({
        roleId: role.id,
        payload: { modules: ["daily-tasks"] },
      });
      setNotice({
        tone: "ok",
        message: `已提交「日常任务」模块（含已开启的盐罐与梦境商人采购，Run ${run.id.slice(0, 8)}）。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "触发日常任务失败",
      });
    }
  };

  const recruitBalance = resourceMap.get("recruit-token");
  const recruitChange = refreshDiff?.byKey.get("recruit-token");
  const recruitDeltaFmt = recruitChange
    ? formatSignedResourceDelta(recruitChange.diff)
    : null;
  const normalRodBalance = resourceMap.get("normal-fishing-rod");
  const normalRodChange = refreshDiff?.byKey.get("normal-fishing-rod");
  const normalRodDeltaFmt = normalRodChange
    ? formatSignedResourceDelta(normalRodChange.diff)
    : null;
  const goldRodBalance = resourceMap.get("gold-fishing-rod");
  const goldRodChange = refreshDiff?.byKey.get("gold-fishing-rod");
  const goldRodDeltaFmt = goldRodChange
    ? formatSignedResourceDelta(goldRodChange.diff)
    : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] px-3.5 py-2.5 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-elevated)]">
        <div className="flex items-center gap-2 text-[12px]">
          <span
            className={`h-2 w-2 rounded-full ${
              isRefreshing
                ? "animate-pulse bg-[var(--status-warn)]"
                : effectiveResources
                  ? "bg-[var(--accent-primary)]"
                  : "bg-[var(--ink-muted)]"
            }`}
          />
          <span className="font-medium text-[var(--ink-primary)]">
            {effectiveResources ? "角色资源已连接" : "角色资源未连接"}
          </span>
          {effectiveResources && (
            <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
              {new Date(effectiveResources.sampledAt).toLocaleTimeString()}
            </span>
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={isRefreshing}
          onClick={() => void handleRefreshInventory()}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
          />
          {isRefreshing ? "同步中..." : "刷新资源"}
        </Button>
      </div>

      <ResourceRefreshSummaryBar
        diff={refreshDiff}
        errorMessage={refreshError}
        expandable={true}
      />

      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}
      <ChestPointsPlannerCard roleId={role.id} resourceMap={resourceMap} hasSyncedResources={Boolean(effectiveResources)} disabled={batchStartLocked} onRefreshInventory={handleRefreshInventory} />
      <div ref={batchCardRef}>
        <ResourceBatchCard
          roleId={role.id}
          roleName={`${role.name} · ${role.server}`}
          state={batchState}
          onRefreshLatest={() => {
            const current = batchControllerRef.current?.getState().batch;
            if (current && (current.status === "running" || current.status === "stopping")) {
              void batchControllerRef.current?.pollNow();
            } else {
              void batchControllerRef.current?.loadLatest();
            }
          }}
          onConfirmStart={() => void batchControllerRef.current?.confirmStart()}
          onCancelConfirmation={() => batchControllerRef.current?.cancelConfirmation()}
          onRecoverPendingStart={() =>
            void batchControllerRef.current?.recoverPendingStart()
          }
          onDismissPendingStart={() =>
            batchControllerRef.current?.dismissPendingStart()
          }
          onStopBatch={() => void batchControllerRef.current?.stopCurrentBatch()}
          onVerifyBatch={() => void batchControllerRef.current?.verifyCurrentBatch()}
          onViewReceipts={handleViewBatchReceipts}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* 1. 宝箱助手 + 积分查询/领奖 */}
        <Panel className="flex flex-col justify-between p-4 gap-4">
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <Box className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>宝箱助手</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {boxPoint !== null && (
                  <Badge tone="ok" className="font-mono tabular-nums">
                    角色积分 {boxPoint.toLocaleString()}
                  </Badge>
                )}
                <Badge tone="accent" className="font-mono tabular-nums">
                  {syncedBoxPoints !== null
                    ? `库存约 ${(syncedBoxPoints / 3420).toFixed(2)} 轮`
                    : "未同步库存"}
                </Badge>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {CHEST_SPECS.map((spec) => {
                const qty = resourceMap.get(spec.resourceKey);
                const change = refreshDiff?.byKey.get(spec.resourceKey);
                const diffFmt = change
                  ? formatSignedResourceDelta(change.diff)
                  : null;
                return (
                  <div
                    key={spec.itemId}
                    className="rounded-[10px] bg-[var(--surface-fill)]/55 p-2 text-center space-y-0.5"
                  >
                    <div className="text-[10px] text-[var(--ink-secondary)]">
                      {spec.label.replace("宝箱", "")}
                    </div>
                    <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                      {typeof qty === "number" ? (
                        <ExactResourceNumber
                          formatted={formatResourceNumber(qty)}
                          label={spec.label}
                        />
                      ) : (
                        <span className="font-mono tabular-nums">—</span>
                      )}
                    </div>
                    {diffFmt && change && (
                      <div className="text-[11px] leading-tight">
                        <ExactResourceNumber
                          formatted={diffFmt}
                          label={`${spec.label}本次刷新变动`}
                          className={`font-semibold ${
                            change.diff < 0
                              ? "text-[var(--status-danger)]"
                              : "text-[var(--status-ok)]"
                          }`}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="选择宝箱类型"
                className={selectClass}
                value={selectedBoxType}
                onChange={(e) => setSelectedBoxType(Number(e.target.value))}
              >
                {CHEST_SPECS.map((o) => (
                  <option key={o.itemId} value={o.itemId}>
                    {o.label}
                  </option>
                ))}
              </select>
              <Input
                type="number"
                min={1}
                max={100}
                className="font-mono"
                placeholder="数量 (1–100)"
                value={openBoxCount}
                onChange={(e) => setOpenBoxCount(e.target.value)}
              />
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              按指定数量开箱（1–100），不强制凑整；由后端分批提交并核对库存。
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={batchStartLocked}
              onClick={handleRequestOpenChest}
            >
              批量开箱
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() => void handleChestPointsAction("chest.points")}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              查积分
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() => void handleChestPointsAction("chest.claim")}
            >
              <Gift className="h-3.5 w-3.5" />
              批量领积分奖
            </Button>
          </div>
        </Panel>

        {/* 2. 招募助手 + 招募周进度与自选领奖 */}
        <Panel className="flex flex-col justify-between p-4 gap-4">
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <Sparkles className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>招募助手与招募周</span>
              </div>
              <Badge tone="neutral" className="font-mono tabular-nums">
                <span>招募令：</span>
                {typeof recruitBalance === "number" ? (
                  <ExactResourceNumber
                    formatted={formatResourceNumber(recruitBalance)}
                    label="招募令"
                  />
                ) : (
                  "未同步"
                )}
                {recruitDeltaFmt && recruitChange && (
                  <ExactResourceNumber
                    formatted={recruitDeltaFmt}
                    label="招募令本次刷新变动"
                    className={`ml-1.5 font-semibold ${
                      recruitChange.diff < 0
                        ? "text-[var(--status-danger)]"
                        : "text-[var(--status-ok)]"
                    }`}
                  />
                )}
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Input
                type="number"
                min={1}
                max={100}
                className="font-mono"
                value={recruitCount}
                onChange={(e) => setRecruitCount(e.target.value)}
                placeholder="招募次数 (1–100)"
              />
              <div className="flex items-center gap-1.5">
                {[10, 30, 50, 100].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRecruitCount(String(n))}
                    className="flex-1 rounded-full bg-[var(--surface-fill)] py-2 font-mono text-[12px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill-hover)] cursor-pointer"
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              支持十连与单抽自动组合执行（例如 13 次按十连 + 单抽提交），库存不足时安全停止。
            </p>

            {recruitWeek === null ? (
              <div className="rounded-[10px] bg-[var(--surface-fill)]/55 px-3 py-2 text-[12px] text-[var(--ink-muted)]">
                当前无进行中的招募周活动。
              </div>
            ) : recruitWeek ? (
              <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-fill)]/40 p-3 space-y-2.5 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-mono font-semibold text-[var(--ink-primary)]">
                    活动 #{recruitWeek.activityId}
                  </span>
                  <div className="flex items-center gap-1.5 font-mono tabular-nums">
                    <Badge tone="neutral">
                      轮次 {recruitWeek.rounds}/{recruitWeek.maxRounds}
                    </Badge>
                    <Badge tone="neutral">
                      抽数 {recruitWeek.num}/{recruitWeek.maxNum}
                    </Badge>
                    <Badge
                      tone={recruitWeek.unclaimedRounds > 0 ? "ok" : "neutral"}
                    >
                      可领 {recruitWeek.unclaimedRounds} 轮
                    </Badge>
                  </div>
                </div>

                {recruitWeek.unclaimedRounds > 0 && (
                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-2">
                    <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
                      <span>自选奖品分配（序号从 0 起，由用户按当期活动选项确认）</span>
                      <button
                        type="button"
                        onClick={() =>
                          setRewardRows((prev) => [
                            ...prev,
                            {
                              id: Date.now(),
                              index: String(prev.length),
                              count: "1",
                            },
                          ])
                        }
                        className="inline-flex items-center gap-0.5 text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        加一项
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {rewardRows.map((row) => (
                        <div key={row.id} className="flex items-center gap-1.5">
                          <Input
                            type="number"
                            min={0}
                            max={99}
                            value={row.index}
                            onChange={(e) =>
                              setRewardRows((prev) =>
                                prev.map((r) =>
                                  r.id === row.id
                                    ? { ...r, index: e.target.value }
                                    : r
                                )
                              )
                            }
                            placeholder="选项序号 (0起)"
                            aria-label="自选奖品序号"
                            className="h-8 font-mono text-xs"
                          />
                          <Input
                            type="number"
                            min={1}
                            max={recruitWeek.unclaimedRounds}
                            value={row.count}
                            onChange={(e) =>
                              setRewardRows((prev) =>
                                prev.map((r) =>
                                  r.id === row.id
                                    ? { ...r, count: e.target.value }
                                    : r
                                )
                              )
                            }
                            placeholder="份数"
                            aria-label="自选奖品份数"
                            className="h-8 w-24 font-mono text-xs"
                          />
                          {rewardRows.length > 1 && (
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              aria-label="移除该自选项"
                              onClick={() =>
                                setRewardRows((prev) =>
                                  prev.filter((r) => r.id !== row.id)
                                )
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={batchStartLocked}
              onClick={handleRequestRecruit}
            >
              开始招募
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() => void handleQueryRecruitWeek()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              查招募周
            </Button>
            {recruitWeek && recruitWeek.unclaimedRounds > 0 && (
              <Button
                variant="secondary"
                size="sm"
                disabled={actionMutation.isPending}
                onClick={() => void handleClaimRecruitWeek()}
              >
                <Gift className="h-3.5 w-3.5" />
                领取自选奖
              </Button>
            )}
          </div>
        </Panel>

        {/* 3. 钓鱼助手 */}
        <Panel className="flex flex-col justify-between p-4 gap-4">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <Fish className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>钓鱼助手</span>
              </div>
              <Badge tone="neutral" className="flex-wrap font-mono tabular-nums">
                <span>
                  普通杆{" "}
                  {typeof normalRodBalance === "number" ? (
                    <ExactResourceNumber
                      formatted={formatResourceNumber(normalRodBalance)}
                      label="普通鱼竿"
                    />
                  ) : (
                    "—"
                  )}
                  {normalRodDeltaFmt && normalRodChange && (
                    <ExactResourceNumber
                      formatted={normalRodDeltaFmt}
                      label="普通鱼竿本次变动"
                      prefix=" "
                      className={`font-semibold ${
                        normalRodChange.diff < 0
                          ? "text-[var(--status-danger)]"
                          : "text-[var(--status-ok)]"
                      }`}
                    />
                  )}
                </span>
                <span className="mx-1">·</span>
                <span>
                  黄金杆{" "}
                  {typeof goldRodBalance === "number" ? (
                    <ExactResourceNumber
                      formatted={formatResourceNumber(goldRodBalance)}
                      label="黄金鱼竿"
                    />
                  ) : (
                    "—"
                  )}
                  {goldRodDeltaFmt && goldRodChange && (
                    <ExactResourceNumber
                      formatted={goldRodDeltaFmt}
                      label="黄金鱼竿本次变动"
                      prefix=" "
                      className={`font-semibold ${
                        goldRodChange.diff < 0
                          ? "text-[var(--status-danger)]"
                          : "text-[var(--status-ok)]"
                      }`}
                    />
                  )}
                </span>
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="选择鱼竿类型"
                className={selectClass}
                value={fishType}
                onChange={(e) => setFishType(Number(e.target.value) as 1 | 2)}
              >
                {FISH_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <Input
                type="number"
                min={1}
                max={320}
                className="font-mono"
                value={fishCount}
                onChange={(e) => setFishCount(e.target.value)}
                placeholder="钓鱼 1–100 / 月度 1–320"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              size="sm"
              disabled={batchStartLocked}
              onClick={handleRequestFish}
            >
              开始钓鱼
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={batchStartLocked}
              onClick={handleRequestMonthlyFish}
            >
              月底补齐（普通竿 · 至多{" "}
              {parseStrictIntInRange(fishCount, 1, 320) ?? "1–320"}）
            </Button>
          </div>
        </Panel>

        {/* 4. 盐罐助手（状态查询 + 重置） */}
        <Panel className="flex flex-col justify-between p-4 gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <FlaskConical className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>盐罐发条助手</span>
              </div>
              <Badge
                tone={
                  jarState
                    ? jarState.remaining === 0
                      ? "warn"
                      : "ok"
                    : "neutral"
                }
                className="font-mono tabular-nums"
              >
                {jarState
                  ? jarState.remaining === 0
                    ? "已到期"
                    : `剩 ${formatDurationSec(jarState.remaining)}`
                  : "未同步"}
              </Badge>
            </div>

            {jarState ? (
              <div className="grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-2">
                  <div className="text-[10px] text-[var(--ink-muted)]">到期时间</div>
                  <div className="font-semibold text-[var(--ink-primary)]">
                    {jarState.helperStopTime > 0
                      ? new Date(jarState.helperStopTime * 1000).toLocaleString()
                      : "已结束"}
                  </div>
                </div>
                <div className="rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-2">
                  <div className="text-[10px] text-[var(--ink-muted)]">剩余计时</div>
                  <div className="font-semibold text-[var(--accent-primary)]">
                    {formatDurationSec(jarState.remaining)}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-[12px] leading-5 text-[var(--ink-secondary)]">
                查询盐罐助手发条剩余计时，支持手动重置（重置后自动回读计时）；也可在任务设置中开启{" "}
                <code className="font-mono">living.refillJarClock</code> 到期自动续杯。
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={actionMutation.isPending}
              onClick={() => void handleJarAction("jar.status")}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              查盐罐计时
            </Button>
            <Button
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() => void handleJarAction("jar.reset")}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重置盐罐
            </Button>
            <Button variant="ghost" size="sm" asChild>
              <Link
                to={`/workspace/settings/${encodeURIComponent(role.id)}?cat=living`}
                className="no-underline"
              >
                <Settings className="h-3.5 w-3.5" />
                客厅设置
              </Link>
            </Button>
          </div>
        </Panel>
      </div>

      {/* 5. 咸王梦境单步挑战与自动通关 */}
      <Panel className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
            <Moon className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>咸王梦境助手</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Badge tone={dreamOpen ? "ok" : "neutral"}>
              {dreamOpen ? "梦境开放日" : "非梦境开放日"}
            </Badge>
            {dreamResult && (
              <Badge
                tone={
                  dreamResult.isWin === true
                    ? "ok"
                    : dreamResult.isWin === false
                      ? "danger"
                      : "accent"
                }
                className="font-mono tabular-nums"
              >
                第 {dreamResult.level ?? "?"} 层
                {dreamResult.isWin === true
                  ? " · 胜"
                  : dreamResult.isWin === false
                    ? " · 负"
                    : ""}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              min={101}
              max={599}
              value={dreamHeroId}
              onChange={(e) => setDreamHeroId(e.target.value)}
              aria-label="梦境出战武将 ID"
              placeholder="武将 ID (101–599)"
              className="w-36 font-mono text-xs"
            />
            {(() => {
              const info = getHeroInfo(dreamHeroId);
              if (!info) return null;
              return (
                <Badge tone="neutral" className="font-mono">
                  {info.name} · {info.faction}
                </Badge>
              );
            })()}
            <Button
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() => void handleDreamChallenge()}
            >
              <Swords className="h-3.5 w-3.5" />
              梦境单步挑战
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" asChild>
              <Link
                to={`/workspace/settings/${encodeURIComponent(role.id)}?cat=dungeon`}
                className="no-underline"
              >
                <Settings className="h-3.5 w-3.5" />
                梦境自动通关与商人清单
              </Link>
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={triggerRunMutation.isPending}
              onClick={() => void handleRunDailyModule()}
            >
              <Play className="h-3.5 w-3.5" />
              触发日常执行
            </Button>
          </div>
        </div>
        <p className="text-[11px] text-[var(--ink-muted)]">
          单步挑战须指定出战武将编号（101–599）；批量自动推进（单轮至多 100 次，遇商人或失败停止）可在任务设置中开启{" "}
          <code className="font-mono">dungeon.dreamAutoClear</code>。
        </p>
      </Panel>

      <div ref={opLogsSectionRef}>
        <ResourceBatchReceiptsSlot
          roleId={role.id}
          receipts={receipts}
          onClearExternalFilter={clearReceiptsFilter}
          title="本角色操作回执与奖励/消耗批次"
        />
      </div>
    </div>
  );
}
