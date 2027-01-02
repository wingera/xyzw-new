import {
  matchesResourceBatchAction,
  ResourceBatchLookupSchema,
  ResourceBatchSchema,
  ResourceBatchStartSchema,
  ResourceBatchVerificationSchema,
  type BatchResource,
  type ResourceAction,
  type ResourceBatch,
  type ResourceBatchReason,
  type ResourceBatchStart,
  type ResourceBatchVerification,
} from "@xyzw/contracts";
import { monthEndLabel, reconciledFishing } from "./monthly/monthlyBatch";
import {
  ApiClientError,
  isUnreadableSuccessResponseError,
} from "@/lib/api-client";
import { isAbortError } from "./campPreview";
import {
  formatArenaActionLabel,
  isSameArenaAction,
} from "./arena/arenaBatchFormat";

export type {
  BatchResource,
  ResourceAction,
  ResourceBatch,
  ResourceBatchReason,
  ResourceBatchStart,
  ResourceBatchVerification,
};

export const RESOURCE_BATCH_POLL_INTERVAL_MS = 2000;
export const RESOURCE_BATCH_BACKOFF_MIN_MS = 4000;
export const RESOURCE_BATCH_BACKOFF_MAX_MS = 16000;

export const BATCH_RESOURCE_LABELS: Readonly<Record<BatchResource, string>> = {
  "wooden-chest": "木质宝箱",
  "bronze-chest": "青铜宝箱",
  "golden-chest": "黄金宝箱",
  "platinum-chest": "铂金宝箱",
  "diamond-chest": "钻石宝箱",
  "recruit-token": "招募令",
  "normal-fishing-rod": "普通鱼竿",
  "gold-fishing-rod": "黄金鱼竿",
  "arena-ticket": "竞技场挑战券",
};

export interface ResourceBatchStatusMeta {
  label: string;
  badgeTone: "neutral" | "accent" | "ok" | "warn" | "danger";
  alertTone: "info" | "ok" | "warn" | "danger";
  active: boolean;
}

export const RESOURCE_BATCH_STATUS_META: Readonly<
  Record<ResourceBatch["status"], ResourceBatchStatusMeta>
> = {
  running: {
    label: "执行中",
    badgeTone: "accent",
    alertTone: "info",
    active: true,
  },
  stopping: {
    label: "正在停止收尾",
    badgeTone: "warn",
    alertTone: "warn",
    active: true,
  },
  completed: {
    label: "已完成",
    badgeTone: "ok",
    alertTone: "ok",
    active: false,
  },
  stopped: {
    label: "已主动停止",
    badgeTone: "warn",
    alertTone: "warn",
    active: false,
  },
  failed: {
    label: "已异常中止",
    badgeTone: "danger",
    alertTone: "danger",
    active: false,
  },
};

export interface ResourceBatchReasonMeta {
  title: string;
  detail: string;
  tone: "info" | "warn" | "danger";
}

export const RESOURCE_BATCH_REASON_META: Readonly<
  Record<ResourceBatchReason, ResourceBatchReasonMeta>
> = {
  user_stop: {
    title: "用户主动停止",
    detail: "已禁止发起下一组消耗，已发出的分组已完成回读收尾；未发送次数不会自动续跑。",
    tone: "warn",
  },
  insufficient_balance: {
    title: "库存不足（零下发保护）",
    detail:
      "当前物品库存不足以支付下一整组消耗，已安全停止；系统不会缩小分组、自动替换物品或自动购买。",
    tone: "warn",
  },
  balance_mismatch: {
    title: "库存核对不符",
    detail:
      "回读到的库存变化与本组数量不一致（可能受同类掉落、免费次数或游戏服延迟刷新影响），已立即停止后续消耗，请手动回读核对并查看本批回执。",
    tone: "danger",
  },
  progress_mismatch: {
    title: "月度进度与消耗不符",
    detail:
      "月度任务进度增量与本组消耗数量不匹配，已立即停止后续消耗，请手动回读核对当前库存、月度进度及本批回执。",
    tone: "danger",
  },
  period_changed: {
    title: "检测到上海跨日/跨月结算",
    detail:
      "执行期间已跨越上海日或自然月边界（可能触发每日免费钓鱼次数重置或月度进度清零），系统已立即停止后续消耗。请将原周期与新周期的进度分开核对，切勿跨日或跨月混算。",
    tone: "warn",
  },
  arena_closed: {
    title: "竞技场当前休赛",
    detail:
      "竞技场未在开放时段内（上海时间 06:00–22:00 开放），已安全停止后续竞技场消耗。",
    tone: "warn",
  },
  no_eligible_target: {
    title: "没有符合条件的竞技场对手",
    detail: "当前候选均不满足避战条件，余下场次没有发出。",
    tone: "warn",
  },
  upstream_error: {
    title: "游戏服回包异常或丢失",
    detail:
      "指令发送或回包异常，服务端已尽力回读；存在未确认数量时切勿自动重发，请点击「回读核对」并查看本批回执。",
    tone: "danger",
  },
  interrupted: {
    title: "批次执行被强制中断",
    detail:
      "服务端重启或角色连接被中断，未完成批次不会自动续跑；请点击「回读核对」核实当前库存、月度进度与本批回执。",
    tone: "danger",
  },
  lineup_unconfirmed: {
    title: "原阵容卡槽恢复未确认",
    detail:
      "竞技场补齐结束后未能确认原激活卡槽是否恢复成功，请立即前往「三塔与阵容 / 云端阵容」检查当前激活卡槽，再进行后续操作。",
    tone: "danger",
  },
};

export function isActiveResourceBatchStatus(
  status: ResourceBatch["status"]
): boolean {
  return status === "running" || status === "stopping";
}

export function isTerminalResourceBatchStatus(
  status: ResourceBatch["status"]
): boolean {
  return status === "completed" || status === "stopped" || status === "failed";
}

function getStatusPrecedence(status: ResourceBatch["status"]): number {
  if (status === "running") return 0;
  if (status === "stopping") return 1;
  return 2;
}

export function shouldAcceptBatchUpdate(
  current: ResourceBatch | null,
  incoming: ResourceBatch
): boolean {
  if (!current || current.batchId !== incoming.batchId) {
    return true;
  }
  if (incoming.version < current.version) {
    return false;
  }
  const currentRank = getStatusPrecedence(current.status);
  const incomingRank = getStatusPrecedence(incoming.status);
  if (incomingRank < currentRank) {
    return false;
  }
  if (
    incoming.version === current.version &&
    incoming.status !== current.status &&
    incomingRank <= currentRank
  ) {
    return false;
  }
  return true;
}

export function generateResourceBatchRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isSameResourceAction(
  a: ResourceAction,
  b: ResourceAction
): boolean {
  if (a.actionId !== b.actionId) return false;
  switch (a.actionId) {
    case "chest":
      return b.actionId === "chest" && a.itemId === b.itemId && a.count === b.count;
    case "recruit":
      return b.actionId === "recruit" && a.count === b.count;
    case "fish":
      return b.actionId === "fish" && a.type === b.type && a.count === b.count;
    case "arena":
      return b.actionId === "arena" && isSameArenaAction(a, b);
    case "monthly.fill":
      return matchesResourceBatchAction(a, b);
  }
}

const CHEST_NAME_BY_ITEM_ID: Readonly<Record<number, string>> = {
  2001: "木质宝箱",
  2002: "青铜宝箱",
  2003: "黄金宝箱",
  2004: "铂金宝箱",
  2005: "钻石宝箱",
};

export function formatResourceBatchActionLabel(action: ResourceAction): string {
  switch (action.actionId) {
    case "chest": {
      const name = CHEST_NAME_BY_ITEM_ID[action.itemId] ?? `宝箱 #${action.itemId}`;
      return `批量开箱 · ${name} × ${action.count}`;
    }
    case "recruit":
      return `批量招募 · 招募令 × ${action.count}`;
    case "fish":
      return `批量钓鱼 · ${action.type === 1 ? "普通鱼竿" : "黄金鱼竿"} × ${action.count}`;
    case "arena":
      return formatArenaActionLabel(action);
    case "monthly.fill": {
      if (action.monthEnd) return monthEndLabel(action);
      const parts: string[] = [];
      if (action.fish > 0) parts.push(`钓鱼至多 ${action.fish}（普通鱼竿）`);
      if (action.arena > 0) parts.push(`竞技场至多 ${action.arena}（挑战券）`);
      // Slot switching only happens for arena challenges; never describe it
      // for a fish-only fill even if a stale teamId is present.
      const teamSuffix =
        action.arena > 0 && action.teamId !== undefined
          ? ` · 临时切换 ${action.teamId} 号槽`
          : "";
      return `月度补齐 · ${parts.join(" + ")}${teamSuffix}`;
    }
  }
}

export function formatShanghaiYearMonth(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value;
  const month = parts.find((p) => p.type === "month")?.value;
  return year && month ? `${year}-${month}` : null;
}

export type ResourceBatchLine = ResourceBatch["lines"][number];
export type ResourceBatchFishingEvidence = NonNullable<
  ResourceBatchLine["fishing"]
>;
export type ResourceBatchVerificationFishing = NonNullable<
  ResourceBatchVerification["fishing"]
>;

/**
 * Formats optional normal-fishing free/paid breakdown strictly from `line.fishing`.
 * Returns null for old records without `line.fishing` so free casts are never inferred.
 */
export function formatFishingLineSummary(line: ResourceBatchLine): {
  headline: string;
  date: string;
  freeBefore: number;
  freeRemainingText: string;
  freeCompleted: number;
  rodsUsed: number;
  progressText: string;
} | null {
  if (line.key !== "normal-fishing-rod" || !line.fishing) {
    return null;
  }
  const f = line.fishing;
  return {
    headline: `完成 ${line.completed} 次，其中免费 ${f.freeCompleted} 次，实扣 ${f.rodsUsed} 根`,
    date: f.date,
    freeBefore: f.freeBefore,
    freeRemainingText:
      f.freeRemaining === null ? "未知" : `${f.freeRemaining} 次`,
    freeCompleted: f.freeCompleted,
    rodsUsed: f.rodsUsed,
    progressText: `${f.progressBefore} → ${f.progress}`,
  };
}

/**
 * Formats optional top-level `verification.fishing` check from manual verify response.
 */
export function formatVerificationFishingSummary(
  fishing: ResourceBatchVerification["fishing"]
): {
  date: string;
  freeRemainingText: string;
  progress: number;
} | null {
  if (!fishing) return null;
  return {
    date: fishing.date,
    freeRemainingText:
      fishing.freeRemaining === null ? "未知" : `${fishing.freeRemaining} 次`,
    progress: fishing.progress,
  };
}

export const MONTHLY_STOPPED_REASON_LABELS: Readonly<
  Record<
    | "arena_closed"
    | "period_changed"
    | "progress_mismatch"
    | "insufficient_balance"
    | "balance_mismatch",
    string
  >
> = {
  arena_closed: "竞技场当前休赛（06:00–22:00 开放），未继续执行",
  period_changed: "检测到上海跨日或跨月结算，已中止后续执行",
  progress_mismatch: "月度进度回读与预期不符，已中止后续执行",
  insufficient_balance: "物品库存不足，已中止后续执行",
  balance_mismatch: "库存回读余额与消耗不符，已中止后续执行",
};

export function formatMonthlyStoppedReason(
  reason: string | undefined
): string | null {
  if (!reason) return null;
  return (
    MONTHLY_STOPPED_REASON_LABELS[
      reason as keyof typeof MONTHLY_STOPPED_REASON_LABELS
    ] ?? `执行提前中止（${reason}），请核对库存与进度`
  );
}

export function validateResourceBatchResponse(
  raw: unknown,
  expected: {
    roleId: string;
    batchId?: string;
    requestId?: string;
    action?: ResourceAction;
    startedAt?: string;
  }
): { ok: true; data: ResourceBatch } | { ok: false; error: string } {
  const parsed = ResourceBatchSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的资源批次数据不符合共享契约，已拒绝展示。",
    };
  }
  const data = parsed.data;
  if (data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "资源批次响应与当前角色不匹配，已丢弃。",
    };
  }
  if (expected.batchId && data.batchId !== expected.batchId) {
    return {
      ok: false,
      error: "资源批次编号与请求不匹配，已丢弃错位响应。",
    };
  }
  if (expected.requestId && data.requestId !== expected.requestId) {
    return {
      ok: false,
      error: "资源批次请求号与本次操作不匹配，已丢弃错位响应。",
    };
  }
  if (expected.action && !isSameResourceAction(data.action, expected.action)) {
    return {
      ok: false,
      error: "资源批次动作参数与本次请求不一致，已拒绝展示。",
    };
  }
  if (expected.startedAt && data.startedAt !== expected.startedAt) {
    return {
      ok: false,
      error: "资源批次开始时间与已展示记录不一致，已拒绝展示。",
    };
  }
  return { ok: true, data };
}

/**
 * Fixed identity fields of a batch never change for the same batchId.
 * Returns a human readable list of changed fields, or null when consistent.
 */
export function describeBatchIdentityMismatch(
  known: ResourceBatch,
  incoming: ResourceBatch
): string | null {
  if (known.batchId !== incoming.batchId) return null;
  const changed: string[] = [];
  if (known.roleId !== incoming.roleId) changed.push("角色");
  if (known.requestId !== incoming.requestId) changed.push("请求号");
  if (!isSameResourceAction(known.action, incoming.action)) changed.push("动作参数");
  if (known.startedAt !== incoming.startedAt) changed.push("开始时间");
  if (
    known.lines.length !== incoming.lines.length ||
    !known.lines.every((line, idx) => line.key === incoming.lines[idx]!.key)
  ) {
    changed.push("物品列表");
  }
  return changed.length > 0 ? changed.join("、") : null;
}

/** Total executions actually dispatched (confirmed + awaiting verification). */
export function getDispatchedCount(batch: ResourceBatch): number {
  return batch.lines.reduce(
    (sum, line) => sum + line.completed + line.unconfirmed,
    0
  );
}

/**
 * Reason meta resolved against the actual batch: insufficient_balance is only
 * a "zero dispatch" when nothing was ever sent; after partial consumption it
 * means the *next* group was not sent and executed counts stay intact.
 */
export function getResourceBatchReasonMeta(
  batch: ResourceBatch
): ResourceBatchReasonMeta | null {
  if (!batch.reason) return null;
  if (batch.reason === "balance_mismatch" && batch.lines.some((line) => line.reconciledAt))
    return reconciledFishing(batch);
  const base = RESOURCE_BATCH_REASON_META[batch.reason];
  if (batch.reason !== "insufficient_balance") return base;
  const dispatched = getDispatchedCount(batch);
  if (dispatched <= 0) return base;
  const completed = batch.lines.reduce((sum, l) => sum + l.completed, 0);
  const unconfirmed = batch.lines.reduce((sum, l) => sum + l.unconfirmed, 0);
  const remainingKnown = batch.lines.every((l) => l.remaining !== null);
  const remaining = batch.lines.reduce((sum, l) => sum + (l.remaining ?? 0), 0);
  const executed = `已确认完成 ${completed} 次${
    unconfirmed > 0 ? `、待核对 ${unconfirmed} 次` : ""
  }`;
  const unsent = remainingKnown ? `剩余 ${remaining} 次未发送` : "剩余次数未发送";
  return {
    title: "库存不足 · 后续分组未发送",
    detail: `本批次已发出的分组照常保留（${executed}）；当前库存不足以支付下一整组，${unsent}。系统不会缩小分组、自动替换物品、自动购买或自动续跑。`,
    tone: "warn",
  };
}

/** Monthly fill whose initial progress read never succeeded. */
export function isMonthlyProgressUnknown(batch: ResourceBatch): boolean {
  return (
    batch.action.actionId === "monthly.fill" &&
    (batch.initial === null || batch.progress === null)
  );
}

export function validateResourceBatchLookupResponse(
  raw: unknown,
  expected: {
    roleId: string;
    requestId?: string;
    action?: ResourceAction;
  }
):
  | { ok: true; data: { roleId: string; batch: ResourceBatch | null } }
  | { ok: false; error: string } {
  const parsed = ResourceBatchLookupSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的最近批次查询结果不符合共享契约，已拒绝展示。",
    };
  }
  const data = parsed.data;
  if (data.roleId !== expected.roleId) {
    return {
      ok: false,
      error: "最近批次查询响应与当前角色不匹配，已丢弃。",
    };
  }
  if (data.batch) {
    const batchCheck = validateResourceBatchResponse(data.batch, {
      roleId: expected.roleId,
      requestId: expected.requestId,
      action: expected.action,
    });
    if (!batchCheck.ok) {
      return batchCheck;
    }
  }
  return { ok: true, data };
}

export function validateResourceBatchVerificationResponse(
  raw: unknown,
  batch: ResourceBatch
): { ok: true; data: ResourceBatchVerification } | { ok: false; error: string } {
  const parsed = ResourceBatchVerificationSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的回读核对结果不符合共享契约，已保留原批次记录。",
    };
  }
  const data = parsed.data;
  if (data.roleId !== batch.roleId) {
    return {
      ok: false,
      error: "回读核对结果角色不匹配，已忽略并保留原批次记录。",
    };
  }
  if (data.batchId !== batch.batchId) {
    return {
      ok: false,
      error: "回读核对结果批次编号不匹配，已忽略并保留原批次记录。",
    };
  }
  if (
    data.balances.length !== batch.lines.length ||
    !data.balances.every((row, idx) => row.key === batch.lines[idx]!.key)
  ) {
    return {
      ok: false,
      error: "回读核对结果的物品列表与原批次不一致，已忽略并保留原批次记录。",
    };
  }
  const isMonthly = batch.action.actionId === "monthly.fill";
  if (isMonthly && data.progress === null) {
    return {
      ok: false,
      error: "月度补齐的回读核对缺少月度进度字段，已忽略并保留原批次记录。",
    };
  }
  if (!isMonthly && data.progress !== null) {
    return {
      ok: false,
      error: "普通资源批次的回读核对不应包含月度进度，已忽略并保留原批次记录。",
    };
  }
  return { ok: true, data };
}

export function isAmbiguousTransportError(error: unknown): boolean {
  if (error instanceof ApiClientError) {
    // 400/401/403/404/409/429/503 are definitive server outcomes;
    // 500/502/504/0/timeout could have occurred after request acceptance.
    // Any 2xx whose body could not be read (empty / truncated / missing
    // envelope) means the server most likely accepted the request.
    return (
      (error.status >= 200 && error.status < 300) ||
      error.status === 0 ||
      error.status === 408 ||
      error.status === 500 ||
      error.status === 502 ||
      error.status === 504
    );
  }
  return true;
}

export function formatResourceBatchError(
  error: unknown,
  context: "lookup" | "start" | "poll" | "stop" | "verify"
): string {
  if (error instanceof ApiClientError) {
    if (isUnreadableSuccessResponseError(error)) {
      if (context === "poll") {
        return `状态响应正文不完整（HTTP ${error.status}），当前展示为最后一次有效结果（状态待刷新）。`;
      }
      return `服务端已返回成功状态（HTTP ${error.status}），但响应正文缺失或不完整，无法确认处理结果。`;
    }
    if (error.status === 400) {
      return `参数非法（400）：${error.message}`;
    }
    if (error.status === 401) {
      return "登录已失效（401），已清除当前显示，请重新登录后再操作。";
    }
    if (error.status === 403) {
      return `权限或安全校验未通过（403）：${error.message}`;
    }
    if (error.status === 404) {
      return "目标角色或批次不可见（404），已清除不再可见的数据。";
    }
    if (error.status === 409) {
      if (context === "start") {
        return `当前角色正忙、已暂停或请求号冲突（409）：${error.message}。请先刷新查看当前批次状态，切勿重复提交。`;
      }
      if (context === "verify") {
        return `当前批次暂不支持手动核对（409）：${error.message}。`;
      }
      return `状态冲突（409）：${error.message}`;
    }
    if (error.status === 429) {
      if (context === "poll") {
        return "状态轮询触发限流（429），已自动退避；当前展示为最后一次有效结果（状态待刷新）。";
      }
      return "请求过于频繁（429），请稍后再试。";
    }
    if (error.status === 502) {
      if (context === "verify") {
        return `手动回读核对失败（502）：${error.message}。已保留原批次记录，稍后可再次点击「回读核对」。`;
      }
      return `游戏服务回包异常（502）：${error.message}`;
    }
    if (error.status === 503) {
      return `游戏协议或服务暂不可用（503）：${error.message}`;
    }
    return error.message;
  }
  if (error instanceof Error && error.message) {
    if (context === "poll") {
      return `状态刷新失败（${error.message}），当前展示为最后一次有效结果（状态待刷新）。`;
    }
    return error.message;
  }
  if (context === "poll") {
    return "状态刷新失败，当前展示为最后一次有效结果（状态待刷新）。";
  }
  if (context === "verify") {
    return "手动回读核对失败，已保留原批次记录。";
  }
  return "资源批次操作失败，请稍后重试。";
}

export interface BatchConfirmationDraft {
  roleId: string;
  requestId: string;
  action: ResourceAction;
  label: string;
}

export interface PendingBatchStart {
  roleId: string;
  requestId: string;
  action: ResourceAction;
  label: string;
  /** True after a lookup returned batch: null (still lets user re-check or unlock manually). */
  notFoundOnce: boolean;
  /**
   * True when the start POST got a 2xx status whose body was unreadable or
   * invalid. The server accepted the request, so manual unlock is never
   * offered — only re-checking by the original requestId.
   */
  serverAcknowledged: boolean;
}

export interface ResourceBatchViewState {
  roleId: string;
  batch: ResourceBatch | null;
  verification: ResourceBatchVerification | null;
  confirmation: BatchConfirmationDraft | null;
  pendingStart: PendingBatchStart | null;
  loading: boolean;
  starting: boolean;
  recovering: boolean;
  polling: boolean;
  stopping: boolean;
  verifying: boolean;
  /** Batch the in-flight manual verification belongs to. */
  verifyingBatchId: string | null;
  /**
   * True when `verification` is only the last successful result (a newer
   * verification is in flight or failed) and must not be shown as live.
   */
  verificationStale: boolean;
  pollStale: boolean;
  pollDelayMs: number;
  notice: { tone: "info" | "ok" | "warn" | "danger"; message: string } | null;
  error: string | null;
  errorStatus: number | null;
  verifyError: string | null;
  verifyErrorStatus: number | null;
}

export function createInitialResourceBatchState(
  roleId: string
): ResourceBatchViewState {
  return {
    roleId,
    batch: null,
    verification: null,
    confirmation: null,
    pendingStart: null,
    loading: false,
    starting: false,
    recovering: false,
    polling: false,
    stopping: false,
    verifying: false,
    verifyingBatchId: null,
    verificationStale: false,
    pollStale: false,
    pollDelayMs: RESOURCE_BATCH_POLL_INTERVAL_MS,
    notice: null,
    error: null,
    errorStatus: null,
    verifyError: null,
    verifyErrorStatus: null,
  };
}

export function isResourceBatchStartLocked(
  state: ResourceBatchViewState
): boolean {
  return Boolean(
    !state.roleId ||
      state.loading ||
      state.starting ||
      state.recovering ||
      state.stopping ||
      state.pendingStart !== null ||
      (state.batch !== null && isActiveResourceBatchStatus(state.batch.status))
  );
}

export interface ResourceBatchController {
  getState: () => ResourceBatchViewState;
  setRole: (roleId: string) => Promise<boolean>;
  loadLatest: () => Promise<boolean>;
  requestConfirmation: (action: ResourceAction) => boolean;
  cancelConfirmation: () => void;
  confirmStart: () => Promise<boolean>;
  recoverPendingStart: () => Promise<boolean>;
  dismissPendingStart: () => void;
  pollNow: () => Promise<boolean>;
  stopCurrentBatch: () => Promise<boolean>;
  verifyCurrentBatch: () => Promise<boolean>;
  dispose: () => void;
}

export interface ResourceBatchControllerOptions {
  initialRoleId: string;
  fetchLatest: (
    roleId: string,
    query: { requestId?: string } | undefined,
    signal: AbortSignal
  ) => Promise<unknown>;
  fetchById: (
    roleId: string,
    batchId: string,
    signal: AbortSignal
  ) => Promise<unknown>;
  startBatch: (
    roleId: string,
    body: ResourceBatchStart,
    signal: AbortSignal
  ) => Promise<unknown>;
  stopBatch: (
    roleId: string,
    batchId: string,
    signal: AbortSignal
  ) => Promise<unknown>;
  verifyBatch: (
    roleId: string,
    batchId: string,
    signal: AbortSignal
  ) => Promise<unknown>;
  generateRequestId?: () => string;
  pollIntervalMs?: number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  onStateChange: (state: ResourceBatchViewState) => void;
  /** A batch was accepted by POST or recovered by its original requestId. */
  onBatchStarted?: (batch: ResourceBatch) => void;
  onBatchTerminal?: (batch: ResourceBatch) => void;
  /** loadLatest finished and its result was applied (not fired when rejected). */
  onLatestResolved?: (
    batch: ResourceBatch | null,
    info: { previousBatchId: string | null; recoveredPending: boolean }
  ) => void;
  /** 400/401/404 cleared every piece of data that is no longer visible. */
  onDataCleared?: (status: number) => void;
}

export function createResourceBatchController(
  options: ResourceBatchControllerOptions
): ResourceBatchController {
  const basePollIntervalMs =
    options.pollIntervalMs ?? RESOURCE_BATCH_POLL_INTERVAL_MS;
  const genRequestId =
    options.generateRequestId ?? generateResourceBatchRequestId;
  const scheduleTimer = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const cancelTimer = options.clearTimeoutFn ?? ((id) => clearTimeout(id));

  let disposed = false;
  let sessionSeq = 0;
  let pollSeq = 0;
  let actionAbort: AbortController | null = null;
  let pollAbort: AbortController | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollInFlight = false;
  let state: ResourceBatchViewState = createInitialResourceBatchState(
    options.initialRoleId
  );

  const emit = (next: ResourceBatchViewState) => {
    state = next;
    if (!disposed) {
      options.onStateChange(next);
    }
  };

  const clearPollTimer = () => {
    if (pollTimer !== null) {
      cancelTimer(pollTimer);
      pollTimer = null;
    }
  };

  const abortPoll = () => {
    pollSeq += 1;
    clearPollTimer();
    if (pollAbort) {
      pollAbort.abort();
      pollAbort = null;
    }
    pollInFlight = false;
  };

  const abortAll = () => {
    sessionSeq += 1;
    abortPoll();
    if (actionAbort) {
      actionAbort.abort();
      actionAbort = null;
    }
  };

  const clearInvisibleData = (errorMessage: string, status: number) => {
    abortPoll();
    emit({
      ...createInitialResourceBatchState(state.roleId),
      error: errorMessage,
      errorStatus: status,
    });
    options.onDataCleared?.(status);
  };

  const PENDING_RECOVERED_NOTICE = {
    tone: "ok" as const,
    message:
      "启动响应曾丢失或不完整，已按原请求号找回该批次，未重复发起消耗（离开或关闭页面后仍继续执行）。下方已按本批次定位操作回执。",
  };

  const scheduleNextPoll = (delayMs: number) => {
    if (disposed) return;
    clearPollTimer();
    const batch = state.batch;
    if (!batch || !isActiveResourceBatchStatus(batch.status)) {
      return;
    }
    const scheduledSession = sessionSeq;
    const scheduledBatchId = batch.batchId;
    pollTimer = scheduleTimer(() => {
      pollTimer = null;
      if (
        disposed ||
        sessionSeq !== scheduledSession ||
        state.batch?.batchId !== scheduledBatchId ||
        !isActiveResourceBatchStatus(state.batch.status)
      ) {
        return;
      }
      void pollNow();
    }, delayMs);
  };

  const loadLatest = async (): Promise<boolean> => {
    if (disposed || !state.roleId) return false;
    const reqRoleId = state.roleId;
    abortAll();
    const mySeq = sessionSeq;
    const controller = new AbortController();
    actionAbort = controller;

    emit({
      ...state,
      loading: true,
      polling: false,
      starting: false,
      recovering: false,
      stopping: false,
      verifying: false,
      verifyingBatchId: null,
      error: null,
      errorStatus: null,
      verifyError: null,
      verifyErrorStatus: null,
    });

    try {
      const raw = await options.fetchLatest(reqRoleId, undefined, controller.signal);
      if (disposed || sessionSeq !== mySeq || state.roleId !== reqRoleId) {
        return false;
      }
      actionAbort = null;

      const validated = validateResourceBatchLookupResponse(raw, {
        roleId: reqRoleId,
      });
      if (!validated.ok) {
        emit({
          ...state,
          loading: false,
          pollStale: Boolean(state.batch),
          error: validated.error,
          errorStatus: null,
        });
        return false;
      }

      const nextBatch = validated.data.batch;
      const previousBatchId = state.batch?.batchId ?? null;
      const pending = state.pendingStart;

      if (nextBatch === null) {
        emit({
          ...state,
          batch: null,
          verification: null,
          verificationStale: false,
          loading: false,
          pollStale: false,
          pollDelayMs: basePollIntervalMs,
          notice: pending ? state.notice : null,
          error: null,
          errorStatus: null,
        });
        options.onLatestResolved?.(null, {
          previousBatchId,
          recoveredPending: false,
        });
        return true;
      }

      // C3-05: the same batchId must keep its fixed identity fields.
      if (state.batch && state.batch.batchId === nextBatch.batchId) {
        const mismatch = describeBatchIdentityMismatch(state.batch, nextBatch);
        if (mismatch) {
          emit({
            ...state,
            loading: false,
            pollStale: true,
            error: `最近批次响应中同一批次的${mismatch}与已展示记录不一致，已拒绝该响应并保留最后一次有效结果（状态待刷新）。`,
            errorStatus: null,
          });
          if (isActiveResourceBatchStatus(state.batch.status)) {
            scheduleNextPoll(basePollIntervalMs);
          }
          return false;
        }
      }

      const recoversPending =
        pending !== null &&
        pending.roleId === reqRoleId &&
        pending.requestId === nextBatch.requestId;
      if (recoversPending && !isSameResourceAction(nextBatch.action, pending.action)) {
        emit({
          ...state,
          loading: false,
          error:
            "最近批次的请求号与待确认操作一致但动作参数不同，已拒绝该响应并保持重复提交锁定；请点击「按原请求号查询状态」核实。",
          errorStatus: null,
        });
        return false;
      }

      if (!shouldAcceptBatchUpdate(state.batch, nextBatch)) {
        emit({
          ...state,
          loading: false,
          pollStale: false,
          error: null,
          errorStatus: null,
        });
        if (state.batch && isActiveResourceBatchStatus(state.batch.status)) {
          scheduleNextPoll(basePollIntervalMs);
        }
        return true;
      }

      const sameBatch = previousBatchId === nextBatch.batchId;
      const becameTerminal = Boolean(
        sameBatch &&
          state.batch &&
          isActiveResourceBatchStatus(state.batch.status) &&
          isTerminalResourceBatchStatus(nextBatch.status)
      );

      emit({
        ...state,
        batch: nextBatch,
        verification: sameBatch ? state.verification : null,
        verificationStale: sameBatch ? state.verificationStale : false,
        pendingStart: recoversPending ? null : pending,
        confirmation: recoversPending ? null : state.confirmation,
        loading: false,
        pollStale: false,
        pollDelayMs: basePollIntervalMs,
        // Stale hints never survive a batch switch or a terminal transition.
        notice: recoversPending
          ? PENDING_RECOVERED_NOTICE
          : sameBatch && !becameTerminal
            ? state.notice
            : null,
        error: null,
        errorStatus: null,
        verifyError: sameBatch ? state.verifyError : null,
        verifyErrorStatus: sameBatch ? state.verifyErrorStatus : null,
      });

      if (recoversPending) {
        options.onBatchStarted?.(nextBatch);
      }
      options.onLatestResolved?.(nextBatch, {
        previousBatchId,
        recoveredPending: recoversPending,
      });
      if (isActiveResourceBatchStatus(nextBatch.status)) {
        scheduleNextPoll(basePollIntervalMs);
      } else if (becameTerminal || recoversPending) {
        options.onBatchTerminal?.(nextBatch);
      }
      return true;
    } catch (error) {
      if (disposed || sessionSeq !== mySeq || state.roleId !== reqRoleId) {
        return false;
      }
      actionAbort = null;
      if (isAbortError(error)) {
        return false;
      }
      const status = error instanceof ApiClientError ? error.status : null;
      if (status === 400 || status === 401 || status === 404) {
        clearInvisibleData(formatResourceBatchError(error, "lookup"), status);
        return false;
      }
      emit({
        ...state,
        loading: false,
        pollStale: Boolean(state.batch),
        error: formatResourceBatchError(error, "lookup"),
        errorStatus: status,
      });
      return false;
    }
  };

  const requestConfirmation = (action: ResourceAction): boolean => {
    if (disposed || !state.roleId) return false;
    if (isResourceBatchStartLocked(state)) {
      emit({
        ...state,
        notice: {
          tone: "warn",
          message:
            "当前角色已有执行中或待核实的批次，已锁定同角色重复提交。",
        },
      });
      return false;
    }

    const requestId = genRequestId();
    const parsed = ResourceBatchStartSchema.safeParse({ requestId, action });
    if (!parsed.success) {
      emit({
        ...state,
        confirmation: null,
        error: "请求参数不符合要求：请检查物品、次数（1–100）或月度补齐范围（钓鱼 0–320、竞技场 0–240 且至少一项大于 0）。",
        errorStatus: 400,
      });
      return false;
    }

    emit({
      ...state,
      confirmation: {
        roleId: state.roleId,
        requestId: parsed.data.requestId,
        action: parsed.data.action,
        label: formatResourceBatchActionLabel(parsed.data.action),
      },
      error: null,
      errorStatus: null,
      notice: null,
    });
    return true;
  };

  const cancelConfirmation = () => {
    if (disposed || !state.confirmation) return;
    emit({
      ...state,
      confirmation: null,
    });
  };

  const recoverPendingStart = async (): Promise<boolean> => {
    if (disposed || !state.roleId || !state.pendingStart) return false;
    const pending = state.pendingStart;
    if (pending.roleId !== state.roleId) return false;

    abortAll();
    const mySeq = sessionSeq;
    const controller = new AbortController();
    actionAbort = controller;

    emit({
      ...state,
      recovering: true,
      starting: false,
      verifying: false,
      verifyingBatchId: null,
      error: null,
      errorStatus: null,
    });

    try {
      const raw = await options.fetchLatest(
        pending.roleId,
        { requestId: pending.requestId },
        controller.signal
      );
      if (disposed || sessionSeq !== mySeq || state.roleId !== pending.roleId) {
        return false;
      }
      actionAbort = null;

      const validated = validateResourceBatchLookupResponse(raw, {
        roleId: pending.roleId,
        requestId: pending.requestId,
        action: pending.action,
      });
      if (!validated.ok) {
        emit({
          ...state,
          recovering: false,
          error: validated.error,
          errorStatus: null,
        });
        return false;
      }

      const recovered = validated.data.batch;
      if (recovered) {
        const sameBatch = state.batch?.batchId === recovered.batchId;
        const accepted = shouldAcceptBatchUpdate(state.batch, recovered)
          ? recovered
          : state.batch!;
        emit({
          ...state,
          batch: accepted,
          verification: sameBatch ? state.verification : null,
          verificationStale: sameBatch ? state.verificationStale : false,
          pendingStart: null,
          confirmation: null,
          recovering: false,
          pollStale: false,
          pollDelayMs: basePollIntervalMs,
          notice: PENDING_RECOVERED_NOTICE,
          error: null,
          errorStatus: null,
          verifyError: null,
          verifyErrorStatus: null,
        });
        options.onBatchStarted?.(accepted);
        if (isActiveResourceBatchStatus(accepted.status)) {
          scheduleNextPoll(basePollIntervalMs);
        } else {
          options.onBatchTerminal?.(accepted);
        }
        return true;
      }

      emit({
        ...state,
        pendingStart: { ...pending, notFoundOnce: true },
        recovering: false,
        notice: {
          tone: "warn",
          message: pending.serverAcknowledged
            ? "启动请求已收到成功状态码，服务端大概率已受理，但按原请求号暂未查到已登记批次。已保持重复提交锁定，禁止换号重发或回退到同步动作；请稍后点击「按原请求号查询状态」或「刷新最近批次」。"
            : "按原请求号暂未查到已登记批次；禁止自动换号重发或回退到同步动作。可点击「按原请求号查询状态」再次查询，确认服务端未受理后再手动解除锁定。",
        },
      });
      return false;
    } catch (error) {
      if (disposed || sessionSeq !== mySeq || state.roleId !== pending.roleId) {
        return false;
      }
      actionAbort = null;
      if (isAbortError(error)) {
        return false;
      }
      const status = error instanceof ApiClientError ? error.status : null;
      if (status === 400 || status === 401 || status === 404) {
        clearInvisibleData(formatResourceBatchError(error, "lookup"), status);
        return false;
      }
      emit({
        ...state,
        recovering: false,
        error: `按原请求号查询失败：${formatResourceBatchError(error, "lookup")}（已保持重复提交锁定，切勿换号重发）`,
        errorStatus: status,
      });
      return false;
    }
  };

  const dismissPendingStart = () => {
    if (disposed || !state.pendingStart) return;
    // A 2xx start was acknowledged by the server: never offer a re-submit path.
    if (state.pendingStart.serverAcknowledged) return;
    if (state.recovering || !state.pendingStart.notFoundOnce) return;
    emit({
      ...state,
      pendingStart: null,
      notice: null,
    });
  };

  const confirmStart = async (): Promise<boolean> => {
    if (disposed || !state.roleId) return false;
    const draft = state.confirmation;
    if (!draft || draft.roleId !== state.roleId) return false;
    if (isResourceBatchStartLocked(state)) return false;

    abortAll();
    const mySeq = sessionSeq;
    const controller = new AbortController();
    actionAbort = controller;

    emit({
      ...state,
      confirmation: null,
      starting: true,
      // A previous batch's in-flight verification is aborted by abortAll()
      // above, so its busy flag must never leak into the new batch.
      verifying: false,
      verifyingBatchId: null,
      error: null,
      errorStatus: null,
      verifyError: null,
      verifyErrorStatus: null,
      notice: null,
    });

    try {
      const raw = await options.startBatch(
        draft.roleId,
        { requestId: draft.requestId, action: draft.action },
        controller.signal
      );
      if (disposed || sessionSeq !== mySeq || state.roleId !== draft.roleId) {
        return false;
      }
      actionAbort = null;

      const validated = validateResourceBatchResponse(raw, {
        roleId: draft.roleId,
        requestId: draft.requestId,
        action: draft.action,
      });
      if (!validated.ok) {
        // 2xx with an envelope but an invalid batch: the server accepted the
        // request, so keep the lock and recover by the original requestId.
        emit({
          ...state,
          starting: false,
          pendingStart: { ...draft, notFoundOnce: false, serverAcknowledged: true },
          error: `${validated.error} 正在按原请求号查询是否已受理。`,
          errorStatus: null,
        });
        return recoverPendingStart();
      }

      const started = validated.data;
      const sameBatch = state.batch?.batchId === started.batchId;
      const accepted = shouldAcceptBatchUpdate(state.batch, started)
        ? started
        : state.batch!;
      const terminalAtStart = isTerminalResourceBatchStatus(accepted.status);

      emit({
        ...state,
        batch: accepted,
        verification: sameBatch ? state.verification : null,
        verificationStale: sameBatch ? state.verificationStale : false,
        pendingStart: null,
        starting: false,
        pollStale: false,
        pollDelayMs: basePollIntervalMs,
        notice: terminalAtStart
          ? {
              tone: accepted.status === "completed" ? "ok" : "warn",
              message:
                "批次已受理且服务端已给出终态（见下方状态与原因）；下方已按本批次定位操作回执（空回执不代表未执行）。",
            }
          : {
              tone: "info",
              message:
                "批次已受理并进入后台执行；离开或关闭页面后仍会继续执行。下方已按本批次定位操作回执（空回执不代表未执行）。",
            },
        error: null,
        errorStatus: null,
        verifyError: null,
        verifyErrorStatus: null,
      });

      options.onBatchStarted?.(accepted);
      if (isActiveResourceBatchStatus(accepted.status)) {
        scheduleNextPoll(basePollIntervalMs);
      } else {
        options.onBatchTerminal?.(accepted);
      }
      return true;
    } catch (error) {
      if (disposed || sessionSeq !== mySeq || state.roleId !== draft.roleId) {
        return false;
      }
      actionAbort = null;
      if (isAbortError(error)) {
        return false;
      }
      const status = error instanceof ApiClientError ? error.status : null;
      if (status === 401 || status === 404) {
        clearInvisibleData(formatResourceBatchError(error, "start"), status);
        return false;
      }
      if (isAmbiguousTransportError(error)) {
        const serverAcknowledged =
          error instanceof ApiClientError &&
          error.status >= 200 &&
          error.status < 300;
        emit({
          ...state,
          starting: false,
          pendingStart: { ...draft, notFoundOnce: false, serverAcknowledged },
          notice: {
            tone: "warn",
            message: serverAcknowledged
              ? "启动请求已收到成功状态码但响应正文不完整，服务端大概率已受理。已锁定同角色重复提交，正在按原请求号查询服务端状态（禁止换号重发或回退到同步动作）。"
              : "启动请求响应丢失，已锁定同角色重复提交，正在按原请求号查询服务端状态（禁止换号重发或回退到同步动作）。",
          },
          error: null,
          errorStatus: status,
        });
        return recoverPendingStart();
      }

      // Definitive rejection (400 / 403 / 409 / 429 / 503): never display another batch
      emit({
        ...state,
        starting: false,
        error: formatResourceBatchError(error, "start"),
        errorStatus: status,
      });
      return false;
    }
  };

  const pollNow = async (): Promise<boolean> => {
    if (disposed || !state.roleId || !state.batch) return false;
    if (pollInFlight) return false;

    const target = state.batch;
    if (target.roleId !== state.roleId) return false;

    clearPollTimer();
    const mySession = sessionSeq;
    pollSeq += 1;
    const myPoll = pollSeq;
    const controller = new AbortController();
    pollAbort = controller;
    pollInFlight = true;

    emit({
      ...state,
      polling: true,
    });

    try {
      const raw = await options.fetchById(
        target.roleId,
        target.batchId,
        controller.signal
      );
      if (
        disposed ||
        sessionSeq !== mySession ||
        pollSeq !== myPoll ||
        state.roleId !== target.roleId ||
        state.batch?.batchId !== target.batchId
      ) {
        return false;
      }
      pollAbort = null;
      pollInFlight = false;

      const validated = validateResourceBatchResponse(raw, {
        roleId: target.roleId,
        batchId: target.batchId,
        requestId: target.requestId,
        action: target.action,
        startedAt: target.startedAt,
      });
      if (!validated.ok) {
        const nextDelay = Math.min(
          RESOURCE_BATCH_BACKOFF_MAX_MS,
          Math.max(RESOURCE_BATCH_BACKOFF_MIN_MS, state.pollDelayMs + 2000)
        );
        emit({
          ...state,
          polling: false,
          pollStale: true,
          pollDelayMs: nextDelay,
          error: `${validated.error} 当前展示为最后一次有效结果（状态待刷新）。`,
          errorStatus: null,
        });
        if (state.batch && isActiveResourceBatchStatus(state.batch.status)) {
          scheduleNextPoll(nextDelay);
        }
        return false;
      }

      const incoming = validated.data;
      const prevBatch = state.batch;
      if (!shouldAcceptBatchUpdate(prevBatch, incoming)) {
        // Ignore stale / lower-version / regressive status response
        emit({
          ...state,
          polling: false,
        });
        if (prevBatch && isActiveResourceBatchStatus(prevBatch.status)) {
          scheduleNextPoll(basePollIntervalMs);
        }
        return false;
      }

      const becameTerminal =
        isActiveResourceBatchStatus(prevBatch.status) &&
        isTerminalResourceBatchStatus(incoming.status);

      emit({
        ...state,
        batch: incoming,
        polling: false,
        pollStale: false,
        pollDelayMs: basePollIntervalMs,
        error: null,
        errorStatus: null,
        notice:
          becameTerminal
            ? null
            : incoming.status === "stopping"
              ? {
                  tone: "warn",
                  message:
                    "正在停止：已禁止发起下一组消耗，正在等待当前已发出的一组回读收尾。",
                }
              : state.notice,
      });

      if (isActiveResourceBatchStatus(incoming.status)) {
        scheduleNextPoll(basePollIntervalMs);
      } else if (becameTerminal) {
        options.onBatchTerminal?.(incoming);
      }
      return true;
    } catch (error) {
      if (
        disposed ||
        sessionSeq !== mySession ||
        pollSeq !== myPoll ||
        state.roleId !== target.roleId ||
        state.batch?.batchId !== target.batchId
      ) {
        return false;
      }
      pollAbort = null;
      pollInFlight = false;
      if (isAbortError(error)) {
        return false;
      }
      const status = error instanceof ApiClientError ? error.status : null;
      if (status === 401 || status === 404) {
        clearInvisibleData(formatResourceBatchError(error, "poll"), status);
        return false;
      }

      const nextDelay =
        status === 429
          ? Math.min(
              RESOURCE_BATCH_BACKOFF_MAX_MS,
              Math.max(RESOURCE_BATCH_BACKOFF_MIN_MS, state.pollDelayMs * 2)
            )
          : Math.min(
              RESOURCE_BATCH_BACKOFF_MAX_MS,
              Math.max(RESOURCE_BATCH_BACKOFF_MIN_MS, state.pollDelayMs + 2000)
            );

      emit({
        ...state,
        polling: false,
        pollStale: true,
        pollDelayMs: nextDelay,
        error: formatResourceBatchError(error, "poll"),
        errorStatus: status,
      });

      if (state.batch && isActiveResourceBatchStatus(state.batch.status)) {
        scheduleNextPoll(nextDelay);
      }
      return false;
    }
  };

  const stopCurrentBatch = async (): Promise<boolean> => {
    if (disposed || !state.roleId || !state.batch || state.stopping) {
      return false;
    }
    const target = state.batch;
    if (target.roleId !== state.roleId || target.status !== "running") {
      return false;
    }

    // Abort any in-flight poll so an older poll response won't race stop
    abortPoll();
    const mySession = sessionSeq;
    const controller = new AbortController();
    actionAbort = controller;

    emit({
      ...state,
      stopping: true,
      polling: false,
      error: null,
      errorStatus: null,
    });

    try {
      const raw = await options.stopBatch(
        target.roleId,
        target.batchId,
        controller.signal
      );
      if (
        disposed ||
        sessionSeq !== mySession ||
        state.roleId !== target.roleId ||
        state.batch?.batchId !== target.batchId
      ) {
        return false;
      }
      actionAbort = null;

      const validated = validateResourceBatchResponse(raw, {
        roleId: target.roleId,
        batchId: target.batchId,
        requestId: target.requestId,
        action: target.action,
        startedAt: target.startedAt,
      });
      if (!validated.ok) {
        emit({
          ...state,
          stopping: false,
          error: `${validated.error} 正在重查该批次状态。`,
          errorStatus: null,
        });
        return pollNow();
      }

      const updated = validated.data;
      const accepted = shouldAcceptBatchUpdate(state.batch, updated)
        ? updated
        : state.batch!;
      const becameTerminal = isTerminalResourceBatchStatus(accepted.status);

      emit({
        ...state,
        batch: accepted,
        stopping: false,
        pollStale: false,
        pollDelayMs: basePollIntervalMs,
        notice:
          accepted.status === "stopping"
            ? {
                tone: "warn",
                message:
                  "正在停止：已禁止发起下一组消耗，正在等待当前已发出的一组回读收尾。",
              }
            : becameTerminal
              ? {
                  tone: accepted.status === "completed" ? "ok" : "warn",
                  message:
                    accepted.status === "completed"
                      ? "停止请求抵达时末组已发出且全部核实完成。"
                      : "批次已停止，未发送次数不会自动续跑。",
                }
              : null,
        error: null,
        errorStatus: null,
      });

      if (isActiveResourceBatchStatus(accepted.status)) {
        scheduleNextPoll(basePollIntervalMs);
      } else {
        options.onBatchTerminal?.(accepted);
      }
      return true;
    } catch (error) {
      if (
        disposed ||
        sessionSeq !== mySession ||
        state.roleId !== target.roleId ||
        state.batch?.batchId !== target.batchId
      ) {
        return false;
      }
      actionAbort = null;
      if (isAbortError(error)) {
        return false;
      }
      const status = error instanceof ApiClientError ? error.status : null;
      if (status === 401 || status === 404) {
        clearInvisibleData(formatResourceBatchError(error, "stop"), status);
        return false;
      }

      emit({
        ...state,
        stopping: false,
        error: `${formatResourceBatchError(error, "stop")} 正在先重查原批次最新状态。`,
        errorStatus: status,
      });

      // On stop timeout / transport failure, immediately re-query original batch!
      if (isAmbiguousTransportError(error)) {
        const rechecked = await pollNow();
        if (
          rechecked &&
          !disposed &&
          sessionSeq === mySession &&
          state.batch?.batchId === target.batchId &&
          state.batch.status === "running"
        ) {
          emit({
            ...state,
            notice: {
              tone: "warn",
              message:
                "停止请求曾超时，已重查原批次；当前仍处于执行中，如需中止请再次点击「停止」。",
            },
          });
        }
        return rechecked;
      }
      if (state.batch && isActiveResourceBatchStatus(state.batch.status)) {
        scheduleNextPoll(basePollIntervalMs);
      }
      return false;
    }
  };

  const verifyCurrentBatch = async (): Promise<boolean> => {
    if (disposed || !state.roleId || !state.batch) {
      return false;
    }
    const target = state.batch;
    // Verification busy state is owned by a specific batch.
    if (state.verifying && state.verifyingBatchId === target.batchId) {
      return false;
    }
    if (
      target.roleId !== state.roleId ||
      !isTerminalResourceBatchStatus(target.status)
    ) {
      return false;
    }

    const mySession = sessionSeq;
    const controller = new AbortController();
    actionAbort = controller;

    emit({
      ...state,
      verifying: true,
      verifyingBatchId: target.batchId,
      // Previous result stays visible only as "last successful" while re-checking.
      verificationStale: state.verification?.batchId === target.batchId,
      verifyError: null,
      verifyErrorStatus: null,
    });

    try {
      const raw = await options.verifyBatch(
        target.roleId,
        target.batchId,
        controller.signal
      );
      if (
        disposed ||
        sessionSeq !== mySession ||
        state.roleId !== target.roleId ||
        state.batch?.batchId !== target.batchId
      ) {
        return false;
      }
      actionAbort = null;

      const validated = validateResourceBatchVerificationResponse(raw, target);
      if (!validated.ok) {
        emit({
          ...state,
          verifying: false,
          verifyingBatchId: null,
          verificationStale: state.verification !== null,
          verifyError: validated.error,
          verifyErrorStatus: null,
        });
        return false;
      }

      emit({
        ...state,
        verification: validated.data,
        verificationStale: false,
        verifying: false,
        verifyingBatchId: null,
        verifyError: null,
        verifyErrorStatus: null,
      });
      return true;
    } catch (error) {
      if (
        disposed ||
        sessionSeq !== mySession ||
        state.roleId !== target.roleId ||
        state.batch?.batchId !== target.batchId
      ) {
        return false;
      }
      actionAbort = null;
      if (isAbortError(error)) {
        return false;
      }
      const status = error instanceof ApiClientError ? error.status : null;
      if (status === 401 || status === 404) {
        clearInvisibleData(formatResourceBatchError(error, "verify"), status);
        return false;
      }
      // Keep original batch intact; an older verification is only "last successful".
      emit({
        ...state,
        verifying: false,
        verifyingBatchId: null,
        verificationStale: state.verification !== null,
        verifyError: formatResourceBatchError(error, "verify"),
        verifyErrorStatus: status,
      });
      return false;
    }
  };

  const setRole = async (nextRoleId: string): Promise<boolean> => {
    if (disposed) return false;
    abortAll();
    emit(createInitialResourceBatchState(nextRoleId));
    if (!nextRoleId) return false;
    return loadLatest();
  };

  const dispose = () => {
    disposed = true;
    abortAll();
    state = createInitialResourceBatchState(state.roleId);
  };

  return {
    getState: () => state,
    setRole,
    loadLatest,
    requestConfirmation,
    cancelConfirmation,
    confirmStart,
    recoverPendingStart,
    dismissPendingStart,
    pollNow,
    stopCurrentBatch,
    verifyCurrentBatch,
    dispose,
  };
}
