import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { commands } from "@xyzw/protocol";
import { openDatabase } from "../db/client.js";
import { users } from "../db/schema/auth.js";
import { dailyActions, operations } from "../db/schema/game.js";
import { roles } from "../db/schema/roles.js";
import type { Send } from "../modules/game/actions.js";
import {
  ARENA_HELPER_PACE_MS,
  MONTHLY_FISH_PACE_MS,
} from "../modules/game/battles.js";
import { operationBatch } from "../modules/task-control/operationLogs.js";
import { iso } from "../plugins/auth.js";
import type { Definitions } from "./automation/definitions.js";
import { daily } from "./daily.js";
import { openDreamSession } from "./dungeon.js";
import { GameFailure } from "./gameFailure.js";
import { runDailyArena, runFreeFishing } from "./progress.js";

const offlineDefinitions: Definitions = async () => {
  throw new Error("offline");
};
const noWait = async () => {};

function setupDb() {
  const db = openDatabase(":memory:");
  const id = randomUUID();
  const userId = randomUUID();
  db.insert(users)
    .values({
      id: userId,
      username: "daily-feature-tester",
      usernameKey: "daily-feature-tester",
      passwordHash: randomUUID(),
      email: "features@example.org",
      createdAt: iso(),
    })
    .run();
  db.insert(roles)
    .values({
      id,
      userId,
      name: "R",
      server: "1",
      encrypted: randomUUID(),
      createdAt: iso(),
    })
    .run();
  return { db, id };
}

function checked(send: Send): Send {
  return async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    return send(command, payload);
  };
}

test("runFreeFishing completes all 3 free casts with 0 rod loss and handles partial/exhausted/first-ever/skew states", async (t) => {
  const nowMs = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now: nowMs });
  const nowSec = Math.floor(nowMs / 1000);
  const yesterdaySec = nowSec - 86400;
  const v = RoleSettingValuesSchema.parse({ "living.normalFish": true });

  const makeHarness = (
    initialRods: number,
    initialStats: Record<string, unknown>,
    initialTimes: Record<string, unknown> = {},
    opts: {
      chargeRod?: boolean;
      freezeCount?: boolean;
      clockSkewSec?: number;
    } = {},
  ) => {
    let rods = initialRods;
    const statistics: Record<string, unknown> = { ...initialStats };
    const statisticsTime: Record<string, unknown> = { ...initialTimes };
    const casts: Array<Record<string, unknown> | undefined> = [];
    const send = checked(async (cmd, payload) => {
      if (cmd === "role_getroleinfo")
        return {
          role: {
            diamond: 0,
            gold: 0,
            items: { 1011: rods },
            statistics: { ...statistics },
            statisticsTime: { ...statisticsTime },
          },
        };
      if (cmd === "artifact_lottery") {
        casts.push(payload);
        if (opts.chargeRod) rods--;
        if (!opts.freezeCount) {
          const prevTime = Number(
            statisticsTime["artifact:normal:lottery:time"] ??
              statistics["artifact:normal:lottery:time"] ??
              0,
          );
          const sameDay = prevTime >= nowSec - 43200;
          const used = sameDay
            ? Number(statistics["ar:normal:lo:cnt"] ?? 0)
            : 0;
          statistics["ar:normal:lo:cnt"] = used + 1;
          const nextTs = nowSec + (opts.clockSkewSec ?? 0);
          statistics["artifact:normal:lottery:time"] = nextTs;
          statisticsTime["artifact:normal:lottery:time"] = nextTs;
        }
        return {};
      }
      assert.fail(cmd);
    });
    return { send, casts, getRods: () => rods };
  };

  // Fresh day (yesterday had 3 used) -> 3 free casts, 2 pace waits, 0 rods spent
  const fresh = makeHarness(
    10,
    { "artifact:normal:lottery:time": yesterdaySec, "ar:normal:lo:cnt": 3 },
    { "artifact:normal:lottery:time": yesterdaySec },
  );
  const waits: number[] = [];
  let reserves = 0;
  const logs: string[] = [];
  assert.equal(
    await runFreeFishing(
      fresh.send,
      () => v,
      "2026/12/28",
      () => (++reserves, true),
      (m) => logs.push(m),
      async (ms) => {
        waits.push(ms);
      },
    ),
    "done",
  );
  assert.equal(fresh.casts.length, 3);
  for (const payload of fresh.casts) {
    assert.deepEqual(payload, { type: 1, newFree: true, lotteryNumber: 1 });
  }
  assert.equal(fresh.getRods(), 10);
  assert.equal(reserves, 1);
  assert.deepEqual(waits, [MONTHLY_FISH_PACE_MS, MONTHLY_FISH_PACE_MS]);
  assert.ok(logs.some((m) => m.includes("3 次")));

  // Partial day (1 already used today) -> casts remaining 2
  const partial = makeHarness(0, {
    "artifact:normal:lottery:time": nowSec - 120,
    "ar:normal:lo:cnt": 1,
  });
  assert.equal(
    await runFreeFishing(
      partial.send,
      () => v,
      "2026/12/28",
      () => true,
      () => {},
      noWait,
    ),
    "done",
  );
  assert.equal(partial.casts.length, 2);
  assert.equal(partial.getRods(), 0);

  // Exhausted (3 used today) -> skips without reserving
  let exhaustedReserved = false;
  const exhausted = makeHarness(5, {
    "artifact:normal:lottery:time": nowSec - 60,
    "ar:normal:lo:cnt": 3,
  });
  assert.equal(
    await runFreeFishing(
      exhausted.send,
      () => v,
      "2026/12/28",
      () => ((exhaustedReserved = true), true),
      () => {},
      noWait,
    ),
    "skipped",
  );
  assert.equal(exhausted.casts.length, 0);
  assert.equal(exhaustedReserved, false);

  // First-ever cast + slight server clock skew (+5s) -> completes all 3 free casts
  const firstEver = makeHarness(3, {}, {}, { clockSkewSec: 5 });
  assert.equal(
    await runFreeFishing(
      firstEver.send,
      () => v,
      "2026/12/28",
      () => true,
      () => {},
      noWait,
    ),
    "done",
  );
  assert.equal(firstEver.casts.length, 3);
  assert.equal(firstEver.getRods(), 3);

  // Ambiguous counter (today timestamp present without count) -> fails closed, 0 casts
  const ambiguousLogs: string[] = [];
  let ambiguousReserved = false;
  const ambiguous = makeHarness(5, {
    "artifact:normal:lottery:time": nowSec - 30,
  });
  assert.equal(
    await runFreeFishing(
      ambiguous.send,
      () => v,
      "2026/12/28",
      () => ((ambiguousReserved = true), true),
      (m) => ambiguousLogs.push(m),
      noWait,
    ),
    "skipped",
  );
  assert.equal(ambiguous.casts.length, 0);
  assert.equal(ambiguousReserved, false);
  assert.ok(ambiguousLogs.some((m) => m.includes("状态异常")));

  // Unexpected rod deduction -> throws immediately after cast 1
  const charged = makeHarness(5, {}, {}, { chargeRod: true });
  await assert.rejects(
    runFreeFishing(
      charged.send,
      () => v,
      "2026/12/28",
      () => true,
      () => {},
      noWait,
    ),
    /Free fishing rod balance changed/,
  );
  assert.equal(charged.casts.length, 1);

  // Unconfirmed counter advancement -> throws immediately after cast 1
  const frozen = makeHarness(5, {}, {}, { freezeCount: true });
  await assert.rejects(
    runFreeFishing(
      frozen.send,
      () => v,
      "2026/12/28",
      () => true,
      () => {},
      noWait,
    ),
    /Free fishing progress not confirmed/,
  );
  assert.equal(frozen.casts.length, 1);
});

test("daily() runs 3 free arena battles even after task 13 is claimed and enforces strict free-only readback", async (t) => {
  const nowMs = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now: nowMs });
  const nowSec = Math.floor(nowMs / 1000);
  const { db, id } = setupDb();
  t.after(() => db.$client.close());

  let arenaUsed = 1;
  let tickets = 4;
  let presetQueries = 0;
  let fights = 0;
  const waits: number[] = [];
  const settings = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "daily.arenaFormation": "1",
    "living.normalFish": true,
  });
  let fishUsed = 0;
  let rods = 8;

  const send = checked(async (cmd, payload) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          diamond: 0,
          gold: 0,
          levelId: 500,
          items: { 1007: tickets, 1011: rods },
          dailyTask: {
            dailyTime: nowSec,
            complete: { 13: -1 },
          },
          statistics: {
            "area:arena:last": arenaUsed,
            "artifact:normal:lottery:time":
              fishUsed > 0 ? nowSec : nowSec - 86400,
            "ar:normal:lo:cnt": fishUsed,
          },
          statisticsTime: {
            "area:arena:last": nowSec - 60,
            "artifact:normal:lottery:time":
              fishUsed > 0 ? nowSec : nowSec - 86400,
          },
        },
      };
    if (cmd === "presetteam_getinfo") {
      presetQueries++;
      return { presetTeamInfo: { useTeamId: 1 } };
    }
    if (cmd === "fight_startlevel") return { version: 7 };
    if (cmd === "arena_startarea")
      return {
        areaArena: {
          roleId: 10001,
          level: 2,
          phaseInfo: {
            "261228": {
              phase: "261228",
              seasonIdx: 2,
              areaId: 37,
              weekRank: 0,
              groupId: 89,
              score: 1000,
              createTime: nowSec,
            },
          },
        },
      };
    if (cmd === "arena_getareatarget") return { roleList: [{ roleId: 88 }] };
    if (cmd === "fight_startareaarena") {
      fights++;
      arenaUsed++;
      return { battleId: 500 + fights, targetId: 88 };
    }
    if (cmd === "artifact_lottery") {
      assert.deepEqual(payload, { type: 1, newFree: true, lotteryNumber: 1 });
      fishUsed++;
      return {};
    }
    if (cmd === "system_getdatabundlever") return {};
    assert.fail(cmd);
  });

  await daily(
    db,
    id,
    () => settings,
    send,
    () => {},
    undefined,
    offlineDefinitions,
    undefined,
    async (ms) => {
      waits.push(ms);
    },
  );
  // Even though condition 13 is already -1, daily.arena finishes the remaining 2 free battles
  assert.equal(fights, 2);
  assert.equal(arenaUsed, 3);
  assert.equal(tickets, 4);
  assert.equal(presetQueries, 1);
  // And living.normalFish finishes all 3 free casts with 0 rods spent
  assert.equal(fishUsed, 3);
  assert.equal(rods, 8);
  assert.deepEqual(waits, [
    ARENA_HELPER_PACE_MS,
    MONTHLY_FISH_PACE_MS,
    MONTHLY_FISH_PACE_MS,
  ]);
  const reservedKeys = db
    .select({ key: dailyActions.key })
    .from(dailyActions)
    .all()
    .map((r) => r.key)
    .sort();
  assert.deepEqual(reservedKeys, ["daily.arena", "living.normalFish"]);

  // Paid ticket deduction during first-ever free arena must fail closed
  const paidFirstEver = checked(async (cmd) => {
    if (cmd === "presetteam_getinfo")
      return { presetTeamInfo: { useTeamId: 1 } };
    if (cmd === "role_getroleinfo")
      return {
        role: {
          diamond: 0,
          gold: 0,
          levelId: 500,
          items: { 1007: tickets },
          statistics: {},
          statisticsTime: {},
        },
      };
    if (cmd === "fight_startlevel") return { version: 7 };
    if (cmd === "arena_startarea")
      return {
        areaArena: {
          roleId: 10001,
          level: 2,
          phaseInfo: {
            "261228": {
              phase: "261228",
              seasonIdx: 2,
              areaId: 37,
              weekRank: 0,
              groupId: 89,
              score: 1000,
              createTime: nowSec,
            },
          },
        },
      };
    if (cmd === "arena_getareatarget") return { roleList: [{ roleId: 88 }] };
    if (cmd === "fight_startareaarena") {
      tickets--;
      return { battleId: 777, targetId: 88 };
    }
    assert.fail(cmd);
  });
  await assert.rejects(
    runDailyArena(
      paidFirstEver,
      () => settings,
      "1",
      "2026/12/28",
      () => {},
      noWait,
    ),
    /Free arena ticket balance changed/,
  );

  // Corrupted area:arena:last fails closed with warning and 0 fights
  const badLogs: string[] = [];
  const corrupted = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          diamond: 0,
          gold: 0,
          levelId: 500,
          items: { 1007: 5 },
          statistics: { "area:arena:last": -1 },
          statisticsTime: { "area:arena:last": nowSec },
        },
      };
    assert.fail(cmd);
  });
  assert.equal(
    await runDailyArena(
      corrupted,
      () => settings,
      "1",
      "2026/12/28",
      (m) => badLogs.push(m),
      noWait,
    ),
    "skipped",
  );
  assert.ok(badLogs.some((m) => m.includes("状态异常")));
});

test("daily() opens dream session with current 5-hero lineup, then auto-clears and buys merchant items", async (t) => {
  // 2026-12-28 is Monday (open day for Sun/Mon dream session)
  const nowMs = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now: nowMs });
  const nowSec = Math.floor(nowMs / 1000);
  const { db, id } = setupDb();
  t.after(() => db.$client.close());

  const settings = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
    "dungeon.dreamAutoClear": true,
    "dungeon.dreamBuyGoldItems": true,
  });

  let openedAt = nowSec - 86400 * 7; // stale previous week session
  let dungeonStage = 0;
  let merchant: Record<string, number[]> = { 1: [5] };
  let presetCalls = 0;
  let selectPayload: Record<string, unknown> | undefined;
  const dreamFights: number[] = [];
  const buys: Array<Record<string, unknown> | undefined> = [];

  const rawSend = checked(async (cmd, payload) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          levelId: 4200,
          dailyTask: { dailyTime: nowSec, complete: {} },
          dungeon: {
            beginTime: openedAt,
            id: dungeonStage,
            activeHeroId: 0,
            currMerchantId: 0,
            battleTeam:
              openedAt >= nowSec
                ? {
                    "0": { heroId: 107, hp: 100 },
                    "1": { heroId: 108, hp: 100 },
                    "2": { heroId: 109, hp: 100 },
                    "3": { heroId: 110, hp: 100 },
                    "4": { heroId: 111, hp: 100 },
                  }
                : {},
            merchant,
          },
        },
      };
    if (cmd === "presetteam_getinfo") {
      presetCalls++;
      return {
        presetTeamInfo: {
          useTeamId: 2,
          presetTeamInfo: {
            "1": { teamInfo: { "0": 101 } },
            "2": {
              teamInfo: {
                "0": 107,
                "1": 108,
                "2": 109,
                "3": 110,
                "4": 111,
              },
            },
          },
        },
      };
    }
    if (cmd === "dungeon_selecthero") {
      selectPayload = payload;
      openedAt = nowSec;
      dungeonStage = 1;
      return {};
    }
    if (cmd === "fight_startdungeon") {
      dreamFights.push(Number(payload?.heroId));
      if (dreamFights.length === 1) {
        dungeonStage++;
        return { isWin: true };
      }
      return { isWin: false };
    }
    if (cmd === "dungeon_buymerchant") {
      buys.push(payload);
      merchant = { 1: [] };
      return {};
    }
    if (cmd === "system_getdatabundlever") return {};
    assert.fail(cmd);
  });

  const wrapped = operationBatch(db, id).wrap(rawSend, "daily");
  await daily(
    db,
    id,
    () => settings,
    wrapped,
    () => {},
    undefined,
    offlineDefinitions,
    undefined,
    noWait,
  );

  assert.equal(presetCalls, 1);
  assert.deepEqual(selectPayload, {
    battleTeam: { "0": 107, "1": 108, "2": 109, "3": 110, "4": 111 },
  });
  // Fresh session has activeHeroId = 0 -> falls back to slot 0 alive hero (107)
  assert.deepEqual(dreamFights, [107, 107]);
  assert.deepEqual(buys, [{ id: 1, index: 5, pos: 0 }]);

  const opCommands = db
    .select({ receipt: operations.receipt })
    .from(operations)
    .all()
    .map((r) => r.receipt.command);
  assert.ok(opCommands.includes("dungeon_selecthero"));

  // Second run on same day sees active session -> does NOT re-query presetteam_getinfo or re-select heroes
  await daily(
    db,
    id,
    () => settings,
    wrapped,
    () => {},
    undefined,
    offlineDefinitions,
    undefined,
    noWait,
  );
  assert.equal(presetCalls, 1);
});

test("openDreamSession normalizes 1-based slots and fails closed on off-day, low level, rejections and unconfirmed readback", async (t) => {
  // 1-based slots on Wednesday (2026-12-30)
  const wedMs = Date.parse("2026-12-30T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now: wedMs });
  const wedSec = Math.floor(wedMs / 1000);
  const v = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
    "dungeon.dreamAutoClear": true,
  });

  let sentTeam: unknown;
  let beginTime = 0;
  const oneBasedSend = checked(async (cmd, payload) => {
    if (cmd === "presetteam_getinfo")
      return {
        presetTeamInfo: {
          useTeamId: 1,
          presetTeamInfo: {
            "1": {
              teamInfo: { "1": 201, "2": 202, "3": 203, "4": 204, "5": 205 },
            },
          },
        },
      };
    if (cmd === "dungeon_selecthero") {
      sentTeam = payload;
      beginTime = wedSec;
      return {};
    }
    if (cmd === "role_getroleinfo")
      return { role: { levelId: 4000, dungeon: { beginTime } } };
    assert.fail(cmd);
  });
  const opened = await openDreamSession(
    oneBasedSend,
    { role: { levelId: 4000, dungeon: { beginTime: 0 } } },
    () => v,
    () => true,
    () => {},
    wedMs,
  );
  assert.ok(opened);
  assert.deepEqual(sentTeam, {
    battleTeam: { "0": 201, "1": 202, "2": 203, "3": 204, "4": 205 },
  });

  // Low level (< 4000) -> skips without calling presetteam_getinfo
  const neverCalled = checked(async (cmd) => assert.fail(cmd));
  assert.equal(
    await openDreamSession(
      neverCalled,
      { role: { levelId: 3999 } },
      () => v,
      () => true,
      () => {},
      wedMs,
    ),
    undefined,
  );

  // Known rejection (尚未到咸王梦境的开启时间) isolates cleanly
  const rejectLogs: string[] = [];
  const rejectedSend = checked(async (cmd) => {
    if (cmd === "presetteam_getinfo")
      return {
        presetTeamInfo: {
          useTeamId: 1,
          presetTeamInfo: { "1": { teamInfo: { "0": 107 } } },
        },
      };
    if (cmd === "role_getroleinfo")
      return { role: { levelId: 4000, dungeon: { beginTime: 0 } } };
    if (cmd === "dungeon_selecthero")
      throw new GameFailure(
        "游戏服务拒绝请求（尚未到咸王梦境的开启时间）",
        true,
      );
    assert.fail(cmd);
  });
  assert.equal(
    await openDreamSession(
      rejectedSend,
      { role: { levelId: 4000 } },
      () => v,
      () => true,
      (m) => rejectLogs.push(m),
      wedMs,
    ),
    undefined,
  );
  assert.ok(rejectLogs.some((m) => m.includes("尚未到咸王梦境的开启时间")));

  // Unconfirmed readback throws and preserves reservation against same-day replay
  let reserved = false;
  let selectCalls = 0;
  const unconfirmedSend = checked(async (cmd) => {
    if (cmd === "presetteam_getinfo")
      return {
        presetTeamInfo: {
          useTeamId: 1,
          presetTeamInfo: { "1": { teamInfo: { "0": 107 } } },
        },
      };
    if (cmd === "dungeon_selecthero") {
      selectCalls++;
      return {};
    }
    if (cmd === "role_getroleinfo")
      return {
        role: { levelId: 4000, dungeon: { beginTime: wedSec - 86400 * 7 } },
      };
    assert.fail(cmd);
  });
  const reserve = () => {
    if (reserved) return false;
    reserved = true;
    return true;
  };
  await assert.rejects(
    openDreamSession(
      unconfirmedSend,
      { role: { levelId: 4000 } },
      () => v,
      reserve,
      () => {},
      wedMs,
    ),
    /Dream open not confirmed/,
  );
  assert.equal(selectCalls, 1);
  // Replay on same day sees reservation taken and does not send dungeon_selecthero again
  assert.equal(
    await openDreamSession(
      unconfirmedSend,
      { role: { levelId: 4000 } },
      () => v,
      reserve,
      () => {},
      wedMs,
    ),
    undefined,
  );
  assert.equal(selectCalls, 1);

  // Off-day (Tuesday 2026-12-29) -> skips without querying presetteam_getinfo
  const tueMs = Date.parse("2026-12-29T10:00:00+08:00");
  t.mock.timers.setTime(tueMs);
  assert.equal(
    await openDreamSession(
      neverCalled,
      { role: { levelId: 4500 } },
      () => v,
      () => true,
      () => {},
      tueMs,
    ),
    undefined,
  );
});

test("incomplete, conflicting, or next-day counters never authorize a free action", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const settings = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "living.normalFish": true,
  });
  const arena = "area:arena:last";
  const fish = "ar:normal:lo:cnt";
  const fishTime = "artifact:normal:lottery:time";
  const profile = {
    levelId: 500,
    gold: 0,
    diamond: 0,
    items: { 1007: 7, 1011: 8 },
  };
  for (const kind of ["arena", "fish"] as const) {
    const countKey = kind === "arena" ? arena : fish;
    const timeKey = kind === "arena" ? arena : fishTime;
    const times = { [timeKey]: now / 1000 };
    for (const data of [
      {},
      { statistics: {} },
      { statisticsTime: {} },
      { statistics: {}, statisticsTime: times },
      { statistics: { [countKey]: null }, statisticsTime: times },
      {
        statistics: { [countKey]: 1 },
        stat: { [countKey]: 3 },
        statisticsTime: times,
      },
      { statistics: { [countKey]: 1 }, statisticsTime: {} },
      {
        statistics: { [countKey]: 0 },
        statisticsTime: { [timeKey]: now / 1000 + 301 },
      },
    ]) {
      const send: Send = async (command) => {
        assert.equal(command, "role_getroleinfo");
        return { role: { ...profile, ...data } };
      };
      const never = () => assert.fail("reserved ambiguous counter");
      assert.equal(
        await (kind === "arena"
          ? runDailyArena(
              send,
              () => settings,
              "1",
              "2026/12/28",
              () => {},
              noWait,
              never,
            )
          : runFreeFishing(
              send,
              () => settings,
              "2026/12/28",
              never,
              () => {},
              noWait,
            )),
        "skipped",
      );
    }
  }
  t.mock.timers.setTime(Date.parse("2026-12-28T23:59:59+08:00"));
  const send: Send = async (cmd) => {
    assert.equal(cmd, "role_getroleinfo");
    return {
      role: {
        ...profile,
        statistics: { [fish]: 3 },
        statisticsTime: { [fishTime]: Date.now() / 1000 + 5 },
      },
    };
  };
  assert.equal(
    await runFreeFishing(
      send,
      () => settings,
      "2026/12/28",
      () => assert.fail(),
      () => {},
      noWait,
    ),
    "skipped",
  );
});

test("arena rechecks free quota after selecting a target, before reserving, and restores the preset", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const values = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "daily.arenaFormation": "2",
  });
  let slot = 1;
  let used = 2;
  const send = checked(async (cmd, body) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          levelId: 500,
          gold: 0,
          diamond: 0,
          items: { 1007: 6 },
          statistics: { "area:arena:last": used },
          statisticsTime: { "area:arena:last": now / 1000 },
        },
      };
    if (cmd === "presetteam_getinfo")
      return { presetTeamInfo: { useTeamId: slot } };
    if (cmd === "presetteam_saveteam") {
      slot = Number(body?.teamId);
      return {};
    }
    if (cmd === "fight_startlevel") return { version: 7 };
    if (cmd === "arena_startarea") return { areaArena: { phase: 1 } };
    if (cmd === "arena_getareatarget") {
      used = 3;
      return { roleList: [{ roleId: 88 }] };
    }
    assert.fail(cmd);
  });
  assert.equal(
    await runDailyArena(
      send,
      () => values,
      "2",
      "2026/12/28",
      () => {},
      noWait,
      () => assert.fail("reserved after quota exhausted"),
    ),
    "skipped",
  );
  assert.equal(slot, 1);
});

test("free fishing stops if another client uses the last cast during the wait", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const v = RoleSettingValuesSchema.parse({ "living.normalFish": true });
  let used = 1,
    casts = 0;
  const send = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          diamond: 0,
          gold: 0,
          items: { 1011: 12 },
          statistics: { "ar:normal:lo:cnt": used },
          statisticsTime: { "artifact:normal:lottery:time": now / 1000 },
        },
      };
    assert.equal(cmd, "artifact_lottery");
    casts++;
    used++;
    return {};
  });
  await runFreeFishing(
    send,
    () => v,
    "2026/12/28",
    () => true,
    () => {},
    async () => {
      used = 3;
    },
  );
  assert.equal(casts, 1);
});

test("the dream parent alone cannot open a session outside a scheduled child action", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
  });
  await daily(
    db,
    id,
    () => settings,
    async (cmd) => {
      assert.equal(cmd, "role_getroleinfo");
      return { role: { levelId: 4200, dungeon: { beginTime: 0 } } };
    },
    () => {},
  );
  assert.equal(db.select().from(dailyActions).all().length, 0);
});

test("dream selection respects empty slot markers, invalid presets, cancellation and a concurrent opening", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const settings = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
    "dungeon.dreamAutoClear": true,
  });
  const profile = (beginTime: unknown) => ({
    role: { levelId: 4500, dungeon: { beginTime } },
  });
  const preset = (teamInfo: unknown, locked = false) => ({
    presetTeamInfo: {
      useTeamId: 2,
      presetTeamInfo: {
        1: { teamInfo: { 0: 102 } },
        2: { teamId: 2, teamInfo, locked },
      },
    },
  });
  const noReserve = () => assert.fail("unexpected dream reservation");
  for (const info of [
    preset({ 0: 101 }, true),
    preset({ 1: 101, 4: 102 }),
    preset({ 0: 101, 5: 0 }),
    preset({ 0: 101, 1: 101 }),
    preset({ 0: 600 }),
    preset({ 0: { heroId: 105, id: 104 } }),
    preset({ 0: 0 }),
  ]) {
    const opened = await openDreamSession(
      async (cmd) => {
        assert.equal(cmd, "presetteam_getinfo");
        return info;
      },
      profile(0),
      () => settings,
      noReserve,
      () => {},
    );
    assert.equal(opened, undefined);
  }
  for (const stamp of [
    null,
    "bad",
    undefined,
    now / 1000 + 5,
    now / 1000 - 10,
  ]) {
    const opened = await openDreamSession(
      async (cmd) => {
        if (cmd === "presetteam_getinfo") return preset({ 0: 101 });
        assert.equal(cmd, "role_getroleinfo");
        return profile(stamp);
      },
      profile(0),
      () => settings,
      noReserve,
      () => {},
    );
    assert.equal(!!opened, stamp === now / 1000 - 10);
  }

  let selected = false;
  const run = (cancel: boolean) =>
    openDreamSession(
      checked(async (cmd, payload) => {
        if (cmd === "presetteam_getinfo")
          return preset({ 1: { heroId: 201 }, 3: 205, 5: 0 });
        if (cmd === "role_getroleinfo") {
          if (cancel) settings["dungeon.dreamAutoClear"] = false;
          return profile(selected ? now / 1000 : 0);
        }
        assert.equal(cmd, "dungeon_selecthero");
        assert.deepEqual(payload, { battleTeam: { 0: 201, 2: 205 } });
        selected = true;
        return {};
      }),
      profile(0),
      () => settings,
      cancel ? noReserve : () => true,
      () => {},
    );
  assert.equal(await run(true), undefined);
  settings["dungeon.dreamAutoClear"] = true;
  assert.ok(await run(false));
  assert.equal(selected, true);
});

test("dream timeout reserves one attempt per role per Shanghai day, including the second day of a session", async (t) => {
  const start = Date.parse("2026-12-27T23:59:59+08:00");
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
    "dungeon.dreamAutoClear": true,
  });
  let selections = 0;
  const send = checked(async (cmd) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          levelId: 4500,
          dailyTask: { dailyTime: Date.now() / 1000, complete: {} },
          dungeon: { beginTime: 0 },
        },
      };
    if (cmd === "presetteam_getinfo")
      return {
        presetTeamInfo: {
          useTeamId: 3,
          presetTeamInfo: { 3: { teamInfo: { 0: 107 } } },
        },
      };
    assert.equal(cmd, "dungeon_selecthero");
    selections++;
    throw new GameFailure("指令超时");
  });
  const run = () =>
    daily(
      db,
      id,
      () => settings,
      send,
      () => {},
    );
  await assert.rejects(run(), /指令超时/);
  await run();
  assert.equal(selections, 1);
  assert.deepEqual(db.select().from(dailyActions).all(), [
    { roleId: id, key: "dungeon.dreamSelectHero", day: "2026/12/27" },
  ]);
  t.mock.timers.tick(1000);
  await assert.rejects(run(), /指令超时/);
  assert.equal(selections, 2);
});

test("dream readback crossing Shanghai midnight cannot confirm the previous day's selection", async (t) => {
  const now = Date.parse("2026-12-27T23:59:59+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const settings = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
    "dungeon.dreamAutoClear": true,
  });
  let beginTime = 0;
  const profile = () => ({ role: { levelId: 4500, dungeon: { beginTime } } });
  await assert.rejects(
    openDreamSession(
      async (cmd) => {
        if (cmd === "presetteam_getinfo")
          return {
            presetTeamInfo: {
              useTeamId: 1,
              presetTeamInfo: { 1: { teamInfo: { 0: 102 } } },
            },
          };
        if (cmd === "role_getroleinfo") return profile();
        assert.equal(cmd, "dungeon_selecthero");
        beginTime = now / 1000;
        t.mock.timers.tick(1000);
        return {};
      },
      profile(),
      () => settings,
      () => true,
      () => {},
    ),
    /Dream open not confirmed/,
  );
});

test("a paid receipt, failure flag or counter jump cannot pass as the last free action", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const settings = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "living.normalFish": true,
  });
  for (const arena of [true, false]) {
    for (const fault of ["cost", "failure", "jump"]) {
      let writes = 0;
      const send = checked(async (cmd) => {
        if (cmd === "role_getroleinfo") {
          const used = writes ? (fault === "jump" ? 4 : 3) : 2;
          return {
            role: {
              gold: 0,
              diamond: 0,
              levelId: 500,
              items: { 1007: 5, 1011: 5 },
              statistics: { "area:arena:last": used, "ar:normal:lo:cnt": used },
              statisticsTime: {
                "area:arena:last": now / 1000,
                "artifact:normal:lottery:time": now / 1000,
              },
            },
          };
        }
        if (cmd === "presetteam_getinfo")
          return { presetTeamInfo: { useTeamId: 1 } };
        if (cmd === "fight_startlevel") return { version: 7 };
        if (cmd === "arena_startarea") return { areaArena: { phase: 1 } };
        if (cmd === "arena_getareatarget")
          return { roleList: [{ roleId: 88 }] };
        assert.equal(cmd, arena ? "fight_startareaarena" : "artifact_lottery");
        writes++;
        return {
          ...(arena && { battleId: 989, targetId: 88 }),
          success: fault !== "failure",
          ...(fault === "cost" && {
            cost: [{ type: 3, itemId: arena ? 1007 : 1011, value: 1 }],
          }),
        };
      });
      await assert.rejects(
        arena
          ? runDailyArena(
              send,
              () => settings,
              "1",
              "2026/12/28",
              () => {},
              noWait,
            )
          : runFreeFishing(
              send,
              () => settings,
              "2026/12/28",
              () => true,
              () => {},
              noWait,
            ),
      );
      assert.equal(writes, 1);
    }
  }
});

test("counters disappearing between daily snapshot and preflight are not first-ever attempts", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const { db, id } = setupDb();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "living.normalFish": true,
  });
  let reads = 0;
  await daily(
    db,
    id,
    () => settings,
    async (cmd) => {
      assert.equal(cmd, "role_getroleinfo");
      const initial = reads++ === 0;
      return {
        role: {
          levelId: 500,
          diamond: 0,
          gold: 0,
          items: { 1007: 5, 1011: 9 },
          dailyTask: { dailyTime: now / 1000, complete: {} },
          statistics: initial
            ? { "area:arena:last": 2, "ar:normal:lo:cnt": 3 }
            : {},
          statisticsTime: initial
            ? {
                "area:arena:last": now / 1000,
                "artifact:normal:lottery:time": now / 1000,
              }
            : {},
        },
      };
    },
    () => {},
  );
  assert.equal(reads, 3);
  assert.equal(db.select().from(dailyActions).all().length, 0);
});

test("a current dream timestamp cannot confirm a different selected team", async (t) => {
  const now = Date.parse("2026-12-28T10:00:00+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const settings = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
    "dungeon.dreamAutoClear": true,
  });
  const profile = { role: { levelId: 4000, dungeon: { beginTime: 0 } } };
  for (const battleTeam of [
    { 0: { heroId: 108 } },
    { 1: { heroId: 107 } },
    { 0: 107, 2: 108 },
    {},
  ]) {
    let writes = 0;
    await assert.rejects(
      openDreamSession(
        async (cmd) => {
          if (cmd === "presetteam_getinfo")
            return {
              presetTeamInfo: {
                useTeamId: 1,
                presetTeamInfo: { 1: { teamInfo: { 0: 107 } } },
              },
            };
          if (cmd === "role_getroleinfo")
            return writes === 0
              ? profile
              : {
                  role: {
                    levelId: 4000,
                    dungeon: { beginTime: now / 1000, battleTeam },
                  },
                };
          assert.equal(cmd, "dungeon_selecthero");
          writes++;
          return {};
        },
        profile,
        () => settings,
        () => true,
        () => {},
      ),
      /Dream open not confirmed/,
    );
    assert.equal(writes, 1);
  }
});
