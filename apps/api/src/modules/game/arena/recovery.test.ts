import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import { arenaFixture, arenaNow, deferred } from "../../../test/arena.js";
import { resourceBatches } from "../../../db/schema/game.js";
import { newResourceBatch } from "../resources/resourceBatchExecution.js";
import { defaultPaceWait } from "../battles.js";

test("a free arena win persists before a stop and unblocks a new request without replay", async (t) => {
  const sleeping = deferred();
  const { a, state, start, end, batches, db } = await arenaFixture(
    t,
    (ms, signal) => {
      sleeping.release();
      return defaultPaceWait(ms, signal);
    },
  );
  let used = 1;
  state.hooks.role_getroleinfo = async () => ({
    role: {
      levelId: 401,
      gold: 0,
      diamond: 0,
      items: { 1007: 5 },
      statistics: { "area:arena:last": used },
      statisticsTime: { "area:arena:last": arenaNow / 1000 },
    },
  });
  state.hooks.fight_startareaarena = async ({ targetId }) => {
    used++;
    return { battleId: 700 + used, targetId };
  };
  const request = { teamId: 2, count: 90, restoreTeamAfter: true };
  const first = await start(request);
  await sleeping.wait;
  const path = batches + "/" + first.batchId;
  const latest = c.ResourceBatchSchema.parse(
    await a.call(path, 200, undefined, "GET"),
  );
  assert.equal(latest.lines[0]?.completed, 1);
  const stop = async () =>
    c.ResourceBatchSchema.parse(await a.call(path + "/stop", 200, {}));
  await stop();
  const result = await end(first);
  assert.equal(result.status, "stopped");
  assert.equal(result.reason, "user_stop");
  assert.equal(result.lines[0]?.remaining, 89);
  assert.equal(result.lines[0]?.balance, 5);
  assert.equal(db.select().from(resourceBatches).get()?.active, false);
  assert.deepEqual(await stop(), result);
  assert.deepEqual(await start(request, first.requestId), result);
  assert.equal(used, 2);
  assert.equal((await end(await start({ teamId: 2 }))).status, "completed");
  assert.equal(used, 3);
});

test("stop reconciles an orphaned running or stopping row using only its last saved evidence", async (t) => {
  const { a, id, calls, batches, db, start, end } = await arenaFixture(t);
  for (const status of ["running", "stopping"] as const) {
    const batch = newResourceBatch(id, randomUUID(), {
      action: { actionId: "arena", count: 90 },
      requestId: randomUUID(),
    });
    Object.assign(batch.lines[0]!, {
      remaining: 89,
      unconfirmed: 1,
      before: 8,
      balance: 8,
    });
    batch.status = status;
    db.insert(resourceBatches)
      .values({
        roleId: id,
        batchId: batch.batchId,
        requestId: batch.requestId,
        active: true,
        snapshot: batch,
      })
      .run();
    const path = batches + "/" + batch.batchId;
    const stop = async () =>
      c.ResourceBatchSchema.parse(await a.call(path + "/stop", 200, {}));
    const result = await stop();
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "interrupted");
    assert.ok(result.version > batch.version);
    assert.deepEqual(result.lines, batch.lines);
    assert.deepEqual(await stop(), result);
    assert.deepEqual(await start({ count: 90 }, batch.requestId), result);
    assert.equal(
      db
        .select()
        .from(resourceBatches)
        .where(eq(resourceBatches.batchId, batch.batchId))
        .get()?.active,
      false,
    );
  }
  assert.deepEqual(calls, []);
  assert.equal((await end(await start())).status, "completed");
});

test("a kick during a fight is terminal, preserves uncertainty and respects cooldown before manual restart", async (t) => {
  const { a, state, start, end, batches, db, kick, calls, id } =
    await arenaFixture(t);
  state.hooks.fight_startareaarena = async () => {
    kick();
    return { battleId: 100, targetId: 90 };
  };
  const first = await start({ count: 90, teamId: 2 });
  const result = await end(first);
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "interrupted");
  assert.ok(result.logs?.some((line) => line.includes("其他设备登录")));
  assert.deepEqual(
    result.lines.map((line) => [
      line.completed,
      line.unconfirmed,
      line.remaining,
    ]),
    [[0, 1, 89]],
  );
  assert.equal(db.select().from(resourceBatches).get()?.active, false);
  const originalCalls = [...calls];
  assert.deepEqual(
    await a.call(batches + "/" + first.batchId + "/stop", 200, {}),
    result,
  );
  const settings = c.RoleSettingsSchema.parse(
    await a.call("/roles/" + id + "/settings", 200, undefined, "GET"),
  );
  assert.equal(
    settings.reconnectAfter,
    new Date(arenaNow + 300000).toISOString(),
  );
  assert.deepEqual(
    await start({ count: 90, teamId: 2 }, first.requestId),
    result,
  );
  await a.call(batches, 409, {
    requestId: randomUUID(),
    action: { actionId: "arena", count: 1 },
  });
  assert.deepEqual(calls, originalCalls);
  t.mock.timers.tick(300000);
  assert.deepEqual(calls, originalCalls);
  delete state.hooks.fight_startareaarena;
  const next = await end(await start({ teamId: 2 }));
  assert.equal(next.status, "completed");
  assert.notEqual(first.batchId, next.batchId);
  assert.equal(calls.filter((cmd) => cmd === "fight_startareaarena").length, 2);
});

test(
  "a kick wakes arena pacing and keeps an unverified temporary lineup visible",
  { timeout: 5000 },
  async (t) => {
    const sleeping = deferred();
    const { state, start, end, kick } = await arenaFixture(t, (ms, signal) => {
      sleeping.release();
      return defaultPaceWait(ms, signal);
    });
    const batch = await start({ count: 3, teamId: 4, restoreTeamAfter: true });
    await sleeping.wait;
    kick();
    const result = await end(batch);
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "lineup_unconfirmed");
    assert.equal(result.lines[0]?.completed, 1);
    assert.equal(result.lines[0]?.remaining, 2);
    assert.deepEqual(state.changes, [4]);
    assert.equal(state.targets.length, 1);
  },
);

test("free-to-paid and first-use arena evidence stays strict for standalone and monthly batches", async (t) => {
  const { a, state, start, end, batches } = await arenaFixture(t);
  let used: number | undefined;
  let played = 0;
  state.tickets = 1;
  state.hooks.role_getroleinfo = async () => ({
    role: {
      levelId: 401,
      gold: 0,
      diamond: 0,
      items: { 1007: state.tickets },
      statistics: used === undefined ? {} : { "area:arena:last": used },
      statisticsTime:
        used === undefined ? {} : { "area:arena:last": arenaNow / 1000 },
    },
  });
  state.hooks.fight_startareaarena = async ({ targetId }) => {
    if ((used ?? 0) < 3) used = (used ?? 0) + 1;
    else state.tickets!--;
    return { battleId: ++played, targetId };
  };
  const result = await end(await start({ count: 4 }));
  assert.equal(result.status, "completed");
  const line = result.lines[0]!;
  assert.equal(line.balance, 0);
  assert.deepEqual(line.arena, {
    date: "2026-12-24",
    freeBefore: 3,
    freeCompleted: 3,
    freeRemaining: 0,
    ticketsUsed: 1,
  });
  for (const bad of [
    { freeBefore: 4 },
    { freeCompleted: 2 },
    { freeRemaining: 1 },
    { ticketsUsed: 0 },
    { date: "2026-12-23" },
  ])
    assert.equal(
      c.ResourceBatchSchema.safeParse({
        ...result,
        lines: [{ ...line, arena: { ...line.arena, ...bad } }],
      }).success,
      false,
    );
  assert.equal(
    c.ResourceBatchSchema.safeParse({
      ...result,
      lines: [{ ...line, arena: undefined }],
    }).success,
    false,
  );
  used = 2;
  state.hooks.activity_get = async () => ({
    myMonthInfo: { 2: { num: 0 } },
    myArenaInfo: { num: 235 + played },
  });
  const monthly = await end(
    c.ResourceBatchSchema.parse(
      await a.call(batches, 200, {
        requestId: randomUUID(),
        action: { actionId: "monthly.fill", fish: 0, arena: 1 },
      }),
    ),
  );
  assert.equal(monthly.status, "completed");
  assert.equal(monthly.progress?.arena, 240);
  assert.equal(monthly.lines[0]?.arena?.freeCompleted, 1);
  assert.equal(monthly.lines[0]?.arena?.ticketsUsed, 0);
  assert.equal(state.tickets, 0);
});

test("failure to persist the final snapshot falls back to the most recent valid checkpoint", async (t) => {
  const { db, start, end, state } = await arenaFixture(t);
  db.$client
    .exec(`CREATE TRIGGER reject_completed BEFORE UPDATE ON resource_batches
    WHEN json_extract(NEW.snapshot,'$.status') = 'completed'
    BEGIN SELECT RAISE(ABORT, 'test interruption'); END`);
  const batch = await end(await start({ count: 1 }));
  assert.equal(batch.reason, "interrupted");
  assert.equal(batch.lines[0]?.completed, 1);
  assert.equal(batch.lines[0]?.unconfirmed, 0);
  assert.equal(db.select().from(resourceBatches).get()?.active, false);
  assert.deepEqual(state.targets, [90]);
});
