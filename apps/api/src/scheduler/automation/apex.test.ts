import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ApexProductKeySchema } from "@xyzw/contracts";
import { automationFixture, reward } from "../../test/automation.js";

function setup(t: TestContext) {
  const f = automationFixture(t);
  const info = {
    roleId: 7001,
    resetTime: { day: "261215", week: "261214", month: "2612", season: 1 },
    taskProgress: { 1: 2 },
    taskClaimedMap: {} as Record<string, boolean>,
    guessMap: { 202: ["a", "b"], 206: ["c"] },
    guessClaimMap: {
      202: { a: false, b: true, _note: false },
      206: { c: false },
    },
    buyRecord: {} as Record<number, number>,
  };
  f.handlers.apex_getroleinfo = () => ({ apexRoleInfo: info });
  f.handlers.apex_taskclaim = ({ confId }) => {
    info.taskClaimedMap[Number(confId)] = true;
  };
  f.handlers.apex_getguesslist = () => ({
    last: true,
    apexGuessList: [
      [
        { teamId: "a", isWin: true },
        { teamId: "other", isWin: false },
      ],
    ],
  });
  f.handlers.apex_guessclaim = ({ scheduleId }) => {
    assert.equal(scheduleId, 202);
    info.guessClaimMap[202].a = true;
  };
  f.handlers.apex_buy = ({ shopId }) => {
    const n = Number(shopId);
    info.buyRecord[n] = (info.buyRecord[n] ?? 0) + 1;
    f.actor.items[16002] = (f.actor.items[16002] ?? 0) - [0, 20, 20, 1500][n]!;
  };
  return { ...f, info, execute: () => f.run("apex-challenge") };
}
test("Apex weekly claims use task type for progress and config id for receipt, independently from betting", async (t) => {
  const f = setup(t);
  f.settings({
    "event.apexEnable": true,
    "event.apexClaimTask": true,
    "event.apexClaimBet": true,
  });
  await f.run();
  assert.equal(f.actions.length, 0);
  await f.execute();
  await f.execute();
  assert.deepEqual(f.actions, [
    { command: "apex_taskclaim", payload: { confId: 1 } },
    { command: "apex_taskclaim", payload: { confId: 2 } },
    { command: "apex_guessclaim", payload: { scheduleId: 202, teamId: "" } },
  ]);
  assert.ok(!f.info.guessClaimMap[206].c);
});
test("Apex ignores a future match, unselected team, stale week, wrong account, missing parent and changed season", async (t) => {
  const f = setup(t);
  f.settings({ "event.apexClaimTask": true, "event.apexClaimBet": true });
  await f.execute();
  f.settings({ "event.apexEnable": true });
  f.info.resetTime.week = "261207";
  f.info.guessMap[202] = ["b"];
  await f.execute();
  f.info.roleId = 7010;
  await f.execute();
  f.info.roleId = 7001;
  f.info.resetTime.season = 2;
  await f.execute();
  assert.equal(f.actions.length, 0);
});
test("the three Apex monthly exchanges are selected independently, limited to one each, and use the correct mirror", async (t) => {
  const f = setup(t),
    keys = ApexProductKeySchema.options;
  f.settings({
    "event.apexShopEnable": true,
    ...Object.fromEntries(keys.map((k) => [k, true])),
  });
  f.approve(
    keys.map((key) => ({
      key,
      maxCost: key === "event.apexShopMirror" ? 1500 : 20,
    })),
  );
  const before = await f.preview("event.apexShopEnable", ...keys);
  assert.ok(before.items.every((x) => x.status === "ready"));
  assert.deepEqual(
    before.items.map((x) => x.expense?.amount),
    [undefined, 20, 20, 1500],
  );
  await f.execute();
  await f.execute();
  assert.deepEqual(
    f.actions.map((x) => x.payload.shopId),
    [1, 2, 3],
  );
  assert.equal(f.actor.items[16002], 3460);
});
test("a 30004 mirror from the cheer shop must not match the 30003 Apex listing", async (t) => {
  const f = setup(t);
  f.settings({ "event.apexShopEnable": true, "event.apexShopMirror": true });
  f.approve([{ key: "event.apexShopMirror", maxCost: 1500 }]);
  f.rules.ApexShopConf = {
    3: {
      id: 3,
      buyReward: [reward(30004, 1)],
      buyPrice: [reward(16002, 1500)],
      limitNum: 1,
      ResetTimeType: 3,
    },
  };
  await f.execute();
  assert.equal(f.actions.length, 0);
  assert.equal(
    (await f.preview("event.apexShopMirror")).items[0]?.status,
    "incomplete",
  );
});
test("Apex stops on a monthly limit, stale month or insufficient currency, and requires both postconditions", async (t) => {
  const f = setup(t);
  f.settings({ "event.apexShopEnable": true, "event.apexShopFruit": true });
  f.approve([{ key: "event.apexShopFruit", maxCost: 20 }]);
  f.info.buyRecord[2] = 75;
  await f.execute();
  f.info.buyRecord[2] = 0;
  f.info.resetTime.month = "2611";
  await f.execute();
  f.info.resetTime.month = "2612";
  f.actor.items[16002] = 19;
  await f.execute();
  assert.equal(f.actions.length, 0);
  f.actor.items[16002] = 20;
  f.handlers.apex_buy = () => {
    f.info.buyRecord[2] = 1;
  };
  await assert.rejects(f.execute(), /Unconfirmed/);
  await f.execute();
  assert.equal(f.actions.length, 1);
});

test("no entry for salt-mountain coins is reported without authorizing an exchange", async (t) => {
  const f = setup(t);
  f.settings({ "event.apexShopEnable": true, "event.apexShopCookie": true });
  delete f.actor.items[16002];
  const item = (await f.preview("event.apexShopCookie")).items[0]!;
  assert.equal(item.status, "unavailable");
  assert.match(item.reason, /盐山金币/);
  await f.execute();
  assert.deepEqual(f.actions, []);
});

test("December claims must not submit an August guess left in the same season", async (t) => {
  const f = setup(t);
  f.settings({ "event.apexEnable": true, "event.apexClaimBet": true });
  Object.assign(f.info, {
    guessMap: { 46: ["old"] },
    guessClaimMap: { 46: { old: false } },
  });
  f.rules.ApexScheduleConf = {
    46: {
      id: 46,
      season: 1,
      round: 2,
      ApexStage: 4,
      serverDate: "2026/08/10",
      endTime: 71100,
    },
    52: {
      id: 52,
      season: 1,
      round: 2,
      ApexStage: 10,
      serverDate: "2026/08/18",
      endTime: 80100,
      endDate: "2026/09/06",
    },
  };
  f.handlers.apex_guessclaim = () => {
    throw new Error("stale claim rejected");
  };
  await f.execute();
  assert.deepEqual(f.actions, []);
  assert.ok(!f.reads.includes("apex_getguesslist"));
  assert.ok(f.logs.some((entry) => entry.includes("超过截止日")));
  assert.equal(
    (await f.preview("event.apexClaimBet")).items[0]?.status,
    "unavailable",
  );
});

test("a false claim flag never authorizes a losing, unknown or ambiguous team", async (t) => {
  const f = setup(t);
  f.settings({ "event.apexEnable": true, "event.apexClaimBet": true });
  for (const pair of [
    [
      { teamId: "a", isWin: false },
      { teamId: "x", isWin: true },
    ],
    [{ teamId: "a" }, { teamId: "x" }],
    [
      { teamId: "a", isWin: true },
      { teamId: "x", isWin: true },
    ],
    [
      { teamId: "x", isWin: true },
      { teamId: "y", isWin: false },
    ],
  ]) {
    f.handlers.apex_getguesslist = () => ({
      apexGuessList: [pair],
      last: true,
    });
    await f.execute();
  }
  assert.deepEqual(f.actions, []);
});

test("winner checks are paged, and expired guesses do not hide a later winning pick", async (t) => {
  const f = setup(t);
  f.settings({ "event.apexEnable": true, "event.apexClaimBet": true });
  Object.assign(f.info.guessMap, { 46: ["old"] });
  Object.assign(f.info.guessClaimMap, { 46: { old: false } });
  Object.assign(f.rules.ApexScheduleConf as object, {
    46: {
      id: 46,
      season: 1,
      round: 2,
      ApexStage: 4,
      serverDate: "2026/08/10",
      endTime: 71100,
    },
    52: {
      id: 52,
      season: 1,
      round: 2,
      ApexStage: 10,
      serverDate: "2026/08/18",
      endTime: 80100,
      endDate: "2026/09/06",
    },
  });
  const pages: unknown[] = [];
  f.handlers.apex_getguesslist = ({ scheduleId, idx }) => {
    assert.equal(scheduleId, 202);
    pages.push(idx);
    return {
      last: idx === 1,
      apexGuessList: [
        [
          { teamId: idx ? "a" : "x", isWin: true },
          { teamId: idx ? "y" : "z", isWin: false },
        ],
      ],
    };
  };
  await f.execute();
  assert.deepEqual(pages, [0, 1]);
  assert.deepEqual(f.actions, [
    { command: "apex_guessclaim", payload: { scheduleId: 202, teamId: "" } },
  ]);
});
