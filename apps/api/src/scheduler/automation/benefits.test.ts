import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { commands } from "@xyzw/protocol";
import { dailyActions } from "../../db/schema/game.js";
import type { Send } from "../../modules/game/actions.js";
import { automationFixture } from "../../test/automation.js";
import { daily } from "../daily.js";
import { GameFailure } from "../gameFailure.js";
import { runProgress } from "../progress.js";
import { benefitKeys } from "./benefits.js";
import { runExtras } from "./extras.js";
import { refillJar } from "./freeClaims.js";
import { reserveOnce } from "./reservation.js";

function setup(t: TestContext) {
  const f = automationFixture(t, "2026-12-30T04:00:00+08:00");
  const now = () => Math.floor(Date.now() / 1000);
  const settings = RoleSettingValuesSchema.parse({
    "daily.loginReward": true,
    "daily.dailyDeal": true,
    "daily.welfareCard": true,
    "treasure.claimWelfare": true,
    "living.refillJarClock": true,
  });
  const role = {
    ...f.actor,
    signInReward: { 4: -now() },
    cardTime: { 1: { lastClaimTime: now() - 86400 } },
  };
  const storeInfo = { freeRewardTime: now() - 86400 };
  const discount = { discountId: 1, discountState: 2 };
  const bottleHelpers = { helperStopTime: 0 };
  const calls: string[] = [];
  const send: Send = async (cmd, payload) => {
    commands[cmd].payload.parse(payload ?? {});
    calls.push(cmd);
    switch (cmd) {
      case "role_getroleinfo":
        return { role: structuredClone(role) };
      case "system_signinreward":
        role.signInReward[4] = now();
        return { role: { signInReward: { ...role.signInReward } } };
      case "discount_getdiscountinfo":
        return { discountList: [{ ...discount }] };
      case "discount_claimreward":
        assert.deepEqual(payload, { discountId: 1 });
        discount.discountState = 3;
        return { reward: [] };
      case "card_claimreward":
        assert.deepEqual(payload, { cardId: 1 });
        role.cardTime[1].lastClaimTime = now();
        return { role: { cardTime: structuredClone(role.cardTime) } };
      case "collection_goodslist":
        return { storeInfo: { ...storeInfo } };
      case "collection_claimfreereward":
        storeInfo.freeRewardTime = now();
        return { storeInfo: { ...storeInfo } };
      case "bottlehelper_getinfo":
        return { role: { bottleHelpers: { ...bottleHelpers } } };
      case "bottlehelper_start":
        assert.deepEqual(payload, { bottleType: -1 });
        bottleHelpers.helperStopTime = now() + 8 * 3600;
        return {};
      default:
        assert.fail(cmd);
    }
  };
  const run = (issue: Send = send) =>
    daily(f.db, f.role.id, () => settings, issue, (text) => f.logs.push(text));
  const attempts = () => f.db.select().from(dailyActions).all().map((r) => r.key).sort();
  return { ...f, run, calls, send, extraSend: f.send, settings, storeInfo, discount, bottleHelpers, now, attempts, player: role };
}

test("four H5 reward receipts are independently verified before later profile throttling", async (t) => {
  const f = setup(t);
  f.settings["other.claimHangupMilestone"] = true;
  let profiles = 0;
  await assert.rejects(f.run(async (cmd, payload) => {
    if (cmd === "role_getroleinfo" && ++profiles > 1)
      throw new GameFailure("游戏服务拒绝请求（操作太快，请稍后再试）", true);
    return f.send(cmd, payload);
  }), /操作太快/);
  assert.deepEqual(f.attempts(), [...benefitKeys].sort());
  assert.equal(f.logs.filter((m) => m.includes("已确认领取")).length, 4);
  assert.ok(f.calls.includes("bottlehelper_start"));
  f.settings["other.claimHangupMilestone"] = false;
  f.calls.length = 0;
  await f.run();
  assert.deepEqual(f.calls, ["role_getroleinfo", "bottlehelper_getinfo"]);
});

test("manually claimed H5 benefits and a still-running timer cause no writes or reservations", async (t) => {
  const f = setup(t);
  f.player.signInReward[4] = f.now();
  f.discount.discountState = 3;
  f.player.cardTime[1].lastClaimTime = f.now();
  f.storeInfo.freeRewardTime = f.now();
  f.bottleHelpers.helperStopTime = f.now() + 500;
  await f.run();
  assert.deepEqual(f.calls, [
    "role_getroleinfo", "discount_getdiscountinfo", "collection_goodslist", "bottlehelper_getinfo",
  ]);
  assert.deepEqual(f.attempts(), []);
});

test("duplicate discount rows, a malformed card and missing store or jar data cannot trigger writes", async (t) => {
  const f = setup(t);
  await f.run(async (cmd, payload) => {
    if (cmd === "role_getroleinfo") return { role: { ...f.player, cardTime: "?" } };
    if (cmd === "discount_getdiscountinfo") return { discountList: [f.discount, f.discount] };
    if (cmd === "collection_goodslist" || cmd === "bottlehelper_getinfo") return {};
    return f.send(cmd, payload);
  });
  assert.deepEqual(f.calls, ["system_signinreward"]);
  assert.deepEqual(f.attempts(), ["daily.loginReward"]);
});

test("an unverified free receipt is reported, isolated and never replayed", async (t) => {
  const f = setup(t);
  let writes = 0;
  const result = await f.run(async (cmd, payload) => {
    if (cmd === "discount_claimreward") {
      writes++;
      return {};
    }
    return f.send(cmd, payload);
  });
  assert.match(result ?? "", /部分失败.*每日特惠/);
  assert.ok(f.calls.includes("collection_claimfreereward"));
  await f.run();
  assert.equal(writes, 1);
  assert.ok(!f.calls.includes("discount_claimreward"));
});

test("settings are checked again after reads and before each independent write", async (t) => {
  const f = setup(t);
  await f.run(async (cmd, payload) => {
    if (cmd === "discount_getdiscountinfo") f.settings["daily.dailyDeal"] = false;
    if (cmd === "collection_goodslist") f.settings["treasure.claimWelfare"] = false;
    if (cmd === "bottlehelper_getinfo") f.settings["living.refillJarClock"] = false;
    return f.send(cmd, payload);
  });
  assert.deepEqual(f.attempts(), ["daily.loginReward", "daily.welfareCard"]);
  assert.ok(!f.calls.includes("bottlehelper_start"));
});

test("04:00 and 12:00 can start distinct salt timers, with no stop or extra daily claim", async (t) => {
  const f = setup(t);
  const day = "2026/12/30";
  reserveOnce(f.db, f.role.id, "daily.collectAnyJar", day);
  reserveOnce(f.db, f.role.id, "living.refillJarClock", day);
  for (const expected of [1, 1, 2, 2, 3]) {
    await f.run();
    assert.equal(f.calls.filter((cmd) => cmd === "bottlehelper_start").length, expected);
    t.mock.timers.tick(4 * 3600 * 1000);
  }
  assert.ok(!f.calls.includes("bottlehelper_stop"));
  assert.ok(!f.calls.includes("bottlehelper_claim"));
  assert.ok(f.attempts().includes("daily.collectAnyJar"));
  assert.equal(f.calls.filter((cmd) => cmd === "discount_claimreward").length, 1);
});

for (const mode of ["expires", "renewed", "disabled", "midnight"] as const) {
  test("a salt timer just past the cron boundary is rechecked safely: " + mode, async (t) => {
    const f = setup(t);
    if (mode === "midnight") t.mock.timers.setTime(Date.parse("2026-12-30T23:59:55+08:00"));
    f.bottleHelpers.helperStopTime = f.now() + 7;
    const started = await refillJar(f.db, f.role.id, {
      day: "2026/12/30", settings: () => f.settings, send: f.send, log: () => {},
    }, async (ms) => {
      assert.equal(ms, 8000);
      t.mock.timers.tick(ms);
      if (mode === "renewed") f.bottleHelpers.helperStopTime = f.now() + 3600;
      if (mode === "disabled") f.settings["living.refillJarClock"] = false;
    });
    assert.equal(started, mode === "expires");
    assert.equal(f.calls.filter((c) => c === "bottlehelper_start").length, Number(started));
    assert.ok(!f.calls.includes("bottlehelper_stop"));
    assert.deepEqual(f.attempts(), []);
  });
}

for (const failure of ["timeout", "missing timer"]) {
  test("unconfirmed salt start remains blocked for the day after " + failure, async (t) => {
    const f = setup(t);
    let starts = 0;
    const send: Send = async (cmd, payload) => {
      if (cmd !== "bottlehelper_start") return f.send(cmd, payload);
      starts++;
      if (failure === "timeout") throw new GameFailure("指令超时");
      return {};
    };
    await assert.rejects(f.run(send), /超时|unconfirmed/);
    t.mock.timers.tick(8 * 3600 * 1000);
    await f.run(send);
    assert.equal(starts, 1);
    assert.ok(f.attempts().includes("living.refillJarClock.pending"));
  });
}

test("the early phase fills only free hang-up slots, obeys the approved limit and leaves arena alone", async (t) => {
  const f = setup(t);
  const helpFriend = [{ slot: 0, helpTime: 7200 }, { slot: 1, helpTime: 7000 }];
  const hangUp = { lastTime: f.now() - 1, hangUpTime: 28800, helpFriend };
  Object.assign(f.actor, { hangUp });
  f.approve([], { "daily.hangupExtend": { maxPerDay: 4 }, "daily.arenaPass": true });
  f.handlers.system_mysharecallback = (payload) => {
    assert.deepEqual(payload, { type: 2, isSkipShareCard: true });
    helpFriend.push({ slot: helpFriend.length, helpTime: 7200 });
    hangUp.hangUpTime += 7200;
  };
  const extend = () =>
    runExtras(f.db, f.role, f.extraSend, async () => f.rules, () => {}, "hangup");
  await extend();
  await extend();
  assert.equal(hangUp.hangUpTime, 43200);
  assert.equal(f.actions.length, 2);
  assert.deepEqual(f.attempts(), []);
  assert.ok(!f.reads.includes("activity_get"));
  // After a fresh hang-up claim resets all 4 slots, extend runs 4 times again on the same day.
  helpFriend.length = 0;
  hangUp.lastTime = f.now();
  hangUp.hangUpTime = 14400;
  await extend();
  assert.equal(hangUp.hangUpTime, 43200);
  assert.equal(f.actions.length, 6);
  assert.deepEqual(f.attempts(), []);
});

test("a full set of four H5 slots needs no new share or daily attempt", async (t) => {
  const f = setup(t);
  Object.assign(f.actor, {
    hangUp: {
      lastTime: f.now() - 1,
      hangUpTime: 43200,
      helpFriend: [0, 1, 2, 3].map((slot) => ({ slot, helpTime: 7200 })),
    },
  });
  f.approve([], { "daily.hangupExtend": { maxPerDay: 4 } });
  await runExtras(f.db, f.role, f.extraSend, async () => f.rules, () => {}, "hangup");
  assert.equal(f.actions.length, 0);
  assert.deepEqual(f.attempts(), []);
});

test("a throttled gold verification cannot be reinterpreted as permission to write again", async (t) => {
  const f = setup(t);
  f.settings["daily.goldTouch"] = true;
  let writes = 0, reads = 0;
  await assert.rejects(runProgress(async (cmd) => {
    if (cmd === "system_buygold") {
      writes++;
      return {};
    }
    if (++reads === 2) throw new GameFailure("游戏服务拒绝请求（操作太快，请稍后再试）", true);
    return { role: f.player };
  }, () => f.settings, "daily.goldTouch", f.player.dailyTask.dailyTime,
  () => true, async () => {}), /操作太快/);
  assert.equal(writes, 1);
  assert.equal(reads, 2);
});
