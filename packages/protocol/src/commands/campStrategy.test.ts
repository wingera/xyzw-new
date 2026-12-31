import test from "node:test";
import assert from "node:assert/strict";
import { parseCampTeam, parsePeachTeam, parseCampRoster } from "./camp.js";

test("B1 camp roster retains counters, nulls and tier without raw profiles", () => {
  const rows = {
    siege: { attackMap: { 261215: { attackCnt: 0 } } },
    club: {
      dan: 4,
      oppoMap: {
        2: {
          defenders: {
            12: { roleId: 21, challengeCnt: 4, failCnt: 0, name: "private" },
            13: { roleId: 22 },
          },
        },
      },
    },
  };
  const result = parseCampRoster(rows, "261215", 2);
  assert.equal(result.dan, 4);
  assert.equal(result.used, 0);
  assert.deepEqual(result.targets, [
    { nodeId: 12, roleId: 21, defeated: false, challengeCnt: 4, failCnt: 0 },
    {
      nodeId: 13,
      roleId: 22,
      defeated: false,
      challengeCnt: null,
      failCnt: null,
    },
  ]);
  assert.equal(parseCampRoster(rows, "261215", 3).targets, null);
  rows.club.dan = 9;
  assert.equal(parseCampRoster(rows, "261215", 2).dan, null);
});
test("B1 team power preserves large integers, rejects ambiguous hero and owner identities", () => {
  const team = (heroes: unknown) => ({
    roleBattleTeam: { role: { id: 42 }, heroes },
  });
  assert.deepEqual(
    parseCampTeam(
      team([
        { id: 117, power: "9007199254740993" },
        { heroId: 102, power: 10n },
      ]),
      42,
    ),
    { heroes: [102, 117], teamPower: "9007199254741003" },
  );
  assert.deepEqual(
    parseCampTeam(
      { targetId: 42, team: { battleTeam: { 0: 102, 3: 117 } } },
      42,
    ),
    { heroes: [102, 117], teamPower: null },
  );
  assert.equal(
    parseCampTeam(team([{ id: 102, power: 0 }]), 42)?.teamPower,
    "0",
  );
  for (const input of [
    {},
    { ...team([102]), team: { heroes: [103] } },
    { targetId: 42, team: { heroes: [102], battleTeam: [103] } },
    { team: { heroes: [102] } },
    team([102, 102]),
    team([{ id: 102, heroId: 103 }]),
    { ...team([102]), targetId: 43 },
    team([{}]),
  ])
    assert.equal(parseCampTeam(input, 42), null);
  assert.equal(parseCampTeam(team([102]), 43), null);
  for (const rows of [
    [1, 2, 3, 4, 5, 6],
    [{ id: 1, power: -1 }],
    [{ id: 1, power: "7".repeat(41) }],
    { 5: 1 },
  ])
    assert.throws(() => parseCampTeam(team(rows), 42));

  // Real Role_GetTargetTeamResp shape: teamInfo.team with roleId, power, and untrusted redQuenchCnt
  const liveResp = {
    teamInfo: {
      roleId: 337016382,
      power: 12833420420,
      team: {
        0: { id: 110, power: 2808870010, redQuenchCnt: 0 },
        1: { id: 106, power: 3027110067, redQuenchCnt: 0 },
        2: { id: 109, power: 2214049679, redQuenchCnt: 0 },
      },
    },
    serverId: 18221,
  };
  assert.deepEqual(parseCampTeam(liveResp, 337016382), {
    heroes: [106, 109, 110],
    teamPower: "8050029756",
  });
  assert.deepEqual(parsePeachTeam(liveResp, 337016382), {
    heroes: [106, 109, 110],
    teamPower: "8050029756",
    slots: [
      { heroId: 106, slot: 2 },
      { heroId: 109, slot: 3 },
      { heroId: 110, slot: 1 },
    ],
  });
  // Falls back to teamInfo.power when per-hero powers are all zero and never trusts fake redQuenchCnt
  assert.deepEqual(
    parsePeachTeam(
      {
        teamInfo: {
          roleId: 440462810,
          power: 859759506,
          team: { 0: { id: 101, power: 0, redQuenchCnt: 0 } },
        },
      },
      440462810,
    ),
    {
      heroes: [101],
      teamPower: "859759506",
      slots: [{ heroId: 101, slot: 1 }],
    },
  );
  // Mismatched teamInfo.roleId still returns null
  assert.equal(parsePeachTeam(liveResp, 999999), null);
});
