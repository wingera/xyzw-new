import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  SNOW_EVENT,
  SnowOverviewSchema,
  SnowStateSchema,
  type SnowOverview,
} from "@xyzw/contracts";
import { newestSnowOverview, snowViewState } from "./snowInventory";

const roleId = randomUUID();
const stamp = (s: number) => new Date(SNOW_EVENT.opens + s * 1000).toISOString();
function inventory(s: number, ordinary: number, gold: number) {
  return SnowOverviewSchema.parse({
    roleId,
    activityId: SNOW_EVENT.id,
    sampledAt: stamp(s),
    progress: { recruit: 0, chest: 0, catch: 0, jar: 0, gold: 0 },
    wishProgress: null,
    stock: {
      "recruit-token": 0,
      "gold-fishing-rod": 0,
      diamond: 488,
      "wooden-chest": 0,
      "bronze-chest": 0,
      "golden-chest": 0,
      "platinum-chest": 0,
      "diamond-chest": 0,
    },
    items: { 5304: ordinary, 5305: gold, 5303: 0, 5311: 0, 5310: 0, 5307: 0, 5309: 0 },
    jars: 0,
  });
}

function state(overview: SnowOverview | null, requestId = randomUUID()) {
  const totals = { opened: 0, gold: 0, acquired: 0, goldAcquired: 0 };
  return SnowStateSchema.parse({
    roleId,
    logs: [],
    totals: { packs: { globe: totals, bottle: totals }, spent: [], gains: [], missingReceipts: 0 },
    batch: {
      roleId,
      input: {
        requestId,
        activityId: SNOW_EVENT.id,
        expectedProgress: 484,
        plan: { task: "pack", kind: "globe", mode: "single", count: 4 },
      },
      createdAt: stamp(1),
      updatedAt: stamp(2),
      completed: overview ? 1 : 0,
      status: overview ? "completed" : "running",
      inFlight: null,
      lastSentAt: null,
      message: null,
      overview,
    },
  });
}

test("a pending opening cannot roll gold back from 71 to a stale 67 during repeated polling", () => {
  const stale = inventory(1, 500, 67);
  const prior = snowViewState(state(inventory(2, 484, 71)));
  const requestId = randomUUID();
  const pending = state(null, requestId);
  let view = snowViewState(pending, prior);
  for (let i = 0; i < 5; i++) {
    view = snowViewState(pending, view);
    const shown = newestSnowOverview(roleId, stale, view.lastOverview);
    assert.equal(shown?.items[5304], 484);
    assert.equal(shown?.items[5305], 71);
    assert.equal(view.batch?.overview, null);
    assert.equal(view.batch?.completed, 0);
    assert.equal(view.batch?.input.requestId, requestId);
  }
  const done = snowViewState(state(inventory(3, 480, 72), requestId), view);
  assert.equal(done.lastOverview?.items[5304], 480);
  assert.equal(done.lastOverview?.items[5305], 72);
});

test("readbacks are role-specific and a genuinely newer lower balance remains visible", () => {
  const old = inventory(1, 484, 71);
  const live = inventory(3, 480, 60);
  const other = { ...inventory(4, 2000, 900), roleId: randomUUID() };
  assert.equal(newestSnowOverview(roleId, live, old, other), live);
  assert.equal(newestSnowOverview(roleId, null, other), undefined);
  assert.equal(newestSnowOverview(roleId, undefined, old), old);
  assert.equal(
    newestSnowOverview(
      roleId,
      { ...old, sampledAt: stamp(1).replace(".000", "") },
      { ...live, sampledAt: stamp(1).replace(".000", ".125") },
    )?.items[5305],
    60,
  );
});
