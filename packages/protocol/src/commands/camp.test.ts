import assert from "node:assert/strict";
import test from "node:test";
import { parseCampPreview } from "./camp.js";

const snapshot = (defenders: unknown) => ({
  siege: { attackMap: { 261215: { attackCnt: 0 } } },
  club: {
    oppoMap: { 2: { defenders }, 3: { defenders: { 1: { roleId: 99 } } } },
  },
});
const parse = (rows: unknown) => parseCampPreview(snapshot(rows), "261215", 2);

test("camp preview selects the requested match day, keeps zero and strips unrelated fields", () => {
  const expected = {
    used: 0,
    stale: false,
    targets: [
      { nodeId: 8, roleId: 11, defeated: true },
      { nodeId: 10, roleId: 12, defeated: false },
    ],
  };
  assert.deepEqual(
    parse({
      8: { roleId: 11, defeated: true, privateField: "unused" },
      10: { roleId: 12 },
    }),
    expected,
  );
  assert.deepEqual(
    parse([
      { nodeId: 8, roleId: 11, challengeCnt: 6, failCnt: 1 },
      { nodeId: 10, roleId: 12, challengeCnt: 5, failCnt: 1 },
    ]),
    expected,
  );
  assert.equal(parseCampPreview(snapshot({}), "261215", 4).targets, null);
  assert.deepEqual(parse({}).targets, []);
});

test("no partial roster or fabricated node when defenders are ambiguous", () => {
  for (const rows of [
    [{ roleId: 11 }],
    [
      { nodeId: 1, roleId: 11 },
      { nodeId: 1, roleId: 12 },
    ],
    { 1: { roleId: 11, nodeId: 2 } },
    { 1: { roleId: 11 }, 2: {} },
    { 1: { roleId: 1, challengeCnt: 1, failCnt: 2 } },
  ])
    assert.equal(parse(rows).targets, null);
  assert.equal(parseCampPreview(snapshot({}), "261216", 3).stale, true);
  assert.deepEqual(parseCampPreview({}, "261215", 2), {
    used: null,
    stale: false,
    targets: null,
  });
});

test("camp preview enforces safe identifiers and a 100-row bound", () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    nodeId: i + 1,
    roleId: i + 1,
  }));
  assert.equal(parse(rows).targets?.length, 100);
  assert.throws(() => parse([...rows, { nodeId: 101, roleId: 101 }]));
  assert.throws(() => parse({ "9999999999999999": { roleId: 1 } }));
  assert.throws(() => parse({ 1: { roleId: -1 } }));
  assert.throws(() => parse({ 1: { roleId: 1, defeated: "false" } }));
});

test("the first match of a current, registered camp day may have only older attack records", (t) => {
  const now = Date.parse("2026-12-29T10:00:01+08:00");
  t.mock.timers.enable({ apis: ["Date"], now });
  const member = { roleId: 7 };
  const club = {
    phase: "261228",
    legionId: 401,
    members: { 1: member },
    oppoMap: { 2: { defenders: { 1: { roleId: 8 } } } },
  };
  const siege = {
    roleId: 7,
    signUpMap: { 261228: 401 },
    taskResetTime: now / 1000 - 1,
    attackMap: { 261224: { attackCnt: 3 } },
  };
  const preview = (data: unknown) =>
    parseCampPreview(data, "261229", 2, "261228");
  for (const attackMap of [siege.attackMap, {}]) {
    const result = preview({ club, siege: { ...siege, attackMap } });
    assert.equal(result.stale, false);
    assert.equal(result.used, 0);
    assert.equal(result.targets?.length, 1);
  }
  for (const change of [
    { club: { ...club, phase: "260907" } },
    { club: { ...club, members: { 1: member, 2: member } } },
    { club: { ...club, oppoMap: {} } },
    { siege: { ...siege, taskResetTime: now / 1000 + 60 } },
    { siege: { ...siege, taskResetTime: now / 1000 - 86400 } },
    { siege: { ...siege, signUpMap: { 261228: 402 } } },
    { siege: { ...siege, roleId: 8 } },
    { siege: { ...siege, attackMap: { 261229: {} } } },
    { siege: { ...siege, attackMap: { 261230: { attackCnt: 0 } } } },
    { siege: { ...siege, attackMap: { 261132: { attackCnt: 1 } } } },
    { siege: { ...siege, attackMap: undefined } },
  ])
    assert.equal(preview({ club, siege, ...change }).used, null);
});
