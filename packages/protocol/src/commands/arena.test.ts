import assert from "node:assert/strict";
import test from "node:test";
import { requestSchema } from "./registry.js";
import { checkArenaArea, parseArenaTargets } from "./battles.js";
import {
  parseArenaArea,
  parseArenaCandidates,
  parseArenaRanking,
  parseArenaStatistics,
  parseArenaTeam,
} from "./arena/players.js";
import { parseArenaRecords } from "./arena/records.js";

test("arena commands accept only rank types 0/1 and an optional boolean refresh", () => {
  const rank = (rankType: unknown) =>
    requestSchema.safeParse({
      command: "arena_getarearank",
      payload: { rankType },
    }).success;
  for (const value of [0, 1]) assert.ok(rank(value));
  for (const value of [-1, 2, 0.5, "0", false, true, undefined, null])
    assert.ok(!rank(value));
  const valid = (payload: unknown) =>
    requestSchema.safeParse({
      command: "arena_getareatarget",
      payload,
    }).success;
  for (const input of [{}, { refresh: true }, { refresh: false }])
    assert.ok(valid(input));
  for (const input of [{ refresh: 1 }, { refresh: "true" }, { count: 2 }])
    assert.ok(!valid(input));
});

test("arena phase order and role statistics preserve score zero, null and unranked", () => {
  assert.deepEqual(
    parseArenaArea({
      body: {
        areaArena: {
          rank: 1,
          score: 5,
          phaseInfo: {
            current: { createTime: "30", phase: 10, weekRank: "5", score: 0 },
            earlier: { createTime: 30, phase: 9, rank: 2, score: 600 },
            old: { createTime: 20, rank: 8 },
          },
        },
      },
    }),
    { rank: 5, score: 0 },
  );
  assert.deepEqual(parseArenaArea({ areaArena: { rank: 0 } }), {
    rank: null,
    score: null,
  });
  assert.deepEqual(parseArenaArea({}), { rank: null, score: null });
  assert.deepEqual(parseArenaArea({ areaArena: null }), {
    rank: null,
    score: null,
  });
  assert.deepEqual(parseArenaArea({ areaArena: {} }), {
    rank: null,
    score: null,
  });
  assert.deepEqual(
    parseArenaArea({
      areaArena: {
        score: { week: 1200 },
        phaseInfo: [{ createTime: 30n, phase: 1, weekRank: 4, score: 1200n }],
      },
    }),
    { rank: 4, score: 1200 },
  );
  assert.deepEqual(
    parseArenaStatistics({
      role: { statistics: { "arena:rank": 10, "arena:score": "0" } },
    }),
    { rank: 10, score: 0 },
  );
  assert.throws(() =>
    parseArenaArea({ areaArena: { phaseInfo: Array(101).fill({}) } }),
  );
});

test("arena list projections are ordered, bounded, unique and lossless for display", () => {
  const player = {
    roleId: 9007199254740993n,
    roleName: "  甲 ",
    power: 9007199254740995n,
    point: 0,
    rank: 2,
    serverId: 51,
    headImg: "https://cdn.example.org/a",
    teamInfo: {
      team: { 0: { heroId: 107 }, 1: { heroId: 116 }, 2: { heroId: 118 } },
    },
    privatePayload: "discard",
  };
  const data = {
    rankType: 0,
    rankList: [player, { id: "5", rank: 1, power: 0 }],
    myInfo: { roleId: 5, rank: 1, score: 0 },
  };
  const ranking = parseArenaRanking(data, 0);
  assert.deepEqual(ranking.self, { roleId: "5", rank: 1, score: 0 });
  const floatRank = parseArenaRanking(
    {
      rankType: 0,
      rankList: [{ roleId: 5, rank: 1, score: 1520.9999823, power: 1000 }],
      myInfo: { roleId: 5, rank: 1, score: "1520.9999823" },
    },
    0,
  );
  assert.equal(floatRank.list[0]?.score, 1520);
  assert.equal(floatRank.self.score, 1520);
  assert.equal(ranking.list[0]?.power, "0");
  assert.deepEqual(ranking.list[1], {
    roleId: "9007199254740993",
    name: "甲",
    power: "9007199254740995",
    serverId: "51",
    rank: 2,
    score: 0,
    lineupType: "吕赵",
    heroIds: [107, 116, 118],
    headImg: "https://cdn.example.org/a",
  });
  assert.deepEqual(parseArenaRanking({}, 0), {
    list: [],
    self: { roleId: null, rank: null, score: null },
  });
  const liveMyRank = parseArenaRanking(
    {
      list: [{ roleId: 331127910, rank: 1, score: 1644.32, power: 1000 }],
      myRank: { roleId: 337016382, rank: 16, score: 1281.32, power: 500 },
      total: 200,
    },
    0,
  );
  assert.deepEqual(liveMyRank.self, {
    roleId: "337016382",
    rank: 16,
    score: 1281,
  });
  assert.throws(() => parseArenaRanking(data, 1));
  assert.throws(() => parseArenaRanking({ list: [player, player] }, 0));
  assert.throws(() => parseArenaTargets({ target: player }));
  assert.deepEqual(parseArenaCandidates({ target: player }), [ranking.list[1]]);
  assert.equal(
    parseArenaCandidates({ targets: [{ roleId: 5, heroIds: [103] }] })[0]
      ?.lineupType,
    "关羽",
  );
  assert.equal(
    parseArenaCandidates({
      list: [{ roleId: 1, lineup: "A", lineupType: "B" }],
    })[0]?.lineupType,
    null,
  );
  assert.throws(() => parseArenaCandidates({ targets: {}, list: [] }));
  assert.throws(() => parseArenaCandidates({ roleList: [{ id: "09" }] }));
  assert.throws(() =>
    parseArenaCandidates({ target: { roleId: 3, targetId: 4 } }),
  );
});

test("arena team details keep the expected identity and only project allowed fields", () => {
  const team = {
    roleBattleTeam: {
      roleId: 12,
      role: { id: 12, headImg: "https://img.example.org/a" },
      battleTeam: { 0: { heroId: 107 }, 1: { heroId: 108 } },
    },
  };
  assert.deepEqual(parseArenaTeam(team, "12"), {
    name: null,
    heroIds: [107, 108],
    lineupType: "吕布华佗",
    headImg: "https://img.example.org/a",
  });
  assert.throws(() => parseArenaTeam(team, "11"));
  assert.throws(() => parseArenaTeam({ ...team, targetId: 11 }, "12"));
  assert.throws(() => parseArenaTeam({ ...team, teamInfo: {} }, "12"));
});

const stamp = 1798106400;
test("attack/defense records select the opponent by identity, infer direction and sign only unsigned loss scores", () => {
  const self = { roleId: 7, name: "己方", heroList: [{ heroId: 103 }] };
  const rival = {
    roleId: 9,
    name: "对方",
    heroes: [{ heroId: 107 }, { heroId: 116 }, { heroId: 118 }],
  };
  const rows = parseArenaRecords(
    {
      records: {
        first: {
          id: 9007199254740997n,
          created: stamp,
          isAttack: false,
          isWin: false,
          score: 8,
          oppositeId: 9,
          result: JSON.stringify({ sponsor: rival, accept: self }),
        },
        second: {
          recordId: "two",
          createTime: stamp * 1000,
          isAttack: true,
          isWin: true,
          score: "8",
          result: { attacker: self, defender: rival },
        },
        third: {
          id: 3,
          created: stamp,
          oppositeId: 9,
          score: 0,
          result: { attacker: rival, defender: self, isWin: true },
        },
        fourth: {
          id: 4,
          created: stamp,
          oppositeName: "甲",
          scoreDelta: 0,
          score: 11,
          isWin: false,
        },
        fifth: {
          id: 5,
          created: stamp,
          oppositeName: "乙",
          scoreChange: "-4",
          isWin: false,
        },
        sixth: {
          id: 6,
          created: stamp,
          oppositeId: 9,
          result: { sponsor: self },
        },
      },
    },
    "7",
  );
  assert.equal(rows[0]?.id, "9007199254740997");
  assert.deepEqual(
    rows.map((r) => r.scoreDelta),
    [-8, 8, 0, 0, -4, null],
  );
  assert.deepEqual(
    rows.map((r) => r.direction),
    ["defense", "attack", "defense", "unknown", "unknown", "attack"],
  );
  assert.equal(rows[2]?.isWin, false);
  for (const row of rows.slice(0, 3)) {
    assert.equal(row.foughtAt, new Date(stamp * 1000).toISOString());
    assert.equal(row.opponentRoleId, "9");
    assert.equal(row.opponentName, "对方");
    assert.equal(row.detectedLineupType, "吕赵");
  }
  assert.equal(rows[5]?.detectedLineupType, null);
  assert.ok(!JSON.stringify(rows).includes("己方"));
});

test("arena records neither guess ambiguous teams nor invent timestamps or changing fallback IDs", () => {
  const row = {
    created: stamp,
    oppositeName: "乙",
    isWin: false,
    result: {
      sponsor: { roleId: 12, lineupType: "A" },
      accept: { roleId: 13, lineupType: "B" },
    },
  };
  const read = () => parseArenaRecords({ recordList: [row] }, null)[0]!;
  assert.equal(read().detectedLineupType, null);
  assert.equal(read().direction, "unknown");
  assert.equal(read().id, read().id);
  assert.equal(read().scoreDelta, null);
  for (const data of [
    { list: [{ ...row, created: undefined }] },
    { list: [{ ...row, oppositeId: 7 }] },
    { list: [{ ...row, oppositeId: 9, targetId: 10 }] },
    { list: [{ ...row, result: "x".repeat(262145) }] },
    { list: [{ ...row, scoreDelta: 1.2 }] },
    { list: Array(1001).fill(row) },
    { records: [], list: [] },
    { privateData: [] },
  ])
    assert.throws(() => parseArenaRecords(data, "7"));
});

test("an unbound roleId on the envelope cannot override the direction or introduce another owner's nested team", () => {
  const result = {
    sponsor: { roleId: 7, name: "自己", heroIds: [103] },
    accept: { roleId: 9, name: "对手", heroIds: [107, 116] },
  };
  const attack = { roleId: 7, isAttack: true, created: stamp, result };
  const defense = { ...attack, roleId: 9, isAttack: false };
  const rows = parseArenaRecords({ battleRecords: [attack, defense] }, null);
  assert.deepEqual(
    rows.map((v) => [v.opponentRoleId, v.detectedLineupType]),
    [
      ["9", "吕布"],
      ["7", "关羽"],
    ],
  );
  assert.throws(() =>
    parseArenaRecords(
      {
        list: [
          {
            ...attack,
            oppositeId: 9,
            result: {
              accept: { roleId: 9, teamInfo: { roleId: 7, heroes: [103] } },
            },
          },
        ],
      },
      "7",
    ),
  );
  assert.throws(() =>
    parseArenaCandidates({
      list: [{ id: 2, teamInfo: { roleId: 3, team: [103] } }],
    }),
  );
  assert.deepEqual(parseArenaCandidates({ list: null }), []);
  assert.deepEqual(parseArenaCandidates({ targets: null }), []);
  assert.deepEqual(parseArenaCandidates({ target: null }), []);
  assert.deepEqual(parseArenaCandidates({ body: null }), []);
  assert.deepEqual(parseArenaCandidates({}), []);
  assert.deepEqual(parseArenaCandidates(null), []);
  assert.equal(
    parseArenaCandidates({ targets: null, list: [{ roleId: 5 }] })[0]?.roleId,
    "5",
  );
  assert.throws(() => parseArenaCandidates({ success: false, list: null }));
});

test("new weekly arena phase tolerates only deleted older map entries alongside a verified current partition", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-29T08:00:06+08:00"),
  });
  const current = {
    phase: "261228",
    areaId: 37,
    groupId: 89,
    weekRank: 0,
    score: 1000.3201743129,
    createTime: 1798502406,
  };
  const response = (phaseInfo: unknown) => ({ areaArena: { phaseInfo } });
  const mixed = response({
    "260629": null,
    "261221": {
      phase: "261221",
      areaId: 30,
      weekRank: 5,
      score: 1600,
      createTime: 1798000000,
    },
    "261228": current,
  });
  assert.deepEqual(parseArenaArea(mixed), { rank: null, score: 1000 });
  checkArenaArea(mixed);
  for (const value of [
    { "260629": null },
    { "261221": { phase: "261221", areaId: 5 }, "261228": null },
    { "260629": null, "261228": { ...current, phase: "261221" } },
    { "260629": null, "261228": { ...current, areaId: 0, groupId: 0 } },
    { "260629": null, "261221": { phase: "261221", areaId: 1 } },
    { "270104": null, "261228": current },
    { "260630": null, "261228": current },
    { "260231": null, "261228": current },
    { "260629": null, "261228": { ...current, success: false } },
    { "260629": 0, "261228": current },
    { "260629": false, "261228": current },
    { bad: null, "261228": current },
    [null, current],
    Array(101).fill(current),
  ])
    assert.throws(() => checkArenaArea(response(value)));
  assert.throws(() => checkArenaArea({ success: false, ...mixed }));
  assert.throws(() =>
    checkArenaArea({ areaArena: { ...mixed.areaArena, success: false } }),
  );
  assert.throws(() => checkArenaArea({ body: { success: false, ...mixed } }));
});

test("the Shanghai week boundary changes which dated tombstones can be ignored", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2027-01-03T23:59:59+08:00"),
  });
  const area = {
    areaArena: {
      phaseInfo: {
        "261228": null,
        "270104": { phase: "270104", areaId: 1, groupId: 2, weekRank: 0 },
      },
    },
  };
  assert.throws(() => checkArenaArea(area));
  t.mock.timers.tick(1000);
  checkArenaArea(area);
});
