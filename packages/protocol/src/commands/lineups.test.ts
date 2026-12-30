import test from "node:test";
import assert from "node:assert/strict";
import { parseCurrentLineups } from "./lineups.js";

const info = {
  presetTeamInfo: {
    roleId: 42,
    useTeamId: 3,
    presetTeamInfo: {
      1: { teamInfo: { 0: { id: 103, pearlId: 30 } } },
      3: {
        weapon: { weaponId: 8 },
        teamInfo: { 0: { id: 101, pearlId: 10 }, 2: { id: 102, pearlId: 20 } },
      },
      4: { locked: true, teamInfo: { 0: 101 } },
    },
  },
};

test("only the active slot follows role placements and live equipment", () => {
  const { state, slotInfo } = parseCurrentLineups(info, {
    role: {
      roleId: 42n,
      lordWeaponId: 0,
      battleTeam: {
        0: { heroId: 103 },
        1: 0,
        2: { id: 101, pearlId: 15 },
        4: 102,
      },
      heroes: {
        101: { heroId: 101, battleTeamSlot: 2 },
        102: { battleTeamSlot: 4, pearlId: 0 },
        103: { battleTeamSlot: 0 },
        104: { battleTeamSlot: -1 },
      },
    },
  });
  assert.deepEqual(state, {
    active: 3,
    items: [
      { teamId: 1, heroes: [{ position: 0, heroId: 103 }] },
      {
        teamId: 3,
        heroes: [
          { position: 0, heroId: 103 },
          { position: 2, heroId: 101 },
          { position: 4, heroId: 102 },
        ],
      },
    ],
  });
  assert.equal(slotInfo[1]?.teamInfo[0]?.pearlId, 30);
  assert.equal(slotInfo[3]?.teamInfo[0]?.pearlId, undefined);
  assert.equal(slotInfo[3]?.teamInfo[2]?.pearlId, 15);
  assert.equal(slotInfo[3]?.teamInfo[4]?.pearlId, 0);
  assert.equal(slotInfo[3]?.weapon?.weaponId, 0);
  assert.equal(info.presetTeamInfo.presetTeamInfo[3].teamInfo[0].pearlId, 10);
});

test("roster-only replies, absent deployment fields and explicitly empty teams are distinct", () => {
  const parse = (role: unknown) =>
    parseCurrentLineups(info, { role }).state.items[1]?.heroes;
  assert.deepEqual(
    parse({
      heroes: {
        101: { battleTeamSlot: 4 },
        102: { battleTeamSlot: -1 },
        103: { battleTeamSlot: 1 },
      },
    }),
    [
      { position: 1, heroId: 103 },
      { position: 4, heroId: 101 },
    ],
  );
  assert.deepEqual(parse({ heroes: { 101: {}, 102: {} } }), [
    { position: 0, heroId: 101 },
    { position: 2, heroId: 102 },
  ]);
  assert.deepEqual(parse({ battleTeam: {} }), []);
  assert.deepEqual(parse({ battleTeam: { 0: 0, 2: { heroId: 0 } } }), []);
  assert.deepEqual(parse({ heroes: { 101: { battleTeamSlot: -1 } } }), []);
});

test("conflicting identities, repeated heroes and malformed live slots never revive a preset", () => {
  for (const role of [
    { roleId: 43, battleTeam: { 0: 101 } },
    { battleTeam: { 0: 101, 3: 101 } },
    { battleTeam: { 0: { heroId: 101, id: 102 } } },
    { battleTeam: { 1: { heroId: 101, battleTeamSlot: 0 } } },
    { battleTeam: { 5: 101 } },
    { battleTeam: { 0: 101 }, heroes: { 101: { battleTeamSlot: -1 } } },
    { battleTeam: { 0: 101 }, heroes: { 101: { heroId: 102 } } },
    { battleTeam: {}, heroes: { 101: { battleTeamSlot: 2 } } },
    { heroes: { 101: { battleTeamSlot: 0 }, 102: { battleTeamSlot: 0 } } },
  ])
    assert.throws(() => parseCurrentLineups(info, { role }));
});
