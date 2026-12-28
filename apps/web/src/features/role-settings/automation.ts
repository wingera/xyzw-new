import {
  AutomationApprovalKeySchema,
  AutomationCostKeySchema,
  AutomationKeySchema,
  AutomationOptionsSchema,
  DailyExtrasSchema,
  ExtraMarketItemSchema,
  UpdateAutomationApprovalSchema,
  automationModule,
  automationParent,
  type AutomationApproval,
  type AutomationApprovalKey,
  type AutomationCheck,
  type AutomationGrant,
  type AutomationKey,
  type AutomationModule,
  type AutomationOptions,
  type DailyExtras,
  type DailyExtrasPreview,
  type TorchPreview,
  type UpdateAutomationApproval,
} from "@xyzw/contracts";
import { ApiClientError } from "@/lib/api-client";
import { getSettingLabel } from "./dependencies";

export const ALL_AUTOMATION_KEYS: readonly AutomationKey[] =
  AutomationKeySchema.options;

export const ALL_APPROVAL_KEYS: readonly AutomationApprovalKey[] =
  AutomationApprovalKeySchema.options;

const COST_KEY_SET = new Set<string>(AutomationCostKeySchema.options);

export const AUTOMATION_MODULE_LABELS: Readonly<
  Record<AutomationModule, string>
> = {
  "daily-tasks": "日常任务模块",
  "camp-challenge": "营地挑战模块",
  "apex-challenge": "逐鹿盐山模块",
};

export const AUTOMATION_CHECK_STATUS_META: Readonly<
  Record<
    AutomationCheck["status"],
    { label: string; tone: "ok" | "neutral" | "warn" | "danger" | "accent" }
  >
> = {
  ready: { label: "本次条件满足", tone: "ok" },
  disabled: { label: "开关未开", tone: "neutral" },
  needs_approval: { label: "军团目标待核对", tone: "warn" },
  over_limit: { label: "超出设定上限", tone: "danger" },
  unavailable: { label: "条件未满足", tone: "neutral" },
  incomplete: { label: "缺少可靠依据", tone: "warn" },
  attempted: { label: "本周期已尝试", tone: "accent" },
};

export const TORCH_OPTIONS = [
  {
    itemId: 1008 as const,
    label: "木材火把",
    minLevel: 1,
    durationLabel: "10 分钟（600 秒）",
  },
  {
    itemId: 1009 as const,
    label: "青铜火把",
    minLevel: 50,
    durationLabel: "20 分钟（1200 秒）",
  },
  {
    itemId: 1010 as const,
    label: "咸神火把",
    minLevel: 100,
    durationLabel: "30 分钟（1800 秒）",
  },
] as const;

export const PUSH_TORCH_ENTRY_SUMMARY =
  "推图卡槽默认关闭，启用后按已核实的对手匹配；推图自动火把（B2）默认关闭，在设置页配置火把类型后生效（跨类型每日上限 1 次，改普通设置不失效）。「通用阵容设置」中的默认阵容仅用于阵容检查调度模块，点击跳转不会启动推图、切换卡槽或消耗资源。切换失败、等待期间配置或阵容变化、断线及主动停止均请手动核对当前卡槽。";

export type TorchApprovalDisplayState =
  | { kind: "loading"; badgeLabel: string; tone: "neutral" }
  | { kind: "error"; badgeLabel: string; tone: "danger"; errorMessage: string }
  | { kind: "disabled"; badgeLabel: string; tone: "neutral" }
  | {
      kind: "enabled";
      badgeLabel: string;
      tone: "ok";
      itemId: 1008 | 1009 | 1010;
      maxPerDay: number;
    };

export function resolveTorchApprovalDisplay(input: {
  loading: boolean;
  error: string | null;
  approval: AutomationApproval | null;
}): TorchApprovalDisplayState {
  if (input.loading) {
    return { kind: "loading", badgeLabel: "读取授权中...", tone: "neutral" };
  }
  if (input.error) {
    return {
      kind: "error",
      badgeLabel: "授权读取失败",
      tone: "danger",
      errorMessage: input.error,
    };
  }
  if (!input.approval) {
    return { kind: "loading", badgeLabel: "待核对授权", tone: "neutral" };
  }
  const torch = input.approval.options["push.torch"];
  if (!torch) {
    return { kind: "disabled", badgeLabel: "当前关闭", tone: "neutral" };
  }
  const label =
    TORCH_OPTIONS.find((t) => t.itemId === torch.itemId)?.label ??
    `#${torch.itemId}`;
  return {
    kind: "enabled",
    badgeLabel: `${label} · 每日上限 ${torch.maxPerDay} 次`,
    tone: "ok",
    itemId: torch.itemId,
    maxPerDay: torch.maxPerDay,
  };
}

export const TORCH_STATUS_META: Readonly<
  Record<
    TorchPreview["status"],
    { label: string; tone: "ok" | "accent" | "warn" | "neutral" | "danger" }
  >
> = {
  ready: { label: "具备使用条件", tone: "ok" },
  active: { label: "火把生效中", tone: "accent" },
  empty: { label: "库存不足", tone: "warn" },
  locked: { label: "未达主线关卡", tone: "neutral" },
  attempted: { label: "今日已尝试", tone: "accent" },
  incomplete: { label: "数据或版本不明", tone: "warn" },
};

export const DAILY_EXTRA_META = {
  "daily.arenaPass": {
    label: "竞技场通行证领奖",
    hint: "核对竞技场通行证 1、28 天周期、物品 4203 经验与逐档状态；只领现有资格，不购买通行证或等级。",
  },
  "daily.hangupExtend": {
    label: "挂机自动加钟",
    hint: "1–4 次/日（上海日）。挂机计时有效时逐次加钟，起始时间变化或时长无增加即停，独立于领取挂机奖励。",
  },
  "daily.monthlyArena": {
    label: "月度竞技场自动补齐",
    hint: "1–10 次/日（目标 240）。仅在上海 06:00–22:00 前按当月天数折算目标，使用当前阵容、绝不买券。",
  },
} as const;

export const DAILY_EXTRA_STATUS_META: Readonly<
  Record<
    DailyExtrasPreview["items"][number]["status"],
    { label: string; tone: "ok" | "neutral" | "warn" | "accent" }
  >
> = {
  ready: { label: "可规划执行", tone: "ok" },
  unavailable: { label: "条件未满足", tone: "neutral" },
  incomplete: { label: "数据不明", tone: "warn" },
  attempted: { label: "今日已尝试", tone: "accent" },
};

export const EXTRA_MARKET_ITEM_LABELS: Readonly<
  Record<(typeof ExtraMarketItemSchema.options)[number], string>
> = {
  gold: "黄金宝箱",
  platinum: "铂金宝箱",
  recruit: "招募令",
  redShard: "红色万能碎片",
  orangeShard: "橙色万能碎片",
  purpleShard: "紫色万能碎片",
  nightmare: "梦魇晶石",
  rod: "普通鱼竿",
  goldRod: "黄金鱼竿",
  arenaTicket: "竞技场挑战券",
  whiteJade: "白玉",
  colorJade: "彩玉",
  wrench: "万能扳手",
};

export const EXTRA_MARKET_ITEM_OPTIONS = ExtraMarketItemSchema.options.map(
  (value) => ({
    value,
    label: EXTRA_MARKET_ITEM_LABELS[value],
  })
);

export interface GrantDraftEntry {
  enabled: boolean;
  maxCostInput: string;
  legionIdInput: string;
}

export interface AutomationOptionsDraft {
  pushTorchItemId: "" | "1008" | "1009" | "1010";
  arenaPass: boolean;
  hangupExtendEnabled: boolean;
  hangupExtendMaxPerDay: string;
  monthlyArenaEnabled: boolean;
  monthlyArenaMaxPerDay: string;
  woodenChestBatch10: boolean;
  quizFromGameTable: boolean;
  campFormationCurrent: boolean;
  lampSlot: "" | "5" | "6";
  deepSeaSlot: "" | "5" | "6";
  bmFallbackEnabled: boolean;
  bmFallbackItem: (typeof ExtraMarketItemSchema.options)[number];
  bmFallbackMaxCost: string;
}

export interface AutomationDraftBase {
  roleId: string;
  updatedAt: string;
  settingsUpdatedAt: string;
  gameRoleId: string | null;
}

export interface AutomationDraft {
  base: AutomationDraftBase;
  grants: Record<AutomationApprovalKey, GrantDraftEntry>;
  options: AutomationOptionsDraft;
}

export interface ApprovalDriftSummary {
  hasDrift: boolean;
  roleChanged: boolean;
  approvalChanged: boolean;
  settingsChanged: boolean;
  gameRoleIdChanged: boolean;
  reasons: string[];
}

export interface ReconcileApprovalResult {
  nextApproval: AutomationApproval;
  nextDraft: AutomationDraft;
  drift: ApprovalDriftSummary;
  requiresExplicitReload: boolean;
  autoReloaded: boolean;
  notice: string | null;
}

export type EffectiveApprovalStatus =
  | "loading"
  | "error"
  | "drifted"
  | "synced";

export interface EffectiveApprovalSummary {
  status: EffectiveApprovalStatus;
  grantsCount: number | null;
  optionsCount: number | null;
  grantedKeys: ReadonlySet<string>;
  isDrifted: boolean;
}

export function resolveEffectiveApprovalSummary(input: {
  roleId: string | null;
  roleSettingsUpdatedAt: string | null;
  approval: AutomationApproval | null;
  loading: boolean;
  loadError: string | null;
}): EffectiveApprovalSummary {
  const emptySet: ReadonlySet<string> = new Set();
  if (input.loadError) {
    return {
      status: "error",
      grantsCount: null,
      optionsCount: null,
      grantedKeys: emptySet,
      isDrifted: false,
    };
  }
  if (!input.roleId || !input.approval || input.approval.roleId !== input.roleId) {
    return {
      status: "loading",
      grantsCount: null,
      optionsCount: null,
      grantedKeys: emptySet,
      isDrifted: false,
    };
  }
  if (
    input.roleSettingsUpdatedAt !== null &&
    input.approval.settingsUpdatedAt !== input.roleSettingsUpdatedAt
  ) {
    return {
      status: "drifted",
      grantsCount: null,
      optionsCount: null,
      grantedKeys: emptySet,
      isDrifted: true,
    };
  }
  if (input.loading) {
    return {
      status: "loading",
      grantsCount: null,
      optionsCount: null,
      grantedKeys: emptySet,
      isDrifted: false,
    };
  }
  return {
    status: "synced",
    grantsCount: input.approval.grants.length,
    optionsCount: Object.keys(input.approval.options).length,
    grantedKeys: new Set(input.approval.grants.map((g) => g.key)),
    isDrifted: false,
  };
}

export function createDraftFromApproval(
  approval: AutomationApproval
): AutomationDraft {
  const grantByKey = new Map<AutomationApprovalKey, AutomationGrant>();
  for (const grant of approval.grants) {
    grantByKey.set(grant.key, grant);
  }

  const grants = {} as Record<AutomationApprovalKey, GrantDraftEntry>;
  for (const key of ALL_APPROVAL_KEYS) {
    const existing = grantByKey.get(key);
    if (!existing) {
      grants[key] = {
        enabled: false,
        maxCostInput: key === "club.monthlyCheer" ? "1" : "",
        legionIdInput: "",
      };
    } else if (existing.key === "club.campSignup") {
      grants[key] = {
        enabled: true,
        maxCostInput: "",
        legionIdInput: existing.legionId,
      };
    } else if (existing.key === "club.monthlyCheer") {
      grants[key] = {
        enabled: true,
        maxCostInput: "1",
        legionIdInput: existing.legionId,
      };
    } else {
      grants[key] = {
        enabled: true,
        maxCostInput: String(existing.maxCost),
        legionIdInput: "",
      };
    }
  }

  const opts = approval.options;
  return {
    base: {
      roleId: approval.roleId,
      updatedAt: approval.updatedAt,
      settingsUpdatedAt: approval.settingsUpdatedAt,
      gameRoleId: approval.gameRoleId,
    },
    grants,
    options: {
      pushTorchItemId: opts["push.torch"]
        ? (String(opts["push.torch"].itemId) as "1008" | "1009" | "1010")
        : "",
      arenaPass: opts["daily.arenaPass"] === true,
      hangupExtendEnabled: Boolean(opts["daily.hangupExtend"]),
      hangupExtendMaxPerDay: opts["daily.hangupExtend"]
        ? String(opts["daily.hangupExtend"].maxPerDay)
        : "2",
      monthlyArenaEnabled: Boolean(opts["daily.monthlyArena"]),
      monthlyArenaMaxPerDay: opts["daily.monthlyArena"]
        ? String(opts["daily.monthlyArena"].maxPerDay)
        : "5",
      woodenChestBatch10: opts["daily.woodenChestBatchSize"] !== 3,
      quizFromGameTable: opts["living.quizFromGameTable"] === true,
      campFormationCurrent: opts["club.campFormation"] === "current",
      lampSlot: opts["dungeon.lampSlot"] ?? "",
      deepSeaSlot: opts["dungeon.deepSeaSlot"] ?? "",
      bmFallbackEnabled: Boolean(opts["daily.blackMarketFallbackItem"]),
      bmFallbackItem: opts["daily.blackMarketFallbackItem"]?.item ?? "gold",
      bmFallbackMaxCost: opts["daily.blackMarketFallbackItem"]
        ? String(opts["daily.blackMarketFallbackItem"].maxCost)
        : "500",
    },
  };
}

export function isDraftBoundToApproval(
  draft: AutomationDraft,
  approval: AutomationApproval
): boolean {
  return (
    draft.base.roleId === approval.roleId &&
    draft.base.updatedAt === approval.updatedAt &&
    draft.base.settingsUpdatedAt === approval.settingsUpdatedAt &&
    draft.base.gameRoleId === approval.gameRoleId
  );
}

export function isDraftEditedFromApproval(
  draft: AutomationDraft,
  baseline: AutomationApproval
): boolean {
  const clean = createDraftFromApproval(baseline);
  for (const key of ALL_APPROVAL_KEYS) {
    const a = draft.grants[key];
    const b = clean.grants[key];
    if (
      a.enabled !== b.enabled ||
      a.maxCostInput.trim() !== b.maxCostInput.trim() ||
      a.legionIdInput.trim() !== b.legionIdInput.trim()
    ) {
      return true;
    }
  }
  const ao = draft.options;
  const bo = clean.options;
  return (
    ao.pushTorchItemId !== bo.pushTorchItemId ||
    ao.arenaPass !== bo.arenaPass ||
    ao.hangupExtendEnabled !== bo.hangupExtendEnabled ||
    ao.hangupExtendMaxPerDay.trim() !== bo.hangupExtendMaxPerDay.trim() ||
    ao.monthlyArenaEnabled !== bo.monthlyArenaEnabled ||
    ao.monthlyArenaMaxPerDay.trim() !== bo.monthlyArenaMaxPerDay.trim() ||
    ao.woodenChestBatch10 !== bo.woodenChestBatch10 ||
    ao.quizFromGameTable !== bo.quizFromGameTable ||
    ao.campFormationCurrent !== bo.campFormationCurrent ||
    ao.lampSlot !== bo.lampSlot ||
    ao.deepSeaSlot !== bo.deepSeaSlot ||
    ao.bmFallbackEnabled !== bo.bmFallbackEnabled ||
    ao.bmFallbackItem !== bo.bmFallbackItem ||
    ao.bmFallbackMaxCost.trim() !== bo.bmFallbackMaxCost.trim()
  );
}

export function detectApprovalDrift(
  base: AutomationDraftBase,
  fresh: AutomationApproval
): ApprovalDriftSummary {
  const roleChanged = base.roleId !== fresh.roleId;
  const gameRoleIdChanged = base.gameRoleId !== fresh.gameRoleId;
  const approvalChanged = base.updatedAt !== fresh.updatedAt;
  const settingsChanged = base.settingsUpdatedAt !== fresh.settingsUpdatedAt;

  const reasons: string[] = [];
  if (roleChanged) {
    reasons.push("当前角色已切换");
  }
  if (gameRoleIdChanged) {
    reasons.push(
      `游戏角色身份变化（${base.gameRoleId ?? "待核实"} → ${fresh.gameRoleId ?? "待核实"}）`
    );
  }
  if (approvalChanged) {
    reasons.push(
      "服务端授权记录已更新（可能已在另一端撤回授权、调低额度或修改扩展选项）"
    );
  }
  if (settingsChanged) {
    reasons.push("角色任务设置版本已更新");
  }

  return {
    hasDrift:
      roleChanged || gameRoleIdChanged || approvalChanged || settingsChanged,
    roleChanged,
    approvalChanged,
    settingsChanged,
    gameRoleIdChanged,
    reasons,
  };
}

/**
 * Reconcile a freshly fetched server approval snapshot without ever
 * rebinding a stale draft onto a newer server version or changed identity.
 */
export function reconcileApprovalSnapshot(
  prevApproval: AutomationApproval | null,
  prevDraft: AutomationDraft | null,
  freshApproval: AutomationApproval,
  source: "preview" | "settings_drift" = "preview"
): ReconcileApprovalResult {
  if (!prevApproval || !prevDraft) {
    return {
      nextApproval: freshApproval,
      nextDraft: createDraftFromApproval(freshApproval),
      drift: {
        hasDrift: false,
        roleChanged: false,
        approvalChanged: false,
        settingsChanged: false,
        gameRoleIdChanged: false,
        reasons: [],
      },
      requiresExplicitReload: false,
      autoReloaded: false,
      notice: null,
    };
  }

  const drift = detectApprovalDrift(prevDraft.base, freshApproval);
  if (!drift.hasDrift) {
    return {
      nextApproval: freshApproval,
      nextDraft: prevDraft,
      drift,
      requiresExplicitReload: false,
      autoReloaded: false,
      notice: null,
    };
  }

  if (drift.roleChanged) {
    return {
      nextApproval: freshApproval,
      nextDraft: createDraftFromApproval(freshApproval),
      drift,
      requiresExplicitReload: false,
      autoReloaded: true,
      notice: "检测到角色已切换，已重载当前角色的最新服务端授权状态。",
    };
  }

  const wasBoundToPrev = isDraftBoundToApproval(prevDraft, prevApproval);
  const edited = !wasBoundToPrev || isDraftEditedFromApproval(prevDraft, prevApproval);
  const triggerPrefix =
    source === "settings_drift"
      ? "角色设置更新后检测到服务端状态变化"
      : "试算后检测到服务端状态变化";

  if (edited) {
    // Keep the stale draft bound to its original base so save stays blocked
    // until the user explicitly reloads the latest server state and re-reviews.
    return {
      nextApproval: freshApproval,
      nextDraft: prevDraft,
      drift,
      requiresExplicitReload: true,
      autoReloaded: false,
      notice: `${triggerPrefix}：${drift.reasons.join("；")}。当前表单草稿基于旧版本生成，已禁止直接以新版本提交旧授权；请点击「重载最新授权」加载最新状态并重新核对。`,
    };
  }

  const onlyInitialIdentityVerified =
    drift.gameRoleIdChanged &&
    prevDraft.base.gameRoleId === null &&
    freshApproval.gameRoleId !== null &&
    !drift.approvalChanged &&
    !drift.settingsChanged;

  return {
    nextApproval: freshApproval,
    nextDraft: createDraftFromApproval(freshApproval),
    drift,
    requiresExplicitReload: false,
    autoReloaded: true,
    notice: onlyInitialIdentityVerified
      ? `已核实当前角色游戏身份（ID ${freshApproval.gameRoleId}），面板已同步最新授权版本，请核对后再配置保存。`
      : `${triggerPrefix}：${drift.reasons.join("；")}。面板已按最新服务端状态重载（当前已授权 ${freshApproval.grants.length} 项、扩展选项 ${Object.keys(freshApproval.options).length} 项），旧版本草稿已作废，请重新核对后再操作。`,
  };
}

export function reconcileApprovalAfterPreview(
  prevApproval: AutomationApproval | null,
  prevDraft: AutomationDraft | null,
  freshApproval: AutomationApproval
): ReconcileApprovalResult {
  return reconcileApprovalSnapshot(prevApproval, prevDraft, freshApproval, "preview");
}

function parseStrictPositiveInt(
  raw: string,
  min: number,
  max: number
): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < min || num > max) return null;
  return num;
}

const NUMERIC_ID_RE = /^[1-9]\d{0,30}$/;

export function buildDailyExtrasPreviewDraft(
  options: AutomationOptionsDraft
): { ok: true; draft: DailyExtras } | { ok: false; error: string } {
  const draft: DailyExtras = {};
  if (options.arenaPass) {
    draft["daily.arenaPass"] = true;
  }
  if (options.hangupExtendEnabled) {
    const maxPerDay = parseStrictPositiveInt(options.hangupExtendMaxPerDay, 1, 4);
    if (maxPerDay === null) {
      return {
        ok: false,
        error: "挂机自动加钟每日上限须为 1 至 4 的整数。",
      };
    }
    draft["daily.hangupExtend"] = { maxPerDay };
  }
  if (options.monthlyArenaEnabled) {
    const maxPerDay = parseStrictPositiveInt(
      options.monthlyArenaMaxPerDay,
      1,
      10
    );
    if (maxPerDay === null) {
      return {
        ok: false,
        error: "月度竞技场每日上限须为 1 至 10 的整数。",
      };
    }
    draft["daily.monthlyArena"] = { maxPerDay, monthlyTarget: 240 };
  }
  if (Object.keys(draft).length === 0) {
    return {
      ok: false,
      error: "请至少勾选 1 项扩展日常任务后再发起试算。",
    };
  }
  const parsed = DailyExtrasSchema.safeParse(draft);
  if (!parsed.success) {
    return { ok: false, error: "扩展日常试算草稿不符合契约要求。" };
  }
  return { ok: true, draft: parsed.data };
}

export function buildUpdateAutomationPayload(
  draft: AutomationDraft,
  approval: AutomationApproval
):
  | { ok: true; payload: UpdateAutomationApproval }
  | { ok: false; errors: string[] } {
  if (!isDraftBoundToApproval(draft, approval)) {
    const drift = detectApprovalDrift(draft.base, approval);
    const reasonText =
      drift.reasons.length > 0 ? `（${drift.reasons.join("；")}）` : "";
    return {
      ok: false,
      errors: [
        `当前草稿基于旧版授权、设置或游戏身份生成${reasonText}，禁止直接以新版本提交旧授权；请先重载最新授权并重新核对后再保存。`,
      ],
    };
  }

  const errors: string[] = [];
  const grants: AutomationGrant[] = [];

  for (const key of ALL_APPROVAL_KEYS) {
    const row = draft.grants[key];
    if (!row?.enabled) continue;
    const label = getSettingLabel(key);
    if (key === "club.campSignup") {
      const legionId = row.legionIdInput.trim();
      if (!NUMERIC_ID_RE.test(legionId)) {
        errors.push(`「${label}」需要填写有效的正整数军团 ID。`);
      } else {
        grants.push({ key: "club.campSignup", legionId });
      }
    } else if (key === "club.monthlyCheer") {
      const legionId = row.legionIdInput.trim();
      if (!NUMERIC_ID_RE.test(legionId)) {
        errors.push(`「${label}」需要填写有效的正整数目标军团 ID。`);
      } else {
        grants.push({ key: "club.monthlyCheer", legionId, maxCost: 1 });
      }
    } else if (COST_KEY_SET.has(key)) {
      const maxCost = parseStrictPositiveInt(row.maxCostInput, 1, 1_000_000);
      if (maxCost === null) {
        errors.push(
          `「${label}」授权额度上限须为 1 至 1,000,000 之间的正整数。`
        );
      } else {
        grants.push({
          key: key as (typeof AutomationCostKeySchema.options)[number],
          maxCost,
        });
      }
    }
  }

  const options: AutomationOptions = {};
  const o = draft.options;
  if (o.pushTorchItemId) {
    options["push.torch"] = {
      itemId: Number(o.pushTorchItemId) as 1008 | 1009 | 1010,
      maxPerDay: 1,
    };
  }
  if (o.arenaPass) {
    options["daily.arenaPass"] = true;
  }
  if (o.hangupExtendEnabled) {
    const maxPerDay = parseStrictPositiveInt(o.hangupExtendMaxPerDay, 1, 4);
    if (maxPerDay === null) {
      errors.push("挂机自动加钟每日上限须为 1 至 4 的整数。");
    } else {
      options["daily.hangupExtend"] = { maxPerDay };
    }
  }
  if (o.monthlyArenaEnabled) {
    const maxPerDay = parseStrictPositiveInt(o.monthlyArenaMaxPerDay, 1, 10);
    if (maxPerDay === null) {
      errors.push("月度竞技场每日上限须为 1 至 10 的整数。");
    } else {
      options["daily.monthlyArena"] = { maxPerDay, monthlyTarget: 240 };
    }
  }
  if (!o.woodenChestBatch10) {
    options["daily.woodenChestBatchSize"] = 3;
  } else if (approval.options["daily.woodenChestBatchSize"] === 10) {
    options["daily.woodenChestBatchSize"] = 10;
  }
  if (o.quizFromGameTable) options["living.quizFromGameTable"] = true;
  if (o.campFormationCurrent) options["club.campFormation"] = "current";
  if (o.lampSlot === "5" || o.lampSlot === "6") options["dungeon.lampSlot"] = o.lampSlot;
  if (o.deepSeaSlot === "5" || o.deepSeaSlot === "6") options["dungeon.deepSeaSlot"] = o.deepSeaSlot;
  if (o.bmFallbackEnabled) {
    const maxCost = parseStrictPositiveInt(o.bmFallbackMaxCost, 1, 2500);
    if (maxCost === null) {
      errors.push("黑市兜底商品金砖上限须为 1 至 2,500 的正整数。");
    } else {
      options["daily.blackMarketFallbackItem"] = {
        item: o.bmFallbackItem,
        maxCost,
      };
    }
  }

  const hasAny = grants.length > 0 || Object.keys(options).length > 0;
  if (hasAny && approval.gameRoleId === null) {
    errors.push(
      "当前角色尚未确认游戏角色 ID，无法保存授权或扩展选项；请先执行一次只读试算并重新读取授权版本。"
    );
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const optionsCheck = AutomationOptionsSchema.safeParse(options);
  if (!optionsCheck.success) {
    return { ok: false, errors: ["扩展选项不符合共享契约，请检查各项配置。"] };
  }

  const candidate: UpdateAutomationApproval = {
    expectedUpdatedAt: draft.base.updatedAt,
    expectedSettingsUpdatedAt: draft.base.settingsUpdatedAt,
    expectedGameRoleId: draft.base.gameRoleId,
    grants,
    options: optionsCheck.data,
  };

  const parsed = UpdateAutomationApprovalSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, errors: ["授权保存请求不符合共享契约，请核对后重试。"] };
  }

  return { ok: true, payload: parsed.data };
}

export function buildRevokeAllAutomationPayload(
  approval: AutomationApproval
): UpdateAutomationApproval {
  return UpdateAutomationApprovalSchema.parse({
    expectedUpdatedAt: approval.updatedAt,
    expectedSettingsUpdatedAt: approval.settingsUpdatedAt,
    expectedGameRoleId: approval.gameRoleId,
    grants: [],
    options: {},
  });
}

export function formatAutomationExpense(
  expense: AutomationCheck["expense"]
): string {
  if (!expense) return "无报价支出（不代表免费）";
  const unit =
    expense.currency === "diamond" ? "金砖" : `物品 #${expense.itemId}`;
  return `需 ${expense.amount.toLocaleString()} ${unit}（当前余额 ${expense.balance.toLocaleString()}）`;
}

export function describeAutomationKeyMeta(key: AutomationKey) {
  const mod = automationModule(key);
  const parent = automationParent(key);
  const requiresApproval = AutomationApprovalKeySchema.safeParse(key).success;
  return {
    key,
    label: getSettingLabel(key),
    module: mod,
    moduleLabel: AUTOMATION_MODULE_LABELS[mod],
    parentKey: parent,
    parentLabel: parent ? getSettingLabel(parent) : null,
    requiresApproval,
  };
}

export function formatAutomationApiError(
  error: unknown,
  actionLabel: string
): string {
  if (error instanceof ApiClientError) {
    if (error.status === 401) {
      return `${actionLabel}失败：工作台登录会话已过期（401），请重新登录工作台账号。`;
    }
    if (error.status === 409) {
      return `${actionLabel}冲突（409）：${error.message}。角色设置、授权版本或游戏身份可能已变化，或当前角色正忙/暂停，已重新读取最新版本并清空过时确认（禁止重放过期确认）。`;
    }
    if (error.status === 429) {
      return `${actionLabel}过于频繁（429），请稍后再试。`;
    }
    if (error.status === 502) {
      return `游戏连接异常或游戏角色凭证可能已过期（502）：${error.message}。如需更新游戏凭据请通过微信扫码或更新角色凭据，前端不代换游戏凭据。`;
    }
    if (error.status === 503) {
      return `游戏协议未配置或系统维护中（503）：${error.message}`;
    }
    return error.message;
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return `${actionLabel}失败，请稍后重试。`;
}
