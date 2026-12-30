import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as c from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { account, fixture, key } from "../../test/client.js";
import { operationState, operationTables } from "../../test/gameOperations.js";
import { openDatabase } from "../../db/client.js";
import { gameOperations, reports, scannedRoles } from "../../db/schema/game.js";

async function until<T>(read: () => Promise<T>, done: (item: T) => boolean) {
  for (let i = 0; i < 100; i++) {
    const item = await read();
    if (done(item)) return item;
    await delay(25);
  }
  throw new Error("workflow did not finish");
}

test("role series send each battle once, drain the current round on stop and reject unrelated roles", async (t) => {
  let fights = 0;
  let wait: Promise<void> | undefined;
  const client = fixture(t, undefined, {
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        let data: unknown;
        if (command === "role_getroleinfo") data = { role: { roleId: 1 } };
        else if (command === "fight_startlevel") data = { battleVersion: 44 };
        else if (command === "fight_startpvp") {
          fights++;
          if (wait) await wait;
          data = {
            oppositeId: payload?.targetId,
            battleData: { result: { round: 2, isWin: fights % 2 === 1 } },
          };
        } else throw new Error(command);
        return { ok: true, command, data };
      },
    },
  });
  const a = await client(),
    b = await client(),
    guest = await client();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Second",
    email: "second@example.org",
  });
  const role = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "One", server: "1", rawToken: key() }),
  );
  const base = "/game/roles/" + role.id + "/duel-series";
  const input = {
    requestId: randomUUID(),
    selection: { source: "player", targetId: 2, count: 2 },
  };
  const path = base + "/" + input.requestId;
  await guest.call(base, 401, input);
  await b.call(base, 404, input);
  assert.equal(
    (
      await a.app.inject({
        url: "/api/v1" + base,
        method: "POST",
        cookies: a.cookies,
        payload: input,
      })
    ).statusCode,
    403,
  );
  await a.call(base, 400, {
    ...input,
    selection: { ...input.selection, count: 501 },
  });
  await a.call(base, 200, input);
  await a.call(base, 200, input);
  await a.call(base, 409, {
    ...input,
    selection: { ...input.selection, count: 3 },
  });
  const completed = await until(
    async () =>
      c.DuelSeriesSchema.parse(await a.call(path, 200, undefined, "GET")),
    (s) => s.status !== "running",
  );
  assert.equal(completed.status, "completed");
  assert.deepEqual(
    completed.rounds.map((r) => r.outcome),
    ["win", "loss"],
  );
  assert.equal(new Set(completed.rounds.map((r) => r.reportId)).size, 2);
  await b.call(path, 404, undefined, "GET");
  let release!: () => void;
  wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const next = { ...input, requestId: randomUUID() };
  const nextPath = base + "/" + next.requestId;
  await a.call(base, 200, next);
  await until(
    async () => fights,
    (n) => n === 3,
  );
  await a.call(nextPath + "/stop", 200);
  release();
  const stopped = await until(
    async () =>
      c.DuelSeriesSchema.parse(await a.call(nextPath, 200, undefined, "GET")),
    (s) => s.status === "stopped",
  );
  assert.equal(stopped.rounds.length, 1);
  assert.equal(fights, 3);
});

test("one full lineup confirmation restores a collected legacy slot and is scoped and replayable", async (t) => {
  let active = 1,
    hero = 101;
  const writes: string[] = [];
  const client = fixture(t, undefined, {
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        let data: unknown = {};
        if (command === "presetteam_getinfo")
          data = {
            presetTeamInfo: {
              useTeamId: active,
              presetTeamInfo: {
                1: { teamInfo: { 0: { id: 102 } } },
                2: { teamInfo: { 0: { id: hero } } },
              },
            },
          };
        else if (command === "role_getroleinfo")
          data = { role: { heroes: { 101: {}, 102: {} } } };
        else if (command === "presetteam_saveteam") {
          writes.push(command);
          active = Number(payload?.teamId);
        } else if (command === "hero_gointobattle") {
          writes.push(command);
          hero = Number(payload?.heroId);
        } else throw new Error(command);
        return { ok: true, command, data };
      },
    },
  });
  const a = await client(),
    b = await client(),
    guest = await client();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Another",
    email: "another@example.org",
  });
  const role = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "One", server: "1", rawToken: key() }),
  );
  const base = "/game/roles/" + role.id + "/lineups";
  const saved = c.CloudLineupSchema.parse(
    await a.call(base, 200, { teamId: 2, name: "旧阵容", scenario: "推图" }),
  );
  const path = base + "/" + saved.id + "/restore";
  hero = 102;
  const pbody = { expectedUpdatedAt: saved.updatedAt };
  await guest.call(path + "/preview", 401, pbody);
  await b.call(path + "/preview", 404, pbody);
  await a.call(path + "/preview", 400, {});
  const preview = c.FullLineupPreviewSchema.parse(
    await a.call(path + "/preview", 200, pbody),
  );
  assert.deepEqual(writes, []);
  const input = {
    requestId: randomUUID(),
    previewHash: preview.previewHash,
    updatedAt: preview.updatedAt,
  };
  assert.equal(
    (
      await a.app.inject({
        url: "/api/v1" + path,
        cookies: a.cookies,
        method: "POST",
        payload: input,
      })
    ).statusCode,
    403,
  );
  await a.call(path, 200, input);
  const receipt = base + "/restores/" + input.requestId;
  const result = await until(
    async () =>
      c.FullLineupReceiptSchema.parse(
        await a.call(receipt, 200, undefined, "GET"),
      ),
    (r) => r.status !== "running",
  );
  assert.equal(result.status, "applied", result.message ?? "");
  assert.deepEqual(writes, ["presetteam_saveteam", "hero_gointobattle"]);
  assert.deepEqual(await a.call(path, 200, input), result);
  await a.call(path, 409, { ...input, requestId: randomUUID() });
  await a.call(path, 409, { ...input, previewHash: "f".repeat(64) });
  assert.deepEqual(
    result.stages.map((s) => [s.stage, s.writes]),
    [
      ["team", 1],
      ["battle", 1],
    ],
  );
  await b.call(receipt, 404, undefined, "GET");
});

// A direct level change (rather than a transfer) requires the original
// equipment instances to be verifiably on the same hero.
function trackedEquipment() {
  return Object.fromEntries([1, 2, 3, 4].map(part => [part, {
    level: 15, curQuenchId: 0, enchantUId: 1000 + part,
  }]));
}

test("full restoration verifies live growth, technology, crystals and skill swaps with one confirmation", async (t) => {
  const { role } = operationState();
  Object.assign(role.heroes[101], { equipment: trackedEquipment() });
  const tables = operationTables();
  const writes: string[] = [];
  const client = fixture(t, undefined, {
    dailyConfigTransport: async (request) => {
      const table = request.url.pathname
        .split("/")
        .at(-1)
        ?.replace(".json", "");
      if (table !== "level" && table !== "config" && table !== "config_ap")
        throw new Error("unexpected game table");
      return {
        status: 200,
        headers: {},
        body: Buffer.from(JSON.stringify(tables[table])),
      };
    },
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command }) {
        let data: unknown = { success: true };
        if (command === "presetteam_getinfo")
          data = {
            presetTeamInfo: {
              useTeamId: 1,
              presetTeamInfo: {
                1: { teamInfo: { 0: { heroId: 101, pearlId: 11 } } },
              },
            },
          };
        else if (command === "role_getroleinfo")
          data = {
            role: {
              ...structuredClone(role),
              serverId: 1028,
              artifactBooks: { 81: { artifactId: 61 } },
            },
          };
        else if (command === "system_getdatabundlever")
          data = { dataBundleVer: "test_operations" };
        else {
          writes.push(command);
          if (command === "hero_batchsetlevel") {
            role.heroes[101].level = 80;
            role.gold -= 85;
          } else if (command === "legion_research") {
            role.legionResearch[101] = 3;
            role.gold -= 30000;
            role.items[1014].quantity -= 72;
          } else if (command === "trump_change")
            Object.assign(role.heroes[101], {
              trumpId: 17,
              trumpId2: 73,
              curTrump: 1,
            });
          else if (command === "pearl_exchangeskill") {
            role.pearlMap[11].skillId = 9;
            role.pearlMap[12].skillId = 14;
          } else throw new Error(command);
        }
        return { ok: true, command, data };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const player = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "测试",
      server: "1001",
      rawToken: key(),
    }),
  );
  const base = "/game/roles/" + player.id + "/lineups";
  role.legionResearch[101] = 3;
  const saved = c.CloudLineupSchema.parse(
    await a.call(base, 200, { teamId: 1, name: "阵容", scenario: "推图" }),
  );
  assert.deepEqual(saved.snapshot?.heroes[0]?.growth, { level: 80, order: 0 });
  role.heroes[101].level = 75;
  role.legionResearch[101] = 1;
  Object.assign(role.heroes[101], { trumpId: 73, trumpId2: 17, curTrump: 2 });
  role.pearlMap[11].skillId = 14;
  role.pearlMap[12].skillId = 9;
  const path = base + "/" + saved.id + "/restore";
  const prepare = async () =>
    c.FullLineupPreviewSchema.parse(
      await a.call(path + "/preview", 200, {
        expectedUpdatedAt: saved.updatedAt,
      }),
    );
  const run = async (preview: c.FullLineupPreview) => {
    const requestId = randomUUID();
    await a.call(path, 200, {
      requestId,
      previewHash: preview.previewHash,
      updatedAt: saved.updatedAt,
    });
    return until(
      async () =>
        c.FullLineupReceiptSchema.parse(
          await a.call(base + "/restores/" + requestId, 200, undefined, "GET"),
        ),
      (r) => r.status !== "running",
    );
  };
  const stale = await prepare();
  role.heroes[101].level = 77;
  assert.equal((await run(stale)).status, "rejected");
  assert.deepEqual(writes, []);
  role.heroes[101].level = 75;
  const result = await run(await prepare());
  assert.equal(result.status, "applied", JSON.stringify(result));
  assert.deepEqual(writes, [
    "legion_research",
    "hero_batchsetlevel",
    "trump_change",
    "pearl_exchangeskill",
  ]);
  assert.ok(result.stages.every((s) => s.status === "verified"));
  role.heroes[101].level = 75;
  const funded = await prepare();
  assert.match(funded.notes.join(" "), /85 金币、0 进阶石/);
  role.gold = 0;
  const blocked = await run(funded);
  assert.equal(blocked.status, "rejected");
  assert.equal(blocked.pending, null);
  assert.match(blocked.message ?? "", /金币库存不足，需要 85，现有 0，还差 85/);
  const preflight = c.ApiErrorBodySchema.shape.error.parse(
    await a.call(path + "/preview", 409, { expectedUpdatedAt: saved.updatedAt }),
  );
  assert.match(preflight.message, /金币库存不足，需要 85/);
  assert.equal(writes.length, 4);
});

test("merged-server restoration deploys a benched hero before leveling and verifies each write", async (t) => {
  const db = openDatabase(":memory:");
  const tables = operationTables();
  const writes: string[] = [];
  let active = 101, level = 80, gold = 5000;
  let ignorePlacement = false, ignoreLevel = false, inherit = false;
  let changeHostOnQuote = false, host = 1027;
  const client = fixture(t, undefined, {
    db,
    dailyConfigTransport: async ({ url }) => {
      const table = url.pathname.split("/").at(-1)?.replace(".json", "");
      if (table !== "level" && table !== "config") throw new Error("Unknown table");
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(tables[table])) };
    },
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        let data: unknown = { success: true };
        if (command === "presetteam_getinfo") {
          // The old preset already matches the target, even after ignoring a write.
          data = { presetTeamInfo: {
            useTeamId: 1, presetTeamInfo: { 1: { teamInfo: { 0: 101, 1: 102 } } },
          } };
        } else if (command === "role_getroleinfo") {
          data = { role: {
            roleId: 542, serverId: host, lord: { level: 120 }, gold,
            heroes: {
              101: { heroId: 101, level, order: 0, equipment: trackedEquipment(), battleTeamSlot: active === 101 ? 0 : -1 },
              102: { heroId: 102, level: 75, order: 0, battleTeamSlot: 1 },
              103: { heroId: 103, level: 80, order: 0, battleTeamSlot: active === 103 ? 0 : -1 },
            },
            battleTeam: { 0: { heroId: active }, 1: 102 },
          } };
        } else if (command === "system_getdatabundlever") {
          if (changeHostOnQuote) host = 1026;
          data = { dataBundleVer: "test_operations" };
        } else {
          writes.push(command);
          if (command === "hero_gointobattle") {
            assert.deepEqual(payload, { heroId: 101, slot: 0 });
            if (!ignorePlacement) active = 101;
            if (inherit) level = 80;
          } else if (command === "hero_batchsetlevel") {
            assert.equal(active, 101);
            assert.deepEqual(payload, { levelMap: { 101: 80 } });
            if (!ignoreLevel) { level = 80; gold -= 85; }
          } else throw new Error("Unexpected write");
        }
        return { ok: true, command, data };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "合服", server: "1", rawToken: key() }),
  );
  db.insert(scannedRoles).values({ roleId: id, gameRoleId: "542", serverId: 1_001_028 }).run();
  const base = "/game/roles/" + id + "/lineups";
  const saved = c.CloudLineupSchema.parse(
    await a.call(base, 200, { teamId: 1, name: "调级站位", scenario: "推图" }),
  );
  const path = base + "/" + saved.id + "/restore";
  const run = async () => {
    const preview = c.FullLineupPreviewSchema.parse(
      await a.call(path + "/preview", 200, { expectedUpdatedAt: saved.updatedAt }),
    );
    const input = { updatedAt: saved.updatedAt, requestId: randomUUID(), previewHash: preview.previewHash };
    await a.call(path, 200, input);
    const receipt = await until(async () => c.FullLineupReceiptSchema.parse(
      await a.call(base + "/restores/" + input.requestId, 200, undefined, "GET"),
    ), r => r.status !== "running");
    assert.deepEqual(await a.call(path, 200, input), receipt);
    return receipt;
  };
  active = 103;
  level = 75;
  gold = 84;
  const shortage = c.ApiErrorBodySchema.shape.error.parse(
    await a.call(path + "/preview", 409, { expectedUpdatedAt: saved.updatedAt }),
  );
  assert.match(shortage.message, /金币库存不足，需要 85，现有 84，还差 1/);
  assert.deepEqual(writes, []);
  gold = 5000;
  const first = await run();
  assert.equal(first.status, "applied", first.message ?? "");
  assert.deepEqual(writes, ["hero_gointobattle", "hero_batchsetlevel"]);
  assert.ok(first.stages.every((r) => r.status === "verified"));
  assert.equal(db.select().from(gameOperations).all().length, 1);
  assert.equal(gold, 4915);

  active = 103;
  level = 75;
  ignorePlacement = true;
  const stopped = await run();
  assert.equal(stopped.status, "interrupted");
  assert.match(stopped.pending ?? "", /站位|上阵/);
  assert.deepEqual(writes.slice(2), ["hero_gointobattle"]);
  ignorePlacement = false;
  inherit = true;
  assert.equal((await run()).status, "applied");
  assert.deepEqual(writes.slice(3), ["hero_gointobattle"]);
  assert.equal(gold, 4915);
  level = 75;
  changeHostOnQuote = true;
  const drift = await run();
  assert.equal(drift.status, "rejected");
  assert.equal(drift.pending, null);
  assert.match(drift.message ?? "", /角色或区服已变化/);
  assert.equal(writes.length, 4);
  changeHostOnQuote = false;
  host = 1027;
  ignoreLevel = true;
  const unconfirmed = await run();
  assert.equal(unconfirmed.status, "interrupted");
  assert.equal(unconfirmed.pending, "批量调整武将等级");
  assert.deepEqual(writes.slice(4), ["hero_batchsetlevel"]);
});

test("peach sparring verifies the stored opponent roster before sending battles", async (t) => {
  const db = openDatabase(":memory:");
  const battles: number[] = [];
  const client = fixture(t, undefined, {
    db,
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        let data: unknown;
        if (command === "role_getroleinfo") data = { role: { roleId: 1 } };
        else if (command === "fight_startlevel") data = { battleVersion: 1 };
        else if (command === "fight_startpvp") {
          battles.push(Number(payload?.targetId));
          data = {
            oppositeId: payload?.targetId,
            battleData: { result: { isWin: true } },
          };
        } else throw new Error(command);
        return { ok: true, command, data };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const player = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "测试", server: "1", rawToken: key() }),
  );
  const club = (id: string, ids: string[]) => ({
    id,
    name: "俱乐部",
    memberCount: ids.length,
    kills: 0,
    members: ids.map((id) => ({ id, name: "成员", kills: 0 })),
  });
  const report = c.WarReportSchema.parse({
    id: randomUUID(),
    roleId: player.id,
    mode: "peach",
    kind: "standings",
    date: "2026-12-20",
    updatedAt: new Date().toISOString(),
    own: club("12", ["1"]),
    opponent: club("34", ["2", "3"]),
  });
  db.insert(reports)
    .values({
      report,
      id: report.id,
      roleId: player.id,
      mode: "peach",
      foughtAt: report.updatedAt,
    })
    .run();
  const path = "/game/roles/" + player.id + "/duel-series";
  const run = async (targetIds: number[]) => {
    const requestId = randomUUID();
    await a.call(path, 200, {
      requestId,
      selection: {
        source: "peach",
        date: report.date,
        opponentClubId: "34",
        reportId: report.id,
        targetIds,
      },
    });
    return until(
      async () =>
        c.DuelSeriesSchema.parse(
          await a.call(path + "/" + requestId, 200, undefined, "GET"),
        ),
      (s) => s.status !== "running",
    );
  };
  assert.equal((await run([2, 4])).status, "interrupted");
  assert.deepEqual(battles, []);
  assert.equal((await run([2, 3])).status, "completed");
  assert.deepEqual(battles, [2, 3]);
});

test("full lineup unloads current toy with weaponId=0 before equipping target and runs toy before battle", async (t) => {
  let active = 1;
  let hero = 101;
  let lordWeaponId = 8;
  const writes: Array<[string, Record<string, unknown> | undefined]> = [];
  const client = fixture(t, undefined, {
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        let data: unknown = { success: true };
        if (command === "presetteam_getinfo") {
          data = {
            presetTeamInfo: {
              useTeamId: active,
              presetTeamInfo: {
                1: { teamInfo: { 0: { id: 102 } }, weapon: { weaponId: 8 } },
                2: {
                  teamInfo: { 0: { id: hero } },
                  weapon: { weaponId: lordWeaponId },
                },
              },
            },
          };
        } else if (command === "role_getroleinfo") {
          data = {
            role: {
              heroes: { 101: {}, 102: {} },
              lordWeaponId,
              lordWeapon: { 8: { weaponId: 8 }, 9: { weaponId: 9 } },
            },
          };
        } else if (command === "presetteam_saveteam") {
          writes.push([command, payload]);
          active = Number(payload?.teamId);
        } else if (command === "lordweapon_changedefaultweapon") {
          writes.push([command, payload]);
          lordWeaponId = Number(payload?.weaponId);
        } else if (command === "hero_gointobattle") {
          writes.push([command, payload]);
          hero = Number(payload?.heroId);
        } else {
          throw new Error(command);
        }
        return { ok: true, command, data };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const role = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "ToyOrder", server: "1", rawToken: key() }),
  );
  const base = "/game/roles/" + role.id + "/lineups";
  lordWeaponId = 9;
  const saved = c.CloudLineupSchema.parse(
    await a.call(base, 200, { teamId: 2, name: "玩具顺序", scenario: "推图" }),
  );
  lordWeaponId = 8;
  hero = 102;
  const path = base + "/" + saved.id + "/restore";
  const preview = c.FullLineupPreviewSchema.parse(
    await a.call(path + "/preview", 200, { expectedUpdatedAt: saved.updatedAt }),
  );
  assert.deepEqual(
    preview.stages.map((s) => s.stage),
    ["team", "toy", "battle"],
  );
  const requestId = randomUUID();
  await a.call(path, 200, {
    requestId,
    previewHash: preview.previewHash,
    updatedAt: preview.updatedAt,
  });
  const result = await until(
    async () =>
      c.FullLineupReceiptSchema.parse(
        await a.call(base + "/restores/" + requestId, 200, undefined, "GET"),
      ),
    (r) => r.status !== "running",
  );
  assert.equal(result.status, "applied", result.message ?? "");
  assert.deepEqual(writes, [
    ["presetteam_saveteam", { teamId: 2 }],
    ["lordweapon_changedefaultweapon", { weaponId: 0 }],
    ["lordweapon_changedefaultweapon", { weaponId: 9 }],
    ["hero_gointobattle", { heroId: 101, slot: 0 }],
  ]);
});
