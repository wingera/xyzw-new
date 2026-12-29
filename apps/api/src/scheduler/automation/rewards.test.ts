import { test } from "node:test";
import assert from "node:assert/strict";
import { automationFixture } from "../../test/automation.js";
import { daily } from "../daily.js";
import { readAutomation } from "../../modules/roles/automationApproval.js";

test("a Monday ten-palace run can only claim free pack 17, without passing a paid predecessor", async (t) => {
  const f = automationFixture(t, "2026-12-14T11:00:00+08:00");
  const key = "night:mare:buy:17";
  f.settings({ "event.tenPalacePack": true });
  f.actor.statistics[key] = 1;
  f.actor.statisticsTime[key] = Math.floor(Date.now() / 1000);
  await f.run();
  f.actor.statisticsTime[key]! -= 7 * 86400;
  f.actor.lord.level = 4000;
  await f.run();
  f.actor.lord.level = 4001;
  f.handlers.role_getfirstmonthdate = () => ({ firstMonthDate: "2026/11/29" });
  await f.run();
  assert.equal(f.actions.length, 0);
  f.handlers.role_getfirstmonthdate = () => ({ firstMonthDate: "2026/08/30" });
  f.handlers.activity_claimrolluppack = () => {
    f.actor.statisticsTime[key] = Math.floor(Date.now() / 1000);
  };
  await f.run();
  await f.run();
  assert.deepEqual(f.actions, [
    { command: "activity_claimrolluppack", payload: { id: 17 } },
  ]);
});
test("non-Monday ten-palace schedules issue no claim", async (t) => {
  const f = automationFixture(t);
  f.settings({ "event.tenPalacePack": true });
  await f.run();
  assert.equal(f.actions.length, 0);
  assert.ok(!f.reads.includes("role_getfirstmonthdate"));
});
test("BON creation dates preserve the new-player exclusion for jade upgrades", async (t) => {
  const f = automationFixture(t);
  const key = "event.colorJadeVein";
  f.settings({ [key]: true });
  f.approve([{ key, maxCost: 2400 }]);
  const roleWithAge = (days: number) => ({
    role: { ...f.actor, createAt: new Date(Date.now() - days * 86400000) },
  });
  f.handlers.role_getroleinfo = () => roleWithAge(1);
  const recent = (await f.preview(key)).items[0]!;
  assert.equal(recent.status, "unavailable");
  assert.match(recent.reason, /新手期/);
  f.handlers.role_getroleinfo = () => roleWithAge(90);
  assert.equal((await f.preview(key)).items[0]?.status, "over_limit");
  assert.deepEqual(f.actions, []);
});
test("jade vein checks new player exclusion, the level curve, the aggregate upgrade budget and post-upgrade balance", async (t) => {
  const f = automationFixture(t);
  const key = "event.colorJadeVein";
  f.settings({ [key]: true });
  f.approve([{ key, maxCost: 2400 }]);
  assert.equal((await f.preview(key)).items[0]?.status, "over_limit");
  await f.run();
  f.approve([{ key, maxCost: 4800 }]);
  const joined = f.actor.createAt;
  f.actor.createAt = Date.now() - 86400000;
  await f.run();
  f.actor.createAt = joined;
  const curve = f.rules.QuenchCarnivalLevelConf;
  f.rules.QuenchCarnivalLevelConf = { 1: { id: 1, cost: 1, stage: 2400 } };
  await f.run();
  assert.equal(f.actions.length, 0);
  f.rules.QuenchCarnivalLevelConf = curve;
  f.handlers.activity_upgradequenchcarnivallevel = () => {
    f.actor.statistics["qc:l"] = 2;
    f.actor.items[38000] = 400;
  };
  await f.run();
  await f.run();
  assert.deepEqual(f.actions, [
    { command: "activity_upgradequenchcarnivallevel", payload: {} },
  ]);
});
test("quiz skins only unlock earned and unowned entries, excluding the special default and expired film tasks", async (t) => {
  const f = automationFixture(t);
  f.settings({ "other.unlockSkinAdventure": true });
  f.handlers.study_unlockskin = ({ id }) => {
    f.actor.study.unlockedSkin[Number(id)] = 1;
  };
  await f.run();
  await f.run();
  assert.deepEqual(
    f.actions.map((a) => a.payload.id),
    [10250, 10950],
  );
  assert.ok(f.actions.every((a) => a.command === "study_unlockskin"));
});
test("gacha claims require the master switch and read back each earned, unclaimed stage without drawing", async (t) => {
  const f = automationFixture(t);
  const claimed: Record<string, boolean> = { 1: true };
  f.handlers.gacha_getinfo = () => ({
    roleGacha: {
      roleId: f.actor.roleId,
      stageGachaCnt: 30,
      claimedStageIdMap: claimed,
    },
  });
  f.handlers.gacha_claimstagereward = ({ stageId }) => {
    claimed[Number(stageId)] = true;
  };
  f.settings({ "event.gachaClaimTotal": true });
  await f.run();
  assert.equal(f.actions.length, 0);
  f.settings({ "event.gachaWorkshop": true });
  await f.run();
  await f.run();
  assert.deepEqual(
    f.actions.map((a) => a.payload),
    [{ stageId: 2 }, { stageId: 3 }],
  );
});
test("gacha claim tolerates empty initial roleGacha fields before any draws or claims", async (t) => {
  const f = automationFixture(t);
  f.handlers.gacha_getinfo = () => ({
    roleGacha: { roleId: f.actor.roleId },
  });
  f.settings({ "event.gachaWorkshop": true, "event.gachaClaimTotal": true });
  const preview = await f.preview("event.gachaClaimTotal");
  assert.equal(preview.items[0]?.status, "unavailable");
  await f.run();
  assert.equal(f.actions.length, 0);
});
test("free gacha observes the configured weekday, explicit free allowance and server timestamp", async (t) => {
  const f = automationFixture(t);
  f.settings({ "event.gachaWorkshop": true });
  const run = () =>
    daily(
      f.db,
      f.role.id,
      () => readAutomation(f.db, f.role).values,
      f.send,
      () => {},
      undefined,
      async () => f.rules,
    );
  f.handlers.gacha_drawreward = () => {
    f.actor.statistics["gacha:free"] = Math.floor(Date.now() / 1000);
  };
  f.rules.GachaConstant = { gachaFreeDay: [1, 3], gachaFreeNum: 1 };
  await run();
  f.rules.GachaConstant = { gachaFreeDay: [2], gachaFreeNum: 0 };
  await run();
  assert.equal(f.actions.length, 0);
  f.rules.GachaConstant = { gachaFreeDay: [2], gachaFreeNum: 1 };
  await run();
  await run();
  assert.deepEqual(f.actions, [
    { command: "gacha_drawreward", payload: { num: 1, isGroup: false } },
  ]);
});
test("major event claims use completed month dates and fresh server ranks, then require a reward timestamp", async (t) => {
  const f = automationFixture(t);
  f.settings({ "club.bigEventGift": true });
  f.handlers.legionwar_getmajoreventslist = () => ({
    warType: 2,
    legionRankList: [],
  });
  await f.run();
  assert.equal(f.actions.length, 0);
  f.handlers.legionwar_getmajoreventslist = ({ date }) =>
    date === "2026/11/29" ? {} : { warType: 2, legionRankList: [{ id: 401 }] };
  f.handlers.legion_claimwarrankreward = ({ date }) => {
    f.actor.statistics["war:rank:reward:" + date] = 1;
  };
  await f.run();
  await f.run();
  assert.deepEqual(f.actions, [
    { command: "legion_claimwarrankreward", payload: { date: "2026/10/25" } },
  ]);
});
test("major events accept the dated monthly division only and still confirm the claim", async (t) => {
  const f = automationFixture(t, "2026-12-29T08:00:00+08:00");
  const key = "club.bigEventGift";
  f.settings({ [key]: true });
  const schedule = f.rules.LegionScheduleConf as Record<number, object>;
  Object.assign(schedule[5]!, { thirdLegionWarType_3: [21] });
  Object.assign(schedule[4]!, { thirdLegionWarType_3: [23] });
  let event: unknown;
  f.handlers.legionwar_getmajoreventslist = ({ date }) =>
    date === "2026/12/27" ? event : {};
  for (event of [
    { warType: 23, legionRankList: [{ id: 7 }] },
    { warType: 20, legionRankList: [{ id: 7 }] },
    { warType: 21, legionRankList: [{}] },
    { warType: 21, legionRankList: [{ id: 7 }, { id: "7" }] },
    { warType: 21, success: false, legionRankList: [{ id: 7 }] },
  ]) {
    assert.equal((await f.preview(key)).items[0]?.status, "incomplete");
    await f.run();
  }
  event = { warType: 21, legionRankList: [] };
  assert.equal((await f.preview(key)).items[0]?.status, "unavailable");
  await f.run();
  assert.equal(f.actions.length, 0);
  event = { warType: 21, legionRankList: [{ id: 7 }, { id: 8 }] };
  f.handlers.legion_claimwarrankreward = ({ date }) => {
    f.actor.statistics["war:rank:reward:" + date] = 1;
  };
  await f.run();
  await f.run();
  assert.deepEqual(f.actions, [
    { command: "legion_claimwarrankreward", payload: { date: "2026/12/27" } },
  ]);
});
test("monthly cheering spends exactly one clapper on the chosen competitor and reads the vote count back", async (t) => {
  const f = automationFixture(t, "2026-12-27T19:54:59+08:00");
  const key = "club.monthlyCheer";
  f.settings({ [key]: true });
  const list = [
    { id: 88, myTotalCnt: 0 },
    { id: 777, myTotalCnt: 0 },
  ];
  f.handlers.warguess_getrank = () => ({ warType: 2, list });
  f.handlers.warguess_getguessinfo = () => ({
    warType: 2,
    guessLegionList: list.filter((x) => x.myTotalCnt > 0),
  });
  f.approve([{ key, maxCost: 1, legionId: "99" }]);
  await f.run();
  f.approve([{ key, maxCost: 1, legionId: "777" }]);
  list[0]!.myTotalCnt = 1;
  await f.run();
  assert.equal(f.actions.length, 0);
  list[0]!.myTotalCnt = 0;
  f.handlers.warguess_startguess = () => {
    list[1]!.myTotalCnt++;
    f.actor.items[1025] = 1;
  };
  await f.run();
  await f.run();
  assert.deepEqual(f.actions, [
    {
      command: "warguess_startguess",
      payload: { legionId: 777, guessCoin: 1 },
    },
  ]);
});
test("the monthly cheer window is rechecked after a late rank response", async (t) => {
  const f = automationFixture(t, "2026-12-27T19:54:59+08:00");
  f.settings({ "club.monthlyCheer": true });
  f.approve([{ key: "club.monthlyCheer", maxCost: 1, legionId: "777" }]);
  f.handlers.warguess_getrank = () => {
    t.mock.timers.tick(1000);
    return { warType: 2, list: [{ id: 777, myTotalCnt: 0 }] };
  };
  f.handlers.warguess_getguessinfo = () => ({
    warType: 2,
    guessLegionList: [],
  });
  await assert.rejects(f.run());
  assert.equal(f.actions.length, 0);
  await f.run();
  assert.equal(f.actions.length, 0);
});

test("a null special-event map does not invalidate verified normal quiz progress", async (t) => {
  const f = automationFixture(t);
  f.settings({ "other.unlockSkinAdventure": true });
  Object.assign(f.actor.study, { actTotCplTaskMap: null });
  f.handlers.study_unlockskin = ({ id }) => {
    f.actor.study.unlockedSkin[Number(id)] = 1;
  };
  await f.run();
  assert.deepEqual(
    f.actions.map((a) => a.payload.id),
    [10250, 10950],
  );
});
