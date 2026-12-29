import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ResourceBatchSchema, type ResourceBatch } from "@xyzw/contracts";
import { ApiClientError } from "@/lib/api-client";
import {
  createInitialResourceBatchState,
  createResourceBatchController,
} from "../resourceBatches";
import {
  arenaBatchStatus,
  arenaCooldownText,
  stopArenaBatch,
} from "./arenaBatchStatus";

const roleId = randomUUID();
const stamp = "2026-12-28T23:51:53.170Z";
function activeBatch(): ResourceBatch {
  return ResourceBatchSchema.parse({
    roleId,
    requestId: randomUUID(),
    batchId: randomUUID(),
    version: 5,
    action: { actionId: "arena", count: 90, teamId: 2, restoreTeamAfter: true },
    status: "running",
    reason: null,
    initial: null,
    progress: null,
    startedAt: stamp,
    updatedAt: stamp,
    lines: [
      {
        key: "arena-ticket",
        planned: 90,
        before: 7,
        balance: 7,
        remaining: 89,
        completed: 0,
        unconfirmed: 1,
      },
    ],
  });
}

test("interrupted arena no longer holds the start lock, preserves counts and suppresses automatic game login", () => {
  const state = createInitialResourceBatchState(roleId);
  const batch = activeBatch();
  state.batch = batch;
  assert.equal(arenaBatchStatus(state, roleId).locked, true);
  assert.equal(arenaBatchStatus(state, roleId).canAutoRefresh, false);
  batch.status = "stopping";
  assert.equal(arenaBatchStatus(state, roleId).stopping, true);
  batch.status = "failed";
  batch.reason = "interrupted";
  const status = arenaBatchStatus(state, roleId);
  assert.equal(status.running, false);
  assert.equal(status.locked, false);
  assert.equal(status.canAutoRefresh, false);
  assert.match(status.result!, /待核对 1 场，未发送 89 场/);
  assert.equal(arenaBatchStatus(state, randomUUID()).result, null);
  state.pendingStart = {
    roleId,
    requestId: randomUUID(),
    action: batch.action,
    label: "竞技场",
    notFoundOnce: false,
    serverAcknowledged: true,
  };
  assert.equal(arenaBatchStatus(state, roleId).locked, true);
});

test("a stop conflict looks up the same arena batch and never starts a second fight", async () => {
  const batch = activeBatch();
  const requests: string[] = [];
  const controller = createResourceBatchController({
    initialRoleId: roleId,
    fetchLatest: async () => ({ roleId, batch }),
    stopBatch: async (_, id) => {
      assert.equal(id, batch.batchId);
      requests.push("stop");
      throw new ApiClientError("冲突", { status: 409, code: "CONFLICT" });
    },
    fetchById: async (_, id) => {
      assert.equal(id, batch.batchId);
      requests.push("read");
      return { ...batch, version: 6, status: "failed", reason: "interrupted" };
    },
    startBatch: async () => assert.fail("unexpected new fight"),
    verifyBatch: async () => assert.fail("unexpected live verification"),
    onStateChange: () => {},
  });
  try {
    await controller.loadLatest();
    const stop = stopArenaBatch(controller, roleId);
    assert.equal(
      arenaBatchStatus(controller.getState(), roleId).stopping,
      true,
    );
    await Promise.all([stop, stopArenaBatch(controller, roleId)]);
    assert.deepEqual(requests, ["stop", "read"]);
    assert.equal(arenaBatchStatus(controller.getState(), roleId).locked, false);
    assert.equal(
      controller.requestConfirmation({ actionId: "arena", count: 1 }),
      true,
    );
  } finally {
    controller.dispose();
  }
});

test("another resource batch cannot be stopped via the arena panel", async () => {
  const batch = activeBatch();
  batch.action = { actionId: "fish", type: 1, count: 90 };
  batch.lines[0]!.key = "normal-fishing-rod";
  const controller = createResourceBatchController({
    initialRoleId: roleId,
    fetchLatest: async () => ({ roleId, batch }),
    fetchById: async () => assert.fail(),
    stopBatch: async () => assert.fail("not an arena"),
    startBatch: async () => assert.fail(),
    verifyBatch: async () => assert.fail(),
    onStateChange: () => {},
  });
  try {
    await controller.loadLatest();
    const status = arenaBatchStatus(controller.getState(), roleId);
    assert.ok(status.otherActive && status.locked && !status.running);
    await stopArenaBatch(controller, roleId);
  } finally {
    controller.dispose();
  }
});

test("cooldown expires at its deadline and never rounds a remaining fraction down to zero", () => {
  const now = Date.parse(stamp);
  assert.equal(arenaCooldownText(now + 300000, now), "05:00");
  assert.equal(arenaCooldownText(now + 1, now), "00:01");
  assert.equal(arenaCooldownText(now, now), null);
  assert.equal(arenaCooldownText(now - 1000, now), null);
});

test("a hung stop request resumes a local lookup after ten seconds without replaying either action", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const batch = activeBatch();
  let reads = 0,
    stops = 0;
  const controller = createResourceBatchController({
    initialRoleId: roleId,
    fetchLatest: async () => ({
      roleId,
      batch:
        ++reads === 1
          ? batch
          : { ...batch, version: 6, status: "failed", reason: "interrupted" },
    }),
    stopBatch: async (_, __, signal) => {
      stops++;
      return new Promise((_, reject) =>
        signal!.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      );
    },
    fetchById: async () => assert.fail(),
    startBatch: async () => assert.fail(),
    verifyBatch: async () => assert.fail(),
    onStateChange: () => {},
  });
  try {
    await controller.loadLatest();
    const stopping = stopArenaBatch(controller, roleId);
    t.mock.timers.tick(9999);
    assert.equal(reads, 1);
    t.mock.timers.tick(1);
    await stopping;
    assert.equal(stops, 1);
    assert.equal(reads, 2);
    assert.equal(controller.getState().batch?.status, "failed");
    assert.equal(arenaBatchStatus(controller.getState(), roleId).locked, false);
  } finally {
    controller.dispose();
  }
});
