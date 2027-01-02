import test from "node:test";
import assert from "node:assert/strict";
import { commands } from "@xyzw/protocol";
import { fillMonthly, monthlyPeriod, monthlyStatus } from "./monthly.js";
import type { Send } from "../../core/gameCommand.js";

function setup() {
  const state = { fish: 302, arena: 238, active: 2, partial: false };
  const calls: string[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    calls.push(command);
    switch (command) {
      case "role_getroleinfo":
        return {
          role: {
            items: { 1011: 320 - state.fish, 1007: 240 - state.arena },
            diamond: 0,
            gold: 0,
          },
        };
      case "activity_get":
        return {
          body: {
            activity: {
              myMonthInfo: { 2: { num: state.fish } },
              myArenaInfo: { num: state.arena },
            },
          },
        };
      case "presetteam_getinfo":
        return { presetTeamInfo: { useTeamId: state.active } };
      case "presetteam_saveteam":
        state.active = Number(payload?.teamId);
        break;
      case "fight_startlevel":
        return { battleData: { version: 11 } };
      case "arena_startarea":
        return { areaArena: { phase: 1 } };
      case "arena_getareatarget":
        return { list: [{ roleId: 123 }] };
      case "fight_startareaarena":
        assert.equal(state.active, 4);
        assert.deepEqual(payload, { targetId: 123, battleVersion: 11 });
        return { battleId: ++state.arena };
      case "artifact_lottery":
        state.fish += state.partial ? 3 : Number(payload?.lotteryNumber);
        break;
      default:
        throw new Error("Unexpected command");
    }
    return {};
  };
  return { state, calls, send };
}
const request = {
  actionId: "monthly.fill",
  fish: 320,
  arena: 240,
  teamId: 4,
} as const;
const noWait = async () => {};
test("month length, batch caps, Monster pacing and arena lineup restoration", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2028-02-29T06:00:00+08:00"),
  });
  const { state, calls, send } = setup();
  const waits: number[] = [];
  assert.deepEqual(monthlyPeriod(), {
    day: 29,
    days: 29,
    date: "2028-02-29",
    arenaOpen: true,
  });
  const result = await fillMonthly(send, request, undefined, async (ms) => {
    waits.push(ms);
  });
  assert.deepEqual(result.completed, { fish: 18, arena: 2 });
  assert.deepEqual(waits, [700, 1000]);
  assert.equal(result.stoppedReason, undefined);
  assert.equal(state.active, 2);
  assert.equal(calls.filter((c) => c === "presetteam_saveteam").length, 2);
  assert.equal(calls.filter((c) => c === "artifact_lottery").length, 2);
  calls.length = 0;
  await fillMonthly(send, request, undefined, noWait);
  assert.deepEqual(calls, ["activity_get"]);
});
test("monthly arena enforces level >= 401 gate before entering arena", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  const { calls, send } = setup();
  const result = await fillMonthly(
    async (cmd, payload) => {
      if (cmd === "role_getroleinfo") {
        return {
          role: {
            levelId: 400,
            items: { 1011: 0, 1007: 5 },
            gold: 0,
            diamond: 0,
          },
        };
      }
      return send(cmd, payload);
    },
    { ...request, fish: 0 },
    undefined,
    noWait,
  );
  assert.equal(result.stoppedReason, "arena_closed");
  assert.equal(calls.includes("arena_startarea"), false);
});
test("partial progress is reported once without resending or switching teams", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  const { state, calls, send } = setup();
  state.partial = true;
  const result = await fillMonthly(send, request);
  assert.deepEqual(result.completed, { fish: 3, arena: 0 });
  assert.equal(result.stoppedReason, "progress_mismatch");
  assert.deepEqual(calls, [
    "activity_get",
    "role_getroleinfo",
    "artifact_lottery",
    "activity_get",
    "role_getroleinfo",
  ]);
});
test("arena closes during target lookup and the original team is restored", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T21:59:59+08:00"),
  });
  const { state, calls, send } = setup();
  const result = await fillMonthly(
    async (cmd, payload) => {
      if (cmd === "arena_getareatarget") t.mock.timers.tick(1000);
      return send(cmd, payload);
    },
    { ...request, fish: 0 },
  );
  assert.equal(result.stoppedReason, "arena_closed");
  assert.equal(result.period.arenaOpen, false);
  assert.equal(state.active, 2);
  assert.ok(!calls.includes("fight_startareaarena"));
  calls.length = 0;
  await fillMonthly(send, { ...request, fish: 0 });
  assert.deepEqual(calls, ["activity_get"]);
});
test("month change after sending halts consumption without counting unconfirmed progress", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-31T23:59:59+08:00"),
  });
  const { calls, send } = setup();
  const result = await fillMonthly(async (cmd, payload) => {
    if (cmd === "artifact_lottery") t.mock.timers.tick(1000);
    return send(cmd, payload);
  }, request);
  assert.equal(result.stoppedReason, "period_changed");
  assert.equal(result.progress.fish, 302);
  assert.equal(result.completed.fish, 0);
  assert.deepEqual(calls, [
    "activity_get",
    "role_getroleinfo",
    "artifact_lottery",
  ]);
});

test("monthly fishing combines zero-cost singles and paid inventory, then stops if the paid debit is missing", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  let used = 1,
    fish = 300,
    rods = 12;
  const groups: number[] = [];
  const send: Send = async (command, payload) => {
    if (command === "activity_get")
      return { myMonthInfo: { 2: { num: fish } }, myArenaInfo: { num: 0 } };
    if (command === "role_getroleinfo")
      return {
        role: {
          gold: 0,
          diamond: 0,
          items: { 1011: rods },
          statistics: {
            "artifact:normal:lottery:time": Date.now(),
            "ar:normal:lo:cnt": used,
          },
        },
      };
    assert.equal(command, "artifact_lottery");
    const n = Number(payload?.lotteryNumber);
    groups.push(n);
    if (used < 3) used++;
    else if (groups.length === 3) rods -= n;
    fish += n;
    return {};
  };
  const result = await fillMonthly(
    send,
    { ...request, fish: 14, arena: 0 },
    undefined,
    noWait,
  );
  assert.deepEqual(groups, [1, 1, 10, 2]);
  assert.equal(result.completed.fish, 12);
  assert.equal(result.stoppedReason, "balance_mismatch");
  assert.equal(result.progress.fish, 314);
});
test("a bad battle version, empty area or ambiguous first target cannot spend a ticket", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  for (const [stage, bad] of [
    ["fight_startlevel", { version: 0 }],
    ["arena_startarea", { areaArena: {} }],
    ["arena_getareatarget", { target: [{}, { id: 45 }] }],
    ["arena_getareatarget", { targets: [{ roleId: 1, id: 2 }] }],
  ] as const) {
    const { state, calls, send } = setup();
    await assert.rejects(
      fillMonthly(
        async (cmd, payload) => (cmd === stage ? bad : send(cmd, payload)),
        { ...request, fish: 0 },
      ),
    );
    assert.equal(state.active, 2);
    assert.equal(calls.includes("fight_startareaarena"), false);
  }
});

test("monthlyStatus defaults omitted myArenaInfo.num to zero", async () => {
  const send: Send = async (command) => {
    if (command === "role_getroleinfo") return { role: {} };
    assert.equal(command, "activity_get");
    return {
      activity: {
        myMonthInfo: { 2: { num: 3, rounds: 1 } },
        myArenaInfo: { rounds: 1, openTime: 1796054400 },
      },
    };
  };
  const status = await monthlyStatus(send);
  assert.deepEqual(status.progress, { fish: 3, arena: 0 });
  assert.deepEqual(status.monthlyFree, { fish: null, arena: null });
});

test("monthly query reads today's fishing and arena counters separately and rejects a mixed day", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2027-01-02T23:59:59+08:00"),
  });
  const send: Send = async (cmd) => {
    if (cmd === "activity_get")
      return { myMonthInfo: { 2: { num: 16 } }, myArenaInfo: { num: 4 } };
    assert.equal(cmd, "role_getroleinfo");
    return {
      role: {
        statistics: { "ar:normal:lo:cnt": 2, "area:arena:last": 3 },
        statisticsTime: {
          "artifact:normal:lottery:time": Date.now(),
          "area:arena:last": Date.now() - 86400000,
        },
      },
    };
  };
  assert.deepEqual((await monthlyStatus(send)).monthlyFree, {
    fish: 1,
    arena: 3,
  });
  await assert.rejects(
    monthlyStatus(async (cmd) => {
      if (cmd === "role_getroleinfo") t.mock.timers.tick(1000);
      return send(cmd);
    }),
    /day changed/,
  );
});

test("monthly arena combines daily free attempts and paid tickets, stopping on missing paid debit", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-28T13:00:00+08:00"),
  });
  const nowSec = Math.floor(Date.now() / 1000);
  let used = 1,
    arena = 230,
    tickets = 3,
    fights = 0;
  const send: Send = async (command) => {
    if (command === "activity_get")
      return { myMonthInfo: { 2: { num: 320 } }, myArenaInfo: { num: arena } };
    if (command === "role_getroleinfo")
      return {
        role: {
          gold: 0,
          diamond: 0,
          levelId: 500,
          items: { 1007: tickets },
          statistics: { "area:arena:last": used },
          statisticsTime: { "area:arena:last": nowSec - 60 },
        },
      };
    if (command === "fight_startlevel") return { version: 11 };
    if (command === "arena_startarea") return { areaArena: { phase: 1 } };
    if (command === "arena_getareatarget") return { list: [{ roleId: 123 }] };
    if (command === "fight_startareaarena") {
      fights++;
      arena++;
      if (used < 3) used++;
      else if (fights === 3) tickets--;
      // 4th fight simulates missing ticket debit -> balance_mismatch
      return { battleId: 500 + fights, targetId: 123 };
    }
    assert.fail(command);
  };
  const result = await fillMonthly(
    send,
    { actionId: "monthly.fill", fish: 0, arena: 4 },
    undefined,
    noWait,
  );
  assert.equal(fights, 4);
  assert.equal(result.completed.arena, 3);
  assert.equal(tickets, 2);
  assert.equal(result.stoppedReason, "balance_mismatch");
});

test("ahead of daily pace, scheduled fishing uses only the three new free casts", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2027-01-03T09:00:00+08:00"),
  });
  let fish = 233,
    used = 0,
    rods = 100;
  const send: Send = async (command, payload) => {
    if (command === "activity_get")
      return { myMonthInfo: { 2: { num: fish } }, myArenaInfo: { num: 4 } };
    if (command === "role_getroleinfo")
      return {
        role: {
          gold: 0,
          diamond: 0,
          items: { 1011: rods },
          statistics: {
            "ar:normal:lo:cnt": used,
            "artifact:normal:lottery:time": Date.now(),
          },
        },
      };
    assert.equal(command, "artifact_lottery");
    assert.equal(payload?.lotteryNumber, 1);
    assert.ok(used < 3);
    fish++;
    used++;
    rods += 2;
    return { reward: [{ type: 3, itemId: 1011, value: 2 }] };
  };
  const run = () =>
    fillMonthly(
      send,
      { ...request, arena: 0 },
      {
        enabled: () => true,
        reserve: () => true,
      },
      noWait,
    );
  assert.equal((await run()).completed.fish, 3);
  assert.equal(fish, 236);
  assert.equal(rods, 106);
  assert.equal((await run()).completed.fish, 0);
});
