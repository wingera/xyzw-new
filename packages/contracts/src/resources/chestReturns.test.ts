import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_CHEST_BATCHES,
  boxReturns,
  boxSeed,
  chestRoute,
  returnCapacity,
  type BoxSeed,
} from "./chestReturns.js";
import {
  planSnowChests,
  snowSteps,
  snowPlanFits,
  type SnowChestCounts,
  type SnowOverview,
} from "./snowHoliday.js";

const empty = { 2001: 0, 2002: 0, 2003: 0, 2004: 0 };
const blank: SnowOverview["stock"] = {
  "wooden-chest": 0,
  "bronze-chest": 0,
  "golden-chest": 0,
  "platinum-chest": 0,
  "diamond-chest": 18,
  "gold-fishing-rod": 0,
  "recruit-token": 0,
  diamond: 0,
};

test("box wallet follows the ordered nine-step ring including the diamond rollover", () => {
  const a = boxReturns({ balance: 243, lastReward: 8 });
  const b = boxReturns({ balance: 143, lastReward: 9 });
  assert.deepEqual(a.rewards, { 2002: 2, 2003: 1, 2004: 1, 2005: 1 });
  assert.equal(a.spent, 200);
  assert.deepEqual(b.rewards, { 2002: 2, 2003: 1, 2004: 1, 2005: 0 });
  assert.deepEqual(b.after, { balance: 43, lastReward: 4 });
  assert.deepEqual(b.next, [80, 2004]);
  for (let cursor = 0; cursor < 9; cursor++) {
    const turn = boxReturns({ balance: 500, lastReward: cursor });
    assert.deepEqual(turn.after, { balance: 0, lastReward: cursor });
    assert.deepEqual(turn.rewards, { 2002: 2, 2003: 2, 2004: 4, 2005: 1 });
  }
});

test("never spend on a future box, an unnecessary sweep, an empty route or an altered confirmation", () => {
  const seed: BoxSeed = { balance: 0, lastReward: 0, inventory: { ...empty } };
  const counts = { ...empty, 2004: 30 };
  assert.equal(chestRoute(counts, seed), null);
  assert.equal(returnCapacity(seed), 0);
  assert.equal(planSnowChests(blank, 1500, seed).points, 0);
  seed.inventory[2004] = 29;
  assert.equal(chestRoute(counts, seed, true), null); // Historical full-group request.
  // Redeeming after all 29 are opened returns more than one platinum box.
  // Opening a single one of that new stack would violate the tail rule.
  assert.equal(chestRoute(counts, seed, false, DEFAULT_CHEST_BATCHES), null);
  const fullReturn = boxReturns(seed, 1450);
  const throughNext = chestRoute(
    { ...counts, 2004: 29 + fullReturn.rewards[2004] },
    seed,
    false,
    DEFAULT_CHEST_BATCHES,
  )!;
  assert.deepEqual(
    throughNext.steps.map((s) => s.key),
    ["platinum-chest", "box-points", "platinum-chest"],
  );
  assert.equal(throughNext.steps.at(-1)?.count, fullReturn.rewards[2004]);
  seed.inventory[2001] = 200;
  const route = chestRoute({ ...counts, 2001: 100 }, seed)!;
  assert.deepEqual(
    route.steps.map((r) => r.key),
    ["wooden-chest", "box-points", "platinum-chest"],
  );
  assert.equal(route.spend, 100);
  assert.equal(route.wallet.balance, 1500);
  assert.deepEqual(
    snowSteps({
      task: "chest",
      counts: { ...counts, 2001: 100 },
      exchange: { ...seed, spend: 99 },
    }),
    [],
  );
  assert.equal(chestRoute({ ...empty, 2001: 100 }, seed)?.spend, 0);
  assert.equal(
    snowPlanFits(
      { task: "chest", counts: { ...counts, 2001: 100 }, exchange: { ...seed, spend: 100 } },
      99900,
    ),
    false,
  );
});

test("return-aware plan respects the target and only uses confirmed exchange steps", () => {
  const stock = {
    ...blank,
    "wooden-chest": 361,
    "bronze-chest": 487,
    "golden-chest": 64,
    "platinum-chest": 591,
  };
  const seed = boxSeed({ stock, box: { balance: 143, lastReward: 0 } })!;
  const direct = planSnowChests(stock, 1900, seed);
  assert.equal(direct.available, 35960);
  assert.equal(direct.availableWithReturns, 75100);
  assert.equal(direct.spend, 0);
  assert.deepEqual(direct.counts, { 2001: 100, 2002: 180, 2003: 0, 2004: 0 });
  for (const goal of [35961, 36000, 50000, 75100]) {
    const plan = planSnowChests(stock, goal, seed);
    const steps = snowSteps({
      task: "chest",
      counts: plan.counts,
      batchSizes: DEFAULT_CHEST_BATCHES,
      exchange: { ...seed, spend: plan.spend },
    });
    assert.ok(steps.length > 0 && plan.spend > 0);
    assert.equal(
      steps.reduce((n, s) => n + s.credit, 0),
      plan.points,
    );
    assert.ok(plan.points >= goal);
    assert.notEqual(steps.at(-1)?.key, "box-points");
  }
  assert.equal(planSnowChests(stock, 75101, seed).points, 0);
  assert.equal(planSnowChests(stock, 36000, null).points, 0);
});

test("small inventories agree with exhaustive physical-tail choices and never spend a protected wooden remainder", () => {
  for (let j = 0; j < 56; j++) {
    const stock = {
      ...blank,
      "wooden-chest": 100 + j * 7,
      "bronze-chest": (j * 19) % 85,
      "golden-chest": (j * 17) % 65,
      "platinum-chest": (j * 5) % 60,
    };
    const seed = boxSeed({ stock, box: { lastReward: j % 9, balance: 13 * j } })!;
    const scores = new Set<number>();
    function visit(left: SnowChestCounts, score: number, id: number) {
      scores.add(score);
      if (id > 2004) return;
      if (id === 2001) {
        for (let a = 0; a * 100 <= left[2001] - 100; a++)
          for (let b = 0; a * 100 + b * 30 <= left[2001] - 100; b++)
            visit(left, score + a * 100 + b * 30, id + 1);
      } else {
        const key = id as 2002 | 2003 | 2004;
        const unit = key === 2002 ? 10 : key === 2003 ? 20 : 50;
        for (let n = 0; n <= left[key]; n += 30) visit(left, score + n * unit, id + 1);
        if (left[key] % 30) visit(left, score + left[key] * unit, id + 1);
      }
    }
    visit(seed.inventory, 0, 2001);
    const sorted = [...scores].sort((a, b) => a - b);
    for (const goal of [1, 7, 14, 38, 91, 119, 201, 251, 320, 460, 650, 900, 1501, 2700, 3700]) {
      assert.equal(planSnowChests(stock, goal).points, sorted.find((v) => v >= goal) ?? 0);
    }
    const max = returnCapacity(seed);
    if (!max) continue;
    const plan = planSnowChests(stock, max, seed);
    assert.equal(plan.points, max);
    const route = chestRoute(plan.counts, seed, false, DEFAULT_CHEST_BATCHES)!;
    const have = { ...seed.inventory };
    for (const step of route.steps) {
      if (step.key === "box-points") {
        for (const id of [2002, 2003, 2004] as const) have[id] += step.claim.rewards[id];
      } else {
        if (step.itemId === 2001) assert.ok(step.count === 30 || step.count === 100);
        else assert.equal(step.count, Math.min(have[step.itemId], 30));
        have[step.itemId] -= step.count;
        assert.ok(have[2001] >= 100);
      }
    }
  }
});
