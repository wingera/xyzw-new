import test from "node:test";
import assert from "node:assert/strict";
import { parseReceipt, parseConsumptionCooldown } from "./receipts.js";

test("C2 direct receipt quantities remain exact, aggregate within a command and strip unrelated fields", () => {
  const reward = [
    { type: 3, itemId: 1033, value: 9007199254740993n, private: "absent" },
    { type: 3, itemId: 1033, quantity: "17" },
    { type: 1, value: 1 },
  ];
  assert.deepEqual(
    parseReceipt({
      reward,
      cost: [{ type: 3, itemId: 2001, value: 10 }],
      success: true,
    }),
    {
      rewards: [
        { type: 3, itemId: 1033, quantity: "9007199254741010" },
        { type: 1, itemId: 0, quantity: "1" },
      ],
      costs: [{ type: 3, itemId: 2001, quantity: "10" }],
    },
  );
  assert.deepEqual(parseReceipt({ reward: [], cost: [] }), {
    rewards: [],
    costs: null,
  });
});
test("C2 malformed lines, price previews and inventory snapshots never become receipts", () => {
  const valid = { type: 3, itemId: 1034, value: 2 };
  for (const reward of [
    undefined,
    {},
    [valid, { type: 3, value: 2 }],
    Array(101).fill(valid),
    [{ ...valid, quantity: "1" }],
    [{ ...valid, value: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...valid, value: -1 }],
    [{ ...valid, value: "0" }],
    [{ ...valid, value: "1".repeat(41) }],
  ]) {
    assert.equal(parseReceipt({ reward }).rewards, null);
  }
  for (const raw of [
    { role: { items: { 1033: 19 }, reward: [valid] } },
    { rewards: [valid], cost: [valid] },
    { success: false, reward: [valid], cost: [valid] },
    { price: 1 },
    null,
  ])
    assert.deepEqual(parseReceipt(raw), { rewards: null, costs: null });
});

test("consumption timers are direct, command-specific seconds; zero differs from absent", () => {
  assert.equal(parseConsumptionCooldown({ openCDTime: 3, cDTime: 5 }, "chest"), 3);
  assert.equal(parseConsumptionCooldown({ openCDTime: 3, cDTime: 5 }, "recruit"), 5);
  assert.equal(parseConsumptionCooldown({ openCDTime: 0 }, "chest"), 0);
  assert.equal(parseConsumptionCooldown({ role: { openCDTime: 2 } }, "chest"), null);
  assert.equal(parseConsumptionCooldown({ openCDTime: 8 }, "recruit"), null);
  assert.throws(() => parseConsumptionCooldown({ cDTime: 3, cdTime: 4 }, "recruit"));
  for (const value of [null, false, "0", -1, Infinity, 3601])
    assert.throws(() => parseConsumptionCooldown({ openCDTime: value }, "chest"));
});

test("activity open pack validates amount, index and both ordinary items only", async () => {
  const { commands } = await import("./registry.js");
  const schema = commands.item_openpack.payload;
  for (const itemId of [5304, 5311])
    for (const number of [1, 4, 7, 8, 12, 30, 31, 576, 999])
      assert.equal(schema.safeParse({ itemId, number, index: 0 }).success, true);
  for (const bad of [
    { itemId: 5305 },
    { itemId: 5310 },
    { itemId: 5303 },
    { number: 0 },
    { number: 1000 },
    { number: 2.5 },
    { index: 1 },
    { test: true },
  ])
    assert.equal(schema.safeParse({ itemId: 5304, number: 5, index: 0, ...bad }).success, false);
});

test("claim only verified snow/wish mission ranges under matching activity IDs", async () => {
  const { commands } = await import("./registry.js");
  const schema = commands.activity_claimtaskreward.payload;
  for (const [activityId, first, last] of [
    [2701011, 101, 200],
    [2701016, 401, 500],
  ] as const) {
    for (const missionId of [first, last])
      assert.equal(schema.safeParse({ activityId, missionId }).success, true);
    for (const missionId of [first - 1, last + 1, "101", NaN, first + 0.5])
      assert.equal(schema.safeParse({ activityId, missionId }).success, false);
    assert.equal(
      schema.safeParse({ activityId, missionId: first, command: "item_openpack" }).success,
      false,
    );
  }
  assert.equal(schema.safeParse({ activityId: 2701015, missionId: 101 }).success, false);
});
