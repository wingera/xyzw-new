import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as c from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { account, fixture, key } from "../../../test/client.js";

function assets(level: number, order: number, artifactId: number) {
  return {
    level,
    order,
    artifactId,
    pearlId: 0,
    equipment: Object.fromEntries(
      [1, 2, 3, 4].map((part) => [
        part,
        {
          level: level > 900 ? 4000 : 1,
          curQuenchId: 0,
          quenchTimes: level > 900 ? 100 * part : 0,
          quenchAttackExt: 0,
          quenchDefenseExt: 0,
          quenchHpExt: 0,
          ...(level > 900 && {
            quenches: { 1: { attrId: part, attrNum: 120, colorId: 6 } },
          }),
        },
      ]),
    ),
  };
}

async function setup(
  t: TestContext,
  reverse = false,
  missingLoadout = false,
  changedFish = false,
) {
  const primary = [103, 113, 102, 114, 222],
    other = [101, 113, 102, 109, 106];
  const [target, current] = reverse ? [other, primary] : [primary, other];
  const heroes: Record<number, ReturnType<typeof assets>> = {};
  const team = target.slice();
  for (const id of new Set([...primary, ...other]))
    heroes[id] = assets(1, 0, 0);
  heroes[target[0]!] = assets(6000, 19, 0);
  heroes[113] = assets(1100, 6, 42);
  heroes[102] = assets(900, 5, 0);
  heroes[target[3]!] = assets(900, 5, 0);
  heroes[target[4]!] = assets(900, 5, 43);
  if (changedFish && reverse) {
    heroes[109]!.artifactId = 44;
    heroes[101]!.artifactId = 45;
  }
  const books: Record<number, { artifactId: number }> = {
    1305: { artifactId: 42 },
    1601: { artifactId: 43 },
    1304: { artifactId: 44 },
    1201: { artifactId: 45 },
  };
  if (missingLoadout) Reflect.deleteProperty(heroes[target[3]!]!, "artifactId");
  // An identical benched hero must never be recruited as an exchange source.
  heroes[115] = assets(900, 5, 0);
  const writes: number[][] = [];
  const gearWrites: Array<[string, number]> = [];
  const delays: number[] = [];
  const calls: string[] = [];
  const state = {
    active: 1,
    changeBeforeSend: false,
    ignore: false,
    after: false,
    noDeployment: false,
    useSlotPearl: false,
    fishStays: false,
    ignoreUnload: false,
    throttleReads: 0,
    throttleWrite: false,
    afterFirstUnload: 0,
    profileHook: undefined as (() => void) | undefined,
    unexpectedFish: false,
    beforeBasic: undefined as (() => void) | undefined,
  };
  function swap(a: number, b: number) {
    const old = heroes[a]!;
    heroes[a] = heroes[b]!;
    heroes[b] = old;
  }
  const client = fixture(t, undefined, {
    wait: async (ms) => {
      delays.push(ms);
    },
    dailyConfigTransport: async () => {
      throw new Error("No paid upgrade");
    },
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        calls.push(command);
        if (command === "role_getroleinfo" && gearWrites.length === 1) {
          // The first two reads verify the previous unload. The third
          // starts the quote for the next hero, before any new reservation.
          state.afterFirstUnload++;
          if (state.afterFirstUnload >= 3 && state.throttleReads > 0) {
            state.throttleReads--;
            return {
              ok: false,
              command,
              errorMessage: "游戏服务拒绝请求（操作太快，请稍后再试）",
            };
          }
        }
        let data: unknown;
        if (command === "presetteam_getinfo") {
          data = {
            presetTeamInfo: {
              useTeamId: state.active,
              presetTeamInfo: {
                1: {
                  teamInfo: Object.fromEntries(
                    team.map((id, i) => [
                      i,
                      {
                        heroId: id,
                        ...(state.useSlotPearl && { pearlId: 0 }),
                      },
                    ]),
                  ),
                },
                2: { teamInfo: { 0: 113 } },
              },
            },
          };
        } else if (command === "role_getroleinfo") {
          state.profileHook?.();
          if (state.changeBeforeSend && writes.length === 2 && state.after)
            heroes[current[3]!]!.artifactId = 55;
          if (writes.length === 2 && state.after) state.beforeBasic?.();
          if (writes.length === 2) state.after = true;
          data = {
            role: {
              roleId: 542,
              serverId: 1027,
              heroes: structuredClone(heroes),
              ...(state.noDeployment ? {} : { battleTeam: { ...team } }),
              gold: 0,
              items: { 1003: 0 },
              pearlMap: {},
              artifactBooks: structuredClone(books),
            },
          };
        } else if (
          command === "artifact_load" ||
          command === "artifact_unload"
        ) {
          const id = Number(payload?.heroId);
          gearWrites.push([command, id]);
          if (state.throttleWrite)
            return {
              ok: false,
              command,
              errorMessage: "游戏服务拒绝请求（操作太快，请稍后再试）",
            };
          if (command === "artifact_load") {
            assert.equal(heroes[id]!.artifactId, 0);
            heroes[id]!.artifactId = Number(payload?.itemId);
          } else if (!state.ignoreUnload) {
            heroes[id]!.artifactId = 0;
          }
          data = { success: true };
        } else {
          const from = Number(payload?.heroId),
            to = Number(payload?.targetHeroId);
          writes.push([from, to]);
          assert.equal(command, "hero_exchange");
          if (!(state.ignore && from === current[3])) {
            swap(from, to);
            if (state.fishStays) {
              const left = heroes[from]!,
                right = heroes[to]!;
              [left.artifactId, right.artifactId] = [
                right.artifactId,
                left.artifactId,
              ];
            }
            if (state.unexpectedFish && to === 103) heroes[to]!.artifactId = 46;
            const slot = team.indexOf(from);
            if (slot >= 0) team[slot] = to;
          }
          data = { success: true };
        }
        return { ok: true, command, data };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "Unit", server: "1", rawToken: key() }),
  );
  const base = "/game/roles/" + id + "/lineups";
  const saved = c.CloudLineupSchema.parse(
    await a.call(base, 200, { teamId: 1, name: "五人阵", scenario: "推图" }),
  );
  for (const pos of [0, 3, 4]) swap(target[pos]!, current[pos]!);
  if (changedFish) {
    heroes[109]!.artifactId = reverse ? 0 : 44;
    heroes[101]!.artifactId = reverse ? 0 : 45;
    heroes[114]!.artifactId = 0;
    heroes[103]!.artifactId = 0;
  }
  team.splice(0, team.length, ...current);
  const path = base + "/" + saved.id + "/restore";
  const preview = async (status = 200) =>
    a.call(path + "/preview", status, {
      expectedUpdatedAt: saved.updatedAt,
    });
  const run = async (p: c.FullLineupPreview) => {
    const requestId = randomUUID();
    const body = {
      requestId,
      updatedAt: p.updatedAt,
      previewHash: p.previewHash,
    };
    await a.call(path, 200, body);
    for (let n = 0; n < 60; n++) {
      const result = c.FullLineupReceiptSchema.parse(
        await a.call(base + "/restores/" + requestId, 200, undefined, "GET"),
      );
      if (result.status !== "running") {
        assert.deepEqual(await a.call(path, 200, body), result);
        return result;
      }
      await delay(10);
    }
    throw new Error("Restore did not finish");
  };
  return {
    calls,
    delays,
    preview,
    run,
    writes,
    gearWrites,
    books,
    heroes,
    state,
    current,
    team,
    target,
  };
}

for (const reverse of [false, true])
  test(
    "the unique deployed empty loadout is matched after shared and fish-bound heroes, reverse=" +
      reverse,
    async (t) => {
      const { preview, run, writes, heroes, team, state, target, current } =
        await setup(t, reverse);
      if (reverse) {
        state.useSlotPearl = true;
        Reflect.deleteProperty(heroes[current[3]!]!, "pearlId");
      }
      const p = c.FullLineupPreviewSchema.parse(await preview());
      assert.equal(writes.length, 0);
      const note = p.notes.find((s) => s.includes("姜维"));
      assert.match(note ?? "", /甄姬/);
      assert.match(note ?? "", /无鱼灵.*无鱼珠/);
      assert.match(note ?? "", /唯一/);
      const result = await run(p);
      assert.equal(result.status, "applied", result.message ?? "");
      assert.deepEqual(
        writes,
        [0, 4, 3].map((i) => [current[i], target[i]]),
      );
      assert.deepEqual(team, target);
      assert.equal(heroes[102]!.level, 900);
      assert.equal(heroes[115]!.level, 900);
      assert.equal(heroes[target[3]!]!.level, 900);
    },
  );

test("ambiguous, occupied, unverified, enhanced and inactive sources fail before a write", async (t) => {
  const { heroes, state, team, writes, preview } = await setup(t);
  const stop = async () => {
    const err = c.ApiErrorBodySchema.shape.error.parse(await preview(409));
    assert.match(err.message, /姜维|装备归属|出战|卡槽/);
    assert.deepEqual(writes, []);
  };
  team[2] = 115;
  await stop();
  team[2] = 102;
  heroes[109]!.artifactId = 55;
  await stop();
  heroes[109]!.artifactId = 0;
  heroes[109]!.pearlId = 4;
  await stop();
  Reflect.deleteProperty(heroes[109]!, "pearlId");
  await stop();
  heroes[109]!.pearlId = 0;
  heroes[109]!.equipment[1]!.quenchTimes++;
  await stop();
  heroes[109]!.equipment[1]!.quenchTimes--;
  state.noDeployment = true;
  await stop();
  state.noDeployment = false;
  state.active = 2;
  await stop();
});

test("an unrecorded loadout is not proof of empty fish and pearl", async (t) => {
  const { writes, preview } = await setup(t, false, true);
  const error = c.ApiErrorBodySchema.shape.error.parse(await preview(409));
  assert.match(error.message, /快照未记录/);
  assert.equal(writes.length, 0);
});

test("a changed fish after the earlier swaps stops the pending empty exchange before sending", async (t) => {
  const { preview, run, writes, state } = await setup(t);
  const p = c.FullLineupPreviewSchema.parse(await preview());
  state.changeBeforeSend = true;
  const result = await run(p);
  assert.equal(result.status, "interrupted");
  assert.equal(result.pending, null);
  assert.deepEqual(writes, [
    [101, 103],
    [106, 222],
  ]);
});

test("a false acknowledgement cannot authorize a second swap or a paid fallback", async (t) => {
  const { preview, run, writes, state } = await setup(t);
  state.ignore = true;
  const result = await run(c.FullLineupPreviewSchema.parse(await preview()));
  assert.equal(result.status, "interrupted");
  assert.match(result.pending ?? "", /姜维/);
  assert.equal(writes.length, 3);
});

for (const reverse of [false, true])
  for (const fishStays of [false, true])
    test(
      "separate known fish from the last basic gear match, reverse=" +
        reverse +
        ", fishStays=" +
        fishStays,
      async (t) => {
        const {
          preview,
          run,
          writes,
          gearWrites,
          heroes,
          team,
          state,
          target,
          current,
        } = await setup(t, reverse, false, true);
        state.fishStays = fishStays;
        const p = c.FullLineupPreviewSchema.parse(await preview());
        const note = p.notes.find((s) => s.includes("姜维"));
        assert.match(note ?? "", /甄姬/);
        assert.match(note ?? "", /唯一/);
        assert.match(note ?? "", /赤羽/);
        assert.match(note ?? "", reverse ? /装配|装回/ : /卸下/);
        assert.ok(
          p.notes.some((s) => s.includes("关羽") && s.includes("幽影")),
        );
        assert.deepEqual([writes, gearWrites], [[], []]);
        const result = await run(p);
        assert.equal(result.status, "applied", result.message ?? "");
        assert.deepEqual(
          writes,
          [0, 4, 3].map((i) => [current[i], target[i]]),
        );
        assert.deepEqual(team, target);
        assert.equal(heroes[target[3]!]!.artifactId, reverse ? 44 : 0);
        assert.equal(heroes[target[0]!]!.artifactId, reverse ? 45 : 0);
        for (const id of [103, 114]) {
          assert.equal(
            gearWrites.filter(([op, h]) => op === "artifact_unload" && h === id)
              .length,
            !reverse && !fishStays ? 1 : 0,
          );
        }
        assert.equal(
          gearWrites.filter(([op]) => op === "artifact_load").length,
          reverse ? 2 + Number(fishStays) : Number(fishStays),
        );
      },
    );

test("a different fish cannot break a tie, move between holders or change after the quote", async (t) => {
  const { preview, run, heroes, books, state, writes, team, gearWrites } =
    await setup(t, false, false, true);
  team[2] = 115;
  await preview(409);
  team[2] = 102;
  heroes[115]!.artifactId = 44;
  await preview(409);
  heroes[115]!.artifactId = 0;
  books[999] = { artifactId: 44 };
  await preview(409);
  delete books[999];
  const p = c.FullLineupPreviewSchema.parse(await preview());
  state.beforeBasic = () => {
    heroes[109]!.artifactId = 0;
  };
  const stopped = await run(p);
  assert.equal(stopped.status, "interrupted");
  assert.deepEqual(writes, [
    [101, 103],
    [106, 222],
  ]);
  assert.deepEqual(gearWrites, []);
});

test("a failed unload after the swap stops the restore without replaying or re-leveling", async (t) => {
  const { preview, run, state, writes, gearWrites } = await setup(
    t,
    false,
    false,
    true,
  );
  state.ignoreUnload = true;
  const stopped = await run(c.FullLineupPreviewSchema.parse(await preview()));
  assert.equal(stopped.status, "interrupted");
  assert.equal(writes.length, 3);
  assert.deepEqual(gearWrites, [["artifact_unload", 103]]);
});

test("an unrelated fish appearing at readback cannot be auto-unloaded", async (t) => {
  const { preview, run, state, books, gearWrites } = await setup(
    t,
    false,
    false,
    true,
  );
  books[1306] = { artifactId: 46 };
  state.unexpectedFish = true;
  const stopped = await run(c.FullLineupPreviewSchema.parse(await preview()));
  assert.equal(stopped.status, "interrupted");
  assert.match(stopped.message ?? "", /鱼灵与预览不一致/);
  assert.deepEqual(gearWrites, []);
});

test("a throttled profile between two fish unloads only repeats the read, not the previous four writes", async (t) => {
  const { preview, run, writes, gearWrites, state, delays, calls } =
    await setup(t, false, false, true);
  state.throttleReads = 1;
  const result = await run(c.FullLineupPreviewSchema.parse(await preview()));
  assert.equal(result.status, "applied", result.message ?? "");
  assert.equal(writes.length, 3);
  assert.deepEqual(gearWrites, [
    ["artifact_unload", 103],
    ["artifact_unload", 114],
  ]);
  assert.equal(result.stages.find((s) => s.stage === "artifact")?.writes, 2);
  assert.equal(
    delays.some((d) => d >= 2000),
    true,
  );
  assert.ok(
    delays.length >= calls.filter((c) => c === "role_getroleinfo").length - 2,
  );
});

test("a persistent read throttle stops cleanly and a fresh preview only applies the missing unload", async (t) => {
  const { preview, run, writes, gearWrites, state, delays } = await setup(
    t,
    false,
    false,
    true,
  );
  state.throttleReads = 2;
  const partial = await run(c.FullLineupPreviewSchema.parse(await preview()));
  assert.equal(partial.status, "interrupted");
  assert.equal(partial.pending, null);
  assert.equal(partial.stages.find((s) => s.stage === "equipment")?.writes, 3);
  assert.equal(partial.stages.find((s) => s.stage === "artifact")?.writes, 1);
  assert.deepEqual(gearWrites, [["artifact_unload", 103]]);
  assert.equal(state.throttleReads, 0);
  assert.equal(
    delays.some((d) => d >= 2000),
    true,
  );
  assert.match(partial.message ?? "", /查询.*限流/);
  const next = c.FullLineupPreviewSchema.parse(await preview());
  assert.ok(!next.stages.some((s) => s.stage === "equipment"));
  assert.match(next.notes.join(" "), /无需互换武将.*卸下姜维的赤羽/);
  assert.doesNotMatch(next.notes.join(" "), /关羽的龙鱼/);
  assert.equal((await run(next)).status, "applied");
  assert.equal(writes.length, 3);
  assert.deepEqual(gearWrites, [
    ["artifact_unload", 103],
    ["artifact_unload", 114],
  ]);
});

test("a throttled artifact write remains unconfirmed and cannot be resent by the read retry", async (t) => {
  const { preview, run, writes, gearWrites, state } = await setup(
    t,
    false,
    false,
    true,
  );
  state.throttleWrite = true;
  const result = await run(c.FullLineupPreviewSchema.parse(await preview()));
  assert.equal(result.status, "interrupted");
  assert.match(result.pending ?? "", /卸下鱼灵/);
  assert.equal(state.afterFirstUnload, 1);
  assert.equal(writes.length, 3);
  assert.deepEqual(gearWrites, [["artifact_unload", 103]]);
});

test("a different fish equipped during a follow-up quote cannot be removed under the old confirmation", async (t) => {
  const { preview, run, writes, gearWrites, heroes, state } = await setup(
    t,
    false,
    false,
    true,
  );
  state.throttleReads = 2;
  const partial = await run(c.FullLineupPreviewSchema.parse(await preview()));
  assert.equal(partial.status, "interrupted");
  const next = c.FullLineupPreviewSchema.parse(await preview());
  let reads = 0;
  state.profileHook = () => {
    if (++reads === 3) heroes[114]!.artifactId = 45;
  };
  const stopped = await run(next);
  assert.equal(stopped.status, "rejected");
  assert.match(stopped.message ?? "", /鱼灵与本次预览不一致/);
  assert.equal(writes.length, 3);
  assert.deepEqual(gearWrites, [["artifact_unload", 103]]);
});
