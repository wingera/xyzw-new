import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { automationFixture } from "../../test/automation.js";

function setup(t: TestContext, when = "2026-12-20T20:00:00+08:00") {
  const f = automationFixture(t, when);
  const members = Object.fromEntries(
    Array.from({ length: 15 }, (_, n) => [
      7001 + n,
      { roleId: 7001 + n, job: n ? 999 : 2, power: 4000000 },
    ]),
  );
  const sec = Math.floor(Date.now() / 1000);
  const group = {
    id: 401,
    members,
    statistics: { "week:sign:in": 30 },
    statisticsTime: { "week:sign:in": sec },
  };
  const info = {
    club: { legionId: 401, phase: "261214" },
    siege: {
      roleId: 7001,
      level: 0,
      levelReward: {} as Record<string, number>,
      talentResetTime: sec - 180,
      boxId: 1,
      poolRewards: [],
    },
  };
  f.handlers.club_getinfo = () => info;
  f.handlers.legion_getinfo = () => ({ info: group });
  f.handlers.club_getsignupcnt = () => ({ cnt: 30 });
  f.handlers.club_signup = () => {
    info.club.phase = "261221";
  };
  f.handlers.club_upgradelevel = () => {
    f.actor.items[41003] = 400;
    info.siege.level = 2;
  };
  f.handlers.club_claimlevelreward = () => {
    info.siege.levelReward = { 1: sec, 2: sec };
  };
  f.handlers.club_draw = () => {
    f.actor.items[41004] = 20;
    info.siege.boxId = 2;
  };
  return { ...f, group, info, execute: () => f.run("camp-challenge") };
}
test("absent camp materials are unavailable without reserving a draw or upgrade", async (t) => {
  const f = setup(t);
  const keys = ["club.campUpgradeReputation", "club.campBonfireDraw"] as const;
  f.settings({ [keys[0]]: true, [keys[1]]: true });
  delete f.actor.items[41003];
  delete f.actor.items[41004];
  const { items } = await f.preview(...keys);
  assert.deepEqual(
    items.map((i) => i.status),
    ["unavailable", "unavailable"],
  );
  assert.match(items[0]!.reason, /声望材料/);
  assert.match(items[1]!.reason, /篝火/);
  await f.execute();
  assert.equal(f.actions.length, 0);
  Object.assign(f.actor.items, { 41003: { quantity: -1 }, 41004: null });
  assert.ok(
    (await f.preview(...keys)).items.every((i) => i.status === "incomplete"),
  );
  Object.assign(f.actor.items, { 41003: 2400, 41004: 30 });
  await f.execute();
  assert.deepEqual(
    f.actions.map((a) => a.command),
    ["club_upgradelevel", "club_draw"],
  );
});
test("camp signs up the verified club only after checking leadership, current week, power, membership and confirmed next phase", async (t) => {
  const f = setup(t);
  f.settings({ "club.campSignup": true });
  f.approve([{ key: "club.campSignup", legionId: "402" }]);
  await f.execute();
  f.approve([{ key: "club.campSignup", legionId: "401" }]);
  f.group.members[7001]!.job = 999;
  await f.execute();
  f.group.members[7001]!.job = 1;
  f.group.statisticsTime["week:sign:in"] -= 7 * 86400;
  await f.execute();
  f.group.statisticsTime["week:sign:in"] += 7 * 86400;
  f.group.statistics["week:sign:in"] = 29;
  await f.execute();
  f.group.statistics["week:sign:in"] = 30;
  for (const m of Object.values(f.group.members)) m.power = 100;
  await f.execute();
  assert.equal(f.actions.length, 0);
  f.group.members[7001]!.power = 50000000;
  await f.execute();
  await f.execute();
  assert.deepEqual(f.actions, [{ command: "club_signup", payload: {} }]);
});
test("camp will not sign up before 20:00, even when the client shows a wider window", async (t) => {
  const f = setup(t, "2026-12-20T19:59:59+08:00");
  f.settings({ "club.campSignup": true });
  f.approve([{ key: "club.campSignup", legionId: "401" }]);
  await f.execute();
  assert.equal(f.actions.length, 0);
  assert.ok(!f.reads.includes("club_getsignupcnt"));
});
test("camp upgrade checks the entire affordable cost, claims reached levels and draws once without replacement", async (t) => {
  const f = setup(t);
  f.settings({
    "club.campUpgradeReputation": true,
    "club.campClaimReputationReward": true,
    "club.campBonfireDraw": true,
  });
  f.approve([
    { key: "club.campUpgradeReputation", maxCost: 1000 },
    { key: "club.campBonfireDraw", maxCost: 9 },
  ]);
  assert.equal((await f.preview("club.campUpgradeReputation")).items[0]?.status, "over_limit");
  assert.equal((await f.preview("club.campBonfireDraw")).items[0]?.status, "over_limit");
  await f.execute();
  assert.equal(f.actions.length, 0);
  f.approve([
    { key: "club.campUpgradeReputation", maxCost: 2000 },
    { key: "club.campBonfireDraw", maxCost: 10 },
  ]);
  assert.equal(
    (await f.preview("club.campUpgradeReputation")).items[0]?.expense?.amount,
    2000,
  );
  await f.execute();
  await f.execute();
  assert.deepEqual(
    f.actions.map((a) => a.command),
    ["club_upgradelevel", "club_draw", "club_claimlevelreward"],
  );
  assert.equal(f.actor.items[41004], 20);
});
test("stale camp scores, duplicate identities and ambiguous upgrade results do not trigger a retry", async (t) => {
  const f = setup(t);
  f.settings({
    "club.campUpgradeReputation": true,
    "club.campClaimReputationReward": true,
  });
  f.approve([{ key: "club.campUpgradeReputation", maxCost: 2000 }]);
  const stamp = f.info.siege.talentResetTime;
  f.info.siege.talentResetTime = stamp - 28 * 86400;
  await f.execute();
  f.info.siege.talentResetTime = stamp;
  f.info.siege.roleId = 8000;
  await f.execute();
  assert.equal(f.actions.length, 0);
  f.info.siege.roleId = 7001;
  f.handlers.club_upgradelevel = () => {};
  await assert.rejects(f.execute(), /Unconfirmed/);
  await f.execute();
  assert.equal(f.actions.length, 1);
});
