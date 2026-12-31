import {
  CampRecordsRequestSchema,
  CampRecordsSchema,
  GameContactsRequestSchema,
  GameContactsSchema,
  PeachLiveSchema,
  SaltGroupsRequestSchema,
  SaltGroupsSchema,
  type CampRecords,
  type CampRecordsRequest,
  type GameContacts,
  type GameContactsRequest,
  type PeachLive,
  type SaltGroups,
  type SaltGroupsRequest,
} from "@xyzw/contracts";
import { ApiClientError } from "@/lib/api-client";
import { isAbortError } from "./campPreview";
import { isTimeoutError } from "./campStrategy";
import { isIsoDateWeekday } from "./reportCanvasExport";

export type {
  CampRecords,
  CampRecordsRequest,
  GameContacts,
  GameContactsRequest,
  PeachLive,
  SaltGroups,
  SaltGroupsRequest,
};

export type CampRecordsKind = CampRecordsRequest["kind"];
export type GameContactsSource = GameContactsRequest["source"];

export const CAMP_RECORDS_KIND_LABELS: Readonly<Record<CampRecordsKind, string>> =
  {
    attack: "个人进攻记录",
    group: "分组榜",
    player: "个人榜",
    draw: "抽奖记录",
  };

export const SALT_GROUPS_STATUS_META: Readonly<
  Record<
    SaltGroups["status"],
    { label: string; tone: "ok" | "neutral" | "warn"; description: string }
  >
> = {
  available: {
    label: "已有分组数据",
    tone: "ok",
    description: "以下数据按服务端返回展示，赛季分与当场分严格分栏。",
  },
  not_grouped: {
    label: "当日暂未分组",
    tone: "warn",
    description: "当前实时读取未查到盐场分组安排（非开赛时段或尚未分配）。",
  },
  no_records: {
    label: "该日期无历史记录",
    tone: "neutral",
    description: "所选历史上海日期暂无已归档盐场分组记录。",
  },
};

export const PEACH_LIVE_STATUS_META: Readonly<
  Record<
    PeachLive["status"],
    { label: string; tone: "ok" | "warn" | "neutral"; description: string }
  >
> = {
  available: {
    label: "实时对阵进行中",
    tone: "ok",
    description:
      "以下仅为蟠桃实时态势快照，不代表最终胜负，且不会覆盖历史战报或月报。",
  },
  outside_window: {
    label: "非实时开放时段",
    tone: "neutral",
    description: "当前不在蟠桃实时查询开放时间窗内，可前往战报页查看历史蟠桃月报。",
  },
  not_matched: {
    label: "暂未匹配对手",
    tone: "warn",
    description: "本场蟠桃尚未匹配到有效对手俱乐部，请稍后手动重新查询。",
  },
};

/**
 * Losslessly converts a decimal playerId string to a positive safe JS integer,
 * or returns null when it exceeds Number.MAX_SAFE_INTEGER or is malformed.
 */
export function parseSafeContactTargetId(
  rawId: string | null | undefined
): number | null {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!/^[1-9]\d{0,31}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  if (String(n) !== trimmed) return null;
  return n;
}

/**
 * Distinguishes real `0` from `null` (unknown) when displaying scores/counts.
 */
export function formatNullableInteger(value: number | null): string {
  return value === null ? "未知" : value.toLocaleString();
}

export function formatNullableText(
  value: string | null,
  fallback = "未知"
): string {
  return value && value.trim().length > 0 ? value : fallback;
}

export function validateCampRecordsResponse(
  raw: unknown,
  expected: { roleId: string; kind: CampRecordsKind; page?: number }
): { ok: true; data: CampRecords } | { ok: false; error: string } {
  const parsed = CampRecordsSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的营地记录数据不符合共享契约，已拒绝展示。",
    };
  }
  const data = parsed.data;
  if (data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "营地记录响应所属角色与当前角色不一致，已丢弃过期结果。",
    };
  }
  if (data.kind !== expected.kind) {
    return {
      ok: false,
      error: "营地记录响应视图类型与当前请求不一致，已丢弃错位结果。",
    };
  }
  if (
    data.kind === "draw" &&
    expected.page !== undefined &&
    data.page !== expected.page
  ) {
    return {
      ok: false,
      error: `抽奖记录页码不一致（期望第 ${expected.page} 页，收到第 ${data.page} 页），已丢弃。`,
    };
  }
  return { ok: true, data };
}

export function validateSaltGroupsResponse(
  raw: unknown,
  expected: { roleId: string; date: string }
): { ok: true; data: SaltGroups } | { ok: false; error: string } {
  const parsed = SaltGroupsSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的盐场分组数据不符合共享契约，已拒绝展示。",
    };
  }
  const data = parsed.data;
  if (data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "盐场分组响应所属角色与当前角色不一致，已丢弃过期结果。",
    };
  }
  if (data.date !== expected.date) {
    return {
      ok: false,
      error: `盐场分组响应日期（${data.date}）与请求日期（${expected.date}）不一致，已丢弃。`,
    };
  }
  return { ok: true, data };
}

export function validatePeachLiveResponse(
  raw: unknown,
  expected: { roleId: string }
): { ok: true; data: PeachLive } | { ok: false; error: string } {
  const parsed = PeachLiveSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的蟠桃实时数据不符合共享契约，已拒绝展示。",
    };
  }
  if (parsed.data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "蟠桃实时响应所属角色与当前角色不一致，已丢弃过期结果。",
    };
  }
  return { ok: true, data: parsed.data };
}

export function validateGameContactsResponse(
  raw: unknown,
  expected: { roleId: string; source: GameContactsSource; targetId?: number }
): { ok: true; data: GameContacts } | { ok: false; error: string } {
  const parsed = GameContactsSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的好友/关注列表不符合共享契约，已拒绝展示。",
    };
  }
  const data = parsed.data;
  if (data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "好友/关注列表所属角色与当前角色不一致，已丢弃过期结果。",
    };
  }
  if (data.source !== expected.source) {
    return {
      ok: false,
      error: "好友/关注列表来源与当前选择不一致，已丢弃错位结果。",
    };
  }
  if (
    expected.targetId !== undefined &&
    data.profile &&
    data.profile.playerId !== String(expected.targetId)
  ) {
    return {
      ok: false,
      error: "返回的玩家资料 ID 与点击目标不一致，已丢弃错位资料。",
    };
  }
  return { ok: true, data };
}

export function formatReadQueryError(
  error: unknown,
  queryLabel: string
): string {
  if (isAbortError(error)) return "";
  if (isTimeoutError(error)) {
    return `${queryLabel}请求超时，未自动重试，请稍后手动重新查询。`;
  }
  if (error instanceof ApiClientError) {
    if (error.status === 400) return `参数无效（400）：${error.message}`;
    if (error.status === 401) {
      return "工作台登录会话已失效（401），请重新登录后再查询。";
    }
    if (error.status === 404) {
      return `目标角色不可见（404）：${error.message}`;
    }
    if (error.status === 409) {
      return `当前状态冲突或无可用场次（409）：${error.message}`;
    }
    if (error.status === 429) {
      return `${queryLabel}触发限流（429），请稍后再试。`;
    }
    if (error.status === 502) {
      return `游戏上游通信异常（502）：${error.message}`;
    }
    if (error.status === 503) {
      return `服务未配置或维护中（503）：${error.message}`;
    }
    return error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return `${queryLabel}失败，请稍后重试。`;
}

export function buildCampRecordsRequest(
  kind: CampRecordsKind,
  page = 1
): CampRecordsRequest {
  return CampRecordsRequestSchema.parse(
    kind === "draw" ? { kind: "draw", page } : { kind }
  );
}

export function buildSaltGroupsRequest(
  date: string,
  todayShanghai: string
): { ok: true; request: SaltGroupsRequest } | { ok: false; error: string } {
  const trimmed = date.trim();
  const parsed = SaltGroupsRequestSchema.safeParse({ date: trimmed });
  if (!parsed.success) {
    return { ok: false, error: "请选择有效的上海周六日期（YYYY-MM-DD）。" };
  }
  if (parsed.data.date > todayShanghai) {
    return {
      ok: false,
      error: `查询日期（${parsed.data.date}）不能晚于上海今日（${todayShanghai}）。`,
    };
  }
  if (!isIsoDateWeekday(parsed.data.date, 6)) {
    return {
      ok: false,
      error: `盐场分组查询仅限周六（${parsed.data.date} 不是周六，如本周六未到请选择上周六）。`,
    };
  }
  return { ok: true, request: parsed.data };
}

export function buildGameContactsRequest(
  source: GameContactsSource,
  targetId?: number
): GameContactsRequest {
  return GameContactsRequestSchema.parse(
    targetId !== undefined ? { source, targetId } : { source }
  );
}
