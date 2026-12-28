import {
  DailyClaimStateSchema,
  DailyStatusQuerySchema,
  DailyStatusSchema,
  type DailyClaimState,
} from "@xyzw/contracts";
import type { z } from "zod";
import { ApiClientError } from "@/lib/api-client";
import { isAbortError } from "@/features/game/campPreview";
import { getTodayShanghaiDate } from "@/features/game/reportCanvasExport";

export type DailyStatusQuery = z.infer<typeof DailyStatusQuerySchema>;
export type DailyStatusResponse = z.infer<typeof DailyStatusSchema>;
export type DailyStatusItem = DailyStatusResponse["items"][number];
export type { DailyClaimState };
export { DailyClaimStateSchema, DailyStatusQuerySchema, DailyStatusSchema };

export const DAILY_STATUS_CONNECT_WARNING =
  "默认仅读取站内快照，不连接游戏服；仅主动点击「刷新并核验今日」时连接游戏服（可能顶号）读取进度并核对配置，不发起自动领奖。历史日期禁止连服刷新。";

export const DAILY_CLAIM_STATE_META: Record<
  DailyClaimState,
  {
    label: string;
    tone: "ok" | "accent" | "warn" | "neutral";
    description: string;
  }
> = {
  claimed: {
    label: "已领取",
    tone: "ok",
    description: "游戏服标记已领奖（-1 不作为完成次数）。",
  },
  claimable: {
    label: "已核实可领取",
    tone: "accent",
    description: "已按游戏版本 DailyTaskConf 核实条件、目标与领奖 ID，可前往游戏领取。",
  },
  reached: {
    label: "已达参考目标",
    tone: "warn",
    description: "已达到参考目标，但当前未完成版本配置核验，不可宣称可领取。",
  },
  incomplete: {
    label: "未完成",
    tone: "neutral",
    description: "尚未达到目标次数。",
  },
  unknown: {
    label: "进度未知",
    tone: "neutral",
    description: "回包缺少该条件的进度计数，无法判定完成度。",
  },
};

export const DAILY_EXEC_STATUS_META: Record<
  DailyStatusItem["status"],
  { label: string; tone: "ok" | "neutral" | "warn" | "danger" }
> = {
  done: { label: "执行：完成", tone: "ok" },
  pending: { label: "执行：待执行", tone: "neutral" },
  skipped: { label: "执行：已跳过", tone: "warn" },
  failed: { label: "执行：失败", tone: "danger" },
};

export function isHistoricalShanghaiDate(
  date: string | undefined,
  todayShanghai: string = getTodayShanghaiDate()
): boolean {
  const trimmed = date?.trim();
  if (!trimmed) return false;
  return trimmed !== todayShanghai;
}

export function buildDailyStatusQuery(options?: {
  date?: string;
  refresh?: boolean;
  verifyRewards?: boolean;
  todayShanghai?: string;
}): DailyStatusQuery {
  const today = options?.todayShanghai ?? getTodayShanghaiDate();
  const date = options?.date?.trim() || undefined;
  const refresh = Boolean(options?.refresh);
  const verifyRewards = Boolean(options?.verifyRewards);

  if (verifyRewards && !refresh) {
    throw new Error("核验领取状态需要同时刷新当日实时进度。");
  }
  if (refresh && isHistoricalShanghaiDate(date, today)) {
    throw new Error("历史日期仅支持查询站内快照，禁止触发连服刷新。");
  }

  const raw: Record<string, string> = {};
  if (date) {
    raw.date = date;
  }
  if (refresh) {
    raw.refresh = "true";
  }
  if (verifyRewards) {
    raw.verifyRewards = "true";
  }

  return DailyStatusQuerySchema.parse(raw);
}

export function validateDailyStatusResponse(
  raw: unknown,
  expected: { roleId: string; date?: string }
): { ok: true; data: DailyStatusResponse } | { ok: false; error: string } {
  const parsed = DailyStatusSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "日常进度响应不符合共享契约，已拒绝展示。",
    };
  }
  if (parsed.data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "日常进度响应的角色 ID 与当前角色不匹配，已丢弃。",
    };
  }
  const expectedDate = expected.date?.trim();
  if (expectedDate && parsed.data.date !== expectedDate) {
    return {
      ok: false,
      error: `日常进度响应日期（${parsed.data.date}）与请求日期（${expectedDate}）不匹配，已丢弃。`,
    };
  }
  return { ok: true, data: parsed.data };
}

/**
 * Formats daily progress vs target, strictly distinguishing 0, null, and claimed (-1 never shown as count).
 */
export function formatDailyItemProgress(
  item: Pick<DailyStatusItem, "claimState" | "progress" | "target">
): string {
  if (item.claimState === "claimed") {
    return `已领奖 · 目标 ${item.target}`;
  }
  if (item.progress === null) {
    return `未知 / ${item.target}`;
  }
  return `${item.progress} / ${item.target}`;
}

export interface DailyStatusSummaryCounts {
  hasSnapshot: boolean;
  isConfigVerified: boolean;
  total: number;
  completed: number;
  claimed: number;
  claimable: number;
  reached: number;
  incomplete: number;
  unknown: number;
  failed: number;
  skipped: number;
}

export function summarizeDailyStatus(
  data: DailyStatusResponse | null
): DailyStatusSummaryCounts {
  if (!data) {
    return {
      hasSnapshot: false,
      isConfigVerified: false,
      total: 0,
      completed: 0,
      claimed: 0,
      claimable: 0,
      reached: 0,
      incomplete: 0,
      unknown: 0,
      failed: 0,
      skipped: 0,
    };
  }

  let claimed = 0;
  let claimable = 0;
  let reached = 0;
  let incomplete = 0;
  let unknown = 0;
  let failed = 0;
  let skipped = 0;

  for (const item of data.items) {
    if (item.claimState === "claimed") claimed += 1;
    else if (item.claimState === "claimable") claimable += 1;
    else if (item.claimState === "reached") reached += 1;
    else if (item.claimState === "incomplete") incomplete += 1;
    else unknown += 1;

    if (item.status === "failed") failed += 1;
    else if (item.status === "skipped") skipped += 1;
  }

  return {
    hasSnapshot: data.sampledAt !== null && data.items.length > 0,
    isConfigVerified: data.configVersion !== null,
    total: data.items.length,
    completed: claimed + claimable + reached,
    claimed,
    claimable,
    reached,
    incomplete,
    unknown,
    failed,
    skipped,
  };
}

export function formatDailyStatusError(
  error: unknown,
  mode: "read" | "refresh"
): string {
  if (error instanceof ApiClientError) {
    if (error.status === 400) {
      return `参数校验失败（400）：${error.message}`;
    }
    if (error.status === 401) {
      return "登录状态已失效（401），请重新登录后再查看日常进度。";
    }
    if (error.status === 404) {
      return "当前角色不可见或不存在（404），已清空旧日常进度。";
    }
    if (error.status === 429) {
      return "请求过于频繁（429），请稍后再试。";
    }
    if (error.status === 502) {
      return mode === "refresh"
        ? `连接游戏服或核验版本配置失败（502）：${error.message}`
        : `服务端异常（502）：${error.message}`;
    }
    if (error.status === 503) {
      return "游戏协议服务尚未配置（503），当前无法连接游戏服刷新。";
    }
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return mode === "refresh"
    ? "刷新今日官方日常进度失败。"
    : "读取日常进度快照失败。";
}

export interface DailyStatusViewState {
  roleId: string;
  /** Empty string means default today (Shanghai). */
  selectedDate: string;
  data: DailyStatusResponse | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  errorStatus: number | null;
}

export function createInitialDailyStatusState(
  roleId: string,
  selectedDate = ""
): DailyStatusViewState {
  return {
    roleId,
    selectedDate,
    data: null,
    loading: false,
    refreshing: false,
    error: null,
    errorStatus: null,
  };
}

export interface DailyStatusController {
  getState: () => DailyStatusViewState;
  setRole: (roleId: string) => Promise<boolean>;
  setDate: (date: string) => Promise<boolean>;
  clearDate: () => Promise<boolean>;
  loadSnapshot: () => Promise<boolean>;
  refreshTodayVerified: () => Promise<boolean>;
  dispose: () => void;
}

export function createDailyStatusController(options: {
  initialRoleId: string;
  initialDate?: string;
  getTodayShanghai?: () => string;
  fetchDailyStatus: (
    roleId: string,
    query: DailyStatusQuery,
    signal: AbortSignal
  ) => Promise<unknown>;
  onStateChange: (state: DailyStatusViewState) => void;
}): DailyStatusController {
  const getToday = options.getTodayShanghai ?? getTodayShanghaiDate;
  let disposed = false;
  let seq = 0;
  let inFlight: AbortController | null = null;
  let state: DailyStatusViewState = createInitialDailyStatusState(
    options.initialRoleId,
    options.initialDate ?? ""
  );

  const emit = (next: DailyStatusViewState) => {
    state = next;
    if (!disposed) {
      options.onStateChange(next);
    }
  };

  const abortInFlight = () => {
    seq += 1;
    if (inFlight) {
      inFlight.abort();
      inFlight = null;
    }
  };

  const runRequest = async (mode: "read" | "refresh"): Promise<boolean> => {
    if (disposed || !state.roleId) return false;

    const reqRoleId = state.roleId;
    const reqDate = state.selectedDate.trim() || undefined;
    const requestToday = getToday();
    const isDefaultTodayRequest = mode === "refresh" || !reqDate;
    const expectedDate = mode === "refresh" ? requestToday : (reqDate ?? requestToday);

    if (mode === "refresh" && isHistoricalShanghaiDate(reqDate, requestToday)) {
      emit({
        ...state,
        error: "历史日期仅支持查询站内快照，禁止触发连服刷新。",
        errorStatus: 400,
      });
      return false;
    }

    let query: DailyStatusQuery;
    try {
      query = buildDailyStatusQuery({
        date: mode === "refresh" ? undefined : reqDate,
        refresh: mode === "refresh",
        verifyRewards: mode === "refresh",
        todayShanghai: requestToday,
      });
    } catch (error) {
      emit({
        ...state,
        error: formatDailyStatusError(error, mode),
        errorStatus: 400,
      });
      return false;
    }

    abortInFlight();
    const mySeq = seq;
    const controller = new AbortController();
    inFlight = controller;

    emit({
      ...state,
      loading: mode === "read",
      refreshing: mode === "refresh",
      error: null,
      errorStatus: null,
    });

    try {
      const raw = await options.fetchDailyStatus(
        reqRoleId,
        query,
        controller.signal
      );
      if (disposed || seq !== mySeq || state.roleId !== reqRoleId) {
        return false;
      }
      inFlight = null;

      const currentToday = getToday();
      if (isDefaultTodayRequest && currentToday !== requestToday) {
        emit({
          ...state,
          selectedDate: "",
          data: null,
          loading: false,
          refreshing: false,
          error: `上海时间已跨日至 ${currentToday}，已清空上一日（${requestToday}）的今日日常进度状态，请手动重新读取或刷新今日进度（不会自动连服或领奖）。`,
          errorStatus: null,
        });
        return false;
      }

      const validated = validateDailyStatusResponse(raw, {
        roleId: reqRoleId,
        date: expectedDate,
      });
      if (!validated.ok) {
        const shouldClearData =
          mode === "read" ||
          state.data === null ||
          state.data.date !== expectedDate;
        emit({
          ...state,
          data: shouldClearData ? null : state.data,
          loading: false,
          refreshing: false,
          error: validated.error,
          errorStatus: null,
        });
        return false;
      }

      emit({
        ...state,
        data: validated.data,
        loading: false,
        refreshing: false,
        error: null,
        errorStatus: null,
      });
      return true;
    } catch (error) {
      if (disposed || seq !== mySeq || state.roleId !== reqRoleId) {
        return false;
      }
      inFlight = null;
      if (isAbortError(error)) {
        return false;
      }
      const currentToday = getToday();
      if (isDefaultTodayRequest && currentToday !== requestToday) {
        emit({
          ...state,
          selectedDate: "",
          data: null,
          loading: false,
          refreshing: false,
          error: `上海时间已跨日至 ${currentToday}，已清空上一日（${requestToday}）的今日日常进度状态，请手动重新读取或刷新今日进度（不会自动连服或领奖）。`,
          errorStatus: null,
        });
        return false;
      }
      const status = error instanceof ApiClientError ? error.status : null;
      const shouldClearData =
        status === 400 ||
        status === 404 ||
        status === 401 ||
        mode === "read" ||
        (state.data !== null && state.data.date !== expectedDate);
      emit({
        ...state,
        data: shouldClearData ? null : state.data,
        loading: false,
        refreshing: false,
        error: formatDailyStatusError(error, mode),
        errorStatus: status,
      });
      return false;
    }
  };

  const setRole = async (nextRoleId: string): Promise<boolean> => {
    if (disposed) return false;
    abortInFlight();
    emit(createInitialDailyStatusState(nextRoleId, ""));
    if (!nextRoleId) return false;
    return runRequest("read");
  };

  const setDate = async (nextDate: string): Promise<boolean> => {
    if (disposed) return false;
    const normalized = nextDate.trim();
    abortInFlight();
    emit({
      ...createInitialDailyStatusState(state.roleId, normalized),
    });
    if (!state.roleId) return false;
    return runRequest("read");
  };

  const clearDate = async (): Promise<boolean> => setDate("");

  const loadSnapshot = async (): Promise<boolean> => runRequest("read");

  const refreshTodayVerified = async (): Promise<boolean> =>
    runRequest("refresh");

  const dispose = () => {
    disposed = true;
    abortInFlight();
    state = createInitialDailyStatusState(state.roleId, "");
  };

  return {
    getState: () => state,
    setRole,
    setDate,
    clearDate,
    loadSnapshot,
    refreshTodayVerified,
    dispose,
  };
}
