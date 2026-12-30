import { test } from "node:test";
import assert from "node:assert/strict";
import { commandFailure, GameFailure } from "../../../scheduler/gameFailure.js";
import { paceLineup } from "./pace.js";

const fast = "游戏服务拒绝请求（操作太快，请稍后再试）";

test("the whole application spaces fresh profile reads, including reads around swap and unload", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-30T17:18:38+08:00"),
  });
  const clock = new AbortController();
  const issued: number[] = [];
  const start = Date.now();
  const send = paceLineup(
    async () => {
      issued.push(Date.now() - start);
      t.mock.timers.tick(50);
      return issued.length;
    },
    clock.signal,
    async (ms, signal) => {
      assert.equal(signal, clock.signal);
      t.mock.timers.tick(ms);
    },
  );
  assert.equal(await send("role_getroleinfo"), 1);
  assert.equal(await send("role_getroleinfo"), 2);
  await send("hero_exchange", { heroId: 109, targetHeroId: 114 });
  assert.equal(await send("role_getroleinfo"), 4);
  await send("presetteam_getinfo");
  await send("artifact_unload", { heroId: 103 });
  assert.equal(await send("role_getroleinfo"), 7);
  assert.deepEqual(issued, [0, 500, 550, 1100, 1400, 1450, 2000]);
  t.mock.timers.tick(550);
  await send("role_getroleinfo");
  assert.equal(issued.at(-1), 2600);
});

test("one explicit throttle can only retry a whitelisted read once, without retaining a stale reply", async () => {
  for (const command of [
    "role_getroleinfo",
    "presetteam_getinfo",
    "system_getdatabundlever",
  ] as const) {
    const delays: number[] = [];
    let calls = 0;
    const send = paceLineup(
      async (name, payload) => {
        assert.equal(name, command);
        assert.equal(payload, undefined);
        calls++;
        if (calls !== 2) throw commandFailure(fast);
        return { fresh: true };
      },
      new AbortController().signal,
      async (ms) => {
        delays.push(ms);
      },
    );
    assert.deepEqual(await send(command), { fresh: true });
    await assert.rejects(send(command), /查询.*限流/);
    assert.equal(calls, 3);
    assert.equal(delays.filter((d) => d === 2000).length, 1);
  }
});

test("mutations, timeouts, unrelated rejections and unverified messages are never retried", async () => {
  for (const [cmd, error] of [
    ["hero_exchange", commandFailure(fast)],
    ["artifact_unload", commandFailure(fast)],
    ["artifact_load", commandFailure(fast)],
    ["hero_gointobattle", commandFailure(fast)],
    ["presetteam_saveteam", commandFailure(fast)],
    ["hero_batchsetlevel", commandFailure(fast)],
    ["role_getroleinfo", commandFailure("指令超时")],
    ["role_getroleinfo", commandFailure("游戏服务拒绝请求（错误码 999）")],
    ["role_getroleinfo", new GameFailure(fast)],
    ["role_getroleinfo", new Error(fast)],
  ] as const) {
    let calls = 0;
    const send = paceLineup(
      async () => {
        calls++;
        throw error;
      },
      new AbortController().signal,
      async () => assert.fail("no retry delay expected"),
    );
    await assert.rejects(send(cmd), (e) => e === error);
    assert.equal(calls, 1);
  }
});

test("abort and Shanghai day rollover during backoff prevent another request", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-30T23:59:59+08:00"),
  });
  for (const cancel of [true, false]) {
    const ctl = new AbortController();
    let calls = 0;
    const send = paceLineup(
      async () => {
        calls++;
        throw commandFailure(fast);
      },
      ctl.signal,
      async (ms) => {
        if (cancel) ctl.abort();
        else t.mock.timers.tick(ms);
      },
    );
    await assert.rejects(
      send("role_getroleinfo"),
      cancel ? /abort/i : /跨游戏日/,
    );
    assert.equal(calls, 1);
  }
});

test("full restores bound profile bursts across nested operations, including a throttled attempt", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-30T17:18:38+08:00"),
  });
  const reads: number[] = [];
  const delay = async (ms: number) => {
    t.mock.timers.tick(ms);
  };
  const send = paceLineup(
    async (cmd) => {
      if (cmd === "role_getroleinfo") {
        reads.push(Date.now());
        if (reads.length === 3) throw commandFailure(fast);
      }
      return reads.length;
    },
    new AbortController().signal,
    delay,
    "restore",
  );
  for (let n = 0; n < 22; n++) {
    if (n % 4 === 0) await send("presetteam_getinfo");
    if (n % 4 === 3)
      await send("hero_exchange", { heroId: 101, targetHeroId: 103 });
    await send("role_getroleinfo");
  }
  assert.equal(reads.length, 23);
  for (let i = 3; i < reads.length; i++)
    assert.ok(reads[i]! - reads[i - 3]! >= 10_000);
  assert.ok(reads[3]! - reads[2]! >= 2000);
});

test("a cancelled profile budget wait never proceeds to issue the blocked read", async () => {
  const ctrl = new AbortController();
  let calls = 0;
  const send = paceLineup(
    async () => ++calls,
    ctrl.signal,
    async (ms) => {
      if (ms > 500) ctrl.abort();
    },
    "restore",
  );
  for (let i = 0; i < 3; i++) await send("role_getroleinfo");
  await assert.rejects(send("role_getroleinfo"), /abort/i);
  assert.equal(calls, 3);
});
