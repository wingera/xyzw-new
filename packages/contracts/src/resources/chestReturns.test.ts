import test from "node:test";
import assert from "node:assert/strict";
import { boxReturns, boxSeed, chestRoute, returnCapacity, type BoxSeed } from "./chestReturns.js";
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
  const seed: BoxSeed = { balance: 0, lastReward: 0, inventory: { ...empty, 2004: 29 } };
  const counts = { ...empty, 2004: 30 };
  assert.equal(chestRoute(counts, seed), null);
  assert.equal(returnCapacity(seed), 0);
  assert.equal(planSnowChests({ ...blank, "platinum-chest": 29 }, 1500, seed).points, 0);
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
  assert.equal(direct.available, 34700);
  assert.equal(direct.availableWithReturns, 71300);
  assert.equal(direct.spend, 0);
  assert.deepEqual(direct.counts, { 2001: 100, 2002: 180, 2003: 0, 2004: 0 });
  for (const goal of [34701, 36000, 50000, 71300]) {
    const plan = planSnowChests(stock, goal, seed);
    const steps = snowSteps({
      task: "chest",
      counts: plan.counts,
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
  assert.equal(planSnowChests(stock, 71301, seed).points, 0);
  assert.equal(planSnowChests(stock, 36000, null).points, 0);
});

test("small inventories agree with exhaustive causal search across all starting stages", () => {
  for (let j = 0; j < 27; j++) {
    const stock = {
      ...blank,
      "wooden-chest": (j % 3) * 100,
      "bronze-chest": 28 + (j % 5),
      "golden-chest": 28 + ((j * 3) % 5),
      "platinum-chest": 26 + ((j * 2) % 8),
    };
    const seed = boxSeed({ stock, box: { lastReward: j % 9, balance: 13 * j } })!;
    const scores = new Set<number>();
    const seen = new Set<string>();
    function visit(left: SnowChestCounts, score: number) {
      const tag = JSON.stringify([left, score]);
      if (seen.has(tag)) return;
      seen.add(tag);
      scores.add(score);
      const gains = boxReturns(seed, score).rewards;
      for (const [id, n, points] of [
        [2001, 100, 100],
        [2002, 30, 300],
        [2003, 30, 600],
        [2004, 30, 1500],
      ] as const) {
        if (left[id] + (id === 2001 ? 0 : gains[id]) >= n)
          visit({ ...left, [id]: left[id] - n }, score + points);
      }
    }
    visit({ ...seed.inventory, 2001: Math.max(0, seed.inventory[2001] - 100) }, 0);
    assert.equal(returnCapacity(seed), Math.max(...scores));
    for (const goal of [1, 201, 650, 900, 1600, 1800, 2600, 3100]) {
      const expected = [...scores].sort((a, b) => a - b).find((v) => v >= goal) ?? 0;
      assert.equal(planSnowChests(stock, goal, seed).points, expected);
    }
  }
});
