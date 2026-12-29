import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { RoleSettingValuesSchema } from "@xyzw/contracts";
import { bon, commands } from "@xyzw/protocol";
import { dailyActions } from "../../db/schema/game.js";
import type { Send } from "../../modules/game/actions.js";
import { FormationUnconfirmed } from "../../modules/game/formation.js";
import { automationFixture } from "../../test/automation.js";
import { daily } from "../daily.js";
import { GameFailure } from "../gameFailure.js";

function setup(t: TestContext, previous: number, area: unknown) {
  const f = automationFixture(t, "2026-12-29T08:00:06+08:00");
  const values = RoleSettingValuesSchema.parse({
    "daily.arena": true,
    "daily.arenaFormation": "1",
    "daily.friendGold": true,
  });
  const calls: string[] = [],
    logs: string[] = [];
  const role = {
    ...f.actor,
    gold: 0,
    statistics: {} as Record<string, number>,
    statisticsTime: {} as Record<string, number>,
  };
  role.items[1007] = 8;
  let team = previous;
  let fights = 0;
  const send: Send = async (command, payload) => {
    commands[command].payload.parse(payload ?? {});
    calls.push(command);
    switch (command) {
      case "role_getroleinfo":
        return { role: structuredClone(role) };
      case "presetteam_getinfo":
        return { presetTeamInfo: { useTeamId: team } };
      case "presetteam_saveteam":
        team = Number(payload?.teamId);
        return {};
      case "fight_startlevel":
        return { version: 8 };
      case "arena_startarea":
        return area;
      case "arena_getareatarget":
        return { roleList: [{ roleId: 88 }] };
      case "fight_startareaarena":
        assert.equal(team, 1);
        role.statistics["area:arena:last"] = ++fights;
        role.statisticsTime["area:arena:last"] = Date.now() / 1000;
        role.dailyTask.complete[13] = fights;
        return { battleId: 500 + fights, targetId: 88 };
      case "friend_batch":
        return {};
      case "system_getdatabundlever":
        return {};
      default:
        assert.fail(command);
    }
  };
  const run = (issue: Send = send) =>
    daily(
      f.db,
      f.role.id,
      () => values,
      issue,
      (message) => logs.push(message),
      undefined,
      async () => f.rules,
      undefined,
      async () => {},
    );
  return {
    send,
    run,
    calls,
    logs,
    role,
    team: () => team,
    reserved: () =>
      f.db
        .select()
        .from(dailyActions)
        .all()
        .some((r) => r.key === "daily.arena"),
  };
}

const activePhase = {
  phase: "261228",
  areaId: 37,
  groupId: 89,
  weekRank: 0,
  score: 1000.32,
  createTime: 1798502406,
};
for (const previous of [1, 3]) {
  test(
    "weekly rollover handles a deleted phase and continues daily tasks from formation " +
      previous,
    async (t) => {
      const f = setup(t, previous, {
        areaArena: { phaseInfo: { "260629": null, "261228": activePhase } },
      });
      assert.equal(await f.run(), undefined);
      assert.equal(
        f.calls.filter((c) => c === "fight_startareaarena").length,
        3,
      );
      assert.equal(f.role.items[1007], 8);
      assert.ok(f.reserved());
      assert.equal(f.team(), previous);
      assert.ok(f.calls.includes("friend_batch"));
    },
  );

  test(
    "malformed partitions keep the original diagnostic after restoration from formation " +
      previous,
    async (t) => {
      const f = setup(t, previous, {
        areaArena: {
          phaseInfo: { "unexpected-private-key": null, "261228": activePhase },
        },
      });
      const summary = await f.run();
      assert.match(summary ?? "", /部分失败.*arena_startarea.*分区/);
      assert.doesNotMatch(
        f.logs.join(" "),
        /unexpected-private-key|presetteam_getinfo/,
      );
      assert.equal(f.team(), previous);
      assert.equal(f.reserved(), false);
      assert.ok(!f.calls.includes("arena_getareatarget"));
      assert.ok(!f.calls.includes("fight_startareaarena"));
      assert.ok(f.calls.includes("friend_batch"));
    },
  );
}

test("restoration failures override an invalid partition and stop daily work", async (t) => {
  const f = setup(t, 3, { areaArena: { phaseInfo: { "261228": null } } });
  await assert.rejects(
    f.run(async (cmd, payload) => {
      if (cmd === "presetteam_saveteam" && payload?.teamId === 3)
        throw new GameFailure("指令超时");
      return f.send(cmd, payload);
    }),
    FormationUnconfirmed,
  );
  assert.equal(f.reserved(), false);
  assert.ok(!f.calls.includes("friend_batch"));
});

test("a battle receipt error never becomes an isolated preflight failure", async (t) => {
  const f = setup(t, 3, {
    areaArena: { phaseInfo: { "261228": activePhase } },
  });
  let attempts = 0;
  await assert.rejects(
    f.run(async (cmd, payload) => {
      if (cmd === "fight_startareaarena") {
        attempts++;
        return { battleId: -1 };
      }
      return f.send(cmd, payload);
    }),
  );
  assert.equal(attempts, 1);
  assert.ok(f.reserved());
  assert.equal(f.team(), 3);
  assert.ok(!f.calls.includes("friend_batch"));
});

test("a failed arena query never triggers a retry, reservation or battle", async (t) => {
  const f = setup(t, 3, {});
  let reads = 0;
  const timeout = new GameFailure("指令超时");
  await assert.rejects(
    f.run(async (cmd, payload) => {
      if (cmd === "arena_startarea") {
        reads++;
        throw timeout;
      }
      return f.send(cmd, payload);
    }),
    (error) => error === timeout,
  );
  assert.equal(reads, 1);
  assert.equal(f.team(), 3);
  assert.equal(f.reserved(), false);
  assert.ok(!f.calls.includes("fight_startareaarena"));
  assert.ok(!f.calls.includes("friend_batch"));
});

test("a 26-week map plus a retired week works through the BON codec without spending tickets", async (t) => {
  const phases: Record<string, unknown> = { "260629": null };
  const first = Date.parse("2026-07-06T00:00:00Z");
  for (let i = 0; i < 26; i++) {
    const at = first + i * 604800000;
    const phase = new Date(at).toISOString().slice(2, 10).replaceAll("-", "");
    phases[phase] = { ...activePhase, phase, createTime: at / 1000 };
  }
  const packet = bon.decode(
    bon.encode({ areaArena: { phaseInfo: phases }, isNewPhase: true }),
  );
  const f = setup(t, 3, packet);
  assert.equal(await f.run(), undefined);
  assert.equal(f.calls.filter((cmd) => cmd === "arena_startarea").length, 1);
  assert.equal(
    f.calls.filter((cmd) => cmd === "fight_startareaarena").length,
    3,
  );
  assert.equal(f.role.items[1007], 8);
  assert.equal(f.team(), 3);
});
