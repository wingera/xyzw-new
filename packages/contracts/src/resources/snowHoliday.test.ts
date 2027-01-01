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
test("snow chest calculation minimises excess using full groups, excludes diamonds", () => {
  const plan = planSnowChests(stock, 2000);
  assert.equal(plan.available, 6900);
  assert.equal(plan.points, 2000);
  assert.deepEqual(plan.counts, { 2001: 200, 2002: 60, 2003: 60, 2004: 0 });
  assert.equal(planSnowChests(stock, 2017).points, 2100);
  assert.equal(planSnowChests(stock, 6901).points, 0);
  assert.equal(planSnowChests({ ...stock, "wooden-chest": 99 }, 10).points, 300);
});

test("hostile counts are rejected before allocating step arrays", () => {
  assert.deepEqual(snowSteps({ task: "recruit", count: Number.MAX_SAFE_INTEGER }), []);
});

test("reserve 100 wood, prefer lower boxes even when that adds batches", () => {
  for (const [have, expected] of [
    [0, 0],
    [99, 0],
    [100, 0],
    [199, 0],
    [200, 100],
    [299, 100],
    [361, 200],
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
