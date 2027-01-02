import assert from "node:assert/strict";
import test from "node:test";
import { planSnowChests, snowProgress, snowSteps, type SnowOverview } from "./snowHoliday.js";

const stock: SnowOverview["stock"] = {
  "recruit-token": 0,
  diamond: 0,
  "gold-fishing-rod": 0,
  "wooden-chest": 405,
  "bronze-chest": 97,
  "golden-chest": 60,
  "platinum-chest": 90,
  "diamond-chest": 10000,
};
test("snow goals, intermediate rewards and final tiers", () => {
  assert.equal(snowProgress("gold", 625).gap, 9375);
  assert.equal(snowProgress("catch", 0, 30).globes, 4);
  assert.equal(snowProgress("recruit", 79, 90).globes, 16);
  assert.equal(snowProgress("chest", 2000).gap, 2000);
  assert.equal(snowProgress("jar", 60).next, undefined);
  assert.equal(snowProgress("recruit", 3999, 30).wishes, 40);
  assert.equal(snowProgress("recruit", 3999, 30).globes, 32);
});
test("snow chest calculation minimises excess including physical tails, excludes diamonds", () => {
  const plan = planSnowChests(stock, 2000);
  assert.equal(plan.available, 6970);
  assert.equal(plan.points, 2000);
  assert.deepEqual(plan.counts, { 2001: 200, 2002: 60, 2003: 60, 2004: 0 });
  assert.equal(planSnowChests(stock, 2017).points, 2020);
  assert.equal(planSnowChests(stock, 6971).points, 0);
  assert.equal(planSnowChests({ ...stock, "wooden-chest": 99 }, 10).points, 300);
});

test("hostile counts are rejected before allocating step arrays", () => {
  assert.deepEqual(snowSteps({ task: "recruit", count: Number.MAX_SAFE_INTEGER }), []);
});

test("single opening preserves exact custom counts without rewriting legacy receipt sequences", async () => {
  const { SNOW_PACK_DEFAULT, SNOW_PACK_PRESETS } = await import("./snowPacks.js");
  const { CommandReceiptSchema } = await import("../operations.js");
  assert.equal(SNOW_PACK_DEFAULT, 4);
  assert.deepEqual(SNOW_PACK_PRESETS, [4, 8, 12]);
  for (const kind of ["globe", "bottle"] as const) {
    const plan = { task: "pack", kind, count: 999 } as const;
    for (const count of [1, 4, 8, 12, 17, 31, 99, 100, 576, 999])
      assert.deepEqual(
        snowSteps({ ...plan, count, mode: "single" }).map((s) => s.count),
        [count],
      );
    assert.equal(snowSteps(plan).length, 34);
    assert.equal(snowSteps(plan).at(-1)?.count, 9);
    assert.deepEqual(snowSteps({ ...plan, count: 1000, mode: "single" }), []);
  }
  const receipt = {
    command: "item_openpack",
    requestedCount: 999,
    requestedResource: null,
    status: "unconfirmed",
    rewards: null,
    costs: null,
  };
  assert.equal(CommandReceiptSchema.safeParse(receipt).success, true);
  assert.equal(
    CommandReceiptSchema.safeParse({ ...receipt, command: "item_openbox" }).success,
    false,
  );
});

test("reserve 100 wood, prefer lower boxes even when that adds batches", () => {
  for (const [have, expected] of [
    [0, 0],
    [99, 0],
    [100, 0],
    [101, 0],
    [199, 90],
    [200, 100],
    [299, 190],
    [361, 260],
  ] as const) {
    const s = {
      ...stock,
      "wooden-chest": have,
      "bronze-chest": 0,
      "golden-chest": 0,
      "platinum-chest": 0,
    };
    assert.equal(planSnowChests(s, 100).available, expected);
  }
  const woodFirst = planSnowChests({ ...stock, "wooden-chest": 1600 }, 1500);
  assert.deepEqual(woodFirst.counts, { 2001: 1500, 2002: 0, 2003: 0, 2004: 0 });
  assert.equal(woodFirst.points, 1500);
});

test("gold estimates distinguish guaranteed full groups from the displayed probability", async () => {
  const { packEstimate, observeSnowItem, isSnowHeroFragment } = await import("./snowPacks.js");
  assert.deepEqual(packEstimate(37), { guaranteed: 7, expected: 9.25 });
  assert.deepEqual(packEstimate(4), { guaranteed: 0, expected: 1 });
  assert.deepEqual(packEstimate(0), { guaranteed: 0, expected: 0 });
  const after = observeSnowItem(observeSnowItem(undefined, 32), 10);
  assert.deepEqual(observeSnowItem(after, 18), { acquired: 40, last: 18 });
  for (const itemId of [122, 313, 3005, 3201, 3302])
    assert.ok(isSnowHeroFragment({ type: 3, itemId }));
  for (const itemId of [3101, 1013, 2004, 5305, 5310])
    assert.equal(isSnowHeroFragment({ type: 3, itemId }), false);
});

test("snow steps use the selected ceiling, never overrun, and retain historical full group ordering", async () => {
  const { DEFAULT_CHEST_BATCHES } = await import("./chestReturns.js");
  for (let n = 1; n <= 30; n++) {
    const steps = snowSteps({ task: "catch", count: 61, batchSize: n });
    assert.ok(steps.every((s) => s.count >= 1 && s.count <= n));
    assert.equal(
      steps.reduce((sum, s) => sum + s.count, 0),
      61,
    );
    assert.equal(steps.length, Math.ceil(61 / n));
  }
  assert.deepEqual(
    snowSteps({ task: "catch", count: 25 }).map((s) => s.count),
    [25],
  );
  assert.deepEqual(
    snowSteps({ task: "recruit", count: 32 }).map((s) => s.count),
    [30, 1, 1],
  );
  assert.deepEqual(
    snowSteps({
      task: "chest",
      counts: { 2001: 130, 2002: 31, 2003: 0, 2004: 0 },
      batchSizes: DEFAULT_CHEST_BATCHES,
    }).map((s) => s.count),
    [100, 30, 30, 1],
  );
  assert.deepEqual(
    snowSteps({ task: "chest", counts: { 2001: 100, 2002: 30, 2003: 0, 2004: 0 } }).map(
      (s) => s.count,
    ),
    [100, 30],
  );
  assert.deepEqual(snowSteps({ task: "recruit", count: 1001, batchSize: 1 }), []);
});
