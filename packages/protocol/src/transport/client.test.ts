import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "./client.js";
import { bon } from "../bon/codec.js";
import { encodeFrame, decodeFrame } from "./frame.js";

class FakeSocket extends EventEmitter {
  frames: Buffer[] = [];
  ping() {
    this.emit("pong");
  }
  terminate() {
    this.emit("close");
  }
  send(data: Buffer) {
    this.frames.push(data);
  }
}
const options = {
  allowedHosts: ["game.example.org"],
  endpoint: "wss://game.example.org/ws",
};

test("booking acknowledgment is specific to the appointment command", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("role", randomUUID());
  socket.emit("open");
  await opening;
  for (const command of ["pkroom_appoint", "pkroom_appointreward"]) {
    const pending = client.sendCommand("role", { command });
    socket.emit(
      "message",
      encodeFrame({ resp: socket.frames.length, code: 11900050 }),
      true,
    );
    assert.equal((await pending).ok, command === "pkroom_appoint");
  }
  await client.disconnect("role");
});

test("only explicit login conflicts terminate with a redacted cooldown signal", async () => {
  const sockets: FakeSocket[] = [];
  const client = createClient(options, () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    queueMicrotask(() => socket.emit("open"));
    return socket;
  });
  const notified: string[] = [];
  const unsubscribe = client.onLoginConflict?.((id) => notified.push(id));
  const marker = randomUUID();
  for (const [message, expected] of [
    [{ cmd: "_sys/fatal", error: "other login " + marker }, 1],
    [{ code: -1, error: "kick" }, 2],
    [{ cmd: "_sys/fatal", error: "redirect" }, 3],
    [{ cmd: "_sys/fatal", error: "server maintenance" }, 3],
    [{ cmd: "_sys/error", error: "timeout" }, 3],
    [null, 3],
  ] as const) {
    await client.connect("r", randomUUID());
    const pending = client.sendCommand("r", { command: "role_getroleinfo" });
    const socket = sockets.at(-1)!;
    if (message) {
      const frame = encodeFrame(message);
      assert.ok(!JSON.stringify(decodeFrame(frame, 4096)).includes(marker));
      socket.emit("message", frame, true);
    } else socket.emit("close");
    const response = await pending;
    assert.equal(response.ok, false);
    assert.ok(!JSON.stringify(response).includes(marker));
    assert.equal(client.getStatus("r"), "disconnected");
    assert.deepEqual(notified, Array(expected).fill("r"));
  }
  unsubscribe?.();
});

test("terminal token expiry is redacted and distinct from a disconnect or login conflict", async () => {
  const marker = randomUUID();
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  let conflicts = 0;
  client.onLoginConflict?.(() => conflicts++);
  for (const [error, expired] of [
    ["token expired", true],
    ["roleToken expire", true],
    ["Token 已过期", true],
    ["expired token", true],
    ["session expired", false],
    ["token not expired", false],
    ["other login: token expired", false],
  ] as const) {
    const opening = client.connect("role", randomUUID());
    socket.emit("open");
    await opening;
    const pending = client.sendCommand("role", { command: "role_getroleinfo" });
    const frame = encodeFrame({
      cmd: "_sys/fatal",
      code: -1,
      error: error + " " + marker,
    });
    assert.ok(!JSON.stringify(decodeFrame(frame, 4096)).includes(marker));
    socket.emit("message", frame, true);
    assert.equal(
      (await pending).errorMessage,
      expired ? "游戏角色凭证已过期" : "连接已断开",
    );
    assert.equal(client.getStatus("role"), "disconnected");
  }
  assert.equal(conflicts, 1);
});

test("live counters track pending commands and clear on disconnect", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const connecting = client.connect("role", randomUUID());
  assert.equal(client.connectionStats?.().connecting, 1);
  socket.emit("open");
  await connecting;
  const command = client.sendCommand("role", { command: "role_getroleinfo" });
  assert.deepEqual(client.connectionStats?.(), {
    connecting: 0,
    connected: 1,
    pendingCommands: 1,
    perConnectionLimit: 32,
  });
  socket.emit("message", encodeFrame({ resp: 1, body: bon.encode({}) }), true);
  assert.equal((await command).ok, true);
  assert.equal(client.connectionStats?.().pendingCommands, 0);
  await client.disconnect("role");
  assert.equal(client.connectionStats?.().connected, 0);
});

test("overlapping commands require sequence numbers until reconnect", async () => {
  const sockets: FakeSocket[] = [];
  const client = createClient(options, () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    queueMicrotask(() => socket.emit("open"));
    return socket;
  });
  const query = { command: "role_getroleinfo" };
  const reply = (socket: FakeSocket, level: number, resp?: number) =>
    socket.emit(
      "message",
      encodeFrame({
        cmd: "Role_GetRoleInfoResp",
        ...(resp ? { resp } : {}),
        body: bon.encode({ level }),
      }),
      true,
    );
  await client.connect("r", randomUUID());
  const [socket] = sockets;
  assert.ok(socket);
  const first = client.sendCommand("r", query);
  const second = client.sendCommand("r", query);
  reply(socket, 99);
  reply(socket, 2, 2);
  reply(socket, 98);
  reply(socket, 1, 1);
  assert.deepEqual((await first).data, { level: 1 });
  assert.deepEqual((await second).data, { level: 2 });
  await client.connect("r", randomUUID());
  const current = sockets[1]!;
  const after = client.sendCommand("r", query);
  reply(socket, 97, 1);
  reply(current, 3);
  assert.deepEqual((await after).data, { level: 3 });
  const timedOut = await client.sendCommand("r", { ...query, timeoutMs: 5 });
  assert.equal(timedOut.ok, false);
  const next = client.sendCommand("r", query);
  reply(current, 96);
  reply(current, 95, 2);
  reply(current, 4, 3);
  assert.deepEqual((await next).data, { level: 4 });
  await client.disconnect("r");
});

test("battlefield connections require a permitted service and matching field", async () => {
  const host = "xxz-xyzw.hortorgames.com",
    war = "xxz-xyzw-new.hortorgames.com";
  const config = { endpoint: "wss://" + host + "/agent", allowedHosts: [host] };
  const target = { sid: "test", battlefieldId: "field" };
  await assert.rejects(
    createClient(config, () => assert.fail()).connect(
      "role",
      randomUUID(),
      target,
    ),
  );
  const socket = new FakeSocket();
  const client = createClient(
    { ...config, allowedHosts: [host, war] },
    (url) => {
      assert.equal(new URL(url).hostname, war);
      queueMicrotask(() => socket.emit("open"));
      return socket;
    },
  );
  await client.connect("role", randomUUID(), target);
  const request = (battlefieldId: string) =>
    client.sendCommand("role", {
      command: "war_getbattlefieldinfo",
      payload: { battlefieldId },
    });
  assert.equal((await request("other")).ok, false);
  const result = request("field");
  socket.emit(
    "message",
    encodeFrame({
      cmd: "War_GetBattlefieldInfoResp",
      resp: 1,
      body: bon.encode({}),
    }),
    true,
  );
  assert.equal((await result).ok, true);
  await client.disconnect("role");
});

test("game agent handshake and unnumbered response", async () => {
  const host = "xxz-xyzw.hortorgames.com";
  const config = { allowedHosts: [host], endpoint: "wss://" + host + "/agent" };
  const credential = randomUUID() + " +&?#";
  const socket = new FakeSocket();
  const client = createClient(config, (url, headers) => {
    const u = new URL(url);
    assert.equal(u.origin + u.pathname, config.endpoint);
    assert.ok(u.searchParams.get("p") === credential);
    assert.equal(u.searchParams.get("lang"), "chinese");
    assert.equal(u.searchParams.get("e"), "x");
    assert.equal(Object.keys(headers).length, 0);
    queueMicrotask(() => socket.emit("open"));
    return socket;
  });
  await client.connect("role", credential);
  const result = client.sendCommand("role", { command: "role_getroleinfo" });
  socket.emit(
    "message",
    encodeFrame({
      cmd: "Role_GetRoleInfoResp",
      body: bon.encode({ level: 7 }),
    }),
    true,
  );
  assert.deepEqual((await result).data, { level: 7 });
  await client.disconnect("role");
  const broken = createClient(config, (url) => {
    throw new Error(url);
  });
  await assert.rejects(broken.connect("role", credential), {
    message: "Game connection failed",
  });
});

test("configuration only accepts allowlisted secure endpoints", () => {
  for (const endpoint of [
    "ws://game.example.org",
    "wss://elsewhere.example.org",
    "wss://game.example.org:8080",
    "wss://game.example.org/?x=1",
  ])
    assert.throws(() => createClient({ ...options, endpoint }));
  assert.equal(createClient().getStatus("r"), "unconfigured");
});
test("known camp and activity rejection codes return human-readable Chinese messages", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => {
    queueMicrotask(() => socket.emit("open"));
    return socket;
  });
  await client.connect("role", randomUUID());
  for (const [code, expected] of [
    [200160, "游戏服务拒绝请求（模块未开启）"],
    [400000, "游戏服务拒绝请求（未解锁该功能或道具不存在）"],
    [400010, "游戏服务拒绝请求（物品数量不足）"],
    [400122, "游戏服务拒绝请求（宝箱数量不符合要求，错误码 400122）"],
    [400180, "游戏服务拒绝请求（钓鱼积分不足，暂无法兑换（错误码 400180））"],
    [600020, "游戏服务拒绝请求（不满足图鉴升级条件，错误码 600020）"],
    [2000150, "游戏服务拒绝请求（错误码 2000150）"],
    [700020, "游戏服务拒绝请求（已经领取过这个任务）"],
    [800040, "游戏服务拒绝请求（没有可领取的挂机奖励）"],
    [1000020, "游戏服务拒绝请求（今天已经领取过奖励了）"],
    [1100010, "游戏服务拒绝请求（本周限购奖励已领取）"],
    [2100010, "游戏服务拒绝请求（活动未开放）"],
    [2300250, "游戏服务拒绝请求（俱乐部BOSS今日攻打次数已用完）"],
    [2600030, "游戏服务拒绝请求（尚未到咸王梦境的开启时间）"],
    [3300050, "游戏服务拒绝请求（购买数量超出限制）"],
    [4100020, "游戏服务拒绝请求（当前暂无可匹配的竞技场对手）"],
    [4800040, "游戏服务拒绝请求（俱乐部没有报名）"],
    [4800080, "游戏服务拒绝请求（不在规定时间内或未到报名阶段）"],
    [7900021, "游戏服务拒绝请求（换皮闯关当前不可开启（错误码 7900021））"],
    [7900023, "游戏服务拒绝请求（已达到使用次数上限）"],
    [12400000, "游戏服务拒绝请求（挂机奖励领取过于频繁）"],
    [12400160, "游戏服务拒绝请求（请先开始功法残卷收集）"],
    [9999999, "游戏服务拒绝请求（错误码 9999999）"],
  ] as const) {
    const pending = client.sendCommand("role", {
      command: "club_getinfo",
      payload: {},
    });
    const packet = decodeFrame(socket.frames.at(-1)!, 4096);
    socket.emit(
      "message",
      encodeFrame({
        cmd: "Club_GetInfoResp",
        resp: packet.seq,
        code,
        body: bon.encode({}),
      }),
      true,
    );
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.errorMessage, expected);
  }
  await client.disconnect("role");
});
test("black market purchase accepts the store_buy response alias only before timeout", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => {
    queueMicrotask(() => socket.emit("open"));
    return socket;
  });
  await client.connect("role", randomUUID());
  const request = { command: "store_purchase", payload: { goodsId: 1 } };
  const pending = client.sendCommand("role", request);
  const reply = encodeFrame({ cmd: "Store_BuyResp", body: bon.encode({}) });
  socket.emit("message", reply, true);
  assert.ok((await pending).ok);
  assert.equal(
    (await client.sendCommand("role", { ...request, timeoutMs: 5 })).ok,
    false,
  );
  socket.emit("message", reply, true);
  assert.equal(socket.frames.length, 2);
  await client.disconnect("role");
});
test("WSS dispatch, timeout, cleanup and explicit reconnect", async () => {
  let socket = new FakeSocket();
  const client = createClient(options, () => {
    socket = new FakeSocket();
    queueMicrotask(() => socket.emit("open"));
    return socket;
  });
  const request = { command: "role_getroleinfo" };
  await client.connect("r", randomUUID());
  assert.equal(client.getStatus("r"), "connected");
  const pending = client.sendCommand("r", request);
  const frame = socket.frames[0];
  assert.ok(frame);
  const packet = decodeFrame(frame, 4096);
  socket.emit(
    "message",
    encodeFrame({ resp: packet.seq, body: bon.encode({ level: 3 }) }),
    true,
  );
  assert.deepEqual((await pending).data, { level: 3 });
  assert.equal(
    (await client.sendCommand("r", { ...request, timeoutMs: 5 })).ok,
    false,
  );
  await assert.rejects(client.sendCommand("r", { command: "unknown" }));
  const waiting = client.sendCommand("r", request);
  socket.emit("close");
  assert.equal((await waiting).ok, false);
  await client.connect("r", randomUUID());
  assert.equal(client.getStatus("r"), "connected");
  await client.disconnect("r");
  assert.equal(client.getStatus("r"), "disconnected");
});

test("store aliases distinguish a single purchase and a list by sequence, even out of order", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("role", randomUUID());
  socket.emit("open");
  await opening;
  const request = { command: "store_buy", payload: { goodsId: 16 } };
  const reply = (n: number, resp?: number) =>
    socket.emit(
      "message",
      encodeFrame({
        cmd: "Store_BuyResp",
        ...(resp === undefined ? {} : { resp }),
        body: bon.encode({ n }),
      }),
      true,
    );
  const single = client.sendCommand("role", request);
  reply(1);
  assert.deepEqual((await single).data, { n: 1 });
  const one = client.sendCommand("role", request);
  const plan = client.sendCommand("role", {
    command: "store_purchase",
    payload: { goodsId: 1 },
  });
  reply(0);
  assert.equal(client.connectionStats?.().pendingCommands, 2);
  reply(3, decodeFrame(socket.frames[2]!, 4096).seq);
  reply(2, decodeFrame(socket.frames[1]!, 4096).seq);
  assert.deepEqual((await one).data, { n: 2 });
  assert.deepEqual((await plan).data, { n: 3 });
  await client.disconnect("role");
});

test("a late unnumbered purchase never acknowledges the other store action after timeout", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("role", randomUUID());
  socket.emit("open");
  await opening;
  const timedOut = await client.sendCommand("role", {
    command: "store_buy",
    payload: { goodsId: 8 },
    timeoutMs: 5,
  });
  assert.equal(timedOut.ok, false);
  const plan = client.sendCommand("role", {
    command: "store_purchase",
    payload: { goodsId: 1 },
  });
  socket.emit(
    "message",
    encodeFrame({ cmd: "Store_BuyResp", body: bon.encode({ late: true }) }),
    true,
  );
  assert.equal(client.connectionStats?.().pendingCommands, 1);
  socket.emit(
    "message",
    encodeFrame({
      cmd: "Store_BuyResp",
      resp: decodeFrame(socket.frames[1]!, 4096).seq,
      body: bon.encode({ late: false }),
    }),
    true,
  );
  assert.deepEqual((await plan).data, { late: false });
  await client.disconnect("role");
});

test("expiry between open and the first read is delivered once, never after a new connection, and kicks win", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const query = { command: "role_getroleinfo" };
  const open = async () => {
    const pending = client.connect("r", randomUUID());
    socket.emit("open");
    await pending;
  };
  let kicks = 0;
  client.onLoginConflict?.(() => kicks++);
  const expire = (error = "role token expired") =>
    socket.emit("message", encodeFrame({ cmd: "_sys/error", error }), true);
  await open();
  expire();
  assert.equal(
    (await client.sendCommand("r", query)).errorMessage,
    "游戏角色凭证已过期",
  );
  assert.notEqual(
    (await client.sendCommand("r", query)).errorMessage,
    "游戏角色凭证已过期",
  );
  await open();
  expire("重复登录 token expired");
  assert.equal(kicks, 1);
  assert.notEqual(
    (await client.sendCommand("r", query)).errorMessage,
    "游戏角色凭证已过期",
  );
  await open();
  expire();
  await client.disconnect("r");
  assert.notEqual(
    (await client.sendCommand("r", query)).errorMessage,
    "游戏角色凭证已过期",
  );
  await open();
  expire();
  await open();
  const good = client.sendCommand("r", query);
  socket.emit(
    "message",
    encodeFrame({ cmd: "RoleGetRoleInfoResp", body: bon.encode({ owner: 1 }) }),
    true,
  );
  assert.deepEqual((await good).data, { owner: 1 });
  assert.equal(socket.frames.length, 1);
  await client.disconnect("r");
});

test("a shared role reply needs its sequence to identify an inspected player, including after timeout", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const open = client.connect("r", randomUUID());
  socket.emit("open");
  await open;
  const inspect = {
    command: "rank_getroleinfo",
    payload: {
      roleId: 7,
      includeBottleTeam: false,
      isSearch: false,
      bottleType: 0,
      includeHero: true,
      includeHeroDetail: true,
    },
  };
  const self = { command: "role_getroleinfo" };
  function reply(roleId: number, resp?: number) {
    socket.emit(
      "message",
      encodeFrame({
        cmd: "Role_GetRoleInfoResp",
        ...(resp ? { resp } : {}),
        body: bon.encode({ roleId }),
      }),
      true,
    );
  }
  const target = client.sendCommand("r", inspect);
  const owner = client.sendCommand("r", self);
  reply(99);
  assert.equal(client.connectionStats?.().pendingCommands, 2);
  reply(7, 1);
  reply(9, 2);
  assert.deepEqual((await target).data, { roleId: 7 });
  assert.deepEqual((await owner).data, { roleId: 9 });
  assert.equal(
    (await client.sendCommand("r", { ...inspect, timeoutMs: 5 })).ok,
    false,
  );
  const next = client.sendCommand("r", self);
  reply(7);
  reply(7, 3);
  reply(9, 4);
  assert.deepEqual((await next).data, { roleId: 9 });
  await client.disconnect("r");
});

test("role operation aliases never consume unrelated pushes or another operation's reply", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const open = client.connect("r", randomUUID());
  socket.emit("open");
  await open;
  function answer(cmd: string, resp?: number, success = true) {
    socket.emit(
      "message",
      encodeFrame({
        cmd,
        ...(resp ? { resp } : {}),
        body: bon.encode({ success, role: { ignored: true } }),
      }),
      true,
    );
  }
  for (const [command, payload, alias] of [
    ["hero_rebirth", { heroId: 103 }, "SyncRewardResp"],
    ["hero_heroupgradelevel", { heroId: 103, upgradeNum: 5 }, "SyncResp"],
    [
      "legion_resetresearch",
      { type: 4, advanced: false },
      "Legion_ResearchResp",
    ],
    [
      "equipment_cancelenchant",
      { heroId: 101, part: 1, enchantUId: 7 },
      "EquipmentEnchantResp",
    ],
  ] as const) {
    const sent = client.sendCommand("r", { command, payload });
    const seq = socket.frames.length;
    answer(alias);
    answer("UnrelatedResp", seq);
    answer(alias, seq + 1);
    assert.equal(client.connectionStats?.().pendingCommands, 1);
    answer(alias, seq);
    assert.deepEqual(await sent, {
      command,
      ok: true,
      data: { success: true },
    });
  }
  const upgrade = client.sendCommand("r", {
    command: "legion_research",
    payload: { researchId: 101, isMax: false },
  });
  const reset = client.sendCommand("r", {
    command: "legion_resetresearch",
    payload: { type: 1, advanced: false },
  });
  answer("LegionResearchResp");
  assert.equal(client.connectionStats?.().pendingCommands, 2);
  answer("LegionResearchResp", 6, false);
  answer("LegionResearchResp", 5, true);
  assert.deepEqual((await reset).data, { success: false });
  assert.deepEqual((await upgrade).data, { success: true });
  await client.disconnect("r");
});

test("daily and weekly task claim commands validate positive IDs and match numbered sync or named replies", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("r", randomUUID());
  socket.emit("open");
  await opening;
  for (const invalid of [
    { command: "task_claimdailypoint", payload: { taskId: 0 } },
    { command: "task_claimdailypoint", payload: { taskId: 1001 } },
    { command: "task_claimdailyreward", payload: { rewardId: 0 } },
    { command: "task_claimweekreward", payload: {} },
  ])
    await assert.rejects(client.sendCommand("r", invalid));
  const point = client.sendCommand("r", {
    command: "task_claimdailypoint",
    payload: { taskId: 8 },
  });
  // Unnumbered SyncResp pushes must never resolve a pending write.
  socket.emit(
    "message",
    encodeFrame({ cmd: "SyncResp", body: bon.encode({ ignored: true }) }),
    true,
  );
  assert.equal(client.connectionStats?.().pendingCommands, 1);
  socket.emit(
    "message",
    encodeFrame({
      cmd: "SyncResp",
      resp: decodeFrame(socket.frames[0]!, 4096).seq,
      body: bon.encode({ ok: true }),
    }),
    true,
  );
  assert.deepEqual(await point, {
    command: "task_claimdailypoint",
    ok: true,
    data: { ok: true },
  });
  const daily = client.sendCommand("r", {
    command: "task_claimdailyreward",
    payload: { rewardId: 1 },
  });
  socket.emit(
    "message",
    encodeFrame({
      cmd: "TaskClaimDailyRewardResp",
      body: bon.encode({ reward: [{ type: 2, value: 20 }] }),
    }),
    true,
  );
  assert.equal((await daily).ok, true);
  const weekly = client.sendCommand("r", {
    command: "task_claimweekreward",
    payload: { rewardId: 2 },
  });
  socket.emit(
    "message",
    encodeFrame({
      cmd: "Task_ClaimWeekRewardResp",
      resp: decodeFrame(socket.frames[2]!, 4096).seq,
      body: bon.encode({ reward: [{ type: 3, itemId: 1001, value: 1 }] }),
    }),
    true,
  );
  assert.equal((await weekly).ok, true);
  await client.disconnect("r");
});

test("dungeon_selecthero validates 1 to 5 unique hero IDs on slots 0-4 and accepts numbered sync or named replies", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("r", randomUUID());
  socket.emit("open");
  await opening;
  for (const invalid of [
    { command: "dungeon_selecthero", payload: { battleTeam: {} } },
    {
      command: "dungeon_selecthero",
      payload: { battleTeam: { 0: 107, 1: 107 } },
    },
    { command: "dungeon_selecthero", payload: { battleTeam: { 5: 107 } } },
    { command: "dungeon_selecthero", payload: { battleTeam: { 0: 99 } } },
  ])
    await assert.rejects(client.sendCommand("r", invalid));
  const select = client.sendCommand("r", {
    command: "dungeon_selecthero",
    payload: {
      battleTeam: { 0: 107, 1: 104, 2: 105, 3: 106, 4: 108 },
    },
  });
  socket.emit(
    "message",
    encodeFrame({ cmd: "SyncRewardResp", body: bon.encode({ ignored: true }) }),
    true,
  );
  assert.equal(client.connectionStats?.().pendingCommands, 1);
  socket.emit(
    "message",
    encodeFrame({
      cmd: "SyncRewardResp",
      resp: decodeFrame(socket.frames[0]!, 4096).seq,
      body: bon.encode({ success: true }),
    }),
    true,
  );
  assert.deepEqual(await select, {
    command: "dungeon_selecthero",
    ok: true,
    data: { success: true },
  });
  await client.disconnect("r");
});

test("daily writes ignore unrelated replies, zero echoes, late aliases and unnumbered sync pushes", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("r", randomUUID());
  socket.emit("open");
  await opening;
  const answer = (cmd: string, resp?: number) =>
    socket.emit(
      "message",
      encodeFrame({
        cmd,
        ...(resp !== undefined && { resp }),
        body: bon.encode({ received: cmd }),
      }),
      true,
    );
  const cases = [
    ["task_claimdailypoint", { taskId: 1000 }, "TaskClaimDailyPointResp"],
    ["task_claimdailyreward", { rewardId: 1 }, "TaskClaimDailyRewardResp"],
    ["task_claimweekreward", { rewardId: 1000 }, "TaskClaimWeekRewardResp"],
    [
      "dungeon_selecthero",
      { battleTeam: { 0: 101, 4: 599 } },
      "DungeonSelectHeroResp",
    ],
  ] as const;
  try {
    for (const [command, payload, alias] of cases) {
      const pending = client.sendCommand("r", { command, payload });
      const seq = decodeFrame(socket.frames.at(-1)!, 4096).seq!;
      answer("SyncResp");
      answer("SyncRewardResp", 0);
      answer("Role_GetRoleInfoResp", seq);
      answer("OtherNotification", seq);
      answer(alias, 0);
      if (command !== "dungeon_selecthero") {
        for (const resp of [undefined, seq]) {
          socket.emit(
            "message",
            encodeFrame({
              cmd: alias,
              ...(resp !== undefined && { resp }),
              body: bon.encode({ taskId: 27, rewardId: 27 }),
            }),
            true,
          );
        }
      }
      assert.equal(client.connectionStats?.().pendingCommands, 1);
      answer(alias);
      assert.deepEqual((await pending).data, { received: alias });
      const next = client.sendCommand("r", { command, payload });
      answer(alias);
      answer(alias, seq);
      assert.equal(client.connectionStats?.().pendingCommands, 1);
      answer(command + "Resp", seq + 1);
      assert.equal((await next).ok, true);
    }
  } finally {
    await client.disconnect("r");
  }
});

test("daily writes reject coercions, extra fields and noncanonical slots before sending", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("r", randomUUID());
  socket.emit("open");
  await opening;
  for (const command of [
    "task_claimdailypoint",
    "task_claimdailyreward",
    "task_claimweekreward",
  ]) {
    const key = command === "task_claimdailypoint" ? "taskId" : "rewardId";
    for (const value of [-1, 0, 1.5, 1001, NaN, "1", true, null, undefined])
      await assert.rejects(
        client.sendCommand("r", { command, payload: { [key]: value } }),
      );
    await assert.rejects(
      client.sendCommand("r", { command, payload: { [key]: 1, count: 1 } }),
    );
  }
  for (const battleTeam of [
    { "01": 101 },
    { 1: 100 },
    { 2: 600 },
    { 0: "101" },
    { 0: 101.5 },
    [101],
  ])
    await assert.rejects(
      client.sendCommand("r", {
        command: "dungeon_selecthero",
        payload: { battleTeam },
      }),
    );
  assert.equal(socket.frames.length, 0);
  await client.disconnect("r");
});

test("tower team and repeated battles require the echoed sequence and the dedicated response", async () => {
  const socket = new FakeSocket();
  const client = createClient(options, () => socket);
  const opening = client.connect("r", randomUUID());
  socket.emit("open");
  await opening;
  const team = {
    teamType: 6, cCMonsterId: 0, petUId: "", lordWeaponId: 3,
    battleTeam: { 0: 101, 1: 102, 2: 109, 3: 113, 4: 223 },
  };
  const fight = { towerType: 5, actId: 2612251 };
  const echo = (cmd: string, resp?: number) =>
    socket.emit("message", encodeFrame({ cmd, ...(resp === undefined ? {} : { resp }), body: bon.encode({}) }), true);
  try {
    for (const patch of [
      { teamType: 1 }, { cCMonsterId: 1 }, { petUId: "other" }, { lordWeaponId: -1 },
      { battleTeam: {} }, { battleTeam: { 5: 101 } }, { battleTeam: { 0: 101, 1: 101 } },
      { extra: 1 },
    ]) await assert.rejects(client.sendCommand("r", {
      command: "team_setteam", payload: { ...team, ...patch },
    }));
    assert.equal(socket.frames.length, 0);
    for (const [command, payload, cmd] of [
      ["team_setteam", team, "SyncTeamResp"],
      ["towers_start", fight, "Towers_StartResp"],
      ["towers_fight", fight, "Towers_FightResp"],
      ["towers_fight", fight, "Towers_FightResp"],
    ] as const) {
      const pending = client.sendCommand("r", { command, payload });
      const frame = decodeFrame(socket.frames.at(-1)!, 4096);
      assert.deepEqual(frame.body, payload);
      const seq = frame.seq!;
      echo("SyncResp", seq);
      echo("UnrelatedNotify", seq);
      echo(cmd, seq - 1);
      echo(cmd);
      assert.equal(client.connectionStats?.().pendingCommands, 1);
      echo(cmd, seq);
      assert.equal((await pending).ok, true);
    }
  } finally {
    await client.disconnect("r");
  }
});

test("an activity reward requires the pending claim sequence, ignores colliding notifications and mismatched echoes", async () => {
  const socket=new FakeSocket();
  const client=createClient(options,()=>socket);
  const connected=client.connect("r",randomUUID());
  socket.emit("open");await connected;
  const send=(missionId:number)=>client.sendCommand("r",{
    command:"activity_claimtaskreward",payload:{activityId:2701011,missionId},
  });
  const answer=(cmd:string,resp?:number,extra:Record<string,unknown>={})=>socket.emit("message",
    encodeFrame({cmd,...(resp===undefined?{}:{resp}),body:bon.encode({reward:[{type:3,itemId:5304,value:8}],...extra})}),true);
  try{
    const claim=send(101);
    answer("Activity_RewardResp");
    answer("Activity_RewardResp",0);
    answer("Activity_RewardResp",2);
    answer("Activity_CommonRewardNotify",1);
    answer("Activity_RewardResp",1,{activityId:2701016});
    answer("Activity_RewardResp",1,{missionId:102});
    assert.equal(client.connectionStats?.().pendingCommands,1);
    answer("Activity_RewardResp",1,{activityId:2701011,missionId:101});
    assert.equal((await claim).ok,true);
    const next=send(102);
    answer("Activity_RewardResp",1);
    answer("ActivityRewardResp");
    assert.equal(client.connectionStats?.().pendingCommands,1);
    answer("ActivityRewardResp",2);
    assert.equal((await next).ok,true);
  }finally{await client.disconnect("r")}
});

test("an agent claim timeout allows exactly one ordered readback and no further writes",async()=>{
 const socket=new FakeSocket();
 const host="xxz-xyzw.hortorgames.com";
 const client=createClient({endpoint:"wss://"+host+"/agent",allowedHosts:[host]},()=>socket);
 const connecting=client.connect("r",randomUUID());socket.emit("open");await connecting;
 const req={command:"activity_claimtaskreward",payload:{activityId:2701011,missionId:101},timeoutMs:5};
 try{
   const lost=await client.sendCommand("r",req);
   assert.equal(lost.errorMessage,"指令超时");
   assert.equal((await client.sendCommand("r",req)).ok,false);
   assert.equal((await client.sendCommand("r",{command:"activity_get"})).ok,false);
   const role=client.sendCommand("r",{command:"role_getroleinfo"});
   const answer=(cmd:string,resp?:number)=>socket.emit("message",encodeFrame({
     cmd,...(resp===undefined?{}:{resp}),body:bon.encode({checked:true})}),true);
   answer("Activity_RewardResp",1);
   answer("Role_GetRoleInfoResp");
   answer("Activity_RewardResp",2);
   assert.equal(client.connectionStats?.().pendingCommands,1);
   assert.equal((await client.sendCommand("r",{command:"activity_get"})).ok,false);
   answer("Role_GetRoleInfoResp",2);assert.equal((await role).ok,true);
   const activity=client.sendCommand("r",{command:"activity_get"});
   answer("Activity_GetResp",3);assert.equal((await activity).ok,true);
   assert.equal((await client.sendCommand("r",req)).ok,false);
   assert.equal((await client.sendCommand("r",{command:"role_getroleinfo"})).ok,false);
   assert.equal(socket.frames.length,3);
 }finally{await client.disconnect("r")}
});

test("pack receipts accept correlated item replies, not late boxes, notifications or unnumbered shared rewards",async()=>{
  const socket=new FakeSocket();
  const client=createClient(options,()=>socket);
  const connect=client.connect("r",randomUUID());socket.emit("open");await connect;
  const req={command:"item_openpack",payload:{itemId:5304,number:4,index:0}};
  const answer=(cmd:string,resp?:number)=>socket.emit("message",encodeFrame({
    cmd,...(resp===undefined?{}:{resp}),body:bon.encode({reward:[{type:3,itemId:5305,value:1}]}),
  }),true);
  try{
    const p=client.sendCommand("r",req);
    answer("Item_OpenBoxResp");answer("Item_OpenBoxResp",0);
    answer("OtherNotification",1);answer("Activity_RewardResp",1);
    assert.equal(client.connectionStats?.().pendingCommands,1);
    answer("Item_OpenBoxResp",1);
    assert.equal((await p).ok,true);
    const q=client.sendCommand("r",req);
    answer("Item_OpenPackResp");answer("Item_OpenBoxResp",1);
    assert.equal(client.connectionStats?.().pendingCommands,1);
    answer("ItemOpenPackResp",2);assert.equal((await q).ok,true);
  }finally{await client.disconnect("r")}
});
test("timed out pack on a real-agent shaped connection permits only ordered verification reads",async()=>{
 const socket=new FakeSocket();
 const host="xxz-xyzw.hortorgames.com";
 const client=createClient({endpoint:"wss://"+host+"/agent",allowedHosts:[host]},()=>socket);
 const connecting=client.connect("r",randomUUID());socket.emit("open");await connecting;
 try{
   const req={command:"item_openpack",payload:{itemId:5304,number:4,index:0},timeoutMs:5};
   assert.equal((await client.sendCommand("r",req)).errorMessage,"指令超时");
   assert.equal((await client.sendCommand("r",req)).ok,false);
   for(const [command,resp] of [["role_getroleinfo",2],["activity_get",3]] as const){
     const p=client.sendCommand("r",{command});
     socket.emit("message",encodeFrame({cmd:"Item_OpenPackResp",resp:1,body:bon.encode({})}),true);
     assert.equal(client.connectionStats?.().pendingCommands,1);
     socket.emit("message",encodeFrame({cmd:command+"resp",resp,body:bon.encode({})}),true);
     assert.equal((await p).ok,true);
   }
   assert.equal((await client.sendCommand("r",req)).ok,false);
   assert.equal(socket.frames.length,3);
 }finally{await client.disconnect("r")}
});
