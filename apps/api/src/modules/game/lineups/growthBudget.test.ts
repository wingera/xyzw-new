import assert from "node:assert/strict";
import test from "node:test";
import { parseOperationActor } from "@xyzw/protocol";
import {
  operationTables,
  operationState,
} from "../../../test/gameOperations.js";
import { lineupGrowthBudget } from "../operations/growth.js";
import { reserveGrowth } from "./growthBudget.js";
import { GameOperationReadySchema } from "@xyzw/contracts";
import { randomUUID } from "node:crypto";

test("the lineup quote totals all positive growth costs without counting downsizing refunds", () => {
  const { role } = operationState();
  const { config, level } = operationTables();
  const rules = { ...config, ...level };
  const deltas = [
    { before: { level: 80, order: 0 }, target: { level: 110, order: 1 } },
    { before: { level: 100, order: 0 }, target: { level: 110, order: 1 } },
    { before: { level: 110, order: 1 }, target: { level: 1, order: 0 } },
  ];
  const quote = () =>
    lineupGrowthBudget(parseOperationActor({ role }), deltas, rules);
  role.gold = 600;
  assert.throws(quote, /金币库存不足，需要 680，现有 600，还差 80/);
  role.gold = 680;
  role.items[1003].quantity = 90;
  assert.throws(quote, /进阶石库存不足，需要 100，现有 90，还差 10/);
  role.items[1003].quantity = 100;
  assert.deepEqual(quote(), { gold: 680, stones: 100 });
  role.lord.level = 100;
  assert.throws(quote, /超过主公等级/);
});

test("re-quoted growth cannot exceed the approved sum or change the approved table version", () => {
  const quote = GameOperationReadySchema.parse({
    roleId: randomUUID(),
    gameRoleId: "542",
    requestId: randomUUID(),
    operation: { kind: "hero.setLevels", levels: [{ heroId: 101, level: 82 }] },
    status: "ready",
    title: "调级",
    notice: "核对费用",
    risk: "reset",
    checkedAt: "2026-12-30T01:00:00.000Z",
    expiresAt: "2026-12-30T01:02:00.000Z",
    configVersion: "test_operations",
    costs: [
      {
        currency: "gold",
        itemId: null,
        amount: 34,
        balance: 1000,
        allowFree: false,
      },
    ],
    changes: [
      { key: "hero.101.level", label: "等级", before: "80", expected: "82" },
    ],
  });
  const remaining = { gold: 60, stones: 0, version: quote.configVersion };
  reserveGrowth(remaining, quote);
  assert.equal(remaining.gold, 26);
  assert.throws(() => reserveGrowth(remaining, quote), /超出预览/);
  assert.throws(
    () => reserveGrowth(remaining, { ...quote, configVersion: "other" }),
    /重新预览/,
  );
});
