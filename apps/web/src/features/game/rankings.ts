import {
  ActionResponseSchema, DuelImageParamsSchema, DuelImageSchema, DuelSummarySchema,
  MatchReportSchema, OpponentHeroSchema, RankingRequestSchema, RankingSchema, TowerProgressSchema,
  type DuelSummary, type Ranking, type RankingRequest, type Report, type SparringSideSummary,
} from "@xyzw/contracts";
import type { z } from "zod";
import { ApiClientError } from "@/lib/api-client";
import { isAbortError } from "./campPreview";
import { isTimeoutError } from "./campStrategy";
import { validateBattleReportDetail } from "./warAnalytics";

export type MatchReport = z.infer<typeof MatchReportSchema>;
export type TowerProgress = z.infer<typeof TowerProgressSchema>;
export type OpponentHero = z.infer<typeof OpponentHeroSchema>;
export type ActionResponseData = z.infer<typeof ActionResponseSchema>;
export type RankingBoard = RankingRequest["board"];
export type GoldGroup = Extract<RankingRequest, { board: "gold" }>["group"];
export type PlayerRanking = Extract<Ranking, { board: "peak" | "server" }>;
export type ClubRanking = Extract<Ranking, { board: "club" | "gold" }>;
export type TowerRanking = Extract<Ranking, { board: "tower" }>;
export type PlayerRankingRow = PlayerRanking["items"][number];
export type ClubRankingRow = ClubRanking["items"][number];
export type TowerRankingRow = TowerRanking["items"][number];

export type { DuelSummary, Ranking, RankingRequest, SparringSideSummary };
export {
  DuelImageParamsSchema, DuelImageSchema, DuelSummarySchema,
  RankingRequestSchema, RankingSchema, TowerProgressSchema,
};

export const RANKING_CONNECT_WARNING =
  "查询将连接游戏服并可能顶号；仅点击「查询」时发起单次请求，不自动轮询、不自动重试，也不逐团补查或自动遍历分组。";

export const GOLD_GROUPS: ReadonlyArray<{
  group: GoldGroup;
  startRank: number;
  endRank: number;
  label: string;
}> = [
  { group: 1, startRank: 1, endRank: 100, label: "第 1 组（1–100）" },
  { group: 2, startRank: 101, endRank: 200, label: "第 2 组（101–200）" },
  { group: 3, startRank: 201, endRank: 300, label: "第 3 组（201–300）" },
  { group: 4, startRank: 301, endRank: 400, label: "第 4 组（301–400）" },
  { group: 5, startRank: 401, endRank: 500, label: "第 5 组（401–500）" },
] as const;

export const RANKING_BOARD_LABELS: Record<RankingBoard, string> = {
  peak: "巅峰榜",
  server: "区服榜",
  club: "俱乐部区域榜",
  gold: "黄金积分榜",
  tower: "本俱乐部怪异塔推进",
};

const GAME_ID_REGEX = /^[1-9]\d{0,31}$/;

/**
 * Converts a player ID string or number into a positive JS safe integer
 * strictly without precision loss. Returns `null` for club IDs, non-positive
 * numbers, or integers exceeding `Number.MAX_SAFE_INTEGER`.
 */
export function parseSafeDuelTargetId(
  value: string | number | null | undefined
): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!GAME_ID_REGEX.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || String(parsed) !== trimmed) {
    return null;
  }
  return parsed;
}

/** Formats backend-provided positive rank without ever fabricating from row index or score. */
export function formatRankDisplay(rank: number | null | undefined): string {
  if (rank === null || rank === undefined) return "未知";
  return `#${rank}`;
}

/** Formats nullable score while distinguishing explicit `0` from unknown (`null`). */
export function formatScoreDisplay(score: number | null | undefined): string {
  if (score === null || score === undefined) return "未知";
  return score.toLocaleString();
}

/** Formats lossless decimal power string without converting to JS Number. */
export function formatPowerDisplay(power: string | null | undefined): string {
  if (power === null || power === undefined) return "未知";
  return power;
}

/**
 * Formats integer power string into Monster-style Chinese units (兆 / 亿 / 万)
 * using lossless BigInt division (2 decimal places for scaled units).
 */
export function formatPowerCompact(
  power: string | number | null | undefined
): string {
  if (power === null || power === undefined) return "未知";
  const raw = String(power).trim();
  if (!raw) return "未知";
  if (!/^\d+$/.test(raw)) return raw;
  try {
    const val = BigInt(raw);
    const formatScaled = (divisor: bigint, unit: string) => {
      const scaled = (val * 100n + divisor / 2n) / divisor;
      const whole = scaled / 100n;
      const frac = String(scaled % 100n).padStart(2, "0");
      return `${whole.toString()}.${frac}${unit}`;
    };
    if (val >= 1_000_000_000_000n) {
      return formatScaled(1_000_000_000_000n, "兆");
    }
    if (val >= 100_000_000n) {
      return formatScaled(100_000_000n, "亿");
    }
    if (val >= 10_000n) {
      return formatScaled(10_000n, "万");
    }
    return val.toString();
  } catch {
    return raw;
  }
}

/** Formats weird tower progress; `null` explicitly means no matched score (never inferred as unjoined). */
export function formatTowerProgress(progress: TowerProgress | null): string {
  if (!progress) return "无匹配成绩";
  return `第 ${progress.chapter} 章 第 ${progress.floor} 层（ID ${progress.towerId}）`;
}

/** Formats duel result from self perspective; unknown is NEVER shown as loss. */
export function formatDuelResult(
  result: "win" | "loss" | null | undefined
): {
  label: string;
  shortLabel: string;
  tone: "ok" | "danger" | "neutral";
} {
  if (result === "win") {
    return { label: "本方胜", shortLabel: "胜", tone: "ok" };
  }
  if (result === "loss") {
    return { label: "本方负", shortLabel: "负", tone: "danger" };
  }
  return { label: "结果未知", shortLabel: "未知", tone: "neutral" };
}

export function formatDuelTimeSource(timeSource: DuelSummary["timeSource"]): string {
  return timeSource === "game" ? "游戏时间" : "采集时间";
}

export function formatDefeatedCount(count: number | null | undefined): string {
  if (count === null || count === undefined) return "未知";
  return `${count} 人`;
}

export function buildRankingRequest(
  board: RankingBoard,
  goldGroup: GoldGroup = 1
): RankingRequest {
  if (board === "gold") {
    return { board: "gold", group: goldGroup };
  }
  return { board };
}

export function buildRankingScopeKey(
  roleId: string,
  request: RankingRequest
): string {
  if (request.board === "gold") {
    return `${roleId}:gold:${request.group}`;
  }
  return `${roleId}:${request.board}`;
}

export function validateRankingResponse(
  raw: unknown,
  expected: { roleId: string; request: RankingRequest }
): { ok: true; data: Ranking } | { ok: false; error: string } {
  const reqParsed = RankingRequestSchema.safeParse(expected.request);
  if (!reqParsed.success) {
    return {
      ok: false,
      error: "榜单查询参数不符合契约要求，请核对榜单类型与分组后再试。",
    };
  }
  const parsed = RankingSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的榜单数据格式异常，已拦截并清空旧结果，请稍后手动重试。",
    };
  }
  const data = parsed.data;
  if (data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "榜单响应所属角色与当前角色不一致，已丢弃过期结果。",
    };
  }
  if (data.board !== reqParsed.data.board) {
    return {
      ok: false,
      error: "榜单响应类型与当前所选榜单不一致，已丢弃错位结果。",
    };
  }
  if (Number.isNaN(Date.parse(data.checkedAt))) {
    return {
      ok: false,
      error: "榜单响应核对时间格式无效，已拦截。",
    };
  }
  if (reqParsed.data.board === "gold") {
    const expectedStart = reqParsed.data.group * 100 - 99;
    const expectedEnd = reqParsed.data.group * 100;
    if (
      data.board !== "gold" ||
      data.group !== reqParsed.data.group ||
      data.startRank !== expectedStart ||
      data.endRank !== expectedEnd
    ) {
      return {
        ok: false,
        error: "黄金积分榜响应分组或起止名次与所选分组不一致，已丢弃错位结果。",
      };
    }
  }
  return { ok: true, data };
}

export function isValidDuelReportForSvg(
  report: Report | null | undefined,
  expected?: {
    roleId?: string;
    reportId?: string;
    expectedTargetId?: string;
  }
): report is MatchReport {
  if (!report || "kind" in report || report.mode !== "duel") {
    return false;
  }
  if (
    !DuelImageParamsSchema.safeParse({
      roleId: report.roleId,
      reportId: report.id,
    }).success
  ) {
    return false;
  }
  if (expected?.roleId && report.roleId !== expected.roleId) {
    return false;
  }
  if (expected?.reportId && report.id !== expected.reportId) {
    return false;
  }
  if (expected?.expectedTargetId !== undefined) {
    if (!report.duel || report.duel.targetId !== expected.expectedTargetId) {
      return false;
    }
  }
  return true;
}

export function validateDuelDetailReport(
  raw: unknown,
  expected: { id: string; roleId: string; expectedTargetId?: string }
): { ok: true; data: MatchReport } | { ok: false; error: string } {
  const base = validateBattleReportDetail(raw, {
    id: expected.id,
    roleId: expected.roleId,
    mode: "duel",
    expectedTargetId: expected.expectedTargetId,
  });
  if (!base.ok) {
    return base;
  }
  if ("kind" in base.data || base.data.mode !== "duel") {
    return {
      ok: false,
      error: "战报详情不是有效的单场切磋记录，已拦截。",
    };
  }
  return { ok: true, data: base.data };
}

export interface OpponentLineupData {
  roleId: string;
  targetId: number;
  verified: boolean;
  heroes: OpponentHero[];
  selfHeroes?: OpponentHero[];
  opponentProfile?: SparringSideSummary;
  selfProfile?: SparringSideSummary;
  executedAt: string;
}

export function validateOpponentActionResponse(
  raw: unknown,
  expected: { roleId: string; targetId: number }
): { ok: true; data: OpponentLineupData } | { ok: false; error: string } {
  const parsed = ActionResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的对手阵容数据格式异常，已拦截并清空旧结果，请稍后手动重试。",
    };
  }
  const data = parsed.data;
  if (data.actionId !== "opponent") {
    return {
      ok: false,
      error: "服务端返回的动作类型与对手阵容查询不一致，已拦截错位结果。",
    };
  }
  if (!data.opponentTarget) {
    return {
      ok: false,
      error: "对手阵容响应缺少目标绑定信息，已拦截异常结果。",
    };
  }
  if (data.opponentTarget.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "对手阵容响应所属角色与当前角色不一致，已拦截错位结果。",
    };
  }
  if (data.opponentTarget.targetId !== expected.targetId) {
    return {
      ok: false,
      error: "对手阵容响应目标 ID 与本次查询不一致，已拦截错位结果。",
    };
  }
  const heroes = data.heroes ?? [];
  const slots = new Set(heroes.map((h) => h.slot));
  const heroIds = new Set(heroes.map((h) => h.heroId));
  if (slots.size !== heroes.length || heroIds.size !== heroes.length) {
    return {
      ok: false,
      error: "对手阵容响应包含重复站位或重复武将，已拦截异常结果。",
    };
  }
  return {
    ok: true,
    data: {
      roleId: data.opponentTarget.roleId,
      targetId: data.opponentTarget.targetId,
      verified: data.opponentTarget.verified,
      ...(data.selfHeroes && { selfHeroes: data.selfHeroes }),
      ...(data.opponentProfile && { opponentProfile: data.opponentProfile }),
      ...(data.selfProfile && { selfProfile: data.selfProfile }),
      heroes,
      executedAt: data.executedAt,
    },
  };
}

export function validateDuelActionResponse(
  raw: unknown
): { ok: true; data: ActionResponseData } | { ok: false; error: string } {
  const parsed = ActionResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error:
        "服务端返回的切磋响应格式异常，已拦截（未自动重发切磋），请前往战报历史手动核对。",
    };
  }
  if (parsed.data.actionId !== "duel") {
    return {
      ok: false,
      error:
        "服务端返回的动作类型与单场切磋不一致，已拦截（未自动重发切磋），请前往战报历史手动核对。",
    };
  }
  return { ok: true, data: parsed.data };
}

function isZodErrorLike(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    name?: unknown;
    issues?: unknown;
    message?: unknown;
  };
  if (candidate.name === "ZodError" || Array.isArray(candidate.issues)) {
    return true;
  }
  if (typeof candidate.message === "string") {
    const trimmed = candidate.message.trim();
    if (
      trimmed.startsWith("[") &&
      trimmed.includes('"code"') &&
      trimmed.includes('"path"')
    ) {
      return true;
    }
  }
  return false;
}

export function formatRankingError(
  error: unknown,
  action: RankingBoard | "opponent" | "duel" | "duelDetail" | "duelImage"
): string {
  const actionLabel =
    action === "opponent"
      ? "查询对手阵容"
      : action === "duel"
        ? "发起切磋"
        : action === "duelDetail"
          ? "读取切磋战报详情"
          : action === "duelImage"
            ? "下载切磋摘要图"
            : `查询${RANKING_BOARD_LABELS[action]}`;

  if (isTimeoutError(error)) {
    return `${actionLabel}请求超时，未自动重试，请稍后手动重试。`;
  }

  if (isZodErrorLike(error)) {
    return `${actionLabel}返回的数据格式不符合契约，已拦截，请稍后手动重试。`;
  }

  if (error instanceof ApiClientError) {
    const detail = error.message.trim();
    if (error.status === 400) {
      return detail
        ? `参数校验未通过（400）：${detail}`
        : `${actionLabel}参数不符合要求（400），请检查后重试。`;
    }
    if (error.status === 401 || error.status === 403) {
      return detail
        ? `登录态或 CSRF 校验失败（${error.status}）：${detail}`
        : `${actionLabel}未登录或 CSRF 校验失败（${error.status}），请刷新页面后重试。`;
    }
    if (error.status === 404) {
      if (action === "duelImage") {
        return detail
          ? `未找到对应的切磋摘要图（404）：${detail}`
          : "未找到对应的切磋战报或摘要图（404）。";
      }
      return detail
        ? `目标角色或资源不可见（404）：${detail}`
        : "未找到对应角色或资源（404）。";
    }
    if (error.status === 409) {
      return detail
        ? `当前角色不可用或状态冲突（409）：${detail}`
        : "当前角色忙碌、已暂停或状态冲突（409），请稍后手动重试。";
    }
    if (error.status === 429) {
      return detail
        ? `请求过于频繁（429）：${detail}，请稍后再手动重试。`
        : `${actionLabel}触发限流（429），请稍后再手动重试。`;
    }
    if (error.status === 502) {
      return detail
        ? `游戏服响应无法核对（502）：${detail}`
        : "游戏服连接失败或回包无法核对（502），请稍后手动重试。";
    }
    if (error.status === 503) {
      return detail
        ? `服务暂不可用（503）：${detail}`
        : "游戏协议未配置或服务暂不可用（503），请稍后再试。";
    }
    return detail || `${actionLabel}失败，请稍后重试。`;
  }

  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return `${actionLabel}失败，请稍后重试。`;
}

export function isSvgContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "image/svg+xml";
}

export function parseSafeSvgFilename(
  contentDisposition: string | null,
  fallbackReportId: string
): string {
  const fallback = `duel-${fallbackReportId}.svg`;
  if (!contentDisposition) return fallback;
  const match = contentDisposition.match(/filename="?([^";\r\n]+)"?/i);
  const raw = match?.[1]?.trim();
  if (!raw) return fallback;
  const sanitized = raw.replace(/[/\\:*?"<>|\s]+/g, "_");
  if (!sanitized || !sanitized.toLowerCase().endsWith(".svg")) {
    return fallback;
  }
  return sanitized.slice(0, 96);
}

/**
 * Triggers a browser download of validated SVG text via a temporary Blob URL
 * without ever injecting SVG markup into the page DOM, and revokes the URL promptly.
 */
export function triggerSvgDownload(svgText: string, filename: string): boolean {
  if (
    !DuelImageSchema.safeParse(svgText).success ||
    typeof document === "undefined" ||
    typeof URL === "undefined"
  ) {
    return false;
  }
  const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
  return true;
}

/* ==================== On-Demand Ranking Query Controller ==================== */

export interface RankingQueryState {
  roleId: string;
  scopeKey: string;
  status: "idle" | "loading" | "success" | "error";
  data: Ranking | null;
  error: string | null;
}

export interface RankingQueryController {
  getState: () => RankingQueryState;
  setScope: (roleId: string, request: RankingRequest) => void;
  clear: () => void;
  query: (request: RankingRequest) => Promise<boolean>;
  dispose: () => void;
}

export function createEmptyRankingQueryState(
  roleId: string,
  scopeKey: string
): RankingQueryState {
  return {
    roleId,
    scopeKey,
    status: "idle",
    data: null,
    error: null,
  };
}

function createAbortWithTimeout(timeoutMs: number | undefined): {
  controller: AbortController;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  if (timeoutMs !== undefined && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  return {
    controller,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/**
 * Coordinates on-demand `POST /api/v1/game/roles/:roleId/rankings` queries.
 * - Fires strictly on explicit click; deduplicates same-scope in-flight clicks; never auto-polls or retries.
 * - Aborts in-flight requests and discards stale data on role/board/group switch, error, cancel, or dispose.
 * - Validates `RankingSchema`, `roleId`, `board`, `checkedAt`, and gold `group`/`startRank`/`endRank`.
 */
export function createRankingQueryController(options: {
  initialRoleId: string;
  initialRequest: RankingRequest;
  fetchRanking: (
    roleId: string,
    request: RankingRequest,
    signal: AbortSignal
  ) => Promise<Ranking>;
  onStateChange: (state: RankingQueryState) => void;
  timeoutMs?: number;
}): RankingQueryController {
  let activeRoleId = options.initialRoleId;
  let activeScopeKey = buildRankingScopeKey(
    options.initialRoleId,
    options.initialRequest
  );
  let disposed = false;
  let seq = 0;
  let abortController: AbortController | null = null;
  let state: RankingQueryState = createEmptyRankingQueryState(
    activeRoleId,
    activeScopeKey
  );

  const emit = (next: RankingQueryState) => {
    state = next;
    if (!disposed) {
      options.onStateChange(next);
    }
  };

  const abortInFlight = () => {
    seq += 1;
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
  };

  const setScope = (nextRoleId: string, nextRequest: RankingRequest) => {
    const nextScopeKey = buildRankingScopeKey(nextRoleId, nextRequest);
    if (nextRoleId === activeRoleId && nextScopeKey === activeScopeKey) {
      return;
    }
    activeRoleId = nextRoleId;
    activeScopeKey = nextScopeKey;
    abortInFlight();
    emit(createEmptyRankingQueryState(nextRoleId, nextScopeKey));
  };

  const clear = () => {
    if (disposed) return;
    abortInFlight();
    emit(createEmptyRankingQueryState(activeRoleId, activeScopeKey));
  };

  const dispose = () => {
    disposed = true;
    abortInFlight();
    state = createEmptyRankingQueryState(activeRoleId, activeScopeKey);
  };

  const query = async (request: RankingRequest): Promise<boolean> => {
    if (disposed || !activeRoleId) return false;

    const reqParsed = RankingRequestSchema.safeParse(request);
    if (!reqParsed.success) {
      abortInFlight();
      emit({
        roleId: activeRoleId,
        scopeKey: activeScopeKey,
        status: "error",
        data: null,
        error: "榜单查询参数不符合契约要求，请核对榜单类型与分组后再试。",
      });
      return false;
    }

    const reqRoleId = activeRoleId;
    const reqScopeKey = buildRankingScopeKey(reqRoleId, reqParsed.data);

    if (reqScopeKey === activeScopeKey && state.status === "loading") {
      return false;
    }

    activeScopeKey = reqScopeKey;
    abortInFlight();
    const reqSeq = seq;
    const { controller, didTimeout, cleanup } = createAbortWithTimeout(
      options.timeoutMs ?? 45_000
    );
    abortController = controller;

    emit({
      roleId: reqRoleId,
      scopeKey: reqScopeKey,
      status: "loading",
      data: null,
      error: null,
    });

    try {
      const raw = await options.fetchRanking(
        reqRoleId,
        reqParsed.data,
        controller.signal
      );
      cleanup();
      if (
        disposed ||
        controller.signal.aborted ||
        seq !== reqSeq ||
        activeRoleId !== reqRoleId ||
        activeScopeKey !== reqScopeKey
      ) {
        return false;
      }
      const checked = validateRankingResponse(raw, {
        roleId: reqRoleId,
        request: reqParsed.data,
      });
      abortController = null;
      if (!checked.ok) {
        emit({
          roleId: reqRoleId,
          scopeKey: reqScopeKey,
          status: "error",
          data: null,
          error: checked.error,
        });
        return false;
      }
      emit({
        roleId: reqRoleId,
        scopeKey: reqScopeKey,
        status: "success",
        data: checked.data,
        error: null,
      });
      return true;
    } catch (error) {
      cleanup();
      if (
        disposed ||
        seq !== reqSeq ||
        activeRoleId !== reqRoleId ||
        activeScopeKey !== reqScopeKey
      ) {
        return false;
      }
      abortController = null;
      if (!didTimeout() && (controller.signal.aborted || isAbortError(error))) {
        emit(createEmptyRankingQueryState(reqRoleId, reqScopeKey));
        return false;
      }
      const errForFormat = didTimeout()
        ? new DOMException("Request timed out", "TimeoutError")
        : error;
      emit({
        roleId: reqRoleId,
        scopeKey: reqScopeKey,
        status: "error",
        data: null,
        error: formatRankingError(errForFormat, reqParsed.data.board),
      });
      return false;
    }
  };

  return {
    getState: () => state,
    setScope,
    clear,
    query,
    dispose,
  };
}

/* ==================== B4-01: Opponent Lineup Query Controller ==================== */

export interface OpponentQueryState {
  roleId: string;
  targetInput: string;
  targetId: number | null;
  status: "idle" | "loading" | "success" | "error";
  data: OpponentLineupData | null;
  error: string | null;
}

export interface OpponentQueryController {
  getState: () => OpponentQueryState;
  setScope: (roleId: string, targetInput: string) => void;
  invalidate: () => void;
  query: (targetInput?: string) => Promise<boolean>;
  dispose: () => void;
}

export function createEmptyOpponentQueryState(
  roleId: string,
  targetInput = ""
): OpponentQueryState {
  return {
    roleId,
    targetInput,
    targetId: parseSafeDuelTargetId(targetInput),
    status: "idle",
    data: null,
    error: null,
  };
}

/**
 * Coordinates on-demand `POST /actions { actionId: "opponent", targetId }` queries.
 * - Binds every result, error, and loading state to `(roleId, targetInput, targetId, seq)`.
 * - Editing input (including ABA edits 21 -> 87 -> 21), filling from rankings, switching role/tab,
 *   or closing the modal immediately invalidates & aborts in-flight requests and clears old heroes.
 * - Validates `ActionResponseSchema` and `opponentTarget.{roleId,targetId,verified}`.
 */
export function createOpponentQueryController(options: {
  initialRoleId: string;
  initialTargetInput?: string;
  fetchOpponent: (
    roleId: string,
    targetId: number,
    signal: AbortSignal
  ) => Promise<unknown>;
  onStateChange: (state: OpponentQueryState) => void;
  timeoutMs?: number;
}): OpponentQueryController {
  let activeRoleId = options.initialRoleId;
  let activeTargetInput = options.initialTargetInput ?? "";
  let disposed = false;
  let seq = 0;
  let abortController: AbortController | null = null;
  let state: OpponentQueryState = createEmptyOpponentQueryState(
    activeRoleId,
    activeTargetInput
  );

  const emit = (next: OpponentQueryState) => {
    state = next;
    if (!disposed) {
      options.onStateChange(next);
    }
  };

  const abortInFlight = () => {
    seq += 1;
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
  };

  const setScope = (nextRoleId: string, nextTargetInput: string) => {
    if (nextRoleId === activeRoleId && nextTargetInput === activeTargetInput) {
      return;
    }
    activeRoleId = nextRoleId;
    activeTargetInput = nextTargetInput;
    abortInFlight();
    emit(createEmptyOpponentQueryState(activeRoleId, activeTargetInput));
  };

  const invalidate = () => {
    if (disposed) return;
    abortInFlight();
    emit(createEmptyOpponentQueryState(activeRoleId, activeTargetInput));
  };

  const dispose = () => {
    disposed = true;
    abortInFlight();
    state = createEmptyOpponentQueryState(activeRoleId, activeTargetInput);
  };

  const query = async (rawTargetInput?: string): Promise<boolean> => {
    if (disposed || !activeRoleId) return false;

    if (rawTargetInput !== undefined && rawTargetInput !== activeTargetInput) {
      setScope(activeRoleId, rawTargetInput);
    }

    const reqRoleId = activeRoleId;
    const reqTargetInput = activeTargetInput;
    const safeId = parseSafeDuelTargetId(reqTargetInput);
    if (safeId === null) {
      abortInFlight();
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: null,
        status: "error",
        data: null,
        error:
          "请输入可无损表示的正安全整数对手角色 ID（禁止使用俱乐部 ID 或行号）。",
      });
      return false;
    }

    if (
      state.status === "loading" &&
      state.roleId === reqRoleId &&
      state.targetInput === reqTargetInput &&
      state.targetId === safeId
    ) {
      return false;
    }

    abortInFlight();
    const reqSeq = seq;
    const { controller, didTimeout, cleanup } = createAbortWithTimeout(
      options.timeoutMs ?? 45_000
    );
    abortController = controller;

    emit({
      roleId: reqRoleId,
      targetInput: reqTargetInput,
      targetId: safeId,
      status: "loading",
      data: null,
      error: null,
    });

    const isCurrent = () =>
      !disposed &&
      seq === reqSeq &&
      activeRoleId === reqRoleId &&
      activeTargetInput === reqTargetInput &&
      parseSafeDuelTargetId(activeTargetInput) === safeId;

    try {
      const raw = await options.fetchOpponent(
        reqRoleId,
        safeId,
        controller.signal
      );
      cleanup();
      if (!isCurrent() || controller.signal.aborted) {
        return false;
      }
      if (abortController === controller) {
        abortController = null;
      }
      const checked = validateOpponentActionResponse(raw, {
        roleId: reqRoleId,
        targetId: safeId,
      });
      if (!checked.ok) {
        emit({
          roleId: reqRoleId,
          targetInput: reqTargetInput,
          targetId: safeId,
          status: "error",
          data: null,
          error: checked.error,
        });
        return false;
      }
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: safeId,
        status: "success",
        data: checked.data,
        error: null,
      });
      return true;
    } catch (error) {
      cleanup();
      if (abortController === controller) {
        abortController = null;
      }
      if (!isCurrent()) {
        return false;
      }
      if (!didTimeout() && (controller.signal.aborted || isAbortError(error))) {
        emit(createEmptyOpponentQueryState(reqRoleId, reqTargetInput));
        return false;
      }
      const errForFormat = didTimeout()
        ? new DOMException("Request timed out", "TimeoutError")
        : error;
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: safeId,
        status: "error",
        data: null,
        error: formatRankingError(errForFormat, "opponent"),
      });
      return false;
    }
  };

  return {
    getState: () => state,
    setScope,
    invalidate,
    query,
    dispose,
  };
}

/* ==================== B4-03: Single Duel Flow Controller ==================== */

export interface DuelResultBinding {
  roleId: string;
  expectedTargetId: string;
  report: MatchReport;
}

export type DuelFlowPhase =
  | "idle"
  | "submitting"
  | "loading_detail"
  | "success"
  | "warning"
  | "error";

export interface DuelFlowState {
  roleId: string;
  targetInput: string;
  targetId: number | null;
  phase: DuelFlowPhase;
  actionInFlight: boolean;
  data: DuelResultBinding | null;
  notice: string | null;
  error: string | null;
}

export interface DuelFlowController {
  getState: () => DuelFlowState;
  setScope: (roleId: string, targetInput: string) => void;
  invalidate: () => void;
  submit: (targetInput?: string) => Promise<boolean>;
  dispose: () => void;
}

export function createEmptyDuelFlowState(
  roleId: string,
  targetInput = "",
  actionInFlight = false
): DuelFlowState {
  return {
    roleId,
    targetInput,
    targetId: parseSafeDuelTargetId(targetInput),
    phase: "idle",
    actionInFlight,
    data: null,
    notice: null,
    error: null,
  };
}

/**
 * Coordinates single manual duel submission + detail verification.
 * - Never auto-retries or loops; prevents duplicate clicks while submitting or loading detail.
 * - Records `(roleId, targetInput, targetId, seq)` on submit and verifies validity:
 *   1) after `POST /actions` resolves,
 *   2) right before creating the detail GET request,
 *   3) after `GET /battle-reports/:id` resolves.
 * - On role switch, unmount/close, tab switch, or target edit: aborts in-flight detail GET,
 *   skips creating any stale detail GET, clears progress notices, and drops late responses.
 * - On detail error or validation mismatch: ends progress indicator cleanly and never displays
 *   "正在核对" alongside an error.
 */
export function createDuelFlowController(options: {
  initialRoleId: string;
  initialTargetInput?: string;
  submitDuel: (roleId: string, targetId: number) => Promise<unknown>;
  fetchDuelDetail: (reportId: string, signal: AbortSignal) => Promise<unknown>;
  onDuelSubmitted?: (roleId: string, meta: { stale: boolean }) => void;
  onStateChange: (state: DuelFlowState) => void;
  detailTimeoutMs?: number;
}): DuelFlowController {
  let activeRoleId = options.initialRoleId;
  let activeTargetInput = options.initialTargetInput ?? "";
  let disposed = false;
  let seq = 0;
  let actionInFlight = false;
  let detailAbortController: AbortController | null = null;
  let state: DuelFlowState = createEmptyDuelFlowState(
    activeRoleId,
    activeTargetInput,
    false
  );

  const emit = (next: DuelFlowState) => {
    state = next;
    if (!disposed) {
      options.onStateChange(next);
    }
  };

  const abortDetailAndBumpSeq = () => {
    seq += 1;
    if (detailAbortController) {
      detailAbortController.abort();
      detailAbortController = null;
    }
  };

  const setScope = (nextRoleId: string, nextTargetInput: string) => {
    if (nextRoleId === activeRoleId && nextTargetInput === activeTargetInput) {
      return;
    }
    activeRoleId = nextRoleId;
    activeTargetInput = nextTargetInput;
    abortDetailAndBumpSeq();
    emit(
      createEmptyDuelFlowState(activeRoleId, activeTargetInput, actionInFlight)
    );
  };

  const invalidate = () => {
    if (disposed) return;
    abortDetailAndBumpSeq();
    emit(
      createEmptyDuelFlowState(activeRoleId, activeTargetInput, actionInFlight)
    );
  };

  const dispose = () => {
    disposed = true;
    abortDetailAndBumpSeq();
    state = createEmptyDuelFlowState(activeRoleId, activeTargetInput, false);
  };

  const submit = async (rawTargetInput?: string): Promise<boolean> => {
    if (disposed || !activeRoleId) return false;
    if (actionInFlight || state.phase === "loading_detail") {
      return false;
    }

    if (rawTargetInput !== undefined && rawTargetInput !== activeTargetInput) {
      setScope(activeRoleId, rawTargetInput);
    }

    const reqRoleId = activeRoleId;
    const reqTargetInput = activeTargetInput;
    const safeId = parseSafeDuelTargetId(reqTargetInput);
    if (safeId === null) {
      abortDetailAndBumpSeq();
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: null,
        phase: "error",
        actionInFlight: false,
        data: null,
        notice: null,
        error:
          "请输入可无损表示的正安全整数对手角色 ID（禁止使用俱乐部 ID 或行号）。",
      });
      return false;
    }

    abortDetailAndBumpSeq();
    const reqSeq = seq;
    actionInFlight = true;

    const isCurrent = () =>
      !disposed &&
      seq === reqSeq &&
      activeRoleId === reqRoleId &&
      activeTargetInput === reqTargetInput &&
      parseSafeDuelTargetId(activeTargetInput) === safeId;

    emit({
      roleId: reqRoleId,
      targetInput: reqTargetInput,
      targetId: safeId,
      phase: "submitting",
      actionInFlight: true,
      data: null,
      notice: null,
      error: null,
    });

    let rawAction: unknown;
    try {
      rawAction = await options.submitDuel(reqRoleId, safeId);
    } catch (error) {
      actionInFlight = false;
      if (!isCurrent()) {
        if (!disposed) {
          emit({ ...state, actionInFlight: false });
        }
        return false;
      }
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: safeId,
        phase: "error",
        actionInFlight: false,
        data: null,
        notice: null,
        error: formatRankingError(error, "duel"),
      });
      return false;
    }

    actionInFlight = false;

    // Checkpoint 1: After POST /actions returns
    if (!isCurrent()) {
      options.onDuelSubmitted?.(reqRoleId, { stale: true });
      if (!disposed) {
        emit({ ...state, actionInFlight: false });
      }
      return false;
    }

    const actionChecked = validateDuelActionResponse(rawAction);
    if (!actionChecked.ok) {
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: safeId,
        phase: "error",
        actionInFlight: false,
        data: null,
        notice: null,
        error: actionChecked.error,
      });
      return false;
    }

    options.onDuelSubmitted?.(reqRoleId, { stale: false });

    const reportId = actionChecked.data.reportId;
    if (!reportId) {
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: safeId,
        phase: "warning",
        actionInFlight: false,
        data: null,
        notice: `已向对手 ${safeId} 发起切磋，但服务端未返回战报编号，请前往战报历史手动核对。`,
        error: null,
      });
      return true;
    }

    // Checkpoint 2: Right before creating detail GET request
    if (!isCurrent()) {
      return false;
    }

    const { controller, didTimeout, cleanup } = createAbortWithTimeout(
      options.detailTimeoutMs ?? 45_000
    );
    detailAbortController = controller;

    emit({
      roleId: reqRoleId,
      targetInput: reqTargetInput,
      targetId: safeId,
      phase: "loading_detail",
      actionInFlight: false,
      data: null,
      notice: `已完成对目标 ${safeId} 的单场切磋，正在核对并读取战报详情...`,
      error: null,
    });

    try {
      const rawDetail = await options.fetchDuelDetail(
        reportId,
        controller.signal
      );
      cleanup();
      if (detailAbortController === controller) {
        detailAbortController = null;
      }

      // Checkpoint 3: After detail GET returns
      if (!isCurrent() || controller.signal.aborted) {
        return false;
      }

      const checked = validateDuelDetailReport(rawDetail, {
        id: reportId,
        roleId: reqRoleId,
        expectedTargetId: String(safeId),
      });
      if (!checked.ok) {
        emit({
          roleId: reqRoleId,
          targetInput: reqTargetInput,
          targetId: safeId,
          phase: "error",
          actionInFlight: false,
          data: null,
          notice: null,
          error: `${checked.error}（切磋已提交，未自动重发，请前往战报历史手动核对。）`,
        });
        return false;
      }

      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: safeId,
        phase: "success",
        actionInFlight: false,
        data: {
          roleId: reqRoleId,
          expectedTargetId: String(safeId),
          report: checked.data,
        },
        notice: `已向对手 ${safeId} 完成单场切磋并核对战报，可下载切磋摘要图。`,
        error: null,
      });
      return true;
    } catch (detailError) {
      cleanup();
      if (detailAbortController === controller) {
        detailAbortController = null;
      }
      if (!isCurrent()) {
        return false;
      }
      if (!didTimeout() && (controller.signal.aborted || isAbortError(detailError))) {
        emit(createEmptyDuelFlowState(reqRoleId, reqTargetInput, false));
        return false;
      }
      const errForFormat = didTimeout()
        ? new DOMException("Request timed out", "TimeoutError")
        : detailError;
      emit({
        roleId: reqRoleId,
        targetInput: reqTargetInput,
        targetId: safeId,
        phase: "error",
        actionInFlight: false,
        data: null,
        notice: null,
        error: `${formatRankingError(errForFormat, "duelDetail")}（切磋已提交，未自动重发，请从战报历史手动打开核对。）`,
      });
      return false;
    }
  };

  return {
    getState: () => state,
    setScope,
    invalidate,
    submit,
    dispose,
  };
}
