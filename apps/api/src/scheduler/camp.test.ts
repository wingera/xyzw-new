import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { commands } from "@xyzw/protocol";
import { defaultCampStrategy, RoleSettingValuesSchema } from "@xyzw/contracts";
import { runCamp } from "./camp.js";
import type { Send } from "../core/gameCommand.js";
import { shanghaiDay } from "../core/gameCalendar.js";

function setup(initial: number, advance = true) {
  const settings = RoleSettingValuesSchema.parse({
    "club.campAutoChallenge": true,
    "club.campClaimTasks": true,
    "club.campFormation": "3",
  });
  const roleId = randomUUID(),
    updatedAt = new Date().toISOString();
  const day = shanghaiDay().slice(2).replaceAll("-", "");
  let attacks = initial;
  const targets: number[] = [],
    claimed: number[] = [];
  const defender = (roleId: number) => ({
    roleId,
    challengeCnt: targets.filter((id) => id === roleId && advance).length,
    failCnt: 0,
  });
  const stamp = Math.floor(Date.now() / 1000);
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    switch (command) {
      case "system_getdatabundlever":
        return { dataBundleVer: "test" };
      case "club_getinfo":
        return {
          siege: {
            taskResetTime: stamp,
            taskProgress: { 4: 3, 5: 1, 6: 1, 7: 1 },
            taskClaimedMap: Object.fromEntries(
              [1, ...claimed].map((i) => [i, 1]),
            ),
            attackMap: { [day]: { attackCnt: attacks } },
          },
          club: {
            oppoMap: {
              2: {
                defenders: {
                  1: { roleId: 11, defeated: true },
                  2: defender(12),
                  3: defender(13),
                  4: defender(14),
                  5: defender(15),
                },
              },
            },
          },
        };
      case "presetteam_getinfo":
        return {
          presetTeamInfo: {
            useTeamId: 3,
            presetTeamInfo: { 3: { teamInfo: { 1: { heroId: 99 } } } },
          },
        };
      case "role_getroleinfo":
        return {
          role: {
            lordWeaponId: 5,
            siege: {
              taskProgress: { 1: 1, 2: 0, 3: 1, 4: 3 },
              taskClaimedMap: { 1: 1 },
            },
          },
        };
      case "club_gettargetteam":
        return { targetId: payload?.targetId, team: { heroes: [101] } };
      case "club_attack":
        assert.equal(payload?.useItem, false);
        assert.deepEqual(payload?.teamSetParams, {
          battleTeam: { 1: 99 },
          petUId: "",
          lordWeaponId: 5,
        });
        targets.push(Number(payload?.targetId));
        if (advance) attacks++;
        return {};
      case "club_taskclaim":
        claimed.push(Number(payload?.confId));
        return {};
      default:
        throw new Error("Unexpected command");
    }
  };
  return {
    invoke: (current = false) =>
      runCamp(
        send,
        () => settings,
        () => ({ roleId, updatedAt, strategy: defaultCampStrategy() }),
        undefined,
        async () => ({
          COMMIT_ID: "test",
          ClubWarTaskConf: Object.fromEntries(
            [1, 2, 3, 4, 5, 6, 7].map((id) => [
              id,
              {
                id,
                taskTeam: id < 5 ? 1 : 3,
                ClubWarTaskType: id === 1 ? 4 : id,
                completeValue: id === 1 ? 3 : 1,
                ifAbandon: id > 1 && id < 5 ? 1 : 0,
              },
            ]),
          ),
        }),
        () => (current ? { "club.campFormation": "current" } : {}),
      ),
    targets,
    claimed,
    settings,
  };
}
test("camp respects available attempts and claim progress", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T12:00:00+08:00"),
  });
  const last = setup(9);
  await last.invoke(true);
  assert.deepEqual(last.targets, [12]);
  assert.deepEqual(last.claimed, [5, 6, 7]);
  const many = setup(0);
  await many.invoke();
  assert.deepEqual(many.targets, [12, 13, 14]);
  const off = setup(0);
  off.settings["club.campAutoChallenge"] = false;
  off.settings["club.campClaimTasks"] = false;
  await off.invoke();
  assert.deepEqual(off.targets, []);
  assert.deepEqual(off.claimed, []);
});
test("camp stops after an unconfirmed challenge", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: Date.parse("2026-12-15T12:00:00+08:00"),
  });
  const stale = setup(0, false);
  await assert.rejects(stale.invoke(), /Unconfirmed camp progress/);
  assert.deepEqual(stale.targets, [12]);
  assert.deepEqual(stale.claimed, []);
});
