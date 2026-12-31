import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSalt,
  parseMatch,
  parsePeach,
  parsePeachPair,
  campTargets,
} from "./reports.js";
import { requestSchema } from "./registry.js";

test("salt and peach standings retain counters and discard unrelated fields", () => {
  const salt = parseSalt({
    roleDetailsList: [
      {
        roleId: 1,
        name: "A",
        winCnt: 0,
        loseCnt: 7,
        buildingCnt: 2,
        private: "unused",
      },
      { roleId: "2", name: "B", winCnt: 9, loseCnt: 0, buildingCnt: 0 },
    ],
  });
  assert.deepEqual([salt.kills, salt.deaths, salt.buildings], [9, 7, 2]);
  assert.equal(salt.members[0]?.name, "B");
  assert.ok(!JSON.stringify(salt).includes("unused"));
  assert.throws(() =>
    parseSalt({ roleDetailsList: [{ name: "a", winCnt: -1 }] }),
  );
  assert.throws(() =>
    parseSalt({ roleDetailsList: Array(501).fill({ name: "a", winCnt: 0 }) }),
  );
  assert.equal(
    parsePeachPair({ firstLegionId: -1 }, { enemyLegionMap: {} }, "261213"),
    null,
  );
  assert.equal(
    parsePeachPair({ firstLegionId: -2 }, {}, "261213"),
    null,
  );
  assert.equal(
    parsePeachPair(
      { firstLegionId: -2 },
      { enemyLegionMap: { "261213": { id: 22, name: "" } } },
      "261213",
    ),
    null,
  );
  assert.deepEqual(
    parsePeachPair(
      { firstLegionId: -2 },
      { enemyLegionMap: { "261213": { id: 22, name: "" } }, result: { "261213": true } },
      "261213",
      "11",
    ),
    { own: "11", enemy: { id: "22" }, outcome: "win" },
  );
  assert.equal(
    parsePeachPair({ firstLegionId: 11 }, { enemyLegionMap: {} }, "261213"),
    null,
  );
  const pair = parsePeachPair(
    { firstLegionId: 11 },
    { enemyLegionMap: { "261213": { id: 22, name: "X" } } },
    "261213",
  );
  assert.ok(pair);
  const sides = parsePeach(
    {
      recordsMap: {
        11: [
          { roleId: 101, killCnt: 6, mCKCnt: 3 },
          { roleInfo: { roleId: 102, name: "" }, killCnt: undefined },
        ],
        22: [{ name: "T", killCnt: 0, reviveCnt: 2 }],
      },
    },
    pair,
  );
  assert.equal(sides.own.members[0]?.streak, 3);
  assert.equal(sides.own.members[1]?.kills, 0);
  assert.equal(sides.own.members[1]?.name, null);
  assert.equal(sides.opponent?.revives, 2);
  const ownOnly = parsePeach(
    { recordsMap: { 11: [{ roleId: 101, killCnt: 1, mCKCnt: 0 }], 22: null } },
    pair,
  );
  assert.equal(ownOnly.opponent, null);
  assert.throws(() => parsePeach({ recordsMap: {} }, pair));
  assert.equal(
    requestSchema.safeParse({
      command: "legion_getpayloadkillrecord",
      payload: { date: "2026/12/13" },
    }).success,
    false,
  );
});

test("arena/duel opponent and camp perspective", () => {
  const ts = "2026-12-13T00:00:00.000Z";
  const created = Date.parse(ts) / 1000;
  const result = {
    sponsor: { roleId: 12, name: "A", power: 7 },
    accept: { roleId: 13, name: "B", power: 15 },
    round: 4,
    isWin: false,
  };
  const arena = parseMatch(
    {
      created,
      oppositeId: 12,
      isAttack: false,
      result: JSON.stringify(result),
    },
    ts,
  ).fields;
  assert.deepEqual(arena, {
    direction: "defense",
    result: "win",
    powerSelf: "15",
    powerOpponent: "7",
    opponentName: "A",
    opponentServer: null,
    rounds: 4,
    foughtAt: ts,
  });
  const duel = parseMatch({ battleData: { result } }, ts).fields;
  assert.equal(duel.opponentName, "B");
  assert.equal(duel.result, "loss");
  const [outgoing, incoming] = campTargets({
    club: {
      members: [{ id: 1 }],
      oppoMap: { 3: { defenders: [{ id: 2, name: "B", mirror: true }] } },
    },
  });
  assert.ok(outgoing?.targetIsMirror);
  assert.equal(
    parseMatch({ isWin: false, created }, ts, outgoing).fields.result,
    "win",
  );
  assert.equal(
    parseMatch({ isWin: false, created }, ts, incoming).fields.result,
    "loss",
  );
  assert.throws(() => parseMatch({ result: "{", created }, ts));
  assert.throws(() => parseMatch({ created }, ts));
});
