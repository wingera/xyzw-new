import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import * as c from "@xyzw/contracts";
import { arenaFixture, arenaNow, deferred } from "../../../test/arena.js";
import { operations, resourceBatches } from "../../../db/schema/game.js";
import {
  executeResourceBatch,
  newResourceBatch,
} from "../resources/resourceBatchExecution.js";

const smart = {
  teamId: 4,
  preferredWinRate: 70,
  restoreTeamAfter: true,
  manualLineups: [
    { key: "90", lineupType: "关羽" },
    { key: "name:乙", lineupType: "吕布" },
  ],
  avoid: { lineupTypes: ["关羽", "吕赵"] },
};

test("arena batch contract accepts an explicit strategy snapshot only on arena, rejects malformed or duplicate keys", async (t) => {
  const { a, batches, calls, role } = await arenaFixture(t);
  const action = { ...smart, actionId: "arena", count: 1 };
  const requestId = randomUUID();
  for (const bad of [
    { teamId: 7 },
    { restoreTeamAfter: "true" },
    { preferredWinRate: 101 },
    { refreshOnAllSkipped: 1 },
    { manualLineups: [smart.manualLineups[0], smart.manualLineups[0]] },
    { actionId: "recruit" },
    { options: smart },
    { command: "arena_getareatarget" },
    ...[
      "name:",
      "name: 甲",
      "0",
      "+7",
      "004",
      "role:1",
      "https://example.org",
    ].map((key) => ({ manualLineups: [{ key, lineupType: "吕布" }] })),
  ]) {
    const body = { action: { ...action, ...bad }, requestId };
    assert.equal(c.ResourceBatchStartSchema.safeParse(body).success, false);
  }
  await a.call(batches, 400, {
    requestId,
    action: { ...action, manualLineups: [{ key: "0", lineupType: "吕布" }] },
  });
  await a.call(role + "/actions", 400, action);
  assert.deepEqual(calls, []);
  assert.deepEqual(
    c.ResourceBatchStartSchema.parse({ requestId, action }).action,
    action,
  );
});

test("arena history threshold, manual ID over name over game, team readback, operation log and strict idempotency", async (t) => {
  const { a, state, start, end, sync, calls, batches, db } =
    await arenaFixture(t);
  state.records = [
    { oppositeId: 90, isWin: true },
    { oppositeId: 91, isWin: false },
    { oppositeId: 92, isWin: true },
    { oppositeId: 93, isWin: true },
    { oppositeId: 93, isWin: true },
    { oppositeId: 94, isWin: true },
  ].map((row, i) => ({ ...row, id: i + 1, created: arenaNow - i }));
  await sync();
  state.pool = [
    { roleId: 77, name: "自己" },
    { roleId: 90, name: "乙", lineupType: "吕布" },
    { roleId: 91, name: "甲", lineupType: "吴" },
    { roleId: 95, name: "未知", lineupType: "吴" },
    { roleId: 92, name: "丙", lineupType: "吴" },
    { roleId: 93, name: "乙", lineupType: "关羽" },
    { roleId: 94, name: "丁", lineupType: "吴" },
  ];
  const result = await end(await start({ ...smart, count: 2 }));
  assert.equal(result.status, "completed");
  assert.deepEqual(state.targets, [93, 93]);
  assert.deepEqual(state.changes, [4, 2]);
  assert.deepEqual(calls.slice(1, 7), [
    "role_getroleinfo",
    "presetteam_getinfo",
    "presetteam_saveteam",
    "presetteam_getinfo",
    "fight_startlevel",
    "arena_startarea",
  ]);
  assert.deepEqual(calls.slice(-2), [
    "presetteam_saveteam",
    "presetteam_getinfo",
  ]);
  assert.equal(result.lines[0]?.completed, 2);
  assert.equal(state.team, 2);
  assert.equal(state.tickets, 8);
  assert.deepEqual(
    db
      .select()
      .from(operations)
      .all()
      .map((r) => r.receipt.command),
    [
      "presetteam_saveteam",
      "fight_startareaarena",
      "fight_startareaarena",
      "presetteam_saveteam",
    ],
  );
  const count = calls.length;
  assert.deepEqual(
    await start({ ...smart, count: 2 }, result.requestId),
    result,
  );
  await a.call(batches, 409, {
    requestId: result.requestId,
    action: { ...result.action, teamId: 3 },
  });
  assert.equal(calls.length, count);
  state.pool = state.pool.slice(0, 4);
  await end(await start(smart));
  assert.equal(state.targets.at(-1), 95);
  await end(await start({ ...smart, preferredWinRate: null }));
  assert.equal(state.targets.at(-1), 91);
});

test("arena keeps legacy requests independent of preferences, refreshes at most once per fight, records refresh receipts", async (t) => {
  const { a, state, calls, base, start, end, db } = await arenaFixture(t);
  await a.call(
    base + "/preferences",
    200,
    {
      formationId: 6,
      fightCount: 10,
      preferredWinRate: 95,
      manualLineups: [],
      avoidRoleIds: [90],
      avoidHeroIds: [],
      skipLineups: ["吕布"],
      expectedUpdatedAt: null,
    },
    "PUT",
  );
  assert.equal((await end(await start())).status, "completed");
  assert.deepEqual(state.changes, []);
  assert.deepEqual(state.targets, [90]);
  const skipped = await end(await start(smart));
  assert.equal(skipped.reason, "no_eligible_target");
  assert.equal(skipped.lines[0]?.unconfirmed, 0);
  assert.deepEqual(state.refresh, [false, false]);
  state.refreshed = [{ roleId: 91, lineupType: "吕赵" }];
  const none = await end(await start({ ...smart, refreshOnAllSkipped: true }));
  assert.equal(none.reason, "no_eligible_target");
  assert.deepEqual(state.refresh.slice(2), [false, true]);
  assert.equal(state.team, 2);
  state.refreshed = [{ roleId: 92, lineupType: "姜维" }];
  const ok = await end(
    await start({ ...smart, count: 2, refreshOnAllSkipped: true }),
  );
  assert.equal(ok.status, "completed");
  assert.deepEqual(state.refresh.slice(4), [false, true, false, true]);
  assert.deepEqual(state.targets, [90, 92, 92]);
  assert.equal(calls.filter((v) => v === "fight_startareaarena").length, 3);
  assert.equal(
    db
      .select()
      .from(operations)
      .all()
      .filter((r) => r.receipt.command === "arena_getareatarget").length,
    3,
  );
});

test("a missing area or unclassified opponent cannot spend a ticket under lineup exclusions", async (t) => {
  const { state, start, end, calls } = await arenaFixture(t);
  const options = { avoid: { lineupTypes: ["吕布"] } };
  state.area = {};
  await end(await start(options));
  assert.ok(!calls.includes("arena_getareatarget"));
  assert.deepEqual(state.targets, []);
  state.area = { phase: 1 };
  state.pool = [{ roleId: 91 }];
  state.hooks.role_gettargetteam = async () => ({
    teamInfo: { roleId: 91, team: { 0: { heroId: 102 } } },
  });
  assert.equal((await end(await start(options))).reason, "no_eligible_target");
  assert.deepEqual(state.targets, []);
  delete state.hooks.role_gettargetteam;
  assert.equal((await end(await start(options))).status, "completed");
  assert.deepEqual(state.targets, [91]);
});

test("arena guards check level, balance, hours, hero and role exclusions before any ticket write", async (t) => {
  const { state, calls, start, end } = await arenaFixture(t);
  for (const level of [400, undefined]) {
    state.level = level;
    assert.equal((await end(await start(smart))).reason, "arena_closed");
  }
  state.level = 401;
  state.tickets = 0;
  assert.equal((await end(await start(smart))).reason, "insufficient_balance");
  assert.deepEqual(state.changes, []);
  state.tickets = 1;
  state.pool = [{ id: 77 }, { id: 88 }, { id: 89, lineupType: "吴" }];
  const avoided = await end(
    await start({ teamId: 4, avoid: { heroIds: [103], roleIds: [88] } }),
  );
  assert.equal(avoided.reason, "no_eligible_target");
  assert.equal(calls.filter((v) => v === "role_gettargetteam").length, 1);
  assert.deepEqual(state.changes, [4, 2]);
  t.mock.timers.tick(10 * 3600000);
  // The test login expires during a ten-hour jump. Exercise the executor with no network.
  const batch = newResourceBatch(randomUUID(), randomUUID(), {
    action: { actionId: "arena", count: 1, ...smart },
    requestId: randomUUID(),
  });
  assert.equal(
    await executeResourceBatch(
      async () => assert.fail("closed"),
      batch,
      () => {},
    ),
    "arena_closed",
  );
  assert.deepEqual(state.targets, []);
});

test("arena switch failure, lost fight, restore failure and explicit keep-team produce distinct terminal evidence", async (t) => {
  const { start, end, state, calls, db } = await arenaFixture(t);
  const switchTo = { teamId: 4 };
  let lost = true;
  state.hooks.presetteam_saveteam = async ({ teamId }) => {
    state.team = Number(teamId);
    if (lost) {
      lost = false;
      throw new Error("lost switch reply");
    }
    return {};
  };
  assert.equal((await end(await start(switchTo))).reason, "lineup_unconfirmed");
  assert.equal(state.team, 2);
  assert.deepEqual(state.targets, []);
  delete state.hooks.presetteam_saveteam;
  let pendingWhenSent = -1;
  state.hooks.fight_startareaarena = async () => {
    pendingWhenSent =
      db.select().from(resourceBatches).all().at(-1)?.snapshot.lines[0]
        ?.unconfirmed ?? -1;
    state.tickets!--;
    throw new Error("lost fight reply");
  };
  const failed = await end(await start({ ...switchTo, count: 3 }));
  assert.equal(pendingWhenSent, 1);
  assert.equal(failed.reason, "upstream_error");
  assert.deepEqual(
    failed.lines.map((l) => [l.completed, l.unconfirmed, l.remaining]),
    [[0, 1, 2]],
  );
  assert.equal(state.team, 2);
  assert.deepEqual(
    await start({ ...switchTo, count: 3 }, failed.requestId),
    failed,
  );
  assert.equal(calls.filter((v) => v === "fight_startareaarena").length, 1);
  delete state.hooks.fight_startareaarena;
  state.hooks.presetteam_saveteam = async ({ teamId }) => {
    if (teamId !== 2) state.team = Number(teamId);
    return {};
  };
  const unconfirmed = await end(await start(switchTo));
  assert.equal(unconfirmed.reason, "lineup_unconfirmed");
  assert.equal(unconfirmed.lines[0]?.completed, 1);
  assert.equal(state.team, 4);
  delete state.hooks.presetteam_saveteam;
  assert.equal(
    (await end(await start({ teamId: 6, restoreTeamAfter: false }))).status,
    "completed",
  );
  assert.equal(state.team, 6);
});

test(
  "stop in candidate refresh blocks all fights, holds the lease and reads back the restored team",
  { timeout: 5000 },
  async (t) => {
    const { a, batches, base, state, calls, start, end } =
      await arenaFixture(t);
    const entered = deferred(),
      release = deferred();
    state.hooks.arena_getareatarget = async ({ refresh }) => {
      if (refresh) {
        entered.release();
        await release.wait;
      }
      return { list: refresh ? [{ id: 82, lineupType: "吴" }] : state.pool };
    };
    const batch = await start({
      ...smart,
      count: 5,
      refreshOnAllSkipped: true,
    });
    await entered.wait;
    try {
      await a.call(base + "/overview", 409, {});
      await a.call(batches + "/" + batch.batchId + "/stop", 200, {});
    } finally {
      release.release();
    }
    const result = await end(batch);
    assert.equal(result.reason, "user_stop");
    assert.equal(state.team, 2);
    assert.deepEqual(state.targets, []);
    assert.deepEqual(calls.slice(-2), [
      "presetteam_saveteam",
      "presetteam_getinfo",
    ]);
  },
);

test(
  "orderly API close drains the switched team before transport teardown without sending another fight",
  { timeout: 5000 },
  async (t) => {
    const { a, state, start, calls } = await arenaFixture(t);
    const entered = deferred(),
      release = deferred();
    state.hooks.arena_getareatarget = async () => {
      entered.release();
      await release.wait;
      return { list: state.pool };
    };
    await start({ teamId: 4, count: 5 });
    await entered.wait;
    const pending = a.app.close();
    await new Promise<void>((resolve) => setImmediate(resolve));
    release.release();
    await pending;
    assert.deepEqual(state.changes, [4, 2]);
    assert.deepEqual(state.targets, []);
    assert.deepEqual(calls.slice(-2), [
      "presetteam_saveteam",
      "presetteam_getinfo",
    ]);
  },
);

test("a ticket change on explicit refresh stops before the fight and remains independently verifiable", async (t) => {
  const { a, batches, db, state, start, end, calls } = await arenaFixture(t);
  state.hooks.arena_getareatarget = async ({ refresh }) => {
    if (!refresh) return { list: state.pool };
    state.tickets = 9;
    return { list: [{ roleId: 92, lineupType: "吴" }] };
  };
  const input = { ...smart, refreshOnAllSkipped: true };
  const result = await end(await start(input));
  assert.equal(result.reason, "balance_mismatch");
  assert.equal(result.lines[0]?.completed, 0);
  assert.equal(result.lines[0]?.remaining, 1);
  assert.equal(result.lines[0]?.unconfirmed, 0);
  assert.equal(state.team, 2);
  assert.ok(!calls.includes("fight_startareaarena"));
  assert.deepEqual(
    db
      .select()
      .from(operations)
      .all()
      .map((r) => r.receipt.command),
    ["presetteam_saveteam", "arena_getareatarget", "presetteam_saveteam"],
  );
  const verified = c.ResourceBatchVerificationSchema.parse(
    await a.call(batches + "/" + result.batchId + "/verify", 200, {}),
  );
  assert.equal(verified.balances[0]?.value, 9);
  assert.deepEqual(await start(input, result.requestId), result);
  assert.equal(
    calls.filter((command) => command === "arena_getareatarget").length,
    2,
  );
});

test("name-only statistics are used for a unique candidate and ignored on duplicate names", async (t) => {
  const { state, start, end, sync } = await arenaFixture(t);
  state.records = [
    { id: 1, created: arenaNow, oppositeName: "同名", isWin: true, score: 2 },
  ];
  await sync();
  state.pool = [
    { roleId: 92, name: "无记录" },
    { roleId: 93, name: "同名" },
  ];
  await end(await start({ preferredWinRate: 60 }));
  state.pool.push({ roleId: 94, name: "同名" });
  await end(await start({ preferredWinRate: 60 }));
  assert.deepEqual(state.targets, [93, 92]);
});
