import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate as next } from "node:timers/promises";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import * as c from "@xyzw/contracts";
import { commands, type CommandName } from "@xyzw/protocol";
import { account, fixture, key } from "../../../test/client.js";
import { openDatabase } from "../../../db/client.js";
import { resourceBatches } from "../../../db/schema/game.js";
import {
  executeResourceBatch,
  newResourceBatch,
} from "./resourceBatchExecution.js";
import { interruptAbandonedBatches } from "./resourceBatches.js";
import { readBatchBalances } from "../resources.js";

function latch() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}
const chest = { actionId: "chest", itemId: 2001, count: 27 } as const;
const monthly = {
  actionId: "monthly.fill",
  fish: 320,
  arena: 240,
  teamId: 4,
} as const;
async function setup(t: TestContext, now = "2026-12-16T10:00:00+08:00") {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
  const db = openDatabase(":memory:");
  const calls: string[] = [];
  const items: Record<number, number> = {
    2001: 70,
    1001: 100,
    1011: 80,
    1012: 20,
    1007: 6,
  };
  const state = {
    fish: 307,
    arena: 238,
    team: 2,
    failAt: 0,
    writeCount: 0,
    loss: 0,
    returnedRods: 0,
    freeUsed: undefined as number | undefined,
    freezeFree: false,
    freezeFish: false,
    chargeFree: false,
    fishGroups: [] as number[],
    recruitGroups: [] as number[],
    battleId: undefined as number | undefined,
    badRead: false,
    missingProgress: false,
    partial: false,
    connectFail: false,
    restoreFail: false,
    hook: async (_cmd: string) => {},
    disconnect: () => {},
  };
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async disconnect() {
      state.disconnect();
    },
    async connect() {
      if (state.connectFail) throw new Error("private detail");
    },
    async sendCommand(_, { command, payload }) {
      calls.push(command);
      commands[command as CommandName].payload.parse(payload ?? {});
      await state.hook(command);
      let data: unknown = {};
      function spend(id: number, n: number) {
        state.writeCount++;
        items[id] = items[id]! - n + state.loss;
      }
      switch (command) {
        case "role_getroleinfo":
          data = {
            role: {
              gold: 0,
              diamond: 0,
              items: state.badRead ? {} : { ...items },
              ...(state.freeUsed !== undefined && {
                statistics: {
                  "artifact:normal:lottery:time": Math.floor(Date.now() / 1000),
                  "ar:normal:lo:cnt": state.freeUsed,
                },
              }),
            },
          };
          break;
        case "activity_get":
          data = state.missingProgress
            ? {}
            : {
                myMonthInfo: { 2: { num: state.fish } },
                myArenaInfo: { num: state.arena },
              };
          break;
        case "item_openbox":
          spend(Number(payload?.itemId), Number(payload?.number));
          break;
        case "hero_recruit":
          assert.equal(payload?.byClub, false);
          state.recruitGroups.push(Number(payload?.recruitNumber));
          spend(1001, Number(payload?.recruitNumber));
          break;
        case "artifact_lottery": {
          const n = Number(payload?.lotteryNumber);
          state.fishGroups.push(n);
          if (
            payload?.type === 1 &&
            state.freeUsed !== undefined &&
            state.freeUsed < 3
          ) {
            if (!state.freezeFree) state.freeUsed++;
            spend(1011, state.chargeFree ? 1 : 0);
          } else spend(payload?.type === 1 ? 1011 : 1012, n);
          if (state.returnedRods) {
            items[1011] = items[1011]! + state.returnedRods;
            data = {
              reward: [{ type: 3, itemId: 1011, value: state.returnedRods }],
            };
          }
          if (!state.freezeFish) state.fish += state.partial ? 1 : n;
          break;
        }
        case "fight_startlevel":
          data = { version: 7 };
          break;
        case "arena_startarea":
          data = { areaArena: { phase: 1 } };
          break;
        case "arena_getareatarget":
          data = { list: [{ roleId: 45 }] };
          break;
        case "fight_startareaarena":
          spend(1007, 1);
          assert.deepEqual(payload, { targetId: 45, battleVersion: 7 });
          state.arena++;
          data = { battleId: state.battleId ?? state.arena };
          break;
        case "presetteam_getinfo":
          data = { presetTeamInfo: { useTeamId: state.team } };
          break;
        case "presetteam_saveteam":
          if (state.restoreFail && payload?.teamId === 2)
            throw new Error("private detail");
          state.team = Number(payload?.teamId);
          break;
        default:
          throw new Error("Unexpected command");
      }
      if (
        state.failAt === state.writeCount &&
        [
          "item_openbox",
          "hero_recruit",
          "artifact_lottery",
          "fight_startareaarena",
        ].includes(command)
      )
        return { command, ok: false, errorMessage: "private detail" };
      return { command, ok: true, data };
    },
  };
  const client = fixture(t, undefined, { adapter, db });
  const a = await client();
  await a.call("register", 200, account());
  const add = async (name: string) =>
    c.RoleSummarySchema.parse(
      await a.call("/roles", 200, { name, server: "1", rawToken: key() }),
    ).id;
  const roleId = await add("A");
  const base = "/game/roles/" + roleId + "/resource-batches";
  const start = async (
    action: c.ResourceAction = chest,
    requestId: string = randomUUID(),
  ) =>
    c.ResourceBatchSchema.parse(await a.call(base, 200, { action, requestId }));
  const read = async (id: string) =>
    c.ResourceBatchSchema.parse(
      await a.call(base + "/" + id, 200, undefined, "GET"),
    );
  const end = async (id: string) => {
    for (let i = 0; i < 20; i++) {
      await next();
      const b = await read(id);
      if (b.status !== "running" && b.status !== "stopping") return b;
    }
    throw new Error("batch still active");
  };
  const stop = async (id: string) =>
    c.ResourceBatchSchema.parse(
      await a.call(base + "/" + id + "/stop", 200, {}),
    );
  const block = (when: (cmd: string) => boolean) => {
    const reached = latch(),
      gate = latch();
    state.hook = async (cmd) => {
      if (when(cmd)) {
        reached.release();
        await gate.wait;
      }
    };
    return { reached: reached.wait, release: gate.release };
  };
  return {
    a,
    add,
    client,
    db,
    items,
    calls,
    state,
    roleId,
    base,
    start,
    read,
    end,
    stop,
    block,
  };
}

test(
  "C3 in-flight stop, request recovery, exclusion, receipt and monotonic progress",
  { timeout: 5000 },
  async (t) => {
    const { a, base, start, read, end, stop, block, state, roleId, calls } =
      await setup(t);
    const gate = block(
      (cmd) => cmd === "item_openbox" && state.writeCount === 1,
    );
    const first = await start();
    await gate.reached;
    try {
      const live = await read(first.batchId);
      assert.equal(live.status, "running");
      assert.deepEqual(live.lines, [
        {
          key: "wooden-chest",
          planned: 27,
          completed: 10,
          unconfirmed: 10,
          remaining: 7,
          before: 70,
          balance: 60,
        },
      ]);
      assert.ok(live.version > first.version);
      const before = calls.length;
      assert.deepEqual(await start(chest, first.requestId), live);
      for (const query of ["", "?requestId=" + first.requestId]) {
        assert.deepEqual(await a.call(base + query, 200, undefined, "GET"), {
          roleId,
          batch: live,
        });
      }
      await a.call(base, 409, { action: chest, requestId: randomUUID() });
      await a.call(base, 409, {
        action: { ...chest, count: 1 },
        requestId: first.requestId,
      });
      await a.call(base + "/" + first.batchId + "/verify", 409, {});
      await a.call("/game/roles/" + roleId + "/resources/refresh", 409, {});
      const stopping = await stop(first.batchId);
      assert.equal(stopping.status, "stopping");
      assert.deepEqual(await stop(first.batchId), stopping);
      assert.equal(calls.length, before);
    } finally {
      gate.release();
    }
    const final = await end(first.batchId);
    assert.equal(final.reason, "user_stop");
    assert.equal(final.status, "stopped");
    assert.deepEqual(final.lines, [
      {
        key: "wooden-chest",
        planned: 27,
        completed: 20,
        unconfirmed: 0,
        remaining: 7,
        before: 70,
        balance: 50,
      },
    ]);
    assert.deepEqual(await stop(first.batchId), final);
    assert.deepEqual(await start(chest, first.requestId), final);
    assert.equal(state.writeCount, 2);
    const logs = c.OperationLogsSchema.parse(
      await a.call(
        "/tasks/roles/" + roleId + "/operation-logs?batchId=" + first.batchId,
        200,
        undefined,
        "GET",
      ),
    );
    assert.deepEqual(
      logs.items.map((row) => row.sequence),
      [2, 1],
    );
    assert.ok(logs.items.every((row) => row.batchId === first.batchId));
  },
);

test(
  "C3 stop during preliminary inventory, readback or arena lookup blocks the next write",
  { timeout: 5000 },
  async (t) => {
    const { start, end, stop, block, state, calls } = await setup(t);
    for (const stage of ["before", "after", "target"]) {
      const gate = block((cmd) =>
        stage === "target"
          ? cmd === "arena_getareatarget"
          : cmd === "role_getroleinfo" &&
            (stage === "before" || state.writeCount === 1),
      );
      const batch = await start(
        stage === "target" ? { ...monthly, fish: 0 } : chest,
      );
      await gate.reached;
      try {
        await stop(batch.batchId);
      } finally {
        gate.release();
      }
      const final = await end(batch.batchId);
      assert.equal(final.status, "stopped");
      assert.equal(final.lines[0]?.completed, stage === "after" ? 10 : 0);
      assert.equal(state.team, 2);
    }
    assert.equal(state.writeCount, 1);
    assert.ok(!calls.includes("fight_startareaarena"));
  },
);

test("C3 chest, recruit, gold rod and monthly batches confirm exact quantities, no work at goal", async (t) => {
  const { start, end, items, state, calls } = await setup(t);
  for (const action of [
    chest,
    { actionId: "recruit", count: 100 },
    { actionId: "fish", type: 2, count: 17 },
    monthly,
  ] as const) {
    const batch = await end((await start(action)).batchId);
    assert.equal(batch.status, "completed");
    assert.ok(
      batch.lines.every(
        (line) =>
          line.completed === line.planned &&
          !line.remaining &&
          !line.unconfirmed,
      ),
    );
    if (action.actionId === "monthly.fill") {
      assert.deepEqual(batch.initial, { fish: 324, arena: 238 });
      assert.deepEqual(
        batch.lines.map((l) => l.completed),
        [0, 2],
      );
    }
  }
  assert.equal(items[1001], 0);
  assert.equal(items[1012], 3);
  assert.equal(state.team, 2);
  calls.length = 0;
  const empty = await end((await start(monthly)).batchId);
  assert.equal(empty.status, "completed");
  assert.deepEqual(calls, ["activity_get"]);
  state.fish = 307;
  const fish = await end((await start(monthly)).batchId);
  assert.deepEqual(
    fish.lines.map((l) => l.completed),
    [13, 0],
  );
  assert.deepEqual(fish.progress, { fish: 320, arena: 240 });
});

test("C3 lost reply reads back once, keeps original receipts and never resends", async (t) => {
  const { a, base, roleId, start, end, state, calls, read, items } =
    await setup(t);
  state.failAt = 2;
  const batch = await end((await start()).batchId);
  assert.equal(batch.reason, "upstream_error");
  assert.equal(batch.lines[0]!.completed, 20);
  assert.equal(batch.lines[0]!.remaining, 7);
  assert.deepEqual(calls, [
    "role_getroleinfo",
    "item_openbox",
    "role_getroleinfo",
    "item_openbox",
    "role_getroleinfo",
  ]);
  assert.ok(!JSON.stringify(batch).includes("private detail"));
  const logs = c.OperationLogsSchema.parse(
    await a.call(
      "/tasks/roles/" + roleId + "/operation-logs?batchId=" + batch.batchId,
      200,
      undefined,
      "GET",
    ),
  );
  assert.deepEqual(
    logs.items.map((row) => row.receipt.status),
    ["unconfirmed", "responded"],
  );
  items[2001] = 48;
  const verify = c.ResourceBatchVerificationSchema.parse(
    await a.call(base + "/" + batch.batchId + "/verify"),
  );
  assert.deepEqual(verify.balances, [{ key: "wooden-chest", value: 48 }]);
  assert.equal(verify.batchId, batch.batchId);
  assert.deepEqual(await read(batch.batchId), batch);
  assert.equal(state.writeCount, 2);
});

test("C3 unreadable post-write balance stays uncertain, later manual check is read-only", async (t) => {
  const { a, base, start, end, read, state } = await setup(t);
  state.hook = async () => {
    state.badRead = state.writeCount > 0;
  };
  const batch = await end((await start()).batchId);
  assert.equal(batch.status, "failed");
  assert.deepEqual(batch.lines, [
    {
      key: "wooden-chest",
      planned: 27,
      completed: 0,
      unconfirmed: 10,
      remaining: 17,
      before: 70,
      balance: 70,
    },
  ]);
  const url = base + "/" + batch.batchId + "/verify";
  await a.call(url, 502, {});
  state.hook = async () => {};
  state.badRead = false;
  const checked = c.ResourceBatchVerificationSchema.parse(
    await a.call(url, 200, {}),
  );
  assert.equal(checked.balances[0]?.value, 60);
  assert.deepEqual(await read(batch.batchId), batch);
  assert.equal(state.writeCount, 1);
});

test("C3 bad balance, insufficient inventory, missing progress and connection failure stop safely", async (t) => {
  const { items, start, end, state } = await setup(t);
  const run = async (action: c.ResourceAction = chest) =>
    end((await start(action)).batchId);
  items[2001] = 13;
  const low = await run();
  assert.equal(low.reason, "insufficient_balance");
  assert.equal(low.lines[0]?.remaining, 17);
  items[2001] = 40;
  state.loss = 1;
  const mismatch = await run();
  assert.equal(mismatch.reason, "balance_mismatch");
  assert.equal(mismatch.lines[0]?.balance, 31);
  assert.equal(mismatch.lines[0]?.unconfirmed, 10);
  state.loss = 0;
  state.partial = true;
  const progress = await run(monthly);
  assert.equal(progress.reason, "progress_mismatch");
  assert.equal(progress.lines[0]?.completed, 0);
  assert.equal(progress.progress?.fish, 308);
  state.missingProgress = true;
  assert.equal((await run(monthly)).lines[0]?.remaining, null);
  state.connectFail = true;
  assert.equal((await run()).reason, "upstream_error");
  assert.equal(state.writeCount, 3);
});

test("C3 Shanghai rollover after a write preserves previous progress and stops consumption", async (t) => {
  const { start, end, state } = await setup(t, "2026-12-31T23:59:59+08:00");
  state.hook = async (cmd) => {
    if (cmd === "artifact_lottery") t.mock.timers.tick(1000);
  };
  const batch = await end((await start(monthly)).batchId);
  assert.equal(batch.reason, "period_changed");
  assert.equal(batch.progress?.fish, 307);
  assert.equal(batch.lines[0]?.unconfirmed, 10);
  assert.equal(batch.lines[0]?.remaining, 3);
  assert.equal(state.writeCount, 1);
  assert.equal(
    (await end((await start({ ...monthly, fish: 0 })).batchId)).reason,
    "arena_closed",
  );
});

test("C3 restoration failure is explicit even after all challenges were verified", async (t) => {
  const { start, end, state } = await setup(t);
  state.restoreFail = true;
  const batch = await end((await start({ ...monthly, fish: 0 })).batchId);
  assert.equal(batch.reason, "lineup_unconfirmed");
  assert.equal(batch.lines[0]?.completed, 2);
  assert.equal(batch.status, "failed");
});

test("C3 roles, authentication, CSRF, invalid input and response invariants", async (t) => {
  const { a, client, add, base, start, end, calls, roleId } = await setup(t);
  const guest = await client(),
    b = await client();
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const other = await add("B");
  const requestId = randomUUID();
  await guest.call(base, 401, undefined, "GET");
  await b.call(base, 404, { requestId, action: chest });
  await a.call(base + "?requestId=bad", 400, undefined, "GET");
  for (const action of [
    { ...chest, count: 101 },
    { ...chest, itemId: 1999 },
    { ...chest, command: "bad" },
    { ...monthly, fish: 0, arena: 0 },
    { actionId: "level" },
  ])
    await a.call(base, 400, { requestId, action });
  assert.deepEqual(await a.call(base, 200, undefined, "GET"), {
    roleId,
    batch: null,
  });
  assert.equal(calls.length, 0);
  const batch = await end((await start()).batchId);
  const spec = await a.app.inject("/api/v1/openapi.json");
  assert.equal(spec.statusCode, 200);
  const paths = spec.json().paths;
  const root = "/api/v1/game/roles/{roleId}/resource-batches";
  for (const [suffix, method] of [
    ["", "get"],
    ["", "post"],
    ["/{batchId}", "get"],
    ["/{batchId}/stop", "post"],
    ["/{batchId}/verify", "post"],
  ] as const) {
    const route = paths[root + suffix][method];
    assert.ok(route.responses["200"].content["application/json"]);
    assert.ok(route.responses["4XX"]);
  }
  const url = base + "/" + batch.batchId;
  for (const path of [url, url + "/stop", url + "/verify"]) {
    const method = path === url ? "GET" : "POST";
    await b.call(path, 404, undefined, method);
    await a.call(path.replace(roleId, other), 404, undefined, method);
    await guest.call(path, 401, undefined, method);
  }
  for (const path of [base, url + "/stop", url + "/verify"]) {
    const res = await a.app.inject({
      url: "/api/v1" + path,
      method: "POST",
      payload: {},
      cookies: a.cookies,
    });
    assert.equal(res.statusCode, 403);
  }
  await a.call(url + "/stop", 400, { batchId: randomUUID() });
  await a.call(url + "/verify", 400, { command: "item_openbox" });
  for (const line of [
    { key: "arena-ticket" },
    { completed: 30 },
    { remaining: 1 },
    { balance: 0 },
    { unconfirmed: 1 },
  ]) {
    assert.ok(
      !c.ResourceBatchSchema.safeParse({
        ...batch,
        lines: [{ ...batch.lines[0], ...line }],
      }).success,
    );
  }
});

test("C3 service startup marks abandoned work interrupted without replay", async (t) => {
  const { db, roleId, calls } = await setup(t);
  const snapshot = newResourceBatch(roleId, randomUUID(), {
    action: chest,
    requestId: randomUUID(),
  });
  Object.assign(snapshot.lines[0]!, {
    completed: 10,
    remaining: 7,
    unconfirmed: 10,
    before: 70,
    balance: 60,
  });
  db.insert(resourceBatches)
    .values({
      roleId,
      batchId: snapshot.batchId,
      requestId: snapshot.requestId,
      active: true,
      snapshot,
    })
    .run();
  interruptAbandonedBatches(db);
  const recovered = c.ResourceBatchSchema.parse(
    db.select().from(resourceBatches).get()?.snapshot,
  );
  assert.equal(recovered.reason, "interrupted");
  assert.deepEqual(recovered.lines, snapshot.lines);
  assert.deepEqual(calls, []);
});

test(
  "C3 close disconnects outstanding work without another write",
  { timeout: 5000 },
  async (t) => {
    const { a, block, state, start, calls } = await setup(t);
    const gate = block((cmd) => cmd === "item_openbox");
    state.disconnect = gate.release;
    await start();
    await gate.reached;
    await a.app.close();
    assert.deepEqual(calls, ["role_getroleinfo", "item_openbox"]);
  },
);

test("C3 requires explicit inventory and rejects ambiguous item counts and rod aliases", () => {
  const bag = (items: unknown) => ({ role: { gold: 1, diamond: 2, items } });
  for (const items of [
    {},
    { 1001: { num: 8, count: 7 } },
    { 2001: { itemId: 1001, quantity: 8 } },
    [
      { id: 1001, num: 4 },
      { id: 1001, num: 4 },
    ],
    [
      { id: 1001, num: 4 },
      { id: 1001, num: 6 },
    ],
    { 1001: -1 },
  ]) {
    assert.throws(() => readBatchBalances(bag(items), ["recruit-token"]));
  }
  assert.throws(() =>
    readBatchBalances(
      { role: { ...bag({ 1011: 4 }).role, fish: { rod: 8 } } },
      ["normal-fishing-rod"],
    ),
  );
  assert.deepEqual(readBatchBalances(bag({ 1001: 0 }), ["recruit-token"]), [
    { key: "recruit-token", value: 0 },
  ]);
  assert.throws(() =>
    readBatchBalances(
      { role: { ...bag({ 1001: 10 }).role, inventory: { 1001: 11 } } },
      ["recruit-token"],
    ),
  );
});

test(
  "C3 stop while checking a team prevents the first switch, and repeated stops cannot affect another batch",
  { timeout: 5000 },
  async (t) => {
    const { start, end, stop, block, calls } = await setup(t);
    const gate = block((cmd) => cmd === "presetteam_getinfo");
    const first = await start({ ...monthly, fish: 0 });
    await gate.reached;
    try {
      await stop(first.batchId);
    } finally {
      gate.release();
    }
    const stopped = await end(first.batchId);
    assert.equal(stopped.status, "stopped");
    assert.ok(!calls.includes("presetteam_saveteam"));
    const pending = block((cmd) => cmd === "hero_recruit");
    const second = await start({ actionId: "recruit", count: 11 });
    await pending.reached;
    try {
      assert.deepEqual(await stop(first.batchId), stopped);
    } finally {
      pending.release();
    }
    assert.equal((await end(second.batchId)).status, "completed");
  },
);

test("C3 keeps available evidence if only one monthly readback succeeds", async (t) => {
  const { start, end, state } = await setup(t);
  state.hook = async () => {
    state.badRead = state.writeCount === 1;
  };
  const first = await end((await start(monthly)).batchId);
  assert.equal(first.reason, "upstream_error");
  assert.equal(first.lines[0]?.unconfirmed, 10);
  assert.equal(first.progress?.fish, 317);
  state.hook = async () => {
    state.badRead = false;
    state.missingProgress = state.writeCount === 2;
  };
  const second = await end((await start(monthly)).batchId);
  assert.equal(second.reason, "upstream_error");
  assert.equal(second.lines[0]?.unconfirmed, 3);
  assert.equal(second.lines[0]?.balance, 67);
  assert.equal(state.writeCount, 2);
});

test("C3 maximum monthly plan preserves 272 ordered operations and both balances", async (t) => {
  const { start, end, state, items, a, roleId } = await setup(t);
  state.fish = state.arena = 0;
  items[1011] = 320;
  items[1007] = 240;
  const result = await end((await start(monthly)).batchId);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.progress, { fish: 320, arena: 240 });
  assert.deepEqual(
    result.lines.map((row) => [row.completed, row.balance, row.remaining]),
    [
      [320, 0, 0],
      [240, 0, 0],
    ],
  );
  assert.equal(state.team, 2);
  assert.equal(state.writeCount, 272);
  const path =
    "/tasks/roles/" +
    roleId +
    "/operation-logs?batchId=" +
    result.batchId +
    "&pageSize=100";
  const sequences: number[] = [];
  let anchor: number | undefined;
  for (let page = 1; page <= 3; page++) {
    const logs = c.OperationLogsSchema.parse(
      await a.call(
        path + "&page=" + page + (anchor ? "&anchor=" + anchor : ""),
        200,
        undefined,
        "GET",
      ),
    );
    anchor = logs.anchor;
    assert.equal(logs.pagination.total, 272);
    sequences.push(...logs.items.map((row) => row.sequence));
  }
  assert.deepEqual(
    sequences,
    Array.from({ length: 272 }, (_, i) => 272 - i),
  );
});

const fishAction = { actionId: "fish", type: 1, count: 3 } as const;
test("monthly fishing counts 10 casts on a net debit of 8 only with the two-rod receipt", async (t) => {
  const { state, items, start, end, read } = await setup(t);
  state.fish = 6;
  items[1011] = 4996;
  state.returnedRods = 2;
  const req = { actionId: "monthly.fill", fish: 10, arena: 0 } as const;
  const result = await end((await start(req)).batchId);
  const row = result.lines[0]!;
  assert.equal(result.status, "completed");
  assert.equal(result.progress?.fish, 16);
  assert.deepEqual(
    [row.before, row.balance, row.completed, row.rodsReturned],
    [4996, 4988, 10, 2],
  );
  assert.deepEqual(await read(result.batchId), result);
  assert.equal(
    c.ResourceBatchSchema.safeParse({
      ...result,
      lines: [{ ...row, rodsReturned: 3 }],
    }).success,
    false,
  );
  state.returnedRods = 0;
  state.loss = 2;
  const wrong = await end((await start(req)).batchId);
  assert.equal(wrong.reason, "balance_mismatch");
  assert.equal(wrong.lines[0]?.unconfirmed, 10);
  assert.deepEqual(state.fishGroups, [10, 10]);
});

test("returned rods are usable on later groups, with independent progress and free checks", async (t) => {
  const { state, items, start, end } = await setup(t);
  state.freeUsed = 2;
  state.returnedRods = 2;
  items[1011] = 8;
  const result = await end((await start({ ...monthly, arena: 0 })).batchId);
  assert.equal(result.status, "completed");
  assert.deepEqual(state.fishGroups, [1, 10, 2]);
  assert.equal(result.lines[0]?.rodsReturned, 6);
  assert.equal(result.lines[0]?.fishing?.rodsUsed, 12);
  assert.equal(result.lines[0]?.fishing?.freeCompleted, 1);
  assert.equal(items[1011], 2);
  const ordinary = await end(
    (await start({ ...fishAction, count: 1 })).batchId,
  );
  assert.equal(ordinary.status, "completed");
  assert.equal(ordinary.lines[0]?.rodsReturned, 2);
  state.freezeFish = true;
  state.fish = 300;
  const mismatch = await end(
    (await start({ ...monthly, fish: 1, arena: 0 })).batchId,
  );
  assert.equal(mismatch.reason, "progress_mismatch");
  assert.equal(mismatch.lines[0]?.rodsReturned, undefined);
});

test("month-end confirmation blocks a changed day and a higher actual paid cost", async (t) => {
  const { a, base, state, start, end } = await setup(t);
  state.fish = 270;
  state.freeUsed = 3;
  const monthEnd = { date: "2026-12-16", fish: 3, arena: null };
  const action = { ...monthly, fish: 5, arena: 0, monthEnd };
  await a.call(base, 409, {
    requestId: randomUUID(),
    action: {
      ...action,
      monthEnd: { ...monthEnd, date: "2026-12-15" },
    },
  });
  const blocked = await end((await start(action)).batchId);
  assert.equal(blocked.reason, "progress_mismatch");
  assert.equal(state.writeCount, 0);
  state.freeUsed = 0;
  const result = await end((await start(action)).batchId);
  assert.equal(result.status, "completed");
  assert.deepEqual(state.fishGroups, [1, 1, 1, 2]);
  assert.equal(result.progress?.fish, 275);
});
test("three proven free casts work with zero rods, verification is read-only and the request ID is stable", async (t) => {
  const { state, items, start, end, read, base, a } = await setup(t);
  items[1011] = 0;
  state.freeUsed = 0;
  const batch = await end((await start(fishAction)).batchId);
  assert.equal(batch.status, "completed");
  const line = batch.lines[0]!;
  assert.deepEqual(
    [line.before, line.balance, line.completed, line.unconfirmed],
    [0, 0, 3, 0],
  );
  assert.deepEqual(line.fishing, {
    date: "2026-12-16",
    freeBefore: 3,
    freeCompleted: 3,
    freeRemaining: 0,
    rodsUsed: 0,
    progressBefore: 307,
    progress: 310,
  });
  assert.deepEqual(await start(fishAction, batch.requestId), batch);
  const result = c.ResourceBatchVerificationSchema.parse(
    await a.call(base + "/" + batch.batchId + "/verify"),
  );
  assert.deepEqual(result.fishing, {
    date: "2026-12-16",
    freeRemaining: 0,
    progress: 310,
  });
  assert.equal(result.progress, null);
  assert.deepEqual(await read(batch.batchId), batch);
  assert.deepEqual(state.fishGroups, [1, 1, 1]);
  for (const mutation of [
    { freeBefore: 1 },
    { freeCompleted: 2 },
    { rodsUsed: 3 },
    { date: "2026-12-17" },
    { freeRemaining: 2 },
    { progress: 311 },
  ]) {
    assert.ok(
      !c.ResourceBatchSchema.safeParse({
        ...batch,
        lines: [{ ...line, fishing: { ...line.fishing, ...mutation } }],
      }).success,
    );
  }
});

test("ordinary and monthly rods separate free casts, actual rods, progress and the last partial paid group", async (t) => {
  const { state, items, start, end } = await setup(t);
  state.freeUsed = 1;
  items[1011] = 11;
  const batch = await end((await start(monthly)).batchId);
  assert.equal(batch.status, "completed");
  assert.deepEqual(state.fishGroups, [1, 1, 10, 1]);
  const row = batch.lines[0]!;
  assert.equal(row.completed, 13);
  assert.deepEqual(row.fishing, {
    date: "2026-12-16",
    freeBefore: 2,
    freeCompleted: 2,
    freeRemaining: 0,
    rodsUsed: 11,
    progressBefore: 307,
    progress: 320,
  });
  assert.deepEqual(batch.progress, { fish: 320, arena: 240 });
  assert.equal(items[1011], 0);
  state.freeUsed = 2;
  const second = await end((await start(fishAction)).batchId);
  assert.equal(second.reason, "insufficient_balance");
  assert.equal(second.lines[0]!.completed, 1);
  assert.equal(second.lines[0]!.remaining, 2);
  assert.equal(second.lines[0]!.fishing?.freeCompleted, 1);
  assert.equal(state.writeCount, 7);
});

test("unchanged free counter, unexpected charge or stale progress leave exactly one cast uncertain", async (t) => {
  const { state, items, start, end } = await setup(t);
  for (const mode of ["freezeFree", "chargeFree", "freezeFish"] as const) {
    state.freeUsed = 1;
    state[mode] = true;
    const batch = await end((await start(fishAction)).batchId);
    const line = batch.lines[0]!;
    assert.equal(
      batch.reason,
      mode === "chargeFree" ? "balance_mismatch" : "progress_mismatch",
    );
    assert.deepEqual(
      [line.unconfirmed, line.completed, line.remaining],
      [1, 0, 2],
    );
    state[mode] = false;
  }
  assert.equal(items[1011], 79);
  assert.deepEqual(state.fishGroups, [1, 1, 1]);
});

test("missing free evidence cannot turn an unchanged inventory into a free cast", async (t) => {
  const { state, items, start, end } = await setup(t);
  items[1011] = 0;
  assert.equal(
    (await end((await start(fishAction)).batchId)).reason,
    "insufficient_balance",
  );
  items[1011] = 10;
  state.loss = 1;
  const result = await end((await start({ ...fishAction, count: 1 })).batchId);
  assert.equal(result.reason, "balance_mismatch");
  assert.equal(result.lines[0]!.unconfirmed, 1);
  assert.equal(result.lines[0]!.fishing, undefined);
  assert.deepEqual(state.fishGroups, [1]);
});

test("free fishing across Shanghai midnight halts without charging later casts", async (t) => {
  const { start, end, state } = await setup(t, "2026-12-16T23:59:59+08:00");
  state.freeUsed = 0;
  state.hook = async (command) => {
    if (command === "artifact_lottery") t.mock.timers.tick(1000);
  };
  const batch = await end((await start(fishAction)).batchId);
  assert.equal(batch.reason, "period_changed");
  assert.equal(batch.lines[0]?.unconfirmed, 1);
  assert.equal(batch.lines[0]?.fishing?.freeCompleted, 0);
  assert.deepEqual(state.fishGroups, [1]);
});

test("lost free reply never replays, even after a confirmed counter and progress readback", async (t) => {
  const { start, end, state } = await setup(t);
  state.freeUsed = 0;
  state.failAt = 1;
  const batch = await end((await start(fishAction)).batchId);
  assert.equal(batch.reason, "upstream_error");
  assert.equal(batch.lines[0]?.completed, 1);
  assert.equal(batch.lines[0]?.fishing?.freeCompleted, 1);
  assert.equal(batch.lines[0]?.remaining, 2);
  assert.deepEqual(state.fishGroups, [1]);
});

test("recruitment sends ten then singles and stops at the first unconfirmed inventory", async (t) => {
  const { state, start, end } = await setup(t);
  const action = { actionId: "recruit" as const, count: 17 };
  const result = await end((await start(action)).batchId);
  assert.equal(result.status, "completed");
  assert.deepEqual(state.recruitGroups, [10, 1, 1, 1, 1, 1, 1, 1]);
  state.loss = 1;
  const failed = await end((await start({ ...action, count: 7 })).batchId);
  assert.equal(failed.reason, "balance_mismatch");
  assert.equal(failed.lines[0]?.unconfirmed, 1);
  assert.equal(state.recruitGroups.length, 9);
});

test("arena rejects missing or repeated battle IDs, leaves the last fight pending and restores the team", async (t) => {
  const { state, start, end, calls } = await setup(t);
  state.battleId = 0;
  const invalid = await end((await start({ ...monthly, fish: 0 })).batchId);
  assert.equal(invalid.reason, "upstream_error");
  assert.equal(invalid.lines[0]?.unconfirmed, 1);
  assert.equal(invalid.lines[0]?.completed, 0);
  state.battleId = 99;
  state.arena = 237;
  const repeated = await end((await start({ ...monthly, fish: 0 })).batchId);
  assert.equal(repeated.reason, "upstream_error");
  assert.equal(repeated.lines[0]?.completed, 1);
  assert.equal(repeated.lines[0]?.unconfirmed, 1);
  assert.equal(repeated.lines[0]?.remaining, 1);
  assert.equal(state.writeCount, 3);
  assert.equal(state.team, 2);
  assert.equal(calls.filter((c) => c === "arena_startarea").length, 2);
  assert.equal(calls.filter((c) => c === "fight_startlevel").length, 2);
});

test("a lost arena response remains pending even if inventory and progress happen to agree", async (t) => {
  const { state, start, end } = await setup(t);
  state.failAt = 1;
  const batch = await end((await start({ ...monthly, fish: 0 })).batchId);
  assert.equal(batch.reason, "upstream_error");
  assert.equal(batch.lines[0]?.completed, 0);
  assert.equal(batch.lines[0]?.unconfirmed, 1);
  assert.equal(batch.progress?.arena, 239);
  assert.equal(batch.lines[0]?.balance, 5);
  assert.equal(state.writeCount, 1);
  assert.equal(state.team, 2);
});

test("synchronous normal fishing uses free evidence and stops on stale inventory before the next write", async (t) => {
  const { state, a, roleId, items } = await setup(t);
  state.freeUsed = 1;
  items[1011] = 10;
  const path = "/game/roles/" + roleId + "/actions";
  const ok = c.ActionResponseSchema.parse(
    await a.call(path, 200, { ...fishAction, count: 12 }),
  );
  assert.equal(ok.count, 12);
  assert.ok(ok.batchId);
  const persisted = c.ResourceBatchSchema.parse(
    await a.call(
      `/game/roles/${roleId}/resource-batches/${ok.batchId}`,
      200,
      undefined,
      "GET",
    ),
  );
  assert.equal(persisted.status, "completed");
  assert.deepEqual(state.fishGroups, [1, 1, 10]);
  assert.equal(items[1011], 0);
  await a.call(path, 409, fishAction);
  state.loss = 1;
  await a.call(path, 502, { actionId: "recruit", count: 9 });
  assert.deepEqual(state.recruitGroups, [1]);
});

test("ordinary arena batches stop after settling the active fight and reuse the request id", async (t) => {
  const { start, stop, end, state, items } = await setup(t);
  const entered = latch(),
    released = latch();
  t.after(released.release);
  state.hook = async (command) => {
    if (command === "fight_startareaarena") {
      entered.release();
      await released.wait;
    }
  };
  const input = { actionId: "arena", count: 3 } as const;
  const requestId = randomUUID();
  const batch = await start(input, requestId);
  await entered.wait;
  const stopping = await stop(batch.batchId);
  assert.equal(stopping.status, "stopping");
  assert.equal(stopping.lines[0]?.unconfirmed, 1);
  released.release();
  const done = await end(batch.batchId);
  assert.equal(done.reason, "user_stop");
  assert.equal(done.lines[0]?.completed, 1);
  assert.equal(done.lines[0]?.remaining, 2);
  assert.equal(items[1007], 5);
  assert.deepEqual(await start(input, requestId), done);
  assert.equal(state.writeCount, 1);
});

test("ordinary arena preserves avoid conditions and reports no eligible opponent without spending", async (t) => {
  const { start, end, state, items } = await setup(t);
  const batch = await start({
    actionId: "arena",
    count: 2,
    avoid: { roleIds: [45] },
  });
  const done = await end(batch.batchId);
  assert.equal(done.reason, "no_eligible_target");
  assert.equal(done.lines[0]?.remaining, 2);
  assert.equal(done.lines[0]?.unconfirmed, 0);
  assert.equal(items[1007], 6);
  assert.equal(state.writeCount, 0);
});

test("resource batches apply Monster pacing (2500ms chest / 1112ms arena) and enforce arena level >= 401", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-16T10:00:00+08:00"),
  });
  let wood = 30;
  let tickets = 5;
  let levelId = 401;
  let battleSeq = 0;
  const send: import("../../../core/gameCommand.js").Send = async (command, payload) => {
    switch (command) {
      case "role_getroleinfo":
        return {
          role: {
            levelId,
            gold: 0,
            diamond: 0,
            items: { 2001: wood, 1007: tickets },
          },
        };
      case "item_openbox":
        wood -= Number(payload?.number);
        return { success: true };
      case "fight_startlevel":
        return { version: 7 };
      case "arena_startarea":
        return { areaArena: { phase: 1 } };
      case "arena_getareatarget":
        return { list: [{ roleId: 45 }] };
      case "fight_startareaarena":
        tickets--;
        return { battleId: ++battleSeq };
      default:
        throw new Error("Unexpected command: " + command);
    }
  };
  const chestWaits: number[] = [];
  const chestBatch = newResourceBatch(randomUUID(), randomUUID(), {
    requestId: randomUUID(),
    action: { actionId: "chest", itemId: 2001, count: 25 },
  });
  const chestReason = await executeResourceBatch(
    send,
    chestBatch,
    () => {},
    undefined,
    async (ms) => {
      chestWaits.push(ms);
    },
  );
  assert.equal(chestReason, null);
  assert.deepEqual(chestWaits, [2500, 2500]);

  const arenaWaits: number[] = [];
  const arenaBatch = newResourceBatch(randomUUID(), randomUUID(), {
    requestId: randomUUID(),
    action: { actionId: "arena", count: 2 },
  });
  const arenaReason = await executeResourceBatch(
    send,
    arenaBatch,
    () => {},
    undefined,
    async (ms) => {
      arenaWaits.push(ms);
    },
  );
  assert.equal(arenaReason, null);
  assert.deepEqual(arenaWaits, [1112]);

  levelId = 400;
  const blockedBatch = newResourceBatch(randomUUID(), randomUUID(), {
    requestId: randomUUID(),
    action: { actionId: "arena", count: 1 },
  });
  const blockedReason = await executeResourceBatch(
    send,
    blockedBatch,
    () => {},
    undefined,
    async () => {},
  );
  assert.equal(blockedReason, "arena_closed");
});
