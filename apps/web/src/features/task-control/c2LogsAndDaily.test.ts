import test from "node:test";
import assert from "node:assert/strict";
import { ApiClientError } from "@/lib/api-client";
import type { ResourcesSnapshot, TaskLogEntry, TaskRunSummary } from "@xyzw/contracts";
import {
  buildDailyStatusQuery,
  createDailyStatusController,
  formatDailyItemProgress,
  summarizeDailyStatus,
  validateDailyStatusResponse,
  type DailyStatusResponse,
} from "./dailyStatus";
import {
  computeResourceRefreshDiff,
  formatResourceUnknownLabel,
  getResourceSourceMeta,
} from "@/features/tokens/resourceRefreshDiff";
import {
  createResourceLogsController,
  groupResourceLogRows,
  type ResourceLogsResponse,
} from "@/features/game/resourceLogs";
import {
  createTaskRunLogsController,
  createTaskRunsController,
  resolveSyncedRunSelection,
  validateTaskLogsResponse,
  validateTaskRunsResponse,
} from "./taskRunsPagination";
import {
  createOperationLogsController,
  formatReceiptItemLabel,
  formatReceiptQuantity,
  groupOperationEntriesByBatch,
  isPartialBatchView,
  OPERATION_LOGS_UNCONFIRMED_TEXT,
  type OperationLogs,
} from "./operationLogs";

const ROLE_A = "156cbaf7-1f62-4303-ac29-55a59613ac23";
const ROLE_B = "f9b6ed84-a9b6-4b14-a020-1c492022feab";
const SAMPLE_1 = "3ee9a5bf-c5d3-4ce4-80e6-67ab6a604406";
const SAMPLE_2 = "536296d5-120a-4d12-88ad-5e9e4f2acb21";
const SAMPLE_3 = "d81af547-b394-4f98-9aa9-a1b165c42da3";
const BATCH_OPEN = "2b9e617c-c904-4aa6-a533-6d177f19be64";
const BATCH_RECRUIT = "3c74d047-9aa0-42cf-8be0-4c8d3f75b7e5";
const BATCH_FAILED = "d37febf8-3676-455d-b8b7-372b50e88f00";
const RUN_MANUAL = "cde635a1-bf6d-4029-bbac-3c52bfad5e3d";

const ALL_23_KEYS = [
  "diamond",
  "colored-jade",
  "recruit-token",
  "salty-fish-coin",
  "gold",
  "white-jade",
  "advance-stone",
  "iron",
  "nightmare-crystal",
  "pearl",
  "resurrection-pill",
  "spirit-shell",
  "red-jade",
  "blue-jade",
  "fish-pearl",
  "gold-fishing-rod",
  "normal-fishing-rod",
  "arena-ticket",
  "wooden-chest",
  "bronze-chest",
  "golden-chest",
  "platinum-chest",
  "diamond-chest",
] as const;

function makeSnapshot(
  sampleId: string,
  sampledAt: string,
  overrides: Partial<Record<(typeof ALL_23_KEYS)[number], { value: number | null; delta: number | null }>>,
  sources: ResourcesSnapshot["sources"]
): ResourcesSnapshot {
  return {
    sampleId,
    sampledAt,
    sources,
    items: ALL_23_KEYS.map((key) => {
      const ov = overrides[key];
      if (ov) {
        return ov.value === null
          ? { key, value: null, delta: null }
          : { key, value: ov.value, delta: ov.delta ?? 0 };
      }
      return { key, value: 0, delta: 0 };
    }),
  };
}

function makeDailyResponse(
  overrides: Partial<DailyStatusResponse> = {}
): DailyStatusResponse {
  return {
    roleId: ROLE_A,
    sampledAt: "2026-12-15T17:04:26.891Z",
    configVersion: "demo",
    date: "2026-12-16",
    items: [
      {
        key: "daily.loginOnce",
        condition: 1,
        progress: null,
        target: 1,
        rewardId: 1,
        claimState: "claimed",
        status: "done",
        updatedAt: "2026-12-15T17:04:26.891Z",
        detail: "已领奖",
      },
      {
        key: "daily.friendGold",
        condition: 3,
        progress: 0,
        target: 3,
        rewardId: 3,
        claimState: "incomplete",
        status: "pending",
        updatedAt: "2026-12-15T17:04:26.891Z",
        detail: "0/3",
      },
      {
        key: "daily.blackMarket",
        condition: 12,
        progress: 1,
        target: 1,
        rewardId: 9,
        claimState: "claimable",
        status: "done",
        updatedAt: "2026-12-15T17:04:26.891Z",
        detail: "1/1",
      },
      {
        key: "daily.arena",
        condition: 13,
        progress: 1,
        target: 1,
        rewardId: 8,
        claimState: "claimable",
        status: "done",
        updatedAt: "2026-12-15T17:04:26.891Z",
        detail: "1/1",
      },
      {
        key: "daily.collectAnyJar",
        condition: 14,
        progress: null,
        target: 1,
        rewardId: 10,
        claimState: "unknown",
        status: "failed",
        updatedAt: "2026-12-15T17:04:26.891Z",
        detail: "进度未知",
      },
    ],
    ...overrides,
  };
}

test("C2 dailyStatus: enforces needsRefresh, blocks historical refresh, separates condition/rewardId, and handles emptyDay/reference/verified/configUnavailable", async () => {
  // needsRefresh: verifyRewards=true without refresh=true is rejected before network call
  assert.throws(() =>
    buildDailyStatusQuery({ verifyRewards: true, refresh: false, todayShanghai: "2026-12-16" })
  );
  // Historical date refresh is blocked
  assert.throws(() =>
    buildDailyStatusQuery({
      date: "2026-12-15",
      refresh: true,
      verifyRewards: true,
      todayShanghai: "2026-12-16",
    })
  );
  assert.deepEqual(
    buildDailyStatusQuery({ refresh: true, verifyRewards: true, todayShanghai: "2026-12-16" }),
    { refresh: "true", verifyRewards: "true" }
  );

  // emptyDay vs unknown vs 0 vs claimed
  const emptyDay: DailyStatusResponse = {
    roleId: ROLE_A,
    sampledAt: null,
    configVersion: null,
    date: "2026-12-16",
    items: [],
  };
  const emptySummary = summarizeDailyStatus(emptyDay);
  assert.equal(emptySummary.hasSnapshot, false);
  assert.equal(emptySummary.total, 0);

  const verified = makeDailyResponse();
  const verifiedSummary = summarizeDailyStatus(verified);
  assert.equal(verifiedSummary.hasSnapshot, true);
  assert.equal(verifiedSummary.isConfigVerified, true);
  assert.equal(verifiedSummary.completed, 3);
  assert.equal(verifiedSummary.claimed, 1);
  assert.equal(verifiedSummary.claimable, 2);
  assert.equal(verifiedSummary.incomplete, 1);
  assert.equal(verifiedSummary.unknown, 1);
  assert.equal(verifiedSummary.failed, 1);

  assert.equal(formatDailyItemProgress(verified.items[0]!), "已领奖 · 目标 1");
  assert.equal(formatDailyItemProgress(verified.items[1]!), "0 / 3");
  assert.equal(formatDailyItemProgress(verified.items[4]!), "未知 / 1");

  // reference / configUnavailable: status=done + reached NEVER promoted to claimable
  const configUnavailable = makeDailyResponse({
    configVersion: null,
    items: [
      {
        key: "daily.arena",
        condition: 13,
        progress: 1,
        target: 1,
        rewardId: null,
        claimState: "reached",
        status: "done",
        updatedAt: "2026-12-15T17:04:26.908Z",
        detail: "1/1",
      },
    ],
  });
  const unverifiedSummary = summarizeDailyStatus(configUnavailable);
  assert.equal(unverifiedSummary.isConfigVerified, false);
  assert.equal(unverifiedSummary.completed, 1);
  assert.equal(unverifiedSummary.claimable, 0);
  assert.equal(unverifiedSummary.reached, 1);

  // Controller discards late response on date change / clearDate / role switch
  const calls: Array<{ roleId: string; query: unknown }> = [];
  const deferred: { resolve?: (v: unknown) => void } = {};
  const ctrl = createDailyStatusController({
    initialRoleId: ROLE_A,
    getTodayShanghai: () => "2026-12-16",
    fetchDailyStatus: async (roleId, query) => {
      calls.push({ roleId, query });
      if (calls.length === 1) {
        return new Promise((resolve) => {
          deferred.resolve = resolve;
        });
      }
      if (query.refresh === "true") {
        return verified;
      }
      if (query.date === "2026-12-15") {
        return { ...emptyDay, date: "2026-12-15" };
      }
      return emptyDay;
    },
    onStateChange: () => {},
  });

  const p1 = ctrl.loadSnapshot();
  // Change to historical date before first snapshot resolves
  assert.equal(await ctrl.setDate("2026-12-15"), true);
  assert.equal(ctrl.getState().data?.date, "2026-12-15");
  // Resolve late response from today: MUST be discarded
  deferred.resolve?.(verified);
  assert.equal(await p1, false);
  assert.equal(ctrl.getState().data?.date, "2026-12-15");

  // Historical date blocks refresh (no extra network call)
  const callsBeforeBlocked = calls.length;
  assert.equal(await ctrl.refreshTodayVerified(), false);
  assert.equal(calls.length, callsBeforeBlocked);

  // Clearing date returns to today and allows verified refresh
  assert.equal(await ctrl.clearDate(), true);
  assert.equal(await ctrl.refreshTodayVerified(), true);
  assert.deepEqual(calls[calls.length - 1], {
    roleId: ROLE_A,
    query: { refresh: "true", verifyRewards: "true" },
  });
  assert.equal(ctrl.getState().data?.configVersion, "demo");

  // Mismatched roleId response is rejected
  const badRole = validateDailyStatusResponse(
    { ...verified, roleId: ROLE_B },
    { roleId: ROLE_A }
  );
  assert.equal(badRole.ok, false);
});

test("C2 resources: baseline -> partial (conflict/unknown) -> newValues preserves unknown and never reuses old valid value", () => {
  const baseline = makeSnapshot(
    SAMPLE_1,
    "2026-12-15T17:04:26.912Z",
    {
      diamond: { value: 600, delta: 0 },
      "salty-fish-coin": { value: 0, delta: 0 },
      gold: { value: 2000, delta: 0 },
      "nightmare-crystal": { value: null, delta: null },
      pearl: { value: 77, delta: 0 },
      "spirit-shell": { value: 20, delta: 0 },
      "fish-pearl": { value: 10, delta: 0 },
      "wooden-chest": { value: 68, delta: 0 },
    },
    { "salty-fish-coin": "coin", "spirit-shell": "item", "fish-pearl": "item" }
  );

  const partial = makeSnapshot(
    SAMPLE_2,
    "2026-12-15T17:04:26.931Z",
    {
      diamond: { value: 600, delta: 0 },
      "salty-fish-coin": { value: null, delta: null },
      gold: { value: 2010, delta: 10 },
      "nightmare-crystal": { value: null, delta: null },
      pearl: { value: 77, delta: 0 },
      "spirit-shell": { value: 19, delta: -1 },
      "fish-pearl": { value: null, delta: null },
      "wooden-chest": { value: 68, delta: 0 },
    },
    { "salty-fish-coin": "conflict", "spirit-shell": "item", "fish-pearl": "unknown" }
  );

  const newValues = makeSnapshot(
    SAMPLE_3,
    "2026-12-15T17:04:26.936Z",
    {
      diamond: { value: 602, delta: 2 },
      "salty-fish-coin": { value: 10, delta: 10 },
      gold: { value: 2030, delta: 30 },
      "nightmare-crystal": { value: null, delta: null },
      pearl: { value: 77, delta: 0 },
      "spirit-shell": { value: 18, delta: -2 },
      "fish-pearl": { value: 0, delta: -10 },
      "wooden-chest": { value: 47, delta: -21 },
    },
    { "salty-fish-coin": "coin", "spirit-shell": "item", "fish-pearl": "item" }
  );

  // Conflict & missing unknown labels
  assert.equal(formatResourceUnknownLabel("salty-fish-coin", partial.sources), "冲突未知");
  assert.equal(formatResourceUnknownLabel("fish-pearl", partial.sources), "缺失未知");
  assert.equal(getResourceSourceMeta("spirit-shell", baseline.sources)?.label, "背包 1033 核实");
  assert.equal(getResourceSourceMeta("fish-pearl", baseline.sources)?.label, "背包 1034 核实");
  assert.equal(getResourceSourceMeta("salty-fish-coin", baseline.sources)?.label, "role.coin 核实");

  // Diff baseline -> partial skips null coin & fish-pearl instead of treating them as 0
  const diff1 = computeResourceRefreshDiff(baseline, partial);
  assert.equal(diff1.byKey.has("salty-fish-coin"), false);
  assert.equal(diff1.byKey.has("fish-pearl"), false);
  assert.equal(diff1.byKey.get("spirit-shell")?.diff, -1);
  assert.equal(diff1.byKey.get("gold")?.diff, 10);
  assert.equal(diff1.uncomparableCount, 3);

  // Diff partial -> newValues preserves cumulative deltas on newValues while only computing direct diff on comparable items
  const diff2 = computeResourceRefreshDiff(partial, newValues);
  assert.equal(diff2.byKey.get("spirit-shell")?.diff, -1);
  assert.equal(diff2.byKey.get("spirit-shell")?.cumulativeDelta, -2);
  assert.equal(diff2.byKey.get("wooden-chest")?.diff, -21);
});

test("C2 resource-logs: anchor pagination, sampleId grouping without merging legacy null rows, and filter/error resets", async () => {
  const page1: ResourceLogsResponse = {
    roleId: ROLE_A,
    date: null,
    key: null,
    anchor: 8,
    pagination: { page: 1, pageSize: 4, total: 8, hasMore: true },
    items: [
      { id: 8, key: "wooden-chest", value: 47, delta: -21, sampleId: SAMPLE_3, createdAt: "2026-12-15T17:04:26.936Z" },
      { id: 7, key: "fish-pearl", value: 0, delta: -10, sampleId: SAMPLE_3, createdAt: "2026-12-15T17:04:26.936Z" },
      { id: 6, key: "spirit-shell", value: 18, delta: -1, sampleId: null, createdAt: "2026-12-15T17:04:26.936Z" },
      { id: 5, key: "gold", value: 2030, delta: 20, sampleId: null, createdAt: "2026-12-15T17:04:26.936Z" },
    ],
  };
  const page2: ResourceLogsResponse = {
    roleId: ROLE_A,
    date: null,
    key: null,
    anchor: 8,
    pagination: { page: 2, pageSize: 4, total: 8, hasMore: false },
    items: [
      { id: 4, key: "salty-fish-coin", value: 10, delta: 10, sampleId: SAMPLE_3, createdAt: "2026-12-15T17:04:26.936Z" },
      { id: 3, key: "diamond", value: 602, delta: 2, sampleId: SAMPLE_3, createdAt: "2026-12-15T17:04:26.936Z" },
      { id: 2, key: "spirit-shell", value: 19, delta: -1, sampleId: SAMPLE_2, createdAt: "2026-12-15T17:04:26.931Z" },
      { id: 1, key: "gold", value: 2010, delta: 10, sampleId: SAMPLE_2, createdAt: "2026-12-15T17:04:26.931Z" },
    ],
  };
  const coinLogs: ResourceLogsResponse = {
    roleId: ROLE_A,
    date: "2026-12-16",
    key: "salty-fish-coin",
    anchor: 4,
    pagination: { page: 1, pageSize: 4, total: 1, hasMore: false },
    items: [
      { id: 4, key: "salty-fish-coin", value: 10, delta: 10, sampleId: SAMPLE_3, createdAt: "2026-12-15T17:04:26.936Z" },
    ],
  };

  // Same sampleId groups together, legacy null sampleId NEVER merges even with identical timestamp
  const groups = groupResourceLogRows(page1.items);
  assert.equal(groups.length, 3);
  assert.equal(groups[0]!.sampleId, SAMPLE_3);
  assert.equal(groups[0]!.rows.length, 2);
  assert.equal(groups[1]!.sampleId, null);
  assert.equal(groups[1]!.rows.length, 1);
  assert.equal(groups[2]!.sampleId, null);
  assert.equal(groups[2]!.rows.length, 1);

  const queries: Array<{ roleId: string; query: Record<string, string | undefined> }> = [];
  const ctrl = createResourceLogsController({
    initialRoleId: ROLE_A,
    pageSize: 4,
    fetchPage: async (roleId, query) => {
      queries.push({ roleId, query });
      if (query.key === "salty-fish-coin" && query.date === "2026-12-16") {
        return coinLogs;
      }
      if (query.page === "2") return page2;
      return page1;
    },
    onStateChange: () => {},
  });

  // Page 1 omits anchor
  assert.equal(await ctrl.refresh(), true);
  assert.equal(queries[0]!.query.anchor, undefined);
  assert.equal(ctrl.getState().anchor, 8);
  assert.equal(ctrl.getState().items.length, 4);

  // Page 2 reuses anchor=8
  assert.equal(await ctrl.loadMore(), true);
  assert.equal(queries[1]!.query.page, "2");
  assert.equal(queries[1]!.query.anchor, "8");
  assert.equal(ctrl.getState().items.length, 8);
  assert.equal(ctrl.getState().pagination?.hasMore, false);

  // Changing filter resets page=1, drops old anchor & items
  assert.equal(
    await ctrl.setFilters({ key: "salty-fish-coin", date: "2026-12-16" }),
    true
  );
  assert.equal(queries[2]!.query.page, "1");
  assert.equal(queries[2]!.query.anchor, undefined);
  assert.equal(ctrl.getState().anchor, 4);
  assert.equal(ctrl.getState().items.length, 1);
});

test("C2 operation-logs: batch pagination with anchor, 64-bit decimal quantity string, unknown type/itemId, unconfirmed, manual runId, and 400/404 clearing", async () => {
  const batchPage1: OperationLogs = {
    roleId: ROLE_A,
    date: null,
    batchId: BATCH_OPEN,
    runId: null,
    anchor: 3,
    pagination: { page: 1, pageSize: 2, total: 3, hasMore: true },
    items: [
      {
        id: 3,
        batchId: BATCH_OPEN,
        runId: null,
        source: "action",
        action: "chest",
        sequence: 3,
        createdAt: "2026-12-15T17:04:26.960Z",
        receipt: {
          command: "item_openbox",
          requestedCount: 1,
          requestedResource: "wooden-chest",
          status: "responded",
          rewards: [
            { type: 52, itemId: 100001, quantity: "9007199254740993", key: "salty-fish-coin" },
            { type: 3, itemId: 1033, quantity: "3", key: "spirit-shell" },
            { type: 3, itemId: 1019, quantity: "21", key: null },
          ],
          costs: [{ type: 3, itemId: 2001, quantity: "1", key: "wooden-chest" }],
        },
      },
      {
        id: 2,
        batchId: BATCH_OPEN,
        runId: null,
        source: "action",
        action: "chest",
        sequence: 2,
        createdAt: "2026-12-15T17:04:26.960Z",
        receipt: {
          command: "item_openbox",
          requestedCount: 10,
          requestedResource: "wooden-chest",
          status: "responded",
          rewards: [],
          costs: [{ type: 3, itemId: 2001, quantity: "10", key: "wooden-chest" }],
        },
      },
    ],
  };

  const batchPage2: OperationLogs = {
    roleId: ROLE_A,
    date: null,
    batchId: BATCH_OPEN,
    runId: null,
    anchor: 3,
    pagination: { page: 2, pageSize: 2, total: 3, hasMore: false },
    items: [
      {
        id: 1,
        batchId: BATCH_OPEN,
        runId: null,
        source: "action",
        action: "chest",
        sequence: 1,
        createdAt: "2026-12-15T17:04:26.958Z",
        receipt: {
          command: "item_openbox",
          requestedCount: 10,
          requestedResource: "wooden-chest",
          status: "responded",
          rewards: [
            { type: 52, itemId: 100001, quantity: "9007199254740993", key: "salty-fish-coin" },
          ],
          costs: [{ type: 3, itemId: 2001, quantity: "10", key: "wooden-chest" }],
        },
      },
    ],
  };

  const noReceipt: OperationLogs = {
    roleId: ROLE_A,
    date: null,
    batchId: BATCH_RECRUIT,
    runId: null,
    anchor: 4,
    pagination: { page: 1, pageSize: 2, total: 1, hasMore: false },
    items: [
      {
        id: 4,
        batchId: BATCH_RECRUIT,
        runId: null,
        source: "action",
        action: "recruit",
        sequence: 1,
        createdAt: "2026-12-15T17:04:26.971Z",
        receipt: {
          command: "hero_recruit",
          requestedCount: 1,
          requestedResource: "recruit-token",
          status: "responded",
          rewards: null,
          costs: null,
        },
      },
    ],
  };

  const afterFailure: OperationLogs = {
    roleId: ROLE_A,
    date: "2026-12-16",
    batchId: null,
    runId: null,
    anchor: 6,
    pagination: { page: 1, pageSize: 2, total: 2, hasMore: false },
    items: [
      {
        id: 6,
        batchId: BATCH_FAILED,
        runId: null,
        source: "action",
        action: "chest",
        sequence: 2,
        createdAt: "2026-12-15T17:04:26.977Z",
        receipt: {
          command: "item_openbox",
          requestedCount: 10,
          requestedResource: "wooden-chest",
          status: "unconfirmed",
          rewards: null,
          costs: null,
        },
      },
      {
        id: 5,
        batchId: BATCH_FAILED,
        runId: null,
        source: "action",
        action: "chest",
        sequence: 1,
        createdAt: "2026-12-15T17:04:26.976Z",
        receipt: {
          command: "item_openbox",
          requestedCount: 10,
          requestedResource: "wooden-chest",
          status: "responded",
          rewards: null,
          costs: null,
        },
      },
    ],
  };

  const taskReceipts: OperationLogs = {
    roleId: ROLE_A,
    date: null,
    batchId: null,
    runId: RUN_MANUAL,
    anchor: 7,
    pagination: { page: 1, pageSize: 2, total: 1, hasMore: false },
    items: [
      {
        id: 7,
        batchId: RUN_MANUAL,
        runId: RUN_MANUAL,
        source: "manual",
        action: "daily-tasks",
        sequence: 1,
        createdAt: "2026-12-15T17:04:26.994Z",
        receipt: {
          command: "mail_claimallattachment",
          requestedCount: null,
          requestedResource: null,
          status: "responded",
          rewards: [{ type: 3, itemId: 1034, quantity: "5", key: "fish-pearl" }],
          costs: null,
        },
      },
    ],
  };

  // Big integer preserved verbatim as decimal string; unknown item uses type/itemId
  assert.equal(formatReceiptQuantity("9007199254740993"), "9007199254740993");
  assert.equal(
    formatReceiptItemLabel({ type: 3, itemId: 1019, quantity: "21", key: null }),
    "未知物品 (type 3 / itemId 1019)"
  );
  assert.equal(OPERATION_LOGS_UNCONFIRMED_TEXT, "执行结果未确认，请先核对");
  assert.equal(isPartialBatchView(batchPage1.pagination, batchPage1.items.length), true);

  const queries: Array<{ roleId: string; query: Record<string, string | undefined> }> = [];
  const ctrl = createOperationLogsController({
    initialRoleId: ROLE_A,
    initialBatchId: BATCH_OPEN,
    pageSize: 2,
    fetchPage: async (roleId, query) => {
      queries.push({ roleId, query });
      if (roleId === ROLE_B) {
        throw new ApiClientError("资源不存在", { status: 404, code: "RESOURCE_NOT_FOUND" });
      }
      if (query.batchId === BATCH_RECRUIT) return noReceipt;
      if (query.runId === RUN_MANUAL) return taskReceipts;
      if (query.date === "2026-12-16") return afterFailure;
      if (query.page === "2") return batchPage2;
      return batchPage1;
    },
    onStateChange: () => {},
  });

  // Page 1 omits anchor, Page 2 reuses anchor=3
  assert.equal(await ctrl.refresh(), true);
  assert.equal(queries[0]!.query.anchor, undefined);
  assert.equal(ctrl.getState().anchor, 3);
  assert.equal(ctrl.getState().items.length, 2);

  assert.equal(await ctrl.loadMore(), true);
  assert.equal(queries[1]!.query.anchor, "3");
  assert.equal(ctrl.getState().items.length, 3);
  assert.equal(groupOperationEntriesByBatch(ctrl.getState().items).length, 1);

  // Recruit (noReceipt): rewards=null, costs=null
  assert.equal(await ctrl.setFilters({ batchId: BATCH_RECRUIT }), true);
  assert.equal(ctrl.getState().items[0]!.receipt.rewards, null);
  assert.equal(ctrl.getState().items[0]!.receipt.costs, null);

  // After failure by date: seq 2 unconfirmed, seq 1 responded
  assert.equal(await ctrl.setFilters({ batchId: "", date: "2026-12-16" }), true);
  assert.equal(ctrl.getState().items[0]!.receipt.status, "unconfirmed");
  assert.equal(ctrl.getState().items[0]!.sequence, 2);

  // Task run receipt linked by runId, separate from openBoxes
  assert.equal(await ctrl.setFilters({ date: "", runId: RUN_MANUAL }), true);
  assert.equal(ctrl.getState().items[0]!.source, "manual");
  assert.equal(ctrl.getState().items[0]!.runId, RUN_MANUAL);

  // wrongRole (404) clears previous role & batch items completely
  assert.equal(await ctrl.setRole(ROLE_B, { runId: RUN_MANUAL }), false);
  assert.equal(ctrl.getState().items.length, 0);
  assert.equal(ctrl.getState().anchor, null);
  assert.equal(ctrl.getState().errorStatus, 404);
});

test("task run status replaces old pages, aborts stale requests and validates empty results", async () => {
  let resolvePending!: (value: unknown) => void;
  const pending = new Promise<unknown>((resolve) => { resolvePending = resolve; });
  const requests: Array<{ status?: string; page?: string; signal: AbortSignal }> = [];
  const failed: TaskRunSummary = {
    id: RUN_MANUAL,
    roleId: ROLE_A,
    roleName: "合成角色甲",
    trigger: "manual",
    status: "failed",
    startedAt: "2026-12-15T17:04:26.987Z",
    finishedAt: "2026-12-15T17:04:26.997Z",
    summary: "任务失败",
  };
  const ctrl = createTaskRunsController({
    initialRoleId: ROLE_A,
    pageSize: 1,
    fetchPage: async (query, signal) => {
      const { status, page } = query;
      requests.push({ status, page, signal });
      if (!status) return pending;
      const correct = status === "failed";
      return {
        status: "failed",
        date: query.date ?? null,
        roleId: query.roleId ?? null,
        items: correct ? [{ ...failed, id: page === "2" ? ROLE_A : failed.id }] : [],
        pagination: {
          page: Number(page), pageSize: 1, total: correct ? 2 : 0,
          hasMore: correct && page === "1",
        },
      };
    },
    onStateChange: () => {},
  });
  const unfiltered = ctrl.refresh();
  assert.equal(await ctrl.setFilters({ date: "2026-12-16", status: "failed" }), true);
  assert.equal(requests[0]?.signal.aborted, true);
  resolvePending(null);
  assert.equal(await unfiltered, false);
  assert.deepEqual(ctrl.getState().items, [failed]);
  assert.equal(await ctrl.loadMore(), true);
  assert.equal(ctrl.getState().items.length, 2);
  assert.equal(await ctrl.setFilters({ status: "running" }), false);
  assert.deepEqual(ctrl.getState().items, []);
  assert.match(ctrl.getState().error ?? "", /状态筛选不匹配/);
  assert.deepEqual(requests.map(({ status, page }) => [status, page]), [
    [undefined, "1"], ["failed", "1"], ["failed", "2"], ["running", "1"],
  ]);
});

test("C2 taskRuns & taskRunLogs: explicit pagination, cross-midnight clearDate, and WS log deduplication by ID", async () => {
  const run1: TaskRunSummary = {
    id: RUN_MANUAL,
    roleId: ROLE_A,
    roleName: "合成角色甲",
    trigger: "manual",
    status: "succeeded",
    startedAt: "2026-12-15T17:04:26.987Z",
    finishedAt: "2026-12-15T17:04:26.997Z",
    summary: "任务已完成",
  };

  const runsCtrl = createTaskRunsController({
    initialRoleId: ROLE_A,
    pageSize: 1,
    fetchPage: async (query) => ({
      pagination: { page: Number(query.page ?? "1"), pageSize: 1, total: 1, hasMore: false },
      date: query.date ?? null,
      roleId: query.roleId ?? null,
      items: [run1],
    }),
    onStateChange: () => {},
  });
  assert.equal(await runsCtrl.refresh(), true);
  assert.equal(runsCtrl.getState().items.length, 1);

  const log1: TaskLogEntry = {
    id: "8c7c9d08-9a5e-4b3e-9e0c-1cfeba79275c",
    runId: RUN_MANUAL,
    level: "info",
    message: "任务已排队",
    createdAt: "2026-12-15T15:59:59.000Z",
  };
  const log2: TaskLogEntry = {
    id: "428b81d3-0e53-4896-aed1-5ed2806edfba",
    runId: RUN_MANUAL,
    level: "info",
    message: "跨日执行中",
    createdAt: "2026-12-15T16:00:01.000Z",
  };

  const logsCtrl = createTaskRunLogsController({
    pageSize: 1,
    fetchPage: async (_runId, query) => {
      if (query.date === "2026-12-16") {
        return {
          pagination: { page: 1, pageSize: 1, total: 1, hasMore: false },
          date: "2026-12-16",
          roleId: ROLE_A,
          runId: RUN_MANUAL,
          items: [log2],
        };
      }
      if (query.page === "2") {
        return {
          pagination: { page: 2, pageSize: 1, total: 2, hasMore: false },
          date: null,
          roleId: ROLE_A,
          runId: RUN_MANUAL,
          items: [log2],
        };
      }
      return {
        pagination: { page: 1, pageSize: 1, total: 2, hasMore: true },
        date: null,
        roleId: ROLE_A,
        runId: RUN_MANUAL,
        items: [log1],
      };
    },
    onStateChange: () => {},
  });

  // Load filtered day first, then clearDate to view full cross-midnight run
  assert.equal(await logsCtrl.setTarget(RUN_MANUAL, ROLE_A, "2026-12-16"), true);
  assert.equal(logsCtrl.getState().items.length, 1);
  assert.equal(logsCtrl.getState().items[0]!.id, log2.id);

  assert.equal(await logsCtrl.clearDate(), true);
  assert.equal(logsCtrl.getState().items.length, 1);
  assert.equal(logsCtrl.getState().pagination?.hasMore, true);

  // Load page 2 appends log2
  assert.equal(await logsCtrl.loadMore(), true);
  assert.equal(logsCtrl.getState().items.length, 2);

  // WS duplicate log ID is ignored; new WS log ID is appended once
  logsCtrl.appendWsEntry(log2);
  assert.equal(logsCtrl.getState().items.length, 2);
  logsCtrl.appendWsEntry({
    id: "9156c6f9-ac3e-44df-8252-3d4e0c668634",
    runId: RUN_MANUAL,
    level: "info",
    message: "已完成 role_getroleinfo",
    createdAt: "2026-12-15T16:00:05.000Z",
  });
  assert.equal(logsCtrl.getState().items.length, 3);
});

const RUN_B_SAME_ROLE = "68c166cc-8ad0-4df6-983a-d2025b0cb551";
const RUN_ROLE_B = "9e7e80f3-f761-425f-b305-24ce8f457e61";
const RUN_FAILED = "7df9dc90-5440-4a8e-a4f8-b1749697cc21";

test("C2-01 resolveSyncedRunSelection: binds receipts to active run, prevents cross-role mixed requests, clears on empty filter, and hides hidden runs on status filter", () => {
  const runA: TaskRunSummary = {
    id: RUN_MANUAL,
    roleId: ROLE_A,
    roleName: "合成角色甲",
    trigger: "manual",
    status: "succeeded",
    startedAt: "2026-12-15T17:04:26.987Z",
    finishedAt: "2026-12-15T17:04:26.997Z",
    summary: "第一批记录",
  };
  const runB: TaskRunSummary = {
    id: RUN_B_SAME_ROLE,
    roleId: ROLE_A,
    roleName: "合成角色甲",
    trigger: "manual",
    status: "succeeded",
    startedAt: "2026-12-15T18:00:00.000Z",
    finishedAt: "2026-12-15T18:00:05.000Z",
    summary: "第二批独立记录",
  };
  const runRoleB: TaskRunSummary = {
    id: RUN_ROLE_B,
    roleId: ROLE_B,
    roleName: "合成角色乙",
    trigger: "manual",
    status: "succeeded",
    startedAt: "2026-12-15T18:05:00.000Z",
    finishedAt: "2026-12-15T18:05:05.000Z",
    summary: "角色乙运行",
  };
  const runFailed: TaskRunSummary = {
    id: RUN_FAILED,
    roleId: ROLE_A,
    roleName: "合成角色甲",
    trigger: "manual",
    status: "failed",
    startedAt: "2026-12-15T18:10:00.000Z",
    finishedAt: "2026-12-15T18:10:05.000Z",
    summary: "执行失败",
  };

  // runs_switch: after viewing run A receipts, selecting run B re-binds receipt runId to run B
  const switchedSameRole = resolveSyncedRunSelection({
    runs: [runA, runB],
    statusFilter: "all",
    selectedRunId: runB.id,
    receiptRunIdFilter: runA.id,
  });
  assert.equal(switchedSameRole.selectedRun?.id, runB.id);
  assert.equal(switchedSameRole.effectiveReceiptRunId, runB.id);

  // runs_secondrole-hub: switching to role B's run NEVER leaves role A's runId paired with role B
  const switchedOtherRole = resolveSyncedRunSelection({
    runs: [runA, runRoleB],
    statusFilter: "all",
    selectedRunId: runRoleB.id,
    receiptRunIdFilter: runA.id,
  });
  assert.equal(switchedOtherRole.selectedRun?.roleId, ROLE_B);
  assert.equal(switchedOtherRole.effectiveReceiptRunId, runRoleB.id);

  // runs_switchdate: date with no matching runs clears selectedRun and receipt filter
  const emptyDayRuns = resolveSyncedRunSelection({
    runs: [],
    statusFilter: "all",
    selectedRunId: runA.id,
    receiptRunIdFilter: runA.id,
  });
  assert.equal(emptyDayRuns.selectedRun, null);
  assert.equal(emptyDayRuns.effectiveReceiptRunId, "");

  // runs_status: filtering to failed when page 1 only has succeeded runs NEVER falls back to succeeded run
  const statusEmpty = resolveSyncedRunSelection({
    runs: [runA, runB],
    statusFilter: "failed",
    selectedRunId: runA.id,
    receiptRunIdFilter: runA.id,
  });
  assert.equal(statusEmpty.filteredRuns.length, 0);
  assert.equal(statusEmpty.selectedRun, null);
  assert.equal(statusEmpty.effectiveReceiptRunId, "");

  // After loading page 2 with failed run, failed run is selected cleanly
  const statusFound = resolveSyncedRunSelection({
    runs: [runA, runB, runFailed],
    statusFilter: "failed",
    selectedRunId: runFailed.id,
    receiptRunIdFilter: "",
  });
  assert.equal(statusFound.filteredRuns.length, 1);
  assert.equal(statusFound.selectedRun?.id, runFailed.id);
  assert.equal(statusFound.effectiveReceiptRunId, "");
});

test("C2-02 dailyStatus: rejects whole-payload yesterday response on default today and clears state on cross-midnight without auto-refetch", async () => {
  const yesterdayPayload: DailyStatusResponse = {
    roleId: ROLE_A,
    sampledAt: "2026-12-15T08:00:00.000Z",
    configVersion: "demo",
    date: "2026-12-15",
    items: [
      {
        key: "daily.arena",
        condition: 13,
        progress: 1,
        target: 1,
        rewardId: 8,
        claimState: "claimable",
        status: "done",
        updatedAt: "2026-12-15T08:00:00.000Z",
        detail: "1/1",
      },
    ],
  };

  let currentToday = "2026-12-16";
  let calls = 0;
  const deferred: { resolve?: (v: unknown) => void } = {};
  const ctrl = createDailyStatusController({
    initialRoleId: ROLE_A,
    getTodayShanghai: () => currentToday,
    fetchDailyStatus: async (_roleId, query) => {
      calls += 1;
      if (calls === 1) {
        // daily_yesterday: refreshTodayVerified receives whole yesterday payload
        return yesterdayPayload;
      }
      if (query.date === "2026-12-15") {
        return yesterdayPayload;
      }
      if (calls === 3) {
        // Initial valid snapshot on 2026-12-16
        return makeDailyResponse({ date: "2026-12-16" });
      }
      // Cross-midnight in-flight refresh
      return new Promise((resolve) => {
        deferred.resolve = resolve;
      });
    },
    onStateChange: () => {},
  });

  // 1. Default-today refresh MUST reject whole-payload yesterday response
  assert.equal(await ctrl.refreshTodayVerified(), false);
  assert.equal(ctrl.getState().data, null);
  assert.match(ctrl.getState().error ?? "", /2026-12-15.*2026-12-16/);

  // 2. Explicit historical date 2026-12-15 still validates against selected date
  assert.equal(await ctrl.setDate("2026-12-15"), true);
  assert.equal(ctrl.getState().data?.date, "2026-12-15");

  // 3. Back to default today (2026-12-16) loads today's snapshot
  assert.equal(await ctrl.clearDate(), true);
  assert.equal(ctrl.getState().data?.date, "2026-12-16");

  // 4. Cross-midnight while refresh is in flight clears old today state and does NOT auto-refetch
  const callsBeforeCrossDay = calls;
  const inFlightRefresh = ctrl.refreshTodayVerified();
  assert.equal(calls, callsBeforeCrossDay + 1);
  currentToday = "2026-12-17";
  deferred.resolve?.(makeDailyResponse({ date: "2026-12-16" }));
  assert.equal(await inFlightRefresh, false);
  assert.equal(ctrl.getState().data, null);
  assert.match(ctrl.getState().error ?? "", /跨日.*2026-12-17/);
  // Must NOT auto-reconnect or auto-claim
  assert.equal(calls, callsBeforeCrossDay + 1);
});

test("C2-03 explicit pagination: rejects missing identity/pagination metadata, mixed pageSize, and same-anchor total drift while keeping legacy unpaginated compatibility", async () => {
  const alienLog: TaskLogEntry = {
    id: "11111111-1111-4111-8111-111111111111",
    runId: RUN_B_SAME_ROLE,
    level: "info",
    message: "外来明细",
    createdAt: "2026-12-15T17:04:26.900Z",
  };
  const validLog: TaskLogEntry = {
    id: "22222222-2222-4222-8222-222222222222",
    runId: RUN_MANUAL,
    level: "info",
    message: "本批次明细",
    createdAt: "2026-12-15T17:04:26.900Z",
  };

  // runs_noidentity / runs_nodata: explicit pagination rejects stripped outer metadata + alien rows
  const strippedAlien = validateTaskLogsResponse(
    { items: [alienLog] },
    { runId: RUN_MANUAL, roleId: ROLE_A, date: null, page: 1, pageSize: 20, explicitPagination: true }
  );
  assert.equal(strippedAlien.ok, false);

  const strippedSameRun = validateTaskLogsResponse(
    { items: [validLog] },
    { runId: RUN_MANUAL, roleId: ROLE_A, date: null, page: 1, pageSize: 20, explicitPagination: true }
  );
  assert.equal(strippedSameRun.ok, false);

  // Legacy unpaginated call still works for matching rows, but rejects alien runId rows
  const legacyValid = validateTaskLogsResponse(
    { items: [validLog] },
    { runId: RUN_MANUAL, roleId: ROLE_A, date: null, page: 1, explicitPagination: false }
  );
  assert.equal(legacyValid.ok, true);
  const legacyAlien = validateTaskLogsResponse(
    { items: [alienLog] },
    { runId: RUN_MANUAL, roleId: ROLE_A, date: null, page: 1, explicitPagination: false }
  );
  assert.equal(legacyAlien.ok, false);

  // runs_wrongsize: TaskRuns rejects stripped pagination and pageSize mismatch
  const strippedRuns = validateTaskRunsResponse(
    { items: [] },
    { roleId: ROLE_A, date: null, page: 1, pageSize: 20, explicitPagination: true }
  );
  assert.equal(strippedRuns.ok, false);
  const wrongSizeRuns = validateTaskRunsResponse(
    {
      roleId: ROLE_A,
      date: null,
      pagination: { page: 2, pageSize: 19, total: 23, hasMore: false },
      items: Array.from({ length: 4 }, (_, i) => ({
        id: `00000000-0000-4000-8000-0000000000${String(10 + i)}`,
        roleId: ROLE_A,
        roleName: "合成角色甲",
        trigger: "manual" as const,
        status: "succeeded" as const,
        startedAt: "2026-12-15T17:04:26.987Z",
        finishedAt: "2026-12-15T17:04:26.997Z",
        summary: `run-${i}`,
      })),
    },
    { roleId: ROLE_A, date: null, page: 2, pageSize: 20, minTotal: 24, explicitPagination: true }
  );
  assert.equal(wrongSizeRuns.ok, false);

  // inv_mixedsize: ResourceLogs page 2 with pageSize 19 / total 23 instead of 20 / 24 is rejected and NOT merged
  const invPage1: ResourceLogsResponse = {
    roleId: ROLE_A,
    date: null,
    key: null,
    anchor: 24,
    pagination: { page: 1, pageSize: 20, total: 24, hasMore: true },
    items: Array.from({ length: 20 }, (_, i) => ({
      id: 24 - i,
      key: "gold" as const,
      value: 1000 + i,
      delta: 1,
      sampleId: SAMPLE_1,
      createdAt: "2026-12-15T17:04:26.900Z",
    })),
  };
  const invBadPage2: ResourceLogsResponse = {
    roleId: ROLE_A,
    date: null,
    key: null,
    anchor: 24,
    pagination: { page: 2, pageSize: 19, total: 23, hasMore: false },
    items: Array.from({ length: 4 }, (_, i) => ({
      id: 4 - i,
      key: "gold" as const,
      value: 900 + i,
      delta: 1,
      sampleId: SAMPLE_1,
      createdAt: "2026-12-15T17:04:26.900Z",
    })),
  };
  const resCtrl = createResourceLogsController({
    initialRoleId: ROLE_A,
    pageSize: 20,
    fetchPage: async (_roleId, query) => (query.page === "2" ? invBadPage2 : invPage1),
    onStateChange: () => {},
  });
  assert.equal(await resCtrl.refresh(), true);
  assert.equal(await resCtrl.loadMore(), false);
  assert.equal(resCtrl.getState().items.length, 20);
  assert.equal(resCtrl.getState().pagination?.hasMore, true);
  assert.match(resCtrl.getState().error ?? "", /每页条数/);

  // op_mixedsize: OperationLogs page 2 with pageSize 19 / total 23 instead of 20 / 24 is rejected and NOT merged
  const makeOpRow = (id: number) => ({
    id,
    batchId: BATCH_OPEN,
    runId: null,
    source: "action" as const,
    action: "chest",
    sequence: id,
    createdAt: "2026-12-15T17:04:26.900Z",
    receipt: {
      command: "item_openbox",
      requestedCount: 1,
      requestedResource: "wooden-chest" as const,
      status: "responded" as const,
      rewards: [],
      costs: [],
    },
  });
  const opPage1: OperationLogs = {
    roleId: ROLE_A,
    date: null,
    batchId: null,
    runId: null,
    anchor: 24,
    pagination: { page: 1, pageSize: 20, total: 24, hasMore: true },
    items: Array.from({ length: 20 }, (_, i) => makeOpRow(24 - i)),
  };
  const opBadPage2: OperationLogs = {
    roleId: ROLE_A,
    date: null,
    batchId: null,
    runId: null,
    anchor: 24,
    pagination: { page: 2, pageSize: 19, total: 23, hasMore: false },
    items: Array.from({ length: 4 }, (_, i) => makeOpRow(4 - i)),
  };
  const opCtrl = createOperationLogsController({
    initialRoleId: ROLE_A,
    pageSize: 20,
    fetchPage: async (_roleId, query) => (query.page === "2" ? opBadPage2 : opPage1),
    onStateChange: () => {},
  });
  assert.equal(await opCtrl.refresh(), true);
  assert.equal(await opCtrl.loadMore(), false);
  assert.equal(opCtrl.getState().items.length, 20);
  assert.equal(opCtrl.getState().pagination?.hasMore, true);
  assert.match(opCtrl.getState().error ?? "", /每页条数/);
});

test("C2-04 runs_ws: preserves 0..56 server order across desktop (pageSize=50) and mobile (pageSize=20) with duplicate WS pushes and run switching", async () => {
  const makeLog = (pos: number, runId = RUN_MANUAL): TaskLogEntry => ({
    id: `00000000-0000-4000-8000-${String(pos).padStart(12, "0")}`,
    runId,
    level: "info",
    message: `line-${pos}`,
    createdAt: new Date(Date.parse("2026-12-15T17:00:00.000Z") + pos * 1000).toISOString(),
  });

  for (const pageSize of [50, 20]) {
    const dbLogs: TaskLogEntry[] = Array.from({ length: 56 }, (_, i) => makeLog(i));

    const ctrl = createTaskRunLogsController({
      pageSize,
      fetchPage: async (runId, query) => {
        const page = Number(query.page ?? "1");
        const size = Number(query.pageSize ?? String(pageSize));
        const rows = runId === RUN_MANUAL ? dbLogs : [makeLog(0, runId)];
        const offset = (page - 1) * size;
        const slice = rows.slice(offset, offset + size);
        return {
          runId,
          roleId: ROLE_A,
          date: query.date ?? null,
          pagination: {
            page,
            pageSize: size,
            total: rows.length,
            hasMore: offset + size < rows.length,
          },
          items: slice,
        };
      },
      onStateChange: () => {},
    });

    // Load page 1 (0..49 on desktop, 0..19 on mobile)
    assert.equal(await ctrl.setTarget(RUN_MANUAL, ROLE_A, ""), true);
    assert.equal(ctrl.getState().pagedItems.length, pageSize);
    assert.equal(ctrl.getState().liveItems.length, 0);

    // Push position 56 twice via WS AND persist it into DB; also push duplicate old row & foreign run/role rows
    const live56 = makeLog(56);
    dbLogs.push(live56);
    ctrl.appendWsEntry({ ...live56, roleId: ROLE_A, position: 56 });
    ctrl.appendWsEntry({ ...live56, roleId: ROLE_A, position: 56 });
    ctrl.appendWsEntry({ ...dbLogs[5]!, roleId: ROLE_A, position: 5 });
    ctrl.appendWsEntry({ ...makeLog(99, RUN_B_SAME_ROLE), roleId: ROLE_A, position: 99 });
    ctrl.appendWsEntry({ ...makeLog(98, RUN_MANUAL), roleId: ROLE_B, position: 98 });

    assert.equal(ctrl.getState().pagedItems.length, pageSize);
    assert.equal(ctrl.getState().liveItems.length, 1);
    assert.equal(ctrl.getState().liveItems[0]!.message, "line-56");

    // Load remaining pages until complete
    while (ctrl.getState().pagination?.hasMore) {
      assert.equal(await ctrl.loadMore(), true);
    }

    const finalState = ctrl.getState();
    assert.equal(finalState.pagedItems.length, 57);
    assert.equal(finalState.liveItems.length, 0);
    assert.equal(finalState.items.length, 57);
    assert.deepEqual(
      finalState.items.map((e) => e.message),
      Array.from({ length: 57 }, (_, i) => `line-${i}`)
    );

    // Switching to another run clears previous paged/live entries cleanly
    assert.equal(await ctrl.setTarget(RUN_B_SAME_ROLE, ROLE_A, ""), true);
    assert.equal(ctrl.getState().items.length, 1);
    assert.equal(ctrl.getState().liveItems.length, 0);
    assert.equal(ctrl.getState().items[0]!.runId, RUN_B_SAME_ROLE);
  }
});

test("C2-05 pagination errors: 400 on page 2 clears stale items, anchor, and pagination while 429 preserves verified page 1", async () => {
  // 1. resourceLogs inv_400 & 429
  const resPage1: ResourceLogsResponse = {
    roleId: ROLE_A,
    date: null,
    key: null,
    anchor: 10,
    pagination: { page: 1, pageSize: 2, total: 4, hasMore: true },
    items: [
      { id: 10, key: "gold", value: 2000, delta: 10, sampleId: SAMPLE_1, createdAt: "2026-12-15T17:04:26.900Z" },
      { id: 9, key: "diamond", value: 600, delta: 5, sampleId: SAMPLE_1, createdAt: "2026-12-15T17:04:26.900Z" },
    ],
  };
  let nextErrStatus: 400 | 429 | null = 429;
  const resCtrl = createResourceLogsController({
    initialRoleId: ROLE_A,
    pageSize: 2,
    fetchPage: async (_roleId, query) => {
      if (query.page === "2" && nextErrStatus !== null) {
        throw new ApiClientError(`HTTP ${nextErrStatus}`, { status: nextErrStatus, code: "ERR" });
      }
      return resPage1;
    },
    onStateChange: () => {},
  });
  assert.equal(await resCtrl.refresh(), true);
  // 429 preserves verified page 1
  assert.equal(await resCtrl.loadMore(), false);
  assert.equal(resCtrl.getState().items.length, 2);
  assert.equal(resCtrl.getState().anchor, 10);
  assert.equal(resCtrl.getState().pagination?.hasMore, true);
  assert.equal(resCtrl.getState().errorStatus, 429);

  // 400 clears items, anchor, and pagination completely
  nextErrStatus = 400;
  assert.equal(await resCtrl.loadMore(), false);
  assert.equal(resCtrl.getState().items.length, 0);
  assert.equal(resCtrl.getState().anchor, null);
  assert.equal(resCtrl.getState().pagination, null);
  assert.equal(resCtrl.getState().errorStatus, 400);

  // Manual refresh recovers cleanly
  nextErrStatus = null;
  assert.equal(await resCtrl.refresh(), true);
  assert.equal(resCtrl.getState().items.length, 2);

  // 2. taskRunLogs runs_clear400 & 429
  const logPage1 = {
    runId: RUN_MANUAL,
    roleId: ROLE_A,
    date: null,
    pagination: { page: 1, pageSize: 1, total: 2, hasMore: true },
    items: [
      {
        id: "8c7c9d08-9a5e-4b3e-9e0c-1cfeba79275c",
        runId: RUN_MANUAL,
        level: "info" as const,
        message: "第一条日志",
        createdAt: "2026-12-15T17:00:00.000Z",
      },
    ],
  };
  let logErrStatus: 400 | 429 | null = 429;
  const logsCtrl = createTaskRunLogsController({
    pageSize: 1,
    fetchPage: async (_runId, query) => {
      if (query.page === "2" && logErrStatus !== null) {
        throw new ApiClientError(`HTTP ${logErrStatus}`, { status: logErrStatus, code: "ERR" });
      }
      return logPage1;
    },
    onStateChange: () => {},
  });
  assert.equal(await logsCtrl.setTarget(RUN_MANUAL, ROLE_A, ""), true);
  assert.equal(await logsCtrl.loadMore(), false);
  assert.equal(logsCtrl.getState().items.length, 1);
  assert.equal(logsCtrl.getState().pagination?.hasMore, true);
  assert.equal(logsCtrl.getState().errorStatus, 429);

  logErrStatus = 400;
  assert.equal(await logsCtrl.loadMore(), false);
  assert.equal(logsCtrl.getState().items.length, 0);
  assert.equal(logsCtrl.getState().pagedItems.length, 0);
  assert.equal(logsCtrl.getState().liveItems.length, 0);
  assert.equal(logsCtrl.getState().pagination, null);
  assert.equal(logsCtrl.getState().errorStatus, 400);

  logErrStatus = null;
  assert.equal(await logsCtrl.refresh(), true);
  assert.equal(logsCtrl.getState().items.length, 1);
});
