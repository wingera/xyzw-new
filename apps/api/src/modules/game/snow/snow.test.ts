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
    ConstantConf: {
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
  };
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {},
    async sendCommand(_, { command, payload }) {
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: unknown;
      if (command === "role_getroleinfo") {
        data = {
          role: {
            roleId: 667,
            ...(state.missingWallet
              ? {}
              : { boxPoint: state.wallet.balance, boxPointLastReward: state.wallet.lastReward }),
            gold: 99,
            diamond: 710,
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
              2701011: state.noTask ? {} : { task },
              2701016: { task: { 2: 120 } },
            },
          },
        };
      else if (command === "bottlehelper_getinfo")
        data = {
          role: {
            bottleHelpers: { bottleHelper: { 0: { bottleType: 0, obtainCnt: state.jars } } },
          },
        };
      else if (command === "item_batchclaimboxpointreward") {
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
      if (state.invalid) config.ConstantConf.consumeActivityChestNum = 10;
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

test("snow reads the current sparse map, isolates roles and requires CSRF, full groups and a valid target", async (t) => {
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
    { task: "catch", count: 25 },
    { task: "recruit", count: -30 },
    { task: "chest", counts: { 2001: 30, 2002: 0, 2003: 0, 2004: 0 } },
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
  assert.equal(first.logs.length, 4);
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
  assert.equal(last.logs[0]?.count, 8);
  assert.deepEqual(
    writes.map((v) => v[1]),
    [100, 30, 30, 30, 30, 30, 30, 8],
  );
  assert.ok(writes.every((w, i) => !i || w[2] - writes[i - 1]![2] === 1000));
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
  const { start, body, writes, finish, state } = await setup(t);
  state.timers.push(3, 0, 5, null, null, 2.25, 0);
  await start(body({ task: "chest", counts: { 2001: 300, 2002: 0, 2003: 0, 2004: 0 } }));
  assert.equal((await finish()).batch?.cooldown?.seconds, 5);
  await start(body({ task: "catch", count: 60 }));
  assert.equal((await finish()).batch?.cooldown?.seconds, 5);
  await start(body({ task: "recruit", count: 60 }));
  const result = await finish();
  assert.equal(result.batch?.cooldown?.seconds, 0);
  assert.deepEqual(
    writes.slice(1).map((w, i) => w[2] - writes[i]![2]),
    [3500, 1000, 1000, 1000, 3500, 2750],
  );
});

test("box error 400312 and unchanged readback are recorded as refused, never charged or replayed", async (t) => {
  const { start, body, writes, finish, state } = await setup(t);
  state.timers.push(3);
  state.rejectAt = 2;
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
