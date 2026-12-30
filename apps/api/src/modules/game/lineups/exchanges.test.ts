import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as c from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { account, fixture, key } from "../../../test/client.js";
import { openDatabase } from "../../../db/client.js";
import { gameOperations, scannedRoles } from "../../../db/schema/game.js";

function outfit(level: number, order: number, artifactId: number) {
  return {
    level,
    order,
    artifactId,
    pearlId: 0,
    equipment: Object.fromEntries(
      [1, 2, 3, 4].map((part) => [
        part,
        {
          level: level === 6000 ? 4000 : 1,
          curQuenchId: 0,
          quenchTimes: level === 6000 ? 100 + part : 0,
          quenchAttackExt: 0,
          quenchDefenseExt: 0,
          quenchHpExt: 0,
        },
      ]),
    ),
  };
}
function quenchFields(part: number) {
  return {
    quenchTimes2: 12,
    quenches: {
      1: { colorId: 6, attrId: 10 + part, attrNum: 109 + part, isLocked: true },
      3: {
        colorId: 5,
        attrId: 30 + part,
        attrNum: 80,
        privateField: "not-for-snapshot",
      },
    },
    quenches2: [{ colorId: 4, attrId: 20 + part, attrNum: 43 }],
  };
}
async function setup(t: TestContext, anchors = false) {
  const db = openDatabase(":memory:");
  const writes: string[] = [];
  const pairs: number[][] = [];
  const heroes: Record<number, ReturnType<typeof outfit>> = {
    101: outfit(6000, 19, 61),
    102: outfit(1100, 6, 62),
    103: outfit(900, 5, 0),
    104: outfit(900, 5, 64),
    105: outfit(900, 5, 65),
    106: outfit(1, 0, 0),
    107: outfit(1, 0, 0),
    108: outfit(1, 0, 0),
  };
  const deploy = [101, 102, 103, 104, 105];
  if (anchors)
    for (const part of [1, 2, 3, 4]) {
      Object.assign(heroes[101]!.equipment[part]!, quenchFields(part));
    }
  const books: Record<number, { artifactId: number }> = {
    81: { artifactId: 61 },
    82: { artifactId: 62 },
    84: { artifactId: 64 },
    85: { artifactId: 65 },
  };
  const state = {
    ignore: false,
    incorrectStats: false,
    changeBeforeSend: false,
    reads: 0,
    beforeSend: undefined as (() => void) | undefined,
    afterExchange: undefined as (() => void) | undefined,
  };
  const swap = (a: number, b: number) => {
    const temp = heroes[a]!;
    heroes[a] = heroes[b]!;
    heroes[b] = temp;
  };
  const client = fixture(t, undefined, {
    db,
    dailyConfigTransport: async () => {
      throw new Error("An exchange requires no level table");
    },
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async sendCommand(_, { command, payload }) {
        let data: unknown = { success: true };
        if (command === "presetteam_getinfo") {
          data = {
            presetTeamInfo: {
              useTeamId: 1,
              presetTeamInfo: { 1: { teamInfo: { ...deploy } } },
            },
          };
        } else if (command === "role_getroleinfo") {
          state.reads++;
          if (state.changeBeforeSend && state.reads === 3)
            heroes[106]!.equipment[1]!.quenchHpExt++;
          if (state.reads === 3) state.beforeSend?.();
          data = {
            role: {
              roleId: 542,
              serverId: 1027,
              gold: 0,
              items: { 1003: 0 },
              battleTeam: { ...deploy },
              heroes: structuredClone(heroes),
              artifactBooks: structuredClone(books),
              pearlMap: {},
            },
          };
        } else {
          writes.push(command);
          if (command !== "hero_exchange")
            throw new Error("Unexpected game write");
          const from = Number(payload?.heroId),
            to = Number(payload?.targetHeroId);
          pairs.push([from, to]);
          if (!state.ignore) swap(from, to);
          state.afterExchange?.();
          if (state.incorrectStats) heroes[to]!.equipment[2]!.quenchHpExt++;
        }
        return { ok: true, command, data };
      },
    },
  });
  const a = await client();
  await a.call("register", 200, account());
  const { id } = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, { name: "A", server: "1", rawToken: key() }),
  );
  db.insert(scannedRoles)
    .values({ roleId: id, gameRoleId: "542", serverId: 1_001_028 })
    .run();
  const base = "/game/roles/" + id + "/lineups";
  const saved = c.CloudLineupSchema.parse(
    await a.call(base, 200, { teamId: 1, name: "旧快照", scenario: "推图" }),
  );
  assert.ok(saved.snapshot?.heroes.every((h) => !h.gearFingerprint));
  // The last interrupted run already restored the five positions. The
  // previously deployed heroes still hold the growth, gear and fish.
  swap(101, 106);
  swap(104, 108);
  swap(105, 107);
  const path = base + "/" + saved.id + "/restore";
  const prepare = async (status = 200) =>
    a.call(path + "/preview", status, {
      expectedUpdatedAt: saved.updatedAt,
    });
  const preview = async () => c.FullLineupPreviewSchema.parse(await prepare());
  const run = async (p: c.FullLineupPreview) => {
    state.reads = 0;
    const input = {
      updatedAt: p.updatedAt,
      previewHash: p.previewHash,
      requestId: randomUUID(),
    };
    await a.call(path, 200, input);
    for (let n = 0; n < 80; n++) {
      const receipt = c.FullLineupReceiptSchema.parse(
        await a.call(
          base + "/restores/" + input.requestId,
          200,
          undefined,
          "GET",
        ),
      );
      if (receipt.status !== "running") {
        assert.deepEqual(await a.call(path, 200, input), receipt);
        return receipt;
      }
      await delay(10);
    }
    throw new Error("Restore did not finish");
  };
  const list = async () =>
    c.LineupsSchema.parse(await a.call(base, 200, undefined, "GET"));
  const current = async () =>
    c.TeamsSchema.parse(await a.call(base + "/current", 200, undefined, "GET"));
  return {
    db,
    state,
    heroes,
    books,
    writes,
    pairs,
    preview,
    prepare,
    run,
    saved,
    list,
    current,
  };
}

test("three previewed direct exchanges recover five positions at zero gold and stones, including identical basic gear", async (t) => {
  const { db, writes, pairs, preview, run, heroes } = await setup(t);
  const p = await preview();
  assert.deepEqual(writes, []);
  const labels = p.stages.find((s) => s.stage === "equipment")!.targets;
  assert.equal(labels.length, 3);
  assert.match(labels[0]!, /无损替换.*106.*101/);
  assert.match(labels[1]!, /108.*104/);
  assert.match(labels[2]!, /107.*105/);
  assert.ok(labels.every((label) => p.notes.includes(label)));
  const result = await run(p);
  assert.equal(result.status, "applied", result.message ?? "");
  assert.deepEqual(pairs, [
    [106, 101],
    [108, 104],
    [107, 105],
  ]);
  assert.deepEqual(writes, Array(3).fill("hero_exchange"));
  assert.equal(heroes[101]!.level, 6000);
  assert.equal(heroes[106]!.level, 1);
  assert.equal(result.stages.find((s) => s.stage === "equipment")?.writes, 3);
  const records = db.select().from(gameOperations).all();
  assert.equal(records.length, 3);
  assert.ok(
    records.every(
      (r) =>
        r.receipt.status === "confirmed" && !r.receipt.preview.costs.length,
    ),
  );
});

test("untrusted fish, mismatched gear or wrong order stop the entire preview without a paid fallback", async (t) => {
  const { heroes, books, writes, prepare } = await setup(t);
  const rejected = async () => {
    const error = c.ApiErrorBodySchema.shape.error.parse(await prepare(409));
    assert.match(error.message, /无法唯一匹配.*不会自动升级/);
  };
  heroes[107]!.artifactId = 64;
  await rejected();
  heroes[107]!.artifactId = 65;
  books[99] = { artifactId: 61 };
  await rejected();
  delete books[99];
  heroes[106]!.order--;
  await rejected();
  heroes[106]!.order++;
  heroes[106]!.equipment[1]!.quenchAttackExt++;
  await rejected();
  assert.deepEqual(writes, []);
});

test("a drift between preview and commit, or within a single exchange quote, cannot substitute a source", async (t) => {
  const { heroes, state, writes, preview, run } = await setup(t);
  const p = await preview();
  heroes[106]!.equipment[4]!.level--;
  assert.equal((await run(p)).status, "rejected");
  heroes[106]!.equipment[4]!.level++;
  state.changeBeforeSend = true;
  const stopped = await run(await preview());
  assert.equal(stopped.status, "rejected");
  assert.equal(stopped.pending, null);
  assert.deepEqual(writes, []);
});

for (const failure of ["ignore", "incorrectStats"] as const)
  test(
    "a failed exchange readback prevents retries, later swaps and paid upgrades: " +
      failure,
    async (t) => {
      const { state, writes, preview, run } = await setup(t);
      state[failure] = true;
      const stopped = await run(await preview());
      assert.equal(stopped.status, "interrupted");
      assert.match(stopped.pending ?? "", /无损替换/);
      assert.deepEqual(writes, ["hero_exchange"]);
    },
  );

test("a new snapshot records sparse dual-face lines, survives one reroll and never pays to recreate the hero", async (t) => {
  const { heroes, pairs, saved, list, current, writes, preview, run } =
    await setup(t, true);
  const anchors = saved.snapshot?.heroes[0]?.equipmentAnchors;
  assert.deepEqual(
    anchors?.[1]?.primary?.map((l) => l.slot),
    [1, 3],
  );
  assert.deepEqual(anchors?.[2]?.secondary, [
    { slot: 0, colorId: 4, attrId: 22, attrNum: 43 },
  ]);
  assert.equal(anchors?.[3]?.primary?.[0]?.isLocked, true);
  assert.ok(!JSON.stringify(saved).includes("not-for-snapshot"));
  const piece = heroes[106]!.equipment[2]!;
  piece.quenchTimes++;
  piece.quenchAttackExt++;
  const changed = quenchFields(2);
  changed.quenches[3].attrNum++;
  Object.assign(piece, changed);
  assert.deepEqual((await list()).items[0], saved);
  const p = await preview();
  assert.match(
    p.notes.join("\n"),
    /无损替换.*106.*101.*红 4 条、橙 3 条.*部位 2 有 1 条洗练变化/,
  );
  assert.equal(writes.length, 0);
  const result = await run(p);
  assert.equal(result.status, "applied", result.message ?? "");
  assert.equal(writes.length, 3);
  assert.deepEqual(pairs[0], [106, 101]);
  assert.equal(
    (await current()).items[0]?.heroes[0]?.equipmentAnchors?.[2]?.primary?.[1]
      ?.attrNum,
    81,
  );
  assert.equal(
    (await list()).items[0]?.snapshot?.heroes[0]?.equipmentAnchors?.[2]
      ?.primary?.[1]?.attrNum,
    80,
  );
  const again = await preview();
  assert.match(again.notes.join(" "), /仍持有目标装备/);
  assert.ok(!again.stages.some((row) => row.stage === "equipment"));
});

test("a unique match survives a counter change or a moved fish, but does not hide a new holder", async (t) => {
  const { heroes, writes, preview, run } = await setup(t, true);
  heroes[106]!.equipment[1]!.quenchTimes++;
  heroes[106]!.artifactId = 0;
  heroes[109] = outfit(1, 0, 61);
  const p = await preview();
  assert.match(p.notes.join(" "), /部位 1 洗练次数.*鱼灵现由.*109/);
  heroes[109]!.artifactId = 0;
  const receipt = await run(p);
  assert.equal(receipt.status, "rejected");
  assert.deepEqual(writes, []);
});

test("a change to the reserve face must be backed by that face's own counter", async (t) => {
  const { heroes, preview, prepare, writes } = await setup(t, true);
  const changed = quenchFields(3);
  changed.quenches2[0]!.attrNum++;
  Object.assign(heroes[106]!.equipment[3]!, changed);
  await prepare(409);
  Object.assign(heroes[106]!.equipment[3]!, { quenchTimes2: 13 });
  assert.match(
    (await preview()).notes.join(" "),
    /部位 3 有 1 条洗练变化（第 2 面槽 0）/,
  );
  assert.deepEqual(writes, []);
});

test("identical color totals alone, moved lines, missing faces and ambiguous sets are not swap authorization", async (t) => {
  const { heroes, prepare, writes } = await setup(t, true);
  const old = structuredClone(heroes[106]!);
  async function stop(pattern: RegExp) {
    const error = c.ApiErrorBodySchema.shape.error.parse(await prepare(409));
    assert.match(error.message, pattern);
    heroes[106] = structuredClone(old);
  }
  heroes[109] = structuredClone(old);
  heroes[109]!.artifactId = 0;
  await stop(/同时匹配.*无法唯一确认/);
  delete heroes[109];
  for (const part of [1, 2, 3, 4]) {
    const attrs = quenchFields(part);
    attrs.quenches[1].attrId += 300;
    Object.assign(heroes[106]!.equipment[part]!, attrs);
  }
  await stop(/无法唯一匹配/);
  Reflect.deleteProperty(heroes[106]!.equipment[1]!, "quenches2");
  await stop(/无法唯一匹配/);
  const q = quenchFields(1);
  Object.assign(heroes[106]!.equipment[1]!, {
    quenches: { 2: q.quenches[1], 3: q.quenches[3] },
  });
  await stop(/无法唯一匹配/);
  heroes[106]!.equipment[1]!.quenchTimes++;
  heroes[106]!.equipment[2]!.quenchTimes++;
  await stop(/无法唯一匹配/);
  heroes[106]!.equipment[1]!.quenchTimes--;
  await stop(/无法唯一匹配/);
  assert.deepEqual(writes, []);
});

test("the candidate set is checked again before the first byte and both faces are checked after a swap", async (t) => {
  const { state, heroes, writes, run, preview } = await setup(t, true);
  const p = await preview();
  state.beforeSend = () => {
    heroes[109] = structuredClone(heroes[106]!);
    heroes[109]!.artifactId = 0;
  };
  assert.equal((await run(p)).status, "rejected");
  assert.equal(writes.length, 0);
  state.beforeSend = undefined;
  delete heroes[109];
  state.afterExchange = () => {
    const other = quenchFields(1);
    other.quenches2[0]!.attrNum++;
    Object.assign(heroes[101]!.equipment[1]!, other);
  };
  const stopped = await run(await preview());
  assert.equal(stopped.status, "interrupted");
  assert.match(stopped.pending ?? "", /无损替换/);
  assert.deepEqual(writes, ["hero_exchange"]);
});
