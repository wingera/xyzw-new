import {
  ArenaOverviewRequestSchema,
  ArenaOverviewSchema,
  ArenaPreferencesSchema,
  ArenaRecordsResponseSchema,
  ArenaRecordsSyncResponseSchema,
  UpdateArenaPreferencesRequestSchema,
  type ArenaOverview,
  type ArenaOverviewRequest,
  type ArenaPreferences,
  type ArenaPreferencesPayload,
  type ArenaRecordItem,
  type UpdateArenaPreferencesRequest,
} from "@xyzw/contracts";
import { ApiClientError, apiFetch } from "@/lib/api-client";
import {
  executeRoleActionRaw,
  fetchRanking,
} from "@/features/game/api";
import {
  isShanghaiArenaOpen,
  loadLocalArenaPreferences,
  mapLegacyReportsToArenaRecords,
  mapPeakRankingToArenaRankList,
  saveLocalArenaPreferences,
} from "./arenaLogic";

export type ArenaApiMode = "native" | "compat";

function isEndpointNotReady(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 404;
}

function extractSyncedCount(raw: unknown): number | null {
  if (!raw || typeof raw !== "object") return null;
  const count = Reflect.get(raw, "count");
  return typeof count === "number" && Number.isFinite(count) && count >= 0
    ? Math.trunc(count)
    : null;
}

export interface ArenaOverviewLoadResult {
  mode: ArenaApiMode;
  overview: ArenaOverview;
  records: ArenaRecordItem[] | null;
}

export async function arenaHistoryDigest(roleId: string, items?: ArenaRecordItem[]) {
  if (!items?.length || items.some((row) => row.roleId !== roleId)) return;
  if (!globalThis.crypto?.subtle) return;
  const data = new TextEncoder().encode(JSON.stringify(items));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
}

/**
 * 显式主动刷新竞技场概览：
 * - 优先请求专用接口 `POST /api/v1/game/roles/:roleId/arena/overview`
 * - 若后端尚未上线该端点（404），自动降级至现有峰值榜 + 阵容槽 + 战报接口，保持核心界面可用
 */
export async function refreshArenaOverview(params: {
  roleId: string;
  selfGameRoleId: string | null;
  knownTicketCount: number | null;
  currentRecords?: ArenaRecordItem[];
  request?: ArenaOverviewRequest;
}): Promise<ArenaOverviewLoadResult> {
  const { roleId, selfGameRoleId, knownTicketCount, request } = params;
  const digest = await arenaHistoryDigest(roleId, params.currentRecords).catch(() => undefined);
  const payload = ArenaOverviewRequestSchema.parse(
    request ?? {
      enrichTopLineups: true,
      includeCandidates: true,
      syncRecords: true,
    }
  );

  try {
    const raw = await apiFetch<unknown>(
      `/api/v1/game/roles/${roleId}/arena/overview`,
      {
        method: "POST",
        body: JSON.stringify({ ...payload, knownRecordsDigest: digest }),
        cache: "no-store",
      }
    );
    const overview = ArenaOverviewSchema.parse(raw);
    if (overview.roleId !== roleId) throw new Error("竞技场概览角色不匹配");
    if (digest && overview.recordsUnchanged) return { mode: "native", overview, records: null };
    const recordsRes = await loadArenaRecords(roleId).catch(() => null);
    return {
      mode: "native",
      overview,
      records: recordsRes?.items ?? null,
    };
  } catch (error) {
    if (!isEndpointNotReady(error)) {
      throw error;
    }
  }

  // Compatibility fallback using existing live APIs
  const [rankingRes, syncActionRes, legacyReportsRes] = await Promise.all([
    fetchRanking(roleId, { board: "peak" }).catch(() => null),
    executeRoleActionRaw(roleId, { actionId: "arena.records" }).catch(
      () => null
    ),
    apiFetch<{ items?: unknown[] }>(
      `/api/v1/game/battle-reports?roleId=${encodeURIComponent(roleId)}&mode=arena`
    ).catch(() => null),
  ]);

  const rankList = rankingRes
    ? mapPeakRankingToArenaRankList(rankingRes, selfGameRoleId)
    : [];
  const selfRow = rankList.find((item) => item.isSelf) ?? null;
  const records = Array.isArray(legacyReportsRes?.items)
    ? mapLegacyReportsToArenaRecords(
        legacyReportsRes.items as Parameters<
          typeof mapLegacyReportsToArenaRecords
        >[0],
        roleId
      )
    : [];

  const overview: ArenaOverview = {
    roleId,
    checkedAt: new Date().toISOString(),
    activityOpen: isShanghaiArenaOpen(),
    openWindow: "06:00-22:00",
    rankSource: "peak_fallback",
    self: {
      gameRoleId: selfGameRoleId,
      rank: selfRow?.rank ?? null,
      score: selfRow?.score ?? null,
      todayScoreDelta: null,
      tickets: knownTicketCount,
      activeTeamId: null,
    },
    rankList,
    candidates: [],
    recordsSyncedCount: extractSyncedCount(syncActionRes),
  };

  return {
    mode: "compat",
    overview,
    records,
  };
}

export interface ArenaPreferencesLoadResult {
  mode: ArenaApiMode;
  preferences: ArenaPreferences;
}

export async function loadArenaPreferences(
  roleId: string
): Promise<ArenaPreferencesLoadResult> {
  try {
    const raw = await apiFetch<unknown>(
      `/api/v1/game/roles/${roleId}/arena/preferences`
    );
    const parsed = ArenaPreferencesSchema.parse(raw);
    saveLocalArenaPreferences(roleId, {
      formationId: parsed.formationId,
      fightCount: parsed.fightCount,
      preferredWinRate: parsed.preferredWinRate,
      skipLineups: parsed.skipLineups,
      avoidRoleIds: parsed.avoidRoleIds,
      avoidHeroIds: parsed.avoidHeroIds,
      manualLineups: parsed.manualLineups,
    });
    return { mode: "native", preferences: parsed };
  } catch (error) {
    if (!isEndpointNotReady(error)) {
      throw error;
    }
  }

  const local = loadLocalArenaPreferences(roleId);
  return {
    mode: "compat",
    preferences: {
      roleId,
      ...local,
      updatedAt: null,
    },
  };
}

export async function saveArenaPreferences(
  roleId: string,
  payload: ArenaPreferencesPayload,
  expectedUpdatedAt: string | null
): Promise<ArenaPreferencesLoadResult> {
  saveLocalArenaPreferences(roleId, payload);
  const body: UpdateArenaPreferencesRequest =
    UpdateArenaPreferencesRequestSchema.parse({
      ...payload,
      expectedUpdatedAt,
    });

  try {
    const raw = await apiFetch<unknown>(
      `/api/v1/game/roles/${roleId}/arena/preferences`,
      {
        method: "PUT",
        body: JSON.stringify(body),
        cache: "no-store",
      }
    );
    const parsed = ArenaPreferencesSchema.parse(raw);
    return { mode: "native", preferences: parsed };
  } catch (error) {
    if (!isEndpointNotReady(error)) {
      throw error;
    }
  }

  return {
    mode: "compat",
    preferences: {
      roleId,
      ...payload,
      updatedAt: null,
    },
  };
}

export interface ArenaRecordsLoadResult {
  mode: ArenaApiMode;
  items: ArenaRecordItem[];
  updatedAt: string | null;
  syncedCount?: number;
}

export async function loadArenaRecords(
  roleId: string
): Promise<ArenaRecordsLoadResult> {
  try {
    const raw = await apiFetch<unknown>(
      `/api/v1/game/roles/${roleId}/arena/records`
    );
    const parsed = ArenaRecordsResponseSchema.parse(raw);
    if (parsed.roleId !== roleId) throw new Error("竞技场战绩角色不匹配");
    return {
      mode: "native",
      items: parsed.items,
      updatedAt: parsed.updatedAt,
    };
  } catch (error) {
    if (!isEndpointNotReady(error)) {
      throw error;
    }
  }

  const rawLegacy = await apiFetch<{ items?: unknown[] }>(
    `/api/v1/game/battle-reports?roleId=${encodeURIComponent(roleId)}&mode=arena`
  );
  const items = Array.isArray(rawLegacy.items)
    ? mapLegacyReportsToArenaRecords(
        rawLegacy.items as Parameters<typeof mapLegacyReportsToArenaRecords>[0],
        roleId
      )
    : [];
  return {
    mode: "compat",
    items,
    updatedAt: null,
  };
}

export async function syncArenaRecords(
  roleId: string
): Promise<ArenaRecordsLoadResult> {
  try {
    const raw = await apiFetch<unknown>(
      `/api/v1/game/roles/${roleId}/arena/records/sync`,
      {
        method: "POST",
        body: JSON.stringify({}),
        cache: "no-store",
      }
    );
    const parsed = ArenaRecordsSyncResponseSchema.parse(raw);
    if (parsed.roleId !== roleId) throw new Error("竞技场战绩角色不匹配");
    return {
      mode: "native",
      items: parsed.items,
      updatedAt: parsed.updatedAt,
      syncedCount: parsed.syncedCount,
    };
  } catch (error) {
    if (!isEndpointNotReady(error)) {
      throw error;
    }
  }

  const syncRes = await executeRoleActionRaw(roleId, {
    actionId: "arena.records",
  });
  const loaded = await loadArenaRecords(roleId);
  return {
    ...loaded,
    syncedCount: extractSyncedCount(syncRes) ?? 0,
  };
}
