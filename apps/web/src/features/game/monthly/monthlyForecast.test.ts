import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  monthlyNeed,
  monthlyPeriodAt,
  resourceBatchPlan,
  type ResourceBatch,
} from "@xyzw/contracts";
import { formatResourceBatchActionLabel, isSameResourceAction } from "../resourceBatches";
import { MonthlyForecast, monthlyButton, monthlyRequest, monthlyView } from "./MonthlyForecast";
import {
  formatMonthlyBatchCompactSummary,
  formatMonthlyConfirmSummary,
  reconciledFishing,
  rodSummary,
} from "./monthlyBatch";

const jan = Date.parse("2027-01-02T10:00:00+08:00");
const snapshot = (now = jan, fish = 16, arena = 4) => ({
  actionId: "monthly" as const,
  executedAt: new Date(now).toISOString(),
  period: monthlyPeriodAt(now),
  progress: { fish, arena },
  monthlyFree: { fish: 2, arena: 1 },
});

test("Jan 2: preserve 87 per task, counting today's free attempts once", () => {
  const now = monthlyView(snapshot(), null, jan);
  assert.equal(now.fish?.remaining, 304);
  assert.equal(now.fish?.today, 217);
  assert.equal(now.fish?.paid, 215);
  assert.equal(now.arena?.today, 149);
  assert.equal(now.arena?.paid, 148);
  const action = monthlyRequest("both", snapshot(), 4, undefined, jan).action!;
  assert.deepEqual([action.fish, action.arena, action.teamId], [217, 149, 4]);
  assert.deepEqual(
    resourceBatchPlan(action, { fish: 20, arena: 10 }).map((l) => l.planned),
    [213, 143],
  );
  assert.match(formatResourceBatchActionLabel(action), /215 根鱼竿.*148 张挑战券/);
  assert.equal(isSameResourceAction(action, { ...action, monthEnd: undefined }), false);
  const html = renderToStaticMarkup(
    createElement(MonthlyForecast, { kind: "fish", need: now.fish }),
  );
  assert.match(html, /29 天 × 3 次免费，共 87 次/);
  assert.match(html, /215 根普通鱼竿/);
  const manual = monthlyRequest("both", snapshot(), 4, { fish: 1, arena: 10 }, jan);
  assert.equal(manual.action?.fish, 1);
  assert.equal(manual.action?.arena, 10);
});

test("Shanghai dates include the last day, Feb 28/29, 30/31-day months and the new year", () => {
  for (const [day, days] of [
    ["2027-02-28", 28],
    ["2028-02-29", 29],
    ["2027-04-30", 30],
    ["2027-12-31", 31],
  ] as const) {
    const now = Date.parse(day + "T15:59:59Z");
    const end = monthlyPeriodAt(now);
    assert.equal(end.days, days);
    assert.equal(end.day, days);
    assert.equal(monthlyNeed("fish", 316, end, 3).paid, 1);
    assert.equal(monthlyNeed("arena", 239, end, 1).paid, 0);
    const before = monthlyPeriodAt(now - 86400000);
    assert.equal(monthlyNeed("fish", 317, before, 0).today, 0);
    assert.equal(monthlyNeed("fish", 316, before, 1).today, 1);
    assert.equal(monthlyPeriodAt(now + 1000).day, 1);
    assert.equal(
      monthlyRequest("fish", snapshot(now), null, undefined, now + 1000).action,
      undefined,
    );
  }
});

test("remaining free coverage, closed arena and unknown counters do not create extra actions", () => {
  const need = monthlyNeed("fish", 233, monthlyPeriodAt(jan), null);
  assert.equal(need.paid, 0);
  assert.match(monthlyButton("fish", need), /免费次数已足够/);
  assert.equal(
    monthlyRequest("both", snapshot(jan, 233, 153), 2, undefined, jan).action,
    undefined,
  );
  const closed = jan - 7 * 3600000;
  const plan = monthlyRequest("both", snapshot(closed), 2, undefined, closed).action!;
  assert.equal(plan.arena, 0);
  assert.equal(plan.teamId, undefined);
  const unsure = monthlyNeed("arena", 4, monthlyPeriodAt(jan), null);
  assert.equal(unsure.paid, null);
  const html = renderToStaticMarkup(
    createElement(MonthlyForecast, { kind: "arena", need: unsure }),
  );
  assert.match(html, /最多用 149 张挑战券/);
  assert.match(html, /今日免费剩余 未知/);
});

test("historical rod readback shows gross, returned, net and excludes unsent counts", () => {
  const line: ResourceBatch["lines"][number] = {
    key: "normal-fishing-rod",
    planned: 314,
    completed: 10,
    unconfirmed: 0,
    remaining: 304,
    before: 4996,
    balance: 4988,
    rodsReturned: 2,
    reconciledAt: new Date(jan).toISOString(),
  };
  assert.equal(rodSummary(line), "用竿 10 根，返还 2 根，净用 8 根");
  assert.match(reconciledFishing({ lines: [line] })!.detail, /剩余 304 次未发送/);
});

test("MonthlyForecast hides completed tasks and formats concise confirmation/batch summaries", () => {
  const doneNeed = monthlyNeed("fish", 320, monthlyPeriodAt(jan), 2);
  assert.equal(
    renderToStaticMarkup(createElement(MonthlyForecast, { kind: "fish", need: doneNeed })),
    "",
  );
  assert.equal(
    renderToStaticMarkup(createElement(MonthlyForecast, { kind: "fish", need: null })),
    "",
  );

  const freeCovered = monthlyNeed("fish", 233, monthlyPeriodAt(jan), 2);
  const coveredHtml = renderToStaticMarkup(
    createElement(MonthlyForecast, { kind: "fish", need: freeCovered }),
  );
  assert.match(coveredHtml, /今日无需补/);
  assert.doesNotMatch(coveredHtml, /预计用 0/);

  const action = monthlyRequest("both", snapshot(), 4, undefined, jan).action!;
  assert.equal(
    formatMonthlyConfirmSummary(action),
    "钓鱼 217 次（预计 215 根鱼竿） + 竞技场 149 场（预计 148 张券 · 4 号槽）",
  );

  const batchSummary = formatMonthlyBatchCompactSummary({
    roleId: "role-1",
    batchId: "batch-1",
    requestId: "req-1",
    action,
    version: 2,
    status: "running",
    reason: null,
    startedAt: new Date(jan).toISOString(),
    updatedAt: new Date(jan).toISOString(),
    initial: { fish: 16, arena: 4 },
    progress: { fish: 56, arena: 16 },
    lines: [
      {
        key: "normal-fishing-rod",
        planned: 217,
        completed: 40,
        unconfirmed: 0,
        remaining: 177,
        before: 500,
        balance: 462,
      },
      {
        key: "arena-ticket",
        planned: 149,
        completed: 12,
        unconfirmed: 0,
        remaining: 137,
        before: 200,
        balance: 189,
      },
    ],
  });
  assert.equal(batchSummary, "钓鱼 40/217 · 竞技场 12/149");
});
