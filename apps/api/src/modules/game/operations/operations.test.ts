import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import { roleOperationCommands } from "@xyzw/protocol";
import { account, key } from "../../../test/client.js";
import {
  examples,
  example,
  confirmation,
  setupOperations,
} from "../../../test/gameOperations.js";
import { auditLogs } from "../../../db/schema/auth.js";
import { gameOperations, operations, scannedRoles } from "../../../db/schema/game.js";
import { interruptPendingOperations } from "./service.js";

test("every reviewed mutation is reachable through one typed action and no extra command is exposed", () => {
  assert.equal(examples.length, 23);
  assert.deepEqual(
    examples.map((e) => e.operation.kind).sort(),
    Object.keys(c.gameOperationCatalog).sort(),
  );
  assert.deepEqual(
    examples.map((e) => e.command).sort(),
    Object.keys(roleOperationCommands).sort(),
  );
});

for (const sample of examples) {
  test(
    "preview, confirm, observe, recover once and verify " + sample.command,
    async (t) => {
      const { ready, execute, get, verify, state, db, a, base, id } =
        await setupOperations(t, sample);
      const p = await ready();
      assert.equal(p.roleId, id);
      assert.equal(p.gameRoleId, "542");
      assert.equal(p.operation.kind, sample.operation.kind);
      assert.ok(p.changes.length > 0);
      assert.deepEqual(state.writes, []);
      assert.equal(db.select().from(operations).all().length, 0);
      const r = await execute(p);
      assert.equal(r.status, "confirmed", sample.command + " " + r.reason);
      assert.equal(r.evidence?.matches, true);
      assert.deepEqual(state.writes, [
        { command: sample.command, payload: sample.payload },
      ]);
      assert.ok(state.sentPending);
      const before = state.calls.length;
      assert.deepEqual(await execute(p), r);
      assert.deepEqual(await get(p.requestId), r);
      assert.deepEqual(await a.call(base, 200, undefined, "GET"), {
        roleId: id,
        items: [r],
      });
      assert.equal(state.calls.length, before);
      const evidence = await verify(p.requestId);
      assert.ok(evidence.evidence.matches);
      assert.equal(evidence.requestId, p.requestId);
      assert.equal(state.writes.length, 1);
      const logs = c.OperationLogsSchema.parse(
        await a.call(
          "/tasks/roles/" + id + "/operation-logs?batchId=" + p.requestId,
          200,
          undefined,
          "GET",
        ),
      );
      assert.equal(logs.items.length, 1);
      assert.equal(logs.items[0]?.receipt.command, sample.command);
      assert.equal(logs.items[0]?.action, sample.operation.kind);
      assert.equal(logs.items[0]?.receipt.status, "responded");
      const audits = db.select().from(auditLogs).all();
      assert.ok(
        audits.some(
          (row) =>
            row.action.endsWith("/operations/execute") && row.status === 200,
        ),
      );
      assert.doesNotMatch(
        JSON.stringify([audits, r, evidence, logs]),
        /hidden-game-details|binding|encrypted|pearlSkillStorage|poolRewards/,
      );
    },
  );
}

test("all six endpoints enforce owner, authentication, CSRF, validated inputs and an OpenAPI route", async (t) => {
  const { a, client, base, id, ready, state, add, execute } =
    await setupOperations(t);
  const guest = await client(),
    other = await client();
  await other.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const second = await add("Alternate");
  const p = await ready();
  const input = confirmation(p);
  const { paths } = (await a.app.inject("/api/v1/openapi.json")).json<{
    paths: Record<string, Record<string, unknown>>;
  }>();
  const root = "/api/v1/game/roles/{roleId}/operations";
  for (const [method, suffix, payload] of [
    ["GET", "", undefined],
    ["GET", "/" + p.requestId, undefined],
    ["POST", "/options", { section: "heroes" }],
    ["POST", "/preview", { operation: p.operation }],
    ["POST", "/execute", input],
    ["POST", "/" + p.requestId + "/verify", {}],
  ] as const) {
    const path = base + suffix;
    assert.ok(
      paths[root + suffix.replace(p.requestId, "{requestId}")]?.[
        method.toLowerCase()
      ],
    );
    await guest.call(path, 401, payload, method);
    await other.call(path, 404, payload, method);
    if (method === "POST") {
      const denied = await a.app.inject({
        url: "/api/v1" + path,
        method,
        cookies: a.cookies,
        payload,
      });
      assert.equal(denied.statusCode, 403);
      assert.equal(denied.headers["cache-control"], "no-store");
    }
  }
  await a.call(base + "/execute", 400, { ...input, confirm: false });
  await a.call(base + "/execute", 400, { ...input, acceptedRisk: "change" });
  await a.call(base + "/execute", 400, {
    ...input,
    command: "evotower_buyenergy",
  });
  await a.call(base + "/execute", 409, { ...input, acceptedCosts: [] });
  await a.call(base + "/execute", 409, { ...input, expectedGameRoleId: "777" });
  await a.call(base + "/execute", 409, {
    ...input,
    operation: { kind: "tower.buyEnergy", energy: 4 },
  });
  await a.call(base.replace(id, second) + "/execute", 409, input);
  await a.call(base + "/" + p.requestId, 404, undefined, "GET");
  assert.equal(state.connections, 1);
  assert.deepEqual(state.writes, []);
  const receipt = await execute(p);
  assert.equal(receipt.status, "confirmed");
  await a.call(
    base.replace(id, second) + "/" + p.requestId,
    404,
    undefined,
    "GET",
  );
  await other.call(base + "/" + p.requestId + "/verify", 404, {});
  await a.call(base + "/" + p.requestId + "/verify", 400, { repeat: true });
  assert.equal(state.writes.length, 1);
});

test("raw commands, invalid selectors and undocumented quantities cannot reach the game adapter", async (t) => {
  const { a, base, state } = await setupOperations(t);
  for (const operation of [
    { kind: "hero_rebirth", heroId: 104 },
    { kind: "hero.rebirth", heroId: 104, payload: {} },
    {
      kind: "hero.setLevels",
      levels: [
        { heroId: 101, level: 9 },
        { heroId: 101, level: 20 },
      ],
    },
    { kind: "hero.setLevels", levels: [] },
    { kind: "hero.exchange", heroId: 101, targetHeroId: 101 },
    { kind: "hero.upgradeLevel", heroId: 101, levels: 7 },
    { kind: "research.reset", type: 1, advanced: true },
    { kind: "tower.buyEnergy", energy: -3 },
    { kind: "camp.replaceReward", index: 10 },
    { kind: "pearl.exchangeSkill", pearlId: 4, targetPearlId: 4 },
    { kind: "equipment.cancelEnchant", heroId: 101, part: 1, face: 2 },
    { kind: "merge.auto", actType: 2 },
  ])
    await a.call(base + "/preview", 400, { operation });
  await a.call(base + "/preview", 429, {
    operation: example("book.upgrade").operation,
  });
  await a.call(base + "/not-a-uuid", 400, undefined, "GET");
  assert.equal(state.connections, 0);
  assert.deepEqual(state.writes, []);
});

test("only a recent preview in the same login family can authorize a mutation, including after credential updates", async (t) => {
  const { a, user, client, ready, base, state, id } = await setupOperations(t);
  const b = await client();
  await b.call("login", 200, {
    identifier: user.username,
    password: user.password,
  });
  const first = await ready();
  await b.call(base + "/execute", 409, confirmation(first));
  const next = await ready();
  await a.call(base + "/execute", 409, confirmation(first));
  t.mock.timers.tick(120001);
  await a.call(base + "/execute", 409, confirmation(next));
  const latest = await ready();
  await a.call("/roles/" + id, 200, { rawToken: key() }, "PATCH");
  await a.call(base + "/execute", 409, confirmation(latest));
  await a.call(base + "/execute", 409, {
    ...confirmation(latest),
    requestId: randomUUID(),
  });
  assert.deepEqual(state.writes, []);
});

test("role, price, configuration version, balance, equipment and daily changes block a pending offer", async (t) => {
  const { a, base, game, state, ready, tables } = await setupOperations(t);
  let p = await ready();
  assert.deepEqual(p.costs, [
    {
      currency: "diamond",
      itemId: null,
      amount: 60,
      balance: 2000,
      allowFree: false,
    },
  ]);
  game.role.diamond--;
  await a.call(base + "/execute", 409, confirmation(p));
  p = await ready();
  state.version = tables.config.COMMIT_ID = "test_v2";
  tables.config.ConstantConf.evoTowerEnergyPrice = 25;
  await a.call(base + "/execute", 409, confirmation(p));
  p = await ready();
  assert.equal(p.costs[0]?.amount, 75);
  game.tower.energy++;
  await a.call(base + "/execute", 409, confirmation(p));
  p = await ready(example("equipment.enchant").operation);
  game.role.heroes[102].equipment[1].curQuenchId = 1;
  await a.call(base + "/execute", 409, confirmation(p));
  p = await ready(example("tower.claimTask").operation);
  game.tower.taskClaimMap["261226"][1] = 1;
  await a.call(base + "/execute", 409, confirmation(p));
  p = await ready();
  game.role.roleId = 346;
  await a.call(base + "/execute", 502, confirmation(p));
  assert.deepEqual(state.writes, []);
});

test("a pending request can be recovered during transport, including concurrent confirms and duplicate requests", async (t) => {
  const { a, base, state, get, ready, execute } = await setupOperations(t);
  const p = await ready();
  let release!: () => void, arrived!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  state.hook = async (command) => {
    if (command === "evotower_buyenergy") {
      arrived();
      await blocked;
    }
  };
  const pending = execute(p);
  await entered;
  try {
    const snapshot = await get(p.requestId);
    assert.equal(snapshot.status, "pending");
    assert.deepEqual(await execute(p), snapshot);
    await a.call(base + "/" + p.requestId + "/verify", 409, {});
    await a.call(base + "/preview", 409, { operation: p.operation });
    assert.equal(state.writes.length, 1);
  } finally {
    release();
  }
  const final = await pending;
  assert.equal(final.status, "confirmed");
  assert.deepEqual(await execute(p), final);
  await a.call(base + "/execute", 409, {
    ...confirmation(p),
    acceptedCosts: [],
  });
  assert.equal(state.writes.length, 1);
});

test("a missing response, failed readback, explicit rejection or mismatched debit never triggers a second attempt", async (t) => {
  const { a, base, game, state, ready, execute, verify, get, db } =
    await setupOperations(t);
  for (const [i, mode] of [
    "drop",
    "breakRead",
    "reject",
    "mismatch",
  ].entries()) {
    const p = await ready();
    if (mode === "mismatch")
      state.apply = ({ tower, role }) => {
        tower.energy += 3;
        role.diamond -= 61;
      };
    else if (mode === "breakRead")
      state.hook = async (cmd) => {
        if (cmd === "evotower_buyenergy") state.breakRead = true;
      };
    else if (mode === "drop" || mode === "reject") state[mode] = true;
    const result = await execute(p);
    assert.equal(result.status, "unconfirmed");
    assert.equal(
      result.reason,
      mode === "mismatch"
        ? "state_mismatch"
        : mode === "breakRead"
          ? "readback_failed"
          : "reply_unconfirmed",
    );
    if (mode === "drop") assert.equal(result.evidence?.matches, true);
    state.drop = state.breakRead = state.reject = false;
    state.hook = async () => {};
    const fresh = await verify(p.requestId);
    assert.equal(fresh.evidence.matches, mode !== "mismatch");
    assert.deepEqual(await get(p.requestId), result);
    assert.deepEqual(await execute(p), result);
    assert.equal(state.writes.length, i + 1);
  }
  assert.equal(
    db.select().from(operations).all()[0]?.receipt.status,
    "unconfirmed",
  );
  assert.ok(
    !JSON.stringify(await a.call(base, 200, undefined, "GET")).includes(
      "hidden-game-details",
    ),
  );
  assert.equal(game.tower.energy, 17);
});

test("recovery after restart marks a reserved write interrupted; the same request never sends again", async (t) => {
  const { db, state, ready, get, execute, verify } = await setupOperations(t);
  const p = await ready(),
    result = await execute(p);
  const pending = c.GameOperationReceiptSchema.parse({
    ...result,
    status: "pending",
    reason: null,
    evidence: null,
    finishedAt: null,
  });
  db.update(gameOperations)
    .set({ pending: true, receipt: pending })
    .where(eq(gameOperations.requestId, p.requestId))
    .run();
  interruptPendingOperations(db);
  interruptPendingOperations(db);
  const recovered = await get(p.requestId);
  assert.equal(recovered.status, "unconfirmed");
  assert.equal(recovered.reason, "interrupted");
  assert.deepEqual(await execute(p), recovered);
  assert.equal((await verify(p.requestId)).evidence.matches, true);
  assert.equal(state.writes.length, 1);
});

test("a revoked session is checked after upstream reads and before reserving or writing", async (t) => {
  const { a, base, state, ready, db } = await setupOperations(t);
  const p = await ready();
  state.hook = async (cmd) => {
    if (cmd === "evotower_getinfo") await a.call("logout");
  };
  await a.call(base + "/execute", 401, confirmation(p));
  assert.equal(state.writes.length, 0);
  assert.equal(db.select().from(gameOperations).all().length, 0);
});

test("malformed or absent pricing never produces a fee-less ready response", async (t) => {
  const { preview, state, tables } = await setupOperations(t);
  state.noTables = true;
  const blocked = await preview();
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.reason, "config_unavailable");
  assert.ok(!("requestId" in blocked));
  state.noTables = false;
  tables.config.ConstantConf.evoTowerEnergyPrice = 0;
  assert.equal((await preview()).status, "blocked");
  assert.equal(state.writes.length, 0);
});

test("wrong day, stale tower season and final seconds are guarded after the last lookup", async (t) => {
  const { tables, ready, preview, state, base, a } = await setupOperations(t);
  tables.config.EvoTowerScheduleConf[20].evoTowerEnd =
    Math.floor(Date.now() / 1000) + 1;
  const p = await ready();
  assert.equal(Date.parse(p.expiresAt) - Date.now(), 2000);
  state.hook = async (cmd) => {
    if (cmd === "evotower_getinfo") t.mock.timers.tick(2000);
  };
  await a.call(base + "/execute", 409, confirmation(p));
  const expired = await preview();
  assert.equal(expired.status, "blocked");
  assert.equal(expired.reason, "outside_window");
  assert.equal(state.writes.length, 0);
});

for (const sample of examples) {
  test("an empty success reply cannot confirm " + sample.command, async (t) => {
    const { ready, state, execute, verify } = await setupOperations(t, sample);
    state.mutate = false;
    const p = await ready(),
      result = await execute(p);
    assert.equal(result.status, "unconfirmed");
    assert.equal(result.reason, "state_mismatch");
    assert.equal(result.evidence?.matches, false);
    assert.equal((await verify(p.requestId)).evidence.matches, false);
    assert.deepEqual(await execute(p), result);
    assert.equal(state.writes.length, 1);
  });
}

test("equipment actions reject occupied slots, ambiguous IDs, weak sources and absent second faces", async (t) => {
  const { game, preview, state } = await setupOperations(t);
  const inspect = (kind: c.GameOperationKind) =>
    preview(example(kind).operation);
  const { role } = game;
  role.enchantMap[71] = 41;
  assert.equal((await inspect("equipment.enchant")).status, "blocked");
  role.enchantMap = {};
  const source = role.heroes[101].equipment[1];
  source.quenches[4]!.colorId = 1;
  assert.equal((await inspect("equipment.enchant")).status, "blocked");
  source.quenches[4]!.colorId = 6;
  role.heroes[103].equipment[1].enchantUId2 = 21;
  assert.equal((await inspect("equipment.enchant")).status, "blocked");
  role.heroes[103].equipment[1].enchantUId2 = 52;
  source.enchantUId2 = 0;
  assert.equal((await inspect("equipment.switchQuench")).status, "blocked");
  role.heroes[101].trumpId2 = 0;
  assert.equal((await inspect("crystal.switch")).status, "blocked");
  role.pearlMap[11].artifactId = 900;
  assert.equal((await inspect("artifact.unload")).status, "blocked");
  role.pearlMap[11].skillId = 0;
  assert.equal((await inspect("pearl.unloadSkill")).status, "blocked");
  role.pearlMap[12].skillId = 0;
  assert.equal((await inspect("pearl.exchangeSkill")).status, "blocked");
  role.pearlSkillStorage[15] = 0;
  assert.equal((await inspect("pearl.replaceSkill")).status, "blocked");
  assert.deepEqual(state.writes, []);
});

test("growth changes stop at level and formation boundaries, require materials and never rebirth a deployed hero", async (t) => {
  const { preview, game, state } = await setupOperations(t);
  const blocked = async (op: c.GameOperation) =>
    assert.equal((await preview(op)).status, "blocked", op.kind);
  await blocked({ kind: "hero.rebirth", heroId: 101 });
  await blocked({ kind: "hero.upgradeLevel", heroId: 101, levels: 50 });
  await blocked({ kind: "hero.upgradeOrder", heroId: 101 });
  await blocked({
    kind: "hero.setLevels",
    levels: [
      { heroId: 101, level: 81 },
      { heroId: 102, level: 60 },
    ],
  });
  await blocked({
    kind: "hero.setLevels",
    levels: [{ heroId: 104, level: 60 }],
  });
  await blocked({
    kind: "hero.setLevels",
    levels: [{ heroId: 101, level: 500 }],
  });
  await blocked({ kind: "hero.exchange", heroId: 101, targetHeroId: 502 });
  game.role.heroes[101].star = 1;
  await blocked({ kind: "book.upgrade", heroId: 101 });
  game.role.items[1003].quantity = 49;
  await blocked({ kind: "hero.upgradeOrder", heroId: 103 });
  game.role.gold = 0;
  await blocked({ kind: "hero.upgradeLevel", heroId: 101, levels: 1 });
  await blocked({ kind: "research.upgrade", mode: "max", researchId: 101 });
  assert.equal(state.writes.length, 0);
});

test("hero star quotes the verified shard ID and refuses uncertain costs or stale balances", async (t) => {
  const sample = example("hero.upgradeStar");
  const { a, base, execute, game, preview, ready, state } =
    await setupOperations(t, sample);
  const hero = game.role.heroes[101];
  const checkBlocked = async (reason: string) => {
    const result = await preview(sample.operation);
    if (result.status !== "blocked") assert.fail("Expected a blocked operation");
    assert.equal(result.reason, reason);
  };
  hero.star = 30;
  await checkBlocked("not_eligible");
  hero.star = 4;
  game.role.items[701].quantity = 7;
  await checkBlocked("insufficient_balance");
  game.role.items[701].quantity = 80;
  hero.maxStar = 31;
  await checkBlocked("config_unavailable");
  hero.maxStar = 30;
  hero.heroFragmentId = 0;
  await checkBlocked("incomplete");
  Reflect.deleteProperty(hero, "heroFragmentId");
  await checkBlocked("incomplete");
  hero.heroFragmentId = 701;
  const quote = await ready(sample.operation);
  assert.deepEqual(quote.costs, [
    { currency: "item", itemId: 701, amount: 8, allowFree: false, balance: 80 },
  ]);
  assert.deepEqual(
    quote.changes.map(({ before, expected }) => [before, expected]),
    [["4", "5"]],
  );
  game.role.items[701].quantity = 81;
  await a.call(base + "/execute", 409, confirmation(quote));
  assert.deepEqual(state.writes, []);
  state.apply = () => hero.star++;
  const nextQuote = await ready(sample.operation);
  const receipt = await execute(nextQuote);
  assert.equal(receipt.status, "unconfirmed");
  assert.equal(receipt.reason, "state_mismatch");
  assert.deepEqual(await execute(nextQuote), receipt);
  assert.equal(state.writes.length, 1);
});

test("a blocked growth preview identifies the missing resource and exact shortfall", async (t) => {
  const { preview, game, state } = await setupOperations(t, example("hero.setLevels"));
  const level = () => preview({ kind: "hero.setLevels", levels: [{ heroId: 101, level: 110 }] });
  game.role.gold = 80;
  const coins = await level();
  assert.equal(coins.status, "blocked");
  assert.equal(coins.reason, "insufficient_balance");
  assert.match(coins.message, /金币库存不足，需要 510，现有 80，还差 430/);
  game.role.gold = 510;
  game.role.items[1003].quantity = 15;
  const stones = await level();
  assert.equal(stones.status, "blocked");
  assert.match(stones.message, /进阶石库存不足，需要 50，现有 15，还差 35/);
  assert.deepEqual(state.writes, []);
});

test("a cross-order batch quotes both currencies before committing one level map", async (t) => {
  const { ready, execute, game, state } = await setupOperations(
    t,
    example("hero.setLevels"),
  );
  const p = await ready({
    kind: "hero.setLevels",
    levels: [{ heroId: 101, level: 110 }],
  });
  assert.deepEqual(
    p.costs.map((c) => [c.currency, c.itemId, c.amount]),
    [
      ["gold", null, 510],
      ["item", 1003, 50],
    ],
  );
  state.apply = ({ role }) => {
    role.gold -= 510;
    role.items[1003].quantity -= 50;
    role.heroes[101].level = 110;
    role.heroes[101].order = 1;
  };
  assert.equal((await execute(p)).status, "confirmed");
  assert.deepEqual(state.writes, [
    { command: "hero_batchsetlevel", payload: { levelMap: { "101": 110 } } },
  ]);
  assert.equal(game.role.heroes[104].level, 55);
});

test("technology uses configured work numbers and verifies exact coin/diamond debits including a free reset", async (t) => {
  const { ready, game, execute, state } = await setupOperations(
    t,
    example("research.reset"),
  );
  const p = await ready();
  assert.deepEqual(
    p.changes.map((c) => c.key),
    ["research.201"],
  );
  assert.equal(p.costs[0]?.allowFree, true);
  state.apply = ({ role }) => {
    role.legionResearch[201] = 0;
  };
  assert.equal((await execute(p)).status, "confirmed");
  assert.equal(game.role.legionResearch[101], 1);
  const one = await ready({
    kind: "research.upgrade",
    researchId: 101,
    mode: "one",
  });
  assert.deepEqual(
    one.costs.map((c) => c.amount),
    [10000, 24],
  );
  state.apply = ({ role }) => {
    role.legionResearch[101] = 2;
    role.gold -= 10000;
    role.items[1014].quantity -= 25;
  };
  const wrong = await execute(one);
  assert.equal(wrong.reason, "state_mismatch");
  assert.equal(wrong.status, "unconfirmed");
  assert.equal(state.writes.length, 2);
});

test("wrong phases, locked boards, outdated tasks and insufficient group participation return no confirmation handle", async (t) => {
  const { game, state, preview } = await setupOperations(t);
  const blocked = async (kind: c.GameOperationKind) => {
    const result = await preview(example(kind).operation);
    assert.equal(result.status, "blocked", kind);
    assert.ok(!("requestId" in result));
  };
  game.camp.club.phase = "250101";
  await blocked("camp.replaceReward");
  game.camp.club.phase = "261221";
  game.camp.siege.roleId = 42;
  await blocked("camp.replaceReward");
  game.role.diamond = 59;
  await blocked("tower.buyEnergy");
  game.tower.taskMap["261226"][1] = 2;
  await blocked("tower.claimTask");
  game.tower.taskMap["261226"][1] = 10;
  game.tower.taskClaimMap["261226"][1] = 1;
  await blocked("tower.claimTask");
  delete game.members.memberScores["21"];
  await blocked("tower.claimPrivilege");
  game.members.legionId = 91;
  await blocked("tower.claimPrivilege");
  game.board.costTotalCnt = 4;
  await blocked("merge.claimCost");
  game.board.gridMap[0][0].isLock = true;
  await blocked("merge.auto");
  game.board.gridMap[0][0].isLock = false;
  game.board.taskMap[251212207] = 0;
  await blocked("merge.auto");
  assert.deepEqual(state.writes, []);
});
test("auto merge requires conserved item units and never follows a failed merge with an open or a manual merge", async (t) => {
  const { state, ready, execute } = await setupOperations(
    t,
    example("merge.auto"),
  );
  const p = await ready();
  state.apply = ({ board }) => {
    board.gridMap[0][0].gridItemId = 0;
  };
  const bad = await execute(p);
  assert.equal(bad.status, "unconfirmed");
  assert.equal(state.writes.length, 1);
  assert.deepEqual(
    state.writes.map((r) => r.command),
    ["mergebox_automergeitem"],
  );
});

test("the action expires at the Shanghai day boundary and cannot be checked against the next day's claim reset", async (t) => {
  const { state, base, a, ready, execute } = await setupOperations(
    t,
    example("tower.claimTask"),
  );
  // Move the fixture to the day's end before issuing a fresh workbench session.
  t.mock.timers.tick(10 * 3600000 - 2000);
  await a.call("refresh");
  const p = await ready();
  assert.equal(Date.parse(p.expiresAt) - Date.now(), 2000);
  const receipt = await execute(p);
  assert.equal(receipt.status, "confirmed");
  t.mock.timers.tick(2000);
  await a.call(base + "/" + p.requestId + "/verify", 409, {});
  assert.deepEqual(await execute(p), receipt);
  assert.equal(state.writes.length, 1);
});

test("a configuration change during the final inventory read aborts before a reservation", async (t) => {
  const { state, base, a, db, ready } = await setupOperations(t);
  const p = await ready();
  state.hook = async (cmd) => {
    if (cmd === "evotower_getinfo") state.version = "changed_before_write";
  };
  await a.call(base + "/execute", 409, c.confirmGameOperation(p, true));
  assert.equal(state.writes.length, 0);
  assert.equal(db.select().from(gameOperations).all().length, 0);
  await a.call(base + "/execute", 409, c.confirmGameOperation(p, true));
});

test("a reward replacement cannot reuse a preview after a different slot or pool changes", async (t) => {
  const { ready, game, state, base, a } = await setupOperations(
    t,
    example("camp.replaceReward"),
  );
  const p = await ready();
  assert.deepEqual(
    p.costs.map((c) => [c.itemId, c.amount]),
    [[41004, 10]],
  );
  game.camp.siege.poolRewards[0]!.value++;
  await a.call(base + "/execute", 409, confirmation(p));
  const next = await ready();
  game.camp.siege.boxId++;
  await a.call(base + "/execute", 409, confirmation(next));
  assert.equal(state.writes.length, 0);
});

test("a scanned role can use its merged host but cannot change host or explicit slot mid-quote", async (t) => {
  const { game, ready, a, db, id, state, base, execute } = await setupOperations(
    t, example("hero.setLevels"),
  );
  db.insert(scannedRoles).values({
    roleId: id, gameRoleId: String(game.role.roleId), serverId: 1_001_028,
  }).run();
  const profile = Object.assign(game.role, { serverId: 1027 });
  const first = await ready();
  profile.serverId = 1026;
  await a.call(base + "/execute", 409, confirmation(first));
  profile.serverId = 1027;
  const second = await ready();
  for (const delta of [
    { roleId: 543 }, { serverId: 2_001_027 }, { roleIndex: 0 }, { index: 2 },
  ]) {
    const before = { ...profile };
    Object.assign(profile, delta);
    await a.call(base + "/execute", 502, confirmation(second));
    Object.assign(profile, before, { roleIndex: undefined, index: undefined });
  }
  assert.deepEqual(state.writes, []);
  const result = await execute(await ready());
  assert.equal(result.status, "confirmed");
  assert.equal(state.writes.length, 1);
});

test("one role cannot complete a quote for another server while reporting the same role ID", async (t) => {
  const { game, ready, a, state, base } = await setupOperations(t);
  Object.assign(game.role, { serverId: 1_001_028 });
  const p = await ready();
  Object.assign(game.role, { serverId: 2_001_028 });
  await a.call(base + "/execute", 409, confirmation(p));
  assert.equal(state.writes.length, 0);
});

test("inconsistent equipment and unexpected cross-profession resets never yield confirmed results", async (t) => {
  const { state, ready, execute } = await setupOperations(
    t,
    example("artifact.unload"),
  );
  state.apply = ({ role }) => {
    role.heroes[101].artifactId = 0;
    role.heroes[101].pearlId = 0;
  };
  assert.equal((await execute(await ready())).status, "unconfirmed");
  const p = await ready(example("research.reset").operation);
  state.apply = ({ role }) => {
    role.legionResearch[101] = 0;
    role.legionResearch[201] = 0;
  };
  assert.equal((await execute(p)).status, "unconfirmed");
  assert.equal(state.writes.length, 2);
});

test("client contracts reject a forged success, wrong debit, inconsistent free allowance and duplicate quote changes", async (t) => {
  const { ready, execute } = await setupOperations(t);
  const preview = await ready();
  assert.deepEqual(
    c.confirmGameOperation(preview, true),
    confirmation(preview),
  );
  assert.equal(
    c.GameOperationReadySchema.safeParse({
      ...preview,
      costs: [{ ...preview.costs[0], allowFree: true }],
    }).success,
    false,
  );
  assert.equal(
    c.GameOperationReadySchema.safeParse({
      ...preview,
      changes: [...preview.changes, ...preview.changes],
    }).success,
    false,
  );
  const ok = await execute(preview);
  for (const patch of [
    { evidence: null },
    { reason: "readback_failed" },
    { evidence: { ...ok.evidence, values: ["5000"] } },
    { evidence: { ...ok.evidence, balances: [preview.costs[0]!.balance] } },
    { submittedAt: preview.expiresAt },
    { finishedAt: "2025-01-01T00:00:00.000Z" },
  ])
    assert.equal(
      c.GameOperationReceiptSchema.safeParse({ ...ok, ...patch }).success,
      false,
    );
});

test("a stale claim day or contradictory formation metadata cannot authorize a reward, level map or rebirth", async (t) => {
  const { game, preview, state } = await setupOperations(t);
  Object.assign(game.tower, { taskClaimMap: { "261225": { 1: 0 } } });
  assert.equal(
    (await preview(example("tower.claimTask").operation)).status,
    "blocked",
  );
  Object.assign(game.role.heroes[101], { battleTeamSlot: 1 });
  assert.equal(
    (await preview(example("hero.setLevels").operation)).status,
    "blocked",
  );
  Object.assign(game.role, { battleTeam: {} });
  assert.equal(
    (await preview(example("hero.rebirth").operation)).status,
    "blocked",
  );
  assert.equal(state.writes.length, 0);
});

test("pausing or starting a task during a live quote prevents competing writes", async (t) => {
  const { a, state, base, id, ready, db } = await setupOperations(t);
  const p = await ready();
  state.hook = async (cmd) => {
    if (cmd !== "evotower_getinfo") return;
    await a.call("/tasks/" + id + "/run", 409, { modules: ["daily-tasks"] });
    await a.saveSettings(
      "/roles/" + id + "/settings",
      { pausedUntil: new Date(Date.now() + 90000).toISOString() },
    );
  };
  await a.call(base + "/execute", 409, confirmation(p));
  assert.equal(state.writes.length, 0);
  assert.equal(db.select().from(gameOperations).all().length, 0);
});

test("selection lists expose only the necessary targets, never create an authorization or consume one", async (t) => {
  const { a, id, base, game, db, state, ready, execute } =
    await setupOperations(t);
  const p = await ready();
  const read = async (section: c.GameOperationOptionsRequest["section"]) => {
    const result = c.GameOperationOptionsSchema.parse(
      await a.call(base + "/options", 200, { section }),
    );
    assert.equal(result.roleId, id);
    assert.equal(result.gameRoleId, "542");
    assert.equal(section, result.section);
    assert.doesNotMatch(
      JSON.stringify(result),
      /hidden-game-details|requestId|equipment_enchant|enchantUId|enchantMap|credentials|private|gold|diamond/,
    );
    return result;
  };
  game.role.enchantMap[21] = 41;
  const heroes = await read("heroes");
  assert.ok(heroes.section === "heroes");
  assert.equal(heroes.items.find((v) => v.heroId === 101)?.deployed, true);
  assert.equal(heroes.items.find((v) => v.heroId === 104)?.deployed, false);
  assert.deepEqual(heroes.items[0]?.crystals, [17, 73]);
  assert.deepEqual(heroes.items[0]?.equipment?.[0]?.faces, [
    { face: 0, granted: true },
    { face: 1, granted: false },
  ]);
  const pearls = await read("pearls");
  assert.ok(pearls.section === "pearls");
  assert.deepEqual(
    pearls.items.map((r) => r.pearlId),
    [11, 12],
  );
  assert.deepEqual(pearls.storedSkills, [{ skillId: 15, count: 2 }]);
  const research = await read("research");
  assert.ok(research.section === "research");
  assert.deepEqual(
    research.items.find((r) => r.researchId === 201),
    { researchId: 201, type: 4, level: 2, maxLevel: 2 },
  );
  const camp = await read("camp");
  assert.ok(camp.section === "camp");
  assert.deepEqual(camp.items[1], {
    index: 1,
    type: 3,
    itemId: 1011,
    quantity: 12,
  });
  assert.equal(db.select().from(gameOperations).all().length, 0);
  assert.equal(state.writes.length, 0);
  assert.equal((await execute(p)).status, "confirmed");
  assert.equal(state.writes.length, 1);
});

test("selection input and partial upstream state are bounded, unknown skill inventory is distinct from an empty inventory", async (t) => {
  const { a, base, game, state } = await setupOperations(t);
  const path = base + "/options";
  for (const invalid of [
    {},
    { section: "all" },
    { section: "heroes", heroId: 101 },
    { section: "camp", rewardIdx: 0 },
  ])
    await a.call(path, 400, invalid);
  assert.equal(state.connections, 0);
  Object.assign(game.role, { pearlSkillStorage: undefined });
  const pearls = async () =>
    c.GameOperationOptionsSchema.parse(
      await a.call(path, 200, { section: "pearls" }),
    );
  const missing = await pearls();
  assert.ok(missing.section === "pearls");
  assert.equal(missing.storedSkills, null);
  game.role.pearlSkillStorage = { 15: 0 };
  const empty = await pearls();
  assert.ok(empty.section === "pearls");
  assert.deepEqual(empty.storedSkills, []);
  Object.assign(game.role.pearlMap[11], { pearlId: 12 });
  await a.call(path, 502, { section: "pearls" });
  game.camp.siege.roleId = 17;
  await a.call(path, 502, { section: "camp" });
  assert.equal(state.writes.length, 0);
});
