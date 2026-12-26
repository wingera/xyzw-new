import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import { arenaFixture, arenaNow, deferred } from "../../../test/arena.js";
import { account } from "../../../test/client.js";
import { arenaRecords, arenaWorkspaces } from "../../../db/schema/arena.js";
import { auditLogs } from "../../../db/schema/auth.js";
import { arenaScoreToday, pruneArenaHistory } from "./store.js";

const entry = {
  key: "90",
  roleId: "90",
  name: "甲",
  lineupType: "吕赵",
  updatedAt: new Date(arenaNow).toISOString(),
};
const prefs: c.UpdateArenaPreferencesRequest = {
  formationId: 6,
  fightCount: 18,
  preferredWinRate: 75,
  skipLineups: ["吕赵"],
  avoidRoleIds: [1],
  avoidHeroIds: [101],
  manualLineups: [entry],
  expectedUpdatedAt: null,
};
const fight = {
  id: 1,
  created: arenaNow / 1000,
  oppositeId: 90,
  isWin: false,
  score: 9,
};

test("arena routes enforce ownership, authentication, CSRF, OpenAPI, bounded inputs and redacted audit", async (t) => {
  const { client, base, a, calls, db } = await arenaFixture(t);
  const guest = await client(),
    b = await client();
  await b.call("register", 200, {
    ...account(),
    email: "second@example.org",
    username: "Second",
  });
  const paths = (await a.app.inject({ url: "/api/v1/openapi.json" })).json<{
    paths: Record<string, object>;
  }>().paths;
  for (const [suffix, method, input] of [
    ["/preferences", "GET", undefined],
    ["/preferences", "PUT", prefs],
    ["/overview", "POST", {}],
    ["/records", "GET", undefined],
    ["/records/sync", "POST", {}],
  ] as const) {
    const path = base + suffix;
    const schema = paths["/api/v1/game/roles/{roleId}/arena" + suffix];
    assert.ok(schema && Object.hasOwn(schema, method.toLowerCase()));
    await guest.call(path, 401, input, method);
    await b.call(path, 404, input, method);
    if (method === "GET") continue;
    const res = await a.app.inject({
      url: "/api/v1" + path,
      method,
      payload: input,
      cookies: a.cookies,
    });
    assert.equal(res.statusCode, 403);
    assert.equal(res.headers["cache-control"], "no-store");
  }
  for (const bad of [
    { fightCount: 101 },
    { preferredWinRate: -1 },
    { formationId: 0 },
    { expectedUpdatedAt: undefined },
    { skipLineups: ["甲", "甲"] },
    { manualLineups: [entry, entry] },
    { manualLineups: [{ ...entry, key: "99" }] },
    { manualLineups: [{ ...entry, key: "name:" }] },
    { manualLineups: [{ ...entry, avatarUrl: "http://localhost/a" }] },
    { avatarUrl: "http://localhost/a" },
  ])
    await a.call(base + "/preferences", 400, { ...prefs, ...bad }, "PUT");
  await a.call(base + "/preferences?roleId=1", 400, undefined, "GET");
  await a.call(base + "/records?sync=true", 400, undefined, "GET");
  await a.call(base + "/overview?refresh=true", 400, {});
  await a.call(base + "/overview", 400, { syncRecords: "true" });
  await a.call(base + "/records/sync", 400, { roleId: 1 });
  assert.deepEqual(calls, []);
  const writes = db
    .select()
    .from(auditLogs)
    .where(
      eq(auditLogs.action, "PUT /api/v1/game/roles/:roleId/arena/preferences"),
    )
    .all();
  assert.ok(writes.some((r) => r.status === 403));
  assert.ok(writes.some((r) => r.status === 400));
  assert.ok(!JSON.stringify(writes).includes("吕赵"));
});

test("arena preferences use independent monotonic revisions across record sync, conflict, trash, restore and region change", async (t) => {
  const { base, a, calls, preferences, sync, records, state, db, id, add } =
    await arenaFixture(t);
  const first = await preferences();
  assert.equal(first.updatedAt, null);
  assert.equal(first.formationId, 1);
  assert.deepEqual(first.skipLineups, ["吕赵", "关羽"]);
  const save = async (body: c.UpdateArenaPreferencesRequest) =>
    c.ArenaPreferencesSchema.parse(
      await a.call(base + "/preferences", 200, body, "PUT"),
    );
  const saved = await save(prefs);
  assert.equal(saved.formationId, 6);
  assert.deepEqual(await preferences(), saved);
  const stale = (await a.call(
    base + "/preferences",
    409,
    prefs,
    "PUT",
  )) as c.ApiErrorBody["error"];
  assert.deepEqual(stale.details, [saved]);
  assert.deepEqual(calls, []);
  state.records = [fight];
  await sync();
  const second = await save({
    ...prefs,
    expectedUpdatedAt: saved.updatedAt,
    fightCount: 1,
  });
  assert.ok(second.updatedAt! > saved.updatedAt!);
  assert.equal((await records()).items.length, 1);
  const other = await add("乙");
  const otherBase = "/game/roles/" + other + "/arena";
  assert.equal(
    c.ArenaPreferencesSchema.parse(
      await a.call(otherBase + "/preferences", 200, undefined, "GET"),
    ).updatedAt,
    null,
  );
  assert.equal(
    c.ArenaRecordsResponseSchema.parse(
      await a.call(otherBase + "/records", 200, undefined, "GET"),
    ).items.length,
    0,
  );
  const path = "/roles/" + id;
  await a.call(path, 200, undefined, "DELETE");
  for (const suffix of ["/preferences", "/records"])
    await a.call(base + suffix, 404, undefined, "GET");
  await a.call(base + "/records/sync", 404, {});
  await a.call(path + "/restore");
  assert.deepEqual(await preferences(), second);
  await a.call(path, 200, { server: "2" }, "PATCH");
  assert.deepEqual(await preferences(), first);
  assert.equal((await records()).updatedAt, null);
  assert.equal(db.select().from(arenaRecords).all().length, 0);
  await save(prefs);
  await sync();
  await a.call(path, 200, undefined, "DELETE");
  await a.call(path + "/permanent", 200, undefined, "DELETE");
  assert.equal(db.select().from(arenaWorkspaces).all().length, 0);
  assert.equal(db.select().from(arenaRecords).all().length, 0);
});

test("arena overview limits enrichment to the top 20 and three concurrent reads, preserves zeroes and filters unsafe portraits", async (t) => {
  const { state, calls, overview, records } = await arenaFixture(t);
  state.tickets = 0;
  state.ranks = Array.from({ length: 24 }, (_, i) => ({
    roleId: i ? i : 77,
    rank: i + 1,
    name: "选手" + i,
    power: i === 1 ? 9007199254740993n : 0,
    headImg: "https://192.168.0.1/a",
    score: 60,
  })).reverse();
  let inflight = 0,
    max = 0;
  state.hooks.role_gettargetteam = async ({ targetId }) => {
    max = Math.max(max, ++inflight);
    await turn();
    inflight--;
    return {
      teamInfo: {
        roleId: targetId === 3 ? 999 : targetId,
        headImg: "https://cdn.example.org/p.jpg",
        team: { 0: { heroId: 103 } },
      },
    };
  };
  state.pool = [
    { roleId: 77 },
    {
      roleId: 12,
      name: "甲",
      heroIds: [103],
      score: 0,
      headImg: "https://intranet.local/a",
    },
  ];
  state.records = [
    { ...fight, oppositeHead: "http://example.org/a" },
    {
      ...fight,
      id: 2,
      score: 9,
      isWin: true,
      oppositeHead: "https://cdn.example.org/p?auth=private",
    },
    { ...fight, id: 3, created: arenaNow - 13 * 3600000 },
  ];
  const result = await overview({
    enrichTopLineups: true,
    syncRecords: true,
    includeCandidates: true,
  });
  assert.deepEqual(calls.slice(0, 4), [
    "role_getroleinfo",
    "presetteam_getinfo",
    "arena_startarea",
    "arena_getarearank",
  ]);
  assert.deepEqual(calls.slice(-2), [
    "arena_getareatarget",
    "arena_getbattlerecord",
  ]);
  assert.deepEqual(state.refresh, [false]);
  assert.deepEqual(state.rankTypes, [0]);
  assert.equal(max, 3);
  assert.equal(calls.filter((c) => c === "role_gettargetteam").length, 19);
  assert.deepEqual(result.self, {
    gameRoleId: "77",
    rank: 3,
    score: 0,
    todayScoreDelta: 0,
    tickets: 0,
    activeTeamId: 2,
  });
  assert.equal(result.activityOpen, true);
  assert.equal(result.rankSource, "area_rank");
  assert.equal(result.rankList.length, 20);
  assert.equal(result.rankList[0]?.isSelf, true);
  assert.equal(result.rankList[0]?.avatarUrl, null);
  assert.equal(result.rankList[1]?.power, "9007199254740993");
  assert.equal(result.rankList[1]?.lineupType, "关羽");
  assert.equal(result.rankList[1]?.avatarUrl, "https://cdn.example.org/p.jpg");
  assert.equal(result.rankList[3]?.lineupType, null);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.score, 0);
  // The private candidate avatar is discarded, then the same player's verified
  // ranking profile supplies its public fallback without another lookup.
  assert.equal(result.candidates[0]?.roleId, "12");
  assert.equal(result.candidates[0]?.avatarUrl, "https://cdn.example.org/p.jpg");
  assert.equal(result.recordsSyncedCount, 3);
  const local = await records();
  assert.ok(local.items.every((r) => r.opponentAvatarUrl === null));
  assert.equal(arenaScoreToday(local.items, arenaNow), 0);
  assert.equal(arenaScoreToday(local.items, arenaNow + 86400000), null);
  assert.equal(arenaScoreToday(local.items, arenaNow - 86400000), -9);
});

test("overview compares current history even when another tab already synced the change", async (t) => {
  const { state, calls, overview, sync, a, base } = await arenaFixture(t);
  state.records = [fight];
  const first = await sync();
  const knownRecordsDigest = createHash("sha256")
    .update(JSON.stringify(first.items)).digest("hex");
  const request = { syncRecords: true, knownRecordsDigest };
  assert.equal((await overview(request)).recordsUnchanged, true);
  state.records = [{ ...fight, score: 0 }];
  await sync();
  const stale = await overview(request);
  assert.equal(stale.recordsSyncedCount, 0);
  assert.equal(stale.recordsUnchanged, undefined);
  assert.equal((await overview()).recordsUnchanged, undefined);
  const count = calls.length;
  await a.call(base + "/overview", 400, { knownRecordsDigest: "invalid" });
  assert.equal(calls.length, count);
});

test("candidate and ranking share one partial profile read per refresh", async (t) => {
  const { state, calls, overview } = await arenaFixture(t);
  state.ranks = [{ roleId: 90, rank: 1 }];
  state.pool = [{ roleId: 90 }];
  await overview({ enrichTopLineups: true, includeCandidates: true });
  assert.equal(calls.filter((c) => c === "role_gettargetteam").length, 1);
});

test("arena rejects unsafe avatar contracts, fallback never mislabels peak data, optional calls stay off", async (t) => {
  const { state, calls, overview, a, base } = await arenaFixture(t);
  for (const url of [
    "http://cdn.example.org/a",
    "https://localhost/a",
    "https://x.local/a",
    "https://10.0.0.1/a",
    "https://127.1/a",
    "https://[::1]/a",
    "https://cd.example.org:8443/a",
    "https://x.example.org/a?private=1",
    "https://user@cdn.example.org/a",
    "https://x.internal/a",
  ])
    assert.ok(!c.ArenaAvatarUrlSchema.safeParse(url).success, url);
  state.area = { phase: 1 };
  state.tickets = undefined;
  state.team = 0;
  state.failRankZero = true;
  state.ranks = [{ roleId: 77, score: 5000, rank: 1 }];
  const result = await overview();
  assert.deepEqual(state.rankTypes, [0, 1]);
  assert.equal(result.rankSource, "peak_fallback");
  assert.deepEqual(result.self, {
    gameRoleId: "77",
    score: 57,
    rank: 12,
    tickets: null,
    activeTeamId: null,
    todayScoreDelta: null,
  });
  assert.equal(result.recordsSyncedCount, null);
  assert.deepEqual(result.candidates, []);
  assert.equal(calls.length, 5);
  state.hooks.arena_getarearank = async () => ({
    rankType: 0,
    list: [{ id: 1 }, { id: 1 }],
  });
  await a.call(base + "/overview", 502, {});
  assert.equal(calls.length, 9);
});

test("arena history merges by id, rejects conflicting identity atomically and retains only the latest 500 within 30 days", async (t) => {
  const { calls, state, records, sync, a, base, db } = await arenaFixture(t);
  assert.deepEqual((await records()).items, []);
  assert.equal(calls.length, 0);
  const day = 86400000;
  state.records = [
    { ...fight, created: arenaNow - 30 * day - 1, id: "expired" },
    { ...fight, created: arenaNow - 30 * day, id: "boundary" },
    { ...fight, created: arenaNow + 1, id: "future" },
    fight,
    {
      ...fight,
      oppositeName: "甲",
      oppositeHead: "https://cdn.example.org/a.png",
    },
  ];
  const first = await sync();
  assert.equal(first.retentionDays, 30);
  assert.equal(first.syncedCount, 2);
  assert.deepEqual(
    first.items.map((v) => v.id),
    ["1", "boundary"],
  );
  assert.equal(first.items[0]?.opponentName, "甲");
  assert.equal(
    first.items[0]?.opponentAvatarUrl,
    "https://cdn.example.org/a.png",
  );
  assert.equal((await sync()).syncedCount, 0);
  state.records = [{ ...fight, score: 0 }];
  const change = await sync();
  assert.equal(change.syncedCount, 1);
  assert.equal(change.items[0]?.scoreDelta, 0);
  assert.equal(change.items[0]?.opponentName, "甲");
  state.records = [
    { ...fight, id: 42 },
    { ...fight, oppositeId: 80 },
  ];
  await a.call(base + "/records/sync", 502, {});
  assert.deepEqual((await records()).items, change.items);
  state.records = Array.from({ length: 530 }, (_, i) => ({
    ...fight,
    id: 100 + i,
    created: arenaNow - i - 1,
  }));
  const capped = await sync();
  assert.equal(capped.syncedCount, 499);
  assert.equal(capped.items.length, 500);
  assert.equal(capped.items.at(-1)?.id, "598");
  assert.equal(db.select().from(arenaRecords).all().length, 500);
  assert.equal((await sync()).syncedCount, 0);
  assert.ok(calls.every((command) => command === "arena_getbattlerecord"));
  const sent = calls.length;
  assert.equal((await records()).items.length, 500);
  assert.equal(sent, calls.length);
  pruneArenaHistory(db, arenaNow + 30 * day + 1);
  assert.deepEqual(db.select().from(arenaRecords).all(), []);
});

test("arena live reads use the same role lease, independent rate limits and pause guard", async (t) => {
  const { a, base, state, calls, id, overview, records } =
    await arenaFixture(t);
  const entered = deferred(),
    release = deferred();
  state.hooks.arena_startarea = async () => {
    entered.release();
    await release.wait;
    return { areaArena: { rank: 2 } };
  };
  const first = overview();
  await entered.wait;
  try {
    await a.call(base + "/records/sync", 409, {});
    await a.call(base + "/overview", 409, {});
    assert.equal((await records()).items.length, 0);
    assert.ok(!calls.includes("arena_getbattlerecord"));
  } finally {
    release.release();
  }
  await first;
  await a.saveSettings("/roles/" + id + "/settings", {
    pausedUntil: new Date(arenaNow + 60000).toISOString(),
  });
  const count = calls.length;
  for (let i = 0; i < 10; i++) await a.call(base + "/overview", 409, {});
  await a.call(base + "/overview", 429, {});
  for (let i = 0; i < 11; i++) await a.call(base + "/records/sync", 409, {});
  await a.call(base + "/records/sync", 429, {});
  assert.equal(calls.length, count);
  for (let i = 0; i < 60; i++)
    await a.call(base + "/preferences", 200, undefined, "GET");
  await a.call(base + "/preferences", 429, undefined, "GET");
});

test("maximal multibyte manual preferences fit the route and concurrent saves have a single winner", async (t) => {
  const { a, base, preferences } = await arenaFixture(t);
  const manualLineups = Array.from({ length: 200 }, (_, i) => {
    const name = "乙".repeat(97) + String(i).padStart(3, "0");
    return {
      ...entry,
      key: "name:" + name,
      roleId: null,
      name,
      lineupType: "吴".repeat(48),
    };
  });
  const body = { ...prefs, manualLineups };
  const results = await Promise.all(
    [1, 2].map((fightCount) =>
      a.app.inject({
        url: "/api/v1" + base + "/preferences",
        method: "PUT",
        cookies: a.cookies,
        headers: { "x-csrf-token": a.token },
        payload: { ...body, fightCount },
      }),
    ),
  );
  assert.deepEqual(results.map((v) => v.statusCode).sort(), [200, 409]);
  const current = await preferences();
  assert.deepEqual(current.manualLineups, manualLineups);
  const failed = results.find((v) => v.statusCode === 409)!;
  assert.deepEqual(c.ApiErrorBodySchema.parse(failed.json()).error.details, [
    current,
  ]);
});

test(
  "a failed enrichment drains concurrent replies before releasing the role and never dispatches late reads",
  { timeout: 5000 },
  async (t) => {
    const { calls, state, a, base } = await arenaFixture(t);
    state.ranks = Array.from({ length: 20 }, (_, i) => ({
      roleId: i + 1,
      rank: i + 1,
    }));
    const entered = deferred(),
      release = deferred();
    let active = 0;
    state.hooks.role_gettargetteam = async ({ targetId }) => {
      if (++active === 3) entered.release();
      await entered.wait;
      if (targetId === 1) throw new Error("simulated transport loss");
      await release.wait;
      return { roleId: targetId };
    };
    const pending = a.call(base + "/overview", 502, {
      enrichTopLineups: true,
      syncRecords: true,
    });
    await entered.wait;
    try {
      await turn();
      await a.call(base + "/records/sync", 409, {});
    } finally {
      release.release();
    }
    await pending;
    assert.equal(calls.filter((v) => v === "role_gettargetteam").length, 3);
    assert.ok(!calls.includes("arena_getbattlerecord"));
    await a.call(base + "/records/sync", 200, {});
  },
);

test("arena record envelopes reject cross-role rows, duplicate IDs and controls in classification text", () => {
  const roleId = "12345678-1234-4234-8234-123456789abc";
  const item: c.ArenaRecordItem = {
    id: "1",
    roleId,
    foughtAt: new Date(arenaNow).toISOString(),
    opponentRoleId: null,
    opponentName: "甲",
    opponentAvatarUrl: null,
    detectedLineupType: null,
    isWin: null,
    scoreDelta: 0,
    source: "game",
    direction: "unknown",
  };
  const response = {
    roleId,
    items: [item],
    updatedAt: item.foughtAt,
    retentionDays: 30,
    syncedCount: 1,
  };
  assert.ok(c.ArenaRecordsSyncResponseSchema.safeParse(response).success);
  assert.ok(
    !c.ArenaRecordsSyncResponseSchema.safeParse({
      ...response,
      items: [item, item],
    }).success,
  );
  assert.ok(
    !c.ArenaRecordsSyncResponseSchema.safeParse({
      ...response,
      items: [{ ...item, roleId: "02345678-1234-4234-8234-123456789abc" }],
    }).success,
  );
  assert.ok(
    !c.ArenaSmartBattleOptionsSchema.safeParse({
      manualLineups: [{ key: "12", lineupType: "a\nb" }],
    }).success,
  );
});
