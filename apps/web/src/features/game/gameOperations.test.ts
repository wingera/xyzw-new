import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  confirmGameOperation,
  gameOperationCatalog,
  GameOperationSchema,
  type GameOperation,
  type GameOperationKind,
  type GameOperationPreview,
  type GameOperationReady,
  type GameOperationReceipt,
  type RoleSummary,
} from "@xyzw/contracts";
import {
  API_CLIENT_UNREADABLE_RESPONSE,
  ApiClientError,
} from "@/lib/api-client";
import {
  ALL_GAME_OPERATION_KINDS,
  canConfirmGameOperation,
  clearGameOperationPendingStore,
  clearPendingGameOperation,
  createGameOperationController,
  createInitialGameOperationState,
  formatOperationCostLine,
  formatOperationExpectedValue,
  formatOperationTargetSummary,
  getGameOperationDescriptor,
  readPendingGameOperation,
  resolveWorkbenchRoleIdentity,
  validateGameOperationOptionsResponse,
  validateGameOperationPreviewResponse,
  type GameOperationViewState,
} from "./gameOperations";
import { GameOperationForm } from "./components/GameOperationForms";
import { GameOperationWorkbench } from "./components/GameOperationWorkbench";
import { matchesLineupResearchQuote } from "./lineupResearch";
import { formatOperationActionLabel } from "@/features/task-control/operationLogs";

const ROLE_A = "11111111-1111-4111-8111-111111111111";
const ROLE_B = "22222222-2222-4222-8222-222222222222";
const REQ_1 = "33333333-3333-4333-8333-333333333333";
const REQ_2 = "44444444-4444-4444-8444-444444444444";

const ALL_OPERATION_EXAMPLES: GameOperation[] = [
  { kind: "hero.upgradeStar", heroId: 101 },
  { kind: "artifact.unload", heroId: 101 },
  { kind: "book.upgrade", heroId: 101 },
  { kind: "camp.replaceReward", index: 1 },
  { kind: "equipment.cancelEnchant", heroId: 101, part: 1, face: 0 },
  { kind: "equipment.switchQuench", heroId: 101, part: 1 },
  { kind: "equipment.enchant", heroId: 101, targetHeroId: 102, part: 1, face: 0 },
  { kind: "tower.buyEnergy", energy: 3 },
  { kind: "tower.claimPrivilege" },
  { kind: "tower.claimTask", taskId: 1 },
  {
    kind: "hero.setLevels",
    levels: [
      { heroId: 101, level: 85 },
      { heroId: 102, level: 70 },
    ],
  },
  { kind: "hero.exchange", heroId: 101, targetHeroId: 102 },
  { kind: "hero.upgradeLevel", heroId: 101, levels: 5 },
  { kind: "hero.upgradeOrder", heroId: 103 },
  { kind: "hero.rebirth", heroId: 104 },
  { kind: "research.upgrade", researchId: 101, mode: "max" },
  { kind: "research.reset", type: 4 },
  { kind: "merge.auto" },
  { kind: "merge.claimCost" },
  { kind: "pearl.exchangeSkill", pearlId: 11, targetPearlId: 12 },
  { kind: "pearl.replaceSkill", pearlId: 11, skillId: 15 },
  { kind: "pearl.unloadSkill", pearlId: 11 },
  { kind: "crystal.switch", heroId: 101 },
];

function makeReadyPreview(
  operation: GameOperation,
  overrides?: Partial<GameOperationReady>
): GameOperationReady {
  const [title, risk, notice] = gameOperationCatalog[operation.kind];
  const checkedAt = "2026-12-26T06:00:00.000Z";
  const expiresAt = "2026-12-26T06:02:00.000Z";
  const defaultCosts =
    risk === "spend"
      ? [
          {
            currency: "diamond" as const,
            itemId: null,
            amount: 60,
            allowFree: false,
            balance: 2000,
          },
        ]
      : operation.kind === "research.reset"
        ? [
            {
              currency: "diamond" as const,
              itemId: null,
              amount: 20,
              allowFree: true,
              balance: 2000,
            },
          ]
        : [];
  const defaultChanges =
    operation.kind === "camp.replaceReward"
      ? [
          {
            key: `camp.reward.${operation.index}`,
            label: `奖池第 ${operation.index + 1} 格`,
            before: "物品#1011 x12",
            expected: null,
          },
        ]
      : operation.kind === "merge.auto"
        ? [
            {
              key: "merge.pieces",
              label: "棋盘可合成棋子数",
              before: "6",
              expected: null,
            },
          ]
        : [
            {
              key: "target.value",
              label: "目标状态",
              before: "1",
              expected: "2",
            },
          ];

  return {
    status: "ready",
    roleId: ROLE_A,
    gameRoleId: "542",
    operation,
    checkedAt,
    expiresAt,
    requestId: REQ_1,
    title,
    risk,
    notice,
    configVersion: "test_operations",
    costs: defaultCosts,
    changes: defaultChanges,
    ...overrides,
  };
}

function makeReceipt(
  preview: GameOperationReady,
  status: GameOperationReceipt["status"] = "confirmed",
  reason: GameOperationReceipt["reason"] = null
): GameOperationReceipt {
  const submittedAt = "2026-12-26T06:00:10.000Z";
  const finishedAt = status === "pending" ? null : "2026-12-26T06:00:12.000Z";
  const values = preview.changes.map((c) =>
    c.expected !== null ? c.expected : c.key === "merge.pieces" ? "4" : "物品#1012 x12"
  );
  const balances = preview.costs.map((c) => c.balance - c.amount);

  if (status === "pending") {
    return {
      preview,
      submittedAt,
      status: "pending",
      reason: null,
      evidence: null,
      finishedAt: null,
    };
  }
  if (status === "confirmed") {
    return {
      preview,
      submittedAt,
      status: "confirmed",
      reason: null,
      evidence: {
        values,
        balances,
        checkedAt: "2026-12-26T06:00:11.000Z",
        matches: true,
      },
      finishedAt,
    };
  }
  const hasEvidence = reason === "state_mismatch";
  return {
    preview,
    submittedAt,
    status: "unconfirmed",
    reason: reason ?? "reply_unconfirmed",
    evidence: hasEvidence
      ? {
          values: preview.changes.map((c) => c.before),
          balances: preview.costs.map((c) => c.balance),
          checkedAt: "2026-12-26T06:00:11.000Z",
          matches: false,
        }
      : null,
    finishedAt,
  };
}

test("all manual operation kinds pass the shared schema and preview without executing", async () => {
  clearGameOperationPendingStore();
  assert.equal(ALL_GAME_OPERATION_KINDS.length, 23);
  assert.equal(ALL_OPERATION_EXAMPLES.length, ALL_GAME_OPERATION_KINDS.length);
  const seenKinds = new Set<GameOperationKind>();

  let executeCalls = 0;
  let previewCalls = 0;
  let currentState: GameOperationViewState | null = null;

  const ctrl = createGameOperationController({
    accountId: "user-1",
    roleId: ROLE_A,
    expectedGameRoleId: "542",
    fetchOptions: async () => ({
      roleId: ROLE_A,
      gameRoleId: "542",
      checkedAt: "2026-12-26T06:00:00.000Z",
      section: "heroes",
      items: [],
    }),
    previewOperation: async (_roleId, operation) => {
      previewCalls += 1;
      return makeReadyPreview(operation);
    },
    executeOperation: async () => {
      executeCalls += 1;
      throw new Error("execute must not be called during preview");
    },
    fetchList: async () => ({ roleId: ROLE_A, items: [] }),
    fetchReceipt: async () => {
      throw new Error("not called");
    },
    verifyOperation: async () => {
      throw new Error("not called");
    },
    now: () => Date.parse("2026-12-26T06:00:05.000Z"),
    onStateChange: (s) => {
      currentState = s;
    },
  });

  for (const op of ALL_OPERATION_EXAMPLES) {
    assert.ok(GameOperationSchema.safeParse(op).success, `schema valid for ${op.kind}`);
    seenKinds.add(op.kind);
    const desc = getGameOperationDescriptor(op.kind);
    assert.equal(formatOperationActionLabel(op.kind), desc.title);
    assert.ok(formatOperationTargetSummary(op).length > 0);

    const ok = await ctrl.requestPreview(op);
    assert.equal(ok, true, `preview succeeded for ${op.kind}`);
    assert.equal(currentState!.preview?.status, "ready");
    assert.equal(currentState!.preview?.operation.kind, op.kind);
  }

  assert.deepEqual(seenKinds, new Set(ALL_GAME_OPERATION_KINDS));
  assert.equal(previewCalls, ALL_GAME_OPERATION_KINDS.length);
  assert.equal(executeCalls, 0);
  // Unknown operation action label still falls back safely
  assert.equal(formatOperationActionLabel("unknown.custom"), "unknown.custom");
  ctrl.dispose();
});

test("reset operations cannot default confirm; param edit, role switch, and expiry invalidate confirmation", async () => {
  clearGameOperationPendingStore();
  let nowMs = Date.parse("2026-12-26T06:00:10.000Z");
  let executeCalls = 0;

  const rebirthOp: GameOperation = { kind: "hero.rebirth", heroId: 104 };
  const ctrl = createGameOperationController({
    accountId: "user-1",
    roleId: ROLE_A,
    expectedGameRoleId: "542",
    fetchOptions: async () => ({}),
    previewOperation: async (_r, op) => makeReadyPreview(op),
    executeOperation: async (_r, payload) => {
      executeCalls += 1;
      return makeReceipt(makeReadyPreview(payload.operation));
    },
    fetchList: async () => ({ roleId: ROLE_A, items: [] }),
    fetchReceipt: async () => ({}),
    verifyOperation: async () => ({}),
    now: () => nowMs,
    onStateChange: () => {},
  });

  await ctrl.requestPreview(rebirthOp);
  // Reset operation requires explicit acknowledgment
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), false);
  const blockedExecute = await ctrl.confirmAndExecute();
  assert.equal(blockedExecute, false);
  assert.equal(executeCalls, 0);

  // Explicit ack enables confirm
  ctrl.setResetAcknowledged(true);
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), true);

  // Editing params clears preview and ack
  ctrl.setDraftOperation({ kind: "hero.rebirth", heroId: 105 });
  assert.equal(ctrl.getState().preview, null);
  assert.equal(ctrl.getState().resetAcknowledged, false);

  // Re-preview and let it expire (> 120s)
  await ctrl.requestPreview(rebirthOp);
  ctrl.setResetAcknowledged(true);
  nowMs = Date.parse("2026-12-26T06:02:01.000Z");
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), false);
  const expiredResult = await ctrl.confirmAndExecute();
  assert.equal(expiredResult, false);
  assert.equal(executeCalls, 0);

  // Role switch clears preview immediately
  nowMs = Date.parse("2026-12-26T06:00:15.000Z");
  await ctrl.requestPreview({ kind: "book.upgrade", heroId: 101 });
  assert.equal(ctrl.getState().preview?.status, "ready");
  ctrl.setContext("user-1", ROLE_B, "999");
  assert.equal(ctrl.getState().preview, null);
  assert.equal(ctrl.getState().roleId, ROLE_B);
  ctrl.dispose();
});

test("truncated 2xx / timeout / 404 / interrupted never auto-re-executes and recovers by original requestId", async () => {
  clearGameOperationPendingStore();
  const bookOp: GameOperation = { kind: "book.upgrade", heroId: 101 };
  const preview = makeReadyPreview(bookOp);
  let executeCalls = 0;
  let lookupCalls = 0;
  let receiptToReturn: "404" | GameOperationReceipt = "404";

  const ctrl = createGameOperationController({
    accountId: "user-1",
    roleId: ROLE_A,
    expectedGameRoleId: "542",
    fetchOptions: async () => ({}),
    previewOperation: async () => preview,
    executeOperation: async (_roleId, body) => {
      executeCalls += 1;
      // Verify confirmGameOperation shape
      assert.deepEqual(body, confirmGameOperation(preview, true));
      throw new ApiClientError("truncated 200", {
        status: 200,
        code: API_CLIENT_UNREADABLE_RESPONSE,
      });
    },
    fetchList: async () => ({ roleId: ROLE_A, items: [] }),
    fetchReceipt: async (_roleId, requestId) => {
      lookupCalls += 1;
      assert.equal(requestId, REQ_1);
      if (receiptToReturn === "404") {
        throw new ApiClientError("not found", {
          status: 404,
          code: "RESOURCE_NOT_FOUND",
        });
      }
      return receiptToReturn;
    },
    verifyOperation: async () => ({}),
    now: () => Date.parse("2026-12-26T06:00:10.000Z"),
    onStateChange: () => {},
  });

  await ctrl.requestPreview(bookOp);
  await ctrl.confirmAndExecute();

  // Execute called exactly once; automatic recovery queried original requestId once (got 404)
  assert.equal(executeCalls, 1);
  assert.equal(lookupCalls, 1);
  assert.equal(ctrl.getState().pendingExecution?.requestId, REQ_1);
  assert.equal(ctrl.getState().pendingExecution?.serverAcknowledged, true);
  assert.equal(ctrl.getState().pendingExecution?.notFoundOnce, true);

  // Server acknowledged 2xx -> dismiss must remain forbidden
  ctrl.dismissPendingExecution();
  assert.equal(ctrl.getState().pendingExecution?.requestId, REQ_1);

  // Subsequent lookup returns pending, then interrupted (unconfirmed)
  receiptToReturn = makeReceipt(preview, "pending");
  const pendingRec = await ctrl.lookupReceiptByRequestId();
  assert.equal(pendingRec?.status, "pending");
  assert.equal(ctrl.getState().pendingExecution?.requestId, REQ_1);

  receiptToReturn = makeReceipt(preview, "unconfirmed", "interrupted");
  const interruptedRec = await ctrl.lookupReceiptByRequestId();
  assert.equal(interruptedRec?.status, "unconfirmed");
  assert.equal(interruptedRec?.reason, "interrupted");
  assert.equal(ctrl.getState().pendingExecution, null);
  assert.equal(executeCalls, 1);
  ctrl.dispose();
});

test("verifyReceipt records standalone observation and NEVER mutates historical receipt even when matches=true", async () => {
  clearGameOperationPendingStore();
  const op: GameOperation = { kind: "book.upgrade", heroId: 101 };
  const preview = makeReadyPreview(op, { requestId: REQ_2 });
  const unconfirmedReceipt = makeReceipt(preview, "unconfirmed", "readback_failed");

  const ctrl = createGameOperationController({
    accountId: "user-1",
    roleId: ROLE_A,
    expectedGameRoleId: "542",
    fetchOptions: async () => ({}),
    previewOperation: async () => preview,
    executeOperation: async () => unconfirmedReceipt,
    fetchList: async () => ({ roleId: ROLE_A, items: [unconfirmedReceipt] }),
    fetchReceipt: async () => unconfirmedReceipt,
    verifyOperation: async (_roleId, requestId) => ({
      roleId: ROLE_A,
      requestId,
      gameRoleId: "542",
      evidence: {
        values: ["2"],
        balances: [],
        checkedAt: "2026-12-26T06:05:00.000Z",
        matches: true,
      },
    }),
    now: () => Date.parse("2026-12-26T06:00:10.000Z"),
    onStateChange: () => {},
  });

  await ctrl.loadRecentReceipts();
  assert.equal(ctrl.getState().activeReceipt?.status, "unconfirmed");
  assert.equal(ctrl.getState().activeReceipt?.reason, "readback_failed");

  const verified = await ctrl.verifyReceipt(REQ_2);
  assert.equal(verified, true);
  // Standalone observation saved
  assert.equal(ctrl.getState().verificationsByRequestId[REQ_2]?.evidence.matches, true);
  // Historical receipt remains strictly unconfirmed/readback_failed!
  assert.equal(ctrl.getState().activeReceipt?.status, "unconfirmed");
  assert.equal(ctrl.getState().activeReceipt?.reason, "readback_failed");
  assert.equal(ctrl.getState().recentReceipts[0]?.status, "unconfirmed");
  ctrl.dispose();
});

test("lineup research limits the workbench to the selected upgrade and blocks a changed quote", () => {
  const role: RoleSummary = {
    id: ROLE_A,
    name: "测试主号",
    server: "S100",
    tokenMasked: "****",
    gameRoleId: "542",
    autoTaskEnabled: true,
    connectionState: "connected",
    lastActiveAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
  };
  const candidate = { researchId: 101, currentLevel: 1, savedLevel: 2 };
  const operation = { kind: "research.upgrade", researchId: 101, mode: "one" } as const;
  const now = Date.now();
  const aligned = makeReadyPreview(operation, {
    checkedAt: new Date(now - 1000).toISOString(),
    expiresAt: new Date(now + 60000).toISOString(),
    costs: [
      { currency: "gold", itemId: null, amount: 10000, balance: 20000, allowFree: false },
      { currency: "item", itemId: 1014, amount: 24, balance: 100, allowFree: false },
    ],
    changes: [{ key: "research.101", label: "科技 101", before: "1", expected: "2" }],
  });
  const stale = { ...aligned, changes: [{ ...aligned.changes[0]!, before: "2", expected: "3" }] };
  assert.equal(matchesLineupResearchQuote(aligned, candidate), true);
  assert.equal(matchesLineupResearchQuote(stale, candidate), false);
  assert.equal(matchesLineupResearchQuote({ ...aligned, operation: { ...operation, mode: "max" } }, candidate), false);

  function render(preview: GameOperationReady | null) {
    return renderToStaticMarkup(React.createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      React.createElement(GameOperationWorkbench, {
        role,
        lineupResearch: candidate,
        initialState: {
          ...createInitialGameOperationState("user-1", ROLE_A, "542"),
          draftOperation: operation,
          preview,
        },
      })
    ));
  }
  const before = render(null);
  assert.match(before, /升一级 · Lv\.1 → Lv\.2/);
  assert.ok(!before.includes("升满 (max)"));
  assert.ok(!before.includes("重置俱乐部科技"));
  assert.ok(!before.includes("确认执行"));
  const matchedHtml = render(aligned);
  assert.match(matchedHtml, /费用与余额核对/);
  assert.match(matchedHtml, /<button(?![^>]*\sdisabled=")[^>]*>确认执行<\/button>/);
  const staleHtml = render(stale);
  assert.match(staleHtml, /实时研究目标与阵容预览已不一致/);
  assert.match(staleHtml, /<button[^>]*disabled=""[^>]*>确认执行<\/button>/);
});

test("GameOperationWorkbench renders preview costs (allowFree), expected=null, blocked, and receipt cleanly", () => {
  const role: RoleSummary = {
    id: ROLE_A,
    name: "测试主号",
    server: "S100",
    tokenMasked: "tok_***",
    gameRoleId: "542",
    autoTaskEnabled: true,
    connectionState: "connected",
    lastActiveAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
  };
  const resetPreview = makeReadyPreview({ kind: "research.reset", type: 4 });
  assert.ok(formatOperationCostLine(resetPreview.costs[0]!).includes("可能免单"));

  const campPreview = makeReadyPreview({ kind: "camp.replaceReward", index: 1 });
  assert.equal(formatOperationExpectedValue(campPreview.changes[0]!), "结果待核对");

  const initialState: GameOperationViewState = {
    ...createInitialGameOperationState("user-1", ROLE_A, "542"),
    draftOperation: resetPreview.operation,
    preview: resetPreview,
    activeReceipt: makeReceipt(campPreview, "confirmed"),
    recentReceipts: [makeReceipt(campPreview, "confirmed")],
  };

  const qc = new QueryClient();
  const html = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(GameOperationWorkbench, {
        role,
        initialState,
      })
    )
  );
  assert.ok(html.includes("高风险重置确认"));
  assert.ok(html.includes("可能免单"));
  assert.ok(html.includes("游戏 ID 542"));
  assert.ok(html.includes("结果待核对"));
  assert.ok(html.includes("已核对确认"));

  const blockedPreview: GameOperationPreview = {
    status: "blocked",
    roleId: ROLE_A,
    gameRoleId: "542",
    operation: { kind: "tower.claimPrivilege" },
    checkedAt: "2026-12-26T06:00:00.000Z",
    title: "领取怪异塔军团权限",
    risk: "claim",
    notice: "仅领取当前满足人数条件的下一档。",
    reason: "not_eligible",
    message: "军团达标人数不足 15 人",
  };
  const blockedHtml = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(GameOperationWorkbench, {
        role,
        initialState: {
          ...createInitialGameOperationState("user-1", ROLE_A, "542"),
          preview: blockedPreview,
        },
      })
    )
  );
  assert.ok(blockedHtml.includes("军团达标人数不足 15 人"));
  assert.ok(!blockedHtml.includes("确认执行"));
});

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("P0 regression: looking up an older receipt A never clears another pending lock B, and list recovery validates identity + operation", async () => {
  clearGameOperationPendingStore();
  const opA: GameOperation = { kind: "hero.upgradeOrder", heroId: 103 };
  const opB: GameOperation = { kind: "book.upgrade", heroId: 101 };
  const previewA = makeReadyPreview(opA, { requestId: REQ_1 });
  const previewB = makeReadyPreview(opB, { requestId: REQ_2 });
  const pendingReceiptA = makeReceipt(previewA, "pending");
  const confirmedReceiptA = makeReceipt(previewA, "confirmed");
  const confirmedReceiptB = makeReceipt(previewB, "confirmed");

  let receiptAResponse: Promise<unknown> | GameOperationReceipt = confirmedReceiptA;
  let receiptBResponse: "404" | GameOperationReceipt = "404";
  let listItems: GameOperationReceipt[] = [pendingReceiptA];

  const makeCtrl = () =>
    createGameOperationController({
      accountId: "user-1",
      roleId: ROLE_A,
      expectedGameRoleId: "542",
      fetchOptions: async () => ({}),
      previewOperation: async (_r, op) =>
        op.kind === "book.upgrade" ? previewB : previewA,
      executeOperation: async () => {
        throw new ApiClientError("truncated 200", {
          status: 200,
          code: API_CLIENT_UNREADABLE_RESPONSE,
        });
      },
      fetchList: async () => ({ roleId: ROLE_A, items: listItems }),
      fetchReceipt: async (_roleId, requestId) => {
        if (requestId === REQ_1) {
          return await receiptAResponse;
        }
        if (receiptBResponse === "404") {
          throw new ApiClientError("not found", {
            status: 404,
            code: "RESOURCE_NOT_FOUND",
          });
        }
        return receiptBResponse;
      },
      verifyOperation: async () => ({}),
      now: () => Date.parse("2026-12-26T06:00:10.000Z"),
      onStateChange: () => {},
    });

  const ctrl = makeCtrl();
  await ctrl.loadRecentReceipts();
  assert.equal(ctrl.getState().activeReceipt?.preview.requestId, REQ_1);

  // Interleaved case 1: A resolves BEFORE B executes -> A updates, B still locks cleanly
  receiptAResponse = pendingReceiptA;
  const beforeB = await ctrl.lookupReceiptByRequestId(REQ_1);
  assert.equal(beforeB?.status, "pending");

  // Interleaved case 2: another entry starts looking up A BEFORE B executes, then ctrl executes & locks B, then A resolves AFTER B is locked
  const ctrlOther = makeCtrl();
  await ctrlOther.loadRecentReceipts();
  const deferredA = createDeferred<GameOperationReceipt>();
  receiptAResponse = deferredA.promise;
  const earlyLookupA = ctrlOther.lookupReceiptByRequestId(REQ_1);

  await ctrl.requestPreview(opB);
  await ctrl.confirmAndExecute();
  assert.equal(ctrl.getState().pendingExecution?.requestId, REQ_2);
  assert.equal(ctrlOther.getState().pendingExecution?.requestId, REQ_2);
  const errorForB = ctrl.getState().executeError;
  assert.ok(errorForB && errorForB.includes("404"));

  // Late A resolution arrives while B is locked
  deferredA.resolve(confirmedReceiptA);
  await earlyLookupA;
  assert.equal(ctrl.getState().pendingExecution?.requestId, REQ_2);
  assert.equal(ctrlOther.getState().pendingExecution?.requestId, REQ_2);
  assert.equal(ctrl.getState().executeError, errorForB);
  assert.equal(
    ctrlOther.getState().recentReceipts.find((r) => r.preview.requestId === REQ_1)
      ?.status,
    "confirmed"
  );
  ctrlOther.dispose();

  // Direct clearPendingGameOperation with mismatched requestId must refuse to clear B
  assert.equal(clearPendingGameOperation("user-1", ROLE_A, REQ_1), false);
  assert.equal(readPendingGameOperation("user-1", ROLE_A)?.requestId, REQ_2);

  // Interleaved case 3: explicitly select A and click lookup on the same entry while B is locked
  ctrl.selectReceipt(pendingReceiptA);
  receiptAResponse = confirmedReceiptA;
  const lookedUpA = await ctrl.lookupReceiptByRequestId(REQ_1);
  assert.equal(lookedUpA?.status, "confirmed");
  assert.equal(ctrl.getState().activeReceipt?.preview.requestId, REQ_1);
  assert.equal(ctrl.getState().activeReceipt?.status, "confirmed");
  // B's lock and 404 prompt must remain untouched
  assert.equal(ctrl.getState().pendingExecution?.requestId, REQ_2);
  assert.equal(ctrl.getState().executeError, errorForB);

  // Remounting / opening another workbench entry still retains B's lock
  const ctrlReloaded = makeCtrl();
  assert.equal(ctrlReloaded.getState().pendingExecution?.requestId, REQ_2);

  // List recovery with same requestId REQ_2 but mismatched gameRoleId or operation must NOT clear B
  listItems = [
    makeReceipt(
      makeReadyPreview(opB, { requestId: REQ_2, gameRoleId: "999" }),
      "confirmed"
    ),
    makeReceipt(makeReadyPreview(opA, { requestId: REQ_2 }), "confirmed"),
  ];
  await ctrlReloaded.loadRecentReceipts();
  assert.equal(ctrlReloaded.getState().pendingExecution?.requestId, REQ_2);

  // Only a valid terminal receipt matching B clears B's lock
  receiptBResponse = confirmedReceiptB;
  const lookedUpB = await ctrl.lookupReceiptByRequestId(REQ_2);
  assert.equal(lookedUpB?.status, "confirmed");
  assert.equal(ctrl.getState().pendingExecution, null);
  assert.equal(ctrlReloaded.getState().pendingExecution, null);

  ctrl.dispose();
  ctrlReloaded.dispose();
});

test("P1 #3 regression: options vs preview never leave loading stuck, and editing/clearing drops late previews", async () => {
  clearGameOperationPendingStore();
  const op101: GameOperation = { kind: "book.upgrade", heroId: 101 };
  const op102: GameOperation = { kind: "book.upgrade", heroId: 102 };

  let previewDeferred = createDeferred<GameOperationPreview>();
  let optionsDeferred = createDeferred<unknown>();

  const ctrl = createGameOperationController({
    accountId: "user-1",
    roleId: ROLE_A,
    expectedGameRoleId: "542",
    fetchOptions: async (_roleId, _req, signal) => {
      return await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
        void optionsDeferred.promise.then(resolve, reject);
      });
    },
    previewOperation: async (_roleId, _op, signal) => {
      // Intentionally ignore abort in some runs to verify seq guard also drops late responses
      return await new Promise((resolve, reject) => {
        if (signal.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        void previewDeferred.promise.then(resolve, reject);
      });
    },
    executeOperation: async () => ({}),
    fetchList: async () => ({ roleId: ROLE_A, items: [] }),
    fetchReceipt: async () => ({}),
    verifyOperation: async () => ({}),
    now: () => Date.parse("2026-12-26T06:00:10.000Z"),
    onStateChange: () => {},
  });

  // Case A: slow preview interrupted by loadOptions -> previewLoading must clear immediately & not backfill
  previewDeferred = createDeferred();
  optionsDeferred = createDeferred();
  const slowPreview = ctrl.requestPreview(op101);
  assert.equal(ctrl.getState().previewLoading, true);

  const loadOpt = ctrl.loadOptions("heroes");
  assert.equal(ctrl.getState().previewLoading, false);
  assert.equal(ctrl.getState().optionsLoading, "heroes");

  optionsDeferred.resolve({
    roleId: ROLE_A,
    gameRoleId: "542",
    checkedAt: "2026-12-26T06:00:00.000Z",
    section: "heroes",
    items: [],
  });
  assert.equal(await loadOpt, true);
  assert.equal(ctrl.getState().optionsLoading, null);
  assert.equal(ctrl.getState().previewLoading, false);

  // Late preview 101 arrives after options finished -> must be ignored
  previewDeferred.resolve(makeReadyPreview(op101));
  assert.equal(await slowPreview, false);
  assert.equal(ctrl.getState().preview, null);
  assert.equal(ctrl.getState().previewLoading, false);

  // Case B: slow options interrupted by requestPreview -> optionsLoading clears & preview succeeds
  optionsDeferred = createDeferred();
  previewDeferred = createDeferred();
  const slowOpt = ctrl.loadOptions("heroes");
  assert.equal(ctrl.getState().optionsLoading, "heroes");

  const nextPreview = ctrl.requestPreview(op102);
  assert.equal(ctrl.getState().optionsLoading, null);
  assert.equal(ctrl.getState().previewLoading, true);

  previewDeferred.resolve(makeReadyPreview(op102));
  assert.equal(await nextPreview, true);
  assert.equal(await slowOpt, false);
  assert.equal(ctrl.getState().optionsLoading, null);
  const previewAfterSwitch = ctrl.getState().preview;
  assert.equal(previewAfterSwitch?.status, "ready");
  assert.equal(
    previewAfterSwitch?.operation.kind === "book.upgrade"
      ? previewAfterSwitch.operation.heroId
      : null,
    102
  );

  // Case C: editing draft (101 -> 102) while 101 preview is in flight discards late 101 response
  previewDeferred = createDeferred();
  const editedPreview = ctrl.requestPreview(op101);
  assert.equal(ctrl.getState().previewLoading, true);
  ctrl.setDraftOperation(null);
  assert.equal(ctrl.getState().previewLoading, false);
  assert.equal(ctrl.getState().preview, null);

  previewDeferred.resolve(makeReadyPreview(op101));
  assert.equal(await editedPreview, false);
  assert.equal(ctrl.getState().preview, null);
  assert.equal(ctrl.getState().previewLoading, false);

  // Case D: clearPreview while in-flight also discards late response
  previewDeferred = createDeferred();
  const clearedPreview = ctrl.requestPreview(op101);
  ctrl.clearPreview();
  previewDeferred.resolve(makeReadyPreview(op101));
  assert.equal(await clearedPreview, false);
  assert.equal(ctrl.getState().preview, null);

  // UI mutual exclusion check on GameOperationForm
  const loadingPreviewHtml = renderToStaticMarkup(
    React.createElement(GameOperationForm, {
      kind: "book.upgrade",
      options: {},
      optionsLoading: null,
      previewLoading: true,
      onLoadOptions: () => {},
      onDraftChange: () => {},
      onRequestPreview: () => {},
    })
  );
  assert.match(loadingPreviewHtml, /<button[^>]*disabled=""[^>]*>.*加载武将与装备候选/);

  const loadingOptionsHtml = renderToStaticMarkup(
    React.createElement(GameOperationForm, {
      kind: "book.upgrade",
      options: {},
      optionsLoading: "heroes",
      previewLoading: false,
      onLoadOptions: () => {},
      onDraftChange: () => {},
      onRequestPreview: () => {},
    })
  );
  assert.match(loadingOptionsHtml, /<button[^>]*type="submit"[^>]*disabled=""[^>]*>生成操作预览/);

  ctrl.dispose();
});

test("P1 #4 regression: two entries for the same role keep at most the latest confirmation, while other roles stay independent", async () => {
  clearGameOperationPendingStore();
  const nowMs = Date.parse("2026-12-26T06:00:10.000Z");
  const rebirthOp: GameOperation = { kind: "hero.rebirth", heroId: 104 };
  const book101: GameOperation = { kind: "book.upgrade", heroId: 101 };
  const book102: GameOperation = { kind: "book.upgrade", heroId: 102 };

  let ctrl1PreviewDeferred: ReturnType<typeof createDeferred<GameOperationPreview>> | null =
    null;

  const makeEntry = (
    accountId: string,
    roleId: string,
    gameRoleId: string,
    useDeferred = false
  ) =>
    createGameOperationController({
      accountId,
      roleId,
      expectedGameRoleId: gameRoleId,
      fetchOptions: async () => ({}),
      previewOperation: async (_r, op) => {
        if (useDeferred && ctrl1PreviewDeferred) {
          return await ctrl1PreviewDeferred.promise;
        }
        return makeReadyPreview(op, {
          roleId,
          gameRoleId,
          requestId: op.kind === "book.upgrade" && op.heroId === 102 ? REQ_2 : REQ_1,
        });
      },
      executeOperation: async () => ({}),
      fetchList: async () => ({ roleId, items: [] }),
      fetchReceipt: async () => ({}),
      verifyOperation: async () => ({}),
      now: () => nowMs,
      onStateChange: () => {},
    });

  const entry1 = makeEntry("user-1", ROLE_A, "542", true);
  const entry2 = makeEntry("user-1", ROLE_A, "542", false);
  const otherRoleEntry = makeEntry("user-1", ROLE_B, "999", false);

  // Entry 1 previews reset op and user ticks high-risk ack
  await entry1.requestPreview(rebirthOp);
  entry1.setResetAcknowledged(true);
  assert.equal(canConfirmGameOperation(entry1.getState(), nowMs), true);

  // Different role previews independently — must NOT clear entry 1
  await otherRoleEntry.requestPreview(book101);
  assert.equal(canConfirmGameOperation(otherRoleEntry.getState(), nowMs), true);
  assert.equal(canConfirmGameOperation(entry1.getState(), nowMs), true);

  // Entry 2 for the SAME role starts previewing 102 -> clears entry 1's confirmation & reset ack immediately
  await entry2.requestPreview(book102);
  assert.equal(entry1.getState().preview, null);
  assert.equal(entry1.getState().resetAcknowledged, false);
  assert.equal(canConfirmGameOperation(entry1.getState(), nowMs), false);
  assert.equal(canConfirmGameOperation(entry2.getState(), nowMs), true);
  assert.equal(canConfirmGameOperation(otherRoleEntry.getState(), nowMs), true);

  // Out-of-order concurrent previews: entry 1 starts slow preview, entry 2 starts & finishes faster, then entry 1 resolves late
  ctrl1PreviewDeferred = createDeferred();
  const slowEntry1 = entry1.requestPreview(book101);
  assert.equal(entry2.getState().preview, null);
  assert.equal(canConfirmGameOperation(entry2.getState(), nowMs), false);

  await entry2.requestPreview(book102);
  assert.equal(canConfirmGameOperation(entry2.getState(), nowMs), true);

  ctrl1PreviewDeferred.resolve(
    makeReadyPreview(book101, { roleId: ROLE_A, gameRoleId: "542" })
  );
  assert.equal(await slowEntry1, false);
  assert.equal(entry1.getState().preview, null);
  assert.equal(canConfirmGameOperation(entry1.getState(), nowMs), false);
  assert.equal(canConfirmGameOperation(entry2.getState(), nowMs), true);

  entry1.dispose();
  entry2.dispose();
  otherRoleEntry.dispose();
});

test("P1 #5 regression: missing, invalid, or mismatched gameRoleId blocks confirmation until refreshed and re-previewed", async (t) => {
  clearGameOperationPendingStore();
  const nowMs = Date.parse("2026-12-26T06:00:10.000Z");
  const bookOp: GameOperation = { kind: "book.upgrade", heroId: 101 };
  const readyPreview = makeReadyPreview(bookOp, { gameRoleId: "542" });
  t.mock.timers.enable({ apis: ["Date"], now: nowMs });
  let executeCalls = 0;

  const ctrl = createGameOperationController({
    accountId: "user-1",
    roleId: ROLE_A,
    expectedGameRoleId: null,
    fetchOptions: async () => ({}),
    previewOperation: async () => readyPreview,
    executeOperation: async () => {
      executeCalls += 1;
      return makeReceipt(readyPreview, "confirmed");
    },
    fetchList: async () => ({ roleId: ROLE_A, items: [] }),
    fetchReceipt: async () => ({}),
    verifyOperation: async () => ({}),
    now: () => nowMs,
    onStateChange: () => {},
  });

  // 1. Missing gameRoleId (null)
  await ctrl.requestPreview(bookOp);
  assert.equal(ctrl.getState().preview?.status, "ready");
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), false);
  assert.equal(await ctrl.confirmAndExecute(), false);
  assert.equal(executeCalls, 0);

  // Workbench renders "游戏 ID 未核实", refresh button, and disabled confirm button
  const qc = new QueryClient();
  const unverifiedRole: RoleSummary = {
    id: ROLE_A,
    name: "未核实号",
    server: "S100",
    tokenMasked: "tok_***",
    gameRoleId: null,
    autoTaskEnabled: true,
    connectionState: "connected",
    lastActiveAt: null,
    createdAt: "2026-12-20T00:00:00.000Z",
  };
  const unverifiedHtml = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(GameOperationWorkbench, {
        role: unverifiedRole,
        initialState: {
          ...createInitialGameOperationState("user-1", ROLE_A, null),
          draftOperation: bookOp,
          preview: readyPreview,
        },
      })
    )
  );
  assert.ok(unverifiedHtml.includes("游戏 ID 未核实"));
  assert.ok(unverifiedHtml.includes("刷新角色资料"));
  assert.match(unverifiedHtml, /<button[^>]*disabled=""[^>]*>确认执行<\/button>/);

  // 2. Invalid format gameRoleId ("abc" / "0")
  ctrl.setContext("user-1", ROLE_A, "abc");
  await ctrl.requestPreview(bookOp);
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), false);
  assert.equal(await ctrl.confirmAndExecute(), false);
  assert.equal(executeCalls, 0);

  ctrl.setContext("user-1", ROLE_A, "0");
  await ctrl.requestPreview(bookOp);
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), false);
  assert.equal(await ctrl.confirmAndExecute(), false);
  assert.equal(executeCalls, 0);

  // 3. Mismatched gameRoleId ("541" vs preview "542")
  ctrl.setContext("user-1", ROLE_A, "541");
  const mismatchPreviewOk = await ctrl.requestPreview(bookOp);
  assert.equal(mismatchPreviewOk, false);
  assert.equal(ctrl.getState().preview, null);
  assert.equal(ctrl.getState().previewErrorReason, "identity_mismatch");
  assert.deepEqual(ctrl.getState().identityMismatch, {
    source: "preview",
    expectedGameRoleId: "541",
    actualGameRoleId: "542",
  });
  assert.equal(
    canConfirmGameOperation(
      {
        ...createInitialGameOperationState("user-1", ROLE_A, "541"),
        draftOperation: bookOp,
        preview: readyPreview,
      },
      nowMs
    ),
    false
  );
  assert.equal(executeCalls, 0);

  // Workbench mismatch branch renders both error text AND a direct "刷新角色资料" button (with no confirm button)
  const mismatchedRole: RoleSummary = {
    ...unverifiedRole,
    name: "身份冲突号",
    gameRoleId: "541",
  };
  const mismatchHtml = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(GameOperationWorkbench, {
        role: mismatchedRole,
        initialState: ctrl.getState(),
      })
    )
  );
  assert.ok(mismatchHtml.includes("541"));
  assert.ok(mismatchHtml.includes("542"));
  assert.ok(mismatchHtml.includes("刷新角色资料"));
  assert.ok(!mismatchHtml.includes(">确认执行<"));

  // Options mismatch also returns structured identity_mismatch reason and exposes "刷新角色资料"
  const optionsMismatchChecked = validateGameOperationOptionsResponse(
    {
      roleId: ROLE_A,
      gameRoleId: "542",
      checkedAt: "2026-12-26T06:00:00.000Z",
      section: "heroes",
      items: [],
    },
    { roleId: ROLE_A, section: "heroes", expectedGameRoleId: "541" }
  );
  assert.equal(optionsMismatchChecked.ok, false);
  if (!optionsMismatchChecked.ok) {
    assert.equal(optionsMismatchChecked.reason, "identity_mismatch");
    assert.deepEqual(optionsMismatchChecked.mismatch, {
      expectedGameRoleId: "541",
      actualGameRoleId: "542",
    });
  }
  const previewMismatchChecked = validateGameOperationPreviewResponse(
    readyPreview,
    { roleId: ROLE_A, operation: bookOp, expectedGameRoleId: "541" }
  );
  assert.equal(previewMismatchChecked.ok, false);
  if (!previewMismatchChecked.ok) {
    assert.equal(previewMismatchChecked.reason, "identity_mismatch");
    assert.deepEqual(previewMismatchChecked.mismatch, {
      expectedGameRoleId: "541",
      actualGameRoleId: "542",
    });
  }
  const optionsMismatchHtml = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(GameOperationWorkbench, {
        role: mismatchedRole,
        initialState: {
          ...createInitialGameOperationState("user-1", ROLE_A, "541"),
          optionsError: optionsMismatchChecked.ok ? null : optionsMismatchChecked.error,
          optionsErrorReason: "identity_mismatch",
        },
      })
    )
  );
  assert.ok(optionsMismatchHtml.includes("刷新角色资料"));

  // resolveWorkbenchRoleIdentity: refreshed valid ID overrides stale valid prop ID (541 -> 542),
  // respects account/role boundaries, never falls back to stale valid ID when refreshed to null/invalid,
  // and yields when parent prop updates to a newer value.
  assert.deepEqual(
    resolveWorkbenchRoleIdentity({
      accountId: "user-1",
      roleId: ROLE_A,
      roleGameRoleId: "541",
      refreshedIdentity: {
        accountId: "user-1",
        roleId: ROLE_A,
        baseGameRoleId: "541",
        gameRoleId: "542",
      },
    }),
    { verifiedGameRoleId: "542", effectiveExpectedGameRoleId: "542" }
  );
  assert.deepEqual(
    resolveWorkbenchRoleIdentity({
      accountId: "user-1",
      roleId: ROLE_A,
      roleGameRoleId: "541",
      refreshedIdentity: {
        accountId: "user-1",
        roleId: ROLE_A,
        baseGameRoleId: "541",
        gameRoleId: null,
      },
    }),
    { verifiedGameRoleId: null, effectiveExpectedGameRoleId: null }
  );
  assert.deepEqual(
    resolveWorkbenchRoleIdentity({
      accountId: "user-2",
      roleId: ROLE_A,
      roleGameRoleId: "541",
      refreshedIdentity: {
        accountId: "user-1",
        roleId: ROLE_A,
        baseGameRoleId: "541",
        gameRoleId: "542",
      },
    }),
    { verifiedGameRoleId: "541", effectiveExpectedGameRoleId: "541" }
  );
  assert.deepEqual(
    resolveWorkbenchRoleIdentity({
      accountId: "user-1",
      roleId: ROLE_A,
      roleGameRoleId: "543",
      refreshedIdentity: {
        accountId: "user-1",
        roleId: ROLE_A,
        baseGameRoleId: "541",
        gameRoleId: "542",
      },
    }),
    { verifiedGameRoleId: "543", effectiveExpectedGameRoleId: "543" }
  );

  // 4. Refreshed identity -> clears old preview (must re-preview) -> re-preview matches -> confirm succeeds
  ctrl.setContext("user-1", ROLE_A, null);
  await ctrl.requestPreview(bookOp);
  assert.equal(ctrl.getState().preview?.status, "ready");
  // Identity updated after profile refresh -> forces re-preview
  ctrl.setContext("user-1", ROLE_A, "542");
  assert.equal(ctrl.getState().preview, null);
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), false);

  await ctrl.requestPreview(bookOp);
  assert.equal(canConfirmGameOperation(ctrl.getState(), nowMs), true);
  assert.equal(await ctrl.confirmAndExecute(), true);
  assert.equal(executeCalls, 1);

  ctrl.dispose();
});
