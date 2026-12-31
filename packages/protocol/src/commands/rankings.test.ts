import assert from "node:assert/strict";
import test from "node:test";
import { requestSchema } from "./registry.js";
import {
  parseHeroCultivation,
  parseOpponent,
  parseOpponentProfile,
  parseClubRanking,
  parsePlayerRanking,
  parseTowerRanking,
  parseClubRoster,
} from "./rankings.js";
import { parseDuel } from "./reports.js";

test("B4 command payloads admit only fixed boards and five nonoverlapping groups", () => {
  const command = "legionwar_getgoldmonthwarrank";
  for (let i = 1; i <= 5; i++)
    assert.ok(
      requestSchema.safeParse({
        command,
        payload: { startRank: i * 100 - 99, endRank: i * 100 },
      }).success,
    );
  for (const payload of [
    { startRank: 1, endRank: 500 },
    { startRank: 101, endRank: 100 },
    { startRank: 0, endRank: 100 },
    { startRank: 501, endRank: 600 },
  ])
    assert.ok(!requestSchema.safeParse({ command, payload }).success);
  for (const [cmd, payload] of [
    ["arena_getarearank", { rankType: 2 }],
    ["legion_getarearank", { legionId: 7 }],
    ["evotower_getlegionjoinmembers", { roleId: 7 }],
    ["fight_startpvp", { targetId: 1, count: 2 }],
  ])
    assert.ok(!requestSchema.safeParse({ command: cmd, payload }).success);
});

test("B4 player identity, ties, unknown ranks, zero scores and exact power", () => {
  const list = [
    { roleId: 10, rank: 0 },
    {
      roleId: 12n,
      rank: 3,
      score: 0,
      power: 9007199254740993n,
      red: 0,
      private: "omit",
    },
    { roleId: "14", rank: 3, red: "22" },
    { roleId: 15, rank: 1, red: "bad" },
  ];
  const players = parsePlayerRanking(
    { list: { 1: list[0], 2: list[1], 3: list[2], 4: list[3] } },
    "peak",
  );
  assert.deepEqual(
    players.map((p) => p.rank),
    [1, 3, 3, null],
  );
  assert.deepEqual(players[1], {
    playerId: "12",
    serverId: null,
    name: null,
    avatarUrl: null,
    power: "9007199254740993",
    score: 0,
    redQuench: 0,
    rank: 3,
  });
  assert.deepEqual(players.map((p) => p.redQuench), [null, 0, 22, null]);
  assert.equal(
    parsePlayerRanking({ list: [{ roleId: 9, rank: 1, score: 1850.99991 }] }, "peak")[0]?.score,
    1850,
  );
  for (const data of [
    { rankType: 2, list },
    { list: [{ id: 10 }] },
    { list: [list[0], list[0]] },
    { list: [{ roleId: Number.MAX_SAFE_INTEGER + 1 }] },
    { list: Array(1001).fill(list[0]) },
    { list: [{ roleId: 7, power: "1e9" }] },
  ])
    assert.throws(() => parsePlayerRanking(data, "peak"));
});
test("B4 gold and club containers are distinct and group echoes cannot redirect ranks", () => {
  const range = { startRank: 101, endRank: 200 };
  const legionList = [{ legionId: 8, score: 0, rank: 101, redQuench: "19" }];
  assert.equal(parseClubRanking({ legionList }, range)[0]?.clubId, "8");
  assert.equal(parseClubRanking({ legionList }, range)[0]?.redQuench, 19);
  assert.throws(() => parseClubRanking({ legionList }));
  for (const data of [
    { list: legionList },
    { legionList, startRank: 1 },
    { legionList: [{ id: 9, legionId: 8 }] },
    { legionList: [{ id: 9, rank: 201 }] },
    { legionList: [{ id: 9, rank: 1 }] },
    { legionList: Array(101).fill(legionList[0]) },
  ])
    assert.throws(() => parseClubRanking(data, range));
  assert.equal(parseClubRanking({ list: [{ id: 7 }] })[0]?.rank, null);
  assert.equal(
    parseClubRanking({ list: [{ id: 7, redQuench: 0 }] })[0]?.redQuench,
    0,
  );
});
test("B4 tower scores join by current member ID, preserving zero and unknown separately", () => {
  const group = parseClubRoster({
    info: {
      id: 6,
      members: {
        10: { name: "甲" },
        11: { roleId: 11, custom: { power: 9007199254740993n } },
        12: { power: 9007199254740992n },
        13: { power: 0 },
      },
    },
  });
  const board = parseTowerRanking(group, {
    legionId: "6",
    memberScores: { 13: 0, 11: 42, 12: 42, 15: 999 },
  });
  assert.deepEqual(
    board.items.map((m) => m.playerId),
    ["11", "12", "13", "10"],
  );
  assert.deepEqual(
    board.items.map((m) => m.progress?.towerId),
    [42, 42, 0, undefined],
  );
  assert.deepEqual(board.items[2]?.progress, {
    towerId: 0,
    chapter: 1,
    floor: 1,
  });
  assert.equal(board.unmatchedCount, 1);
  assert.deepEqual(
    parseClubRoster({ legionData: { id: 6, members: [{ roleId: 8 }] } })
      .items[0]?.playerId,
    "8",
  );
  const emptyBoard = parseTowerRanking(group, {});
  assert.equal(emptyBoard.unmatchedCount, 0);
  assert.ok(emptyBoard.items.every((item) => item.progress === null));
  for (const raw of [
    { extra: 1 },
    { memberScores: [] },
    { memberScores: { 10: -1 } },
    { memberScores: {}, legionId: 9 },
    { memberScores: { "01": 5 } },
  ])
    assert.throws(() => parseTowerRanking(group, raw));
  for (const members of [
    { 10: { roleId: 11 } },
    [{ roleId: 10 }, { id: 10 }],
    [{}],
    Array(501).fill({ id: 1 }),
  ])
    assert.throws(() => parseClubRoster({ info: { id: 6, members } }));
});
test("B4 duel summary drops private data and rejects inconsistent participants or outcome", () => {
  const at = "2026-12-15T00:00:00.000Z";
  const battleData = {
    leftTeam: { name: "甲", roleId: 1, power: 9007199254740993n },
    rightTeam: { name: "乙", roleId: 2, power: 0 },
    result: {
      isWin: false,
      round: 2,
      sponsor: { teamInfo: [{ hp: 0 }, { hp: 1n }] },
      accept: { teamInfo: [{ hp: "0" }, {}] },
      private: "omit",
    },
  };
  const row = parseDuel({ battleData }, "1", 2, at);
  assert.equal(row.result, "loss");
  assert.equal(row.powerOpponent, "0");
  assert.equal(row.powerSelf, "9007199254740993");
  assert.equal(row.duel.selfDefeated, 1);
  assert.equal(row.duel.opponentDefeated, null);
  assert.equal(row.duel.targetVerified, true);
  assert.equal(row.duel.selfVerified, true);
  assert.ok(!JSON.stringify(row).includes("omit"));
  const flat = parseDuel(
    {
      result: JSON.stringify({ accept: { roleId: 2 }, isWin: true }),
      created: 1736013600,
    },
    "1",
    2,
    at,
  );
  assert.equal(flat.duel.timeSource, "game");
  assert.equal(flat.result, "win");
  const sparse = parseDuel(
    { battleData: { result: { accept: { name: "乙" } } } },
    "1",
    2,
    at,
  );
  assert.equal(sparse.result, null);
  assert.equal(sparse.duel.targetVerified, false);
  assert.equal(sparse.duel.selfVerified, false);

  // Go/BON omitempty omits isWin: false on defeat; infer definitively from teamInfo / curHP / round
  const omittedLoss = parseDuel(
    {
      battleData: {
        leftTeam: { roleId: 1, name: "甲" },
        rightTeam: { roleId: 2, name: "乙" },
        result: {
          round: 8,
          sponsor: { ext: { curHP: 0 }, teamInfo: { 0: { hp: 0 }, 1: { hp: 0 } } },
          accept: { ext: { curHP: 5000 }, teamInfo: { 0: { hp: 5000 }, 1: { hp: 0 } } },
        },
      },
    },
    "1",
    2,
    at,
  );
  assert.equal(omittedLoss.result, "loss");
  assert.equal(omittedLoss.duel.selfDefeated, 2);
  assert.equal(omittedLoss.duel.opponentDefeated, 1);

  const omittedWin = parseDuel(
    {
      battleData: {
        leftTeam: { roleId: 1, name: "甲" },
        rightTeam: { roleId: 2, name: "乙" },
        result: {
          round: 6,
          sponsor: { ext: { curHP: 12000 } },
          accept: { ext: { curHP: 0 } },
        },
      },
    },
    "1",
    2,
    at,
  );
  assert.equal(omittedWin.result, "win");

  const timeoutLoss = parseDuel(
    {
      battleData: {
        leftTeam: { roleId: 1, name: "甲" },
        rightTeam: { roleId: 2, name: "乙" },
        result: {
          round: 15,
          sponsor: { teamInfo: [{ hp: 100 }] },
          accept: { teamInfo: [{ hp: 200 }] },
        },
      },
    },
    "1",
    2,
    at,
  );
  assert.equal(timeoutLoss.result, "loss");

  const fromBattleResult = parseDuel(
    {
      battleData: {
        leftTeam: {
          roleId: 1,
          name: "甲",
          headImg: "https://thirdwx.qlogo.cn/mmopen/sample/132",
        },
        rightTeam: {
          roleId: 2,
          name: "乙",
          headImg: "omit-me",
        },
      },
      battleResult: {
        isWin: 1,
        round: 4,
        accept: {
          headImg:
            "https%3A%2F%2Fmars-face.hortorgames.com%2Fxxz-xyzw-head-img%2Frelease%2F2%2F1.jpg",
        },
      },
    },
    "1",
    2,
    at,
  );
  assert.equal(fromBattleResult.result, "win");
  assert.equal(fromBattleResult.rounds, 4);
  assert.equal(
    fromBattleResult.duel.selfAvatarUrl,
    "https://thirdwx.qlogo.cn/mmopen/sample/132",
  );
  assert.equal(
    fromBattleResult.duel.opponentAvatarUrl,
    "https://mars-face.hortorgames.com/xxz-xyzw-head-img/release/2/1.jpg",
  );
  for (const bad of [
    { battleData, isWin: true },
    { battleData, oppositeId: 3 },
    { battleData: { ...battleData, result: { accept: { roleId: 3 } } } },
    { battleData: { result: {} } },
    { list: [battleData, battleData] },
  ])
    assert.throws(() => parseDuel(bad, "1", 2, at));
  assert.throws(() => parseDuel({ battleData }, "3", 2, at));
});

test("B4 opponent lookup checks all available owner IDs and distinguishes legacy replies", () => {
  const battleTeam = { 0: { heroId: 117, power: 9007199254740993n } };
  const roleBattleTeam = { roleId: "21", battleTeam };
  const good = parseOpponent({ roleBattleTeam, targetId: 21n }, 21);
  assert.equal(good.verified, true);
  assert.equal(good.heroes[0]?.power, "9007199254740993");
  assert.equal(
    parseOpponent({ teamInfo: { team: battleTeam } }, 21).verified,
    false,
  );
  for (const raw of [
    { roleBattleTeam, roleId: 22 },
    { roleBattleTeam, teamInfo: { team: battleTeam } },
    { teamInfo: { team: battleTeam, role: { id: 22 } } },
    {
      roleBattleTeam: {
        battleTeam: { 0: { heroId: 117 }, 1: { heroId: 117 } },
      },
    },
  ])
    assert.throws(() => parseOpponent(raw, 21));
});

test("opponent hero cultivation parses active quench face, red quench palette, and four saints stars/levels", () => {
  const heroPrimary = parseHeroCultivation(
    {
      star: 30,
      equipment: {
        1: {
          curQuenchId: 0,
          quenches: { 1: { colorId: 6 }, 2: { colorId: 5 }, 3: { colorId: 6 } },
          quenches2: { 1: { colorId: 1 } },
        },
        2: {
          curQuenchId: 1,
          quenches: { 1: { colorId: 1 } },
          quenches2: [{ colorId: 6 }, { colorId: 4 }],
        },
      },
      hB: { active: true, order: 12 },
    },
    { detailMode: true },
  );
  assert.deepEqual(heroPrimary, {
    star: 30,
    redQuench: 3,
    quenchHoles: 5,
    holyBeastActive: true,
    holyBeastLevel: 12,
    holyBeastStars: 2,
  });

  const zeroOrderActive = parseHeroCultivation(
    { hB: { active: true, order: 0 } },
    { detailMode: true },
  );
  assert.equal(zeroOrderActive.holyBeastActive, true);
  assert.equal(zeroOrderActive.holyBeastLevel, 0);
  assert.equal(zeroOrderActive.holyBeastStars, 1);

  const highOrder = parseHeroCultivation(
    { hB: { active: true, order: 25 } },
    { detailMode: true },
  );
  assert.equal(highOrder.holyBeastStars, 3);

  const inactive = parseHeroCultivation({}, { detailMode: true });
  assert.deepEqual(inactive, {
    holyBeastActive: false,
    holyBeastLevel: 0,
    holyBeastStars: 0,
  });

  // Minimal non-detail payload never fabricates cultivation metrics
  assert.deepEqual(parseHeroCultivation({}, { detailMode: false }), {});

  // 7-threshold palette when no level 5 exists and >= 7 appears
  const sevenPalette = parseHeroCultivation(
    {
      equipment: {
        1: { quenches: [{ colorId: 6 }, { colorId: 7 }, { colorId: 7 }] },
      },
    },
    { detailMode: false },
  );
  assert.equal(sevenPalette.redQuench, 2);
  assert.equal(sevenPalette.quenchHoles, 3);
});

test("parseOpponentProfile validates roleId identity and extracts profile plus hero details", () => {
  const parsed = parseOpponentProfile(
    {
      roleId: 21,
      roleInfo: {
        roleId: "21",
        name: "南风",
        power: 9007199254741003n,
        serverName: "503服",
        headImg: "https://example.com/a.png",
        red: 19,
        heroes: {
          101: {
            heroId: 101,
            level: 4000,
            star: 30,
            equipment: {
              1: { quenches: { 1: { colorId: 6 }, 2: { colorId: 6 } } },
            },
            hB: { active: true, order: 21 },
          },
          102: {
            heroId: 102,
            level: 4000,
            equipment: { 1: { quenches: { 1: { colorId: 5 } } } },
          },
        },
      },
      legionInfo: { name: "青岚" },
    },
    21,
  );
  assert.equal(parsed.name, "南风");
  assert.equal(parsed.server, "503服");
  assert.equal(parsed.power, "9007199254741003");
  assert.equal(parsed.clubName, "青岚");
  assert.equal(parsed.fallbackRedQuench, 19);
  assert.deepEqual(parsed.heroesById.get(101), {
    heroId: 101,
    level: 4000,
    star: 30,
    redQuench: 2,
    quenchHoles: 2,
    holyBeastActive: true,
    holyBeastLevel: 21,
    holyBeastStars: 3,
  });
  assert.deepEqual(parsed.heroesById.get(102), {
    heroId: 102,
    level: 4000,
    redQuench: 0,
    quenchHoles: 1,
    holyBeastActive: false,
    holyBeastLevel: 0,
    holyBeastStars: 0,
  });

  // Identity mismatch or missing roleId rejected
  assert.throws(() =>
    parseOpponentProfile({ roleId: 99, roleInfo: { roleId: 99, name: "错位" } }, 21),
  );
  assert.throws(() =>
    parseOpponentProfile({ roleInfo: { name: "无身份" } }, 21),
  );

  // battleTeamSlot maps 0..4 to 1..5 while ignoring -1, and extracts fish artifact + pearl skill/slots
  const slotted = parseOpponentProfile(
    {
      roleInfo: {
        roleId: 21,
        pearlMap: {
          11: {
            artifactId: 1304005,
            skillId: 1033007,
            slotMap: {
              2: { colorId: 5 },
              1: { colorId: 6 },
              3: { colorId: 4 },
            },
          },
          12: {
            artifactId: 1204001,
            slotMap: { 1: 6, 2: 6 },
          },
        },
        heroes: {
          101: {
            heroId: 101,
            battleTeamSlot: 0,
            artifactId: 1304005,
            pearlId: 11,
          },
          102: {
            heroId: 102,
            battleTeamSlot: 4,
            artifactId: 1204001,
            appendSkill: [
              { skillId: 11015, active: true },
              { skillId: 1033010, active: true },
            ],
          },
          103: {
            heroId: 103,
            battleTeamSlot: -1,
            artifactId: 0,
            pearlId: 0,
            appendSkill: [{ skillId: 11015 }],
          },
        },
      },
    },
    21,
  );
  assert.equal(slotted.heroesById.get(101)?.slot, 1);
  assert.equal(slotted.heroesById.get(101)?.artifactId, 1304005);
  assert.equal(slotted.heroesById.get(101)?.pearlId, 11);
  assert.equal(slotted.heroesById.get(101)?.pearlSkillId, 1033007);
  assert.deepEqual(slotted.heroesById.get(101)?.pearlSlotColors, [6, 5, 4]);
  assert.equal(slotted.heroesById.get(102)?.slot, 5);
  assert.equal(slotted.heroesById.get(102)?.artifactId, 1204001);
  assert.equal(slotted.heroesById.get(102)?.pearlId, 12);
  assert.equal(slotted.heroesById.get(102)?.pearlSkillId, 1033010);
  assert.deepEqual(slotted.heroesById.get(102)?.pearlSlotColors, [6, 6]);
  assert.equal(slotted.heroesById.get(103)?.slot, undefined);
  assert.equal(slotted.heroesById.get(103)?.artifactId, undefined);
  assert.equal(slotted.heroesById.get(103)?.pearlId, undefined);
  assert.equal(slotted.heroesById.get(103)?.pearlSkillId, undefined);

  // Zero pearlId inside pearlMap values must not hide map key, explicit hero pearlId=0 must not steal via artifactId,
  // duplicate artifactIds must not cross-contaminate, explicit skillId=0 must stay empty, inactive appendSkill & attrId=0 slots are ignored
  const isolated = parseOpponentProfile(
    {
      roleInfo: {
        roleId: 22,
        pearlMap: {
          1: {
            pearlId: 0,
            artifactId: 13045,
            skillId: 1033018,
            slotMap: {
              1: { attrId: 52, colorId: 6 },
              2: { attrId: 0, colorId: 5 },
            },
          },
          2: {
            pearlId: 0,
            artifactId: 13045,
            skillId: 1033014,
            slotMap: { 1: { attrId: 52, colorId: 4 } },
          },
          3: {
            pearlId: 0,
            artifactId: 11215,
            skillId: 0,
            slotMap: { 1: { attrId: 52, colorId: 6 } },
          },
        },
        heroes: {
          101: {
            heroId: 101,
            battleTeamSlot: 0,
            artifactId: 13045,
            pearlId: 1,
          },
          102: {
            heroId: 102,
            battleTeamSlot: 1,
            artifactId: 13045,
            pearlId: 0,
          },
          103: {
            heroId: 103,
            battleTeamSlot: 2,
            artifactId: 13045,
          },
          104: {
            heroId: 104,
            battleTeamSlot: 3,
            artifactId: 11215,
            pearlId: 3,
            appendSkill: [{ skillId: 1033014, active: true }],
          },
          105: {
            heroId: 105,
            battleTeamSlot: 4,
            artifactId: 11065,
            pearlId: 0,
            appendSkill: [{ skillId: 1033014, active: false }],
          },
        },
      },
    },
    22,
  );
  assert.equal(isolated.heroesById.get(101)?.pearlId, 1);
  assert.equal(isolated.heroesById.get(101)?.pearlSkillId, 1033018);
  assert.deepEqual(isolated.heroesById.get(101)?.pearlSlotColors, [6]);
  assert.equal(isolated.heroesById.get(102)?.pearlId, undefined);
  assert.equal(isolated.heroesById.get(102)?.pearlSkillId, undefined);
  assert.equal(isolated.heroesById.get(103)?.pearlId, undefined);
  assert.equal(isolated.heroesById.get(103)?.pearlSkillId, undefined);
  assert.equal(isolated.heroesById.get(104)?.pearlId, 3);
  assert.equal(isolated.heroesById.get(104)?.pearlSkillId, undefined);
  assert.deepEqual(isolated.heroesById.get(104)?.pearlSlotColors, [6]);
  assert.equal(isolated.heroesById.get(105)?.pearlId, undefined);
  assert.equal(isolated.heroesById.get(105)?.pearlSkillId, undefined);

  // Skin extraction across parseOpponent, parseOpponentProfile, and parseDuel
  const oppWithSkins = parseOpponent(
    {
      roleBattleTeam: {
        roleId: "21",
        battleTeam: {
          0: { heroId: 101, skin: 10102 },
          1: { heroId: 107, skin: -1 },
          2: { heroId: 113, skin: 113 },
        },
      },
      targetId: 21,
    },
    21,
  );
  assert.equal(oppWithSkins.heroes[0]?.skinId, 10102);
  assert.equal(oppWithSkins.heroes[1]?.skinId, undefined);
  assert.equal(oppWithSkins.heroes[2]?.skinId, undefined);

  const profileWithSkins = parseOpponentProfile(
    {
      roleInfo: {
        roleId: 21,
        heroes: {
          101: { heroId: 101, useSkin: 10109, skin: {} },
          107: { heroId: 107, useSkin: 0, skin: {} },
        },
      },
    },
    21,
  );
  assert.equal(profileWithSkins.heroesById.get(101)?.skinId, 10109);
  assert.equal(profileWithSkins.heroesById.get(107)?.skinId, undefined);

  const duelWithTeams = parseDuel(
    {
      battleData: {
        leftTeam: {
          roleId: 1,
          name: "甲",
          team: {
            0: { id: 110, index: 0, level: 6000, star: 30, skin: 11001 },
            1: { id: 106, index: 1, level: 6000, star: 30, skin: -1 },
          },
        },
        rightTeam: {
          roleId: 2,
          name: "乙",
          team: {
            0: { id: 107, index: 0, level: 6000, star: 30, skin: 10701 },
          },
        },
        result: { isWin: true, round: 5 },
      },
    },
    "1",
    2,
    "2026-12-31T00:00:00.000Z",
  );
  assert.deepEqual(duelWithTeams.duel.selfHeroes, [
    { slot: 1, heroId: 110, level: 6000, star: 30, skinId: 11001 },
    { slot: 2, heroId: 106, level: 6000, star: 30 },
  ]);
  assert.deepEqual(duelWithTeams.duel.opponentHeroes, [
    { slot: 1, heroId: 107, level: 6000, star: 30, skinId: 10701 },
  ]);
});
