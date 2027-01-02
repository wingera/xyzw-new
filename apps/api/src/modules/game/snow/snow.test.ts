import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate as turn } from "node:timers/promises";
import * as c from "@xyzw/contracts";
import { commands, type CommandName } from "@xyzw/protocol";
import { createStubProtocolAdapter, type GameProtocolAdapter } from "@xyzw/shared";
import { account, fixture, key } from "../../../test/client.js";
import { deferred } from "../../../test/arena.js";
import { defaultPaceWait, type PaceWait } from "../battles.js";

function gameRules() {
  const missions: unknown[] = [];
  const events = [c.SNOW_EVENT.id, c.SNOW_EVENT.wishId].map((actId, index) => {
    c.SNOW_TASKS.forEach((task, i) =>
      c.snowTiers(task).forEach((r, j) => {
        const reward = (itemId: number, value: number) => ({ itemId, value, type: 3, weight: 1 });
        missions.push({
          id: (index ? 401 : 101) + i * 20 + j,
          actId,
          missionType: i + 1,
          missionStar: j + 1,
          missionNum: r.target,
          missionReward: index
            ? [reward(5311, r.wish)]
            : [reward(5304, r.globe), reward(5303, r.remote)],
        });
      }),
    );
    return [
      actId,
      {
        id: actId,
        start: c.SNOW_EVENT.opens / 1000,
        end: c.SNOW_EVENT.closes / 1000,
        actType: 5,
        consumeGroup: index,
      },
    ];
  });
  return {
    COMMIT_ID: "test_snow",
    ActFestivalConf: Object.fromEntries(events),
    MissionConf: { ...missions },
    PackConf: {
      113: { id: 113, type: 1, packShow: [{ type: 3, itemId: 5305, value: 1 }] },
      116: { id: 116, type: 1, packShow: [{ type: 3, itemId: 5310, value: 1 }] },
    },
    ConstantConf: {
      openPackNumUplimit: 999,
      consumeActivityRecruitNum: 30,
      consumeActivityChestNum: 30,
      consumeActivityAdvancedCaptureNum: 30,
    },
  };
}

async function setup(t: TestContext, wait?: PaceWait) {
  t.mock.timers.enable({ apis: ["Date"], now: c.SNOW_EVENT.closes - 120000 });
  const writes: Array<[string, number, number]> = [];
  const task: Record<string, number> = { 5: 625 };
  const stock: Record<number, number> = {
    2001: 301,
    2002: 90,
    2003: 30,
    2004: 30,
    1001: 130,
    1012: 64,
    5305: 6,
  };
  const state = {
    timers: [] as (number | null)[],
    rejectAt: 0,
    fail: false,
    noProgress: false,
    jars: 8,
    invalid: false,
    noTask: false,
    wallet: { balance: 0, lastReward: 0 },
    badStage: false,
    badReturn: false,
    loseClaim: false,
    missingWallet: false,
    wrongGold: false,
    lostPack: false,
    badPool: false,
    packLimit: 999,
    claimed: {} as Record<number, number>,
    wishClaimed: {} as Record<number, number>,
    wishTask: { 2: 120 } as Record<number, number>,
    missingRecord: false,
    claimLost: false,
    claimTimeout: false,
    clearStack: false,
    packTimeout: false,
    packEmpty: false,
    packOffline: false,
    chestRejected: false,
    readbackOffline: false,
    claimRejected: false,
    noMarker: false,
    wrongAmount: false,
    wrongMission: false,
    claims: [] as [number, number, number][],
  };
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {},
    async sendCommand(_, { command, payload }) {
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: unknown;
      if (command === "role_getroleinfo") {
        if ((state.packOffline && writes.length) || (state.readbackOffline && state.claims.length))
          throw Error("offline");
        data = {
          role: {
            roleId: 667,
            ...(state.missingWallet
              ? {}
              : { boxPoint: state.wallet.balance, boxPointLastReward: state.wallet.lastReward }),
            gold: 99,
            diamond: 710 + (state.packTimeout || state.packEmpty ? writes.length * 488 : 0),
            items: Object.fromEntries(
              Object.entries(stock).map(([id, quantity]) => [id, { quantity }]),
            ),
          },
        };
      } else if (command === "system_getdatabundlever") data = { dataBundleVer: "test_snow" };
      else if (command === "activity_get")
        data = {
          activity: {
            commonActivityInfo: {
              2606196: { task: { 1: 888 } },
              2701011: state.noTask
                ? {}
                : { task, record: state.missingRecord ? undefined : { ...state.claimed } },
              2701016: { task: state.wishTask, record: { ...state.wishClaimed } },
            },
          },
        };
      else if (command === "bottlehelper_getinfo")
        data = {
          role: {
            bottleHelpers: { bottleHelper: { 0: { bottleType: 0, obtainCnt: state.jars } } },
          },
        };
      else if (command === "activity_claimtaskreward") {
        const actId = Number(payload?.activityId),
          id = Number(payload?.missionId);
        state.claims.push([actId, id, Date.now()]);
        const wish = actId === 2701016;
        const record = wish ? state.wishClaimed : state.claimed;
        assert.equal(record[id], undefined);
        if (!state.noMarker) record[id] = 1;
        const idx = id - (wish ? 401 : 101);
        const tier = c.snowTiers(c.SNOW_TASKS[Math.floor(idx / 20)]!)[idx % 20]!;
        const reward = wish
          ? [{ type: 3, itemId: 5311, value: tier.wish }]
          : [
              { type: 3, itemId: 5304, value: tier.globe },
              { type: 3, itemId: 5303, value: tier.remote },
            ];
        for (const line of reward) stock[line.itemId] = (stock[line.itemId] ?? 0) + line.value;
        if (state.wrongAmount) stock[5304] = stock[5304]! + 1;
        if (state.claimLost) throw Error("claim reply lost");
        if (state.claimTimeout || state.claimRejected) {
          t.mock.timers.tick(10000);
          return {
            command,
            ok: false,
            errorMessage: state.claimTimeout ? "指令超时" : "游戏服务拒绝请求",
          };
        }
        data = { reward, activityId: actId, missionId: state.wrongMission ? id + 1 : id };
      } else if (command === "item_openpack") {
        const item = Number(payload?.itemId),
          count = Number(payload?.number);
        const goldId = item === 5304 ? 5305 : 5310,
          gold = Math.floor(count / 5);
        writes.push([command, count, Date.now()]);
        stock[item] = stock[item]! - count;
        stock[goldId] = (stock[goldId] ?? 0) + gold + (state.wrongGold ? 1 : 0);
        if (state.lostPack) throw Error("lost reply");
        if (state.packTimeout || state.packEmpty) {
          stock[1006] = (stock[1006] ?? 0) + 888;
          if (state.packTimeout) {
            t.mock.timers.tick(10000);
            return { command, ok: false, errorMessage: "指令超时" };
          }
          return { command, ok: true, data: {} };
        }
        data = {
          reward: [
            ...(gold ? [{ type: 3, itemId: goldId, value: gold }] : []),
            { type: 3, itemId: 3007, value: 20 },
            { type: 3, itemId: 3201, value: 30 },
            { type: 3, itemId: 105, value: 1 },
            { type: 3, itemId: 1013, value: 2 },
            { type: 2, itemId: 0, value: 488 },
          ],
        };
      } else if (command === "item_batchclaimboxpointreward") {
        const { rewards, after, spent } = c.boxReturns(state.wallet);
        state.wallet = after;
        writes.push([command, spent, Date.now()]);
        for (const id of c.returnedKeys) stock[id] = (stock[id] ?? 0) + rewards[id];
        if (state.badReturn) stock[2004] = stock[2004]! - 1;
        if (state.loseClaim) throw Error("lost claim");
        data = {
          reward: c.returnedKeys
            .filter((id) => rewards[id] > 0)
            .map((itemId) => ({ type: 3, itemId, value: rewards[itemId] })),
        };
      } else {
        const n = Number(
          payload?.number ?? payload?.recruitNumber ?? payload?.lotteryNumber ?? state.jars,
        );
        writes.push([command, n, Date.now()]);
        if (state.fail) throw new Error("lost");
        if (state.chestRejected)
          return {
            command,
            ok: false,
            errorMessage: "游戏服务拒绝请求（宝箱数量不符合要求，错误码 400122）",
          };
        if (state.rejectAt === writes.length)
          return { ok: false, command, errorMessage: "游戏服务拒绝请求（错误码 400312）" };
        const id = Number(payload?.itemId ?? (command === "hero_recruit" ? 1001 : 1012));
        const index =
          command === "hero_recruit"
            ? 1
            : command === "artifact_lottery"
              ? 3
              : command === "bottlehelper_claim"
                ? 4
                : 2;
        if (index === 4) state.jars = 0;
        else stock[id] = stock[id]! - n;
        if (index === 2 && state.clearStack && stock[id] === 0) delete stock[id];
        if (index === 2)
          state.wallet.balance += n * c.SNOW_CHESTS.find((r) => r.itemId === id)!.unitPoints;
        if (!state.noProgress)
          task[index] =
            (task[index] ?? 0) + n * (c.SNOW_CHESTS.find((r) => r.itemId === id)?.unitPoints ?? 1);
        const cooldown = state.timers.shift();
        data = {
          ...(cooldown == null
            ? {}
            : { [command === "hero_recruit" ? "cDTime" : "openCDTime"]: cooldown }),
          reward: Array.from({ length: n + 1 }, () => ({ type: 3, itemId: 5303, value: 1 })),
        };
      }
      return { ok: true, command, data };
    },
  };
  const client = fixture(t, undefined, {
    adapter,
    wait: wait ?? (async (ms) => t.mock.timers.tick(ms)),
    dailyConfigTransport: async (req) => {
      if (req.url.pathname.endsWith("config_ap.json")) {
        const BoxStageConf = Object.fromEntries(
          c.BOX_STAGES.map(([price, item], i) => [
            i + 1,
            { id: i + 1, limit: state.badStage ? 1 : price, description: "box_" + (3000 + item) },
          ]),
        );
        return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ BoxStageConf })) };
      }
      const config = gameRules();
      config.ConstantConf.openPackNumUplimit = state.packLimit;
      if (state.invalid) config.ConstantConf.consumeActivityChestNum = 10;
      if (state.badPool) config.PackConf[113].packShow[0]!.itemId = 5310;
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(config)) };
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const role = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { rawToken: key(), name: "Snow", server: "1" }),
  );
  const base = "/game/roles/" + role.id + "/snow";
  const read = async () => c.SnowStateSchema.parse(await a.call(base, 200, undefined, "GET"));
  async function finish() {
    for (let i = 0; i < 15; i++) {
      await turn();
      const value = await read();
      if (!c.snowRunning(value.batch)) return value;
    }
    throw new Error("batch still running");
  }
  const body = (plan: c.SnowPlan, expectedProgress = 0) => ({
    requestId: randomUUID(),
    activityId: c.SNOW_EVENT.id,
    expectedProgress,
    plan,
  });
  const start = (request: c.StartSnowBatch, status = 200) =>
    a.call(base + "/batches", status, request);
  return { a, client, state, stock, task, writes, base, read, finish, body, start };
}

test("snow reads the current sparse map, isolates roles and requires CSRF, valid send sizes and a valid target", async (t) => {
  const { a, client, base, body, start, writes } = await setup(t);
  const b = await client();
  await b.call(base, 401, undefined, "GET");
  await b.call("register", 200, {
    ...account(),
    username: "Someone",
    email: "someone@example.org",
  });
  await b.call(base + "/overview", 404, {});
  const req = body({ task: "catch", count: 30 });
  await b.call(base + "/batches", 404, req);
  await b.call(base, 404, undefined, "GET");
  await b.call(base + "/batches/" + req.requestId + "/stop", 404, {});
  assert.equal(
    (
      await a.app.inject({
        method: "POST",
        url: "/api/v1" + base + "/batches",
        cookies: a.cookies,
        payload: req,
      })
    ).statusCode,
    403,
  );
  for (const plan of [
    { task: "gold", count: 30 },
    { task: "catch", count: 25, batchSize: 31 },
    { task: "catch", count: 25, batchSize: 0 },
    { task: "catch", count: 25, batchSize: 3.5 },
    { task: "recruit", count: 32, batchSize: 2 },
    { task: "recruit", count: -30 },
    {
      task: "chest",
      counts: { 2001: 30, 2002: 0, 2003: 0, 2004: 0 },
      batchSizes: { ...c.DEFAULT_CHEST_BATCHES, 2002: 100 },
    },
    {
      task: "chest",
      counts: { 2001: 30, 2002: 0, 2003: 0, 2004: 0 },
      batchSizes: { ...c.DEFAULT_CHEST_BATCHES, 2001: 11 },
    },
    { task: "chest", counts: { 2001: 0, 2002: 0, 2003: 0, 2004: 0 } },
    { task: "chest", counts: { 2001: 100, 2002: 0, 2003: 0, 2004: 0, 2005: 30 } },
  ])
    await a.call(base + "/batches", 400, { ...req, plan });
  await start({ ...req, expectedProgress: 1750 }, 400);
  const value = c.SnowOverviewSchema.parse(await a.call(base + "/overview", 200, {}));
  assert.deepEqual(value.progress, { gold: 625, chest: 0, jar: 0, catch: 0, recruit: 0 });
  assert.equal(value.items[5305], 6);
  assert.equal(value.wishProgress?.chest, 120);
  assert.equal(value.jars, 8);
  t.mock.timers.setTime(c.SNOW_EVENT.closes);
  await start(req, 409);
  assert.equal(writes.length, 0);
});

test("snow persists actual rewards and paces mixed chests and subsequent tasks, including across requests", async (t) => {
  const { start, body, writes, finish } = await setup(t);
  const req = body({ task: "chest", counts: { 2001: 100, 2002: 30, 2003: 30, 2004: 30 } });
  await start(req);
  const first = await finish();
  assert.equal(first.batch?.status, "completed");
  assert.equal(first.batch?.overview?.progress.chest, 2500);
  assert.equal(first.logs.length, 5);
  assert.equal(first.logs[0]?.claim?.task, "chest");
  assert.equal(first.logs.at(-1)?.rewards?.[0]?.quantity, "101");
  assert.ok(first.logs.every((v) => v.confirmed));
  await start(req);
  await start({ ...req, expectedProgress: 1 }, 409);
  await start(body({ task: "recruit", count: 60 }));
  assert.equal((await finish()).batch?.completed, 2);
  await start(body({ task: "catch", count: 30 }));
  assert.equal((await finish()).batch?.completed, 1);
  await start(body({ task: "jar", count: 8 }));
  const last = await finish();
  assert.equal(last.batch?.overview?.jars, 0);
  assert.equal(last.logs.find((l) => l.key === "jar")?.count, 8);
  assert.deepEqual(
    writes.map((v) => v[1]),
    [100, 30, 30, 30, 30, 30, 30, 8],
  );
  assert.ok(writes.every((w, i) => !i || w[2] - writes[i - 1]![2] >= 1000));
});

test("snow rejects stale progress, changed jars and insufficient stock before dispatch", async (t) => {
  const { start, body, writes, finish, state } = await setup(t);
  for (const req of [
    body({ task: "catch", count: 30 }, 1),
    body({ task: "jar", count: 3 }),
    body({ task: "recruit", count: 150 }),
  ]) {
    await start(req);
    assert.equal((await finish()).batch?.status, "interrupted");
  }
  state.noTask = true;
  await start(body({ task: "catch", count: 30 }));
  assert.equal((await finish()).batch?.status, "interrupted");
  assert.equal(writes.length, 0);
});

test("changed mission parameters fail closed", async (t) => {
  const { start, body, writes, finish, state } = await setup(t);
  state.invalid = true;
  await start(body({ task: "catch", count: 30 }));
  assert.equal((await finish()).batch?.status, "interrupted");
  assert.equal(writes.length, 0);
});

for (const mode of ["fail", "noProgress"] as const)
  test("snow keeps the uncertain group and never retries on " + mode, async (t) => {
    const { start, body, writes, finish, state } = await setup(t);
    state[mode] = true;
    const req = body({ task: "recruit", count: 60 });
    await start(req);
    const result = await finish();
    assert.equal(result.batch?.status, "interrupted");
    assert.equal(result.batch?.inFlight?.count, 30);
    assert.equal(result.logs[0]?.confirmed, false);
    await start(req);
    assert.equal(writes.length, 1);
  });

test("stop wakes the cooldown gap without sending another group", async (t) => {
  const gap = deferred();
  const { a, start, base, body, writes, finish } = await setup(t, (ms, signal) => {
    gap.release();
    return defaultPaceWait(ms, signal);
  });
  const req = body({ task: "catch", count: 60 });
  await start(req);
  await gap.wait;
  await a.call(base + "/batches/" + req.requestId + "/stop", 200, {});
  assert.equal((await finish()).batch?.status, "stopped");
  assert.equal(writes.length, 1);
});

test("the actual box cooldown changes per reply; a rod bypasses it but does not erase it", async (t) => {
  const { stock, start, body, writes, finish, state } = await setup(t);
  state.timers.push(3, 0, 5, null, null, 2.25, 0);
  stock[2001] = 400;
  await start(body({ task: "chest", counts: { 2001: 300, 2002: 0, 2003: 0, 2004: 0 } }));
  assert.equal((await finish()).batch?.cooldown?.seconds, 5);
  await start(body({ task: "catch", count: 60 }));
  assert.equal((await finish()).batch?.cooldown?.seconds, 5);
  await start(body({ task: "recruit", count: 60 }));
  const result = await finish();
  assert.equal(result.batch?.cooldown?.seconds, 0);
  assert.deepEqual(
    writes.slice(1).map((w, i) => w[2] - writes[i]![2]),
    [3500, 1000, 1000, 2000, 2500, 2750],
  );
});

test("box error 400312 and unchanged readback are recorded as refused, never charged or replayed", async (t) => {
  const { stock, start, body, writes, finish, state } = await setup(t);
  state.timers.push(3);
  state.rejectAt = 2;
  stock[2001] = 400;
  await start(body({ task: "chest", counts: { 2001: 300, 2002: 0, 2003: 0, 2004: 0 } }));
  const result = await finish();
  assert.equal(result.batch?.completed, 1);
  assert.equal(result.batch?.status, "interrupted");
  assert.equal(result.batch?.inFlight, null);
  assert.equal(result.logs[0]?.rejectedCode, 400312);
  assert.equal(result.logs[0]?.confirmed, false);
  assert.equal(result.logs[1]?.confirmed, true);
  assert.equal(writes.length, 2);
});

test("a cooldown expiring after event close cannot authorize another group", async (t) => {
  const { start, body, writes, finish, state } = await setup(t);
  state.timers.push(120);
  await start(body({ task: "recruit", count: 60 }));
  assert.equal((await finish()).batch?.completed, 1);
  assert.equal(writes.length, 1);
});

function exchangePlan(): c.SnowPlan {
  return {
    task: "chest",
    counts: { 2001: 100, 2002: 0, 2003: 0, 2004: 30 },
    exchange: {
      balance: 0,
      lastReward: 0,
      inventory: { 2001: 301, 2002: 90, 2003: 30, 2004: 29 },
      spend: 100,
    },
  };
}

test("confirmed cash-in only when required, after earning enough, then verify, continue and log the claim", async (t) => {
  const { stock, state, writes, start, finish, body } = await setup(t);
  stock[2004] = 29;
  state.timers.push(3, 0);
  const input = body(exchangePlan());
  await start(input);
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.equal(result.batch?.completed, 3);
  assert.equal(result.batch?.overview?.progress.chest, 1600);
  assert.equal(result.batch?.overview?.box?.balance, 1500);
  assert.equal(result.logs[1]?.key, "box-points");
  assert.equal(result.logs[1]?.count, 100);
  assert.equal(result.logs[1]?.confirmed, true);
  assert.deepEqual(
    result.logs[1]?.rewards?.map((r) => [r.itemId, r.quantity]),
    [
      [2002, "2"],
      [2003, "1"],
      [2004, "1"],
    ],
  );
  assert.deepEqual(
    writes.map((x) => x.slice(0, 2)),
    [
      ["item_openbox", 100],
      ["item_batchclaimboxpointreward", 100],
      ["item_openbox", 30],
    ],
  );
  assert.equal(writes[1]![2] - writes[0]![2], 3500);
  assert.equal(writes[2]![2] - writes[1]![2], 1000);
  await start(input);
  assert.equal(writes.length, 3);
});

test("a missing or different wallet, stage table or inventory prevents even the first open", async (t) => {
  const { stock, state, writes, start, finish, body } = await setup(t);
  stock[2004] = 29;
  state.wallet.balance = 1;
  await start(body(exchangePlan()));
  assert.equal((await finish()).batch?.status, "interrupted");
  state.wallet.balance = 0;
  state.wallet.lastReward = 1;
  await start(body(exchangePlan()));
  assert.equal((await finish()).batch?.completed, 0);
  state.wallet.lastReward = 0;
  stock[2004] = 30;
  await start(body(exchangePlan()));
  assert.equal((await finish()).batch?.completed, 0);
  state.missingWallet = true;
  stock[2004] = 29;
  await start(body(exchangePlan()));
  assert.equal((await finish()).batch?.completed, 0);
  assert.equal(writes.length, 0);
});
test("no exchange if version-specific BoxStageConf is inconsistent", async (t) => {
  const { a, base, stock, state, writes, start, finish, body } = await setup(t);
  state.badStage = true;
  stock[2004] = 29;
  assert.equal(c.SnowOverviewSchema.parse(await a.call(base + "/overview", 200, {})).box, null);
  await start(body(exchangePlan()));
  assert.equal((await finish()).batch?.completed, 0);
  assert.equal(writes.length, 0);
});
for (const mode of ["badReturn", "loseClaim"] as const)
  test("no replay or next open on " + mode, async (t) => {
    const { stock, state, writes, start, finish, body } = await setup(t);
    state[mode] = true;
    stock[2004] = 29;
    const req = body(exchangePlan());
    await start(req);
    const result = await finish();
    assert.equal(result.batch?.inFlight?.key, "box-points");
    assert.equal(result.batch?.completed, 1);
    assert.equal(result.batch?.status, "interrupted");
    assert.equal(result.logs[0]?.confirmed, false);
    await start(req);
    assert.equal(writes.length, 2);
  });

test("a manual request cannot spend the last hundred wooden chests or send a partial plan", async (t) => {
  const { stock, writes, body, start, finish } = await setup(t);
  stock[2001] = 199;
  await start(body({ task: "chest", counts: { 2001: 100, 2002: 30, 2003: 0, 2004: 0 } }));
  assert.match((await finish()).batch?.message ?? "", /保留 100/);
  assert.equal(writes.length, 0);
  stock[2001] = 200;
  await start(body({ task: "chest", counts: { 2001: 100, 2002: 0, 2003: 0, 2004: 0 } }));
  assert.equal((await finish()).batch?.status, "completed");
  assert.equal(stock[2001], 100);
});

test("legacy 37-globe plans retain 30 + 7, cached gains and hidden hero fragments", async (t) => {
  const { a, base, stock, writes, body, start, finish, read } = await setup(t);
  stock[5304] = 67;
  const refresh = async () => a.call(base + "/overview", 200, {});
  await refresh();
  await refresh();
  const req = body({ task: "pack", kind: "globe", count: 37 }, 67);
  await start(req);
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.deepEqual(
    writes.map((v) => v.slice(0, 2)),
    [
      ["item_openpack", 30],
      ["item_openpack", 7],
    ],
  );
  assert.equal(writes[1]![2] - writes[0]![2], 1000);
  assert.equal(result.batch?.overview?.items[5304], 30);
  assert.deepEqual(result.totals.packs.globe, {
    acquired: 67,
    opened: 37,
    gold: 7,
    goldAcquired: 13,
  });
  assert.equal(result.totals.packs.bottle.opened, 0);
  assert.deepEqual(result.totals.spent, [{ key: "globe", count: 37 }]);
  assert.ok(result.logs.every((v) => v.confirmed && v.hiddenFragments && v.rewards?.length === 3));
  assert.ok(result.totals.gains.every((v) => !c.isSnowHeroFragment(v)));
  assert.equal(result.totals.gains.find((v) => v.itemId === 1013)?.quantity, "4");
  assert.equal(result.totals.gains.find((v) => v.key === "diamond")?.quantity, "976");
  await start(req);
  assert.equal(writes.length, 2);
  stock[5304] = 42;
  await refresh();
  await refresh();
  assert.equal((await read()).totals.packs.globe.acquired, 79);
  stock[5304] = 10;
  await refresh();
  assert.equal((await read()).totals.packs.globe.acquired, 79);
});

test("the 4, 8, 12 shortcuts and custom counts up to 999 each send and log exactly once", async (t) => {
  const { a, start, body, finish, stock, writes } = await setup(t);
  stock[5304] = 1200;
  stock[5311] = 999;
  for (const count of [4, 8, 12, 17, 37, 999]) {
    const kind = count === 999 ? "bottle" : "globe";
    const id = c.SNOW_PACKS[kind].itemId;
    const before = stock[id]!,
      sent = writes.length;
    const req = body({ task: "pack", kind, count, mode: "single" }, before);
    await start(req);
    const out = await finish();
    assert.equal(out.batch?.status, "completed");
    assert.equal(out.batch?.completed, 1);
    assert.equal(stock[id], before - count);
    assert.deepEqual(writes.at(-1)?.slice(0, 2), ["item_openpack", count]);
    assert.equal(out.logs[0]?.count, count);
    assert.equal(out.logs[0]?.confirmed, true);
    await start(req);
    assert.equal(writes.length, sent + 1);
    if (count === 999) {
      const path = "/tasks/roles/" + out.roleId + "/operation-logs?batchId=" + req.requestId;
      const ops = c.OperationLogsSchema.parse(await a.call(path, 200, undefined, "GET"));
      assert.equal(ops.items.length, 1);
      assert.equal(ops.items[0]?.receipt.requestedCount, 999);
      assert.equal(out.totals.packs.bottle.opened, 999);
      assert.equal(out.totals.packs.bottle.gold, 199);
      assert.equal(out.totals.packs.globe.opened, 78);
    }
  }
});

test("a single custom opening is never split or reduced when over the live or inventory limit", async (t) => {
  const { a, base, state, start, body, finish, stock, writes } = await setup(t);
  const plan = { task: "pack", kind: "globe", mode: "single", count: 37 } as const;
  stock[5304] = 1100;
  state.packLimit = 36;
  for (const count of [0, 1.2, 1000])
    await a.call(base + "/batches", 400, body({ ...plan, count }, 1100));
  await a.call(base + "/batches", 400, body(plan, 36));
  await start(body(plan, 1100));
  assert.equal((await finish()).batch?.status, "interrupted");
  assert.deepEqual(writes, []);
});

test("a large single opening with a lost reply is reconciled as one debit", async (t) => {
  const { state, stock, start, body, finish, writes } = await setup(t);
  stock[5304] = 1000;
  state.packTimeout = true;
  const req = body({ task: "pack", kind: "globe", mode: "single", count: 999 }, 1000);
  await start(req);
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.equal(result.logs[0]?.packReadback?.sequence, 1);
  assert.equal(result.totals.packs.globe.opened, 999);
  assert.equal(result.totals.packs.globe.gold, 199);
  assert.equal(stock[5304], 1);
  await start(req);
  assert.equal(writes.length, 1);
});

test("opening a wish bottle permits only exact confirmed amounts and never opens a gold item", async (t) => {
  const { a, base, stock, writes, body, start, finish } = await setup(t);
  stock[5311] = 11;
  const request = body({ task: "pack", kind: "bottle", count: 11 }, 11);
  for (const plan of [
    { task: "pack", kind: "globe", count: 0 },
    { task: "pack", kind: "bottle", count: 1000 },
    { task: "pack", kind: "bottle", count: 3.5 },
    { task: "pack", kind: "bottle", count: 12 },
    { task: "pack", kind: "bottle", count: 1, itemId: 5310 },
    { task: "pack", kind: "gold", count: 1 },
  ])
    await a.call(base + "/batches", 400, { ...request, plan });
  await start({ ...request, requestId: randomUUID(), expectedProgress: 12 });
  assert.equal((await finish()).batch?.status, "interrupted");
  assert.equal(writes.length, 0);
  await start(request);
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.equal(stock[5311], 0);
  assert.equal(result.totals.packs.bottle.gold, 2);
  assert.equal(result.totals.packs.bottle.opened, 11);
  assert.equal(result.totals.packs.globe.opened, 0);
  assert.equal(writes.length, 1);
});

for (const error of ["wrongGold", "lostPack", "badPool"] as const)
  test("opening stops on " + error + " and never retries a possibly consumed item", async (t) => {
    const { state, stock, writes, body, start, finish } = await setup(t);
    stock[5304] = 39;
    state[error] = true;
    const req = body({ task: "pack", kind: "globe", count: 39 }, 39);
    await start(req);
    const result = await finish();
    assert.equal(result.batch?.status, "interrupted");
    assert.equal(result.batch?.completed, 0);
    assert.equal(result.totals.packs.globe.opened, 0);
    assert.equal(result.totals.gains.length, 0);
    await start(req);
    assert.equal(writes.length, error === "badPool" ? 0 : 1);
  });

test("all confirmed action totals survive the 50-row log window", async (t) => {
  const { stock, writes, body, start, finish } = await setup(t);
  stock[1001] = 2000;
  await start(body({ task: "recruit", count: 1530 }));
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.equal(writes.length, 51);
  assert.equal(result.logs.length, 50);
  assert.equal(result.totals.spent[0]?.count, 1530);
  assert.equal(
    result.totals.gains.find((g) => g.itemId === 5303)?.quantity,
    String(51 * 31 + c.snowProgress("recruit", 0, 1530).globes * 2),
  );
});

test("snow claims crossed tiers once, in order, and keeps later debit logs aligned", async (t) => {
  const { start, body, task, state, finish, writes, stock } = await setup(t);
  task[1] = 75;
  const req = body({ task: "recruit", count: 120 }, 75);
  await start(req);
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.equal(result.batch?.completed, 4);
  assert.deepEqual(
    state.claims.map((x) => x.slice(0, 2)),
    [
      [2701011, 101],
      [2701011, 102],
    ],
  );
  assert.deepEqual(result.logs.map((l) => l.claim?.tier ?? l.key).reverse(), [
    "recruit-token",
    1,
    "recruit-token",
    "recruit-token",
    2,
    "recruit-token",
  ]);
  assert.equal(stock[5304], 16);
  assert.equal(result.totals.packs.globe.acquired, 16);
  assert.equal(result.totals.packs.globe.opened, 0);
  assert.deepEqual(result.totals.spent, [{ key: "recruit-token", count: 120 }]);
  assert.equal(result.totals.gains.find((r) => r.itemId === 5304)?.quantity, "16");
  assert.equal(result.batch?.overview?.claimed?.snow.recruit, 2);
  await start(req);
  assert.equal(state.claims.length, 2);
  assert.equal(writes.length, 4);
});

test("one jar collection can unlock multiple tiers, skips already claimed and never copies base into wish", async (t) => {
  const { state, task, start, body, finish } = await setup(t);
  task[4] = 3;
  state.claimed[161] = 1;
  state.jars = 12;
  await start(body({ task: "jar", count: 12 }, 3));
  const result = await finish();
  assert.deepEqual(
    state.claims.map((x) => x[1]),
    [162, 163, 164, 165],
  );
  assert.equal(result.batch?.status, "completed");
  assert.equal(result.batch?.claims?.filter((x) => x.confirmed).length, 4);
  assert.equal(result.totals.packs.bottle.acquired, 0);
  assert.deepEqual(result.totals.spent, [{ key: "jar", count: 12 }]);
});

test("claim-only recovery verifies the exact pending range without spending gold; reads never claim", async (t) => {
  const { a, base, state, task, start, body, finish, read, writes } = await setup(t);
  task[5] = 24100;
  state.claimed[181] = 1;
  const data = c.SnowOverviewSchema.parse(await a.call(base + "/overview", 200, {}));
  assert.deepEqual(c.snowPending(data, "snow", "gold"), { from: 2, through: 2, count: 1 });
  await read();
  assert.equal(state.claims.length, 0);
  const req = body({ task: "claim", track: "snow", category: "gold", from: 2, through: 2 }, 24100);
  await start(req);
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.equal(result.logs[0]?.claim?.tier, 2);
  assert.equal(result.totals.spent.length, 0);
  await start({ ...req, requestId: randomUUID() });
  assert.equal((await finish()).batch?.status, "interrupted");
  assert.equal(state.claims.length, 1);
  assert.equal(writes.length, 0);
});

test("claim only a proven wish tier using its own activity and mission IDs", async (t) => {
  const { state, start, body, finish } = await setup(t);
  state.wishTask[3] = 25;
  await start(body({ task: "claim", track: "wish", category: "catch", from: 1, through: 1 }, 25));
  const result = await finish();
  assert.deepEqual(
    state.claims.map((x) => x.slice(0, 2)),
    [[2701016, 441]],
  );
  assert.equal(result.batch?.status, "completed");
  assert.equal(result.totals.packs.bottle.acquired, 4);
  assert.equal(result.totals.packs.bottle.opened, 0);
});

for (const flag of [
  "claimLost",
  "noMarker",
  "wrongAmount",
  "wrongMission",
  "missingRecord",
] as const)
  test(
    "unconfirmed " + flag + " never leads to duplicate rewards or more consumption",
    async (t) => {
      const { task, state, start, body, finish, writes } = await setup(t);
      task[1] = 75;
      state[flag] = true;
      const req = body({ task: "recruit", count: 60 }, 75);
      await start(req);
      const result = await finish();
      assert.equal(result.batch?.status, "interrupted");
      assert.equal(result.batch?.completed, flag === "missingRecord" ? 0 : 1);
      assert.equal(
        result.totals.gains.some((r) => r.itemId === 5304),
        false,
      );
      assert.equal(result.batch?.claims?.some((x) => x.confirmed) ?? false, false);
      await start(req);
      assert.equal(writes.length, flag === "missingRecord" ? 0 : 1);
      assert.equal(state.claims.length, flag === "missingRecord" ? 0 : 1);
    },
  );

test("stop in the gap after a successful debit prevents the automatic claim", async (t) => {
  const gap = deferred();
  const { a, base, state, task, writes, start, body, finish } = await setup(t, (ms, signal) => {
    gap.release();
    return defaultPaceWait(ms, signal);
  });
  task[1] = 70;
  const req = body({ task: "recruit", count: 30 }, 70);
  await start(req);
  await gap.wait;
  await a.call(base + "/batches/" + req.requestId + "/stop", 200, {});
  const out = await finish();
  assert.equal(out.batch?.status, "stopped");
  assert.equal(out.batch?.completed, 1);
  assert.equal(writes.length, 1);
  assert.equal(state.claims.length, 0);
});

test("a gap in claimed records or a forged starting tier cannot skip an earlier claim", async (t) => {
  const { state, task, body, start, finish, writes } = await setup(t);
  task[5] = 30123;
  state.claimed[182] = 1;
  const plan = { task: "claim", track: "snow", category: "gold", from: 2, through: 3 } as const;
  await start(body(plan, 30123));
  assert.equal((await finish()).batch?.status, "interrupted");
  state.claimed = {};
  await start(body(plan, 30123));
  assert.equal((await finish()).batch?.status, "interrupted");
  assert.equal(state.claims.length, 0);
  assert.equal(writes.length, 0);
});

test("a single collection processes the two independent tracks and does not open awarded items", async (t) => {
  const { state, task, body, start, finish, writes } = await setup(t);
  task[4] = 1;
  state.wishTask[4] = 6;
  state.jars = 5;
  await start(body({ task: "jar", count: 5 }, 1));
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.deepEqual(
    state.claims.map((v) => v[1]),
    [161, 162, 461, 462],
  );
  assert.equal(result.totals.packs.bottle.acquired, 2);
  assert.equal(result.totals.packs.globe.acquired, 2);
  assert.equal(writes.length, 1);
  assert.equal(result.totals.packs.globe.opened + result.totals.packs.bottle.opened, 0);
});

test("numeric mission markers leave other tasks claimable and prevent claiming already awarded tiers", async (t) => {
  const { a, base, body, task, state, writes, start, finish } = await setup(t);
  Object.assign(task, { 1: 3900, 2: 2000, 3: 0, 4: 0, 5: 41375 });
  state.claimed = { 181: 1798776123, 182: 1798776155, 183: 1798776199, 184: 1798776521 };
  const data = c.SnowOverviewSchema.parse(await a.call(base + "/overview", 200, {}));
  assert.deepEqual(data.claimed?.snow, { recruit: 0, chest: 0, catch: 0, jar: 0, gold: 4 });
  assert.deepEqual(c.snowPending(data, "snow", "recruit"), { from: 1, through: 19, count: 19 });
  assert.equal(c.snowPending(data, "snow", "chest")?.count, 1);
  assert.equal(c.snowPending(data, "snow", "gold")?.count, 0);
  assert.equal(state.claims.length, 0);
  await start(body({ task: "claim", track: "snow", category: "gold", from: 1, through: 4 }, 41375));
  assert.equal((await finish()).batch?.status, "interrupted");
  assert.equal(state.claims.length, 0);
  await start(body({ task: "claim", track: "snow", category: "chest", from: 1, through: 1 }, 2000));
  const result = await finish();
  assert.equal(result.batch?.status, "completed");
  assert.equal(result.batch?.overview?.claimed?.snow.gold, 4);
  assert.equal(result.batch?.overview?.claimed?.snow.chest, 1);
  assert.deepEqual(
    state.claims.map((v) => v[1]),
    [121],
  );
  assert.equal(writes.length, 0);
});

test("claim marker validation isolates malformed values, refuses gaps and never treats a wrong track as an empty record", async () => {
  const { claimedTiers } = await import("./overview.js");
  const counters = { recruit: 180, chest: 2000, catch: 25, jar: 3, gold: 10000 };
  const parse = (record: unknown) => claimedTiers({ record }, "snow", counters);
  assert.deepEqual(
    parse({ 101: true, 102: 0, 121: 1798776000123, 141: false, 161: 1, 181: 7963 }),
    { recruit: 1, chest: 1, catch: 0, jar: 1, gold: 1 },
  );
  assert.equal(parse({ 101: 1, 401: 1 }).recruit, 1);
  for (const v of [-1, NaN, 1.5, "0", "1", {}, null, undefined]) {
    const data = parse({ 101: 1, 121: v, 181: 1 });
    assert.equal(data.chest, null);
    assert.equal(data.recruit, 1);
    assert.equal(data.gold, 1);
  }
  assert.equal(parse({ 102: 1798776000 }).recruit, null);
  assert.equal(parse({ 101: 1, 102: 1, 103: 1721111122 }).recruit, null);
  assert.equal(parse({ 401: 1 }).recruit, null);
  assert.equal(parse({}).recruit, 0);
  assert.equal(parse(undefined).recruit, null);
  assert.equal(parse(null).gold, null);
  assert.equal(claimedTiers({ record: { 401: 1798776000 } }, "wish", counters).recruit, 1);
});

test("claim timeout with a matching marker and award deltas is resolved exactly once, with no next tier", async (t) => {
  const { state, task, stock, body, start, finish, writes } = await setup(t);
  task[1] = 3900;
  stock[5303] = 1652;
  stock[5304] = 12;
  state.claimTimeout = true;
  const req = body(
    { task: "claim", track: "snow", category: "recruit", from: 1, through: 19 },
    3900,
  );
  await start(req);
  const out = await finish();
  assert.equal(out.batch?.status, "stopped");
  assert.equal(out.batch?.claims?.length, 1);
  assert.ok(out.logs[0]?.claim?.readbackAt);
  assert.equal(out.logs[0]?.confirmed, true);
  assert.equal(out.batch?.overview?.items[5304], 20);
  assert.equal(out.batch?.overview?.items[5303], 1668);
  assert.equal(out.totals.packs.globe.acquired, 20);
  assert.equal(out.totals.packs.globe.opened, 0);
  assert.deepEqual(
    out.totals.gains.map((r) => [r.itemId, r.quantity]),
    [
      [5304, "8"],
      [5303, "16"],
    ],
  );
  assert.deepEqual(c.snowPending(out.batch!.overview!, "snow", "recruit"), {
    from: 2,
    through: 19,
    count: 18,
  });
  await start(req);
  assert.equal(state.claims.length, 1);
  assert.equal(writes.length, 0);
});

test("after a disconnected timeout, refreshing only reconciles an exact original before/after pair, once", async (t) => {
  const { a, base, state, task, stock, body, start, finish, read, writes } = await setup(t);
  task[1] = 80;
  stock[5303] = 5;
  stock[5304] = 1;
  state.claimTimeout = true;
  state.readbackOffline = true;
  await start(body({ task: "claim", track: "snow", category: "recruit", from: 1, through: 1 }, 80));
  const out = await finish();
  assert.equal(out.batch?.status, "interrupted");
  assert.equal(out.logs[0]?.confirmed, false);
  state.readbackOffline = false;
  const refresh = () => a.call(base + "/overview", 200, {});
  stock[5304] = 10;
  await refresh();
  assert.equal((await read()).logs[0]?.confirmed, false);
  stock[5304] = 9;
  task[1] = 81;
  await refresh();
  assert.equal((await read()).logs[0]?.confirmed, false);
  task[1] = 80;
  await refresh();
  await refresh();
  const verified = await read();
  assert.equal(verified.batch?.status, "completed");
  assert.equal(verified.logs[0]?.confirmed, true);
  assert.equal(verified.totals.gains.find((g) => g.itemId === 5304)?.quantity, "8");
  assert.equal(verified.totals.spent.length, 0);
  assert.equal(state.claims.length, 1);
  assert.equal(writes.length, 0);
});

for (const mode of ["wrongAmount", "noMarker", "claimRejected"] as const)
  test(
    "an unverified or rejected reward is not converted into a successful claim: " + mode,
    async (t) => {
      const { a, base, state, task, start, finish, body, read } = await setup(t);
      state.claimTimeout = mode !== "claimRejected";
      state[mode] = true;
      task[1] = 80;
      await start(
        body({ task: "claim", track: "snow", category: "recruit", from: 1, through: 1 }, 80),
      );
      await finish();
      await a.call(base + "/overview", 200, {});
      const out = await read();
      assert.equal(out.logs[0]?.confirmed, false);
      assert.equal(out.totals.gains.length, 0);
      assert.equal(state.claims.length, 1);
    },
  );

test("adjustable golden rods send 12 + 12 + 1, hit 25 exactly and claim only the first tier", async (t) => {
  const { start, body, writes, finish, state, stock } = await setup(t);
  const req = body({ task: "catch", count: 25, batchSize: 12 });
  await start(req);
  const out = await finish();
  assert.equal(out.batch?.status, "completed");
  assert.equal(out.batch?.overview?.progress.catch, 25);
  assert.equal(stock[1012], 39);
  assert.deepEqual(
    writes.map((w) => w.slice(0, 2)),
    [
      ["artifact_lottery", 12],
      ["artifact_lottery", 12],
      ["artifact_lottery", 1],
    ],
  );
  assert.deepEqual(
    state.claims.map((x) => x[1]),
    [141],
  );
  assert.deepEqual(out.totals.spent, [{ key: "gold-fishing-rod", count: 25 }]);
  assert.deepEqual(
    out.logs.filter((l) => !l.claim).map((l) => l.count),
    [1, 12, 12],
  );
  await start({ ...req, plan: { task: "catch", count: 25, batchSize: 1 } }, 409);
  assert.equal(writes.length, 3);
});

test("recruit singles finish an exact target and respect cooldown for every request", async (t) => {
  const { start, body, writes, finish, state } = await setup(t);
  state.timers.push(3, 0, 2);
  await start(body({ task: "recruit", count: 32, batchSize: 30 }));
  const out = await finish();
  assert.equal(out.batch?.status, "completed");
  assert.deepEqual(
    writes.map((w) => w[1]),
    [30, 1, 1],
  );
  assert.equal(writes[1]![2] - writes[0]![2], 3500);
  assert.equal(writes[2]![2] - writes[1]![2], 1000);
  await start(body({ task: "recruit", count: 3, batchSize: 1 }, 32));
  assert.equal((await finish()).batch?.status, "completed");
  assert.deepEqual(
    writes.slice(3).map((w) => w[1]),
    [1, 1, 1],
  );
});

test("wood never uses the protected reserve and regular tails consume the physical remainder", async (t) => {
  const { start, body, writes, finish, stock, state } = await setup(t);
  state.clearStack = true;
  stock[2001] = 131;
  stock[2002] = 32;
  stock[2003] = 1;
  stock[2004] = 29;
  const batchSizes = { ...c.DEFAULT_CHEST_BATCHES, 2001: 30 } as const;
  await start(
    body({ task: "chest", counts: { 2001: 30, 2002: 32, 2003: 1, 2004: 29 }, batchSizes }),
  );
  const out = await finish();
  assert.equal(out.batch?.status, "completed");
  assert.deepEqual(
    writes.map((w) => w[1]),
    [30, 30, 2, 1, 29],
  );
  assert.equal(stock[2001], 101);
  assert.equal(out.batch?.overview?.progress.chest, 1820);
  await start(
    body({ task: "chest", counts: { 2001: 1, 2002: 0, 2003: 0, 2004: 0 }, batchSizes }, 1820),
    400,
  );
  assert.equal(writes.length, 5);
});

test("no partial tail against a larger stock, even when earlier groups could have been opened", async (t) => {
  const { start, body, writes, finish, stock } = await setup(t);
  for (const [have, count] of [
    [90, 1],
    [29, 1],
    [29, 22],
    [31, 29],
    [90, 31],
  ] as const) {
    stock[2002] = have;
    await start(
      body({
        task: "chest",
        counts: { 2001: 100, 2002: count, 2003: 0, 2004: 0 },
        batchSizes: c.DEFAULT_CHEST_BATCHES,
      }),
    );
    const out = await finish();
    assert.equal(out.batch?.status, "interrupted");
    assert.equal(writes.length, 0);
  }
});

test("400122 is an explicit rejection only after stock and score are checked, with no fallback writes", async (t) => {
  const { start, body, writes, finish, stock, state } = await setup(t);
  state.chestRejected = true;
  stock[2002] = 18;
  await start(body({ task: "chest", counts: { 2001: 0, 2002: 18, 2003: 0, 2004: 0 } }));
  const out = await finish();
  assert.equal(out.batch?.rejectedCode, 400122);
  assert.equal(out.logs[0]?.rejectedCode, 400122);
  assert.equal(out.totals.spent.length, 0);
  assert.equal(writes.length, 1);
});
for (const mode of ["packTimeout", "packEmpty"] as const)
  test(
    mode +
      " reconciles the exact debit, cached gold and reward stock once; never reopens or continues",
    async (t) => {
      const { start, body, writes, finish, stock, state, read } = await setup(t);
      state[mode] = true;
      stock[5304] = 40;
      stock[1006] = 600;
      const req = body({ task: "pack", kind: "globe", count: 33 }, 40);
      await start(req);
      const out = await finish();
      assert.equal(out.batch?.status, "stopped");
      assert.equal(out.batch?.completed, 1);
      assert.equal(out.logs[0]?.packReadback?.partial, true);
      assert.equal(out.logs[0]?.confirmed, true);
      assert.equal(out.totals.packs.globe.opened, 30);
      assert.equal(out.totals.packs.globe.gold, 6);
      assert.deepEqual(
        out.totals.gains.map((r) => [r.itemId, r.quantity]),
        [
          [5305, "6"],
          [0, "488"],
          [1006, "888"],
        ],
      );
      await start(req);
      assert.equal((await read()).logs.length, 1);
      assert.equal(writes.length, 1);
    },
  );
for (const mode of ["packTimeout", "packEmpty"] as const)
  test(mode + " can reconcile after a disconnected read without opening twice", async (t) => {
    const { a, base, start, body, writes, finish, stock, state, read } = await setup(t);
    state[mode] = true;
    state.packOffline = true;
    stock[5304] = 40;
    stock[1006] = 700;
    await start(body({ task: "pack", kind: "globe", count: 7 }, 40));
    const pending = await finish();
    assert.equal(pending.batch?.status, "interrupted");
    assert.equal(pending.batch?.packCheck, mode === "packEmpty" ? "missing-rewards" : "timeout");
    assert.equal(pending.totals.packs.globe.opened, 0);
    state.packOffline = false;
    t.mock.timers.tick(500);
    await a.call(base + "/overview", 200, {});
    await a.call(base + "/overview", 200, {});
    const next = await read();
    assert.equal(next.batch?.status, "completed");
    assert.equal(next.totals.packs.globe.opened, 7);
    assert.equal(next.totals.packs.globe.gold, 1);
    assert.equal(writes.length, 1);
  });

test("do not reconcile if the observed gains need more drops than the opened count", async (t) => {
  const { a, base, start, body, writes, finish, stock, state, read } = await setup(t);
  state.packTimeout = true;
  state.packOffline = true;
  stock[5304] = 40;
  stock[1006] = 700;
  await start(body({ task: "pack", kind: "globe", count: 5 }, 40));
  assert.equal((await finish()).batch?.status, "interrupted");
  state.packOffline = false;
  stock[5305] = stock[5305]! + 3; // 4 gold + iron + diamond cannot belong to 5 globes.
  await a.call(base + "/overview", 200, {});
  await a.call(base + "/overview", 200, {});
  const next = await read();
  assert.equal(next.batch?.status, "interrupted");
  assert.equal(next.totals.packs.globe.opened, 0);
  assert.equal(next.totals.gains.length, 0);
  assert.equal(writes.length, 1);
});
