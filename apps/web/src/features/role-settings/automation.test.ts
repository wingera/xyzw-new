import test from "node:test";
import assert from "node:assert/strict";
import type { AutomationApproval } from "@xyzw/contracts";
import {
  ALL_APPROVAL_KEYS,
  ALL_AUTOMATION_KEYS,
  buildDailyExtrasPreviewDraft,
  buildRevokeAllAutomationPayload,
  buildUpdateAutomationPayload,
  createDraftFromApproval,
  describeAutomationKeyMeta,
  formatAutomationApiError,
  isDraftBoundToApproval,
  isDraftEditedFromApproval,
  reconcileApprovalAfterPreview,
  reconcileApprovalSnapshot,
  resolveEffectiveApprovalSummary,
  resolveTorchApprovalDisplay,
} from "./automation";
import { ApiClientError } from "@/lib/api-client";

const ROLE_ID = "10000000-0000-4000-8000-000000000001";
const SETTINGS_UPDATED = "2026-12-19T10:00:00.000Z";
const APPROVAL_UPDATED = "2026-12-19T10:05:00.000Z";

function makeApproval(
  overrides: Partial<AutomationApproval> = {}
): AutomationApproval {
  return {
    roleId: ROLE_ID,
    gameRoleId: "900123456",
    settingsUpdatedAt: SETTINGS_UPDATED,
    grants: [],
    options: {},
    updatedAt: APPROVAL_UPDATED,
    ...overrides,
  };
}

test("automation contract counts match 27 tasks and 18 approval-required tasks", () => {
  assert.equal(ALL_AUTOMATION_KEYS.length, 27);
  assert.equal(ALL_APPROVAL_KEYS.length, 18);

  const approvalMeta = ALL_AUTOMATION_KEYS.map((key) =>
    describeAutomationKeyMeta(key)
  );
  assert.equal(
    approvalMeta.filter((m) => m.requiresApproval).length,
    18
  );
  // Spot-check parent relationships and modules
  const cheer = describeAutomationKeyMeta("club.monthlyCheer");
  assert.equal(cheer.requiresApproval, true);
  assert.equal(cheer.module, "daily-tasks");
  const apexShop = describeAutomationKeyMeta("event.apexShopCookie");
  assert.equal(apexShop.requiresApproval, true);
  assert.equal(apexShop.module, "apex-challenge");
  const signup = describeAutomationKeyMeta("club.campSignup");
  assert.equal(signup.requiresApproval, true);
  assert.equal(signup.module, "camp-challenge");
});

test("buildUpdateAutomationPayload blocks non-empty grants/options when gameRoleId is null", () => {
  const approval = makeApproval({ gameRoleId: null });
  const draft = createDraftFromApproval(approval);
  draft.options.arenaPass = true;

  const res = buildUpdateAutomationPayload(draft, approval);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.ok(res.errors.some((e) => e.includes("游戏角色 ID")));
  }

  // Revoke-all (empty grants & empty options) stays valid even when gameRoleId is null
  const revokePayload = buildRevokeAllAutomationPayload(approval);
  assert.deepEqual(revokePayload.grants, []);
  assert.deepEqual(revokePayload.options, {});
  assert.equal(revokePayload.expectedGameRoleId, null);
});

test("buildUpdateAutomationPayload validates all 3 grant types and extended options", () => {
  const approval = makeApproval();
  const draft = createDraftFromApproval(approval);

  // Enable legion signup, monthly cheer, and one cost-capped grant
  draft.grants["club.campSignup"] = {
    enabled: true,
    maxCostInput: "",
    legionIdInput: "88001",
  };
  draft.grants["club.monthlyCheer"] = {
    enabled: true,
    maxCostInput: "1",
    legionIdInput: "88002",
  };
  draft.grants["daily.recruitBuyIfShort"] = {
    enabled: true,
    maxCostInput: "2500",
    legionIdInput: "",
  };

  // Default draft has woodenChestBatch10 = true (10-at-a-time by default)
  assert.equal(draft.options.woodenChestBatch10, true);
  // Enable push torch + 3 daily extras + extra options (and test opting out of 10-batch -> 3)
  draft.options.pushTorchItemId = "1010";
  draft.options.arenaPass = true;
  draft.options.hangupExtendEnabled = true;
  draft.options.monthlyArenaEnabled = true;
  draft.options.monthlyArenaMaxPerDay = "6";
  draft.options.woodenChestBatch10 = false;
  draft.options.quizFromGameTable = true;
  draft.options.campFormationCurrent = true;
  draft.options.lampSlot = "5";
  draft.options.deepSeaSlot = "6";
  draft.options.bmFallbackEnabled = true;
  draft.options.bmFallbackItem = "gold";
  draft.options.bmFallbackMaxCost = "1200";

  const result = buildUpdateAutomationPayload(draft, approval);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.payload.grants.length, 3);
    assert.deepEqual(result.payload.options["push.torch"], {
      itemId: 1010,
      maxPerDay: 1,
    });
    assert.equal(result.payload.options["daily.arenaPass"], true);
    assert.deepEqual(result.payload.options["daily.hangupExtend"], {
      maxPerDay: 4,
    });
    assert.deepEqual(result.payload.options["daily.monthlyArena"], {
      maxPerDay: 6,
      monthlyTarget: 240,
    });
    assert.equal(result.payload.options["daily.woodenChestBatchSize"], 3);
    assert.equal(result.payload.options["living.quizFromGameTable"], true);
    assert.equal(result.payload.options["club.campFormation"], "current");
    assert.equal(result.payload.options["dungeon.lampSlot"], "5");
    assert.equal(result.payload.options["dungeon.deepSeaSlot"], "6");
    assert.deepEqual(result.payload.options["daily.blackMarketFallbackItem"], {
      item: "gold",
      maxCost: 1200,
    });
  }

  // Preserves explicit 10 if already stored, and omits when default (undefined)
  const explicit10Approval = makeApproval({
    options: { "daily.woodenChestBatchSize": 10 },
  });
  const explicit10Draft = createDraftFromApproval(explicit10Approval);
  assert.equal(explicit10Draft.options.woodenChestBatch10, true);
  const preserved = buildUpdateAutomationPayload(
    explicit10Draft,
    explicit10Approval
  );
  assert.equal(preserved.ok, true);
  if (preserved.ok) {
    assert.equal(preserved.payload.options["daily.woodenChestBatchSize"], 10);
  }
  // Legacy stored { maxPerDay: 2 } loads cleanly as enabled without dirtying the draft and normalizes to 4 on save
  const legacyExtendApproval = makeApproval({
    options: { "daily.hangupExtend": { maxPerDay: 2 } },
  });
  const legacyExtendDraft = createDraftFromApproval(legacyExtendApproval);
  assert.equal(legacyExtendDraft.options.hangupExtendEnabled, true);
  assert.equal(isDraftEditedFromApproval(legacyExtendDraft, legacyExtendApproval), false);
  const normalizedExtend = buildUpdateAutomationPayload(
    legacyExtendDraft,
    legacyExtendApproval
  );
  assert.equal(normalizedExtend.ok, true);
  if (normalizedExtend.ok) {
    assert.deepEqual(normalizedExtend.payload.options["daily.hangupExtend"], {
      maxPerDay: 4,
    });
  }
});

test("buildUpdateAutomationPayload rejects out-of-range caps and malformed legion IDs", () => {
  const approval = makeApproval();
  const draft = createDraftFromApproval(approval);
  draft.grants["club.campSignup"] = {
    enabled: true,
    maxCostInput: "",
    legionIdInput: "abc",
  };
  draft.grants["daily.recruitBuyIfShort"] = {
    enabled: true,
    maxCostInput: "0",
    legionIdInput: "",
  };
  draft.options.monthlyArenaEnabled = true;
  draft.options.monthlyArenaMaxPerDay = "11"; // max is 10
  draft.options.bmFallbackEnabled = true;
  draft.options.bmFallbackMaxCost = "3000"; // max is 2500

  const result = buildUpdateAutomationPayload(draft, approval);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.errors.length, 4);
  }
});

test("buildDailyExtrasPreviewDraft requires at least one enabled extra and enforces ranges", () => {
  const approval = makeApproval();
  const empty = createDraftFromApproval(approval);
  assert.equal(buildDailyExtrasPreviewDraft(empty.options).ok, false);

  empty.options.monthlyArenaEnabled = true;
  empty.options.monthlyArenaMaxPerDay = "11";
  assert.equal(buildDailyExtrasPreviewDraft(empty.options).ok, false);

  empty.options.hangupExtendEnabled = true;
  empty.options.monthlyArenaMaxPerDay = "8";
  const okRes = buildDailyExtrasPreviewDraft(empty.options);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.deepEqual(okRes.draft, {
      "daily.hangupExtend": { maxPerDay: 4 },
      "daily.monthlyArena": { maxPerDay: 8, monthlyTarget: 240 },
    });
  }
});

test("formatAutomationApiError surfaces explicit 409 conflict and no-replay guidance", () => {
  const err409 = new ApiClientError("版本已变化", { status: 409, code: "CONFLICT" });
  const msg = formatAutomationApiError(err409, "保存授权");
  assert.match(msg, /409/);
  assert.match(msg, /禁止重放过期确认/);
});

test("buildUpdateAutomationPayload binds draft to its base version and rejects stale drafts on revoke, quota lower, settings drift, or identity change", () => {
  const v1 = makeApproval({
    grants: [{ key: "event.bm.welcome", maxCost: 500 }],
    options: { "living.quizFromGameTable": true },
    updatedAt: "2026-12-20T10:00:00.000Z",
    settingsUpdatedAt: "2026-12-20T09:55:00.000Z",
    gameRoleId: "900123456",
  });
  const staleDraft = createDraftFromApproval(v1);
  assert.equal(isDraftBoundToApproval(staleDraft, v1), true);

  // 1. Another client revoked 500 quota and quiz table (updatedAt changed)
  const v2Revoked = makeApproval({
    grants: [],
    options: {},
    updatedAt: "2026-12-20T10:01:00.000Z",
    settingsUpdatedAt: v1.settingsUpdatedAt,
    gameRoleId: v1.gameRoleId,
  });
  assert.equal(isDraftBoundToApproval(staleDraft, v2Revoked), false);
  const resRevoked = buildUpdateAutomationPayload(staleDraft, v2Revoked);
  assert.equal(resRevoked.ok, false);
  if (!resRevoked.ok) {
    assert.ok(resRevoked.errors.some((e) => e.includes("禁止直接以新版本提交旧授权")));
  }

  // 2. Another client lowered quota 500 -> 200
  const v2Lowered = makeApproval({
    grants: [{ key: "event.bm.welcome", maxCost: 200 }],
    options: {},
    updatedAt: "2026-12-20T10:02:00.000Z",
    settingsUpdatedAt: v1.settingsUpdatedAt,
    gameRoleId: v1.gameRoleId,
  });
  const resLowered = buildUpdateAutomationPayload(staleDraft, v2Lowered);
  assert.equal(resLowered.ok, false);

  // 3. Settings updatedAt drifted
  const v2Settings = makeApproval({
    ...v1,
    settingsUpdatedAt: "2026-12-20T10:03:00.000Z",
  });
  assert.equal(buildUpdateAutomationPayload(staleDraft, v2Settings).ok, false);

  // 4. Game identity changed
  const v2Identity = makeApproval({
    ...v1,
    gameRoleId: "900999999",
  });
  assert.equal(buildUpdateAutomationPayload(staleDraft, v2Identity).ok, false);

  // 5. Role switched
  const otherRole = makeApproval({
    ...v1,
    roleId: "10000000-0000-4000-8000-000000000002",
  });
  assert.equal(buildUpdateAutomationPayload(staleDraft, otherRole).ok, false);
});

test("reconcileApprovalAfterPreview reloads unedited drafts on remote revoke/lower/identity change and blocks save when local edits exist", () => {
  const v1 = makeApproval({
    grants: [{ key: "event.bm.welcome", maxCost: 500 }],
    options: { "living.quizFromGameTable": true },
    updatedAt: "2026-12-20T10:00:00.000Z",
  });
  const uneditedDraft = createDraftFromApproval(v1);

  // Scenario A: Another client revoked all grants & options before preview
  const v2Revoked = makeApproval({
    grants: [],
    options: {},
    updatedAt: "2026-12-20T10:01:00.000Z",
  });
  const recRevoked = reconcileApprovalAfterPreview(v1, uneditedDraft, v2Revoked);
  assert.equal(recRevoked.drift.approvalChanged, true);
  assert.equal(recRevoked.autoReloaded, true);
  assert.equal(recRevoked.requiresExplicitReload, false);
  assert.equal(recRevoked.nextDraft.grants["event.bm.welcome"].enabled, false);
  assert.equal(recRevoked.nextDraft.options.quizFromGameTable, false);
  assert.equal(isDraftBoundToApproval(recRevoked.nextDraft, recRevoked.nextApproval), true);
  // Even if user clicks Save right after preview, revoked 500 & quiz table are NOT restored
  const payloadAfterRevoke = buildUpdateAutomationPayload(
    recRevoked.nextDraft,
    recRevoked.nextApproval
  );
  assert.equal(payloadAfterRevoke.ok, true);
  if (payloadAfterRevoke.ok) {
    assert.deepEqual(payloadAfterRevoke.payload.grants, []);
    assert.deepEqual(payloadAfterRevoke.payload.options, {});
  }

  // Scenario B: Another client lowered quota 500 -> 200 while user edited draft locally
  const editedDraft = createDraftFromApproval(v1);
  editedDraft.options.arenaPass = true;
  const v2Lowered = makeApproval({
    grants: [{ key: "event.bm.welcome", maxCost: 200 }],
    options: { "living.quizFromGameTable": true },
    updatedAt: "2026-12-20T10:02:00.000Z",
  });
  const recLowered = reconcileApprovalAfterPreview(v1, editedDraft, v2Lowered);
  assert.equal(recLowered.requiresExplicitReload, true);
  assert.equal(recLowered.autoReloaded, false);
  assert.equal(isDraftBoundToApproval(recLowered.nextDraft, recLowered.nextApproval), false);
  assert.equal(
    buildUpdateAutomationPayload(recLowered.nextDraft, recLowered.nextApproval).ok,
    false
  );

  // Scenario C: Game identity changed from null -> 900123456 when user had already checked a grant
  const unverified = makeApproval({ gameRoleId: null, grants: [], options: {} });
  const prefilledDraft = createDraftFromApproval(unverified);
  prefilledDraft.grants["event.bm.welcome"] = {
    enabled: true,
    maxCostInput: "500",
    legionIdInput: "",
  };
  const verified = makeApproval({ gameRoleId: "900123456", grants: [], options: {} });
  const recIdentityEdited = reconcileApprovalAfterPreview(
    unverified,
    prefilledDraft,
    verified
  );
  assert.equal(recIdentityEdited.drift.gameRoleIdChanged, true);
  assert.equal(recIdentityEdited.requiresExplicitReload, true);
  assert.equal(
    buildUpdateAutomationPayload(
      recIdentityEdited.nextDraft,
      recIdentityEdited.nextApproval
    ).ok,
    false
  );

  // Scenario D: Game identity changed from 900123456 -> 900999999 with unedited draft
  const swappedIdentity = makeApproval({
    gameRoleId: "900999999",
    grants: [],
    options: {},
    updatedAt: "2026-12-20T10:05:00.000Z",
  });
  const recSwapped = reconcileApprovalAfterPreview(v1, uneditedDraft, swappedIdentity);
  assert.equal(recSwapped.drift.gameRoleIdChanged, true);
  assert.equal(recSwapped.autoReloaded, true);
  assert.equal(recSwapped.nextDraft.base.gameRoleId, "900999999");
  assert.equal(recSwapped.nextDraft.grants["event.bm.welcome"].enabled, false);
  assert.match(recSwapped.notice ?? "", /900123456 → 900999999/);
});

test("resolveEffectiveApprovalSummary binds grants and counts strictly to roleId and settingsUpdatedAt", () => {
  const approval = makeApproval({
    grants: [{ key: "event.bm.welcome", maxCost: 500 }],
    options: { "push.torch": { itemId: 1008, maxPerDay: 1 } },
    settingsUpdatedAt: "2026-12-20T10:00:00.000Z",
  });

  // 1. Exact match -> synced
  const synced = resolveEffectiveApprovalSummary({
    roleId: ROLE_ID,
    roleSettingsUpdatedAt: "2026-12-20T10:00:00.000Z",
    approval,
    loading: false,
    loadError: null,
  });
  assert.equal(synced.status, "synced");
  assert.equal(synced.grantsCount, 1);
  assert.equal(synced.optionsCount, 1);
  assert.equal(synced.grantedKeys.has("event.bm.welcome"), true);

  // 2. Settings updatedAt changed (e.g. group label or toggle saved) -> drifted, zero stale grants
  const drifted = resolveEffectiveApprovalSummary({
    roleId: ROLE_ID,
    roleSettingsUpdatedAt: "2026-12-20T10:01:00.000Z",
    approval,
    loading: false,
    loadError: null,
  });
  assert.equal(drifted.status, "drifted");
  assert.equal(drifted.isDrifted, true);
  assert.equal(drifted.grantsCount, null);
  assert.equal(drifted.optionsCount, null);
  assert.equal(drifted.grantedKeys.size, 0);

  // 3. Load failed -> error, zero stale grants
  const failed = resolveEffectiveApprovalSummary({
    roleId: ROLE_ID,
    roleSettingsUpdatedAt: "2026-12-20T10:00:00.000Z",
    approval,
    loading: false,
    loadError: "502 Bad Gateway",
  });
  assert.equal(failed.status, "error");
  assert.equal(failed.grantsCount, null);
  assert.equal(failed.grantedKeys.size, 0);

  // 4. Different roleId -> loading, never leaks previous role's grants
  const wrongRole = resolveEffectiveApprovalSummary({
    roleId: "10000000-0000-4000-8000-000000000002",
    roleSettingsUpdatedAt: "2026-12-20T10:00:00.000Z",
    approval,
    loading: false,
    loadError: null,
  });
  assert.equal(wrongRole.status, "loading");
  assert.equal(wrongRole.grantedKeys.size, 0);
});

test("reconcileApprovalSnapshot handles settings drift by reloading unedited draft and protecting edited draft", () => {
  const prev = makeApproval({
    grants: [{ key: "event.bm.welcome", maxCost: 500 }],
    options: { "push.torch": { itemId: 1008, maxPerDay: 1 } },
    settingsUpdatedAt: "2026-12-20T10:00:00.000Z",
  });
  const invalidated = makeApproval({
    grants: [],
    options: {},
    settingsUpdatedAt: "2026-12-20T10:02:00.000Z",
  });

  // Unedited draft auto-reloads cleanly to 0 grants / 0 options
  const cleanDraft = createDraftFromApproval(prev);
  const autoRec = reconcileApprovalSnapshot(
    prev,
    cleanDraft,
    invalidated,
    "settings_drift"
  );
  assert.equal(autoRec.autoReloaded, true);
  assert.equal(autoRec.requiresExplicitReload, false);
  assert.equal(autoRec.nextApproval.grants.length, 0);
  assert.equal(autoRec.nextDraft.grants["event.bm.welcome"].enabled, false);
  assert.equal(autoRec.nextDraft.options.pushTorchItemId, "");
  assert.equal(
    isDraftBoundToApproval(autoRec.nextDraft, autoRec.nextApproval),
    true
  );

  // Edited draft is NEVER rebound to new settings version
  const editedDraft = createDraftFromApproval(prev);
  editedDraft.options.arenaPass = true;
  const protectedRec = reconcileApprovalSnapshot(
    prev,
    editedDraft,
    invalidated,
    "settings_drift"
  );
  assert.equal(protectedRec.autoReloaded, false);
  assert.equal(protectedRec.requiresExplicitReload, true);
  assert.equal(protectedRec.nextApproval.grants.length, 0);
  assert.equal(
    isDraftBoundToApproval(protectedRec.nextDraft, protectedRec.nextApproval),
    false
  );
  assert.equal(
    buildUpdateAutomationPayload(
      protectedRec.nextDraft,
      protectedRec.nextApproval
    ).ok,
    false
  );
});

test("resolveTorchApprovalDisplay distinguishes loading, error, disabled, and enabled states", () => {
  const loading = resolveTorchApprovalDisplay({
    loading: true,
    error: null,
    approval: null,
  });
  assert.equal(loading.kind, "loading");
  assert.equal(loading.badgeLabel, "读取授权中...");

  const failed = resolveTorchApprovalDisplay({
    loading: false,
    error: "游戏连接或身份数据异常（502）",
    approval: null,
  });
  assert.equal(failed.kind, "error");
  assert.equal(failed.badgeLabel, "授权读取失败");
  assert.notEqual(failed.badgeLabel, "当前关闭");

  const disabled = resolveTorchApprovalDisplay({
    loading: false,
    error: null,
    approval: makeApproval({ options: {} }),
  });
  assert.equal(disabled.kind, "disabled");
  assert.equal(disabled.badgeLabel, "当前关闭");

  const enabled = resolveTorchApprovalDisplay({
    loading: false,
    error: null,
    approval: makeApproval({
      options: { "push.torch": { itemId: 1009, maxPerDay: 1 } },
    }),
  });
  assert.equal(enabled.kind, "enabled");
  assert.equal(enabled.badgeLabel, "青铜火把 · 每日上限 1 次");
});
