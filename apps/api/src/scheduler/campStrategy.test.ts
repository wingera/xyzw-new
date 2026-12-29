import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { defaultCampStrategy, RoleSettingValuesSchema } from "@xyzw/contracts";
import { commands } from "@xyzw/protocol";
import type { Send } from "../modules/game/actions.js";
import { runCamp } from "./camp.js";

function setup(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T12:00:00+08:00"),
  });
  const stored = {
    roleId: randomUUID(),
    strategy: { ...defaultCampStrategy(), enabled: true },
    updatedAt: new Date().toISOString(),
  };
  const settings = RoleSettingValuesSchema.parse({
    "club.campAutoChallenge": true,
  });
  const defender = (roleId: number) => ({
    roleId,
    challengeCnt: 1,
    failCnt: 0,
  });
  const state = {
    used: 6,
    advance: 1,
    nodeAdvance: 1,
    failAdvance: 0,
    first: defender(101),
    phase: "261214",
    teamId: 102,
    onTeam: () => {},
    onRead: () => {},
    onAttack: () => {},
  };
  const calls: string[] = [],
    attacks: number[] = [],
    messages: string[] = [];
  const nodeProgress = new Map<number, { challenges: number; failures: number }>();
  const withProgress = (node: number, entry: ReturnType<typeof defender>) => {
    const progress = nodeProgress.get(node);
    return {
      ...entry,
      challengeCnt: entry.challengeCnt + (progress?.challenges ?? 0),
      failCnt: entry.failCnt + (progress?.failures ?? 0),
    };
  };
  const send: Send = async (command, payload) => {
    calls.push(command);
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "club_getinfo":
        state.onRead();
        return {
          siege: { attackMap: { 261215: { attackCnt: state.used } } },
          club: {
            dan: 4,
            phase: state.phase,
            oppoMap: {
              1: { defenders: { 1: defender(999) } },
              2: {
                defenders: {
                  1: withProgress(1, state.first),
                  2: withProgress(2, defender(102)),
                  3: withProgress(3, defender(103)),
                  4: withProgress(4, defender(104)),
                },
              },
            },
          },
        };
      case "club_gettargetteam":
        state.onTeam();
        return {
          targetId: payload?.targetId,
          team: { heroes: [state.teamId] },
        };
      case "presetteam_getinfo":
        return {
          presetTeamInfo: {
            useTeamId: 1,
            presetTeamInfo: { 1: { teamInfo: { 0: 108 } } },
          },
        };
      case "role_getroleinfo":
        return { role: { lordWeaponId: 3 } };
      case "club_attack": {
        attacks.push(Number(payload?.targetId));
        assert.equal(payload?.useItem, false);
        state.used += state.advance;
        const node = Number(payload?.nodeId);
        const previous = nodeProgress.get(node);
        nodeProgress.set(node, {
          challenges: (previous?.challenges ?? 0) + state.nodeAdvance,
          failures: (previous?.failures ?? 0) + state.failAdvance,
        });
        state.onAttack();
        return {};
      }
      default:
        throw Error("unexpected command");
    }
  };
  const run = () =>
    runCamp(
      send,
      () => settings,
      () => structuredClone(stored),
      (m) => messages.push(m),
    );
  return { run, stored, settings, state, calls, attacks, messages };
}

test("default and custom strategies use only today and at most three unique candidates", async (t) => {
  const s = setup(t);
  await s.run();
  assert.deepEqual(s.attacks, [101, 102, 103]);
  s.state.used = 9;
  s.stored.strategy.enabled = false;
  await s.run();
  assert.deepEqual(s.attacks, [101, 102, 103, 101]);
});
test("B1 never falls back after empty filters, insufficient attempts or disabled automation", async (t) => {
  const s = setup(t);
  s.stored.strategy.lanes = ["bottom"];
  await s.run();
  s.stored.strategy.lanes = ["top"];
  s.stored.strategy.reserveCount = 4;
  await s.run();
  s.stored.strategy.reserveCount = 0;
  s.settings["club.campAutoChallenge"] = false;
  await s.run();
  assert.deepEqual(s.calls, ["club_getinfo", "club_getinfo", "club_getinfo"]);
  assert.ok(s.messages.some((m) => m.includes("没有符合条件的目标")));
});
test("B1 rechecks target, counters, settings version, lineup and reserve before each attempt", async (t) => {
  const s = setup(t);
  const { state, settings, stored } = s;
  for (const change of [
    () => {
      state.first.roleId = 111;
    },
    () => {
      state.first.challengeCnt++;
    },
    () => {
      state.used = 9;
    },
    () => {
      settings["club.campAutoChallenge"] = false;
    },
    () => {
      settings["club.campFormation"] = "2";
    },
    () => {
      stored.updatedAt = new Date(Date.now() + 1).toISOString();
    },
  ]) {
    state.first = { roleId: 101, challengeCnt: 1, failCnt: 0 };
    state.used = 6;
    settings["club.campAutoChallenge"] = true;
    settings["club.campFormation"] = "1";
    stored.strategy.reserveCount = 1;
    state.onTeam = change;
    await s.run();
    assert.deepEqual(s.attacks, []);
  }
  let count = 0;
  stored.strategy.targetLineups = [[102]];
  state.onTeam = () => {
    if (++count === 5) state.teamId = 107;
  };
  await s.run();
  assert.deepEqual(s.attacks, []);
  assert.equal(count, 5);
});
test("B1 stale result or an ambiguous progress change stops before a second attempt", async (t) => {
  const s = setup(t);
  s.state.advance = 0;
  await assert.rejects(s.run(), /Unconfirmed/);
  assert.deepEqual(s.attacks, [101]);
  s.state.advance = 2;
  await assert.rejects(s.run(), /Unconfirmed/);
  assert.deepEqual(s.attacks, [101, 101]);
  s.state.onTeam = () => t.mock.timers.tick(10 * 3600000);
  await s.run();
  assert.deepEqual(s.attacks, [101, 101]);
});
test("B1 plan never substitutes a new target after the first confirmed attempt", async (t) => {
  const s = setup(t);
  s.state.onAttack = () => {
    s.stored.updatedAt = new Date(Date.now() + 1).toISOString();
  };
  await s.run();
  assert.deepEqual(s.attacks, [101]);
  assert.equal(s.state.used, 7);
});
test("camp stops when the week or selected target cannot be read back", async (t) => {
  for (const [nodeAdvance, failAdvance] of [[0, 0], [2, 0], [1, 2]]) {
    await t.test(`node/failure counters ${nodeAdvance}/${failAdvance}`, async (child) => {
      const { run, state, attacks } = setup(child);
      Object.assign(state, { nodeAdvance, failAdvance });
      await assert.rejects(run(), /Unconfirmed camp progress/);
      assert.deepEqual(attacks, [101]);
    });
  }
  await t.test("node identity changes", async (child) => {
    const current = setup(child);
    current.state.onAttack = () => {
      current.state.first.roleId = 150;
    };
    await assert.rejects(current.run(), /Unconfirmed camp progress/);
    assert.deepEqual(current.attacks, [101]);
  });
  await t.test("the read explicitly belongs to the previous week", async (child) => {
    const stale = setup(child);
    stale.state.phase = "261207";
    await stale.run();
    assert.deepEqual(stale.attacks, []);
    assert.ok(stale.messages.some((message) => message.includes("资料已过期")));
  });
});
test("camp logs the selected node and result once personal and node counters agree", async (t) => {
  const { run, state, attacks, messages } = setup(t);
  state.used = 8;
  state.onAttack = () => {
    state.failAdvance = 1;
  };
  await run();
  assert.deepEqual(attacks, [101, 102]);
  assert.deepEqual(messages, [
    "营地节点 1 目标 101 已确认胜利",
    "营地节点 2 目标 102 已确认失败",
  ]);
});

function firstMatch(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-29T10:00:02+08:00"),
  });
  const settings = RoleSettingValuesSchema.parse({
    "club.campAutoChallenge": true,
    "club.campFormation": "1",
  });
  const state = {
    used: 0,
    reads: 0,
    report: {} as unknown,
    owner: 7001,
    presetOwner: 7001,
    locked: undefined as boolean | undefined,
    change: () => {},
    advance: true,
    phase: "261228",
    legionId: 401,
    buy: 0,
  };
  const calls: string[] = [],
    messages: string[] = [];
  const send: Send = async (command, payload) => {
    calls.push(command);
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "club_getinfo":
        if (++state.reads === 2) state.change();
        return {
          club: {
            phase: state.phase,
            dan: 4,
            legionId: state.legionId,
            members: { 1: { roleId: 7001 } },
            oppoMap: {
              2: {
                defenders: {
                  1: { roleId: 8001, challengeCnt: state.used, failCnt: 0 },
                  2: { roleId: 8002, challengeCnt: 0, failCnt: 0 },
                },
              },
            },
          },
          siege: {
            roleId: 7001,
            taskResetTime: Date.now() / 1000 - 1,
            signUpMap: { 261228: state.legionId },
            attackMap: {
              261224: { attackCnt: 2, aSuccessCnt: 1, buyCnt: 0 },
              ...(state.used
                ? {
                    261229: {
                      attackCnt: state.used,
                      aSuccessCnt: state.used,
                      buyCnt: state.buy,
                    },
                  }
                : {}),
            },
          },
        };
      case "club_getattackrecord":
        return state.report;
      case "presetteam_getinfo":
        return {
          presetTeamInfo: {
            roleId: state.presetOwner,
            useTeamId: 2,
            presetTeamInfo: {
              1: { teamInfo: { 0: 101, 1: 103 }, locked: state.locked },
              2: { teamInfo: { 0: 102 } },
            },
          },
        };
      case "role_getroleinfo":
        return {
          role: { roleId: state.owner, legionId: 401, lordWeaponId: 4 },
        };
      case "club_gettargetteam":
        return { targetId: payload?.targetId, team: { heroes: [107] } };
      case "club_attack":
        assert.deepEqual(payload?.teamSetParams, {
          battleTeam: { 0: 101, 1: 103 },
          petUId: "",
          lordWeaponId: 4,
        });
        assert.equal(payload?.useDiamond, 0);
        assert.equal(payload?.useItem, false);
        if (state.advance) state.used++;
        return {};
      default:
        assert.fail(command);
    }
  };
  const record = {
    roleId: randomUUID(),
    updatedAt: new Date().toISOString(),
    strategy: { ...defaultCampStrategy(), enabled: true, reserveCount: 9 },
  };
  const run = () =>
    runCamp(
      send,
      () => settings,
      () => record,
      (line) => messages.push(line),
    );
  return { run, state, calls, messages };
}

test("camp opens a registered match only after checking personal history and the selected preset", async (t) => {
  const f = firstMatch(t);
  await f.run();
  assert.equal(f.calls.filter((c) => c === "club_attack").length, 1);
  assert.ok(f.calls.includes("club_getattackrecord"));
  assert.ok(!f.calls.includes("presetteam_saveteam"));
  assert.equal(f.state.reads, 3);
  assert.ok(f.messages.some((line) => line.includes("已确认胜利")));
});

test("a conflicting history, role, preset or late membership change blocks the first camp attack", async (t) => {
  const f = firstMatch(t);
  f.state.report = { records: [{ created: Date.now() / 1000 - 1, roleId: 8 }] };
  await f.run();
  f.state.report = { success: false, records: [] };
  await f.run();
  f.state.report = {};
  f.state.presetOwner = 999;
  await f.run();
  f.state.presetOwner = 7001;
  f.state.owner = 7002;
  await f.run();
  f.state.owner = 7001;
  f.state.locked = true;
  await f.run();
  f.state.locked = undefined;
  f.state.reads = 0;
  f.state.change = () => {
    f.state.legionId = 402;
  };
  await f.run();
  assert.ok(!f.calls.includes("club_attack"));
});

test("a missing first counter or a paid attempt in the readback stops the camp batch", async (t) => {
  for (const reason of ["missing", "paid"])
    await t.test(reason, async (child) => {
      const f = firstMatch(child);
      f.state.advance = reason !== "missing";
      f.state.buy = reason === "paid" ? 1 : 0;
      await assert.rejects(f.run(), /Unconfirmed camp progress/);
      assert.equal(f.calls.filter((c) => c === "club_attack").length, 1);
    });
});
