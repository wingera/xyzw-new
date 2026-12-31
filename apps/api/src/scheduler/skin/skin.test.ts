import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { commands } from "@xyzw/protocol";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import type { Send } from "../../modules/game/actions.js";
import { automationFixture } from "../../test/automation.js";
import { daily } from "../daily.js";
import { GameFailure } from "../gameFailure.js";
import { runSkin, SkinFightUnconfirmed, type SkinReservation } from "../skin.js";
import { skinEvent } from "./event.js";
import type { Rules } from "../automation/definitions.js";

const actId = 2612251;
const stamp = (day: number, time = "10:00") =>
  Date.parse(`2026-12-${24 + day}T${time}:00+08:00`);
function config(activity = actId): Rules {
  const rows = (n: number, make: (i: number) => object) =>
    Object.fromEntries(Array.from({ length: n }, (_, index) => {
      const i = index + 1;
      return [i, { id: i, actId: activity, ...make(i) }];
    }));
  return {
    COMMIT_ID: "fixture",
    ConstantConf: { actMultiTowerDailyStartTime: 8, actMultiTowerDailyEndTime: 20 },
    ActFestivalConf: {
      [activity]: { id: activity, actType: 19, start: stamp(1, "12:00") / 1000,
        end: stamp(7, "23:59") / 1000 + 59, parameters: [60, 10, 1] },
    },
    ActMultiTowerScheduleConf: rows(7, (i) => ({
      actDay: [i, i], openTowerType: i < 7 ? [i] : [1, 2, 3, 4, 5, 6],
    })),
    ActMultiTowerShowConf: rows(6, (i) => ({ towerType: i, maxRewardLevel: 8 })),
  };
}

function stage(towerType: number, wins = 0, fighting = false) {
  return { towerType, fighting, pass: wins === 8, actTowerLv: wins + 1, winCnt: wins };
}
const roster = { 0: 101, 1: 102, 2: 109, 3: 113, 4: 223 };
function teamInfo(heroes: Record<string, number> = roster, weaponId = 3) {
  return {
    roleId: 123, weaponId,
    team: Object.fromEntries(Object.entries(heroes).map(([k, id]) => [k, { index: Number(k), id }])),
  };
}
function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: stamp(5, "19:36") });
  const settings = RoleSettingValuesSchema.parse({
    "event.skinEnable": true, "event.skinFormation": "2", "event.skinKeepTimes": "0",
  });
  const state = {
    actId, season: 41, todayUseTickCnt: 0, useTickCnt: 0,
    towerData: Object.fromEntries(Array.from({ length: 6 }, (_, i) => [i + 1, stage(i + 1)])),
    levelRewardMap: null as Record<string, boolean> | null,
  };
  const rules = config();
  const preset = {
    useTeamId: 1, roleId: 123, presetTeamInfo: {
      1: { teamInfo: { 0: 999 } },
      2: { teamInfo: { ...roster } as Record<string, number>,
        weapon: { weaponId: 3 }, locked: false as boolean | undefined },
    },
  };
  const model = {
    team: teamInfo({ 0: 301 }, 2), lose: false, deny: false,
    hooks: {} as Partial<Record<Parameters<Send>[0], (body: unknown) => unknown>>,
  };
  const calls: string[] = [], messages: string[] = [];
  const attempts = new Set<SkinReservation>();
  const send: Send = async (command, payload = {}) => {
    calls.push(command);
    commands[command].payload.parse(payload);
    let body: unknown;
    switch (command) {
      case "system_getdatabundlever": body = { dataBundleVer: "fixture" }; break;
      case "role_getroleinfo": body = { role: { roleId: 123, lordWeaponId: 7 } }; break;
      case "presetteam_getinfo": body = { presetTeamInfo: preset }; break;
      case "role_gettargetteam":
        assert.deepEqual(payload, { targetId: 123, teamType: 6, cCMonsterId: 0 });
        body = { teamInfo: model.team };
        break;
      case "team_setteam":
        assert.deepEqual(payload, { teamType: 6, cCMonsterId: 0, petUId: "", lordWeaponId: 3, battleTeam: roster });
        model.team = teamInfo();
        body = { roleTeam: { roleId: 123 } };
        break;
      case "towers_getinfo":
        assert.deepEqual(payload, { actId });
        body = { towerData: state };
        break;
      case "towers_start":
        assert.deepEqual(payload, { towerType: 5, actId });
        if (model.deny) throw new GameFailure("游戏服务拒绝请求（换皮闯关当前不可开启（错误码 7900021））", true);
        if (state.todayUseTickCnt++) state.useTickCnt++;
        state.towerData[5] = stage(5, 0, true);
        body = { towerData: state };
        break;
      case "towers_fight": {
        const type = Number(payload.towerType);
        assert.deepEqual(payload, { towerType: type, actId });
        const prev = state.towerData[type]!;
        assert.ok(prev.fighting);
        if (!model.lose) {
          const wins = prev.winCnt + 1;
          state.towerData[type] = stage(type, wins, wins < 8);
          (state.levelRewardMap ??= {})[type * 1000 + wins] = true;
        }
        body = {
          todayUseTickCnt: state.todayUseTickCnt, towerData: state.towerData[type],
          levelRewardMap: state.levelRewardMap,
          battleData: { result: { isWin: !model.lose, accept: { ext: { curHP: model.lose ? 10 : 0 } } } },
        };
        break;
      }
      default: assert.fail("unexpected command " + command);
    }
    const copy = structuredClone(body);
    const hook = model.hooks[command];
    return hook ? hook(copy) : copy;
  };
  const resume = (type = 5, wins = 2) => {
    state.todayUseTickCnt = 1;
    state.towerData[type] = stage(type, wins, true);
    state.levelRewardMap = Object.fromEntries(
      Array.from({ length: wins }, (_, i) => [type * 1000 + i + 1, true]),
    );
  };
  const run = () => runSkin(send, () => settings, (key) => {
    if (attempts.has(key)) return false;
    attempts.add(key);
    return true;
  }, async () => rules, (message) => messages.push(message));
  const writes = () => calls.filter((key) => ["team_setteam", "towers_start", "towers_fight"].includes(key));
  return { run, state, model, preset, calls, messages, attempts, settings, rules, resume, writes };
}

test("skin reads the festival, not a guessed suffix, with six daily towers and the final open day", () => {
  const rules = config(2612253);
  assert.equal(skinEvent(rules, stamp(1, "11:59")), undefined);
  assert.equal(skinEvent(rules, stamp(1, "12:00"))?.actId, 2612253);
  for (let day = 1; day <= 7; day++)
    assert.deepEqual(skinEvent(rules, stamp(day, "12:00"))?.targets,
      day < 7 ? [day] : [1, 2, 3, 4, 5, 6]);
  assert.equal(skinEvent(rules, stamp(7) + 86400000), undefined);
});

test("skin day five sets and re-reads only team 6, then confirms all eight distinct levels", async (t) => {
  const h = setup(t);
  await h.run();
  assert.deepEqual(h.writes(), ["team_setteam", "towers_start", ...Array(8).fill("towers_fight")]);
  const setupCommands = h.calls.slice(0, h.calls.indexOf("towers_start"));
  assert.equal(setupCommands.filter((x) => x === "role_gettargetteam").length, 2);
  assert.equal(h.state.todayUseTickCnt, 1);
  assert.equal(h.state.useTickCnt, 0);
  assert.equal(h.attempts.size, 9);
  assert.ok(h.state.levelRewardMap?.[5008]);
  assert.ok(h.messages.at(-1)?.includes("第 8 关已回读确认"));
  await h.run();
  assert.equal(h.writes().length, 10);
});

test("skin continues at level 3 without a ticket, another start or a formation change", async (t) => {
  const h = setup(t);
  h.resume();
  h.settings["event.skinKeepTimes"] = "10";
  h.state.useTickCnt = 60;
  h.attempts.add("event.skinEnable");
  await h.run();
  assert.deepEqual(h.writes(), Array(6).fill("towers_fight"));
  assert.ok(h.messages[0]?.includes("第 3 关续打"));
  assert.equal(h.calls.includes("presetteam_getinfo"), false);
  assert.equal(h.attempts.has("event.skinFight.5.1.3"), true);
});

test("skin skips reserved and exhausted attempts, bounds paid use and stops on a loss", async (t) => {
  const h = setup(t);
  const s = h.state, v = h.settings;
  s.useTickCnt = 60;
  await h.run();
  s.useTickCnt = 5;
  v["event.skinUseItems"] = true;
  v["event.skinKeepTimes"] = "10";
  await h.run();
  s.todayUseTickCnt = 1;
  await h.run();
  s.useTickCnt = 56;
  v["event.skinKeepTimes"] = "4";
  await h.run();
  s.useTickCnt = 55;
  v["event.skinUseItems"] = false;
  await h.run();
  s.todayUseTickCnt = 10;
  v["event.skinUseItems"] = true;
  v["event.skinKeepTimes"] = "1";
  await h.run();
  assert.equal(h.attempts.size, 0);
  assert.deepEqual(h.writes(), []);
  v["event.skinKeepTimes"] = "0";
  h.model.lose = true;
  await h.run();
  assert.deepEqual(h.writes(), ["team_setteam", "towers_start", "towers_fight"]);
  assert.equal(h.state.todayUseTickCnt, 11);
  assert.equal(h.state.useTickCnt, 56);
  assert.ok(h.messages.at(-1)?.includes("未胜"));
});

test("skin respects the daily window, isolates verified 7900021 refusal and never retries a start", async (t) => {
  const h = setup(t);
  for (const time of ["07:30", "20:00"]) {
    t.mock.timers.setTime(stamp(5, time));
    await h.run();
    assert.match(h.messages.at(-1)!, /不在每日开放时段/);
  }
  assert.ok(!h.calls.includes("towers_getinfo"));
  t.mock.timers.setTime(stamp(5));
  h.model.deny = true;
  await h.run();
  assert.match(h.messages.at(-1)!, /7900021/);
  await h.run();
  assert.deepEqual(h.writes(), ["team_setteam", "towers_start"]);
});

test("skin refuses a locked preset, ambiguous sparse positions, mismatched owners or a changed team", async (t) => {
  const h = setup(t);
  const slot = h.preset.presetTeamInfo[2];
  slot.locked = true;
  await h.run();
  slot.locked = false;
  slot.teamInfo = { 1: 101, 4: 104 };
  await h.run();
  slot.teamInfo = { ...roster };
  h.preset.roleId = 456;
  await h.run();
  assert.equal(h.attempts.size, 0);
  h.preset.roleId = 123;
  slot.locked = undefined;
  slot.teamInfo = { 1: 101, 2: 102, 3: 109, 4: 113, 5: 223 };
  h.model.hooks.role_gettargetteam = () => ({ teamInfo: teamInfo({ 0: 301 }) });
  await assert.rejects(h.run(), /team not confirmed/);
  assert.deepEqual(h.writes(), ["team_setteam"]);
});

test("skin keeps an unfinished run on its own open tower, including day seven", async (t) => {
  const h = setup(t);
  h.resume(4, 7);
  await h.run();
  assert.deepEqual(h.writes(), []);
  t.mock.timers.setTime(stamp(7));
  await h.run();
  assert.deepEqual(h.writes(), ["towers_fight"]);
  assert.ok(h.state.levelRewardMap?.[4008]);
});

test("skin never guesses when schedule, build or season evidence conflicts", async (t) => {
  const h = setup(t);
  h.rules.COMMIT_ID = "unrelated";
  await h.run();
  h.rules.COMMIT_ID = "fixture";
  h.rules.ActMultiTowerScheduleConf = {};
  await h.run();
  assert.equal(h.calls.includes("towers_getinfo"), false);
  h.rules.ActMultiTowerScheduleConf = config().ActMultiTowerScheduleConf;
  h.model.hooks.team_setteam = (data) => { h.state.season++; return data; };
  await h.run();
  assert.deepEqual(h.writes(), ["team_setteam"]);
});

test("skin stops on a lost acknowledgement and resumes only at a newly confirmed level", async (t) => {
  const h = setup(t);
  h.resume();
  h.model.hooks.towers_fight = () => { throw new GameFailure("指令超时"); };
  await assert.rejects(h.run(), /指令超时/);
  delete h.model.hooks.towers_fight;
  h.resume();
  await h.run();
  assert.equal(h.writes().length, 1);
  h.resume(5, 3);
  await h.run();
  assert.equal(h.writes().length, 6);
});

for (const bad of ["hp", "winCnt", "level", "reward", "wrongTower", "readback", "optOut", "close"] as const) {
  test("skin never advances after " + bad, async (t) => {
    const h = setup(t);
    h.resume();
    h.model.hooks.towers_fight = () => {
      const stage = { ...h.state.towerData[5]! };
      if (bad === "winCnt") stage.winCnt--;
      if (bad === "level") stage.actTowerLv++;
      if (bad === "wrongTower") stage.towerType = 4;
      if (bad === "optOut") h.settings["event.skinEnable"] = false;
      if (bad === "close") t.mock.timers.setTime(stamp(5, "20:00"));
      const reply = {
        towerData: stage, todayUseTickCnt: 1,
        levelRewardMap: bad === "reward" ? {} : { 5003: true },
        battleData: { result: { isWin: true, accept: { ext: { curHP: bad === "hp" ? 1 : 0 } } } },
      };
      if (bad === "readback") h.state.towerData[5]!.winCnt--;
      return reply;
    };
    if (bad === "optOut" || bad === "close") await h.run();
    else await assert.rejects(h.run());
    assert.deepEqual(h.writes(), ["towers_fight"]);
  });
}


test("skin never opens on an unbound team sync or a changed roster owner", async (t) => {
  const h = setup(t);
  h.model.hooks.team_setteam = () => ({ roleTeam: { roleId: 456 } });
  await assert.rejects(h.run(), /Wrong tower team acknowledgement/);
  assert.deepEqual(h.writes(), ["team_setteam"]);
});

test("skin never repeats an already acknowledged opening or skips a level with an old reward", async (t) => {
  const h = setup(t);
  h.state.levelRewardMap = { 5001: true, 5002: true };
  h.model.hooks.towers_start = () => { throw new GameFailure("指令超时"); };
  await assert.rejects(h.run(), /指令超时/);
  await h.run();
  assert.deepEqual(h.writes(), ["team_setteam", "towers_start", ...Array(8).fill("towers_fight")]);
  assert.ok(h.attempts.has("event.skinFight.5.1.1"));
});

test("skin aborts before a new start when a verified manual run appeared during setup", async (t) => {
  const h = setup(t);
  h.model.hooks.role_gettargetteam = (body) => { h.resume(); return body; };
  await h.run();
  assert.deepEqual(h.writes(), []);
  assert.equal(h.attempts.size, 0);
});

test("an explicit defeat can clear the stage and omit HP, without another write", async (t) => {
  const h = setup(t);
  h.resume();
  h.model.lose = true;
  h.model.hooks.towers_fight = () => ({
    todayUseTickCnt: 1, towerData: { towerType: 5, actTowerLv: 0 },
    battleData: { result: { isWin: false } },
  });
  await h.run();
  assert.match(h.messages.at(-1)!, /第 3 关未胜/);
  await h.run();
  assert.deepEqual(h.writes(), ["towers_fight"]);
  assert.equal(h.calls.filter((c) => c === "towers_getinfo").length, 2);
});

test("an explicit numeric loss still has to belong to this tower and attempt", async (t) => {
  const h = setup(t);
  h.resume();
  h.model.lose = true;
  const reply = {
    todayUseTickCnt: 2, towerData: { towerType: 5 }, battleData: { result: { isWin: 0 } },
  };
  h.model.hooks.towers_fight = () => reply;
  await assert.rejects(h.run(), /todayUseTickCnt/);
  h.resume(5, 3);
  reply.todayUseTickCnt = 1;
  reply.towerData.towerType = 3;
  await assert.rejects(h.run(), /towerData.towerType/);
  h.resume(5, 4);
  reply.towerData.towerType = 5;
  await h.run();
  assert.match(h.messages.at(-1)!, /第 5 关未胜/);
});

test("a malformed readback is scoped to the tower, a disconnected readback is fatal", async (t) => {
  const h = setup(t);
  h.resume();
  let reads = 0;
  h.model.hooks.towers_getinfo = (body) => {
    if (++reads === 2) return { towerData: null };
    if (reads === 4) throw new GameFailure("等待游戏回包时连接断开");
    return body;
  };
  await assert.rejects(h.run(), SkinFightUnconfirmed);
  await assert.rejects(h.run(), GameFailure);
  assert.deepEqual(h.writes(), ["towers_fight", "towers_fight"]);
  assert.ok(h.attempts.has("event.skinFight.5.1.3"));
  assert.ok(h.attempts.has("event.skinFight.5.1.4"));
});

for (const curHP of ["0", 0n]) {
  test("terminal zero level requires eight wins and an independently cleared tower with " +
    typeof curHP + " HP", async (t) => {
    const h = setup(t);
    h.resume(5, 7);
    h.model.hooks.towers_fight = () => {
      h.state.towerData[5]!.actTowerLv = 0;
      return {
        todayUseTickCnt: 1, towerData: h.state.towerData[5], levelRewardMap: { 5008: true },
        battleData: { result: { isWin: 1, accept: { ext: { curHP } } } },
      };
    };
    await h.run();
    assert.match(h.messages.at(-1)!, /第 8 关已回读确认/);
    assert.equal(h.calls.at(-1), "towers_getinfo");
    assert.deepEqual(h.writes(), ["towers_fight"]);
  });
}

for (const bad of ["isWin", "curHP", "actTowerLv", "levelRewardMap", "success"] as const) {
  test("invalid victory reports only safe fields and never repeats the fight: " + bad, async (t) => {
    const h = setup(t);
    h.resume();
    h.model.hooks.towers_fight = () => ({
      success: bad !== "success", todayUseTickCnt: 1,
      towerData: { ...h.state.towerData[5], actTowerLv: bad === "actTowerLv" ? 0 : 4 },
      levelRewardMap: bad === "levelRewardMap" ? { PRIVATE_MARKER: true } : { 5003: true },
      battleData: { result: {
        isWin: bad === "isWin" ? "false" : true,
        accept: { ext: { curHP: bad === "curHP" ? "PRIVATE_MARKER" : 0 } },
      } },
    });
    await assert.rejects(h.run(), (err) => {
      assert.ok(err instanceof SkinFightUnconfirmed);
      assert.ok(err.message.includes(bad));
      assert.ok(!err.message.includes("PRIVATE_MARKER"));
      return true;
    });
    h.resume();
    await h.run();
    assert.deepEqual(h.writes(), ["towers_fight"]);
    assert.equal(h.attempts.size, 1);
  });
}

test("a bad fight isolates only the tower, reports partial failure and leaves later daily tasks enabled", async (t) => {
  const f = automationFixture(t, "2026-12-29T08:00:00+08:00");
  const settings = RoleSettingValuesSchema.parse({
    "event.skinEnable": true, "event.reserveMatchGold": true, "event.gachaWorkshop": true,
  });
  const rules = { ...config(), GachaConstant: f.rules.GachaConstant };
  const calls: string[] = [];
  const send: Send = async (cmd) => {
    calls.push(cmd);
    if (cmd === "role_getroleinfo") return { role: structuredClone(f.actor) };
    if (cmd === "system_getdatabundlever") return { dataBundleVer: rules.COMMIT_ID };
    if (cmd === "gacha_drawreward") {
      f.actor.statisticsTime["gacha:free"] = Math.floor(Date.now() / 1000);
      return {};
    }
    if (cmd === "towers_getinfo") return {
      actId, season: 41, todayUseTickCnt: 1, useTickCnt: 0, towerData: { 5: stage(5, 2, true) },
    };
    if (cmd === "towers_fight") return {
      todayUseTickCnt: 1, towerData: stage(5, 3, true), levelRewardMap: { 5003: true },
      battleData: { result: { isWin: true, accept: { ext: {} } } },
    };
    if (cmd === "pkroom_getfightroominfo") return { roomInfo: null };
    assert.fail(cmd);
  };
  const run = () => daily(f.db, f.role.id, () => settings, send,
    (message) => f.logs.push(message), undefined, async () => rules);
  assert.match((await run())!, /部分失败.*第 5 塔第 3 关.*curHP/);
  assert.ok(f.logs.some((m) => m.includes("继续其余任务")));
  assert.ok(calls.indexOf("gacha_drawreward") < calls.indexOf("towers_fight"));
  assert.ok(calls.indexOf("pkroom_getfightroominfo") > calls.indexOf("towers_fight"));
  await run();
  for (const cmd of ["towers_fight", "gacha_drawreward"])
    assert.equal(calls.filter((c) => c === cmd).length, 1);
});
