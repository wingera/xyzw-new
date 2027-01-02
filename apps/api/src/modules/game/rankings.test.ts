import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import * as c from "@xyzw/contracts";
import { commands, type CommandName } from "@xyzw/protocol";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { fixture, env, account, key } from "../../test/client.js";
import { duelImage } from "./duelImage.js";

async function setup(t: TestContext) {
  const trace: string[] = [];
  const state: {
    bad: boolean;
    empty: boolean;
    profileId?: number;
    attackerId?: number;
    selfPet?: unknown;
    targetPetId?: number;
    roster?: Record<string, unknown>;
  } = {
    bad: false,
    empty: false,
    profileId: 11,
    attackerId: 11,
  };
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {
      trace.push("connect");
    },
    async sendCommand(_, { command, payload }) {
      trace.push(command);
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: Record<string, unknown>;
      switch (command) {
        case "arena_getarearank":
          assert.deepEqual(payload, { rankType: 1 });
          data = {
            list: state.empty
              ? []
              : [
                  {
                    roleId: 8,
                    name: "甲",
                    rank: 2,
                    power: 9007199254740993n,
                    red: 0,
                    private: "omit-me",
                  },
                  { roleId: state.bad ? 8 : 9, rank: 1, score: 0 },
                ],
          };
          break;
        case "rank_getserverrank":
          data = { list: { 3: { roleId: 7, name: "乙", rank: 3 } } };
          break;
        case "legion_getarearank":
          data = {
            list: [
              { id: 5, announcement: "龍盟 不公开原文", power: 0, redQuench: 17 },
            ],
          };
          break;
        case "legionwar_getgoldmonthwarrank":
          data = {
            legionList: [
              {
                id: 6,
                score: 0,
                rank: state.bad ? 501 : payload?.startRank,
                announcement: "战盟、梦盟",
              },
            ],
          };
          break;
        case "legion_getinfo":
          data = state.roster ?? {
            info: {
              id: 6,
              name: "本团",
              members: {
                11: { name: "甲", roleId: 11 },
                12: { name: "乙" },
                13: { name: "丙" },
              },
            },
          };
          break;
        case "evotower_getlegionjoinmembers":
          data = {
            legionId: state.bad ? 9 : 6,
            memberScores: { 11: 0, 12: 42, 14: 70 },
          };
          break;
        case "role_gettargetteam":
          data = {
            roleBattleTeam: {
              roleId: state.bad ? 99 : 8,
              petId: state.targetPetId,
              battleTeam: { 0: { heroId: 117, name: "甲" } },
            },
          };
          break;
        case "fight_startlevel":
          data = { battleVersion: 44 };
          break;
        case "role_getroleinfo":
          data = { role: { roleId: state.profileId, pet: state.selfPet } };
          break;
        case "evotower_getinfo":
          data = { evoTower: { towerId: 12, energy: 0 } };
          break;
        case "fight_startpvp":
          assert.equal(payload?.battleVersion, 44);
          data = {
            battleData: {
              leftTeam: {
                roleId: state.attackerId,
                petId: 603,
                petUId: "omit-me",
                name: "本方",
                power: 9007199254740993n,
              },
              rightTeam: {
                roleId: state.bad ? 10 : 8,
                pet: { petId: 702, level: 160, starId: 2031, redQuenchSlot: 3 },
                name: "<g>&乙",
                power: 0,
                headImg: "omit-me",
              },
              result: {
                round: 3,
                isWin: true,
                sponsor: { teamInfo: [{ hp: 1 }] },
                accept: { teamInfo: [{ hp: 0 }] },
              },
            },
          };
          break;
        case "arena_getbattlerecord":
          data = {
            list: [{ created: 1736013600, isWin: false, oppositeName: "甲" }],
          };
          break;
        default:
          throw new Error("Unexpected command");
      }
      return { ok: true, command, data };
    },
  };
  const create = fixture(t, undefined, {
    adapter,
    env: { ...env(), TASK_CRON_ENABLED: "false" },
  });
  const a = await create(),
    b = await create(),
    guest = await create();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "B4Second",
    email: "b4@example.org",
  });
  const addRole = async (name: string) =>
    c.RoleSummarySchema.parse(
      await a.call("/roles", 200, { name, server: "S1", rawToken: key() }),
    ).id;
  const id = await addRole("甲"),
    base = "/game/roles/" + id,
    path = base + "/rankings";
  const query = async (input: c.RankingRequest) => {
    const data = c.RankingSchema.parse(await a.call(path, 200, input));
    assert.equal(data.board, input.board);
    assert.equal(data.roleId, id);
    assert.doesNotMatch(JSON.stringify(data), /omit-me|不公开原文/);
    return data;
  };
  const action = async (body: c.RoleAction) =>
    c.ActionResponseSchema.parse(await a.call(base + "/actions", 200, body));
  return { a, b, guest, id, addRole, base, path, query, action, state, trace };
}
test("B4 ranking requests validate scope, ownership, CSRF and fixed ranges before game I/O", async (t) => {
  const { a, b, guest, path, trace, base } = await setup(t);
  const ok = { board: "peak" };
  await guest.call(path, 401, ok);
  await b.call(path, 404, ok);
  const res = await a.app.inject({
    method: "POST",
    url: "/api/v1" + path,
    cookies: a.cookies,
    payload: ok,
  });
  assert.equal(res.statusCode, 403);
  for (const input of [
    { board: "gold" },
    { board: "gold", group: 6 },
    { board: "club", group: 1 },
    { board: "gold", group: "1" },
    { board: "goldfish" },
    { board: "tower", clubId: "1" },
  ])
    await a.call(path, 400, input);
  await a.call(base + "/actions", 400, {
    actionId: "duel",
    targetId: 8,
    count: 2,
  });
  assert.deepEqual(trace, []);
});
test("B4 rankings keep each board independent, read one group and make no club detail calls", async (t) => {
  const { a, query, trace, state } = await setup(t);
  const peak = await query({ board: "peak" });
  assert.ok(peak.board === "peak");
  assert.deepEqual(
    peak.items.map((x) => [x.playerId, x.rank, x.power, x.score]),
    [
      ["9", 1, null, 0],
      ["8", 2, "9007199254740993", null],
    ],
  );
  const server = await query({ board: "server" });
  assert.ok(server.board === "server");
  assert.equal(server.items[0]?.playerId, "7");
  assert.equal(server.items[0]?.redQuench, null);
  assert.deepEqual(peak.items.map((raw) => raw.redQuench), [null, 0]);
  const club = await query({ board: "club" });
  assert.ok(club.board === "club");
  assert.equal(club.items[0]?.alliance.status, "inferred");
  assert.equal(club.items[0]?.rank, null);
  assert.equal(club.items[0]?.redQuench, 17);
  for (const group of [1, 2, 3, 4, 5] as const) {
    const gold = await query({ board: "gold", group });
    assert.ok(gold.board === "gold");
    assert.deepEqual(
      [gold.group, gold.startRank, gold.endRank, gold.items[0]?.rank],
      [group, group * 100 - 99, group * 100, group * 100 - 99],
    );
    assert.equal(gold.items[0]?.alliance.status, "ambiguous");
    assert.equal(gold.items[0]?.score, 0);
    assert.ok(!c.RankingSchema.safeParse({ ...gold, startRank: 2 }).success);
  }
  state.empty = true;
  assert.deepEqual((await query({ board: "peak" })).items, []);
  assert.deepEqual(
    trace.filter((x) => x !== "connect"),
    [
      "arena_getarearank",
      "rank_getserverrank",
      "legion_getarearank",
      ...Array<string>(5).fill("legionwar_getgoldmonthwarrank"),
      "arena_getarearank",
    ],
  );
  assert.deepEqual(
    await a.call("/game/battle-reports", 200, undefined, "GET"),
    { items: [] },
  );
});
test("B4 tower uses current roster and two reads, rejects wrong clubs and malformed boards", async (t) => {
  const { a, query, trace, state, path } = await setup(t);
  const tower = await query({ board: "tower" });
  assert.ok(tower.board === "tower");
  assert.equal(tower.unmatchedCount, 1);
  assert.deepEqual(
    tower.items.map((x) => [x.playerId, x.progress?.towerId]),
    [
      ["12", 42],
      ["11", 0],
      ["13", undefined],
    ],
  );
  assert.deepEqual(trace, [
    "connect",
    "legion_getinfo",
    "evotower_getlegionjoinmembers",
  ]);
  state.bad = true;
  for (const body of [
    { board: "tower" },
    { board: "peak" },
    { board: "gold", group: 1 },
  ])
    await a.call(path, 502, body);
});
test("B4 duel summary is a private local SVG download tied to the exact role and fight", async (t) => {
  const { a, b, guest, action, base, trace, addRole, id, state } =
    await setup(t);
  const duel = { actionId: "duel", targetId: 8 } as const;
  const saved = await action(duel);
  assert.equal(saved.count, 1);
  assert.ok(saved.reportId);
  const reports = "/game/battle-reports";
  const current = c.MatchReportSchema.parse(
    await a.call(reports + "/" + saved.reportId, 200, undefined, "GET"),
  );
  assert.equal(current.roleId, id);
  assert.equal(current.mode, "duel");
  assert.equal(current.duel?.selfDefeated, 0);
  assert.equal(current.duel?.opponentDefeated, 1);
  assert.equal(current.duel?.selfVerified, true);
  assert.equal(current.duel?.targetVerified, true);
  assert.deepEqual(current.duel?.selfPet, { petId: 603 });
  assert.deepEqual(current.duel?.opponentPet, {
    petId: 702, level: 160, starId: 2031, redQuench: 3,
  });
  assert.doesNotMatch(JSON.stringify(current), /omit-me|teamInfo|petUId|redQuenchSlot/);
  const arena = await action({ actionId: "arena.records" });
  const count = trace.length;
  const path = base + "/duels/" + saved.reportId + "/summary.svg";
  await guest.call(path, 401, undefined, "GET");
  await b.call(path, 404, undefined, "GET");
  await a.call(path.replace(id, await addRole("乙")), 404, undefined, "GET");
  await a.call(
    path.replace(saved.reportId, arena.reportId!),
    404,
    undefined,
    "GET",
  );
  await a.call(
    path.replace(saved.reportId, randomUUID()),
    404,
    undefined,
    "GET",
  );
  const response = await a.app.inject({
    method: "GET",
    url: "/api/v1" + path,
    cookies: a.cookies,
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["cache-control"], "no-store");
  assert.match(String(response.headers["content-type"]), /^image\/svg\+xml/);
  assert.match(String(response.headers["content-disposition"]), /^attachment;/);
  assert.match(String(response.headers["content-security-policy"]), /sandbox/);
  const svg = c.DuelImageSchema.parse(response.body);
  for (const label of [
    "本方胜",
    "9007199254740993",
    "&lt;g&gt;&amp;乙",
    "0 人",
    "1 人",
    "已核对对手 ID",
  ])
    assert.ok(svg.includes(label), label);
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|omit-me/);
  assert.equal(trace.length, count);
  const old = duelImage({
    ...current,
    duel: undefined,
    result: null,
    rounds: null,
  });
  assert.match(old, /旧战报/);
  assert.match(old, /胜负未知/);
  const midnight = duelImage({
    ...current,
    foughtAt: "2026-12-14T16:00:00.000Z",
    opponentName: "\u202E甲\u0001<g>&乙",
  });
  assert.match(midnight, /2026\/12\/15 00:00:00/);
  assert.doesNotMatch(midnight, /[\u202E\u0001]/);
  assert.match(midnight, /&lt;g&gt;&amp;乙/);
  state.bad = true;
  await a.call(base + "/actions", 502, duel);
  assert.equal(trace.filter((x) => x === "fight_startpvp").length, 2);
  assert.equal(
    c.ReportsSchema.parse(
      await a.call(reports + "?mode=duel", 200, undefined, "GET"),
    ).items.length,
    1,
  );
});

test("duel binds the receipt to the live initiator and rejects self targets before the fight", async (t) => {
  const { a, action, base, state, trace } = await setup(t);
  const duel = { actionId: "duel", targetId: 8 } as const;
  await a.call(base + "/actions", 400, { ...duel, targetId: 11 });
  state.profileId = undefined;
  await a.call(base + "/actions", 502, duel);
  assert.ok(!trace.includes("fight_startlevel"));

  state.profileId = 11;
  state.attackerId = 12;
  await a.call(base + "/actions", 502, duel);
  const reports = "/game/battle-reports";
  assert.deepEqual(await a.call(reports, 200, undefined, "GET"), { items: [] });

  state.attackerId = undefined;
  const result = await action(duel);
  const saved = c.MatchReportSchema.parse(
    await a.call(reports + "/" + result.reportId, 200, undefined, "GET"),
  );
  assert.equal(saved.duel?.selfVerified, false);
  assert.equal(saved.duel?.targetVerified, true);
  assert.equal(trace.filter((name) => name === "fight_startpvp").length, 2);
});

test("tower status returns zero instead of missing energy for an empty reserve", async (t) => {
  const { action } = await setup(t);
  const result = await action({ actionId: "tower" });
  assert.deepEqual(result.tower, {
    towerId: 12, chapter: 2, floor: 3, energy: 0, privilegeLevel: null,
    dailyTasks: [3, 6, 10].map((target, i) => ({
      taskId: i + 1, target, progress: 0, claimed: false,
    })),
  });
});

test("B4 the club quick action returns member IDs only and never rounds a target", async (t) => {
  const { action, a, base, state, trace } = await setup(t);
  const result = await action({ actionId: "club" });
  assert.deepEqual(
    result.items?.map((x) => x.id),
    [11, 12, 13],
  );
  for (const info of [
    { id: 6, name: "本团" },
    { id: 6, members: { 11: { roleId: 12 } } },
    { id: 6, members: { "9007199254740993": {} } },
  ]) {
    state.roster = { info };
    await a.call(base + "/actions", 502, { actionId: "club" });
  }
  assert.ok(!trace.includes("fight_startpvp"));
});

test("B4 opponent lookup binds the selected role and target and rejects a mismatched reply", async (t) => {
  const { id, base, a, action, state, trace } = await setup(t);
  const request = { actionId: "opponent", targetId: 8 } as const;
  const result = await action(request);
  assert.deepEqual(result.opponentTarget, {
    roleId: id,
    targetId: 8,
    verified: true,
  });
  state.bad = true;
  await a.call(base + "/actions", 502, request);
  assert.equal(trace.filter((x) => x === "role_gettargetteam").length, 2);
  assert.ok(!trace.includes("fight_startpvp"));
});

test("pet-only profiles survive missing hero detail and unavailable rank reads", async (t) => {
  const { action, state, trace } = await setup(t);
  const request = { actionId: "opponent", targetId: 8 } as const;
  state.selfPet = { petId: 704, starId: 4061, petUId: "omit-me" };
  state.targetPetId = 0;
  const result = await action(request);
  assert.deepEqual(result.selfProfile, { pet: { petId: 704, starId: 4061 } });
  assert.deepEqual(result.opponentProfile, { pet: null });
  assert.equal(result.selfHeroes, undefined);
  assert.deepEqual(trace, [
    "connect", "role_getroleinfo", "role_gettargetteam", "rank_getroleinfo",
  ]);
  state.selfPet = null;
  state.targetPetId = 701;
  const other = await action(request);
  assert.deepEqual(other.selfProfile, { pet: null });
  assert.deepEqual(other.opponentProfile, { pet: { petId: 701 } });
  assert.ok(!trace.includes("fight_startpvp"));
});

test("opponent lookup enriches red quench and four saints from rank_getroleinfo and rejects mismatched detail", async (t) => {
  let detailRoleId = 8;
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async sendCommand(_, { command, payload }) {
      commands[command as CommandName].payload.parse(payload ?? {});
      if (command === "role_getroleinfo") {
        return {
          ok: true,
          command,
          data: {
            role: {
              roleId: 11,
              pet: { petId: 603, petUId: "omit-me-self", petEvo: 0 },
              petData: { pets: {
                "-1": {
                  petId: 603, uId: "omit-me-self", level: 150, starId: 0,
                  quenches: [6, 5, 6, 6, 6, 3].map((color) => ({ color })),
                },
              } },
              battleTeam: { 0: 101 },
              heroes: {
                101: {
                  heroId: 101,
                  level: 4000,
                  battleTeamSlot: 0,
                  equipment: {
                    1: { quenches: { 1: { colorId: 6 }, 2: { colorId: 6 } } },
                  },
                  hB: { active: true, order: 15 },
                },
              },
            },
          },
        };
      }
      if (command === "role_gettargetteam") {
        return {
          ok: true,
          command,
          data: {
            roleBattleTeam: {
              roleId: 8,
              petId: 701,
              petUId: "omit-me-opponent",
              battleTeam: {
                0: { heroId: 107, level: 4000 },
                1: { heroId: 108, level: 4000 },
              },
            },
          },
        };
      }
      if (command === "rank_getroleinfo") {
        return {
          ok: true,
          command,
          data: {
            roleId: detailRoleId,
            showPet: { petId: 701, level: 166, redQuenchSlot: 4 },
            roleInfo: {
              roleId: detailRoleId,
              pet: { petId: 701, petUId: "omit-me-opponent" },
              name: "对方主C",
              power: 888888888n,
              serverName: "503服",
              headImg: "https://example.com/enemy.png",
              heroes: {
                107: {
                  heroId: 107,
                  level: 4000,
                  star: 30,
                  equipment: {
                    1: {
                      curQuenchId: 0,
                      quenches: {
                        1: { colorId: 6 },
                        2: { colorId: 6 },
                        3: { colorId: 5 },
                      },
                    },
                  },
                  hB: { active: true, order: 24 },
                },
                108: {
                  heroId: 108,
                  level: 4000,
                  equipment: {
                    1: { quenches: { 1: { colorId: 6 } } },
                  },
                  hB: { active: false, order: 0 },
                },
              },
            },
            legionInfo: { name: "赤焰" },
          },
        };
      }
      throw new Error(`Unexpected command ${command}`);
    },
  };

  const client = await fixture(t, undefined, { adapter })();
  await client.call("register", 200, account());
  const roleId = c.RoleSummarySchema.parse(
    await client.call("/roles", 200, { name: "己方", server: "S1", rawToken: key() }),
  ).id;

  const enriched = c.ActionResponseSchema.parse(
    await client.call(`/game/roles/${roleId}/actions`, 200, {
      actionId: "opponent",
      targetId: 8,
    }),
  );
  assert.deepEqual(enriched.selfProfile, {
    pet: { petId: 603, evolution: 0, level: 150, redQuench: 4, quenchHoles: 6 },
    redQuench: 2,
    quenchHoles: 2,
    holyBeastCount: 1,
  });
  assert.equal(enriched.selfHeroes?.[0]?.redQuench, 2);
  assert.equal(enriched.selfHeroes?.[0]?.holyBeastLevel, 15);
  assert.equal(enriched.selfHeroes?.[0]?.holyBeastStars, 2);
  assert.deepEqual(enriched.opponentProfile, {
    pet: { petId: 701, level: 166, redQuench: 4 },
    name: "对方主C",
    server: "503服",
    power: "888888888",
    avatarUrl: "https://example.com/enemy.png",
    clubName: "赤焰",
    redQuench: 3,
    quenchHoles: 4,
    holyBeastCount: 1,
  });
  assert.equal(enriched.heroes?.[0]?.redQuench, 2);
  assert.equal(enriched.heroes?.[0]?.quenchHoles, 3);
  assert.equal(enriched.heroes?.[0]?.holyBeastActive, true);
  assert.equal(enriched.heroes?.[0]?.holyBeastLevel, 24);
  assert.equal(enriched.heroes?.[0]?.holyBeastStars, 3);
  assert.equal(enriched.heroes?.[1]?.redQuench, 1);
  assert.equal(enriched.heroes?.[1]?.holyBeastActive, false);
  assert.equal(enriched.heroes?.[1]?.holyBeastStars, 0);
  assert.doesNotMatch(JSON.stringify(enriched), /omit-me|petData|petUId|quenches/);

  // Mismatched rank_getroleinfo identity must be discarded, never attached
  detailRoleId = 999;
  const mismatched = c.ActionResponseSchema.parse(
    await client.call(`/game/roles/${roleId}/actions`, 200, {
      actionId: "opponent",
      targetId: 8,
    }),
  );
  assert.deepEqual(mismatched.opponentProfile, { pet: { petId: 701 } });
  assert.equal(mismatched.heroes?.[0]?.redQuench, undefined);
  assert.equal(mismatched.heroes?.[0]?.holyBeastLevel, undefined);
});
