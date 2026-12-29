import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ARENA_FIGHT_COUNT_PRESETS,
  ArenaPreferencesSchema,
  buildArenaBatchAction,
  type ArenaManualLineupEntry,
  type ArenaOverview,
  type ArenaPreferencesPayload,
  type ArenaRankItem,
  type ArenaRecordItem,
  type RoleSummary,
} from "@xyzw/contracts";
import { ApiClientError } from "@/lib/api-client";
import { useAutoFetch } from "@/lib/useAutoFetch";
import { useResourceBatchController } from "@/features/game/components/ResourceBatchCard";
import { arenaBatchStatus, stopArenaBatch } from "./arenaBatchStatus";
import { useArenaCooldown } from "./useArenaCooldown";
import { useRoleResourceRefresh } from "@/features/game/useRoleResourceRefresh";
import { parseQuickStrictInt } from "@/features/tokens/components/quick-actions/quickActionShared";
import type { ManualTargetOption } from "@/features/tokens/components/quick-actions/arena/ArenaPreferencesSection";
import {
  loadArenaPreferences,
  loadArenaRecords,
  refreshArenaOverview,
  saveArenaPreferences,
  syncArenaRecords,
  type ArenaApiMode,
} from "./api";
import {
  ARENA_OPEN_WINDOW_LABEL,
  buildArenaBattleRunResultView,
  buildArenaRecordOpponentRateViews,
  buildArenaRecordWinRateSummary,
  buildArenaTargetListView,
  buildManualLineupLookup,
  computeTodayArenaScoreDelta,
  createDefaultArenaPreferences,
  isShanghaiArenaOpen,
  type ArenaBattleLogItem,
  type ArenaLatestRunTracker,
} from "./arenaLogic";
import { exportArenaRecordsPng } from "./arenaRecordsExport";

export type ArenaNotice = {
  tone: "ok" | "info" | "warn" | "danger";
  message: string;
} | null;

export function useArenaQuickController(role: RoleSummary) {
  const [apiMode, setApiMode] = useState<ArenaApiMode>("compat");
  const [preferences, setPreferences] = useState<ArenaPreferencesPayload>(() =>
    createDefaultArenaPreferences()
  );
  const [prefsUpdatedAt, setPrefsUpdatedAt] = useState<string | null>(null);
  const [prefsLoadedRoleId, setPrefsLoadedRoleId] = useState<string | null>(null);
  const [overview, setOverview] = useState<ArenaOverview | null>(null);
  const [records, setRecords] = useState<ArenaRecordItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [recordSyncing, setRecordSyncing] = useState(false);
  const [customCountMode, setCustomCountMode] = useState(false);
  const [customCountInput, setCustomCountInput] = useState("3");
  const [battleLogs, setBattleLogs] = useState<ArenaBattleLogItem[]>([]);
  const [latestRun, setLatestRun] = useState<ArenaLatestRunTracker>({
    startedAt: 0,
    endedAt: 0,
    plannedCount: 0,
    previousRecordIds: [],
  });
  const [notice, setNotice] = useState<ArenaNotice>(null);

  const [classificationOpen, setClassificationOpen] = useState(false);
  const [manualTargetKey, setManualTargetKey] = useState("");
  const [manualRoleId, setManualRoleId] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualLineup, setManualLineup] = useState("吕赵");

  const batchCardRef = useRef<HTMLDivElement | null>(null);
  const { cooldown, settingsReady, refreshCooldown } = useArenaCooldown(role.id);
  const { effectiveResources, isRefreshing: resourceRefreshing } =
    useRoleResourceRefresh({ role });

  const pushLog = useCallback((text: string) => {
    setBattleLogs((prev) =>
      [
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          time: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
          text,
        },
        ...prev,
      ].slice(0, 80)
    );
  }, []);

  const {
    viewState: batchState,
    controllerRef: batchControllerRef,
    receipts,
    bindReceipts,
    clearReceiptsFilter,
  } = useResourceBatchController({
    roleId: role.id,
    onBatchStarted: (batch) => {
      if (batch.action.actionId !== "arena") return;
      pushLog(`已启动竞技场批次（${batch.batchId.slice(0, 8)}），开始逐场挑战…`);
    },
    onBatchTerminal: (batch) => {
      if (batch.action.actionId !== "arena") return;
      setLatestRun((prev) =>
        prev.startedAt > 0 && prev.endedAt === 0
          ? { ...prev, endedAt: Date.now() }
          : prev
      );
      const line = batch.lines[0];
      const completed = line?.completed ?? 0;
      const remaining = line?.remaining ?? 0;
      const unconfirmed = line?.unconfirmed ?? 0;
      pushLog(`本轮结束，已确认 ${completed} 场，待核对 ${unconfirmed} 场，未发送 ${remaining} 场。`);
      // A records sync opens a new game session. Never reconnect after a
      // kick, uncertain response or manual stop.
      if (batch.status !== "completed" || cooldown) {
        if (batch.status === "failed") void refreshCooldown();
        return;
      }
      setRecordSyncing(true);
      void syncArenaRecords(role.id)
        .then((res) => {
          setRecords(res.items);
          setApiMode((curr) => (res.mode === "native" ? "native" : curr));
        })
        .catch(() => {})
        .finally(() => setRecordSyncing(false));
    },
  });

  const batchStatus = arenaBatchStatus(batchState, role.id);
  const batchRunning = batchStatus.running;
  const batchStartLocked = batchStatus.locked || !!cooldown || recordSyncing;
  const handleStopBattles = () => {
    const controller = batchControllerRef.current;
    if (!controller) return;
    setNotice(null);
    void stopArenaBatch(controller, role.id).then(() => {
      if (controller !== batchControllerRef.current) return;
      const next = controller.getState();
      if (!next.error && next.batch?.status === "running" && !next.stopping && !next.loading)
        setNotice({ tone: "warn", message: "尚未确认停止，请核对本轮进度后再次点击停止。" });
    });
  };
  useEffect(() => {
    if (batchState.errorStatus === 409) void refreshCooldown();
  }, [batchState.errorStatus, refreshCooldown]);

  useEffect(() => {
    let active = true;
    setPrefsLoadedRoleId(null);
    void Promise.all([
      loadArenaPreferences(role.id),
      loadArenaRecords(role.id).catch(() => null),
    ])
      .then(([prefsRes, recRes]) => {
        if (!active) return;
        setPreferences({
          formationId: prefsRes.preferences.formationId,
          fightCount: prefsRes.preferences.fightCount,
          preferredWinRate: prefsRes.preferences.preferredWinRate,
          skipLineups: prefsRes.preferences.skipLineups,
          avoidRoleIds: prefsRes.preferences.avoidRoleIds,
          avoidHeroIds: prefsRes.preferences.avoidHeroIds,
          manualLineups: prefsRes.preferences.manualLineups,
        });
        setPrefsUpdatedAt(prefsRes.preferences.updatedAt);
        setCustomCountInput(String(prefsRes.preferences.fightCount));
        setCustomCountMode(
          !(ARENA_FIGHT_COUNT_PRESETS as readonly number[]).includes(
            prefsRes.preferences.fightCount
          )
        );
        if (prefsRes.mode === "native") setApiMode("native");
        if (recRes) {
          setRecords(recRes.items);
          if (recRes.mode === "native") setApiMode("native");
        }
      })
      .finally(() => {
        if (active) setPrefsLoadedRoleId(role.id);
      });
    return () => {
      active = false;
    };
  }, [role.id]);

  const persistPreferences = useCallback(
    async (next: ArenaPreferencesPayload) => {
      setPreferences(next);
      try {
        const res = await saveArenaPreferences(role.id, next, prefsUpdatedAt);
        setPrefsUpdatedAt(res.preferences.updatedAt);
        if (res.mode === "native") setApiMode("native");
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 409) {
          const detailParsed = ArenaPreferencesSchema.safeParse(
            Array.isArray(error.details) ? error.details[0] : undefined
          );
          if (detailParsed.success) {
            const latest = detailParsed.data;
            setPreferences({
              formationId: latest.formationId,
              fightCount: latest.fightCount,
              preferredWinRate: latest.preferredWinRate,
              skipLineups: latest.skipLineups,
              avoidRoleIds: latest.avoidRoleIds,
              avoidHeroIds: latest.avoidHeroIds,
              manualLineups: latest.manualLineups,
            });
            setPrefsUpdatedAt(latest.updatedAt);
            setCustomCountInput(String(latest.fightCount));
            setCustomCountMode(
              !(ARENA_FIGHT_COUNT_PRESETS as readonly number[]).includes(
                latest.fightCount
              )
            );
            setNotice({
              tone: "warn",
              message:
                "偏好已在其他窗口更新，已自动同步最新配置，请核对后再操作。",
            });
            return;
          }
          const refreshed = await loadArenaPreferences(role.id).catch(
            () => null
          );
          if (refreshed) {
            setPreferences({
              formationId: refreshed.preferences.formationId,
              fightCount: refreshed.preferences.fightCount,
              preferredWinRate: refreshed.preferences.preferredWinRate,
              skipLineups: refreshed.preferences.skipLineups,
              avoidRoleIds: refreshed.preferences.avoidRoleIds,
              avoidHeroIds: refreshed.preferences.avoidHeroIds,
              manualLineups: refreshed.preferences.manualLineups,
            });
            setPrefsUpdatedAt(refreshed.preferences.updatedAt);
            setCustomCountInput(String(refreshed.preferences.fightCount));
            setCustomCountMode(
              !(ARENA_FIGHT_COUNT_PRESETS as readonly number[]).includes(
                refreshed.preferences.fightCount
              )
            );
            setNotice({
              tone: "warn",
              message:
                "偏好已在其他窗口更新，已自动重新拉取最新配置，请核对后再操作。",
            });
            return;
          }
        }
        setNotice({
          tone: "danger",
          message:
            error instanceof ApiClientError
              ? error.message
              : "保存竞技场偏好失败，已保留本地设置。",
        });
      }
    },
    [prefsUpdatedAt, role.id]
  );

  const handleUpdatePreferences = useCallback(
    (patch: Partial<ArenaPreferencesPayload>) => {
      void persistPreferences({ ...preferences, ...patch });
    },
    [persistPreferences, preferences]
  );

  const knownTicketCount = useMemo(() => {
    const item = effectiveResources?.items.find(
      (entry) => entry.key === "arena-ticket"
    );
    return typeof item?.value === "number" ? item.value : null;
  }, [effectiveResources]);

  const effectiveTicketCount = overview?.self.tickets ?? knownTicketCount;
  const activityOpen = overview?.activityOpen ?? isShanghaiArenaOpen();

  const manualLookup = useMemo(
    () => buildManualLineupLookup(preferences.manualLineups),
    [preferences.manualLineups]
  );

  const todayScoreDelta = useMemo(() => {
    if (typeof overview?.self.todayScoreDelta === "number") {
      return overview.self.todayScoreDelta;
    }
    return computeTodayArenaScoreDelta(records);
  }, [overview?.self.todayScoreDelta, records]);

  const winRateSummary = useMemo(
    () => buildArenaRecordWinRateSummary(records),
    [records]
  );

  const opponentWinRates = useMemo(
    () => buildArenaRecordOpponentRateViews(records, 8),
    [records]
  );

  const targetListView = useMemo(() => {
    const source =
      overview && overview.candidates.length > 0
        ? overview.candidates
        : (overview?.rankList ?? []);
    return buildArenaTargetListView({
      sourceTargets: source,
      myRoleId: overview?.self.gameRoleId ?? role.gameRoleId ?? null,
      skipLineups: preferences.skipLineups,
      manualLookup,
      preferredWinRate: preferences.preferredWinRate,
      records,
    });
  }, [
    manualLookup,
    overview,
    preferences.preferredWinRate,
    preferences.skipLineups,
    records,
    role.gameRoleId,
  ]);

  const latestRunView = useMemo(
    () => buildArenaBattleRunResultView(records, latestRun),
    [latestRun, records]
  );

  const manualTargetOptions = useMemo<ManualTargetOption[]>(() => {
    const seen = new Set<string>();
    const options: ManualTargetOption[] = [];
    for (const row of overview?.rankList ?? []) {
      if (!row.roleId || seen.has(row.roleId)) continue;
      seen.add(row.roleId);
      const displayName = row.name ?? `ID ${row.roleId}`;
      options.push({
        value: row.roleId,
        label: `${displayName} (${row.roleId})`,
        roleId: row.roleId,
        name: displayName,
      });
    }
    for (const rec of records) {
      const cleanName = (rec.opponentName ?? "").trim();
      if (!cleanName) continue;
      const value = rec.opponentRoleId || `name:${cleanName}`;
      if (seen.has(value)) continue;
      seen.add(value);
      options.push({
        value,
        label: rec.opponentRoleId
          ? `${cleanName} (${rec.opponentRoleId})`
          : `${cleanName}（战报来源）`,
        roleId: rec.opponentRoleId ?? "",
        name: cleanName,
      });
    }
    return options.slice(0, 200);
  }, [overview?.rankList, records]);

  const handleManualTargetChange = (value: string) => {
    setManualTargetKey(value);
    const matched = manualTargetOptions.find((opt) => opt.value === value);
    if (!matched) return;
    setManualRoleId(matched.roleId);
    setManualName(matched.name);
  };

  const handleQuickClassify = (item: ArenaRankItem) => {
    setManualTargetKey(item.roleId);
    setManualRoleId(item.roleId);
    setManualName(item.name ?? "");
    setManualLineup(
      manualLookup.get(item.roleId) ?? item.lineupType ?? "吕赵"
    );
    setClassificationOpen(true);
    setNotice({
      tone: "info",
      message: `已选中「${item.name ?? item.roleId}」，请在上方选择流派并点击保存。`,
    });
  };

  const handleSaveManualLineup = () => {
    const rid = manualRoleId.trim();
    const cleanName = manualName.trim();
    const lineup = manualLineup.trim();
    if (!rid && !cleanName) {
      setNotice({ tone: "warn", message: "请填写对手角色 ID 或昵称后再保存。" });
      return;
    }
    if (rid && !/^[1-9]\d{0,31}$/.test(rid)) {
      setNotice({ tone: "danger", message: "对手角色 ID 必须为正整数。" });
      return;
    }
    if (!lineup || lineup.length > 48) {
      setNotice({ tone: "danger", message: "请选择有效的流派名称（1–48 字）。" });
      return;
    }
    const key = rid || `name:${cleanName}`;
    const entry: ArenaManualLineupEntry = {
      key,
      roleId: rid || null,
      name: cleanName || null,
      lineupType: lineup,
      updatedAt: new Date().toISOString(),
    };
    const nextList = [
      entry,
      ...preferences.manualLineups.filter((item) => item.key !== key),
    ].slice(0, 200);
    handleUpdatePreferences({ manualLineups: nextList });
    setNotice({
      tone: "ok",
      message: `已将 ${cleanName || rid} 归类为「${lineup}」。`,
    });
    pushLog(`保存对手流派分类：${cleanName || rid} → ${lineup}`);
  };

  const handleRemoveManualLineup = (key: string) => {
    handleUpdatePreferences({
      manualLineups: preferences.manualLineups.filter((item) => item.key !== key),
    });
    pushLog(`移除对手流派分类：${key}`);
  };

  const handleRefreshOverview = async (silentSuccess = false) => {
    setNotice(null);
    setLoading(true);
    try {
      const res = await refreshArenaOverview({
        roleId: role.id,
        currentRecords: records,
        selfGameRoleId: role.gameRoleId ?? null,
        knownTicketCount,
      });
      setOverview(res.overview);
      setApiMode(res.mode);
      if (res.records) setRecords(res.records);
      if (res.overview.self.activeTeamId && preferences.formationId === null) {
        handleUpdatePreferences({ formationId: res.overview.self.activeTeamId });
      }
      pushLog(
        `刷新竞技场数据完成（榜单 ${res.overview.rankList.length} 名，模式：${
          res.mode === "native" ? "完整竞技场" : "兼容模式"
        }）。`
      );
      if (!silentSuccess) {
        setNotice({
          tone: res.mode === "native" ? "ok" : "info",
          message:
            res.mode === "native"
              ? `已同步竞技场数据（榜单 ${res.overview.rankList.length} 名）。`
              : `已按兼容模式同步榜单（${res.overview.rankList.length} 名）与历史战报；完整分区榜与阵容识别待后端接入。`,
        });
      }
    } catch (error) {
      const msg =
        error instanceof ApiClientError ? error.message : "刷新竞技场数据失败";
      setNotice({ tone: "danger", message: msg });
      pushLog(`刷新竞技场数据失败：${msg}`);
    } finally {
      setLoading(false);
    }
  };

  useAutoFetch(
    prefsLoadedRoleId === role.id && settingsReady && !batchState.loading ? role.id : null,
    () => {
      if (batchStatus.canAutoRefresh && !cooldown) return handleRefreshOverview(true);
    }
  );

  const handlePullRecords = async () => {
    setNotice(null);
    setRecordSyncing(true);
    try {
      const res = await syncArenaRecords(role.id);
      setRecords(res.items);
      if (res.mode === "native") setApiMode("native");
      const countText =
        typeof res.syncedCount === "number"
          ? `同步更新 ${res.syncedCount} 条，当前共 ${res.items.length} 条`
          : `当前共 ${res.items.length} 条`;
      setNotice({ tone: "ok", message: `已拉取竞技场战报（${countText}）。` });
      pushLog(`拉取竞技场对战记录：${countText}`);
    } catch (error) {
      const msg =
        error instanceof ApiClientError ? error.message : "拉取对战记录失败";
      setNotice({ tone: "danger", message: msg });
      pushLog(`拉取对战记录失败：${msg}`);
    } finally {
      setRecordSyncing(false);
    }
  };

  const handleExportPng = () => {
    const result = exportArenaRecordsPng({
      roleName: role.name,
      server: role.server,
      records,
      manualLookup,
    });
    if (!result.ok) {
      setNotice({ tone: "warn", message: result.error ?? "导出失败" });
      return;
    }
    setNotice({ tone: "ok", message: "已导出竞技场对战记录 PNG 图片。" });
    pushLog(`导出竞技场战报图片（${records.length} 条记录）。`);
  };

  const handleStartBattles = () => {
    if (batchStartLocked || loading) return;
    setNotice(null);
    if (!activityOpen) {
      setNotice({
        tone: "warn",
        message: `当前不在竞技场开放时段（上海时间 ${ARENA_OPEN_WINDOW_LABEL}）。`,
      });
      return;
    }
    const parsedCount = customCountMode
      ? parseQuickStrictInt(customCountInput, 1, 100)
      : preferences.fightCount;
    if (parsedCount === null || parsedCount < 1 || parsedCount > 100) {
      setNotice({ tone: "danger", message: "请输入 1–100 的整数挑战次数。" });
      return;
    }
    if (effectiveTicketCount !== null && effectiveTicketCount <= 0) {
      setNotice({ tone: "warn", message: "当前竞技场门票不足（0 张）。" });
      return;
    }

    const action = buildArenaBatchAction(preferences, {
      count: parsedCount,
      refreshOnAllSkipped: true,
      restoreTeamAfter: true,
    });

    const ok =
      batchControllerRef.current?.requestConfirmation(action) ?? false;

    if (ok) {
      const planned =
        effectiveTicketCount !== null
          ? Math.min(parsedCount, effectiveTicketCount)
          : parsedCount;
      setLatestRun({
        startedAt: Date.now(),
        endedAt: 0,
        plannedCount: planned,
        previousRecordIds: records.map((item) => item.id),
      });
      pushLog(
        `发起竞技场挑战：${parsedCount} 场（阵容 ${preferences.formationId ?? 1} 号，跳过 ${preferences.skipLineups.length} 类流派）。`
      );
      void batchControllerRef.current?.confirmStart();
      batchCardRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  };

  const handleClearLocalRecords = () => {
    setRecords([]);
    pushLog("已清空当前竞技场对战记录视图。");
  };

  const operationLogs = useMemo(() => {
    const serverLogs =
      batchState.batch?.action.actionId === "arena"
        ? (batchState.batch.logs ?? []).map((entry, idx) => {
            const match = /^(\d{2}:\d{2}:\d{2})\s+(.*)$/.exec(entry);
            return {
              id: `srv-${batchState.batch?.batchId ?? "b"}-${idx}`,
              time: match ? match[1]! : "",
              text: match ? match[2]! : entry,
            };
          })
        : [];
    return [...serverLogs.reverse(), ...battleLogs].slice(0, 120);
  }, [batchState.batch, battleLogs]);

  return {
    activityOpen,
    apiMode,
    batchCardRef,
    batchControllerRef,
    batchRunning,
    batchStatus,
    batchStartLocked,
    batchState,
    cooldown,
    battleLogs: operationLogs,
    bindReceipts,
    classificationOpen,
    clearReceiptsFilter,
    customCountInput,
    customCountMode,
    effectiveResources,
    effectiveTicketCount,
    handleClearLocalRecords,
    handleExportPng,
    handleManualTargetChange,
    handlePullRecords,
    handleQuickClassify,
    handleRefreshOverview,
    handleRemoveManualLineup,
    handleSaveManualLineup,
    handleStartBattles,
    handleStopBattles,
    handleUpdatePreferences,
    latestRunView,
    loading,
    manualLineup,
    manualLookup,
    manualName,
    manualRoleId,
    manualTargetKey,
    manualTargetOptions,
    notice,
    opponentWinRates,
    overview,
    preferences,
    receipts,
    records,
    recordSyncing,
    resourceRefreshing,
    setClassificationOpen,
    setCustomCountInput,
    setCustomCountMode,
    setManualLineup,
    setManualName,
    setManualRoleId,
    targetListView,
    todayScoreDelta,
    winRateSummary,
  };
}
