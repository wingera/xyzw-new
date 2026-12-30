import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { commands } from "@xyzw/protocol";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { openDatabase } from "../db/client.js";
import { roles } from "../db/schema/roles.js";
import { users } from "../db/schema/auth.js";
import { iso } from "../plugins/auth.js";
import {
  paused,
  readSettings,
  recordLoginConflict,
  writeSettings,
} from "../modules/roles/settings.js";
import type { Send } from "../modules/game/actions.js";
import { GameFailure } from "./gameFailure.js";
import { daily } from "./daily.js";
import { fallbackGoods, goods, shopKeys } from "./shops.js";
import { knockout, runApex } from "./apex.js";

test("knockout gates guesses at fight time and votes at lock time", () => {
  const slot = (time: string) =>
    knockout(Date.parse("2026-12-14T" + time + "+08:00"));
  assert.equal(slot("17:59:59")?.scheduleId, 202);
  assert.equal(slot("18:00:00")?.vote, false);
  assert.equal(slot("19:00:00"), undefined);
  assert.equal(slot("19:45:00")?.scheduleId, 203);
  assert.equal(slot("21:30:00"), undefined);
  assert.equal(knockout(Date.parse("2027-03-29T09:00:00+08:00")), undefined);
});

test("apex skips settled pairs and eliminated candidates, reads the entire board and confirms one vote", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T11:00:00+08:00"),
  });
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const v = RoleSettingValuesSchema.parse({
    "event.apexEnable": true,
    "event.apexAutoBet": true,
    "event.apexAutoCheer": true,
  });
  const info = {
    resetTime: { day: "261214", season: 1 },
    voteItemCnt: 2,
    guessMap: { 202: ["a"] },
    group: { 202: 2 },
    voteMap: {} as Record<number, Record<string, { cnt: number }>>,
  };
  const team = (teamId: string, cheerCnt: number, isOut = false) => ({
    teamId,
    cheerCnt,
    isOut,
  });
  const calls: string[] = [];
  const send: Send = async (cmd, p) => {
    commands[cmd].payload.parse(p ?? {});
    switch (cmd) {
      case "apex_getroleinfo":
        return { apexRoleInfo: info };
      case "apex_getguesslist":
        return {
          apexGuessList: [
            [team("a", 4), team("b", 8)],
            [team("c", 4), team("d", 5)],
          ],
        };
      case "apex_guess":
        assert.equal(p?.teamId, "d");
        calls.push(cmd);
        info.guessMap[202].push("d");
        return {};
      case "apex_getvotelist":
        return p?.idx === 0
          ? { last: false, apexVoteList: [team("x", 99, true), team("y", 2)] }
          : { last: true, apexVoteList: [team("z", 4)] };
      case "apex_vote":
        assert.equal(p?.teamId, "z");
        calls.push(cmd);
        info.voteMap[8] = { z: { cnt: 1 } };
        info.voteItemCnt--;
        return {};
      default:
        assert.fail(cmd);
    }
  };
  await runApex(db, id, send, () => v);
  await runApex(db, id, send, () => v);
  assert.deepEqual(calls, ["apex_guess", "apex_vote"]);
});

test("all club shop choices have distinct IDs, require funds and stop on uncertain purchase", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const v = RoleSettingValuesSchema.parse(
    Object.fromEntries(shopKeys.map((k) => [k, true])),
  );
  const bought: Record<number, number> = {};
  const calls: number[] = [];
  const dailyTime = Math.floor(Date.now() / 1000);
  const items: Record<number, number> = {
    1019: 1000,
    2101: 1000,
    1035: 1000,
    1038: 1000,
  };
  let fail = true;
  const send: Send = async (cmd, payload) => {
    commands[cmd].payload.parse(payload ?? {});
    if (cmd === "role_getroleinfo")
      return { role: { items, dailyTask: { dailyTime, complete: {} } } };
    if (cmd === "legion_storegoodslist") return { buyGoods: bought };
    assert.equal(cmd, "legion_storebuygoods");
    const n = Number(payload?.id);
    calls.push(n);
    if (fail) throw Error("timeout");
    bought[n] = (bought[n] ?? 0) + 1;
    return {};
  };
  const execute = () =>
    daily(
      db,
      id,
      () => v,
      send,
      () => {},
    );
  await assert.rejects(execute(), /timeout/);
  fail = false;
  items[1038] = 0;
  bought[101] = 1;
  await execute();
  assert.ok(!calls.includes(101) && !calls.includes(201));
  items[1038] = 1000;
  await execute();
  await execute();
  assert.deepEqual(
    [...calls, 101].sort((a, b) => a - b),
    [
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 101, 102, 103, 104, 201, 202, 203,
      204, 205,
    ],
  );
  assert.equal(Object.keys(goods).length, 21);
});

test("only verified black market goods are eligible for one fallback purchase", async (t) => {
  for (const [item, expected] of [
    ["bronze", 1],
    ["wood", null],
    ["iron", 5],
    ["stone", 4],
    ["gold", 2],
    ["platinum", 3],
    ["recruit", 6],
    ["redShard", 7],
    ["orangeShard", 8],
    ["purpleShard", 9],
    ["nightmare", 10],
    ["rod", 11],
    ["goldRod", 12],
    ["arenaTicket", 13],
    ["whiteJade", 14],
    ["colorJade", 15],
    ["wrench", 16],
  ] as const) {
    const { db, id } = setup();
    t.after(() => db.$client.close());
    const extra =
      item !== "bronze" &&
      item !== "wood" &&
      item !== "stone" &&
      item !== "iron"
        ? item
        : null;
    const v = RoleSettingValuesSchema.parse({
      "daily.blackMarket": true,
      "daily.blackMarketFallbackBuy": true,
      "daily.blackMarketFallbackItem": extra ? "wood" : item,
    });
    let count = 0;
    const dailyTime = Math.floor(Date.now() / 1000);
    const send: Send = async (cmd, payload) => {
      commands[cmd].payload.parse(payload ?? {});
      if (cmd === "system_getdatabundlever")
        return { dataBundleVer: "da6870e190" };
      if (cmd === "role_getroleinfo")
        return {
          role: {
            diamond:
              10000 - count * Math.round((fallbackGoods[item]?.[1] ?? 0) * 0.5),
            levelId: 100,
            dailyTask: { dailyTime, complete: { 12: count } },
          },
        };
      if (cmd === "store_getpurchase")
        return { purchaseCnt: 0, purchaseItemList: [] };
      if (cmd === "store_goodslist")
        return {
          goodsList: {
            [String(expected)]: { buy_quantity: count, discount: 0.5 },
          },
        };
      assert.equal(cmd, "store_buy");
      assert.equal(payload?.goodsId, expected);
      count++;
      return {};
    };
    for (let i = 0; i < 2; i++)
      await daily(
        db,
        id,
        () => v,
        send,
        () => {},
        undefined,
        async () => {
          throw new Error("offline");
        },
        () =>
          extra
            ? {
                "daily.blackMarketFallbackItem": { item: extra, maxCost: 2500 },
              }
            : {},
      );
    assert.equal(count, expected === null ? 0 : 1);
  }
});

function setup() {
  const db = openDatabase(":memory:"),
    id = randomUUID(),
    userId = randomUUID();
  db.insert(users)
    .values({
      id: userId,
      username: "tester",
      usernameKey: "tester",
      passwordHash: randomUUID(),
      email: "one@example.org",
      createdAt: iso(),
    })
    .run();
  db.insert(roles)
    .values({
      id,
      userId,
      name: "A",
      server: "1",
      encrypted: randomUUID(),
      createdAt: iso(),
    })
    .run();
  return { db, id };
}

test("club registrations check leadership, time, phase and confirmation before a repeat", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-12T17:30:00+08:00"),
  });
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "club.saltWarSignup": true,
    "club.peachSignup": true,
  });
  const group = {
    id: 7,
    members: { 10: { job: 0 } },
    signUp: {} as Record<string, boolean>,
    statistics: {} as Record<string, number>,
  };
  const writes: string[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    const now = Math.floor(Date.now() / 1000);
    switch (command) {
      case "role_getroleinfo":
        return {
          role: {
            roleId: 10,
            legionId: 7,
            dailyTask: { dailyTime: now, complete: {} },
          },
        };
      case "legion_getinfo":
        return { info: group };
      case "legion_getpayloadlegioninfo":
        return { legion: group };
      case "legion_getbattlefield":
        return {
          info: {
            phase: "week",
            signupStartTime: now - 1,
            signupEndTime: now + 1,
          },
        };
      case "legion_signup":
        group.signUp.week = true;
        break;
      case "legion_payloadsignup":
        group.statistics["payload:war:sign:up"] = 261213;
        break;
      default:
        throw new Error(command);
    }
    writes.push(command);
    return {};
  };
  const execute = () =>
    daily(
      db,
      id,
      () => settings,
      send,
      () => {},
    );
  await execute();
  assert.equal(writes.length, 0);
  group.members[10].job = 2;
  await execute();
  await execute();
  t.mock.timers.tick(86400000);
  await execute();
  await execute();
  assert.deepEqual(writes, ["legion_signup", "legion_payloadsignup"]);
});

test("daily helpers honour expired clocks, purchased passes, study progress and the selected dream hero", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T08:00:00+08:00"),
  });
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "living.weeklyQuiz": true,
    "living.refillJarClock": true,
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerPass": true,
    "dungeon.dreamEnable": true,
    "dungeon.dreamAutoClear": true,
  });
  const now = Math.floor(Date.now() / 1000);
  const role = {
    levelId: 4000,
    dailyTask: { dailyTime: now, complete: {} },
    study: { beginTime: now, maxCorrectNum: 0 },
    bottleHelpers: { helperStopTime: 0 },
    dungeon: {
      beginTime: now,
      id: 2,
      currMerchantId: 0,
      activeHeroId: 101,
      battleTeam: { 0: { heroId: 101, hp: 2 } },
    },
  };
  const evoTower = {
    towerId: 1,
    orderPassReward: {} as Record<string, boolean>,
  };
  const writes: string[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "role_getroleinfo":
        return { role };
      case "evotower_getinfo":
        return { evoTower };
      case "activity_get":
        return {
          activity: { warOrderActivityInfo: { 1003: { purchased: true } } },
        };
      case "evotower_claimorderpassdailyreward":
        evoTower.orderPassReward["261214"] = true;
        break;
      case "bottlehelper_getinfo":
        return { role: { bottleHelpers: role.bottleHelpers } };
      case "bottlehelper_start":
        role.bottleHelpers.helperStopTime = now + 600;
        break;
      case "fight_startdungeon":
        role.dungeon.id++;
        role.dungeon.currMerchantId = 1;
        break;
      case "study_startgame":
        return {
          role: { study: { id: 1 } },
          questionList: [{ id: 1, question: "Example" }],
        };
      case "study_answer":
        assert.deepEqual(payload?.option, [2]);
        role.study.maxCorrectNum = 1;
        break;
      case "study_claimreward":
        assert.equal(payload?.rewardId, 1);
        break;
      default:
        throw new Error(command);
    }
    writes.push(command);
    return {};
  };
  const execute = () =>
    daily(
      db,
      id,
      () => settings,
      send,
      () => {},
      new Map([["example", 2]]),
    );
  await execute();
  await execute();
  assert.deepEqual(writes, [
    "bottlehelper_start",
    "evotower_claimorderpassdailyreward",
    "fight_startdungeon",
    "study_answer",
    "study_claimreward",
  ]);
});

test("daily progress and per-day reservations bound consumption", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.recruitEnable": true,
    "daily.recruitTimes": "5",
    "daily.arena": true,
    "daily.friendGold": true,
    "daily.shareOnce": true,
    "daily.dailyDeal": true,
    "treasure.claimWelfare": true,
    "dungeon.lampSweepFree": true,
    "event.gachaWorkshop": true,
  });
  const calls: string[] = [];
  let balance = 10,
    boxes = 10,
    boxDone = 2;
  let discountState = 2;
  const dailyTime = Math.floor(Date.now() / 1000);
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    calls.push(command);
    if (command === "role_getroleinfo")
      return {
        role: {
          diamond: 0,
          gold: 0,
          items: { 2005: boxes, 1001: balance },
          dailyTask: {
            dailyTime,
            complete: { 2: -1, 3: 3, 4: 2, 7: boxDone, 13: 1 },
          },
          statistics: { "gacha:free": dailyTime },
          statisticsTime: { "genie:daily:free:1": dailyTime },
        },
      };
    if (command === "discount_getdiscountinfo")
      return { discountList: [{ discountId: 1, discountState }] };
    if (command === "discount_claimreward") discountState = 3;
    if (command === "collection_goodslist")
      return { storeInfo: { freeRewardTime: 0 } };
    if (command === "collection_claimfreereward")
      return { storeInfo: { freeRewardTime: dailyTime } };
    if (command === "item_openbox") {
      assert.equal(payload?.number, 10);
      boxes -= 10;
      boxDone += 10;
    }
    if (command === "hero_recruit" && payload?.recruitType === 1) balance--;
    if (command === "hero_recruit") assert.equal(payload?.recruitNumber, 1);
    if (command === "genie_sweep") assert.notEqual(payload?.genieId, 1);
    return {};
  };
  for (let i = 0; i < 2; i++)
    await daily(
      db,
      id,
      () => settings,
      send,
      () => {},
      undefined,
      async () => {
        throw new Error("offline");
      },
    );
  assert.deepEqual(calls, [
    "role_getroleinfo",
    "discount_getdiscountinfo",
    "discount_claimreward",
    "discount_getdiscountinfo",
    "collection_goodslist",
    "collection_claimfreereward",
    "role_getroleinfo",
    "item_openbox",
    "role_getroleinfo",
    "hero_recruit",
    "role_getroleinfo",
    "hero_recruit",
    "role_getroleinfo",
    "hero_recruit",
    "role_getroleinfo",
    "genie_sweep",
    "genie_sweep",
    "genie_sweep",
    "role_getroleinfo",
    "system_getdatabundlever",
    "role_getroleinfo",
    "system_getdatabundlever",
  ]);
});

test("server counters reduce boss attempts and restore the original formation on failure", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const values = RoleSettingValuesSchema.parse({
    "club.bossEnable": true,
    "club.bossTimes": "4",
    "club.bossFormation": "2",
  });
  let team = 3,
    fights = 0;
  const stamp = Math.floor(Date.now() / 1000);
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    if (command === "role_getroleinfo")
      return {
        role: {
          dailyTask: { dailyTime: stamp, complete: {} },
          statistics: { "legion:boss": 2 },
          statisticsTime: { "legion:boss": stamp },
        },
      };
    if (command === "presetteam_getinfo")
      return { presetTeamInfo: { useTeamId: team } };
    if (command === "presetteam_saveteam") team = Number(payload?.teamId);
    if (command === "fight_startlegionboss") {
      assert.equal(team, 2);
      if (++fights === 2) throw new Error("interrupted");
    }
    return {};
  };
  await assert.rejects(
    daily(
      db,
      id,
      () => values,
      send,
      () => {},
    ),
    /interrupted/,
  );
  assert.equal(team, 3);
  await daily(
    db,
    id,
    () => values,
    send,
    () => {},
  );
  assert.equal(fights, 2);
});

test("missing task day and counters cannot trigger daily spending", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const v = RoleSettingValuesSchema.parse({
    "daily.recruitEnable": true,
    "daily.arena": true,
    "daily.openBoxes3": true,
  });
  const calls: string[] = [];
  await daily(
    db,
    id,
    () => v,
    async (cmd) => {
      calls.push(cmd);
      return { role: {} };
    },
    () => {},
  );
  assert.deepEqual(calls, ["role_getroleinfo"]);
});

test("black market checks Friday noon, in-game selections and confirmed daily progress", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-18T11:59:59+08:00"),
  });
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const v = RoleSettingValuesSchema.parse({
    "daily.blackMarket": true,
    "daily.blackMarketFridayNoon": true,
  });
  let purchaseCnt = 0,
    queries = 0,
    purchases = 0,
    done = 0;
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "role_getroleinfo":
        return {
          role: {
            dailyTask: {
              dailyTime: Math.floor(Date.now() / 1000),
              complete: { 12: done },
            },
          },
        };
      case "store_getpurchase":
        queries++;
        return {
          purchaseCnt,
          purchaseItemList: purchaseCnt ? [{ itemId: 2002, discount: 7 }] : [],
        };
      case "store_purchase":
        purchases++;
        if (purchases === 2) done = 1;
        return {};
      case "system_getdatabundlever":
        return {};
      default:
        throw new Error("Unexpected command");
    }
  };
  const execute = () =>
    daily(
      db,
      id,
      () => v,
      send,
      () => {},
    );
  await execute();
  assert.equal(queries, 0);
  t.mock.timers.tick(1000);
  await execute();
  assert.deepEqual([queries, purchases], [1, 0]);
  purchaseCnt = 1;
  await assert.rejects(execute(), /purchase not confirmed/);
  await execute();
  assert.equal(purchases, 1);
  t.mock.timers.tick(86400000);
  await execute();
  await execute();
  assert.equal(purchases, 2);
});

test("monthly fishing supersedes normal fishing, follows the daily target and stops on opt-out", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-02T11:00:00+08:00"),
  });
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const values = RoleSettingValuesSchema.parse({
    "living.normalFish": true,
    "living.normalFishMonthly": true,
  });
  const batches: number[] = [];
  let fish = 5;
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "role_getroleinfo":
        return {
          role: {
            diamond: 0,
            gold: 0,
            items: { 1011: 320 - fish },
            dailyTask: {
              dailyTime: Math.floor(Date.now() / 1000),
              complete: {},
            },
          },
        };
      case "activity_get":
        return {
          activity: {
            myMonthInfo: { 2: { num: fish } },
            myArenaInfo: { num: 0 },
          },
        };
      case "artifact_lottery": {
        const n = Number(payload?.lotteryNumber);
        batches.push(n);
        fish += n;
        if (batches.length === 3) values["living.normalFishMonthly"] = false;
        return {};
      }
      default:
        throw new Error("Unexpected command");
    }
  };
  const execute = () =>
    daily(
      db,
      id,
      () => values,
      send,
      () => {},
    );
  await execute();
  assert.deepEqual(batches, [10, 6]);
  assert.equal(fish, 21);
  await execute();
  assert.equal(batches.length, 2);
  t.mock.timers.tick(2 * 86400000);
  await execute();
  assert.deepEqual(batches, [10, 6, 10]);
  values["living.normalFishMonthly"] = true;
  await execute();
  assert.equal(batches.length, 3);
});

test("dream shop uses selected indices, descending positions and the Shanghai day", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-13T23:59:00+08:00"),
  });
  const v = RoleSettingValuesSchema.parse({
    "dungeon.dreamEnable": true,
    "dungeon.dreamBuyGoldItems": true,
    "dungeon.dream.j.stone": true,
    "dungeon.dream.m.goldBox": true,
    "dungeon.dream.s.redShard": true,
  });
  const merchant: Record<number, number[]> = {
    1: [0, 3, 0, 5],
    2: [3, 1],
    3: [4, 3, 7],
  };
  const orders: number[][] = [];
  let levelId = 3999,
    confirmed = true;
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    if (command === "role_getroleinfo")
      return {
        role: {
          levelId,
          dungeon: {
            beginTime: Date.parse("2026-12-13T12:00:00+08:00") / 1000,
            merchant,
          },
        },
      };
    assert.equal(command, "dungeon_buymerchant");
    const shop = Number(payload?.id),
      pos = Number(payload?.pos),
      index = Number(payload?.index);
    assert.equal(merchant[shop]?.[pos], index);
    orders.push([shop, index, pos]);
    if (confirmed) merchant[shop]!.splice(pos, 1);
    return {};
  };
  const execute = () =>
    daily(
      db,
      id,
      () => v,
      send,
      () => {},
    );
  await execute();
  assert.equal(orders.length, 0);
  levelId = 4000;
  await execute();
  assert.deepEqual(orders, [
    [1, 5, 3],
    [1, 0, 2],
    [1, 0, 0],
    [2, 3, 0],
    [3, 7, 2],
    [3, 4, 0],
  ]);
  merchant[1] = [0, 0];
  await execute();
  assert.equal(orders.length, 6);
  t.mock.timers.tick(60000);
  confirmed = false;
  await assert.rejects(execute(), /purchase not confirmed/);
  await execute();
  assert.equal(orders.length, 7);
  t.mock.timers.tick(86400000);
  await execute();
  assert.equal(orders.length, 7);
  t.mock.timers.tick(86400000);
  v["dungeon.dreamEnable"] = false;
  await execute();
  assert.equal(orders.length, 7);
});

test("tower validates progress, collects each chapter once and restores the team", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const v = RoleSettingValuesSchema.parse({
    "dungeon.weirdTowerEnable": true,
    "dungeon.weirdTowerClimb": true,
    "dungeon.weirdTowerFormation": "4",
    "dungeon.weirdTowerBox": true,
  });
  let active = 1,
    fights = 0,
    claims = 0,
    stale = false;
  const receipts: string[] = [];
  const evoTower = { towerId: 9, energy: 2, rewardTowerId: 0 };
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "role_getroleinfo":
        return { role: {} };
      case "presetteam_getinfo":
        return { presetTeamInfo: { useTeamId: active } };
      case "presetteam_saveteam":
        active = Number(payload?.teamId);
        break;
      case "evotower_getinfo":
        return { evoTower };
      case "evotower_readyfight":
        assert.equal(active, 4);
        return { battleData: { id: fights + 1 } };
      case "evotower_fight":
        assert.equal(payload?.isSkip, false);
        assert.equal(active, 4);
        fights++;
        if (!stale) {
          evoTower.energy--;
          evoTower.towerId++;
        }
        break;
      case "evotower_claimreward":
        claims++;
        evoTower.rewardTowerId++;
        break;
      default:
        throw new Error("Unexpected command");
    }
    return {};
  };
  const execute = () =>
    daily(
      db,
      id,
      () => v,
      send,
      (message) => receipts.push(message),
    );
  await execute();
  assert.ok(receipts.some((row) => /章节宝箱：已回读确认 1 次/.test(row)));
  assert.ok(receipts.some((row) => /爬塔：已回读确认 2 次/.test(row)));
  await execute();
  assert.deepEqual([active, fights, claims], [1, 2, 1]);
  stale = true;
  evoTower.energy = 5;
  receipts.length = 0;
  v["dungeon.weirdTowerKey"] = true;
  await assert.rejects(execute(), /energy not confirmed/);
  assert.deepEqual([active, fights, claims], [1, 3, 1]);
  assert.ok(receipts.some((row) => /爬塔：本次操作结果未确认/.test(row)));
  assert.ok(
    receipts.some((row) => /免费钥匙：前序操作中止，本项未执行/.test(row)),
  );
  v["dungeon.weirdTowerKey"] = false;
  v["dungeon.weirdTowerClimb"] = false;
  await execute();
  assert.equal(fights, 3);
});

test("3h5m hangup waits for 11,100 seconds and the enabled parent switch", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T12:00:00+08:00"),
  });
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const v = RoleSettingValuesSchema.parse({
    "daily.hangupDuration": "3h5m",
    "daily.claimHangup": true,
  });
  const lastTime = Date.now() / 1000 - 11099;
  const calls: string[] = [];
  const send: Send = async (command) => {
    if (command === "role_getroleinfo")
      return {
        role: {
          hangUp: { lastTime },
          dailyTask: { dailyTime: lastTime, complete: {} },
        },
      };
    calls.push(command);
    return {};
  };
  const run = () =>
    daily(
      db,
      id,
      () => v,
      send,
      () => {},
    );
  await run();
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1000);
  v["daily.claimHangup"] = false;
  await run();
  assert.deepEqual(calls, []);
  v["daily.claimHangup"] = true;
  await run();
  assert.deepEqual(calls, ["system_claimhangupreward"]);
});

test("20 and 60 minute conflict cooldowns expire independently of manual and arena pauses", (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T20:45:00+08:00"),
  });
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const role = { id, createdAt: iso() };
  for (const minutes of ["20", "60"] as const) {
    writeSettings(db, role, {
      values: {
        "login.kickReconnectDelay": minutes,
        "login.noKickArenaWindow": false,
      },
    });
    const until = Date.now() + Number(minutes) * 60000;
    assert.equal(recordLoginConflict(db, role), iso(until));
    const state = readSettings(db, role);
    assert.equal(paused(state, until - 1), true);
    assert.equal(paused(state, until), false);
    assert.equal(
      paused({ ...state, pausedUntil: iso(until + 1000) }, until),
      true,
    );
    if (minutes === "60") {
      state.values["login.noKickArenaWindow"] = true;
      assert.equal(paused(state, until), true);
      assert.equal(paused(state, until + 15 * 60000), false);
    }
  }
});

test("the three cash purchases and automatic mail deletion are inert even if imported as enabled", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const disabled = [
    "treasure.buyPack1",
    "treasure.buyPack6",
    "treasure.buyPack18",
    "other.deleteMail",
  ];
  const settings = RoleSettingValuesSchema.parse(
    Object.fromEntries(disabled.map((k) => [k, true])),
  );
  const sent: string[] = [],
    warnings: string[] = [];
  await daily(
    db,
    id,
    () => settings,
    async (cmd) => {
      sent.push(cmd);
      return {
        role: {
          dailyTask: { dailyTime: Math.floor(Date.now() / 1000), complete: {} },
        },
      };
    },
    (s, level) => {
      if (level === "warn") warnings.push(s);
    },
  );
  assert.deepEqual(sent, ["role_getroleinfo"]);
  assert.ok(disabled.every((k) => warnings.some((s) => s.includes(k))));
});

test("a verified legacy unlock gate avoids unavailable queries without claiming or reserving", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.claimGongfa": true,
    "daily.gongfaRaiseCap": true,
    "other.claimMail": true,
  });
  const role = {
    levelId: 8000,
    lord: { level: 6000 },
    legacy: {},
    dailyTask: { dailyTime: Math.floor(Date.now() / 1000), complete: {} },
  };
  const calls: string[] = [],
    logs: string[] = [];
  const send: Send = async (cmd) => {
    calls.push(cmd);
    if (cmd === "role_getroleinfo") return { role };
    if (cmd === "system_getdatabundlever") return { dataBundleVer: "current" };
    if (cmd === "legacy_getinfo") return { roleLegacy: { hangUpBeginTime: 0 } };
    if (cmd === "mail_claimallattachment") return {};
    assert.fail(cmd);
  };
  const run = (version = "current") =>
    daily(
      db,
      id,
      () => settings,
      send,
      (msg) => logs.push(msg),
      undefined,
      async () => ({
        COMMIT_ID: version,
        ModuleConf: {
          10139: {
            type: 10139,
            name: "梦魇遗物",
            condition: [
              { type: 2, value: 6000 },
              { type: 1, value: 8001 },
            ],
          },
        },
      }),
    );
  await run();
  assert.deepEqual(calls, [
    "role_getroleinfo",
    "system_getdatabundlever",
    "mail_claimallattachment",
  ]);
  assert.ok(logs.some((m) => m.includes("8001")));
  calls.length = 0;
  await run("other");
  assert.ok(calls.includes("legacy_getinfo"));
  calls.length = 0;
  role.levelId = 8001;
  await run();
  assert.ok(calls.includes("legacy_getinfo"));
  assert.ok(!calls.includes("system_getdatabundlever"));
});

test("claimHangup5 runs despite claimHangup interval, empty chests skip without locking, and rejected legacy skips cleanly", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.claimHangup": true,
    "daily.claimHangup5": true,
    "daily.hangupDuration": "8h5m",
    "daily.openBoxes3": true,
    "daily.openBoxType": "diamond",
    "daily.claimGongfa": true,
    "daily.gongfaRaiseCap": true,
    "other.claimMail": true,
  });
  const nowSec = Math.floor(Date.now() / 1000);
  let chests = 0;
  let hangupClaims = 0;
  let mailClaims = 0;
  const complete: Record<string, number> = { 5: 4 };
  let hangLastTime = nowSec - 60;
  const warnings: string[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    if (command === "role_getroleinfo") {
      return {
        role: {
          diamond: 0,
          gold: 0,
          items: { 2005: chests },
          hangUp: { lastTime: hangLastTime },
          dailyTask: { dailyTime: nowSec, complete },
        },
      };
    }
    if (command === "system_claimhangupreward") {
      hangupClaims++;
      hangLastTime = Math.floor(Date.now() / 1000);
      complete[5] = -1;
      return {};
    }
    if (command === "legacy_getinfo") {
      throw new GameFailure("游戏服务拒绝请求（模块未开启）", true);
    }
    if (command === "item_openbox") {
      const n = Number(payload?.number ?? 0);
      chests -= n;
      complete[7] = (complete[7] ?? 0) + n;
      return {};
    }
    if (command === "mail_claimallattachment") {
      mailClaims++;
      return {};
    }
    return {};
  };
  await daily(
    db,
    id,
    () => settings,
    send,
    (msg, level) => {
      if (level === "warn") warnings.push(msg);
    },
    undefined,
    undefined,
    () => ({ "daily.woodenChestBatchSize": 3 }),
    async () => {},
  );
  assert.equal(hangupClaims, 1);
  assert.equal(mailClaims, 1);
  assert.equal(
    warnings.filter((w) => w.includes("游戏服务拒绝请求（模块未开启）")).length,
    2,
  );
  // Under default 10-batch mode, stock < 10 skips without reserving; reaching 10 opens a full batch.
  chests = 2;
  await daily(
    db,
    id,
    () => settings,
    send,
    () => {},
    undefined,
    undefined,
    undefined,
    async () => {},
  );
  assert.equal(chests, 2);
  chests = 10;
  await daily(
    db,
    id,
    () => settings,
    send,
    () => {},
    undefined,
    undefined,
    undefined,
    async () => {},
  );
  assert.equal(chests, 0);
});

test("daily.openBoxes3 falls back to single chest openings when opted out to 3 and multi-box number is rejected", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "wood",
  });
  const nowSec = Math.floor(Date.now() / 1000);
  let chests = 10;
  const numbers: number[] = [];
  const warnings: string[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    if (command === "role_getroleinfo") {
      return {
        role: {
          diamond: 0,
          gold: 0,
          items: { 2001: chests },
          dailyTask: { dailyTime: nowSec, complete: {} },
        },
      };
    }
    if (command === "item_openbox") {
      const n = Number(payload?.number);
      numbers.push(n);
      if (n !== 1 && n !== 10) {
        throw new GameFailure("游戏服务拒绝请求（错误码 9999999）", true);
      }
      chests -= n;
      return {};
    }
    return {};
  };
  await daily(
    db,
    id,
    () => settings,
    send,
    (msg, level) => {
      if (level === "warn") warnings.push(msg);
    },
    undefined,
    undefined,
    () => ({ "daily.woodenChestBatchSize": 3 }),
    async () => {},
  );
  assert.deepEqual(numbers, [3, 1, 1, 1]);
  assert.equal(chests, 7);
  assert.ok(warnings.some((w) => w.includes("错误码 9999999")));
});

test("rejected chest readback cannot replay the write or continue the batch", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const v = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "wood",
    "daily.friendGold": true,
  });
  const dailyTime = Math.floor(Date.now() / 1000);
  const writes: string[] = [];
  const send: Send = async (cmd) => {
    if (cmd === "role_getroleinfo") {
      if (writes.length)
        throw new GameFailure("游戏服务拒绝请求（错误码 400122）", true);
      return {
        role: {
          gold: 0,
          diamond: 0,
          items: { 2001: 10 },
          dailyTask: { dailyTime, complete: {} },
        },
      };
    }
    writes.push(cmd);
    return {};
  };
  await assert.rejects(
    daily(
      db,
      id,
      () => v,
      send,
      () => {},
    ),
    GameFailure,
  );
  assert.deepEqual(writes, ["item_openbox"]);
});

test("a rejected batch whose inventory changed cannot fall back to single opens", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "wood",
    "daily.friendGold": true,
  });
  const dailyTime = Math.floor(Date.now() / 1000);
  let stock = 40;
  const writes: string[] = [];
  const send: Send = async (command) => {
    if (command === "role_getroleinfo")
      return {
        role: {
          dailyTask: { dailyTime, complete: {} },
          gold: 0,
          diamond: 0,
          items: { 2001: stock },
        },
      };
    writes.push(command);
    if (command === "item_openbox") {
      stock--;
      throw new GameFailure("游戏服务拒绝请求（错误码 9999999）", true);
    }
    return {};
  };
  await assert.rejects(
    daily(
      db,
      id,
      () => settings,
      send,
      () => {},
      undefined,
      undefined,
      () => ({ "daily.woodenChestBatchSize": 3 }),
    ),
  );
  assert.deepEqual(writes, ["item_openbox"]);
});

test("already completed chest progress on the fresh preflight prevents spending and reservation", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "wood",
  });
  const dailyTime = Math.floor(Date.now() / 1000);
  let reads = 0;
  const send: Send = async (command) => {
    assert.equal(command, "role_getroleinfo");
    return {
      role: {
        dailyTask: { dailyTime, complete: { 7: ++reads === 1 ? 0 : 3 } },
        gold: 0,
        diamond: 0,
        items: { 2001: 40 },
      },
    };
  };
  await daily(
    db,
    id,
    () => settings,
    send,
    () => {},
  );
  assert.equal(reads, 2);
  assert.equal(
    db.$client.prepare("select count(*) from daily_actions").pluck().get(),
    0,
  );
});

test("ten-chest batch is the default for wood and bronze boxes, skips under 10, and confirms once", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "wood",
  });
  let stock = 9,
    done = 2;
  const writes: number[] = [];
  const dailyTime = Math.floor(Date.now() / 1000);
  const send: Send = async (cmd, body) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          gold: 0,
          diamond: 0,
          items: { 2001: stock, 2002: stock },
          dailyTask: { dailyTime, complete: { 7: done } },
        },
      };
    if (cmd === "system_getdatabundlever") return {};
    assert.equal(cmd, "item_openbox");
    assert.equal(body?.number, 10);
    writes.push(Number(body.number));
    stock -= 10;
    done += 10;
    return {};
  };
  const run = () =>
    daily(
      db,
      id,
      () => settings,
      send,
      () => {},
    );
  await run();
  assert.equal(writes.length, 0);
  stock = 45;
  await run();
  await run();
  assert.deepEqual(writes, [10]);
  assert.equal(stock, 35);
  assert.equal(done, 12);

  // Bronze chests also default to 10-at-a-time when stock >= 10.
  const b = setup();
  t.after(() => b.db.$client.close());
  const bronzeSettings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "bronze",
  });
  let bronzeStock = 25,
    bronzeDone = 0;
  const bronzeWrites: Array<{ itemId: number; number: number }> = [];
  await daily(
    b.db,
    b.id,
    () => bronzeSettings,
    async (cmd, body) => {
      if (cmd === "role_getroleinfo")
        return {
          role: {
            gold: 0,
            diamond: 0,
            items: { 2002: bronzeStock },
            dailyTask: { dailyTime, complete: { 7: bronzeDone } },
          },
        };
      if (cmd === "system_getdatabundlever") return {};
      assert.equal(cmd, "item_openbox");
      bronzeWrites.push({
        itemId: Number(body?.itemId),
        number: Number(body?.number),
      });
      bronzeStock -= Number(body?.number);
      bronzeDone += Number(body?.number);
      return {};
    },
    () => {},
  );
  assert.deepEqual(bronzeWrites, [{ itemId: 2002, number: 10 }]);
  assert.equal(bronzeStock, 15);
});

test("changing the batch option during preflight aborts, and explicit opt-out 3 restores exact remaining opening", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "wood",
  });
  const dailyTime = Math.floor(Date.now() / 1000);
  const writes: number[] = [];
  let reads = 0,
    batch10 = true,
    stock = 20;
  const send: Send = async (cmd, payload) => {
    if (cmd === "role_getroleinfo") {
      if (++reads === 2) batch10 = false;
      return {
        role: {
          diamond: 0,
          gold: 0,
          items: { 2001: 33, 2003: stock },
          dailyTask: { dailyTime, complete: { 7: 2 } },
        },
      };
    }
    if (cmd === "system_getdatabundlever") return {};
    assert.equal(cmd, "item_openbox");
    writes.push(Number(payload?.number));
    stock -= Number(payload?.number);
    return {};
  };
  const run = () =>
    daily(
      db,
      id,
      () => settings,
      send,
      () => {},
      undefined,
      undefined,
      () => (batch10 ? {} : { "daily.woodenChestBatchSize": 3 }),
    );
  await assert.rejects(run(), /Chest plan changed/);
  assert.deepEqual(writes, []);
  batch10 = false;
  settings["daily.openBoxType"] = "gold";
  await run();
  assert.deepEqual(writes, [1]);
});

test("a refused default 10-chest batch is never split or retried", async (t) => {
  const { db, id } = setup();
  t.after(() => db.$client.close());
  const settings = RoleSettingValuesSchema.parse({
    "daily.openBoxes3": true,
    "daily.openBoxType": "wood",
  });
  const dailyTime = Math.floor(Date.now() / 1000);
  const writes: number[] = [];
  const send: Send = async (cmd, payload) => {
    if (cmd === "role_getroleinfo")
      return {
        role: {
          diamond: 0,
          gold: 0,
          items: { 2001: 120 },
          dailyTask: { dailyTime, complete: {} },
        },
      };
    writes.push(Number(payload?.number));
    throw new GameFailure(
      "游戏服务拒绝请求（宝箱数量不符合要求，错误码 400122）",
      true,
    );
  };
  const run = () =>
    daily(
      db,
      id,
      () => settings,
      send,
      () => {},
    );
  assert.match((await run()) ?? "", /400122/);
  await run();
  assert.deepEqual(writes, [10]);
});
