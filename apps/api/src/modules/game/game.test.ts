import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as next } from "node:timers/promises";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import * as c from "@xyzw/contracts";
import { fixture, account, key } from "../../test/client.js";

test("workbench samples, guarded lineups, actions and account isolation", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T12:00:00+08:00"),
  });
  let diamond = 11,
    team = 1,
    fish = 318,
    arena = 239,
    boxes = 30,
    boxOpened = 0,
    bookLastReward = 0,
    tickets = 42,
    opens = 0;
  const commands: string[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {
      opens++;
    },
    async sendCommand(_, request) {
      const { command, payload } = request;
      commands.push(command);
      let data: unknown = {};
      if (command === "apex_getroleinfo")
        data = { apexRoleInfo: { guessMap: { 1: ["a", "b"] } } };
      if (command === "arena_getbattlerecord") data = { list: [] };
      if (command === "club_getinfo")
        data = { club: { members: { 5: { roleId: 5, name: "One" } } } };
      if (command === "club_getdefenserecord") data = { records: [] };
      if (command === "item_openbox") {
        const n = Number(payload?.number);
        boxes -= n;
        boxOpened += n;
      }
      if (command === "hero_recruit" && payload?.recruitType === 1)
        tickets -= Number(payload.recruitNumber);
      if (command === "book_claimpointreward") bookLastReward++;
      if (command === "system_getdatabundlever")
        data = { dataBundleVer: "fixture" };
      if (command === "role_getroleinfo")
        data = {
          role: {
            diamond,
            book: { bookPoint: 20, bookLastReward },
            gold: 21,
            items: {
              2005: boxes,
              1001: { num: tickets },
              1007: 240 - arena,
              1011: 320 - fish,
            },
            dailyTask: {
              dailyTime: Math.floor(Date.now() / 1000),
              complete: boxOpened ? { 7: boxOpened } : {},
            },
          },
        };
      if (command === "presetteam_getinfo")
        data = {
          presetTeamInfo: {
            useTeamId: team,
            presetTeamInfo: { 2: { teamInfo: { 0: { heroId: 22 } } } },
          },
        };
      if (command === "presetteam_saveteam") team = Number(payload?.teamId);
      if (command === "activity_get")
        data = {
          activity: {
            myMonthInfo: { "2": { num: fish } },
            myArenaInfo: { num: arena },
          },
        };
      if (command === "arena_getareatarget")
        data = { targets: [{ roleId: 45 }] };
      if (command === "arena_startarea") data = { areaArena: { phase: 1 } };
      if (command === "fight_startareaarena") {
        assert.deepEqual(payload, { targetId: 45, battleVersion: 7 });
        data = { battleData: { id: ++arena } };
      }
      if (command === "artifact_lottery")
        fish += Number(payload?.lotteryNumber);
      if (command === "fight_startlevel") data = { version: 7 };
      if (command === "fight_calcleveltime")
        data = { currLevel: 8, battleTime: 10 };
      if (command === "legionwar_getdetails")
        data = {
          records: [
            {
              opponentName: "T",
              opponentServer: "S",
              result: "win",
              rounds: 3,
              powerSelf: "5",
              powerOpponent: "4",
              foughtAt: new Date().toISOString(),
            },
          ],
        };
      return { ok: true, command, data };
    },
  };
  const client = fixture(t, undefined, {
    adapter,
    dailyConfigTransport: async () => ({
      status: 200,
      headers: {},
      body: Buffer.from(
        JSON.stringify({
          COMMIT_ID: "fixture",
          BookStageConf: { 1: { id: 1, start: 0, stage: 20 } },
        }),
      ),
    }),
  }),
    a = await client(),
    b = await client();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const id = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "One", server: "1", rawToken: key() }),
  ).id;
  const path = "/game/roles/" + id,
    actions = path + "/actions",
    lineups = path + "/lineups";
  const read = async () =>
    c.ResourcesSchema.parse(
      await a.call(path + "/resources/refresh", 200, {}),
    );
  await b.call(path + "/resources", 404, undefined, "GET");
  await (await client()).call(lineups, 401, undefined, "GET");
  assert.equal(opens, 0);
  assert.equal(
    (await read()).items.find((v) => v.key === "fish-pearl")?.value,
    null,
  );
  assert.equal(
    (await read()).items.find((v) => v.key === "recruit-token")?.value,
    42,
  );
  diamond = 8;
  assert.equal(
    (await read()).items.find((v) => v.key === "diamond")?.delta,
    -3,
  );
  assert.equal(
    c.ResourceLogsSchema.parse(
      await a.call(path + "/resource-logs", 200, undefined, "GET"),
    ).items.length,
    1,
  );
  const snapshot = c.CloudLineupSchema.parse(
    await a.call(lineups, 200, { name: "test", scenario: "推图", teamId: 2 }),
  );
  const one = lineups + "/" + snapshot.id;
  const renamed = c.CloudLineupSchema.parse(
    await a.call(one, 200, { name: "changed" }, "PATCH"),
  );
  const preview = c.LineupPreviewSchema.parse(
    await a.call(one + "/preview", 200, { expectedUpdatedAt: renamed.updatedAt }),
  );
  const reviewed = {
    expected: preview.current,
    preview: {
      expectedUpdatedAt: preview.updatedAt,
      previewHash: preview.previewHash,
    },
  };
  await b.call(one + "/apply", 404, reviewed);
  await a.call(one + "/apply", 200, reviewed);
  assert.equal(team, 2);
  await a.call(one, 200, undefined, "DELETE");
  await a.call(one + "/apply", 404, reviewed);
  await a.call(path + "/h5/preset", 400, { enabled: ["bad"] }, "PUT");
  await a.call(path + "/h5/preset", 200, { enabled: ["e9"] }, "PUT");
  assert.deepEqual(await a.call(path + "/h5/preset", 200, undefined, "GET"), {
    enabled: ["e9"],
  });
  await a.call(actions, 400, { actionId: "recruit", count: 101 });
  await a.call(actions, 400, { actionId: "monthly", command: "item_openbox" });
  assert.equal(
    (
      await a.app.inject({
        method: "POST",
        url: "/api/v1" + actions,
        cookies: a.cookies,
        payload: { actionId: "monthly" },
      })
    ).statusCode,
    403,
  );
  const fill = c.ActionResponseSchema.parse(
    await a.call(actions, 200, {
      actionId: "monthly.fill",
      fish: 10,
      arena: 20,
    }),
  );
  assert.deepEqual(fill.completed, { fish: 2, arena: 1 });
  await a.call(actions, 200, { actionId: "salt" });
  const report = c.ReportsSchema.parse(
    await a.call("/game/battle-reports", 200, undefined, "GET"),
  ).items[0]!;
  await b.call("/game/battle-reports/" + report.id, 404, undefined, "GET");
  await a.call("/game/battle-reports/" + report.id, 200, undefined, "GET");
  const snapshotPath = path + "/push/status";
  const status = async () =>
    c.PushStatusSchema.parse(await a.call(snapshotPath, 200, undefined, "GET"));
  await b.call(snapshotPath, 404, undefined, "GET");
  assert.deepEqual(await status(), {
    running: false,
    level: null,
    run: null,
    logs: [],
  });
  const started = c.ActionResponseSchema.parse(
    await a.call(actions, 200, { actionId: "push.start" }),
  );
  await next();
  const countBefore = opens;
  const live = await status();
  assert.equal(live.run?.id, started.runId);
  assert.equal(live.level, 8);
  assert.ok(live.running);
  assert.ok(live.logs.at(-1)?.message.includes("第 8 关"));
  const level = c.ActionResponseSchema.parse(
    await a.call(actions, 200, { actionId: "level" }),
  );
  assert.equal(level.level, 8);
  assert.equal(opens, countBefore);
  await a.call(path + "/resources/refresh", 409, {});
  await a.call(actions, 200, { actionId: "push.stop" });
  const stopped = await status();
  assert.equal(stopped.running, false);
  assert.equal(stopped.run?.status, "cancelled");
  assert.equal(stopped.level, 8);
  assert.ok(commands.includes("fight_calcleveltime"));
  assert.ok(!commands.includes("fight_level"));
  await a.saveSettings(
    "/roles/" + id + "/settings",
    {
      values: {
        "daily.openBoxes3": true,
        "daily.recruitEnable": true,
        "club.sign": true,
        "other.claimMail": true,
        "other.claimCodex": true,
        "other.claimAchievements": true,
      },
    },
  );
  const runPath = "/tasks/" + id + "/run";
  const run = c.TaskRunSummarySchema.parse(
    await a.call(runPath, 200, {
      modules: [
        "daily-tasks",
        "battle-reports",
        "legion-war",
        "camp-challenge",
        "apex-challenge",
        "lineup-assistant",
      ],
    }),
  );
  await next();
  const logs = c.TaskLogListSchema.parse(
    await a.call("/tasks/runs/" + run.id + "/logs", 200, undefined, "GET"),
  );
  assert.ok(
    logs.items.some((l) => l.message.includes("已选队伍 2 支，涉及 1 个阶段")),
  );
  assert.ok(
    logs.items.some(
      (l) =>
        l.level === "warn" && l.message.includes("other.claimAchievements"),
    ),
  );
  for (const command of [
    "legion_signin",
    "mail_claimallattachment",
    "book_claimpointreward",
    "arena_getbattlerecord",
    "legionwar_getdetails",
    "club_getinfo",
    "club_getdefenserecord",
    "apex_getroleinfo",
    "presetteam_getinfo",
  ])
    assert.ok(commands.includes(command));
  await a.call(runPath, 200, { modules: ["daily-tasks"] });
  await next();
  for (const command of [
    "item_openbox",
    "hero_recruit",
    "book_claimpointreward",
  ])
    assert.equal(
      commands.filter((s) => s === command).length,
      command === "hero_recruit" ? 2 : 1,
    );
  await a.saveSettings(
    "/roles/" + id + "/settings",
    { pausedUntil: new Date(Date.now() + 60000).toISOString() },
  );
  await a.call(actions, 409, { actionId: "monthly" });
});
