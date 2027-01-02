import assert from "node:assert/strict";
import test from "node:test";
import * as c from "@xyzw/contracts";
import { commands, parseSalt, parseSaltOpponent } from "@xyzw/protocol";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { account, fixture, key, env } from "../../test/client.js";
import type { Send } from "../../core/gameCommand.js";
import { dream, jar, points, greatRoute } from "./helpers.js";
import { recruitWeek } from "./recruitWeek.js";

test("battlefield map summarises clubs, ignores private fields and closes the channel", async (t) => {
  let entered = false;
  const trace: string[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect(_id, _value, target) {
      entered = target?.battlefieldId === "field";
    },
    async disconnect() {
      entered = false;
    },
    async sendCommand(_, req) {
      const { command } = req;
      trace.push(command);
      if (command === "legion_getbattlefield")
        return {
          command,
          ok: true,
          data: { info: { sid: 1, battlefieldId: "field" } },
        };
      if (command === "legion_getinfo") {
        assert.equal(entered, false);
        return { command, ok: true, data: { legion: { id: 7, name: "A" } } };
      }
      assert.ok(entered);
      if (command === "war_enterbattlefield")
        return { ok: true, command, data: {} };
      assert.equal(command, "war_getbattlefieldinfo");
      return {
        command,
        ok: true,
        data: {
          battlefield: {
            buildingData: {
              a: { id: "1_2", type: 1, point: 5, belongsLegionId: 7 },
              b: { id: "3_4", type: 2, point: 3, belongsLegionId: -1 },
            },
            legions: { 7: { id: 7, name: "A", killCnt: 2, blessingScore: 10 } },
            roles: {
              a: { legionID: 7, revive: 2, isOnline: true, name: "field-only" },
            },
          },
        },
      };
    },
  };
  for (const enabled of [false, true]) {
    const a = await fixture(t, undefined, {
      adapter,
      env: {
        ...env(),
        GAME_WS_ALLOWED_HOSTS: enabled
          ? "xxz-xyzw-new.hortorgames.com"
          : undefined,
      },
    })();
    await a.call("register", 200, account());
    const { id } = c.RoleSummarySchema.parse(
      await a.call("/roles", 200, { name: "A", server: "1", rawToken: key() }),
    );
    const data = await a.call(
      "/game/roles/" + id + "/actions",
      enabled ? 200 : 503,
      { actionId: "salt.map" },
    );
    assert.equal(entered, false);
    if (enabled) {
      assert.deepEqual(trace.slice(-4), [
        "legion_getbattlefield",
        "legion_getinfo",
        "war_enterbattlefield",
        "war_getbattlefieldinfo",
      ]);
      const { saltMap } = c.ActionResponseSchema.parse(data);
      assert.equal(saltMap?.clubs[0]?.score, 15);
      assert.equal(saltMap?.clubs[0]?.online, 1);
      assert.equal(saltMap?.buildings[1]?.clubId, null);
      assert.ok(!JSON.stringify(data).includes("field-only"));
    }
  }
});

test("recruitment claims match active event and round budget, voyage uses Shanghai month", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-14T11:30:00+08:00"),
  });
  let claimed = 0;
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "activity_get":
        return {
          activity: {
            activity: [
              {
                id: 42,
                type: 1,
                openTime: Date.now() - 10000,
                endTime: Date.now() + 10000,
                data: { rounds: 4, rewards: [{ num: 400 }] },
              },
            ],
            myTotalInfo: { 42: { rounds: 2, num: 50 } },
          },
        };
      case "role_getroleinfo":
        return {
          role: {
            statistics: { "week:act:cr:cnt:1": claimed },
            statisticsTime: { "week:act:cr:cnt:1": Date.now() / 1000 },
          },
        };
      case "activity_claimweekactreward":
        claimed++;
        return {};
      case "saltroad_getwartype":
        assert.equal(payload?.date, "2026/12/05");
        return { warType: 24 };
      case "saltroad_getsaltroadwartotalrank":
        assert.deepEqual(payload, {
          startRank: 1,
          endRank: 80,
          date: "261227",
        });
        return { legionList: [{ id: 1, name: "A", rank: 1, score: 20 }] };
      default:
        throw new Error(command);
    }
  };
  const claim = {
    actionId: "recruit.claim" as const,
    activityId: 42,
    selectRewardsMap: { "0": 1 },
  };
  assert.equal((await recruitWeek(send)).recruitWeek?.unclaimedRounds, 1);
  await assert.rejects(recruitWeek(send, { ...claim, activityId: 43 }));
  assert.equal(
    (await recruitWeek(send, claim)).recruitWeek?.unclaimedRounds,
    0,
  );
  await assert.rejects(recruitWeek(send, claim));
  assert.equal(claimed, 1);
  assert.equal((await greatRoute(send)).greatRoute.items[0]?.score, 20);
});

test("role helpers check payloads, read progress, filter arena and project only public fields", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-21T12:00:00+08:00"),
  });
  const now = Math.floor(Date.now() / 1000);
  const role = {
    gold: 10,
    diamond: 0,
    items: { 1007: 3 },
    tower: { id: 5, energy: 1 },
    hangUp: { lastTime: now - 200, hangUpTime: 600 },
    bottleHelpers: { helperStopTime: now + 100 },
    boxPoint: 1010,
    dungeon: {
      id: 6,
      currMerchantId: 0,
      battleTeam: { 0: { heroId: 101, hp: 2 } },
    },
  };
  const fights: number[] = [];
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "role_getroleinfo":
        return { role };
      case "system_mysharecallback":
        assert.equal(payload?.type, 2);
        role.hangUp.hangUpTime = Math.min(role.hangUp.hangUpTime + 60, 720);
        return {};
      case "system_claimhangupreward":
        role.hangUp.lastTime = now;
        return {};
      case "bottlehelper_stop":
        role.bottleHelpers.helperStopTime = 0;
        return {};
      case "bottlehelper_start":
        role.bottleHelpers.helperStopTime = now + 3600;
        return {};
      case "item_batchclaimboxpointreward":
        role.boxPoint = 10;
        return {};
      case "activity_get":
        return {
          activity: {
            commonActivityInfo: {
              123: { task: { 1: 50, 5: 16000 } },
              456: { task: { 1: 20 } },
            },
          },
        };
      case "fight_starttower":
        role.tower.id++;
        role.tower.energy--;
        return { isWin: true };
      case "bosstower_getinfo":
        return { bossTower: { towerId: 2 } };
      case "bosstower_startboss":
        return { battleData: { result: { isWin: false } } };
      case "fight_startdungeon":
        role.dungeon.id++;
        return { isWin: true };
      case "legion_getbattlefieldid":
        return { battleFieldId: "test" };
      case "legion_getlegionwarscore":
        return {
          list: [
            { name: "B", score: 5 },
            { name: "A", score: 8, extra: 1 },
          ],
        };
      case "fight_startlevel":
        return { version: 4 };
      case "arena_startarea":
        return { areaArena: { phase: 1 } };
      case "arena_getareatarget":
        return {
          list: [
            { roleId: 1 },
            { roleId: 2, lineupType: "A" },
            { roleId: 3, lineupType: "B" },
            { roleId: 4, lineupType: "B" },
          ],
        };
      case "role_gettargetteam":
        return {
          teamInfo: {
            team: { 0: { heroId: payload?.targetId === 3 ? 101 : 102 } },
          },
        };
      case "fight_startareaarena":
        assert.equal(payload?.battleVersion, 4);
        role.items[1007]--;
        fights.push(Number(payload?.targetId));
        return { battleId: fights.length };
      default:
        throw new Error("Unexpected command");
    }
  };
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {},
    async sendCommand(_, req) {
      const command = req.command as keyof typeof commands;
      return { ok: true, command, data: await send(command, req.payload) };
    },
  };
  const a = await fixture(t, undefined, { adapter })();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "Role", server: "1", rawToken: key() }),
  );
  const path = "/game/roles/" + id + "/actions";
  const invoke = async (actionId: string, data: object = {}) =>
    c.ActionResponseSchema.parse(
      await a.call(path, 200, { actionId, ...data }),
    );
  assert.equal((await invoke("hangup.status")).hangup?.hangUpTime, 600);
  assert.equal((await invoke("hangup.extend")).count, 2);
  assert.equal((await invoke("hangup.claim")).hangup?.lastTime, now);
  assert.equal((await invoke("jar.reset")).jar?.helperStopTime, now + 3600);
  assert.equal((await invoke("chest.claim")).boxPoint, 10);
  assert.deepEqual((await invoke("consumption")).consumption, [
    {
      activityId: "123",
      recruit: 50,
      chest: null,
      catch: null,
      jar: null,
      gold: 16000,
    },
  ]);
  assert.equal((await invoke("tower.challenge")).level, 6);
  assert.equal((await invoke("boss.challenge")).isWin, false);
  assert.equal((await invoke("dream.challenge", { heroId: 101 })).level, 7);
  assert.deepEqual((await invoke("salt.live")).standings, [
    { name: "A", score: 8 },
    { name: "B", score: 5 },
  ]);
  const avoid = { roleIds: [4], lineupTypes: ["A"], heroIds: [101] };
  assert.equal(
    (await invoke("arena", { count: 2, avoid })).arenaStopped,
    "no_eligible_target",
  );
  assert.deepEqual(fights, []);
  assert.equal(
    (await invoke("arena", { count: 1, avoid: { ...avoid, roleIds: [1] } }))
      .count,
    1,
  );
  assert.deepEqual(fights, [4]);
});
test("incomplete salt rosters cannot designate an enemy", () => {
  const own = parseSalt({
    roleDetailsList: [
      { roleId: 1, winCnt: 0 },
      { roleId: 2, winCnt: 0 },
    ],
  });
  const member = (roleId: number) => ({ roleInfo: { roleId }, killCnt: 1 });
  for (const recordsMap of [
    { 10: [member(1)], 11: [member(2)] },
    { 10: [member(1), member(2)], 11: [member(3)], 12: [member(4)] },
  ]) {
    assert.equal(parseSaltOpponent({ recordsMap }, own), null);
  }
});
test("helper writes stop on missing evidence and dream stops at the merchant", async () => {
  const state = {
    id: 1,
    currMerchantId: 0,
    activeHeroId: 101,
    battleTeam: { 0: { heroId: 101, hp: 20 } },
  };
  const send: Send = async (command) => {
    if (command === "role_getroleinfo")
      return {
        role: {
          dungeon: state,
          boxPoint: 100,
          bottleHelpers: { helperStopTime: 0 },
        },
      };
    if (command === "fight_startdungeon") {
      state.id++;
      state.currMerchantId = 1;
      return { isWin: true };
    }
    return {};
  };
  await assert.rejects(points(send, true), /unconfirmed/);
  await assert.rejects(jar(send, true), /unconfirmed/);
  assert.equal((await dream(send, undefined, () => true)).count, 1);
  await assert.rejects(dream(send, 101));
  assert.equal(
    c.RoleActionSchema.safeParse({
      actionId: "arena",
      count: 2,
      avoid: { heroIds: [] },
    }).success,
    false,
  );
});
