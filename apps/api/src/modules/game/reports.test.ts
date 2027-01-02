import test from "node:test";
import assert from "node:assert/strict";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { commands, type CommandName } from "@xyzw/protocol";
import * as c from "@xyzw/contracts";
import { fixture, account, key } from "../../test/client.js";
import { recentDay } from "../../core/gameCalendar.js";

test("Shanghai weekend boundaries use civil dates", () => {
  const t = Date.parse("2026-12-12T16:00:00Z");
  assert.equal(recentDay(6, t), "2026-12-12");
  assert.equal(recentDay(0, t - 1), "2026-12-06");
  assert.equal(recentDay(0, t), "2026-12-13");
});

test("raw game reports, refresh, filtering and owner-isolated details", async (t) => {
  let kills = 3,
    connections = 0;
  const calls: string[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {
      connections++;
    },
    async sendCommand(_, request) {
      const { command, payload } = request;
      calls.push(command);
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: unknown;
      switch (command) {
        case "legionwar_getdetails":
          assert.equal(payload?.date, "2025/01/04");
          data = {
            roleDetailsList: [
              {
                name: "One",
                roleId: 1,
                winCnt: kills,
                loseCnt: 1,
                buildingCnt: 5,
                privateField: "unused",
              },
            ],
          };
          break;
        case "legion_getbattlefieldid":
          assert.equal(payload?.date, "2025/01/04");
          data = { battleFieldId: "field-1" };
          break;
        case "legionwar_getkillrecord":
          assert.equal(payload?.bfId, "field-1");
          data = {
            recordsMap: {
              20: [{ roleInfo: { roleId: 1 }, killCnt: kills }],
              10: [
                {
                  roleInfo: { roleId: 2, name: "Enemy" },
                  killCnt: 3,
                  dieCnt: 2,
                  mCKCnt: 1,
                  usedRI: 1,
                },
              ],
            },
          };
          break;
        case "legion_getpayloadtask":
          data = { firstLegionId: 10 };
          break;
        case "legion_getpayloadrecord":
          data = { enemyLegionMap: { "250105": { id: 20, name: "Team" } } };
          break;
        case "legion_getpayloadkillrecord":
          assert.equal(payload?.date, "250105");
          data = {
            recordsMap: {
              10: [{ name: "One", killCnt: 1, reviveCnt: 2 }],
              20: [{ name: "Two", killCnt: 2 }],
            },
          };
          break;
        case "club_getinfo":
          data = {
            club: {
              members: [{ roleId: 12 }],
              oppoMap: {
                1: {
                  defenders: [{ roleId: 13, name: "Opponent", mirror: true }],
                },
              },
            },
          };
          break;
        case "club_getdefenserecord":
          assert.equal(payload?.targetIsMirror, payload?.targetId === 13);
          data = {
            records: [{ created: 1736013600, isWin: false, name: "A" }],
          };
          break;
        case "arena_getbattlerecord":
          data = {
            list: [{ created: 1736013600, isWin: true, oppositeName: "Arena" }],
          };
          break;
        case "fight_startlevel":
          data = { battleVersion: 44 };
          break;
        case "role_getroleinfo":
          data = { role: { roleId: 1 } };
          break;
        case "fight_startpvp":
          assert.equal(payload?.battleVersion, 44);
          data = {
            battleData: {
              result: { round: 3, isWin: true, accept: { name: "Two" } },
            },
          };
          break;
        case "evotower_getinfo":
          data = { evoTower: { towerId: 42 } };
          break;
        case "role_gettargetteam":
          data = {
            roleBattleTeam: {
              battleTeam: {
                3: { heroId: 2, level: 10, privateField: "unused" },
              },
            },
          };
          break;
        default:
          throw new Error("Unexpected command");
      }
      return { ok: true, command, data };
    },
  };
  const client = fixture(t, undefined, { adapter }),
    a = await client(),
    b = await client();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Player2",
    email: "two@example.org",
  });
  const id = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "One", server: "1", rawToken: key() }),
  ).id;
  const path = "/game/roles/" + id + "/actions",
    reports = "/game/battle-reports";
  const invoke = async (body: object) =>
    c.ActionResponseSchema.parse(await a.call(path, 200, body));
  const salt = { actionId: "salt", date: "2025-01-04" };
  await b.call(path, 404, salt);
  await a.call(path, 400, { ...salt, date: "2999-01-01" });
  assert.equal(connections, 0);
  const first = await invoke(salt);
  kills = 9;
  assert.equal((await invoke(salt)).reportId, first.reportId);
  kills = -1;
  await a.call(path, 502, salt);
  const summary = c.ReportsSchema.parse(
    await a.call(reports + "?mode=club_war", 200, undefined, "GET"),
  ).items;
  assert.equal(summary.length, 1);
  assert.ok(!JSON.stringify(summary).includes("members"));
  const detail = reports + "/" + first.reportId;
  await b.call(detail, 404, undefined, "GET");
  const row = c.WarReportSchema.parse(
    await a.call(detail, 200, undefined, "GET"),
  );
  assert.equal(row.own.members[0]?.kills, 9);
  assert.equal(row.opponent?.id, "10");
  assert.equal(row.opponent?.members[0]?.name, "Enemy");
  assert.equal(row.opponent?.kills, 3);
  assert.ok(!JSON.stringify(row).includes("unused"));
  const monthly = reports + "/monthly?roleId=" + id + "&mode=club_war&month=";
  await b.call(monthly + "2025-01", 404, undefined, "GET");
  await a.call(monthly + "2025-13", 400, undefined, "GET");
  const summaryMonth = c.MonthlyReportsSchema.parse(
    await a.call(monthly + "2025-01", 200, undefined, "GET"),
  );
  assert.equal(summaryMonth.matchCount, 1);
  assert.equal(summaryMonth.memberRankings[0]?.kills, 9);
  assert.equal(
    c.MonthlyReportsSchema.parse(
      await a.call(monthly + "2024-12", 200, undefined, "GET"),
    ).matchCount,
    0,
  );
  const peach = await invoke({ actionId: "peach", date: "2025-01-05" });
  assert.equal(
    c.WarReportSchema.parse(
      await a.call(reports + "/" + peach.reportId, 200, undefined, "GET"),
    ).opponent?.kills,
    2,
  );
  assert.equal(
    (await invoke({ actionId: "peach", date: "2025-01-12" })).count,
    0,
  );
  assert.equal(
    calls.filter((c) => c === "legion_getpayloadkillrecord").length,
    1,
  );
  assert.equal((await invoke({ actionId: "camp" })).count, 2);
  assert.equal((await invoke({ actionId: "arena.records" })).count, 1);
  assert.equal((await invoke({ actionId: "duel", targetId: 13 })).count, 1);
  assert.deepEqual((await invoke({ actionId: "tower" })).tower, {
    towerId: 42,
    chapter: 5,
    floor: 3,
    energy: null,
    privilegeLevel: null,
    dailyTasks: [3, 6, 10].map((target, i) => ({
      taskId: i + 1, target, progress: 0, claimed: false,
    })),
  });
  assert.deepEqual(
    (await invoke({ actionId: "opponent", targetId: 13 })).heroes,
    [{ slot: 4, heroId: 2, level: 10 }],
  );
  assert.deepEqual(await b.call(reports, 200, undefined, "GET"), { items: [] });
  await a.call(path, 429, salt);
  assert.equal(
    c.ReportsSchema.parse(
      await a.call(reports + "?roleId=" + id, 200, undefined, "GET"),
    ).items.length,
    6,
  );
});

test("apex exposes only distinct team counts per round", async (t) => {
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async sendCommand(_, request) {
      assert.equal(request.command, "apex_getroleinfo");
      return {
        ok: true,
        command: request.command,
        data: { apexRoleInfo: { guessMap: { 4: ["a", "a", "b"] } } },
      };
    },
  };
  const client = await fixture(t, undefined, { adapter })();
  await client.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await client.call("/roles", 200, {
      name: "One",
      server: "1",
      rawToken: key(),
    }),
  );
  const result = c.ActionResponseSchema.parse(
    await client.call("/game/roles/" + id + "/actions", 200, {
      actionId: "apex",
    }),
  );
  assert.deepEqual(result.apex, { rounds: [{ scheduleId: 4, picks: 2 }] });
});

test("peach sync resolves own club via legion_getinfo when firstLegionId is negative and handles empty recordsMap cleanly", async (t) => {
  let firstLegionId: number | null = -2;
  let recordReply: Record<string, unknown> = {
    enemyLegionMap: { "261220": { id: 20, name: "客队" } },
    result: { "261220": true },
  };
  let killReply: Record<string, unknown> = {
    recordsMap: {
      10: [{ roleInfo: { roleId: 7, name: "甲" }, killCnt: 3, reviveCnt: 1 }],
      20: [{ roleInfo: { roleId: 9, name: "乙" } }],
    },
  };
  const calls: string[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async sendCommand(_, request) {
      calls.push(request.command);
      switch (request.command) {
        case "legion_getpayloadtask":
          return { ok: true, command: request.command, data: { firstLegionId } };
        case "legion_getpayloadrecord":
          return { ok: true, command: request.command, data: recordReply };
        case "legion_getinfo":
          return {
            ok: true,
            command: request.command,
            data: { info: { id: 10, name: "主队", members: {} } },
          };
        case "legion_getpayloadkillrecord":
          return { ok: true, command: request.command, data: killReply };
        default:
          throw new Error("Unexpected command: " + request.command);
      }
    },
  };
  const client = await fixture(t, undefined, { adapter })();
  await client.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await client.call("/roles", 200, { name: "P", server: "1", rawToken: key() }),
  );
  const path = "/game/roles/" + id + "/actions";
  const synced = c.ActionResponseSchema.parse(
    await client.call(path, 200, { actionId: "peach", date: "2026-12-20" }),
  );
  assert.equal(synced.count, 1);
  const detail = c.WarReportSchema.parse(
    await client.call("/game/battle-reports/" + synced.reportId, 200, undefined, "GET"),
  );
  assert.equal(detail.own.id, "10");
  assert.equal(detail.own.name, "主队");
  assert.equal(detail.opponent?.id, "20");
  assert.equal(detail.opponent?.kills, 0);
  assert.equal(calls.filter((cmd) => cmd === "legion_getinfo").length, 1);

  // Empty recordsMap returns 0 cleanly without 502
  killReply = { recordsMap: {} };
  const emptyKills = c.ActionResponseSchema.parse(
    await client.call(path, 200, { actionId: "peach", date: "2026-12-20" }),
  );
  assert.equal(emptyKills.count, 0);

  // Missing enemyLegionMap + negative firstLegionId returns 0 cleanly without legion_getinfo
  calls.length = 0;
  firstLegionId = -2;
  recordReply = {};
  const noMatch = c.ActionResponseSchema.parse(
    await client.call(path, 200, { actionId: "peach", date: "2026-12-27" }),
  );
  assert.equal(noMatch.count, 0);
  assert.equal(calls.includes("legion_getinfo"), false);
});
