import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { commands, type CommandName } from "@xyzw/protocol";
import * as c from "@xyzw/contracts";
import { openDatabase } from "../../db/client.js";
import { reports } from "../../db/schema/game.js";
import { account, fixture, key } from "../../test/client.js";
import { peachWindow } from "./gameQueries.js";

const mark = "do-not-forward";
const now = "2026-12-20T20:30:58+08:00";
async function setup(t: TestContext, time = now) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(time) });
  const db = openDatabase(":memory:");
  const calls: { command: string; payload?: Record<string, unknown> }[] = [];
  const replies: Partial<Record<CommandName, unknown>> = {};
  const state = { connections: 0, hook: (_cmd: string) => {} };
  const create = fixture(t, undefined, {
    db,
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async connect() {
        state.connections++;
      },
      async sendCommand(_, { command, payload }) {
        const cmd = command as CommandName;
        commands[cmd].payload.parse(payload ?? {});
        calls.push({ command, payload });
        state.hook(command);
        if (!Object.hasOwn(replies, cmd)) throw new Error("Unexpected query");
        return { command, ok: true, data: replies[cmd] };
      },
    },
  });
  const a = await create();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "1", rawToken: key() }),
  );
  const base = "/game/roles/" + id;
  async function read(path: string, body: object, expected = 200) {
    const res = await a.call(base + path, expected, body);
    assert.ok(!JSON.stringify(res).includes(mark));
    assert.deepEqual(db.select().from(reports).all(), []);
    return res;
  }
  const trace = () => calls.map((row) => row.command);
  return { id, a, create, read, replies, state, trace, calls, base };
}

test("role-bound live reads require login, CSRF and strict bodies before connecting", async (t) => {
  const { base, a, create, read, state } = await setup(t);
  const other = await create(),
    guest = await create();
  await other.call("register", 200, {
    ...account(),
    username: "Second",
    email: "second@example.org",
  });
  const api = await a.app.inject({ url: "/api/v1/openapi.json" });
  const { paths } = api.json<{ paths: Record<string, { post?: unknown }> }>();
  for (const [path, payload] of [
    ["/camp/records", { kind: "group" }],
    ["/salt/groups", { date: "2026-12-19" }],
    ["/peach/live", {}],
    ["/contacts", { source: "friends" }],
  ] as const) {
    assert.ok(paths["/api/v1/game/roles/{roleId}" + path]?.post);
    await guest.call(base + path, 401, payload);
    await other.call(base + path, 404, payload);
    const missing = await a.app.inject({
      method: "POST",
      url: "/api/v1" + base + path,
      cookies: a.cookies,
      payload,
    });
    assert.equal(missing.statusCode, 403);
    await read(path, { ...payload, command: "club_draw" }, 400);
  }
  for (const body of [
    { kind: "draw" },
    { kind: "draw", page: 0 },
    { kind: "draw", page: 101 },
    { kind: "draw", page: 1, replace: true },
    { kind: "attack", targetId: 12 },
    { kind: "invalid" },
  ])
    await read("/camp/records", body, 400);
  await read("/salt/groups", { date: "2026-12-21" }, 400);
  await read("/salt/groups", { date: "2026-12-20" }, 400);
  await read("/salt/groups", { date: "2026-02-29" }, 400);
  assert.equal(state.connections, 0);
});

test("camp reads expose own attack perspective, ranked groups, individual ties and paginated draw rewards", async (t) => {
  const { read, replies, trace, calls } = await setup(t);
  const query = async (kind: string, extra = {}) =>
    c.CampRecordsSchema.parse(await read("/camp/records", { kind, ...extra }));
  replies.club_getattackrecord = {
    records: [
      {
        created: 1736013600,
        isWin: false,
        roleId: "9",
        name: "A",
        legionName: "Club",
        power: 9007199254740993n,
        rewards: [{ type: 3, itemId: 1001, value: 2 }],
        raw: mark,
      },
      { created: 1736013600000, roleId: 0, monsterId: 21, difficulty: 2 },
    ],
  };
  const attacks = await query("attack");
  assert.ok(attacks.kind === "attack");
  assert.equal(attacks.items[0]?.isWin, false);
  assert.equal(attacks.items[0]?.power, "9007199254740993");
  assert.equal(attacks.items[0]?.rewards?.[0]?.quantity, "2");
  assert.equal(attacks.items[1]?.opponentId, null);
  assert.equal(attacks.items[1]?.isWin, null);
  replies.club_getgrouprank = {
    rankInfo: {
      rankList: [
        { id: 4, name: "B", dan: 2, rank: 0 },
        { legionId: "3", sRScore: 0, rank: 1, raw: mark },
      ],
    },
  };
  const groups = await query("group");
  assert.ok(groups.kind === "group");
  assert.deepEqual(
    groups.items.map((r) => [r.clubId, r.rank, r.score]),
    [
      ["3", 1, 0],
      ["4", null, null],
    ],
  );
  const self = { roleId: 51, nickname: "Self", score: 5, rank: 4 };
  replies.club_getrolerank = {
    list: [self, { roleId: 52, rank: 4, score: 5 }],
    myRank: self,
  };
  const players = await query("player");
  assert.ok(players.kind === "player");
  assert.equal(players.myRank?.playerId, "51");
  assert.deepEqual(
    players.items.map((r) => r.rank),
    [4, 4],
  );
  replies.club_getdrawrecord = {
    records: [
      {
        time: 1736013600,
        rewardIdx: 0,
        randReward: { type: 3, itemId: 10, value: 1, raw: mark },
      },
    ],
    last: true,
  };
  const draws = await query("draw", { page: 2 });
  assert.ok(draws.kind === "draw" && draws.last && draws.page === 2);
  assert.equal(draws.items[0]?.rewardIndex, 0);
  assert.equal(draws.items[0]?.reward?.itemId, 10);
  assert.deepEqual(calls.at(-1)?.payload, { replace: false, page: 2 });
  assert.deepEqual(trace(), [
    "club_getattackrecord",
    "club_getgrouprank",
    "club_getrolerank",
    "club_getdrawrecord",
  ]);
  replies.club_getrolerank = { list: [self], myRank: { ...self, rank: 6 } };
  await read("/camp/records", { kind: "player" }, 502);
  replies.club_getgrouprank = { list: [{ id: 3 }, { legionId: 3 }] };
  await read("/camp/records", { kind: "group" }, 502);
  replies.club_getattackrecord = {};
  assert.deepEqual((await query("attack")).items, []);
  replies.club_getattackrecord = { records: "invalid" };
  await read("/camp/records", { kind: "attack" }, 502);
});

test("salt groups bind the active phase and distinguish unavailable, score zero, season points and missing scores", async (t) => {
  const { read, replies, trace, calls } = await setup(
    t,
    "2026-12-19T20:00:00+08:00",
  );
  const request = { date: "2026-12-19" };
  const query = async () =>
    c.SaltGroupsSchema.parse(await read("/salt/groups", request));
  replies.legion_getinfo = {
    info: { id: 10, name: "own", members: { hidden: mark } },
  };
  replies.legion_getbattlefield = { info: null };
  assert.equal((await query()).status, "not_grouped");
  replies.legion_getbattlefield = {
    info: { battlefieldId: "b1", phase: "A", endTime: Date.now() / 1000 + 60 },
  };
  replies.legion_getopponent = {
    data: {
      opponentList: [
        { id: 20, sRScore: 33, announcement: "龙盟 " + mark },
        { id: 30, sRScore: 0 },
      ],
    },
  };
  replies.legion_getlegionwarscore = {
    list: [
      { id: "20", score: "0" },
      { id: 10, score: 5 },
    ],
  };
  const result = await query();
  assert.equal(result.source, "live");
  assert.equal(result.currentClubId, "10");
  assert.deepEqual(
    result.items.map((r) => [r.clubId, r.seasonScore, r.battleScore]),
    [
      ["20", 33, 0],
      ["30", 0, null],
      ["10", null, 5],
    ],
  );
  assert.equal(result.items[0]?.alliance.status, "inferred");
  assert.deepEqual(
    calls.find((c) => c.command === "legion_getopponent")?.payload,
    { phase: "A", battlefieldId: "b1" },
  );
  assert.ok(!trace().includes("legion_getwarrank"));
  replies.legion_getlegionwarscore = { battlefieldId: "wrong", list: [] };
  await read("/salt/groups", request, 502);
  replies.legion_getlegionwarscore = {
    list: [
      { id: 20, score: 1 },
      { id: "20", score: 2 },
    ],
  };
  await read("/salt/groups", request, 502);
  replies.legion_getbattlefieldid = { battleFieldId: null };
  await read("/actions", { actionId: "salt.live" }, 409);
});

test("finished and historical salt groups never mix live opponents, points or today's club", async (t) => {
  const { read, replies, calls, trace } = await setup(
    t,
    "2026-12-19T21:30:00+08:00",
  );
  replies.legion_getinfo = { info: { id: 1 } };
  replies.legion_getbattlefield = {
    info: { endTime: Date.now() / 1000, phase: "x", battlefieldId: "today" },
  };
  replies.legion_getwarrank = { legionRankList: [{ id: 10, rank: 2 }] };
  replies.legion_getbattlefieldid = { data: { battleFieldId: "finished" } };
  replies.warguess_getlegionwarresult = { list: [{ id: 10, score: "7" }] };
  for (const date of ["2026-12-19", "2026-12-12"]) {
    const result = c.SaltGroupsSchema.parse(
      await read("/salt/groups", { date }),
    );
    assert.equal(result.source, "history");
    assert.deepEqual(
      result.items.map((i) => [i.clubId, i.battleScore]),
      [["10", 7]],
    );
    assert.deepEqual(calls.at(-1)?.payload, { battlefieldId: "finished" });
    assert.deepEqual(calls.at(-2)?.payload, {
      date: date.replaceAll("-", "/"),
    });
  }
  assert.equal(trace().filter((x) => x === "legion_getbattlefield").length, 1);
  assert.ok(!trace().includes("legion_getlegionwarscore"));
  replies.legion_getwarrank = { legionRankList: [] };
  const missing = c.SaltGroupsSchema.parse(
    await read("/salt/groups", { date: "2026-12-05" }),
  );
  assert.equal(missing.status, "no_records");
  replies.legion_getwarrank = {
    date: "2026/12/12",
    legionRankList: [{ id: 10 }],
  };
  await read("/salt/groups", { date: "2026-12-05" }, 502);
});

test("live peach accepts exactly one opponent on the Shanghai date without storing provisional totals", async (t) => {
  const { read, replies, calls, trace, state } = await setup(t);
  const query = async () =>
    c.PeachLiveSchema.parse(await read("/peach/live", {}));
  replies.legion_getpayloadtask = { firstLegionId: "10" };
  replies.legion_getpayloadbf = { legions: [] };
  assert.equal((await query()).status, "not_matched");
  replies.legion_getpayloadbf = {
    legions: [
      { id: 20, name: "B" },
      { id: 10, name: "A" },
    ],
  };
  replies.legion_getpayloadkillrecord = {
    recordsMap: {
      "10": [{ roleId: 5, killCnt: 2, reviveCnt: 0, raw: mark }],
      "20": [{ roleId: 6, killCnt: 0, reviveCnt: 1 }],
    },
  };
  const result = await query();
  assert.ok(result.status === "available");
  assert.equal(result.own.name, "A");
  assert.equal(result.opponent.id, "20");
  assert.equal(result.own.kills, 2);
  assert.equal(result.opponent.revives, 1);
  assert.deepEqual(calls.at(-1)?.payload, { date: "261220" });
  assert.ok(!trace().includes("legion_getpayloadrecord"));

  // Negative firstLegionId falls back to legion_getinfo clubId cleanly
  replies.legion_getpayloadtask = { firstLegionId: -2 };
  replies.legion_getinfo = { info: { id: 10, name: "A" } };
  const fallbackResult = await query();
  assert.ok(fallbackResult.status === "available");
  assert.equal(fallbackResult.own.id, "10");
  replies.legion_getpayloadtask = { firstLegionId: "10" };
  replies.legion_getpayloadbf = { legions: [{ id: 20 }, { id: 30 }] };
  await read("/peach/live", {}, 502);
  replies.legion_getpayloadbf = {
    legions: [{ id: 20 }, { id: 10 }, { id: 11 }],
  };
  await read("/peach/live", {}, 502);
  state.hook = () => t.mock.timers.tick(2000);
  await read("/peach/live", {}, 409);
  const before = state.connections;
  assert.equal((await query()).status, "outside_window");
  assert.equal(state.connections, before);
  for (const [date, open] of [
    ["2026-12-20T17:59:59", false],
    ["2026-12-20T18:00:00", true],
    ["2026-12-20T20:30:59", true],
    ["2026-12-20T20:31:00", false],
    ["2026-12-19T18:10:00", false],
  ] as const)
    assert.equal(peachWindow(Date.parse(date + "+08:00")), open);
});

test("friend list, self-only follows and one selected profile never invoke gifts or a fight", async (t) => {
  const { read, replies, calls, trace, a, id } = await setup(t);
  replies.role_getroleinfo = { role: { roleId: 42, power: 5, serverViewId: 1000, serverId: 1027 } };
  replies.friend_list = {
    friendList: [
      {
        roleId: 87,
        nickname: "Friend",
        power: 0,
        serverId: 1028,
        serverViewId: 1001,
        raw: mark,
      },
    ],
  };
  replies.friend_getfollowinfo = {
    follows: {
      99: {
        id: "99",
        name: "Selected",
        power: 9007199254740993n,
        isOnline: false,
      },
    },
  };
  replies.rank_getroleinfo = {
    roleInfo: {
      roleId: 99,
      name: "Selected",
      level: 37,
      power: "0",
      battleTeam: { 0: { heroId: 115 }, 1: 0, 4: 202 },
      raw: mark,
    },
    legionInfo: { name: "Club", raw: mark },
  };
  const quick = c.ActionResponseSchema.parse(
    await read("/actions", { actionId: "friends" }),
  );
  assert.deepEqual(quick.items, [
    { id: 87, name: "Friend", power: "0", server: "1001" },
  ]);
  assert.deepEqual(trace(), ["friend_list"]);
  const list = c.GameContactsSchema.parse(
    await read("/contacts", { source: "friends" }),
  );
  assert.equal(list.profile, null);
  assert.equal(list.items[0]?.serverId, "1028");
  assert.equal(list.items[0]?.displayServerId, "1001");
  assert.equal(list.selfServerId, "1000");
  const result = c.GameContactsSchema.parse(
    await read("/contacts", { source: "following", targetId: 99 }),
  );
  assert.equal(result.selfId, "42");
  assert.equal(result.items[0]?.online, false);
  assert.equal(result.items[0]?.power, "9007199254740993");
  assert.deepEqual(result.profile?.heroes, [
    { slot: 1, heroId: 115 },
    { slot: 5, heroId: 202 },
  ]);
  assert.equal(result.profile?.clubName, "Club");
  assert.deepEqual(calls.at(-2)?.payload, { friendId: 42 });
  assert.equal(calls.at(-1)?.payload?.roleId, 99);
  await read("/contacts", { source: "friends", targetId: 99 }, 404);
  await read("/contacts", { source: "following", friendId: 1 }, 400);
  await read("/contacts", { source: "following", targetId: 42 }, 404);
  assert.equal(trace().filter((cmd) => cmd === "rank_getroleinfo").length, 1);
  replies.rank_getroleinfo = { roleId: 101, roleInfo: { roleId: 99 } };
  await read("/contacts", { source: "following", targetId: 99 }, 502);
  replies.friend_list = { friendList: [{ roleId: "9007199254740993" }] };
  await read("/actions", { actionId: "friends" }, 502);
  const role = c.RoleSummarySchema.parse(
    await a.call("/roles/" + id, 200, undefined, "GET"),
  );
  assert.equal(role.gameRoleId, "42");
  assert.equal(role.power, 5);
  assert.ok(
    !trace().some((cmd) => cmd.startsWith("fight_") || cmd === "friend_batch"),
  );
});
