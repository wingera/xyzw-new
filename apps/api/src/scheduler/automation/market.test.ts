import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { MarketPackKeySchema } from "@xyzw/contracts";
import { dailyActions } from "../../db/schema/game.js";
import { automationFixture, reward } from "../../test/automation.js";
import { readAutomation } from "../../modules/roles/automationApproval.js";

function market(t: TestContext) {
  const f = automationFixture(t);
  const goods = (price: number, ...items: [number, number][]) => ({
    price,
    limit: 1,
    rewardList: items.map(([id, n]) => reward(id, n)),
  });
  const products = [
    goods(600, [1006, 1000], [1001, 5]),
    goods(1200, [1001, 10], [1003, 2000]),
    goods(2500, [1003, 6000]),
    goods(5000, [2001, 10], [2002, 10], [2003, 10], [2004, 10]),
    goods(8000, [1001, 40], [3007, 50]),
    goods(12000, [1011, 30], [1012, 30]),
    goods(8500, [1022, 2000]),
    goods(500, [1033, 10]),
    goods(2400, [1016, 2000], [1026, 3000]),
    goods(0, [1001, 5]),
  ];
  const config = {
    buyType: 3,
    itemId: 0,
    goodsList: [goods(20000, [3007, 150], [3201, 40], [1013, 2]), ...products],
  };
  const time = { openTime: Date.now() - 60000, endTime: Date.now() + 300000 };
  const store = { id: 48, type: 4, ...time, data: config },
    week = { id: 49, type: 1, ...time, data: {} };
  const complete: Record<string, number> = {};
  const body = { activity: [week, store], myStoreInfo: { 48: { complete } } };
  f.handlers.activity_get = () => ({ activity: body });
  f.handlers.activity_buystoregoods = ({ activityId, goodsIndex, buyNum }) => {
    assert.equal(activityId, 48);
    assert.equal(buyNum, 1);
    const index = Number(goodsIndex);
    assert.ok(index > 0 && index < config.goodsList.length);
    assert.equal(complete[index], undefined);
    f.actor.diamond -= config.goodsList[index]!.price;
    complete[index] = 1;
  };
  return { ...f, products, config, complete, store, week, body };
}
test("nine event goods use exact contents, not position, and the free recruit week gift is separate", async (t) => {
  const f = market(t),
    keys = MarketPackKeySchema.options;
  f.settings({
    ...Object.fromEntries(keys.map((k) => [k, true])),
    "event.recruitWelfare": true,
  });
  const initial = await f.preview(...keys, "event.recruitWelfare");
  assert.equal(initial.items.length, 10);
  assert.ok(initial.items.every((item) => item.status === "ready"));
  assert.equal(f.reads.filter((c) => c === "activity_get").length, 1);
  assert.equal(f.actions.length, 0);
  assert.deepEqual(f.db.select().from(dailyActions).all(), []);
  f.approve(keys.map((key, i) => ({ key, maxCost: f.products[i]!.price })));
  const quote = await f.preview(...keys);
  assert.ok(quote.items.every((row) => row.status === "ready"));
  assert.deepEqual(
    quote.items.map((r) => r.expense?.amount),
    f.products.slice(0, 9).map((p) => p.price),
  );
  await f.run();
  await f.run();
  assert.deepEqual(
    f.actions.map((x) => x.payload.goodsIndex),
    [10, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
  assert.ok(f.actions.every((x) => x.command === "activity_buystoregoods"));
  assert.equal(
    f.actor.diamond,
    100000 - f.products.reduce((total, row) => total + row.price, 0),
  );
});
test("wrong week, payment, duplicate products, obsolete 1408 and missing count records cannot authorize purchases", async (t) => {
  const f = market(t);
  const k = "event.bm.whiteJade",
    free = "event.recruitWelfare";
  f.settings({ [k]: true, [free]: true });
  f.approve([{ key: k, maxCost: 20000 }]);
  f.week.endTime = Date.now();
  f.config.buyType = 1;
  await f.run();
  f.config.buyType = 3;
  f.config.goodsList.splice(7, 1);
  await f.run();
  f.config.goodsList.push(f.products[6]!, f.products[6]!);
  assert.equal((await f.preview(k)).items[0]?.status, "incomplete");
  f.config.goodsList.pop();
  f.store.endTime = Date.now();
  await f.run();
  f.store.endTime = Date.now() + 1000;
  f.handlers.activity_get = () => ({
    activity: { activity: [f.store], myStoreInfo: {} },
  });
  assert.equal((await f.preview(k)).items[0]?.status, "incomplete");
  assert.equal(f.actions.length, 0);
});
test("a zero-price recruit gift must be unique, active and exactly five tickets", async (t) => {
  const f = market(t),
    key = "event.recruitWelfare";
  f.settings({ [key]: true });
  const gift = f.products.at(-1)!;
  gift.price = 1;
  await f.run();
  gift.price = 0;
  gift.rewardList[0]!.value = 4;
  await f.run();
  gift.rewardList[0]!.value = 5;
  f.config.goodsList.push(gift);
  await f.run();
  assert.equal(f.actions.length, 0);
});
test("a selected market task can run once without an optional cost cap", async (t) => {
  const f = market(t);
  await f.run();
  assert.equal(f.actions.length, 0);
  f.settings({ "event.bm.welcome": true });
  await f.run();
  await f.run();
  assert.deepEqual(f.actions.map((a) => a.command), ["activity_buystoregoods"]);
  assert.equal(f.actor.diamond, 100000 - 600);
});
test("a cost cap survives unrelated edits and a different game identity cannot spend", async (t) => {
  const f = market(t),
    key = "event.bm.welcome";
  f.settings({ [key]: true });
  f.approve([{ key, maxCost: 599 }]);
  assert.equal((await f.preview(key)).items[0]?.status, "over_limit");
  await f.run();
  f.settings({ "daily.loginOnce": true });
  assert.deepEqual(readAutomation(f.db, f.role).approval.grants, [{ key, maxCost: 599 }]);
  assert.equal((await f.preview(key)).items[0]?.status, "over_limit");
  await f.run();
  f.approve([{ key, maxCost: 600 }]);
  f.actor.roleId = 7002;
  await assert.rejects(f.run(), /identity/);
  assert.equal(f.actions.length, 0);
});
test("failed or lost confirmations stop later goods and reserve the attempted action across runs", async (t) => {
  const f = market(t);
  f.settings({ "event.bm.welcome": true, "event.bm.surprise": true });
  f.approve([
    { key: "event.bm.welcome", maxCost: 600 },
    { key: "event.bm.surprise", maxCost: 1200 },
  ]);
  const apply = f.handlers.activity_buystoregoods!;
  f.handlers.activity_buystoregoods = () => {
    throw new Error("transport failure");
  };
  await assert.rejects(f.run(), /transport failure/);
  assert.equal(f.actions.length, 1);
  assert.ok(f.logs.some((s) => s.includes("未确认")));
  f.handlers.activity_buystoregoods = apply;
  await f.run();
  assert.deepEqual(
    f.actions.map((x) => x.payload.goodsIndex),
    [1, 2],
  );
});
test("unchanged wallet after an acknowledged purchase cannot be reported as success", async (t) => {
  const f = market(t);
  f.settings({ "event.bm.welcome": true });
  f.approve([{ key: "event.bm.welcome", maxCost: 600 }]);
  f.handlers.activity_buystoregoods = () => {
    f.complete[1] = 1;
  };
  await assert.rejects(f.run(), /Unconfirmed/);
  assert.ok(!f.logs.some((s) => s.includes("回读已确认")));
});
test("revoking a grant during the quote aborts before reservation or send", async (t) => {
  const f = market(t);
  f.settings({ "event.bm.welcome": true });
  f.approve([{ key: "event.bm.welcome", maxCost: 600 }]);
  f.handlers.activity_get = () => {
    f.approve([]);
    return f.body;
  };
  await assert.rejects(f.run());
  assert.equal(f.actions.length, 0);
  assert.deepEqual(f.db.select().from(dailyActions).all(), []);
});
test("recruitment only buys one authorized ticket for an exact shortage, accounting for the free draw", async (t) => {
  const f = automationFixture(t),
    key = "daily.recruitBuyIfShort";
  f.settings({
    "daily.recruitEnable": true,
    "daily.recruitTimes": "2",
    [key]: true,
  });
  f.approve([{ key, maxCost: 300 }]);
  f.handlers.activity_get = () => ({ activity: [], myStoreInfo: {} });
  f.handlers.system_buyitem = () => {
    f.actor.items[1001] = 1;
    f.actor.diamond -= 300;
  };
  f.actor.statistics["recruit:one:free"] = f.actor.dailyTask.dailyTime;
  await f.run();
  f.actor.statistics["recruit:one:free"] = 0;
  f.actor.items[1001] = 1;
  await f.run();
  f.actor.items[1001] = 0;
  f.rules.COMMIT_ID = "changed";
  await f.run();
  f.rules.COMMIT_ID = "da6870e190";
  f.actor.diamond = 299;
  await f.run();
  assert.equal(f.actions.length, 0);
  f.actor.diamond = 300;
  await f.run();
  assert.deepEqual(f.actions, [
    { command: "system_buyitem", payload: { itemId: 1001, buyNum: 1 } },
  ]);
});

test("recruitment checks the weekly gift before spending even when auto-claim is off", async (t) => {
  const f = market(t);
  const key = "daily.recruitBuyIfShort";
  f.settings({ "daily.recruitEnable": true, [key]: true });
  f.approve([{ key, maxCost: 300 }]);
  f.actor.items[1001] = 0;
  f.handlers.system_buyitem = () => {
    f.actor.items[1001] = 1;
    f.actor.diamond -= 300;
  };

  assert.equal((await f.preview(key)).items[0]?.status, "unavailable");
  await f.run();
  const activity = f.handlers.activity_get!;
  f.handlers.activity_get = () => ({ activity: [f.week], myStoreInfo: {} });
  assert.equal((await f.preview(key)).items[0]?.status, "incomplete");
  await f.run();
  assert.deepEqual(f.actions, []);

  f.complete[10] = 1;
  f.handlers.activity_get = activity;
  assert.equal((await f.preview(key)).items[0]?.status, "ready");
  await f.run();
  assert.deepEqual(f.actions.map(({ command }) => command), ["system_buyitem"]);
});

test("free tickets are claimed and counted before any supplemental purchase", async (t) => {
  const f = market(t);
  f.settings({
    "daily.recruitEnable": true,
    "daily.recruitBuyIfShort": true,
    "event.recruitWelfare": true,
  });
  f.approve([{ key: "daily.recruitBuyIfShort", maxCost: 300 }]);
  const claim = f.handlers.activity_buystoregoods!;
  f.handlers.activity_buystoregoods = (p) => {
    claim(p);
    f.actor.items[1001] = 5;
  };
  await f.run();
  assert.deepEqual(
    f.actions.map((r) => r.command),
    ["activity_buystoregoods"],
  );
  assert.equal(f.actor.diamond, 100000);
});
test("even a price change within the approved ceiling cancels the in-flight plan before spending", async (t) => {
  const f = market(t);
  f.settings({ "event.bm.welcome": true });
  f.approve([{ key: "event.bm.welcome", maxCost: 1000 }]);
  let reads = 0;
  f.handlers.activity_get = () => {
    if (++reads === 2) f.products[0]!.price = 650;
    return { activity: f.body };
  };
  await assert.rejects(f.run());
  assert.equal(f.actions.length, 0);
  assert.equal(f.db.select().from(dailyActions).all().length, 0);
});
test("an individual product payment type contradicting the store cannot be purchased", async (t) => {
  const f = market(t);
  f.settings({ "event.bm.welcome": true });
  f.approve([{ key: "event.bm.welcome", maxCost: 600 }]);
  Object.assign(f.products[0]!, { paymentType: 1 });
  await f.run();
  assert.equal(f.actions.length, 0);
});

test("a negative acknowledgement stops the rest of the job even when a subsequent read observes the change", async (t) => {
  const f = market(t);
  f.settings({ "event.bm.welcome": true, "event.bm.surprise": true });
  f.approve([
    { key: "event.bm.welcome", maxCost: 600 },
    { key: "event.bm.surprise", maxCost: 1200 },
  ]);
  const apply = f.handlers.activity_buystoregoods!;
  f.handlers.activity_buystoregoods = (p) => {
    apply(p);
    return { success: false };
  };
  await assert.rejects(f.run(), /rejected/);
  assert.equal(f.actions.length, 1);
  assert.equal(f.actor.diamond, 99400);
});

test("BON Date timestamps on activity openTime/endTime are accepted for black market offers", async (t) => {
  const f = market(t);
  const key = "event.bm.welcome";
  f.settings({ [key]: true });
  f.approve([{ key, maxCost: 600 }]);
  Object.assign(f.store, {
    openTime: new Date(Date.now() - 60000),
    endTime: new Date(Date.now() + 300000),
  });
  Object.assign(f.week, {
    openTime: new Date(Date.now() - 60000),
    endTime: new Date(Date.now() + 300000),
  });
  const quote = await f.preview(key);
  assert.equal(quote.items[0]?.status, "ready");
  assert.equal(quote.items[0]?.expense?.amount, 600);
});
