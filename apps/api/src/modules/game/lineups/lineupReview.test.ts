import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { randomUUID } from "node:crypto";
import { setImmediate as next } from "node:timers/promises";
import * as c from "@xyzw/contracts";
import { commands, type CommandName } from "@xyzw/protocol";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { fixture, account, env, key } from "../../../test/client.js";
import { openDatabase } from "../../../db/client.js";
import { lineupApplications } from "../../../db/schema/game.js";
import { createLineupApplications } from "./lineupApplications.js";

async function setup(t: TestContext, crystals = false, quenches = false) {
  const calls: string[] = [],
    writes: string[] = [];
  const state = {
    active: 1,
    toy: 8,
    fish: 55,
    pearl: 11,
    otherFish: 0,
    otherPearl: 0,
    skill: 9,
    pearlBinding: 55,
    missingHero: false,
    missingSlot: false,
    unknownRole: false,
    unknownPearl: false,
    unknownSlot: false,
    duplicate: false,
    missingAssets: false,
    itemId: 55,
    equip: 10,
    tech: 0,
    ignoreToy: false,
    failToy: false,
    ignoreLoad: false,
    locked: false,
    afterToy: false,
    swap: false,
    failLoad: false,
    omitSkill: false,
    duplicateOwner: false,
    crystal: crystals ? { trumpId: 17, trumpId2: 73, curTrump: 1 } : undefined,
    crystalServerId: 1_000_028,
    ignoreCrystal: false,
    failCrystal: false,
    changeCrystalAfterToy: false,
    quench: quenches ? {
      1: { first: "90071992547410011", second: "90071992547410012", face: 0 },
      2: { first: "90071992547410021", second: "90071992547410022", face: 1 },
    } : undefined,
    quenchDuplicate: false,
    ignoreQuench: false,
    changeQuenchAfterToy: false,
    onRead: undefined as (() => Promise<void>) | undefined,
    onToy: undefined as (() => Promise<void>) | undefined,
    onDisconnect: undefined as (() => void) | undefined,
  };
  function clear() {
    state.toy = 2;
    state.fish = 0;
    state.pearl = 0;
    state.pearlBinding = 0;
  }
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    async disconnect() {
      state.onDisconnect?.();
    },
    getStatus: () => "disconnected",
    async connect() {
      calls.push("connect");
    },
    async sendCommand(_, request) {
      const { command, payload } = request;
      commands[command as CommandName].payload.parse(payload ?? {});
      calls.push(command);
      let data: unknown = {};
      switch (command) {
        case "presetteam_getinfo": {
          const slot = {
            heroId: 101,
            ...(!state.unknownSlot && { pearlId: state.pearl }),
          };
          const second = { heroId: 102, pearlId: state.otherPearl };
          data = {
            presetTeamInfo: {
              useTeamId: state.active,
              presetTeamInfo: {
                ...(!state.missingSlot && {
                  1: {
                    locked: state.locked,
                    weapon: { weaponId: state.toy },
                    teamInfo: state.swap
                      ? { 0: second, 1: slot }
                      : { 0: slot, 1: second },
                  },
                }),
                2: { teamInfo: {} },
              },
            },
          };
          break;
        }
        case "role_getroleinfo":
          if (state.onRead) await state.onRead();
          data = {
            role: state.unknownRole
              ? {}
              : {
                  ...((state.crystal || state.quench) && { roleId: 42, serverId: state.crystalServerId }),
                  heroes: {
                    ...(!state.missingHero && {
                      101: {
                        heroId: 101,
                        artifactId: state.fish,
                        ...state.crystal,
                        equipment: {
                          1: {
                            level: state.equip,
                            quenchTimes: 0,
                            curEnchantUId: 37,
                            private: "omit-me",
                          },
                          ...Object.fromEntries(Object.entries(state.quench ?? {}).map(
                            ([part, quench]) => [part, {
                              level: state.equip,
                              curQuenchId: quench.face,
                              enchantUId: quench.first,
                              enchantUId2: quench.second,
                              curEnchantUId: quench.face === 0 ? quench.first : quench.second,
                            }],
                          )),
                        },
                      },
                    }),
                    102: { artifactId: state.otherFish },
                    103: {
                      artifactId: state.duplicateOwner ? 55 : 0,
                      ...(state.quenchDuplicate && state.quench && {
                        equipment: { 1: { enchantUId: state.quench[1].first } },
                      }),
                    },
                  },
                  lordWeapon: state.missingAssets ? {} : { 8: { weaponId: 8 } },
                  artifactBooks: state.missingAssets
                    ? {}
                    : {
                        33: { artifactId: state.itemId },
                        ...(state.duplicate && {
                          44: { artifactId: state.itemId },
                        }),
                      },
                  ...(!state.unknownPearl && {
                    pearlMap: state.missingAssets
                      ? {}
                      : {
                          11: {
                            ...(!state.omitSkill && { skillId: state.skill }),
                            slotMap: { 1: 0 },
                            artifactId: state.pearlBinding,
                          },
                        },
                  }),
                  legionResearch: { 2: state.tech },
                  private: "omit-me",
                },
          };
          break;
        case "lordweapon_changedefaultweapon":
          writes.push(command);
          if (state.failToy) throw new Error("omit-me");
          if (!state.ignoreToy) state.toy = Number(payload?.weaponId);
          await state.onToy?.();
          if (state.afterToy) state.otherFish = 55;
          if (state.changeCrystalAfterToy && state.crystal)
            state.crystal.trumpId2 = 99;
          if (state.changeQuenchAfterToy && state.quench)
            state.quench[1].second = "90071992547410099";
          break;
        case "artifact_load":
          writes.push(command);
          assert.deepEqual(payload, { heroId: 101, itemId: 55, pearlId: 11 });
          if (state.failLoad) throw new Error("failed");
          if (!state.ignoreLoad) {
            state.fish = 55;
            state.pearl = 11;
            state.pearlBinding = 55;
          }
          break;
        case "trump_change":
          writes.push(command);
          assert.deepEqual(payload, { heroId: 101 });
          assert.ok(state.crystal);
          if (!state.ignoreCrystal) {
            const previous = state.crystal;
            state.crystal = {
              trumpId: previous.trumpId2,
              trumpId2: previous.trumpId,
              curTrump: previous.curTrump === 1 ? 2 : 1,
            };
          }
          if (state.failCrystal) throw new Error("omit-me");
          break;
        case "equipment_changequench": {
          writes.push(command);
          assert.equal(payload?.heroId, 101);
          const part = payload?.part;
          assert.ok((part === 1 || part === 2) && state.quench);
          if (!state.ignoreQuench) state.quench[part].face = 1 - state.quench[part].face;
          break;
        }
        case "hero_gointobattle":
          writes.push(command);
          state.swap = false;
          break;
        case "presetteam_saveteam":
          writes.push(command);
          state.active = Number(payload?.teamId);
          break;
        default:
          throw Error("Unexpected command");
      }
      return { ok: true, command, data };
    },
  };
  const db = openDatabase(":memory:");
  const create = fixture(t, undefined, {
    db,
    adapter,
    env: { ...env(), TASK_CRON_ENABLED: "false" },
  });
  const a = await create(),
    b = await create(),
    guest = await create();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "OtherUser",
    email: "other@example.org",
  });
  const add = async (name = "甲") =>
    c.RoleSummarySchema.parse(
      await a.call("/roles", 200, { name, server: "S1", rawToken: key() }),
    ).id;
  const roleId = await add(),
    base = "/game/roles/" + roleId + "/lineups";
  const save = async () =>
    c.CloudLineupSchema.parse(
      await a.call(base, 200, {
        name: "我的快照",
        scenario: "推图",
        teamId: 1,
      }),
    );
  const saved = await save(),
    path = base + "/" + saved.id,
    read = path + "/preview",
    apply = path + "/apply";
  const body = { expectedUpdatedAt: saved.updatedAt };
  const preview = async () =>
    c.LineupPreviewSchema.parse(await a.call(read, 200, body));
  const input = (p: c.LineupPreview, restoreAssets = true) => ({
    preview: { previewHash: p.previewHash, expectedUpdatedAt: p.updatedAt },
    expected: p.current,
    restoreAssets,
  });
  const run = async (p: c.LineupPreview, restore = true) =>
    c.TeamsSchema.parse(await a.call(apply, 200, input(p, restore)));
  calls.length = 0;
  return {
    a,
    b,
    guest,
    roleId,
    add,
    save,
    base,
    path,
    saved,
    read,
    apply,
    preview,
    input,
    run,
    body,
    calls,
    writes,
    state,
    clear,
    db,
  };
}

test("cloud lineup application returns one durable receipt across concurrent and delayed duplicate requests", async (t) => {
  const { a, b, guest, roleId, path, preview, input, state, writes, calls } = await setup(t);
  state.toy = 2;
  const payload = { ...input(await preview()), requestId: randomUUID() };
  const url = path + "/applications";
  const lookup = `/game/roles/${roleId}/lineups/applications/${payload.requestId}`;
  let unblock!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => { unblock = resolve; });
  const entered = new Promise<void>((resolve) => { started = resolve; });
  t.after(unblock);
  state.onRead = () => {
    started();
    return blocked;
  };
  const first = a.call(url, 200, payload);
  try {
    await entered;
    const count = calls.length;
    const current = c.LineupApplicationReceiptSchema.parse(await a.call(url, 200, payload));
    assert.equal(current.status, "pending");
    assert.deepEqual(await a.call(lookup, 200, undefined, "GET"), current);
    assert.equal(calls.length, count);
    await a.call(url, 409, { ...payload, restoreAssets: false });
    await b.call(lookup, 404, undefined, "GET");
    await guest.call(lookup, 401, undefined, "GET");
  } finally {
    unblock();
  }
  const result = c.LineupApplicationReceiptSchema.parse(await first);
  assert.equal(result.status, "applied");
  assert.deepEqual(result.progress.confirmed, [{ operation: "switch_toy", toyId: 8 }]);
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon"]);
  await a.call(path, 200, undefined, "DELETE");
  const count = calls.length;
  assert.deepEqual(await a.call(lookup, 200, undefined, "GET"), result);
  assert.deepEqual(await a.call(url, 200, payload), result);
  assert.equal(calls.length, count);
});

test("cloud lineup receipt preserves an unacknowledged step and never retries it", async (t) => {
  const { a, roleId, path, preview, input, state, writes, db } = await setup(t);
  state.toy = 2;
  state.failToy = true;
  const payload = { ...input(await preview()), requestId: randomUUID() };
  const url = path + "/applications";
  const lookup = `/game/roles/${roleId}/lineups/applications/${payload.requestId}`;
  const interrupted = c.LineupApplicationReceiptSchema.parse(await a.call(url, 200, payload));
  assert.equal(interrupted.status, "unconfirmed");
  assert.deepEqual(interrupted.progress.unconfirmed, { operation: "switch_toy", toyId: 8 });
  state.failToy = false;
  assert.deepEqual(await a.call(url, 200, payload), interrupted);
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon"]);

  const pending = c.LineupApplicationReceiptSchema.parse({
    ...interrupted, status: "pending", finishedAt: null, failure: null,
  });
  db.update(lineupApplications).set({ pending: true, receipt: pending }).run();
  createLineupApplications(db);
  const recovered = c.LineupApplicationReceiptSchema.parse(await a.call(lookup, 200, undefined, "GET"));
  assert.equal(recovered.status, "unconfirmed");
  assert.equal(recovered.failure?.code, "PROTOCOL_ERROR");
  assert.deepEqual(recovered.progress, interrupted.progress);
  assert.deepEqual(await a.call(url, 200, payload), recovered);
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon"]);
});

test("closing the HTTP request leaves a recoverable receipt for the in-flight lineup step", { timeout: 5000 }, async (t) => {
  const { a, roleId, path, preview, input, state, writes } = await setup(t);
  state.toy = 2;
  const payload = { ...input(await preview()), requestId: randomUUID() };
  const url = path + "/applications";
  const lookup = `/game/roles/${roleId}/lineups/applications/${payload.requestId}`;
  let sent!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { sent = resolve; });
  const disconnected = new Promise<void>((resolve) => { release = resolve; });
  t.after(release);
  state.onDisconnect = release;
  state.onToy = () => {
    sent();
    return disconnected;
  };
  const address = await a.app.listen({ host: "127.0.0.1", port: 0 });
  const controller = new AbortController();
  try {
    const request = fetch(address + "/api/v1" + url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
        cookie: Object.entries(a.cookies).map(([key, value]) => `${key}=${value}`).join("; "),
        "x-csrf-token": a.token,
      },
      body: JSON.stringify(payload),
    });
    await Promise.race([started, request.then(() => assert.fail("Expected in-flight lineup write"))]);
    controller.abort();
    await assert.rejects(request, { name: "AbortError" });
    await disconnected;
    let receipt: c.LineupApplicationReceipt | undefined;
    for (let i = 0; i < 10; i++) {
      await next();
      receipt = c.LineupApplicationReceiptSchema.parse(await a.call(lookup, 200, undefined, "GET"));
      if (receipt.status !== "pending") break;
    }
    assert.equal(receipt?.status, "unconfirmed");
    assert.deepEqual(receipt?.progress.unconfirmed, { operation: "switch_toy", toyId: 8 });
    assert.equal(state.toy, 8);
    assert.deepEqual(await a.call(url, 200, payload), receipt);
    assert.deepEqual(writes, ["lordweapon_changedefaultweapon"]);
  } finally {
    controller.abort();
    release();
  }
});
function item(review: c.LineupReview, key: c.LineupAssetDiff["field"]) {
  const row = review.assets.find((row) => row.field === key);
  assert.ok(row);
  return row;
}
test("a crystal plane is restored only after preview, with the same complete identity and two faces", async (t) => {
  const { a, b, guest, state, preview, input, apply, run, writes, saved } = await setup(t, true);
  const step = { operation: "switch_crystal", heroId: 101, crystalId: 17, face: 1 };
  assert.deepEqual(saved.snapshot?.crystalIdentity, { gameRoleId: "42", serverId: 1_000_028 });
  assert.deepEqual(saved.snapshot?.heroes[0]?.crystal, { activeId: 17, reserveId: 73, face: 1 });
  assert.equal(item(await preview(), "crystal").status, "matched");

  state.crystal = { trumpId: 73, trumpId2: 17, curTrump: 2 };
  const opposite = await preview();
  assert.deepEqual(opposite.steps, [step]);
  const expected = input(opposite);
  await guest.call(apply, 401, expected);
  await b.call(apply, 404, expected);
  const withoutCsrf = await a.app.inject({
    method: "POST", url: "/api/v1" + apply, cookies: a.cookies, payload: expected,
  });
  assert.equal(withoutCsrf.statusCode, 403);
  const malformed = {
    ...expected,
    expected: {
      ...expected.expected,
      heroes: expected.expected.heroes.map((hero) => hero.crystal
        ? { ...hero, crystal: { ...hero.crystal, face: 3 } }
        : hero,
      ),
    },
  };
  await a.call(apply, 400, malformed);
  const placementOnly = await run(opposite, false);
  assert.equal(item(placementOnly.review!, "crystal").reason, "not_requested");
  assert.deepEqual(writes, []);

  state.crystalServerId = 2_000_028;
  await a.call(apply, 409, expected);
  const foreignServer = await preview();
  assert.equal(item(foreignServer, "crystal").reason, "unverified");
  assert.deepEqual(foreignServer.steps, []);
  assert.deepEqual(writes, []);

  state.crystalServerId = 1_000_028;
  const restored = await run(await preview());
  assert.equal(item(restored.review!, "crystal").status, "matched");
  assert.equal(item(restored.review!, "crystal").attempted, true);
  await a.call(apply, 409, expected);
  assert.deepEqual(writes, ["trump_change"]);
});

test("crystal swaps never infer missing or changed assets and stop later steps on an unconfirmed write", async (t) => {
  const { a, state, preview, input, apply, clear, writes } = await setup(t, true);
  state.crystal = { trumpId: 73, trumpId2: 99, curTrump: 2 };
  const replaced = await preview();
  assert.equal(item(replaced, "crystal").reason, "compare_only");
  assert.deepEqual(replaced.steps, []);
  state.crystal = { trumpId: 73, trumpId2: 17, curTrump: 0 };
  const missingFace = await preview();
  assert.equal(item(missingFace, "crystal").reason, "unverified");
  assert.deepEqual(missingFace.steps, []);

  clear();
  state.crystal = { trumpId: 73, trumpId2: 17, curTrump: 2 };
  state.ignoreCrystal = true;
  const p = await preview();
  const error = c.ApiErrorBodySchema.shape.error.parse(await a.call(apply, 502, input(p)));
  const interruption = c.LineupInterruptionSchema.parse(error.details?.[0]);
  assert.deepEqual(interruption.confirmed, [{ operation: "switch_toy", toyId: 8 }]);
  assert.deepEqual(interruption.unconfirmed, { operation: "switch_crystal", heroId: 101, crystalId: 17, face: 1 });
  assert.deepEqual(interruption.remaining, [{ operation: "load_pair", heroId: 101 }]);
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon", "trump_change"]);
});

test("older snapshots never acquire a new crystal action and a lost reply cannot repeat the swap", async (t) => {
  const { a, state, preview, input, run, writes, save, base } = await setup(t);
  state.crystal = { trumpId: 17, trumpId2: 73, curTrump: 1 };
  const legacy = await preview();
  assert.ok(!legacy.assets.some((row) => row.field === "crystal"));
  await run(legacy);
  assert.deepEqual(writes, []);

  const saved = await save();
  const target = base + "/" + saved.id;
  state.crystal = { trumpId: 73, trumpId2: 17, curTrump: 2 };
  const planned = c.LineupPreviewSchema.parse(await a.call(target + "/preview", 200, {
    expectedUpdatedAt: saved.updatedAt,
  }));
  state.failCrystal = true;
  const error = c.ApiErrorBodySchema.shape.error.parse(await a.call(target + "/apply", 502, input(planned)));
  const interruption = c.LineupInterruptionSchema.parse(error.details?.[0]);
  assert.equal(interruption.unconfirmed?.operation, "switch_crystal");
  await a.call(target + "/apply", 409, input(planned));
  assert.deepEqual(writes, ["trump_change"]);
  const live = c.TeamsSchema.parse(await a.call(base + "/current", 200, undefined, "GET"));
  assert.equal(live.items[0]?.heroes[0]?.crystal?.activeId, 17);
});

test("a changed crystal pair after an earlier asset never gets sent", async (t) => {
  const { a, state, preview, input, apply, clear, writes } = await setup(t, true);
  clear();
  state.crystal = { trumpId: 73, trumpId2: 17, curTrump: 2 };
  state.changeCrystalAfterToy = true;
  const p = await preview();
  const error = c.ApiErrorBodySchema.shape.error.parse(await a.call(apply, 409, input(p)));
  const interruption = c.LineupInterruptionSchema.parse(error.details?.[0]);
  assert.deepEqual(interruption.confirmed, [{ operation: "switch_toy", toyId: 8 }]);
  assert.equal(interruption.unconfirmed, null);
  assert.equal(interruption.remaining[0]?.operation, "switch_crystal");
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon"]);
});
test("lineup quench recovery uses the same role, equipment faces and explicitly confirmed steps", async (t) => {
  const { a, state, preview, input, apply, run, writes, saved } = await setup(t, false, true);
  assert.ok(state.quench);
  const step = { operation: "switch_quench", heroId: 101, part: 1, face: 0 };
  const proof = saved.snapshot?.heroes[0]?.quench?.[1];
  assert.match(proof?.pairFingerprint ?? "", /^[0-9a-f]{64}$/);
  for (const instance of Object.values(state.quench).flatMap(({ first, second }) => [first, second]))
    assert.ok(!JSON.stringify(saved).includes(instance));

  state.quench[1].face = 1;
  const opposite = await preview();
  assert.deepEqual(opposite.steps, [step]);
  assert.equal(item(opposite, "quench").reason, "ready");
  const planned = input(opposite);
  assert.equal(item((await run(opposite, false)).review!, "quench").reason, "not_requested");
  assert.deepEqual(writes, []);

  state.crystalServerId = 2_000_028;
  assert.equal(item(await preview(), "quench").reason, "unverified");
  await a.call(apply, 409, planned);
  state.crystalServerId = 1_000_028;
  state.quenchDuplicate = true;
  assert.equal(item(await preview(), "quench").reason, "unverified");
  await a.call(apply, 409, planned);
  state.quenchDuplicate = false;
  const original = state.quench[1].first;
  state.quench[1].first = state.quench[1].second;
  state.quench[1].second = original;
  assert.equal(item(await preview(), "quench").reason, "compare_only");
  await a.call(apply, 409, planned);

  state.quench[1].second = state.quench[1].first;
  state.quench[1].first = original;
  const applied = await run(await preview());
  assert.deepEqual(applied.assetChecks?.filter(({ field }) => field === "quench"), [
    { heroId: 101, field: "quench", part: 1, status: "matched" },
    { heroId: 101, field: "quench", part: 2, status: "matched" },
  ]);
  assert.deepEqual(writes, ["equipment_changequench"]);
});

test("unconfirmed or changed quench faces stop later lineup steps", async (t) => {
  const { a, state, preview, input, apply, clear, writes } = await setup(t, false, true);
  assert.ok(state.quench);
  clear();
  state.quench[1].face = 1;
  state.quench[2].face = 0;
  const first = { operation: "switch_quench", heroId: 101, part: 1, face: 0 };
  const second = { operation: "switch_quench", heroId: 101, part: 2, face: 1 };
  state.ignoreQuench = true;
  const request = input(await preview());
  const error = c.ApiErrorBodySchema.shape.error.parse(await a.call(apply, 502, request));
  const interruption = c.LineupInterruptionSchema.parse(error.details?.[0]);
  assert.deepEqual(interruption.confirmed, [{ operation: "switch_toy", toyId: 8 }]);
  assert.deepEqual(interruption.unconfirmed, first);
  assert.deepEqual(interruption.remaining, [second, { operation: "load_pair", heroId: 101 }]);
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon", "equipment_changequench"]);

  state.toy = 2;
  state.changeQuenchAfterToy = true;
  const changed = c.ApiErrorBodySchema.shape.error.parse(await a.call(apply, 409, input(await preview())));
  const skipped = c.LineupInterruptionSchema.parse(changed.details?.[0]);
  assert.deepEqual(skipped.confirmed, [{ operation: "switch_toy", toyId: 8 }]);
  assert.equal(skipped.unconfirmed, null);
  assert.deepEqual(skipped.remaining, [first, second, { operation: "load_pair", heroId: 101 }]);
  assert.deepEqual(writes, [
    "lordweapon_changedefaultweapon", "equipment_changequench", "lordweapon_changedefaultweapon",
  ]);
});
test("C1 preview requires owner, CSRF, saved version and a real captured lineup", async (t) => {
  const { a, b, guest, add, roleId, base, read, apply, body, calls } =
    await setup(t);
  await guest.call(read, 401, body);
  await b.call(read, 404, body);
  await a.call(read.replace(roleId, await add("乙")), 404, body);
  assert.equal(
    (
      await a.app.inject({
        method: "POST",
        url: "/api/v1" + read,
        cookies: a.cookies,
        payload: body,
      })
    ).statusCode,
    403,
  );
  for (const bad of [
    {},
    { expectedUpdatedAt: "bad" },
    { ...body, restoreAssets: true },
    { ...body, roleId: randomUUID() },
  ])
    await a.call(read, 400, bad);
  await a.call(read, 409, { expectedUpdatedAt: "2000-01-01T00:00:00.000Z" });
  await a.call(apply, 400, {
    preview: { ...body, previewHash: "0".repeat(64) },
  });
  await a.call(apply, 400, { restoreAssets: true });
  const draft = c.CloudLineupSchema.parse(
    await a.call(base, 200, {
      name: "草稿",
      scenario: "推图",
      slots: [{ slot: 1, heroName: "甲", roleTag: "主C" }],
    }),
  );
  await a.call(base + "/" + draft.id + "/preview", 409, {
    expectedUpdatedAt: draft.updatedAt,
  });
  assert.deepEqual(calls, []);
});
test("C1 preview compares a single live slot and six bounded asset fields without writes", async (t) => {
  const { preview, roleId, saved, state, calls, writes, clear } =
    await setup(t);
  clear();
  state.active = 2;
  state.swap = true;
  state.equip = 20;
  state.tech = 1;
  const p = await preview();
  assert.equal(p.roleId, roleId);
  assert.equal(p.lineupId, saved.id);
  assert.deepEqual(p.saved, saved.snapshot);
  assert.equal(p.active, 2);
  assert.equal(p.canApply, true);
  assert.equal(p.assetResult, "partial");
  assert.equal(p.assets.length, 6);
  assert.deepEqual(
    p.positions.map((r) => [r.saved, r.current]),
    [
      [101, 102],
      [102, 101],
    ],
  );
  assert.deepEqual(item(p, "equip").current, {
    1: { level: 20, quenchTimes: 0 },
  });
  assert.deepEqual(item(p, "clubTech").saved, { 2: 0 });
  assert.equal(item(p, "enchant").status, "matched");
  assert.equal(item(p, "fish").operation, "load_pair");
  assert.equal(item(p, "pearls").operation, "load_pair");
  assert.equal(item(p, "toyId").operation, "switch_toy");
  assert.deepEqual(p.steps, [
    { operation: "switch_team", teamId: 1 },
    { operation: "deploy_hero", position: 0, heroId: 101 },
    { operation: "switch_toy", toyId: 8 },
    { operation: "load_pair", heroId: 101 },
  ]);
  assert.ok(p.assets.every((x) => !x.attempted));
  assert.deepEqual(calls, [
    "connect",
    "presetteam_getinfo",
    "role_getroleinfo",
  ]);
  assert.deepEqual(writes, []);
  assert.doesNotMatch(JSON.stringify(p), /omit-me|artifactBooks|artifactId/);
  assert.equal((await preview()).previewHash, p.previewHash);
  for (const bad of [
    { assetResult: "matched" },
    { assets: p.assets.slice(1) },
    { positions: [] },
    { current: { ...p.current, teamId: 2 } },
    { assets: [...p.assets, p.assets[0]] },
  ])
    assert.equal(
      c.LineupPreviewSchema.safeParse({ ...p, ...bad }).success,
      false,
    );
});
test("C1 explicit restore activates and moves, loads a pair once, and returns actual state", async (t) => {
  const { preview, run, state, writes, clear, saved } = await setup(t);
  clear();
  state.active = 2;
  state.swap = true;
  const first = await run(await preview(), false);
  assert.deepEqual(writes, ["presetteam_saveteam", "hero_gointobattle"]);
  assert.equal(item(first.review!, "fish").reason, "not_requested");
  assert.equal(first.review?.assetResult, "partial");
  const applied = await run(await preview());
  assert.equal(applied.review?.assetResult, "matched");
  assert.equal(applied.assetChecks?.length, 6);
  assert.ok(applied.review?.assets.every((x) => x.status === "matched"));
  assert.deepEqual(applied.review?.current, saved.snapshot);
  assert.equal(applied.review?.assets.filter((r) => r.attempted).length, 3);
  assert.deepEqual(writes.slice(2), [
    "lordweapon_changedefaultweapon",
    "artifact_load",
  ]);
  await run(await preview());
  assert.equal(writes.length, 4);
});
test("C1 occupied, missing, unknown, conflicting or changed pairs never cause disassembly", async (t) => {
  const { preview, run, state, clear, writes } = await setup(t);
  clear();
  state.toy = 8;
  state.otherFish = 55;
  state.otherPearl = 11;
  state.pearlBinding = 55;
  const busy = await preview();
  for (const key of ["fish", "pearls"] as const) {
    assert.equal(item(busy, key).reason, "occupied");
    assert.equal(item(busy, key).holderHeroId, 102);
  }
  assert.equal((await run(busy)).review?.assetResult, "partial");
  state.otherFish = 0;
  state.otherPearl = 0;
  state.pearlBinding = 0;
  state.duplicate = true;
  assert.equal(item(await preview(), "fish").reason, "ambiguous");
  state.duplicate = false;
  state.missingAssets = true;
  const absent = await preview();
  assert.equal(item(absent, "fish").reason, "missing");
  assert.equal(item(absent, "pearls").reason, "missing");
  state.missingAssets = false;
  state.unknownPearl = true;
  const unknown = await preview();
  assert.equal(item(unknown, "pearls").status, "unavailable");
  assert.equal(item(unknown, "fish").reason, "pair_blocked");
  state.unknownPearl = false;
  state.skill = 7;
  const changed = await preview();
  assert.equal(item(changed, "pearls").reason, "pair_blocked");
  await run(changed);
  state.skill = 9;
  state.unknownSlot = true;
  assert.equal(item(await preview(), "fish").reason, "unverified");
  state.unknownSlot = false;
  state.fish = 71;
  assert.equal(item(await preview(), "fish").reason, "target_occupied");
  state.fish = 55;
  state.duplicateOwner = true;
  assert.equal(item(await preview(), "fish").status, "unavailable");
  assert.deepEqual(writes, []);
});
test("C1 stale previews reject changed availability, item identity, slot, version or expected data before writing", async (t) => {
  const { a, preview, state, input, apply, path, clear, writes } =
    await setup(t);
  clear();
  const p = await preview(),
    body = input(p);
  state.otherFish = 55;
  await a.call(apply, 409, body);
  state.otherFish = 0;
  state.itemId = 56;
  await a.call(apply, 409, body);
  state.itemId = 55;
  state.active = 2;
  await a.call(apply, 409, body);
  state.active = 1;
  state.equip = 12;
  await a.call(apply, 409, body);
  await a.call(apply, 400, { expected: p.current, restoreAssets: true });
  state.equip = 10;
  await a.call(apply, 409, {
    ...body,
    preview: { ...body.preview, previewHash: "0".repeat(64) },
  });
  await a.call(path, 200, { name: "已更新" }, "PATCH");
  await a.call(apply, 409, body);
  assert.deepEqual(writes, []);
});
test("C1 missing heroes, incomplete metadata and missing target slots are distinct", async (t) => {
  const { state, preview, read, body, a, input, apply, writes } =
    await setup(t);
  state.omitSkill = true;
  assert.equal(item(await preview(), "pearls").status, "unavailable");
  state.swap = true;
  state.missingHero = true;
  const missing = await preview();
  assert.equal(missing.canApply, false);
  assert.equal(item(missing, "equip").reason, "hero_missing");
  await a.call(apply, 409, input(missing, false));
  state.unknownRole = true;
  const unknown = await preview();
  assert.equal(unknown.canApply, false);
  assert.equal(unknown.positions[0]?.status, "unverified");
  state.locked = true;
  await a.call(read, 409, body);
  state.locked = false;
  state.missingSlot = true;
  await a.call(read, 409, body);
  assert.deepEqual(writes, []);
});
test("C1 ignored and failed writes stop processing, no retries and no invented success", async (t) => {
  const { a, apply, input, preview, run, state, clear, writes } =
    await setup(t);
  clear();
  state.ignoreToy = true;
  const first = await run(await preview());
  assert.equal(item(first.review!, "toyId").reason, "readback_failed");
  assert.equal(item(first.review!, "fish").reason, "stopped");
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon"]);
  state.ignoreToy = false;
  state.afterToy = true;
  const second = await run(await preview());
  assert.equal(item(second.review!, "fish").reason, "occupied");
  assert.equal(writes.length, 2);
  state.otherFish = 0;
  state.afterToy = false;
  state.ignoreLoad = true;
  const third = await run(await preview());
  assert.equal(item(third.review!, "fish").reason, "readback_failed");
  state.failLoad = true;
  await a.call(apply, 502, input(await preview()));
  assert.deepEqual(writes.slice(2), ["artifact_load", "artifact_load"]);
});
test("C1 a rename during application invalidates the pending operation", async (t) => {
  const { a, apply, path, preview, input, state, clear, writes } =
    await setup(t);
  clear();
  const p = await preview();
  state.onRead = async () => {
    await a.call(path, 200, { name: "新版本" }, "PATCH");
  };
  await a.call(apply, 409, input(p));
  assert.deepEqual(writes, []);
});

test("C1 preview rechecks the version during a read and limits requests before connection", async (t) => {
  const { a, path, preview, read, body, state, calls, writes } = await setup(t);
  for (let i = 0; i < 11; i++) await preview();
  state.onRead = async () => {
    await a.call(path, 200, { name: "更新中的阵容" }, "PATCH");
  };
  await a.call(read, 409, body);
  const count = calls.length;
  await a.call(read, 429, body);
  assert.equal(calls.length, count);
  assert.deepEqual(writes, []);
});
test("C1 an empty toy slot differs from unavailable data, comparison-only differences never schedule writes", async (t) => {
  const { preview, run, state, writes } = await setup(t);
  state.toy = 0;
  state.equip = 0;
  state.tech = 1;
  const live = await preview();
  assert.equal(item(live, "toyId").reason, "ready");
  const review = (await run(live)).review!;
  assert.equal(review.assetResult, "partial");
  for (const key of ["clubTech", "equip"] as const) {
    assert.equal(item(review, key).reason, "compare_only");
    assert.equal(item(review, key).attempted, false);
  }
  assert.deepEqual(writes, ["lordweapon_changedefaultweapon"]);
});

test("C1 inconsistent receipt values cannot be presented as fully matched", async (t) => {
  const { preview, run, state, clear } = await setup(t);
  clear();
  state.tech = 1;
  state.equip = 20;
  const result = await run(await preview());
  assert.equal(result.review?.assetResult, "partial");
  for (const key of [
    "saved",
    "current",
    "items",
    "row",
    "matched",
    "checks",
    "duplicate",
  ]) {
    const bad = structuredClone(result),
      review = bad.review!;
    if (key === "saved") review.saved.toyId = 55;
    if (key === "current") review.current.toyId = 77;
    if (key === "items") bad.items[0]!.toyId = 77;
    if (key === "row") review.assets[0]!.current = 99;
    if (key === "matched") {
      for (const row of review.assets) {
        row.status = "matched";
        row.reason = "matched";
        row.current = row.saved;
      }
      review.assetResult = "matched";
      delete bad.assetChecks;
    }
    if (key === "checks") bad.assetChecks![0]!.status = "different";
    if (key === "duplicate") bad.items.push(bad.items[0]!);
    assert.equal(c.TeamsSchema.safeParse(bad).success, false, key);
  }
});

test("interrupted restoration reports confirmed, pending and unsent steps and never retries an asset", async (t) => {
  const { state, clear, preview, a, apply, input, writes, roleId, saved } =
    await setup(t);
  clear();
  state.active = 2;
  state.swap = true;
  state.failToy = true;
  const plan = await preview();
  const error = c.ApiErrorBodySchema.shape.error.parse(
    await a.call(apply, 502, input(plan)),
  );
  const detail = c.LineupInterruptionSchema.parse(error.details?.[0]);
  assert.equal(detail.roleId, roleId);
  assert.equal(detail.lineupId, saved.id);
  assert.deepEqual(detail.confirmed, plan.steps?.slice(0, 2));
  assert.deepEqual(detail.unconfirmed, plan.steps?.[2]);
  assert.deepEqual(detail.remaining, plan.steps?.slice(3));
  assert.deepEqual(writes, [
    "presetteam_saveteam",
    "hero_gointobattle",
    "lordweapon_changedefaultweapon",
  ]);
  assert.doesNotMatch(JSON.stringify(error), /omit-me|artifactId|itemId/);
  const fresh = await preview();
  assert.deepEqual(fresh.steps, plan.steps?.slice(2));
  assert.equal(writes.length, 3);
});
