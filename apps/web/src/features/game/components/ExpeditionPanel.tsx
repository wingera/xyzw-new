import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import {
  Flag,
  Gift,
  Map as MapIcon,
  Megaphone,
  Mountain,
  Play,
  RefreshCw,
  Square,
  Swords,
  Trophy,
} from "lucide-react";
import type { GameModuleKey } from "@xyzw/shared";
import type { RoleSummary } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { ApiClientError } from "@/lib/api-client";
import {
  fetchSaltAlliances,
  usePushStatusQuery,
  useRoleActionMutation,
  type ActionResponse,
} from "@/features/game/api";
import { CampPreviewCard } from "@/features/game/components/CampPreviewCard";
import { CampStrategyCard } from "@/features/game/components/CampStrategyCard";
import { GameOperationWorkbench } from "@/features/game/components/GameOperationWorkbench";
import {
  CampRecordsCard,
  PeachLiveCard,
  SaltGroupsCard,
} from "@/features/game/components/GameReadQueriesPanel";
import { PushLineupsCard } from "@/features/game/components/PushLineupsCard";
import { PushLogsCard } from "@/features/game/components/PushLogsCard";
import {
  useRoleSettingsQuery,
  useUpdateRoleSettingsMutation,
} from "@/features/role-settings/api";
import { extractPushLogsRunSnapshot } from "@/features/game/pushSpecial";
import { resolveDisplayedPushLevel, useSyncedPushLevel } from "@/features/game/push/pushLevelSync";
import {
  SaltMapSnapshot,
  type SaltMapData,
} from "@/features/game/components/SaltMapSnapshot";
import { WeekdayDatePicker } from "@/features/game/components/war/WeekdayDatePicker";
import {
  getMostRecentShanghaiWeekday,
  getRecentShanghaiWeekdays,
  getTodayShanghaiDate,
} from "@/features/game/reportCanvasExport";
import {
  ALLIANCE_BADGE_CLASS,
  ALLIANCE_INFERENCE_DISCLAIMER,
  ANNOUNCEMENT_SYNC_WARNING,
  createSaltAlliancesController,
  formatAllianceHint,
  formatShanghaiDateTime,
  formatWarSyncNotice,
  getShanghaiDateFromIso,
  isSelectableSaltClubId,
  type SaltAlliancesController,
  type SaltAlliancesState,
} from "@/features/game/warAnalytics";
import { useTriggerTaskRunMutation } from "@/features/task-control/api";

const CAMPAIGN_MAX_STAGE = 10000;

const ACTIVITY_AVOID_ITEMS = [
  {
    key: "login.noKickSaturdaySalt" as const,
    name: "盐场",
    schedule: "周六 19:45–21:10",
  },
  {
    key: "login.noKickSundayPeach" as const,
    name: "蟠桃",
    schedule: "周日 19:45–20:35",
  },
  {
    key: "login.noKickSundayMonthly" as const,
    name: "月赛",
    schedule: "周日 19:45–21:35",
  },
  {
    key: "login.noKickArenaWindow" as const,
    name: "竞技场",
    schedule: "每日 21:45–22:00",
  },
] as const;

type CampaignSubTab = "logs" | "settings" | "avoid";

interface ExpeditionPanelProps {
  role: RoleSummary;
}

export function ExpeditionPanel({ role }: ExpeditionPanelProps) {
  const pushQuery = usePushStatusQuery(role.id, true);
  const syncedLevel = useSyncedPushLevel(role.id);
  const settingsQuery = useRoleSettingsQuery(role.id, true);
  const updateSettingsMutation = useUpdateRoleSettingsMutation();
  const actionMutation = useRoleActionMutation(role.id);
  const triggerRunMutation = useTriggerTaskRunMutation();

  const [campaignTab, setCampaignTab] = useState<CampaignSubTab>("logs");

  const [saltDate, setSaltDate] = useState(() => getMostRecentShanghaiWeekday(6));
  const [saltIncludeAnnouncements, setSaltIncludeAnnouncements] = useState(false);
  const [peachDate, setPeachDate] = useState(() => getMostRecentShanghaiWeekday(0));
  const [peachIncludeAnnouncements, setPeachIncludeAnnouncements] = useState(false);
  const [apexRes, setApexRes] = useState<ActionResponse | null>(null);
  const [saltViewTab, setSaltViewTab] = useState<"live" | "map">("live");
  const [saltStandings, setSaltStandings] = useState<
    NonNullable<ActionResponse["standings"]> | null
  >(null);
  const [saltStandingsDate, setSaltStandingsDate] = useState<string | null>(
    null
  );
  const [selectedClubIds, setSelectedClubIds] = useState<string[]>([]);
  const [saltAlliancesState, setSaltAlliancesState] =
    useState<SaltAlliancesState>({
      roleId: role.id,
      loading: false,
      data: null,
      error: null,
      staleBoard: false,
    });
  const saltAlliancesCtrlRef = useRef<SaltAlliancesController | null>(null);
  const [saltMapState, setSaltMapState] = useState<
    | { status: "idle" }
    | { status: "unassigned" }
    | { status: "unconfigured" }
    | { status: "ready"; data: SaltMapData }
  >({ status: "idle" });
  const [notice, setNotice] = useState<{
    tone: "ok" | "info" | "warn" | "danger";
    message: string;
  } | null>(null);

  useEffect(() => {
    const ctrl = createSaltAlliancesController({
      initialRoleId: role.id,
      fetchAlliances: fetchSaltAlliances,
      onStateChange: setSaltAlliancesState,
    });
    saltAlliancesCtrlRef.current = ctrl;
    setSaltStandings(null);
    setSaltStandingsDate(null);
    setSelectedClubIds([]);
    setSaltMapState({ status: "idle" });
    setApexRes(null);
    setNotice(null);
    return () => {
      ctrl.dispose();
      if (saltAlliancesCtrlRef.current === ctrl) {
        saltAlliancesCtrlRef.current = null;
      }
    };
  }, [role.id]);

  const saltAlliancesByClubId = useMemo(() => {
    const map = new Map<
      string,
      NonNullable<SaltAlliancesState["data"]>["items"][number]
    >();
    if (saltAlliancesState.data && saltAlliancesState.roleId === role.id) {
      for (const item of saltAlliancesState.data.items) {
        map.set(item.clubId, item);
      }
    }
    return map;
  }, [saltAlliancesState.data, saltAlliancesState.roleId, role.id]);

  const toggleClubSelection = (clubId: string) => {
    saltAlliancesCtrlRef.current?.clear();
    setSelectedClubIds((prev) => {
      if (prev.includes(clubId)) {
        return prev.filter((id) => id !== clubId);
      }
      if (prev.length >= 5) return prev;
      return [...prev, clubId];
    });
  };

  const pushStatus = pushQuery.data;
  const settingsData = settingsQuery.data;
  const currentLevel = resolveDisplayedPushLevel(pushStatus, syncedLevel);
  const passedStages = currentLevel !== null ? Math.max(0, currentLevel - 1) : null;
  const stageProgressPct = passedStages !== null ? Math.min(100, (passedStages / CAMPAIGN_MAX_STAGE) * 100) : 0;
  const toggleActivityAvoid = async (
    key: (typeof ACTIVITY_AVOID_ITEMS)[number]["key"],
    next: boolean
  ) => {
    if (!settingsData) return;
    setNotice(null);
    try {
      await updateSettingsMutation.mutateAsync({
        roleId: role.id,
        payload: {
          values: { [key]: next },
          expectedUpdatedAt: settingsData.updatedAt,
        },
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError
            ? error.message
            : "保存活动避让开关失败",
      });
    }
  };
  const apexRounds = apexRes?.apex?.rounds ?? [];
  const apexTotalPicks = apexRounds.reduce((sum, r) => sum + r.picks, 0);
  const todayShanghai = getTodayShanghaiDate();
  const recentSaturdays = getRecentShanghaiWeekdays(6, 4);
  const recentSundays = getRecentShanghaiWeekdays(0, 4);

  const runAction = async (
    payload: Parameters<typeof actionMutation.mutateAsync>[0],
    onSuccessMsg: (res: ActionResponse) => string
  ) => {
    setNotice(null);
    try {
      const res = await actionMutation.mutateAsync(payload);
      if (payload.actionId === "apex") setApexRes(res);
      if (payload.actionId === "salt.live") {
        setSaltStandings(res.standings ?? []);
        setSaltStandingsDate(getShanghaiDateFromIso(res.executedAt));
        setSelectedClubIds([]);
        saltAlliancesCtrlRef.current?.clear();
        setSaltViewTab("live");
      }
      if (payload.actionId === "salt.map") {
        saltAlliancesCtrlRef.current?.clear();
        setSaltViewTab("map");
        if (res.saltMap) {
          setSaltMapState({ status: "ready", data: res.saltMap });
        } else {
          setSaltMapState({ status: "unassigned" });
        }
      }
      setNotice({ tone: "ok", message: onSuccessMsg(res) });
    } catch (error) {
      if (
        payload.actionId === "salt.live" &&
        error instanceof ApiClientError &&
        error.status === 409
      ) {
        // Clear stale standings so an older board is never mistaken for the current match
        setSaltStandings(null);
        setSaltStandingsDate(null);
        setSelectedClubIds([]);
        saltAlliancesCtrlRef.current?.clear();
        setSaltViewTab("live");
        setNotice({
          tone: "warn",
          message: `当前无进行中的盐场场次（409）：${error.message}。已清空旧榜显示，请勿将历史榜单当作本次实时结果。`,
        });
        return;
      }
      if (
        payload.actionId === "salt.map" &&
        error instanceof ApiClientError &&
        error.status === 503
      ) {
        setSaltViewTab("map");
        setSaltMapState({ status: "unconfigured" });
        setNotice({
          tone: "warn",
          message:
            "服务端尚未配置盐场战场专用主机白名单，请联系管理员将 xxz-xyzw-new.hortorgames.com 加入 GAME_WS_ALLOWED_HOSTS。",
        });
        return;
      }
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "请求游戏服失败",
      });
    }
  };

  const triggerModule = async (mod: GameModuleKey, label: string) => {
    setNotice(null);
    try {
      const run = await triggerRunMutation.mutateAsync({
        roleId: role.id,
        payload: { modules: [mod] },
      });
      setNotice({
        tone: "ok",
        message: `已提交「${label}」后台调度任务（Run ID: ${run.id.slice(0, 8)}），可前往任务调度查看日志。`,
      });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : `触发${label}失败`,
      });
    }
  };

  return (
    <div className="space-y-4">
      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {/* 1. 主线推图一体化控制台（怪兽脚本风格） */}
      <Panel className="overflow-hidden">
        {/* Top Stage Progress Header */}
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-baseline gap-1.5 text-[var(--ink-primary)]">
                <span className="text-[15px] font-semibold">第</span>
                <span className="font-mono text-[30px] font-bold leading-none tracking-tight text-[var(--accent-primary)] tabular-nums">
                  {currentLevel ?? "—"}
                </span>
                <span className="text-[15px] font-semibold">关</span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-[12px] text-[var(--ink-muted)]">
                <span>主线推图 · {pushStatus?.running ? "推进中" : "已停止"}</span>
                {pushStatus?.run?.id && (
                  <span className="font-mono tabular-nums">
                    · 批次 #{pushStatus.run.id.slice(0, 8)}
                  </span>
                )}
              </div>
            </div>

            <div className="border-l border-[var(--border-subtle)] pl-4 text-right">
              <div className="text-[11px] text-[var(--ink-muted)]">运行状态</div>
              <div className="mt-1 flex items-center justify-end gap-1.5">
                <span
                  className={`inline-block h-2 w-2 rounded-full ${
                    pushStatus?.running
                      ? "bg-[var(--accent-primary)] animate-pulse"
                      : "bg-[var(--ink-muted)]/50"
                  }`}
                />
                <span className="font-mono text-[16px] font-bold text-[var(--accent-primary)] tabular-nums">
                  {pushStatus?.running ? "运行中" : "待机"}
                </span>
              </div>
            </div>
          </div>

          {/* Stage Progress Bar */}
          <div className="space-y-1.5">
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
              <div
                className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-300"
                style={{ width: `${stageProgressPct}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[12px] tabular-nums">
              <span className="text-[var(--ink-muted)]">
                已通过 {passedStages ?? "—"} / {CAMPAIGN_MAX_STAGE} 关
              </span>
              <span className="font-mono font-semibold text-[var(--accent-primary)]">
                {passedStages !== null ? `${stageProgressPct.toFixed(2)}%` : "未同步"}
              </span>
            </div>
          </div>

          {/* 4-Column Stat Strip */}
          <div className="grid grid-cols-2 divide-x divide-[var(--border-subtle)] border-y border-[var(--border-subtle)] py-3 text-center sm:grid-cols-4">
            <div className="px-2">
              <div className="text-[11px] text-[var(--ink-muted)]">当前关卡</div>
              <div className="mt-1 font-mono text-[17px] font-bold text-[var(--accent-primary)] tabular-nums">
                {currentLevel ?? "—"}
                <span className="ml-0.5 text-[11px] font-normal text-[var(--ink-muted)]">
                  关
                </span>
              </div>
            </div>
            <div className="px-2">
              <div className="text-[11px] text-[var(--ink-muted)]">最近日志</div>
              <div className="mt-1 font-mono text-[17px] font-bold text-[var(--accent-primary)] tabular-nums">
                {pushStatus?.logs.length ?? 0}
                <span className="ml-0.5 text-[11px] font-normal text-[var(--ink-muted)]">
                  条
                </span>
              </div>
            </div>
            <div className="px-2">
              <div className="text-[11px] text-[var(--ink-muted)]">单次上限</div>
              <div className="mt-1 font-mono text-[17px] font-bold text-[var(--accent-primary)] tabular-nums">
                100
                <span className="ml-0.5 text-[11px] font-normal text-[var(--ink-muted)]">
                  关
                </span>
              </div>
            </div>
            <div className="px-2">
              <div className="text-[11px] text-[var(--ink-muted)]">批次状态</div>
              <div className="mt-1 text-[14px] font-semibold text-[var(--ink-primary)]">
                {pushStatus?.run?.status === "failed"
                  ? "异常停止"
                  : pushStatus?.running
                    ? "执行中"
                    : "就绪"}
              </div>
            </div>
          </div>

          {pushStatus?.run?.status === "failed" && (
            <Alert tone="danger" title="最近一次推图异常停止">
              {pushStatus.run.summary}
            </Alert>
          )}
        </div>

        {/* 3-Tab Underline Navigation */}
        <div
          role="tablist"
          aria-label="推图功能切换"
          className="grid grid-cols-3 border-b border-[var(--border-subtle)] px-4"
        >
          {(
            [
              { id: "logs", label: "运行日志" },
              { id: "settings", label: "推图设置" },
              { id: "avoid", label: "活动避让" },
            ] as const
          ).map((item) => {
            const active = campaignTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCampaignTab(item.id)}
                className={`relative py-2.5 text-center text-[13.5px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "font-semibold text-[var(--accent-primary)]"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute inset-x-6 bottom-0 h-[2.5px] rounded-full bg-[var(--accent-primary)]" />
                )}
              </button>
            );
          })}
        </div>

        {/* Tab Body */}
        <div className="p-4">
          {campaignTab === "logs" && (
            <PushLogsCard
              roleId={role.id}
              roleName={role.name}
              runSnapshot={extractPushLogsRunSnapshot(role.id, pushStatus)}
            />
          )}

          {campaignTab === "settings" && (
            <PushLineupsCard
              roleId={role.id}
              roleName={role.name}
              pushRunning={Boolean(pushStatus?.running)}
            />
          )}

          {campaignTab === "avoid" && (
            <div>
              <h3 className="m-0 border-b border-[var(--border-subtle)] pb-[12px] text-[15px] font-semibold text-[var(--ink-primary)] dark:border-[var(--border-subtle)] dark:text-[var(--ink-primary)]">
                活动时段不上号
              </h3>
              <div className="divide-y divide-[var(--border-subtle)] dark:divide-[var(--border-subtle)]">
                {ACTIVITY_AVOID_ITEMS.map((item) => (
                  <div
                    key={item.key}
                    className="flex min-h-[58px] items-center justify-between gap-3"
                  >
                    <div>
                      <div className="text-[14px] text-[var(--ink-primary)] dark:text-[var(--ink-primary)]">
                        {item.name}
                      </div>
                      <div className="mt-[3px] text-[11px] text-[var(--ink-muted)]">
                        {item.schedule}
                      </div>
                    </div>
                    <Switch
                      checked={Boolean(settingsData?.values[item.key])}
                      disabled={
                        settingsQuery.isPending ||
                        updateSettingsMutation.isPending ||
                        !settingsData
                      }
                      onCheckedChange={(checked) =>
                        void toggleActivityAvoid(item.key, checked)
                      }
                      label={`活动避让：${item.name}`}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Sticky-style Bottom Action Bar */}
        <div className="grid grid-cols-3 gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5 sm:px-5">
          <Button
            size="lg"
            variant="secondary"
            disabled={actionMutation.isPending}
            onClick={() =>
              void runAction(
                { actionId: "level" },
                (res) => `已同步主线关卡：第 ${res.level ?? "未知"} 关。`
              )
            }
          >
            <RefreshCw className="h-4 w-4" />
            刷新
          </Button>
          {pushStatus?.running ? (
            <Button
              size="lg"
              variant="dangerSolid"
              className="col-span-2"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction(
                  { actionId: "push.stop" },
                  () =>
                    "已下发停止推图指令；任务停止后请手动核对当前卡槽，不承诺已自动恢复。"
                )
              }
            >
              <Square className="h-4 w-4" />
              关闭推图
            </Button>
          ) : (
            <Button
              size="lg"
              variant="primary"
              className="col-span-2"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction(
                  { actionId: "push.start" },
                  () => "后台推图任务已启动（单次最多推进 100 关）。"
                )
              }
            >
              <Play className="h-4 w-4" />
              开启推图
            </Button>
          )}
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* 2. 逐鹿盐山进度 */}
        <Panel className="flex flex-col justify-between p-4 gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <Mountain className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>逐鹿盐山进度</span>
              </div>
              <Badge tone={apexRounds.length > 0 ? "accent" : "neutral"}>
                {apexRes?.apex
                  ? `${apexRounds.length} 阶段 · ${apexTotalPicks} 队`
                  : "点击查询"}
              </Badge>
            </div>

            {apexRes?.apex ? (
              apexRounds.length === 0 ? (
                <div className="rounded-[10px] bg-[var(--surface-fill)]/55 p-3 text-[12px] text-[var(--ink-muted)]">
                  当前赛季暂无已选队伍记录。
                </div>
              ) : (
                <div className="max-h-36 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] text-[12px]">
                  {apexRounds.map((r) => (
                    <div
                      key={r.scheduleId}
                      className="flex items-center justify-between px-3 py-2"
                    >
                      <span className="font-mono font-medium text-[var(--ink-primary)]">
                        阶段 #{r.scheduleId}
                      </span>
                      <Badge tone="accent" className="font-mono tabular-nums">
                        已选 {r.picks} 支
                      </Badge>
                    </div>
                  ))}
                </div>
              )
            ) : (
              <p className="text-[12px] leading-5 text-[var(--ink-secondary)]">
                查询当前赛季各阶段已选队伍数量；自动竞猜与助威由「逐鹿盐山」调度模块执行（仅第一季淘汰赛日程）。
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction({ actionId: "apex" }, (res) => {
                  const list = res.apex?.rounds ?? [];
                  const picks = list.reduce((sum, r) => sum + r.picks, 0);
                  return `已查询逐鹿盐山：${list.length} 个阶段，累计已选 ${picks} 支队伍。`;
                })
              }
            >
              <RefreshCw className="h-3.5 w-3.5" />
              查询盐山进度
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={triggerRunMutation.isPending}
              onClick={() => void triggerModule("apex-challenge", "逐鹿盐山")}
            >
              <Play className="h-3.5 w-3.5" />
              运行盐山模块
            </Button>
          </div>
        </Panel>

        {/* 3. 盐场战报同步与实时入口 */}
        <Panel className="flex flex-col justify-between p-4 gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <Swords className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>盐场军团战</span>
              </div>
              <Badge tone="accent">支持实时积分与地图快照</Badge>
            </div>
            <p className="text-[12px] leading-5 text-[var(--ink-secondary)]">
              按上海日期同步盐场结构化战报（留空默认最近周六，两队可匹配时自动补齐对手成员）；也可在下方按需查询当日实时积分与战场地图快照。
            </p>
            <Input
              type="date"
              max={todayShanghai}
              value={saltDate}
              onChange={(e) => setSaltDate(e.target.value)}
              aria-label="选择盐场日期"
              className="font-mono text-xs"
            />
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              <span className="text-[var(--ink-muted)]">最近周六：</span>
              {recentSaturdays.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setSaltDate(d)}
                  className={`cursor-pointer rounded-full px-2 py-0.5 font-mono transition-colors ${
                    saltDate === d
                      ? "bg-[var(--accent-primary)] text-white"
                      : "bg-[var(--surface-fill)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {d.slice(5)}
                </button>
              ))}
            </div>
            <div className="space-y-1 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  aria-label="盐场同步时查询俱乐部公告"
                  checked={saltIncludeAnnouncements}
                  onChange={(e) =>
                    setSaltIncludeAnnouncements(e.target.checked)
                  }
                  className="h-3.5 w-3.5 rounded accent-[var(--accent-primary)]"
                />
                <span>同步时查询俱乐部公告（可能顶号）</span>
              </label>
              <p className="text-[10px] leading-4 text-[var(--ink-muted)]">
                {ANNOUNCEMENT_SYNC_WARNING}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction(
                  {
                    actionId: "salt",
                    date: saltDate.trim() || undefined,
                    ...(saltIncludeAnnouncements
                      ? { includeAnnouncements: true }
                      : {}),
                  },
                  (res) =>
                    formatWarSyncNotice({
                      label: "盐场战报",
                      count: res.count ?? 0,
                      includeAnnouncements: saltIncludeAnnouncements,
                    })
                )
              }
            >
              <RefreshCw className="h-3.5 w-3.5" />
              同步盐场战报
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={triggerRunMutation.isPending}
              onClick={() => void triggerModule("legion-war", "实时盐场")}
            >
              运行盐场模块
            </Button>
          </div>
        </Panel>

        {/* 4. 蟠桃园 & 营地挑战 */}
        <Panel className="flex flex-col justify-between p-4 gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--ink-primary)]">
                <Gift className="h-4 w-4 text-[var(--accent-primary)]" />
                <span>蟠桃园与营地挑战</span>
              </div>
              <Badge tone="neutral">支持双方成员明细</Badge>
            </div>
            <p className="text-[12px] leading-5 text-[var(--ink-secondary)]">
              同步蟠桃园双方成员战报（留空默认最近周日）或同步/执行营地自动挑战与领奖。
            </p>
            <WeekdayDatePicker
              weekday={0}
              maxDate={todayShanghai}
              value={peachDate}
              onChange={setPeachDate}
              ariaLabel="选择蟠桃周日日期"
            />
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              <span className="text-[var(--ink-muted)]">最近周日：</span>
              {recentSundays.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setPeachDate(d)}
                  className={`cursor-pointer rounded-full px-2 py-0.5 font-mono transition-colors ${
                    peachDate === d
                      ? "bg-[var(--accent-primary)] text-white"
                      : "bg-[var(--surface-fill)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {d.slice(5)}
                </button>
              ))}
            </div>
            <div className="space-y-1 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  aria-label="蟠桃同步时查询俱乐部公告"
                  checked={peachIncludeAnnouncements}
                  onChange={(e) =>
                    setPeachIncludeAnnouncements(e.target.checked)
                  }
                  className="h-3.5 w-3.5 rounded accent-[var(--accent-primary)]"
                />
                <span>同步时查询俱乐部公告（可能顶号）</span>
              </label>
              <p className="text-[10px] leading-4 text-[var(--ink-muted)]">
                {ANNOUNCEMENT_SYNC_WARNING}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction(
                  {
                    actionId: "peach",
                    date: peachDate.trim() || undefined,
                    ...(peachIncludeAnnouncements
                      ? { includeAnnouncements: true }
                      : {}),
                  },
                  (res) =>
                    formatWarSyncNotice({
                      label: "蟠桃战报",
                      count: res.count ?? 0,
                      includeAnnouncements: peachIncludeAnnouncements,
                    })
                )
              }
            >
              <RefreshCw className="h-3.5 w-3.5" />
              同步蟠桃战报
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction(
                  { actionId: "camp" },
                  (res) => `营地战报同步完成（${res.count ?? 0} 条）。`
                )
              }
            >
              <Flag className="h-3.5 w-3.5" />
              同步营地战报
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={triggerRunMutation.isPending}
              onClick={() => void triggerModule("camp-challenge", "营地挑战")}
            >
              执行营地挑战
            </Button>
            <Button variant="ghost" size="sm" asChild>
              <Link
                to={`/workspace/settings/${encodeURIComponent(role.id)}?cat=club`}
                className="no-underline"
              >
                配置营地开关
              </Link>
            </Button>
          </div>
        </Panel>
      </div>

      {/* 4.5 营地挑战只读预览（A3）与独立选敌策略（B1） */}
      <CampStrategyCard roleId={role.id} roleName={role.name} />
      <CampPreviewCard roleId={role.id} roleName={role.name} />

      {/* 4.6 科技与营地手动操作（3 项） */}
      <GameOperationWorkbench
        role={role}
        allowedGroups={["research_camp"]}
        defaultKind="research.upgrade"
        title="俱乐部科技研究/重置与篝火奖池替换"
      />

      {/* 4.7 只读查询：营地记录、盐场分组、蟠桃实时 */}
      <CampRecordsCard roleId={role.id} />
      <SaltGroupsCard roleId={role.id} />
      <PeachLiveCard roleId={role.id} />

      {/* 5. 实时盐场积分排名与地图快照（P3） */}
      <Panel className="overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[var(--border-subtle)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--ink-primary)]">
            <MapIcon className="h-4 w-4 text-[var(--accent-primary)]" />
            <span>实时盐场态势（当日积分 & 战场地图快照）</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Tabs<"live" | "map">
              value={saltViewTab}
              onValueChange={(nextTab) => {
                setSaltViewTab(nextTab);
                saltAlliancesCtrlRef.current?.clear();
              }}
              items={[
                {
                  value: "live",
                  label: "当日实时积分",
                  count: saltStandings?.length,
                },
                {
                  value: "map",
                  label: "战场地图快照",
                  count:
                    saltMapState.status === "ready"
                      ? saltMapState.data.buildings.length
                      : undefined,
                },
              ]}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction({ actionId: "salt.live" }, (res) =>
                  (res.standings?.length ?? 0) > 0
                    ? `已刷新当日盐场实时积分（共 ${res.standings?.length ?? 0} 个军团）。`
                    : "当日暂无进行中的盐场积分排行。"
                )
              }
            >
              <Trophy className="h-3.5 w-3.5" />
              查实时积分
            </Button>
            <Button
              size="sm"
              disabled={actionMutation.isPending}
              onClick={() =>
                void runAction({ actionId: "salt.map" }, (res) =>
                  res.saltMap
                    ? `已拉取盐场地图快照（${res.saltMap.clubs.length} 军团 · ${res.saltMap.buildings.length} 座建筑）。`
                    : "当前未分配盐场战场，返回空快照。"
                )
              }
            >
              <MapIcon className="h-3.5 w-3.5" />
              拉取地图快照
            </Button>
          </div>
        </div>

        <div className="p-4">
          {saltViewTab === "live" ? (
            saltStandings === null ? (
              <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
                点击右上角「查实时积分」按上海当日查询实时军团积分排名（降序）。
              </div>
            ) : saltStandings.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--ink-secondary)]">
                当前无盐场战场或尚未产生当日积分排名。
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2 text-[12px]">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Megaphone className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                      <span className="font-medium text-[var(--ink-primary)]">
                        按需查询所选俱乐部公告（每次 1–5 个，仅当前查看，不写历史）
                      </span>
                      <Badge tone="neutral" className="font-mono tabular-nums">
                        已选 {selectedClubIds.length} / 5
                      </Badge>
                    </div>
                    <p className="text-[11px] text-[var(--ink-muted)]">
                      点击按钮才连接游戏服查询公告（可能顶号）；仅支持含有效俱乐部 ID 的条目。{ALLIANCE_INFERENCE_DISCLAIMER}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {selectedClubIds.length > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={saltAlliancesState.loading}
                        onClick={() => {
                          setSelectedClubIds([]);
                          saltAlliancesCtrlRef.current?.clear();
                        }}
                      >
                        清空勾选
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        selectedClubIds.length === 0 ||
                        saltAlliancesState.loading ||
                        actionMutation.isPending
                      }
                      onClick={() =>
                        void saltAlliancesCtrlRef.current?.query(
                          selectedClubIds,
                          {
                            expectedDate: saltStandingsDate ?? undefined,
                          }
                        )
                      }
                    >
                      <Megaphone className="h-3.5 w-3.5" />
                      {saltAlliancesState.loading
                        ? "查询公告中..."
                        : "查询所选公告"}
                    </Button>
                  </div>
                </div>

                {saltAlliancesState.error && (
                  <Alert tone="danger">
                    <div className="space-y-2">
                      <p>{saltAlliancesState.error}</p>
                      {saltAlliancesState.staleBoard && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={actionMutation.isPending}
                          onClick={() =>
                            void runAction({ actionId: "salt.live" }, (res) =>
                              (res.standings?.length ?? 0) > 0
                                ? `已刷新当日盐场实时积分（共 ${res.standings?.length ?? 0} 个军团），请重新勾选查询公告。`
                                : "当日暂无进行中的盐场积分排行。"
                            )
                          }
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          刷新实时积分榜
                        </Button>
                      )}
                    </div>
                  </Alert>
                )}

                {saltAlliancesState.data && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-fill)]/35 px-3 py-2 text-[11px]">
                    <span className="font-mono text-[var(--ink-secondary)] tabular-nums">
                      公告查询时间：
                      {formatShanghaiDateTime(saltAlliancesState.data.checkedAt)}{" "}
                      · 榜单日期 {saltAlliancesState.data.date} · 已核实{" "}
                      {saltAlliancesState.data.items.length} 个俱乐部
                    </span>
                    <button
                      type="button"
                      onClick={() => saltAlliancesCtrlRef.current?.clear()}
                      className="text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                    >
                      清除公告结果
                    </button>
                  </div>
                )}

                <div className="divide-y divide-[var(--border-subtle)] rounded-[12px] border border-[var(--border-subtle)] text-[13px]">
                  {saltStandings.map((row, idx) => {
                    const validClubId = isSelectableSaltClubId(row.clubId)
                      ? row.clubId
                      : null;
                    const checked =
                      validClubId !== null &&
                      selectedClubIds.includes(validClubId);
                    const disableCheck =
                      !checked && selectedClubIds.length >= 5;
                    const announced = validClubId
                      ? saltAlliancesByClubId.get(validClubId)
                      : undefined;
                    const allianceMeta = announced
                      ? formatAllianceHint(announced.alliance)
                      : null;

                    return (
                      <div
                        key={`${row.clubId ?? row.name}-${row.serverId ?? idx}`}
                        className="space-y-1.5 px-4 py-2.5"
                      >
                        <div className="flex min-w-0 items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-start gap-2.5">
                            {validClubId ? (
                              <input
                                type="checkbox"
                                aria-label={`选择查询 ${row.name} 公告`}
                                checked={checked}
                                disabled={
                                  disableCheck || saltAlliancesState.loading
                                }
                                onChange={() =>
                                  toggleClubSelection(validClubId)
                                }
                                className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer rounded accent-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                              />
                            ) : (
                              <span
                                className="mt-1 inline-block h-3.5 w-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            )}
                            <Badge
                              tone={idx < 3 ? "accent" : "neutral"}
                              className="shrink-0 font-mono tabular-nums"
                            >
                              #{idx + 1}
                            </Badge>
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="min-w-0 truncate font-medium text-[var(--ink-primary)]">
                                  {row.name}
                                </span>
                                {allianceMeta && (
                                  <Badge
                                    tone={allianceMeta.tone}
                                    className={ALLIANCE_BADGE_CLASS}
                                  >
                                    {allianceMeta.label}
                                  </Badge>
                                )}
                              </div>
                              <div className="font-mono text-[11px] text-[var(--ink-muted)]">
                                {row.serverId ? `区服 ${row.serverId}` : "跨服军团"}
                                {row.level !== undefined
                                  ? ` · Lv.${row.level}`
                                  : ""}
                                {validClubId
                                  ? ` · 团 ID ${validClubId}`
                                  : " · 缺少俱乐部 ID（不可查公告）"}
                              </div>
                            </div>
                          </div>
                          <span className="shrink-0 font-mono text-[13px] font-semibold text-[var(--accent-primary)] tabular-nums">
                            {row.score.toLocaleString()} 分
                          </span>
                        </div>
                        {announced && (
                          <div className="ml-6 rounded-[8px] bg-[var(--surface-fill)]/55 px-2.5 py-1.5 text-[11px] text-[var(--ink-secondary)]">
                            <span className="text-[var(--ink-muted)]">
                              当前公告：
                            </span>
                            <span className="whitespace-pre-wrap break-words text-[var(--ink-primary)]">
                              {announced.announcement || "无公告文本"}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          ) : saltMapState.status === "idle" ? (
            <div className="py-6 text-center text-xs text-[var(--ink-muted)]">
              点击右上角「拉取地图快照」按需连接盐场战场服务，获取当前建筑坐标、归属与军团聚合统计。
            </div>
          ) : saltMapState.status === "unconfigured" ? (
            <Alert tone="warn" title="战场主机白名单未配置（HTTP 503）">
              服务端尚未将盐场战场专用主机{" "}
              <code className="font-mono">xxz-xyzw-new.hortorgames.com</code>{" "}
              加入 <code className="font-mono">GAME_WS_ALLOWED_HOSTS</code>
              ，请联系管理员完成环境变量配置后重试。
            </Alert>
          ) : saltMapState.status === "unassigned" ? (
            <div className="py-6 text-center text-xs text-[var(--ink-secondary)]">
              当前角色所在军团未分配盐场战场（非开战时段或未报名匹配）。
            </div>
          ) : (
            <SaltMapSnapshot saltMap={saltMapState.data} />
          )}
        </div>
      </Panel>
    </div>
  );
}
