import test from "node:test";
import assert from "node:assert/strict";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { commands, type CommandName } from "@xyzw/protocol";
import * as c from "@xyzw/contracts";
import { fixture, account, key } from "../../../test/client.js";
import { applyLineup } from "./lineups.js";

test("cloud sync follows the deployed team after saving, even when the preset is stale", async (t) => {
  let active = 1;
  let deployed = [101, 102];
  const writes: string[] = [];
  const client = fixture(t, undefined, {
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        let data: unknown;
        if (command === "presetteam_getinfo") {
          data = {
            presetTeamInfo: {
              useTeamId: active,
              presetTeamInfo: {
                1: {
                  weapon: { weaponId: 8 },
                  teamInfo: {
                    0: { heroId: 101, pearlId: 11 },
                    2: { heroId: 102 },
                  },
                },
                3: { teamInfo: { 0: { heroId: 104, pearlId: 14 } } },
              },
            },
          };
        } else if (command === "role_getroleinfo") {
          data = {
            role: {
              battleTeam: { 0: { heroId: deployed[0] }, 1: 0, 2: deployed[1] },
              heroes: {
                101: { pearlId: 11 },
                102: {},
                103: { pearlId: 13 },
                104: {},
              },
              lordWeaponId: deployed[0] === 101 ? 8 : 9,
            },
          };
        } else if (command === "hero_gointobattle") {
          writes.push(command);
          assert.deepEqual(payload, { heroId: 101, slot: 0 });
          deployed = [101, 102];
          data = {};
        } else throw new Error("Unexpected game write");
        return { ok: true, command, data };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "1", rawToken: key() }),
  );
  const base = "/game/roles/" + id + "/lineups";
  const save = async (teamId: number) =>
    c.CloudLineupSchema.parse(
      await a.call(base, 200, { teamId, name: "阵容", scenario: "推图" }),
    );
  const sync = async () =>
    c.TeamsSchema.parse(await a.call(base + "/current", 200, undefined, "GET"));
  const original = await save(1);
  deployed = [103, 102];
  const live = await sync();
  assert.equal(live.active, 1);
  assert.deepEqual(live.items[0], {
    teamId: 1,
    toyId: 9,
    heroes: [
      { position: 0, heroId: 103, pearls: { id: 13 } },
      { position: 2, heroId: 102 },
    ],
  });
  assert.deepEqual(live.items[1]?.heroes, [
    { position: 0, heroId: 104, pearls: { id: 14 } },
  ]);
  assert.deepEqual((await save(1)).snapshot, live.items[0]);
  assert.deepEqual((await save(3)).snapshot, live.items[1]);
  const saved = c.LineupsSchema.parse(
    await a.call(base, 200, undefined, "GET"),
  );
  assert.deepEqual(
    saved.items.find((item) => item.id === original.id),
    original,
  );

  active = 3;
  deployed = [102, 103];
  const switched = await sync();
  assert.equal(switched.active, 3);
  assert.deepEqual(switched.items[0], original.snapshot);
  assert.deepEqual(switched.items[1]?.heroes, [
    { position: 0, heroId: 102 },
    { position: 2, heroId: 103, pearls: { id: 13 } },
  ]);

  active = 1;
  deployed = [103, 102];
  const path = base + "/" + original.id;
  const preview = c.LineupPreviewSchema.parse(
    await a.call(path + "/preview", 200, {
      expectedUpdatedAt: original.updatedAt,
    }),
  );
  assert.deepEqual(preview.current, live.items[0]);
  assert.deepEqual(preview.steps, [
    { operation: "deploy_hero", heroId: 101, position: 0 },
  ]);
  const input = {
    expected: preview.current,
    preview: {
      expectedUpdatedAt: preview.updatedAt,
      previewHash: preview.previewHash,
    },
  };
  deployed = [102, 103];
  await a.call(path + "/apply", 409, input);
  assert.deepEqual(writes, []);
  deployed = [103, 102];
  const result = c.TeamsSchema.parse(await a.call(path + "/apply", 200, input));
  assert.deepEqual(result.items[0], original.snapshot);
  assert.deepEqual(writes, ["hero_gointobattle"]);
});

test("sync never associates a moving or invalid live roster with a saved slot", async (t) => {
  let active = 1;
  let reads = 0;
  const client = fixture(t, undefined, {
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command }) {
        reads++;
        if (command === "presetteam_getinfo")
          return {
            ok: true,
            command,
            data: {
              presetTeamInfo: {
                useTeamId: active,
                presetTeamInfo: {
                  1: { teamInfo: { 0: 101 } },
                  2: { teamInfo: { 0: 102 } },
                },
              },
            },
          };
        assert.equal(command, "role_getroleinfo");
        const battleTeam = active === 1 ? { 0: 102 } : { 0: 102, 1: 102 };
        active = 2;
        return { ok: true, command, data: { role: { battleTeam } } };
      },
    },
  });
  const a = await client(),
    other = await client(),
    guest = await client();
  await a.call("register", 200, account());
  await other.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "1", rawToken: key() }),
  );
  const base = "/game/roles/" + id + "/lineups";
  const input = { teamId: 1, name: "快照", scenario: "推图" };
  await guest.call(base + "/current", 401, undefined, "GET");
  await other.call(base + "/current", 404, undefined, "GET");
  await a.call(base, 400, { ...input, teamId: 0 });
  const noCsrf = await a.app.inject({
    method: "POST",
    url: "/api/v1" + base,
    cookies: a.cookies,
    payload: input,
  });
  assert.equal(noCsrf.statusCode, 403);
  assert.equal(reads, 0);
  await a.call(base + "/current", 409, undefined, "GET");
  active = 1;
  await a.call(base, 409, input);
  await a.call(base, 502, input);
  assert.deepEqual(await a.call(base, 200, undefined, "GET"), { items: [] });
});

test("a preset matching the goal cannot confirm an ignored write or a lost live roster", async () => {
  for (const lost of [true, false]) {
    const writes: string[] = [];
    await assert.rejects(
      applyLineup(
        async (command) => {
          if (command === "presetteam_getinfo")
            return {
              presetTeamInfo: {
                useTeamId: 1,
                presetTeamInfo: { 1: { teamInfo: { 0: 101 } } },
              },
            };
          if (command === "role_getroleinfo")
            return {
              role: {
                heroes: { 101: {}, 102: {} },
                ...(!(lost && writes.length) && { battleTeam: { 0: 102 } }),
              },
            };
          writes.push(command);
          return { success: true };
        },
        { teamId: 1, heroes: [{ position: 0, heroId: 101 }] },
        { teamId: 1, heroes: [{ position: 0, heroId: 102 }] },
        1,
      ),
      /请重新同步/,
    );
    assert.deepEqual(writes, ["hero_gointobattle"]);
  }
});

test("lineup restore requires a fresh preview, checks ownership and verifies each move", async (t) => {
  let team: Record<number, number> = { 0: 20, 2: 10, 4: 30 };
  let active = 1,
    owned = false,
    ignore = false;
  const changes: string[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async sendCommand(_, request) {
      const { command, payload } = request;
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: unknown = {};
      switch (command) {
        case "presetteam_getinfo":
          data = {
            presetTeamInfo: {
              useTeamId: active,
              presetTeamInfo: {
                1: { teamInfo: {} },
                6: {
                  teamInfo: Object.fromEntries(
                    Object.entries(team).map(([position, id]) => [
                      position,
                      { id },
                    ]),
                  ),
                },
              },
            },
          };
          break;
        case "role_getroleinfo":
          data = {
            role: {
              heroes: owned ? { 10: {}, 20: {}, 30: {} } : { 10: {}, 20: {} },
            },
          };
          break;
        case "presetteam_saveteam":
          changes.push(command);
          active = Number(payload?.teamId);
          break;
        case "hero_gointobattle": {
          changes.push(command);
          if (ignore) break;
          const hero = Number(payload?.heroId),
            slot = Number(payload?.slot);
          const other = Object.keys(team).find((p) => team[Number(p)] === hero);
          const original = team[slot];
          if (other !== undefined) {
            if (original) team[Number(other)] = original;
            else delete team[Number(other)];
          }
          team[slot] = hero;
          break;
        }
        case "hero_gobackbattle":
          changes.push(command);
          delete team[Number(payload?.slot)];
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
    username: "Other",
    email: "other@example.org",
  });
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "1", rawToken: key() }),
  );
  const path = "/game/roles/" + id + "/lineups";
  const preset = c.CloudLineupSchema.parse(
    await a.call(path, 200, { teamId: 6, name: "test", scenario: "推图" }),
  );
  assert.deepEqual(
    preset.slots.map((s) => s.slot),
    [1, 3, 5],
  );
  const apply = path + "/" + preset.id + "/apply";
  team = { 0: 10, 1: 40, 2: 20 };
  const prepare = async () => {
    const preview = c.LineupPreviewSchema.parse(
      await a.call(path + "/" + preset.id + "/preview", 200, {
        expectedUpdatedAt: preset.updatedAt,
      }),
    );
    return {
      expected: preview.current,
      preview: {
        expectedUpdatedAt: preview.updatedAt,
        previewHash: preview.previewHash,
      },
    };
  };
  const input = await prepare();
  await b.call(apply, 404, input);
  await a.call(apply, 400);
  await a.call(apply, 409, { ...input, expected: preset.snapshot });
  await a.call(apply, 400, {
    ...input,
    expected: {
      teamId: 6,
      heroes: [input.expected.heroes[0], input.expected.heroes[0]],
    },
  });
  await a.call(apply, 409, input);
  assert.equal(changes.length, 0);
  owned = true;
  ignore = true;
  await a.call(apply, 409, await prepare());
  assert.deepEqual(changes, ["presetteam_saveteam", "hero_gointobattle"]);
  ignore = false;
  const applied = c.TeamsSchema.parse(
    await a.call(apply, 200, await prepare()),
  );
  assert.equal(applied.active, 6);
  assert.deepEqual(applied.items[1], preset.snapshot);
  assert.deepEqual(changes.slice(2), [
    "hero_gointobattle",
    "hero_gointobattle",
    "hero_gobackbattle",
  ]);
  await a.call(apply, 200, await prepare());
  assert.equal(changes.length, 5);
});

test("asset snapshots project known fields, preserve positions and verify optional toy and fish changes", async (t) => {
  let toy = 8,
    artifact = 55,
    pearl = 11;
  const writes: string[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async sendCommand(_, { command, payload }) {
      commands[command as CommandName].payload.parse(payload ?? {});
      let data: unknown = {};
      if (command === "presetteam_getinfo")
        data = {
          presetTeamInfo: {
            useTeamId: 1,
            presetTeamInfo: {
              1: {
                weapon: { weaponId: toy },
                teamInfo: { 0: { heroId: 123, pearlId: pearl } },
              },
            },
          },
        };
      else if (command === "role_getroleinfo")
        data = {
          role: {
            heroes: {
              123: {
                artifactId: artifact,
                equipment: {
                  1: { level: 10, privateField: "hidden", curEnchantUId: 42 },
                },
              },
            },
            pearlMap: { 11: { skillId: 9, artifactId: pearl ? 55 : 0 } },
            artifactBooks: { 33: { artifactId: 55 } },
            legionResearch: { 2: 12 },
            lordWeapon: { 8: { weaponId: 8 } },
          },
        };
      else if (command === "lordweapon_changedefaultweapon") {
        toy = Number(payload?.weaponId);
        writes.push(command);
      } else if (command === "artifact_load") {
        artifact = Number(payload?.itemId);
        pearl = Number(payload?.pearlId);
        writes.push(command);
      } else throw new Error("Unexpected command");
      return { ok: true, command, data };
    },
  };
  const a = await fixture(t, undefined, { adapter })();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "S", rawToken: key() }),
  );
  const path = "/game/roles/" + id + "/lineups";
  const saved = c.CloudLineupSchema.parse(
    await a.call(path, 200, { teamId: 1, name: "test", scenario: "推图" }),
  );
  assert.equal(saved.snapshot?.heroes[0]?.fish, 33);
  assert.equal(saved.snapshot?.heroes[0]?.enchant?.[1], 42);
  assert.ok(!JSON.stringify(saved).includes("hidden"));
  const apply = path + "/" + saved.id + "/apply";
  toy = 1;
  artifact = 0;
  pearl = 0;
  const preview = c.LineupPreviewSchema.parse(
    await a.call(path + "/" + saved.id + "/preview", 200, {
      expectedUpdatedAt: saved.updatedAt,
    }),
  );
  const input = {
    expected: preview.current,
    preview: {
      expectedUpdatedAt: preview.updatedAt,
      previewHash: preview.previewHash,
    },
  };
  const before = c.TeamsSchema.parse(await a.call(apply, 200, input));
  assert.ok(before.assetChecks?.some((a) => a.status === "different"));
  assert.equal(writes.length, 0);
  const restored = c.TeamsSchema.parse(
    await a.call(apply, 200, {
      ...input,
      restoreAssets: true,
    }),
  );
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon", "artifact_load"]);
  assert.equal(restored.assetChecks?.length, 6);
  assert.ok(restored.assetChecks?.every((a) => a.status === "matched"));
});
