import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  LineupInterruption,
  LineupPreview,
  ResourceBatch,
  ResourceBatchVerification,
  RoleSummary,
} from "@xyzw/contracts";
import { ApiClientError } from "@/lib/api-client";
import {
  buildSaltGroupsRequest,
  formatNullableInteger,
  parseSafeContactTargetId,
  validateCampRecordsResponse,
  validateGameContactsResponse,
  validatePeachLiveResponse,
  validateSaltGroupsResponse,
} from "./gameQueries";
import {
  formatFishingLineSummary,
  formatMonthlyStoppedReason,
  formatVerificationFishingSummary,
  RESOURCE_BATCH_REASON_META,
  createInitialResourceBatchState,
} from "./resourceBatches";
import { ResourceBatchCard } from "./components/ResourceBatchCard";
import {
  createCloudLineupReviewController,
  createInitialCloudLineupReviewState,
  formatLineupStepLabel,
  isOptionalAssetLineupStep,
  parseLineupInterruptionError,
} from "./cloudLineupReview";
import { CloudLineupWorkspace } from "./components/CloudLineupWorkspace";
import {
  checkH5FeatureAdditionConflicts,
  findH5PresetConflicts,
  formatH5ConflictLabel,
} from "./h5Features";
import type { H5FeatureItem } from "./api";

const ROLE_ID = "11111111-1111-4111-8111-111111111111";
const LINEUP_ID = "22222222-2222-4222-8222-222222222222";
const BATCH_ID = "33333333-3333-4333-8333-333333333333";
const REQ_ID = "44444444-4444-4444-8444-444444444444";

test("4 read-only queries validate contracts, null vs 0, dates, and large-integer ID safety", () => {
  // 1. camp/records: player with null myRank & draw pagination
  const playerRes = validateCampRecordsResponse(
    {
      roleId: ROLE_ID,
      checkedAt: "2026-12-21T08:00:00.000Z",
      kind: "player",
      myRank: null,
      items: [
        {
          playerId: "9007199254740993123",
          name: "大整数玩家",
          clubName: null,
          rank: null,
          power: "98765432109876543210",
          serverId: null,
          score: 0,
        },
      ],
    },
    { roleId: ROLE_ID, kind: "player" }
  );
  assert.equal(playerRes.ok, true);
  if (playerRes.ok && playerRes.data.kind === "player") {
    assert.equal(playerRes.data.myRank, null);
    assert.equal(playerRes.data.items[0]?.score, 0);
  }
  assert.equal(formatNullableInteger(0), "0");
  assert.equal(formatNullableInteger(null), "未知");

  // 2. salt/groups: future date and non-Saturday rejected; valid Saturday accepted
  const futureDate = buildSaltGroupsRequest("2026-12-26", "2026-12-25");
  assert.equal(futureDate.ok, false);
  const nonSaturday = buildSaltGroupsRequest("2026-12-20", "2026-12-21");
  assert.equal(nonSaturday.ok, false);
  const validSaturday = buildSaltGroupsRequest("2026-12-19", "2026-12-21");
  assert.equal(validSaturday.ok, true);

  const saltRes = validateSaltGroupsResponse(
    {
      roleId: ROLE_ID,
      checkedAt: "2026-12-21T08:00:00.000Z",
      date: "2026-12-19",
      source: "history",
      status: "available",
      currentClubId: "77",
      items: [
        {
          clubId: "77",
          name: "零分俱乐部",
          rank: 1,
          serverId: "100",
          power: "5000000",
          seasonScore: 0,
          battleScore: null,
          alliance: {
            status: "ambiguous",
            hits: [
              { name: "龙盟", keyword: "龙" },
              { name: "曦盟", keyword: "曦" },
            ],
          },
        },
      ],
    },
    { roleId: ROLE_ID, date: "2026-12-19" }
  );
  assert.equal(saltRes.ok, true);

  // 3. peach/live: outside_window & not_matched
  const peachRes = validatePeachLiveResponse(
    {
      roleId: ROLE_ID,
      checkedAt: "2026-12-21T08:00:00.000Z",
      date: "2026-12-21",
      status: "outside_window",
    },
    { roleId: ROLE_ID }
  );
  assert.equal(peachRes.ok, true);

  // 4. contacts: lossless safe integer vs > MAX_SAFE_INTEGER
  assert.equal(parseSafeContactTargetId("87"), 87);
  assert.equal(parseSafeContactTargetId("9007199254740993"), null);
  assert.equal(parseSafeContactTargetId("0"), null);

  const contactsRes = validateGameContactsResponse(
    {
      roleId: ROLE_ID,
      checkedAt: "2026-12-21T08:00:00.000Z",
      source: "friends",
      selfId: "542",
      items: [
        {
          playerId: "87",
          name: "好友甲",
          power: "12345678901234567890",
          serverId: "1000001",
          displayServerId: "1",
          level: 100,
          online: true,
        },
        {
          playerId: "9007199254740993",
          name: "超大ID好友",
          power: null,
          serverId: null,
          displayServerId: null,
          level: null,
          online: null,
        },
      ],
      profile: {
        playerId: "87",
        name: "好友甲",
        power: "12345678901234567890",
        level: 100,
        serverName: "1区",
        clubName: "测试团",
        heroes: [{ slot: 1, heroId: 101 }],
      },
    },
    { roleId: ROLE_ID, source: "friends", targetId: 87 }
  );
  assert.equal(contactsRes.ok, true);
});

test("normal fishing supports 0-rod free, mixed free+paid, cross-day period_changed, and old records without fishing", () => {
  // 1. 0-rod free cast (freeCompleted = 2, rodsUsed = 0, before = 0, balance = 0)
  const zeroRodBatch: ResourceBatch = {
    roleId: ROLE_ID,
    batchId: BATCH_ID,
    requestId: REQ_ID,
    version: 2,
    status: "completed",
    reason: null,
    startedAt: "2026-12-21T02:00:00.000Z",
    updatedAt: "2026-12-21T02:00:05.000Z",
    action: { actionId: "fish", type: 1, count: 2 },
    initial: null,
    progress: null,
    lines: [
      {
        key: "normal-fishing-rod",
        planned: 2,
        completed: 2,
        unconfirmed: 0,
        remaining: 0,
        before: 0,
        balance: 0,
        fishing: {
          date: "2026-12-21",
          freeBefore: 2,
          freeRemaining: 0,
          freeCompleted: 2,
          rodsUsed: 0,
          progressBefore: 10,
          progress: 12,
        },
      },
    ],
  };
  const zeroSummary = formatFishingLineSummary(zeroRodBatch.lines[0]!);
  assert.equal(zeroSummary?.headline, "完成 2 次，其中免费 2 次，实扣 0 根");

  // 2. Mixed free + paid (12 completed = 2 free + 10 rods)
  const mixedBatch: ResourceBatch = {
    ...zeroRodBatch,
    action: { actionId: "fish", type: 1, count: 12 },
    lines: [
      {
        key: "normal-fishing-rod",
        planned: 12,
        completed: 12,
        unconfirmed: 0,
        remaining: 0,
        before: 50,
        balance: 40,
        fishing: {
          date: "2026-12-21",
          freeBefore: 2,
          freeRemaining: 0,
          freeCompleted: 2,
          rodsUsed: 10,
          progressBefore: 100,
          progress: 112,
        },
      },
    ],
  };
  const mixedSummary = formatFishingLineSummary(mixedBatch.lines[0]!);
  assert.equal(mixedSummary?.headline, "完成 12 次，其中免费 2 次，实扣 10 根");

  // 3. Old record without fishing field never infers free casts
  const oldLine = { ...mixedBatch.lines[0]! };
  delete oldLine.fishing;
  assert.equal(formatFishingLineSummary(oldLine), null);

  // 4. Cross-day period_changed wording covers Shanghai cross-day & cross-month
  assert.ok(RESOURCE_BATCH_REASON_META.period_changed.title.includes("跨日"));
  assert.ok(
    formatMonthlyStoppedReason("insufficient_balance")?.includes("库存不足")
  );
  assert.ok(
    formatMonthlyStoppedReason("balance_mismatch")?.includes("余额")
  );

  // 5. Manual verification top-level fishing
  const verification: ResourceBatchVerification = {
    roleId: ROLE_ID,
    batchId: BATCH_ID,
    checkedAt: "2026-12-21T02:01:00.000Z",
    balances: [{ key: "normal-fishing-rod", value: 40 }],
    progress: null,
    fishing: { date: "2026-12-21", freeRemaining: 0, progress: 112 },
  };
  assert.equal(formatVerificationFishingSummary(verification.fishing)?.progress, 112);

  const html = renderToStaticMarkup(
    React.createElement(ResourceBatchCard, {
      roleId: ROLE_ID,
      state: {
        ...createInitialResourceBatchState(ROLE_ID),
        batch: mixedBatch,
        verification,
      },
      onRefreshLatest: () => {},
      onConfirmStart: () => {},
      onCancelConfirmation: () => {},
      onRecoverPendingStart: () => {},
      onDismissPendingStart: () => {},
      onStopBatch: () => {},
      onVerifyBatch: () => {},
      onViewReceipts: () => {},
    })
  );
  assert.ok(html.includes("完成 12 次，其中免费 2 次，实扣 10 根"));
  assert.ok(html.includes("普通钓鱼核对"));
});

test("Cloud Lineup renders server steps order and parses 409/502 LineupInterruption without auto-resuming", async () => {
  const updatedAt = "2026-12-21T04:00:00.000Z";
  const interruption: LineupInterruption = {
    kind: "lineup_interrupted",
    roleId: ROLE_ID,
    lineupId: LINEUP_ID,
    updatedAt,
    teamId: 2,
    confirmed: [{ operation: "switch_team", teamId: 2 }],
    unconfirmed: { operation: "deploy_hero", heroId: 101, position: 1 },
    remaining: [{ operation: "switch_toy", toyId: 3 }],
  };

  assert.equal(isOptionalAssetLineupStep(interruption.confirmed[0]!), false);
  assert.equal(isOptionalAssetLineupStep(interruption.remaining[0]!), true);
  assert.ok(formatLineupStepLabel(interruption.unconfirmed!).includes("司马懿"));

  const err409 = new ApiClientError("lineup interrupted", {
    status: 409,
    code: "CONFLICT",
    details: [interruption],
  });
  const parsed = parseLineupInterruptionError(err409, {
    roleId: ROLE_ID,
    lineupId: LINEUP_ID,
    updatedAt,
    teamId: 2,
  });
  assert.deepEqual(parsed, interruption);

  // Mismatched roleId/teamId must be rejected
  assert.equal(
    parseLineupInterruptionError(err409, {
      roleId: ROLE_ID,
      lineupId: LINEUP_ID,
      updatedAt,
      teamId: 3,
    }),
    null
  );

  // End-to-end controller check: apply error clears preview & exposes interruption
  const preview: LineupPreview = {
    roleId: ROLE_ID,
    lineupId: LINEUP_ID,
    updatedAt,
    checkedAt: "2026-12-21T04:01:00.000Z",
    active: 1,
    saved: { teamId: 2, toyId: 3, heroes: [{ position: 1, heroId: 101 }] },
    current: { teamId: 2, heroes: [{ position: 1, heroId: 102 }] },
    canApply: true,
    positions: [{ position: 1, saved: 101, current: 102, status: "different" }],
    assets: [
      {
        field: "toyId",
        saved: 3,
        current: null,
        status: "different",
        reason: "ready",
        operation: "switch_toy",
        attempted: false,
      },
    ],
    assetResult: "partial",
    previewHash: "a".repeat(64),
    steps: [
      { operation: "switch_team", teamId: 2 },
      { operation: "deploy_hero", heroId: 101, position: 1 },
      { operation: "switch_toy", toyId: 3 },
    ],
  };

  let applyCalls = 0;
  const ctrl = createCloudLineupReviewController({
    initialRoleId: ROLE_ID,
    previewLineup: async () => preview,
    applyLineup: async () => {
      applyCalls += 1;
      throw err409;
    },
    onStateChange: () => {},
  });

  await ctrl.requestPreview({
    id: LINEUP_ID,
    name: "测试阵容",
    scenario: "推图",
    slots: [{ slot: 1, heroName: "司马懿", roleTag: "主C" }],
    snapshot: preview.saved,
    updatedAt,
  });
  assert.equal(ctrl.getState().preview?.steps?.length, 3);

  await ctrl.confirmApply();
  assert.equal(applyCalls, 1);
  assert.equal(ctrl.getState().phase, "apply_error");
  assert.equal(ctrl.getState().preview, null);
  assert.deepEqual(ctrl.getState().interruption, interruption);

  // SSR render shows confirmed / unconfirmed / remaining and independent manual ops entry
  const role: RoleSummary = {
    id: ROLE_ID,
    name: "测试角色",
    server: "S1",
    tokenMasked: "tok_***",
    gameRoleId: "542",
    autoTaskEnabled: true,
    connectionState: "connected",
    lastActiveAt: null,
    createdAt: updatedAt,
  };
  const qc = new QueryClient();
  const html = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(CloudLineupWorkspace, {
        role,
        initialReviewState: {
          ...createInitialCloudLineupReviewState(ROLE_ID),
          phase: "apply_error",
          error: "中断测试",
          interruption,
        },
      })
    )
  );
  assert.ok(html.includes("中途中断步骤核对"));
  assert.ok(html.includes("已确认执行（1）"));
  assert.ok(html.includes("待核对步骤（1）"));
  assert.ok(html.includes("未执行步骤（1）"));
  assert.ok(html.includes("独立入口：武将、装备与鱼珠手动操作"));
  ctrl.dispose();
});

test("H5 mutual exclusion detects conflicts on both chip toggle and manual ID input", () => {
  const features: H5FeatureItem[] = [
    {
      id: "d1",
      name: "功能 A",
      category: "daily",
      published: true,
      conflictsWith: ["d2"],
    },
    {
      id: "d2",
      name: "功能 B",
      category: "daily",
      published: true,
    },
    {
      id: "f1",
      name: "功能 C",
      category: "fight",
      published: true,
    },
  ];

  // Symmetric check when adding d2 while d1 is enabled (even if only d1 declared conflictsWith)
  const addD2 = checkH5FeatureAdditionConflicts("d2", ["d1"], features);
  assert.equal(addD2.length, 1);
  assert.ok(formatH5ConflictLabel(addD2[0]!).includes("d2"));
  assert.ok(formatH5ConflictLabel(addD2[0]!).includes("d1"));

  // Non-conflicting addition passes
  assert.equal(checkH5FeatureAdditionConflicts("f1", ["d1"], features).length, 0);

  // Existing conflict detection
  const existing = findH5PresetConflicts(["d1", "d2", "f1"], features);
  assert.equal(existing.length, 1);
});
