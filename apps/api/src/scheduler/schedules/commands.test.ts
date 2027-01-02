import { test } from "node:test";
import assert from "node:assert/strict";
import { GameFailure } from "../../core/gameCommand.js";
import { taskCommands } from "./commands.js";
import { taskFailure } from "./report.js";

const fast = "游戏服务拒绝请求（操作太快，请稍后再试）";
const reject = () => new GameFailure(fast, true);

test("camp defense lookups are reads even when a battle was skipped", async () => {
  const trace = taskCommands(() => {}, new AbortController().signal);
  const send = trace.forModule("camp-challenge", async () => ({}));
  await send("club_getinfo");
  await send("club_getdefenserecord", { targetId: 1, targetIsMirror: false });
  assert.equal(trace.readsOnly, true);
  await send("club_claimlevelreward");
  assert.equal(trace.readsOnly, false);
});

test("profile pacing spans modules but not roles, and calls always return fresh data", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-29T08:00:00+08:00"),
  });
  const delays: number[] = [];
  const create = () =>
    taskCommands(
      () => {},
      new AbortController().signal,
      async (delay) => {
        delays.push(delay);
        t.mock.timers.tick(delay);
      },
    );
  const one = create(),
    two = create();
  let count = 0;
  const read = async () => ++count;
  assert.equal(await one.forModule("daily-tasks", read)("role_getroleinfo"), 1);
  t.mock.timers.tick(80);
  assert.equal(await two.forModule("daily-tasks", read)("role_getroleinfo"), 2);
  assert.equal(
    await one.forModule("apex-challenge", read)("role_getroleinfo"),
    3,
  );
  assert.deepEqual(delays, [170]);
  assert.equal(one.readsOnly, true);
});

test("only a confirmed throttle on a profile query is retried, once", async () => {
  for (const [command, error, attempts] of [
    ["role_getroleinfo", reject(), 2],
    ["role_getroleinfo", new GameFailure(fast), 1],
    ["role_getroleinfo", new GameFailure("指令超时"), 1],
    [
      "role_getroleinfo",
      new GameFailure("游戏服务拒绝请求（错误码 123）", true),
      1,
    ],
    ["item_openbox", reject(), 1],
    ["apex_guessclaim", reject(), 1],
    ["discount_claimreward", reject(), 1],
    ["card_claimreward", reject(), 1],
    ["collection_claimfreereward", reject(), 1],
    ["system_mysharecallback", reject(), 1],
    ["system_signinreward", reject(), 1],
    ["bottlehelper_start", reject(), 1],
    ["bottlehelper_claim", reject(), 1],
    ["book_claimpointreward", reject(), 1],
  ] as const) {
    const delays: number[] = [];
    let calls = 0;
    const trace = taskCommands(
      () => {},
      new AbortController().signal,
      async (delay) => {
        delays.push(delay);
      },
    );
    const send = trace.forModule("daily-tasks", async () => {
      calls++;
      throw error;
    });
    await assert.rejects(send(command), (reason) => reason === error);
    assert.equal(calls, attempts);
    assert.deepEqual(delays, attempts === 2 ? [10_000] : []);
  }
});

test("a long multi-module job stays below the observed burst even across queued reads", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"], now: Date.parse("2026-12-30T08:00:00+08:00"),
  });
  const at: number[] = [];
  const trace = taskCommands(() => {}, new AbortController().signal, async (ms) => {
    t.mock.timers.tick(ms);
  });
  const send = async () => at.push(Date.now());
  const daily = trace.forModule("daily-tasks", send);
  const apex = trace.forModule("apex-challenge", send);
  const result = await Promise.all(Array.from({ length: 48 }, (_, i) =>
    (i % 2 === 0 ? daily : apex)("role_getroleinfo"),
  ));
  assert.deepEqual(result, Array.from({ length: 48 }, (_, i) => i + 1));
  for (let i = 1; i < at.length; i++) {
    assert.ok(at[i]! - at[i - 1]! >= 250);
    if (i >= 3) assert.ok(at[i]! - at[i - 3]! >= 10_000);
  }
  assert.ok(at[47]! - at[0]! < 180_000);
});

test("cancellation or Shanghai midnight during backoff prevents another request", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-29T23:59:59+08:00"),
  });
  for (const mode of ["cancel", "midnight"]) {
    const controller = new AbortController();
    let calls = 0;
    const trace = taskCommands(
      () => {},
      controller.signal,
      async (delay, signal) => {
        assert.equal(signal, controller.signal);
        if (mode === "cancel") controller.abort();
        else t.mock.timers.tick(delay);
      },
    );
    const send = trace.forModule("daily-tasks", async () => {
      calls++;
      throw reject();
    });
    await assert.rejects(
      send("role_getroleinfo"),
      mode === "cancel" ? /abort/i : /day changed/,
    );
    assert.equal(calls, 1);
  }
});

test("a refused bet claim retains its own command after successful readbacks", async () => {
  const trace = taskCommands(
    () => {},
    new AbortController().signal,
    async () => {},
  );
  const refusal = new GameFailure(
    "游戏服务拒绝请求（出了点小问题，请尝试重启游戏解决）",
    true,
  );
  const send = trace.forModule("apex-challenge", async (command) => {
    if (command === "apex_guessclaim") throw refusal;
    return {};
  });
  await assert.rejects(send("apex_guessclaim"), (error) => error === refusal);
  await send("role_getroleinfo");
  await send("apex_getroleinfo");
  assert.equal(
    taskFailure(refusal, trace.failedAt(refusal)),
    "apex-challenge / apex_guessclaim · " + refusal.message,
  );
  assert.equal(trace.readsOnly, false);
});
