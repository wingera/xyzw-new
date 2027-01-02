import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import * as c from "@xyzw/contracts";
import { commands, type CommandName } from "@xyzw/protocol";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { fixture, account, key, env } from "../../../test/client.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";

async function setup(t: TestContext) {
  const trace: string[] = [];
  const state = {
    targetId: 9,
    duplicate: false,
    wrongClub: false,
    announcement: "本周 龍盟",
    kills: 8,
    deaths: 9 as number | undefined,
    opponentDeaths: 0 as number | undefined,
    missing: false,
    battlefield: true,
    opponentFailure: false,
    historyScore: {} as Record<string, unknown>,
    rankProfile: null as unknown,
  };
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {
      trace.push("connect");
    },
    async sendCommand(_, req) {
      const { command, payload } = req;
      trace.push(command);
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: unknown;
      switch (command) {
        case "legion_getpayloadtask":
          data = { firstLegionId: 10 };
          break;
        case "legion_getpayloadrecord":
          data = {
            enemyLegionMap: { 260104: { id: 20, name: "客队" } },
            result: { 260104: false },
          };
          break;
        case "legion_getpayloadkillrecord":
          data = {
            recordsMap: {
              10: [
                {
                  roleInfo: { roleId: 7, name: "甲" },
                  killCnt: 0,
                  reviveCnt: 0,
                },
              ],
              20: [
                {
                  roleInfo: { roleId: 9, name: "乙" },
                  killCnt: 5,
                  reviveCnt: 1,
                },
              ],
            },
          };
          break;
        case "legion_getinfobyid":
          data = {
            legionData: {
              id: state.wrongClub ? 55 : payload?.legionId,
              name: "队伍",
              announcement:
                payload?.legionId === "10" ? state.announcement : "战盟 梦盟",
              members: { private: "omit-me" },
            },
          };
          break;
        case "role_gettargetteam":
          assert.equal(payload?.targetId, 9);
          data = {
            roleBattleTeam: {
              roleId: state.targetId,
              battleTeam: {
                1: { heroId: 117, power: "9007199254740993" },
                3: { heroId: 101, power: 10 },
              },
            },
          };
          break;
        case "rank_getroleinfo":
          if (state.rankProfile === null) throw Error("unexpected command");
          assert.equal(payload?.includePearl, true);
          data = state.rankProfile;
          break;
        case "legionwar_getdetails":
          data = {
            roleDetailsList: [
              {
                roleId: 7,
                name: "甲",
                winCnt: state.missing ? undefined : state.kills,
                loseCnt: state.deaths,
                buildingCnt: 0,
              },
            ],
          };
          break;
        case "legion_getbattlefieldid":
          data = state.battlefield ? { battleFieldId: "field" } : {};
          break;
        case "legionwar_getkillrecord":
          if (state.opponentFailure) throw new Error("upstream failure");
          data = {
            recordsMap: {
              10: [{ roleInfo: { roleId: 7 }, killCnt: 3 }],
              20: [{ roleInfo: { roleId: 9 }, killCnt: 0, dieCnt: state.opponentDeaths }],
            },
          };
          break;
        case "legion_getlegionwarscore":
          data = {
            list: [
              { id: 10, name: "队甲", score: 1 },
              { id: state.duplicate ? 10 : 20, name: "队乙", score: 2 },
            ],
          };
          break;
        case "warguess_getlegionwarresult":
          assert.deepEqual(payload, { battlefieldId: "field" });
          data = state.historyScore;
          break;
        default:
          throw Error("unexpected command");
      }
      return { ok: true, command, data };
    },
  };
  const create = fixture(t, undefined, {
    env: { ...env(), TASK_CRON_ENABLED: "false" },
    adapter,
  });
  const a = await create(),
    b = await create(),
    guest = await create();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "OtherUser",
    email: "other@example.org",
  });
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "战报测试",
      server: "S1",
      rawToken: key(),
    }),
  );
  const reports = "/game/battle-reports",
    base = `/game/roles/${id}`;
  async function sync(
    actionId: "salt" | "peach",
    date: string,
    includeAnnouncements?: boolean,
  ) {
    const action = c.ActionResponseSchema.parse(
      await a.call(base + "/actions", 200, {
        actionId,
        date,
        includeAnnouncements,
      }),
    );
    return c.WarReportSchema.parse(
      await a.call(reports + "/" + action.reportId, 200, undefined, "GET"),
    );
  }
  return { a, b, guest, base, reports, sync, trace, state, id };
}
test("B3 HTTP resync replaces one Shanghai date, announcement opt-in, local calendar and CSV use no game connections", async (t) => {
  const { a, b, guest, base, reports, sync, trace, state, id } = await setup(t);
  const path = reports + `/monthly?roleId=${id}&mode=club_war&month=2026-01`;
  const get = async (extra = "") =>
    c.MonthlyReportsSchema.parse(
      await a.call(path + extra, 200, undefined, "GET"),
    );
  await guest.call(path, 401, undefined, "GET");
  await b.call(path, 404, undefined, "GET");
  await a.call(path + "&includeCsv=1", 400, undefined, "GET");
  assert.equal((await get("&includeCsv=true")).csv, null);
  assert.equal(trace.length, 0);
  const first = await sync("salt", "2026-01-03");
  assert.equal(first.own.id, "10");
  assert.equal(first.own.pills, 3);
  assert.equal(first.opponent?.pills, 0);
  assert.equal(first.own.alliance?.status, "unknown");
  assert.ok(!trace.includes("legion_getinfobyid"));
  state.kills = 12;
  const current = await sync("salt", "2026-01-03", true);
  assert.equal(first.id, current.id);
  assert.ok(current.updatedAt > first.updatedAt);
  assert.equal(current.own.alliance?.hits[0]?.name, "龙盟");
  assert.equal(current.opponent?.alliance?.status, "ambiguous");
  assert.equal(current.own.announcement, state.announcement);
  assert.ok(!JSON.stringify(current).includes("omit-me"));
  state.announcement = "曦盟";
  await sync("salt", "2026-01-31", true);
  state.missing = true;
  await a.call(base + "/actions", 502, {
    actionId: "salt",
    date: "2026-01-03",
  });
  const n = trace.length;
  const monthly = await get("&includeCsv=true");
  assert.equal(monthly.matchCount, 2);
  assert.equal(monthly.clubTotals[0]?.kills, 24);
  assert.equal(monthly.clubTotals[0]?.pills, 3);
  assert.equal(monthly.clubTotals[0]?.pillEstimateYuan, 90);
  assert.equal(monthly.memberRankings[0]?.buildings, 0);
  assert.equal(monthly.alliances.length, 2);
  assert.equal(monthly.missingDates.length, 4);
  assert.equal(monthly.calendar[0]?.reportId, first.id);
  assert.ok(monthly.csv?.includes("龍盟"));
  assert.ok(monthly.csv?.includes("用丹折算（参考元）"));
  assert.ok(!JSON.stringify(monthly).includes("本周"));
  assert.deepEqual(await get(), { ...monthly, csv: null });
  assert.equal(trace.length, n);
  assert.ok(
    !JSON.stringify(await a.call(reports, 200, undefined, "GET")).includes(
      "本周",
    ),
  );
});
test("salt K/D uses explicit deaths and preserves zero for a known denominator", async (t) => {
  const { a, b, guest, reports, trace, sync, state } = await setup(t);
  state.opponentDeaths = 4;
  const first = await sync("salt", "2026-01-03");
  assert.equal(first.own.killDeathRatio, 8 / 9);
  assert.equal(first.own.members[0]?.killDeathRatio, 8 / 9);
  assert.equal(first.opponent?.killDeathRatio, 0);
  assert.equal(first.opponent?.members[0]?.killDeathRatio, 0);
  const n = trace.length;
  await b.call(`${reports}/${first.id}`, 404, undefined, "GET");
  await guest.call(`${reports}/${first.id}`, 401, undefined, "GET");
  const list = c.ReportsSchema.parse(await a.call(reports, 200, undefined, "GET"));
  const item = list.items[0];
  assert.ok(item && "kind" in item);
  assert.equal(item.own.killDeathRatio, 8 / 9);
  assert.equal(item.opponent?.killDeathRatio, 0);
  assert.equal(trace.length, n);

  state.deaths = undefined;
  state.opponentDeaths = 0;
  const missing = await sync("salt", "2026-01-10");
  assert.equal(missing.own.killDeathRatio, null);
  assert.equal(missing.own.members[0]?.killDeathRatio, null);
  assert.equal(missing.opponent?.killDeathRatio, null);
  assert.equal(missing.opponent?.members[0]?.killDeathRatio, null);
  const peach = await sync("peach", "2026-01-04");
  assert.equal(peach.own.killDeathRatio, undefined);
  assert.equal(peach.own.members[0]?.killDeathRatio, undefined);
});
test("salt reports distinguish unavailable opponent data from a failed read", async (t) => {
  const { sync, state } = await setup(t);
  const complete = await sync("salt", "2026-01-03");
  assert.equal(complete.opponentStatus, "available");
  assert.ok(complete.opponent);
  state.battlefield = false;
  const missing = await sync("salt", "2026-01-10");
  assert.equal(missing.opponentStatus, "no_record");
  assert.equal(missing.opponent, null);
  state.battlefield = true;
  state.opponentFailure = true;
  const failed = await sync("salt", "2026-01-17");
  assert.equal(failed.opponentStatus, "read_failed");
  assert.equal(failed.opponent, null);
  assert.equal(failed.own.kills, complete.own.kills);
});
test("historical salt scores join only verified clubs and aggregate complete months", async (t) => {
  const { a, id, trace, reports, sync, state } = await setup(t);
  const fromMonth = async () => c.MonthlyReportsSchema.parse(
    await a.call(reports + `/monthly?roleId=${id}&mode=club_war&month=2026-01&includeCsv=true`, 200, undefined, "GET"),
  );
  state.historyScore = {
    date: "2026/01/03",
    battlefieldId: "field",
    list: [{ id: 10, score: 0 }, { id: 20, score: 17 }, { id: 30, score: 600 }],
  };
  const first = await sync("salt", "2026-01-03", true);
  assert.equal(first.own.battleScore, 0);
  assert.equal(first.opponent?.battleScore, 17);
  state.historyScore = {
    date: "260110",
    battlefieldId: "field",
    list: [{ id: 10, score: 12 }, { id: 20, score: 5 }],
  };
  await sync("salt", "2026-01-10", true);
  const complete = await fromMonth();
  assert.equal(complete.calendar[0]?.ownBattleScore, 0);
  assert.equal(complete.calendar[1]?.opponentBattleScore, 5);
  assert.equal(complete.clubTotals.find((row) => row.id === "10")?.battleScore, 12);
  assert.equal(complete.clubTotals.find((row) => row.id === "20")?.battleScore, 22);
  assert.equal(complete.alliances.find((row) => row.name === "龙盟")?.battleScore, 12);
  assert.ok(!complete.clubTotals.some((row) => row.id === "30"));
  assert.match(complete.csv ?? "", /历史战场总分/u);
  assert.ok(!trace.includes("legion_getlegionwarscore"));
  assert.ok(!trace.includes("war_getbattlefieldinfo"));

  const date = "2026-01-17";
  for (const response of [
    { date: "2026/01/10", battlefieldId: "field", list: [{ id: 10, score: 12 }] },
    { date, battlefieldId: "other", list: [{ id: 10, score: 12 }] },
    { date, battlefieldId: "field", list: [{ id: 10, score: 12 }, { id: 10, score: 3 }] },
  ]) {
    state.historyScore = response;
    const rejected = await sync("salt", date, true);
    assert.equal(rejected.own.battleScore, undefined);
    assert.equal(rejected.opponent?.battleScore, undefined);
    assert.equal(rejected.opponentStatus, "available");
  }
  const incomplete = await fromMonth();
  assert.equal(incomplete.calendar[2]?.ownBattleScore, null);
  assert.equal(incomplete.clubTotals.find((row) => row.id === "10")?.battleScore, null);
  assert.equal(incomplete.alliances.find((row) => row.name === "龙盟")?.battleScore, null);

  const lastHistoricalRead = trace.length;
  const sameDay = await sync("salt", shanghaiDay(), true);
  assert.equal(sameDay.own.battleScore, undefined);
  assert.ok(!trace.slice(lastHistoricalRead).includes("warguess_getlegionwarresult"));
});
test("B3 HTTP preserves empty announcements without inferring an alliance or treating skipped reads as empty", async (t) => {
  const { a, base, sync, state } = await setup(t);
  state.announcement = "  ";
  for (const [action, date] of [
    ["salt", "2026-01-03"],
    ["peach", "2026-01-04"],
  ] as const) {
    const current = await sync(action, date, true);
    assert.equal(current.own.announcement, "");
    assert.equal(current.own.alliance?.status, "unknown");
    const skipped = await sync(action, date, false);
    assert.equal(skipped.id, current.id);
    assert.equal(skipped.own.announcement, null);
  }
  const live = c.SaltAlliancesSchema.parse(
    await a.call(base + "/salt/alliances", 200, { clubIds: ["10"] }),
  );
  assert.equal(live.items[0]?.announcement, "");
  assert.equal(live.items[0]?.alliance.status, "unknown");
});
test("B3 HTTP current peach team is bound to report version, role and opponent, never writes historical data", async (t) => {
  const { a, b, guest, base, reports, sync, trace, state, id } = await setup(t);
  const path = base + "/peach/lineup";
  const first = await sync("peach", "2026-01-04", true);
  assert.equal(first.outcome, "loss");
  assert.equal(first.opponent?.announcement, "战盟 梦盟");
  assert.equal(first.opponent?.members[0]?.id, "9");
  const body = {
    reportId: first.id,
    expectedUpdatedAt: first.updatedAt,
    memberId: "9",
  };
  const n = trace.length;
  await guest.call(path, 401, body);
  await b.call(path, 404, body);
  const res = await a.app.inject({
    method: "POST",
    url: "/api/v1" + path,
    cookies: a.cookies,
    payload: body,
  });
  assert.equal(res.statusCode, 403);
  await a.call(path, 404, { ...body, reportId: randomUUID() });
  await a.call(path, 404, { ...body, memberId: "7" });
  await a.call(path, 400, { ...body, memberId: "9007199254740993" });
  await a.call(path, 400, { ...body, roleId: id });
  assert.equal(trace.length, n);
  const updated = await sync("peach", "2026-01-04");
  assert.equal(updated.opponent?.announcement, null);
  assert.equal(updated.opponent?.alliance?.status, "unknown");
  await a.call(path, 409, body);
  assert.ok(!trace.includes("role_gettargetteam"));
  body.expectedUpdatedAt = updated.updatedAt;
  const result = c.PeachLineupSchema.parse(await a.call(path, 200, body));
  assert.equal(result.source, "current");
  assert.deepEqual(result.team, {
    heroes: [101, 117],
    teamPower: "9007199254741003",
  });
  state.targetId = 7;
  assert.equal(
    c.PeachLineupSchema.parse(await a.call(path, 200, body)).team,
    null,
  );
  assert.deepEqual(
    await a.call(reports + "/" + body.reportId, 200, undefined, "GET"),
    updated,
  );
  assert.equal(trace.filter((x) => x === "role_gettargetteam").length, 2);

  // Batch /peach/lineups queries opponent members over a single WS connection with teamInfo shape
  const batchPath = base + "/peach/lineups";
  state.targetId = 9;
  const connectBefore = trace.filter((x) => x === "connect").length;
  const batch = c.PeachLineupsSchema.parse(
    await a.call(batchPath, 200, {
      reportId: updated.id,
      expectedUpdatedAt: updated.updatedAt,
    }),
  );
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0]?.memberId, "9");
  assert.deepEqual(batch.items[0]?.team, {
    heroes: [101, 117],
    teamPower: "9007199254741003",
  });
  assert.equal(
    trace.filter((x) => x === "connect").length,
    connectBefore + 1,
  );

  // Enriches real red quench, four saints, fish artifact & pearl from rank_getroleinfo when available
  state.rankProfile = {
    roleId: 9,
    roleInfo: {
      roleId: 9,
      power: "12833420420",
      pearlMap: {
        11: {
          artifactId: 1304005,
          skillId: 1033007,
          slotMap: { 1: { colorId: 6 }, 2: { colorId: 5 } },
        },
      },
      heroes: {
        117: {
          heroId: 117,
          battleTeamSlot: 0,
          level: 5000,
          star: 30,
          artifactId: 1304005,
          pearlId: 11,
          equipment: {
            1: { quenches: { 1: { colorId: 6 }, 2: { colorId: 6 }, 3: { colorId: 5 } } },
            2: { curQuenchId: 1, quenches: { 1: { colorId: 1 } }, quenches2: { 1: { colorId: 6 } } },
          },
          hB: { active: true, order: 18 },
        },
        101: {
          heroId: 101,
          battleTeamSlot: 1,
          level: 4000,
          equipment: { 1: { quenches: { 1: { colorId: 6 } } } },
          hB: { active: false, order: 0 },
        },
      },
    },
  };
  const enriched = c.PeachLineupsSchema.parse(
    await a.call(batchPath, 200, {
      reportId: updated.id,
      expectedUpdatedAt: updated.updatedAt,
    }),
  );
  assert.deepEqual(enriched.items[0]?.team, {
    heroes: [101, 117],
    teamPower: "9007199254741003",
    heroDetails: [
      {
        heroId: 117,
        slot: 1,
        level: 5000,
        star: 30,
        redQuench: 3,
        quenchHoles: 4,
        holyBeastActive: true,
        holyBeastLevel: 18,
        holyBeastStars: 2,
        artifactId: 1304005,
        pearlId: 11,
        pearlSkillId: 1033007,
        pearlSlotColors: [6, 5],
      },
      {
        heroId: 101,
        slot: 2,
        level: 4000,
        redQuench: 1,
        quenchHoles: 1,
        holyBeastActive: false,
        holyBeastLevel: 0,
        holyBeastStars: 0,
      },
    ],
    heroRedQuenches: [1, 3],
    redQuenchTotal: 4,
    holyBeastCount: 1,
  });

  // Mismatched rank_getroleinfo identity is discarded without fabricating zero red quenches
  state.rankProfile = { roleId: 999, roleInfo: { roleId: 999, heroes: {} } };
  const degraded = c.PeachLineupSchema.parse(await a.call(path, 200, body));
  assert.deepEqual(degraded.team, {
    heroes: [101, 117],
    teamPower: "9007199254741003",
  });
  state.rankProfile = null;

  await a.call(batchPath, 404, {
    reportId: updated.id,
    expectedUpdatedAt: updated.updatedAt,
    memberIds: ["7"],
  });
  await a.call(batchPath, 409, {
    reportId: updated.id,
    expectedUpdatedAt: first.updatedAt,
  });
});
test("B3 live announcement queries only requested clubs on current scoreboard and does not write history", async (t) => {
  const { a, b, guest, base, reports, trace, state } = await setup(t);
  const path = base + "/salt/alliances";
  const body = { clubIds: ["20", "10"] };
  await guest.call(path, 401, body);
  await b.call(path, 404, body);
  assert.equal(
    (
      await a.app.inject({
        method: "POST",
        url: "/api/v1" + path,
        cookies: a.cookies,
        payload: body,
      })
    ).statusCode,
    403,
  );
  for (const clubIds of [
    [],
    ["10", "10"],
    ["01"],
    ["1", "2", "3", "4", "5", "6"],
  ])
    await a.call(path, 400, { clubIds });
  assert.equal(trace.length, 0);
  await a.call(path, 409, { clubIds: ["10", "99"] });
  state.duplicate = true;
  await a.call(path, 409, { clubIds: ["10"] });
  assert.ok(!trace.includes("legion_getinfobyid"));
  state.duplicate = false;
  const result = c.SaltAlliancesSchema.parse(await a.call(path, 200, body));
  assert.deepEqual(
    result.items.map((x) => [x.clubId, x.alliance.status]),
    [
      ["20", "ambiguous"],
      ["10", "inferred"],
    ],
  );
  assert.equal(trace.filter((x) => x === "legion_getinfobyid").length, 2);
  state.wrongClub = true;
  const fallback = c.SaltAlliancesSchema.parse(
    await a.call(path, 200, { clubIds: ["10"] }),
  );
  assert.equal(fallback.items[0]?.announcement, null);
  assert.equal(fallback.items[0]?.alliance.status, "unknown");
  assert.deepEqual(await a.call(reports, 200, undefined, "GET"), { items: [] });
});
