import test from "node:test";
import assert from "node:assert/strict";
import { parseBattlefield } from "./battlefield.js";
import {
  parseSalt,
  parseSaltPair,
  parsePeachPair,
  parsePeach,
  parseClubAnnouncement,
} from "./reports.js";
import { requestSchema } from "./registry.js";

test("B3 club announcement is bounded, tied to the requested club and strips private fields", () => {
  const command = "legion_getinfobyid";
  assert.ok(
    requestSchema.safeParse({ command, payload: { legionId: "10" } }).success,
  );
  for (const payload of [
    { legionId: "0" },
    { legionId: "1", extra: 1 },
    { legionId: "1".repeat(33) },
  ])
    assert.ok(!requestSchema.safeParse({ command, payload }).success);
  const legionData = {
    id: 10n,
    name: "测试",
    announcement: " 龍盟 ",
    private: "absent",
  };
  for (const raw of [{ legionData }, { info: { legionData } }])
    assert.deepEqual(parseClubAnnouncement(raw, "10"), {
      name: "测试",
      announcement: "龍盟",
    });
  for (const raw of [
    { legionData: { ...legionData, id: 11 } },
    { legionData: { ...legionData, legionId: 11 } },
    { legionData: { announcement: "X" } },
    { legionData: { ...legionData, announcement: "x".repeat(2001) } },
    { legionData, info: { legionData } },
  ])
    assert.throws(() => parseClubAnnouncement(raw, "10"));
});
test("B3 club announcements distinguish verified empty text from missing data", () => {
  for (const announcement of ["", " \t\n ", null, undefined]) {
    const legionData = {
      id: 10,
      ...(announcement !== undefined && { announcement }),
    };
    const expected = typeof announcement === "string" ? "" : null;
    for (const raw of [{ legionData }, { info: { legionData } }])
      assert.equal(parseClubAnnouncement(raw, "10").announcement, expected);
  }
});
test("B3 battlefield points partition all owned buildings exactly once", () => {
  const buildingData = Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 99].map((type, i) => [
      i,
      { type, id: `${i}_0`, point: i + 1, belongsLegionId: 7 },
    ]),
  );
  const input = {
    battlefield: {
      legions: {
        7: {
          id: 7,
          name: "测试",
          killCnt: 0,
          blessingScore: 10,
          announcement: "曦盟",
        },
      },
      roles: {},
      buildingData: {
        ...buildingData,
        n: { id: "8_0", point: 999, type: 6, belongsLegionId: 0 },
      },
    },
  };
  const top = parseBattlefield(input).clubs[0]!;
  assert.deepEqual(top.scoreParts, {
    blessing: 10,
    smallPoint: 3,
    silverJar: 3,
    headquarters: 4,
    goldJar: 5,
    core: 6,
    other: 7,
  });
  assert.equal(top.score, 38);
  assert.equal(top.announcement, "曦盟");
  input.battlefield.buildingData.n.belongsLegionId = 11;
  assert.throws(() => parseBattlefield(input));
});
test("B3 salt incomplete counters stay unknown, duplicate members and missing required kills rejected", () => {
  const own = parseSalt({
    roleDetailsList: [
      { roleId: 1, winCnt: 0, loseCnt: 0 },
      { roleId: "2", winCnt: 2, buildingCnt: 1 },
    ],
  });
  assert.equal(own.deaths, undefined);
  assert.equal(own.buildings, undefined);
  assert.equal(own.members[1]!.deaths, 0);
  assert.throws(() => parseSalt({ roleDetailsList: [{ roleId: 1 }] }));
  assert.throws(() =>
    parseSalt({
      roleDetailsList: [
        { roleId: 1, winCnt: 1 },
        { roleId: "1", winCnt: 3 },
      ],
    }),
  );
  const row = (roleId: number) => ({ roleInfo: { roleId }, killCnt: 0 });
  const pair = parseSaltPair(
    { recordsMap: { 7: [row(1), row(2)], 8: [row(3)] } },
    own,
  );
  assert.equal(pair?.ownId, "7");
  assert.equal(pair?.opponent?.id, "8");
  assert.equal(pair?.opponent?.deaths, undefined);
});
test("B3 peach accepts nested identities and boolean outcomes, rejects cross-club duplicates", () => {
  const pair = parsePeachPair(
    { firstLegionId: "2" },
    { enemyLegionMap: { 261206: { id: 3 } }, result: { 261206: false } },
    "261206",
  )!;
  const member = {
    roleInfo: { roleId: 1, name: "甲", private: "unused" },
    killCnt: 0,
  };
  const enemy = { roleId: 2, killCnt: 1, reviveCnt: 0 };
  const parsed = parsePeach({ recordsMap: { 2: [member], 3: [enemy] } }, pair);
  assert.equal(parsed.outcome, "loss");
  assert.equal(parsed.own.members[0]?.id, "1");
  assert.equal(parsed.own.revives, undefined);
  assert.equal(parsed.opponent?.revives, 0);
  assert.ok(!JSON.stringify(parsed).includes("unused"));
  for (const bad of [member, { ...enemy, roleInfo: { roleId: 88 } }])
    assert.throws(() =>
      parsePeach({ recordsMap: { 2: [member], 3: [bad] } }, pair),
    );
});

test("B3 multi-club salt identifies only the matching side", () => {
  const row = (roleId: number) => ({ roleInfo: { roleId }, killCnt: 0 });
  const own = parseSalt({
    roleDetailsList: [
      { roleId: 2, winCnt: 0 },
      { roleId: 3, winCnt: 1 },
    ],
  });
  const data = {
    recordsMap: { 1: [row(1)], 2: [row(2), row(3)], 3: [row(4)] },
  };
  const pair = parseSaltPair(data, own);
  assert.ok(pair);
  assert.equal(pair.ownId, "2");
  assert.equal(pair.opponent, null);
  assert.deepEqual(pair.ownMembers?.map(({ id, kills }) => [id, kills]), [
    ["2", 0],
    ["3", 0],
  ]);
  data.recordsMap[3].push(row(3));
  assert.throws(() => parseSaltPair(data, own));
});
