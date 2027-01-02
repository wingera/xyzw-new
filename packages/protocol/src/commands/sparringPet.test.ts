import assert from "node:assert/strict";
import test from "node:test";
import { parseOpponent, parseOpponentProfile } from "./rankings.js";
import { parseDuel } from "./reports.js";
import { parseSelfPet, resolveOpponentPet } from "./sparring/pet.js";

test("self pet uses the deployed instance and only its own quench colors", () => {
  const deployed = {
    petId: 603,
    uId: "chosen",
    starId: 0,
    level: "150",
    quenches: [6, 5, 6, 6, 6, 3].map((color) => ({ color, locked: true })),
    seed: "private",
  };
  const pet = { petId: 603n, petUId: "chosen", petEvo: 0 };
  const other = { ...deployed, uId: "other", level: 1 };
  const read = (pets: unknown) =>
    parseSelfPet({ role: { pet, petData: { pets }, redQuench: 58 } });
  const expected = { petId: 603, evolution: 0, level: 150, redQuench: 4, quenchHoles: 6 };
  assert.deepEqual(read({ "-1": deployed, 0: other }), expected);
  assert.deepEqual(read([other, deployed]), expected);
  for (const pets of [
    { "-1": other },
    [deployed, deployed],
    [{ ...deployed, petId: 601 }],
    [deployed, ...Array(256).fill(other)],
  ]) assert.deepEqual(read(pets), { petId: 603, evolution: 0 });
  assert.deepEqual(parseSelfPet({ role: { petData: {
    petUId: "chosen", pets: { "-1": deployed },
  } } }), { petId: 603, level: 150, redQuench: 4, quenchHoles: 6 });
  assert.equal(parseSelfPet({ role: { petData: { pets: [deployed] } } }), undefined);
});

test("verified rank detail supplements a team without crossing species or instances", () => {
  const team = parseOpponent({
    teamInfo: { roleId: 21, team: {}, name: "玩家", level: 500, petId: 701, petUId: "a" },
  }, 21);
  const detail = (id: number, petUId: string) => parseOpponentProfile({
    roleInfo: { roleId: 21, pet: { petId: id, petUId }, red: 60 },
    showPet: { petId: id, level: 166, redQuenchSlot: 4 },
  }, 21);
  assert.deepEqual(team.pet, { petId: 701 });
  assert.deepEqual(resolveOpponentPet(team, detail(701, "a")), {
    petId: 701, level: 166, redQuench: 4,
  });
  assert.deepEqual(resolveOpponentPet(team, detail(701, "b")), { petId: 701 });
  assert.deepEqual(resolveOpponentPet(team, detail(702, "a")), { petId: 701 });
  assert.deepEqual(parseOpponentProfile({
    roleInfo: { roleId: 21, pet: { petId: 702 } },
    showPet: { petId: 701, level: 55 },
  }, 21).pet, { petId: 702 });
  const empty = parseOpponent({
    roleBattleTeam: { roleId: 21, battleTeam: {}, petId: 0 },
  }, 21);
  assert.equal(resolveOpponentPet(empty, detail(701, "a")), null);
  assert.throws(() => parseOpponentProfile({
    roleInfo: { roleId: 22 }, showPet: { petId: 701 },
  }, 21));
});

test("pet summaries keep explicit zeros, drop malformed optional values and distinguish absence", () => {
  const read = (pet: unknown) => parseSelfPet({ role: { pet } });
  for (const pet of [undefined, {}, { petId: -1 }, { petId: "bad" }, { level: 1 },
    { petId: 1.5 }, { petId: 2n ** 60n }, { petUId: "unknown" }])
    assert.equal(read(pet), undefined);
  for (const pet of [null, { petId: 0 }, { petId: "0", petUId: "" }, { petUId: "" }])
    assert.equal(read(pet), null);
  assert.deepEqual(read({
    petId: "704", name: " 小貘 ", starId: 4001n, level: 0, star: 0, showStar: "0",
    evolution: 0, quenches: { 1: { colorId: 5 }, 2: { color: "3" } },
  }), {
    petId: 704, name: "小貘", starId: 4001, level: 0, star: 0, showStar: 0,
    evolution: 0, redQuench: 0, quenchHoles: 2,
  });
  assert.deepEqual(read({
    petId: 704, level: -1, starId: 0, star: 106, showStar: 21, evolution: 3,
    name: "x".repeat(101), quenches: [{ color: 6 }, {}], redQuenchSlot: 0,
  }), { petId: 704, redQuench: 0 });
  assert.deepEqual(read({ petId: 704, quenches: Array(33).fill({ color: 6 }) }),
    { petId: 704 });
});

test("duel pets stay with their participants through flat teams and JSON result variants", () => {
  const parse = (battleData: unknown) =>
    parseDuel({ battleData }, "1", 2, "2027-01-01T00:00:00.000Z").duel;
  const duel = parse({
    leftTeam: { roleId: 1, petId: 603, petUId: "private", name: "甲", level: 500 },
    rightTeam: { roleId: 2, petId: 602, petUId: "other", petEvo: 1 },
    result: JSON.stringify({
      isWin: true,
      sponsor: { roleId: 1, pet: { petId: 603, name: "灵隼", redQuench: 2 } },
      accept: { roleId: 2, petId: 602, petLevel: 125 },
    }),
  });
  assert.deepEqual(duel.selfPet, { petId: 603, name: "灵隼", redQuench: 2 });
  assert.deepEqual(duel.opponentPet, { petId: 602, evolution: 1, level: 125 });
  assert.doesNotMatch(JSON.stringify(duel), /private|other|petUId/);
  const alternate = parse({
    sponsor: { roleId: 1, pet: null },
    result: {
      isWin: false,
      attacker: { petId: 701 },
      defender: { roleId: 2, pet: { petId: 704, starId: 4061 } },
    },
  });
  assert.equal(alternate.selfPet, null);
  assert.deepEqual(alternate.opponentPet, { petId: 704, starId: 4061 });
  const partial = parse({ result: { isWin: true, accept: { petId: "invalid" } } });
  assert.ok(!("selfPet" in partial) && !("opponentPet" in partial));
  assert.throws(() => parse({ result: { isWin: true, accept: { roleId: 3, petId: 701 } } }));
});
