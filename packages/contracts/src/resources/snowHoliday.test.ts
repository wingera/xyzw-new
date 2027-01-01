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
  assert.equal(plan.available, 7000);
  assert.equal(plan.points, 2000);
  assert.equal(snowSteps({ task: "chest", counts: plan.counts }).length, 4);
  assert.equal(planSnowChests(stock, 2017).points, 2100);
  assert.equal(planSnowChests(stock, 7001).points, 0);
  assert.equal(planSnowChests({ ...stock, "wooden-chest": 99 }, 10).points, 300);
});

test("hostile counts are rejected before allocating step arrays", () => {
  assert.deepEqual(snowSteps({ task: "recruit", count: Number.MAX_SAFE_INTEGER }), []);
});
