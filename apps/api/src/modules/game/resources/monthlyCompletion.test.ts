import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import * as c from "@xyzw/contracts";
import { arenaFixture, arenaNow } from "../../../test/arena.js";

const resultAt = (now: number, fish = 307, arena = 238) => ({
  actionId: "monthly",
  executedAt: new Date(now).toISOString(),
  period: c.monthlyPeriodAt(now),
  progress: { fish, arena },
});

test("monthly completion requires a current valid query and handles Shanghai boundaries, leap years and zeroes", () => {
  const plan = (value: unknown) =>
    c.planMonthlyCompletion("fish", value, 4, arenaNow);
  const valid = resultAt(arenaNow);
  for (const invalid of [
    null,
    {},
    resultAt(arenaNow - 86400000),
    { ...valid, actionId: "monthly.fill" },
    { ...valid, period: undefined },
    { ...valid, progress: { fish: 307 } },
    { ...valid, period: { ...valid.period, day: 3 } },
    { ...valid, period: { ...valid.period, days: 28 } },
    { ...valid, executedAt: new Date(arenaNow - 86400000).toISOString() },
    resultAt(arenaNow, -1, 0),
  ])
    assert.deepEqual(plan(invalid), {
      status: "refresh_required",
      action: null,
    });
  assert.deepEqual(plan(valid), { status: "covered", action: null });
  assert.deepEqual(plan(resultAt(arenaNow, 286)), {
    status: "ready",
    action: {
      actionId: "monthly.fill",
      fish: 13,
      arena: 0,
      monthEnd: { date: "2026-12-24", fish: null, arena: null },
    },
  });
  assert.equal(plan(resultAt(arenaNow, 0)).action?.fish, 299);
  for (const value of [320, 321])
    assert.deepEqual(plan(resultAt(arenaNow, value)), {
      status: "at_goal",
      action: null,
    });
  const february = Date.parse("2028-02-29T23:59:59+08:00");
  assert.equal(c.monthlyPeriodAt(february).days, 29);
  assert.equal(
    c.planMonthlyCompletion("fish", resultAt(february), null, february + 1000)
      .status,
    "refresh_required",
  );
});

test("monthly arena uses the remaining attempts only during the current window and drops unused team choices", () => {
  const open = Date.parse("2026-12-31T06:00:00+08:00");
  const close = Date.parse("2026-12-31T22:00:00+08:00");
  const monthEnd = { date: "2026-12-31", fish: null, arena: null };
  const plan = (now: number, checkedAt = now) =>
    c.planMonthlyCompletion("arena", resultAt(checkedAt), 6, now);
  assert.equal(plan(open - 1).status, "arena_closed");
  assert.equal(plan(open, open - 1).status, "refresh_required");
  assert.deepEqual(plan(open), {
    status: "ready",
    action: {
      actionId: "monthly.fill",
      fish: 0,
      arena: 2,
      teamId: 6,
      monthEnd,
    },
  });
  assert.equal(plan(close - 1).status, "ready");
  assert.equal(plan(close, close - 1).status, "arena_closed");
  assert.equal(
    c.planMonthlyCompletion("arena", resultAt(open, 307, 240), 3, open).status,
    "at_goal",
  );
  assert.throws(() =>
    c.planMonthlyCompletion("arena", resultAt(open), 7, open),
  );
  assert.deepEqual(
    c.planMonthlyCompletion("arena", resultAt(open), null, open).action,
    { actionId: "monthly.fill", fish: 0, arena: 2, monthEnd },
  );
});

test("monthly API reserves 21 future free casts, never switches on fish-only, and preserves manual caps", async (t) => {
  const { a, state, calls, role, batches, end } = await arenaFixture(t);
  let fish = 286,
    rods = 50;
  const groups: number[] = [];
  state.hooks.activity_get = async () => ({
    myMonthInfo: { 2: { num: fish } },
    myArenaInfo: { num: 238 },
  });
  state.hooks.role_getroleinfo = async () => ({
    role: {
      roleId: 77,
      levelId: 401,
      gold: 0,
      diamond: 0,
      items: { 1011: rods },
    },
  });
  state.hooks.artifact_lottery = async ({ lotteryNumber }) => {
    const amount = Number(lotteryNumber);
    groups.push(amount);
    rods -= amount;
    fish += amount;
    return {};
  };
  const query = () => a.call(role + "/actions", 200, { actionId: "monthly" });
  const plan = c.planMonthlyCompletion("fish", await query(), 4);
  assert.equal(plan.status, "ready");
  assert.equal(plan.action.fish, 13);
  assert.deepEqual(calls, ["activity_get", "role_getroleinfo"]);
  const run = async (action: c.ResourceAction) =>
    end(
      c.ResourceBatchSchema.parse(
        await a.call(batches, 200, { action, requestId: randomUUID() }),
      ),
    );
  const batch = await run(plan.action);
  assert.deepEqual(batch.progress, { fish: 299, arena: 238 });
  assert.equal(batch.status, "completed");
  assert.deepEqual(groups, [10, 3]);
  assert.equal(
    c.planMonthlyCompletion("fish", await query()).status,
    "covered",
  );
  assert.ok(
    !calls.some(
      (cmd) => cmd.startsWith("presetteam_") || cmd.startsWith("arena_"),
    ),
  );
  fish = 307;
  const limited = await run({ actionId: "monthly.fill", fish: 10, arena: 0 });
  assert.equal(limited.progress?.fish, 317);
  fish = 298;
  const concurrent = await run(plan.action);
  assert.equal(concurrent.lines[0]?.planned, 1);
  assert.equal(concurrent.progress?.fish, 299);
  assert.deepEqual(groups, [10, 3, 10, 1]);
});
