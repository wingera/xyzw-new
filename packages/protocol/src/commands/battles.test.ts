import test from "node:test";
import assert from "node:assert/strict";
import { commands } from "./registry.js";
import {
  parseArenaFreeCounters,
  parseArenaTargets,
  parseBattleId,
  parseBattleVersion,
  checkArenaArea,
} from "./battles.js";

test("arena selectors accept bounded integer aliases without changing the selected identity", () => {
  for (const field of [
    "target",
    "targets",
    "rankList",
    "roleList",
    "targetList",
    "list",
  ]) {
    assert.deepEqual(
      parseArenaTargets({
        [field]: [{ roleId: "51", targetId: 51, teamType: "A" }],
      }),
      [{ targetId: 51, lineupType: "A" }],
    );
  }
  assert.equal(parseArenaTargets({ id: "1" })[0]?.targetId, 1);
  assert.equal(
    parseArenaTargets({ list: { 1: { roleId: 81 } } })[0]?.targetId,
    81,
  );
  assert.equal(parseArenaTargets([{ targetId: 34 }])[0]?.targetId, 34);
  for (const bad of [
    { list: [{}, { id: 1 }] },
    { target: [{ id: "0" }] },
    { target: [{ id: "01" }] },
    { target: [{ id: "34x" }] },
    { list: [{ id: "9007199254740992" }] },
    { target: [{ roleId: 1, targetId: "2" }] },
    { list: [{ id: 2 }, { id: 2 }] },
    { list: [{ id: 2 }], targets: [{ id: 3 }] },
    { success: false, list: [{ id: 1 }] },
    { targets: Array.from({ length: 501 }, (_, i) => ({ roleId: i + 1 })) },
  ])
    assert.throws(() => parseArenaTargets(bad));
});

test("arena and PVP take an explicit version, refresh is boolean, skipped tower fights and club recruitment are not allowed", () => {
  for (const battle of [
    commands.fight_startpvp,
    commands.fight_startareaarena,
  ]) {
    assert.ok(
      battle.payload.safeParse({ targetId: 4, battleVersion: 123 }).success,
    );
    for (const battleVersion of [
      undefined,
      0,
      -1,
      "1",
      Number.MAX_SAFE_INTEGER + 1,
    ])
      assert.ok(
        !battle.payload.safeParse({ targetId: 4, battleVersion }).success,
      );
  }
  assert.ok(commands.arena_startarea.payload.safeParse({}).success);
  assert.ok(
    commands.arena_getareatarget.payload.safeParse({ refresh: false }).success,
  );
  assert.ok(
    commands.arena_getareatarget.payload.safeParse({ refresh: true }).success,
  );
  assert.ok(
    !commands.evotower_fight.payload.safeParse({
      battleNum: 1,
      winNum: 1,
      isSkip: true,
    }).success,
  );
  const draw = { recruitNumber: 1, recruitType: 1, byClub: false };
  for (const recruitNumber of [1, 10])
    assert.ok(
      commands.hero_recruit.payload.safeParse({ ...draw, recruitNumber })
        .success,
    );
  assert.ok(
    !commands.hero_recruit.payload.safeParse({ ...draw, byClub: true }).success,
  );
  assert.ok(
    !commands.hero_recruit.payload.safeParse({ ...draw, recruitNumber: 7 })
      .success,
  );
  assert.ok(
    commands.hero_recruit.payload.safeParse({ ...draw, recruitType: 3 })
      .success,
  );
  assert.ok(
    !commands.hero_recruit.payload.safeParse({
      ...draw,
      recruitType: 3,
      byClub: true,
    }).success,
  );
  assert.ok(
    !commands.hero_recruit.payload.safeParse({
      ...draw,
      recruitType: 3,
      recruitNumber: 10,
    }).success,
  );
});

test("battle proof requires one positive version or ID and rejects conflicting opponents", () => {
  for (const data of [
    { version: 5 },
    { battleVersion: "5" },
    { battleData: { version: "5" }, version: 5 },
  ])
    assert.equal(parseBattleVersion(data), 5);
  for (const data of [
    {},
    { version: 0 },
    { battleVersion: 2, version: 1 },
    { battleData: { version: -1 } },
  ])
    assert.throws(() => parseBattleVersion(data));
  checkArenaArea({ areaArena: { id: 3 } });
  checkArenaArea({ body: { areaArena: { phase: 1 } } });
  checkArenaArea({ areaArena: { weekRank: 3, score: 0 } });
  checkArenaArea({
    areaArena: {
      roleId: 440462810,
      level: 2,
      phaseInfo: {
        "261221": {
          phase: "261221",
          seasonIdx: 2,
          areaId: 37,
          weekRank: 0,
          groupId: 89,
          level: 2,
          score: 1000.3201743129,
          createTime: 1798256871,
        },
      },
    },
  });
  checkArenaArea({ areaArena: { areaId: 37 } });
  for (const v of [
    {},
    { body: { areaArena: {} } },
    { areaArena: null },
    { areaArena: { unrelated: true } },
    { areaArena: { id: 0, phase: -1, rank: 0 } },
    { areaArena: { roleId: 440462810, phaseInfo: {} } },
    { areaArena: { phaseInfo: [{ phase: 0, weekRank: 0, score: 0 }] } },
    { success: false, areaArena: { id: 3 } },
    { areaArena: [] },
    { areaArena: {} },
    { success: false, areaArena: {} },
  ])
    assert.throws(() => checkArenaArea(v));
  assert.throws(
    () => checkArenaArea({ areaArena: null }),
    /Missing arena area evidence/,
  );
  assert.equal(
    parseBattleId(
      {
        battleData: {
          id: 9007199254740993n,
          rightTeam: { roleId: 4 },
          result: { isWin: false },
        },
      },
      4,
    ),
    "9007199254740993",
  );
  for (const data of [
    {},
    { battleId: 0 },
    { battleId: 3, battleData: { id: 4 } },
    { battleData: { id: 2, rightTeam: { roleId: 7 } } },
    { battleId: "1", targetId: 6 },
    { battleData: { id: 1, result: { accept: { roleId: 8 } } } },
    { battleId: 1, success: false },
  ])
    assert.throws(() => parseBattleId(data, 4));
});

test("parseArenaFreeCounters extracts area:arena:last across seconds, ms, Date and tolerates unrelated stats", () => {
  const sec = 1798430400;
  assert.deepEqual(
    parseArenaFreeCounters({
      role: {
        statistics: { "area:arena:last": 2, "other:float": 1.5 },
        statisticsTime: { "area:arena:last": sec },
      },
    }),
    { lastAt: sec * 1000, used: 2 },
  );
  assert.deepEqual(
    parseArenaFreeCounters({
      role: {
        statistics: { "area:arena:last": "1" },
        statisticsTime: { "area:arena:last": new Date(sec * 1000) },
      },
    }),
    { lastAt: sec * 1000, used: 1 },
  );
  for (const maps of [
    { statistics: {} },
    { statistics: { "area:arena:last": null }, stat: { "area:arena:last": 0 } },
    { statistics: { "area:arena:last": 1 }, stat: { "area:arena:last": 3 } },
  ])
    assert.equal(
      parseArenaFreeCounters({
        role: { ...maps, statisticsTime: { "area:arena:last": sec * 1000 } },
      }),
      null,
    );
  assert.equal(parseArenaFreeCounters({ role: {} }), null);
  assert.equal(
    parseArenaFreeCounters({
      role: { statistics: { "area:arena:last": 1 }, statisticsTime: {} },
    }),
    null,
  );
  assert.equal(
    parseArenaFreeCounters({
      role: {
        statistics: { "area:arena:last": -1 },
        statisticsTime: { "area:arena:last": sec },
      },
    }),
    null,
  );
});

test("activity sizes apply only to the matching resource and never to free or ordinary fishing", () => {
  const chest = (itemId: number, number: number) =>
    commands.item_openbox.payload.safeParse({ itemId, number }).success;
  for (const id of [2001, 2002, 2003, 2004, 2005]) {
    assert.equal(chest(id, 10), true);
    assert.equal(chest(id, 1), true);
    assert.equal(chest(id, 30), id < 2005);
    assert.equal(chest(id, 100), id === 2001);
    assert.equal(chest(id, 101), false);
    assert.equal(chest(id, 11), id >= 2002 && id <= 2004);
    assert.equal(chest(id, 29), id >= 2002 && id <= 2004);
  }
  for (const type of [1, 2]) {
    for (const lotteryNumber of [0,1,7,10,11,17,25,29,30,31,1.5]) {
      assert.equal(commands.artifact_lottery.payload.safeParse({
        type, newFree: true, lotteryNumber,
      }).success, Number.isInteger(lotteryNumber) && lotteryNumber>=1 &&
          lotteryNumber <= (type === 2 ? 30 : 10));
    }
  }
  for (const recruitType of [1, 3])
    assert.equal(commands.hero_recruit.payload.safeParse({
      recruitType, recruitNumber: 30, byClub: false,
    }).success, recruitType === 1);
});
