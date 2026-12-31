import test from "node:test";
import assert from "node:assert/strict";
import type { Ranking, RankingRequest } from "@xyzw/contracts";
import { ApiClientError } from "@/lib/api-client";
import { fetchBattleReportDetail, fetchDuelSummarySvg } from "./api";
import {
  buildRankingRequest,
  createDuelFlowController,
  createOpponentQueryController,
  createRankingQueryController,
  formatDefeatedCount,
  formatDuelResult,
  formatDuelTimeSource,
  formatPowerCompact,
  formatPowerDisplay,
  formatRankDisplay,
  formatRankingError,
  formatScoreDisplay,
  formatTowerProgress,
  isSvgContentType,
  isValidDuelReportForSvg,
  parseSafeDuelTargetId,
  parseSafeSvgFilename,
  validateDuelDetailReport,
  validateOpponentActionResponse,
  validateRankingResponse,
  type DuelFlowState,
  type MatchReport,
  type OpponentQueryState,
  type RankingQueryState,
} from "./rankings";

const ROLE_A = "850330df-171d-497a-a812-8a7317456753";
const ROLE_B = "850330df-171d-497a-a812-8a7317456754";
const REPORT_WIN = "cf490fca-bd64-4380-86dc-b1a7976e1e3f";
const REPORT_UNKNOWN = "52d666c8-2f73-4169-b135-2e1639be217f";
const REPORT_MISSING = "9f510cb7-878b-4514-b267-14560457cec8";

const PEAK_FIXTURE: Ranking = {
  roleId: ROLE_A,
  checkedAt: "2026-12-15T09:17:44.708Z",
  board: "peak",
  items: [
    {
      name: "南风",
      serverId: "503",
      power: "9007199254741003",
      rank: 1,
      score: 1850,
      playerId: "21",
    },
    {
      name: "北川",
      serverId: "501",
      power: null,
      rank: 1,
      score: 1702,
      playerId: "22",
    },
    {
      name: "繁星",
      serverId: "802",
      power: "0",
      rank: 4,
      score: 0,
      playerId: "24",
    },
    {
      name: "余晖",
      serverId: null,
      power: null,
      rank: null,
      score: null,
      playerId: "25",
    },
  ],
};

const TOWER_FIXTURE: Ranking = {
  roleId: ROLE_A,
  checkedAt: "2026-12-15T09:17:44.739Z",
  board: "tower",
  clubId: "7",
  clubName: "月照",
  unmatchedCount: 1,
  items: [
    {
      name: "沉舟",
      serverId: "111",
      power: "9007199254741003",
      playerId: "11",
      progress: { towerId: 42, chapter: 5, floor: 3 },
    },
    {
      name: "风声",
      serverId: null,
      power: "9007199254741002",
      playerId: "14",
      progress: { towerId: 42, chapter: 5, floor: 3 },
    },
    {
      name: "朝雨",
      serverId: "112",
      power: "0",
      playerId: "12",
      progress: { towerId: 0, chapter: 1, floor: 1 },
    },
    {
      name: "朝雨",
      serverId: "115",
      power: null,
      playerId: "13",
      progress: null,
    },
  ],
};

function makeGoldFixture(group: 1 | 2 | 3 | 4 | 5): Ranking {
  const startRank = group * 100 - 99;
  const endRank = group * 100;
  return {
    roleId: ROLE_A,
    checkedAt: "2026-12-15T09:17:44.751Z",
    board: "gold",
    group,
    startRank,
    endRank,
    items: [
      {
        name: `山海${startRank}`,
        serverId: null,
        power: null,
        rank: startRank,
        score: 1000 - startRank,
        clubId: String(40 + startRank),
        alliance: { status: "unknown", hits: [] },
      },
      {
        name: `飞雪${endRank}`,
        serverId: null,
        power: null,
        rank: endRank,
        score: 0,
        clubId: String(50 + endRank),
        alliance: { status: "unknown", hits: [] },
      },
    ],
  };
}

test("B4 lossless duel target ID parsing rejects unsafe big ints, zero, and malformed values", () => {
  assert.equal(parseSafeDuelTargetId("21"), 21);
  assert.equal(parseSafeDuelTargetId(21), 21);
  assert.equal(
    parseSafeDuelTargetId(String(Number.MAX_SAFE_INTEGER)),
    Number.MAX_SAFE_INTEGER
  );
  // 9007199254741003 exceeds Number.MAX_SAFE_INTEGER and cannot be losslessly represented as safe integer
  assert.equal(parseSafeDuelTargetId("9007199254741003"), null);
  assert.equal(parseSafeDuelTargetId("0"), null);
  assert.equal(parseSafeDuelTargetId("-1"), null);
  assert.equal(parseSafeDuelTargetId("021"), null);
  assert.equal(parseSafeDuelTargetId("12.5"), null);
  assert.equal(parseSafeDuelTargetId("abc"), null);
  assert.equal(parseSafeDuelTargetId(""), null);
  assert.equal(parseSafeDuelTargetId(null), null);
  assert.equal(parseSafeDuelTargetId(undefined), null);
});

test("B4 display formatters preserve 0 vs null, lossless power, tower progress, and unknown duel result", () => {
  assert.equal(formatRankDisplay(1), "#1");
  assert.equal(formatRankDisplay(4), "#4");
  assert.equal(formatRankDisplay(null), "未知");

  assert.equal(formatScoreDisplay(0), "0");
  assert.equal(formatScoreDisplay(null), "未知");

  assert.equal(formatPowerDisplay("9007199254741003"), "9007199254741003");
  assert.equal(formatPowerDisplay("0"), "0");
  assert.equal(formatPowerDisplay(null), "未知");

  assert.equal(formatPowerCompact("1500000000000"), "15000.00亿");
  assert.equal(formatPowerCompact("12833420420"), "128.33亿");
  assert.equal(formatPowerCompact("859759506"), "8.60亿");
  assert.equal(formatPowerCompact("125000"), "12.50万");
  assert.equal(formatPowerCompact("9999"), "9999");
  assert.equal(formatPowerCompact("0"), "0");
  assert.equal(formatPowerCompact(null), "未知");

  assert.equal(
    formatTowerProgress({ towerId: 0, chapter: 1, floor: 1 }),
    "第 1 章 第 1 层（ID 0）"
  );
  assert.equal(
    formatTowerProgress({ towerId: 42, chapter: 5, floor: 3 }),
    "第 5 章 第 3 层（ID 42）"
  );
  assert.equal(formatTowerProgress(null), "无匹配成绩");

  assert.deepEqual(formatDuelResult("win"), {
    label: "本方胜",
    shortLabel: "胜",
    tone: "ok",
  });
  assert.deepEqual(formatDuelResult("loss"), {
    label: "本方负",
    shortLabel: "负",
    tone: "danger",
  });
  const unknown = formatDuelResult(null);
  assert.equal(unknown.label, "结果未知");
  assert.equal(unknown.tone, "neutral");
  assert.equal(unknown.label.includes("负"), false);

  assert.equal(formatDuelTimeSource("game"), "游戏时间");
  assert.equal(formatDuelTimeSource("observed"), "采集时间");
  assert.equal(formatDefeatedCount(0), "0 人");
  assert.equal(formatDefeatedCount(null), "未知");
});

test("B4 validateRankingResponse accepts valid boards/groups and rejects role/board/group mismatches", () => {
  assert.equal(
    validateRankingResponse(PEAK_FIXTURE, {
      roleId: ROLE_A,
      request: { board: "peak" },
    }).ok,
    true
  );
  assert.equal(
    validateRankingResponse(TOWER_FIXTURE, {
      roleId: ROLE_A,
      request: { board: "tower" },
    }).ok,
    true
  );

  for (const group of [1, 2, 3, 4, 5] as const) {
    const res = validateRankingResponse(makeGoldFixture(group), {
      roleId: ROLE_A,
      request: { board: "gold", group },
    });
    assert.equal(res.ok, true, `gold group ${group} should pass`);
  }

  // Wrong roleId
  const wrongRole = validateRankingResponse(PEAK_FIXTURE, {
    roleId: ROLE_B,
    request: { board: "peak" },
  });
  assert.equal(wrongRole.ok, false);

  // Wrong board
  const wrongBoard = validateRankingResponse(PEAK_FIXTURE, {
    roleId: ROLE_A,
    request: { board: "server" },
  });
  assert.equal(wrongBoard.ok, false);

  // Wrong gold group
  const wrongGroup = validateRankingResponse(makeGoldFixture(2), {
    roleId: ROLE_A,
    request: { board: "gold", group: 1 },
  });
  assert.equal(wrongGroup.ok, false);

  // Out-of-range rank inside gold group 1
  const outOfRangeGold = validateRankingResponse(
    {
      ...makeGoldFixture(1),
      items: [
        {
          name: "越界俱乐部",
          serverId: null,
          power: null,
          rank: 101,
          score: 500,
          clubId: "99",
          alliance: { status: "unknown", hits: [] },
        },
      ],
    },
    { roleId: ROLE_A, request: { board: "gold", group: 1 } }
  );
  assert.equal(outOfRangeGold.ok, false);

  // Invalid group 6 rejected client-side
  const invalidGroup = validateRankingResponse(makeGoldFixture(1), {
    roleId: ROLE_A,
    request: { board: "gold", group: 6 } as unknown as RankingRequest,
  });
  assert.equal(invalidGroup.ok, false);
});

test("B4 createRankingQueryController: click-only, deduplicated, aborts & discards stale on switch/close/error", async () => {
  const states: RankingQueryState[] = [];
  let calls = 0;
  let abortedSignals = 0;
  const pending: { release?: (value: Ranking) => void } = {};

  const controller = createRankingQueryController({
    initialRoleId: ROLE_A,
    initialRequest: buildRankingRequest("peak"),
    fetchRanking: (_roleId, request, signal) => {
      calls += 1;
      signal.addEventListener("abort", () => {
        abortedSignals += 1;
      });
      if (request.board === "peak") {
        return new Promise<Ranking>((resolve) => {
          pending.release = resolve;
        });
      }
      if (request.board === "server") {
        return Promise.resolve({
          roleId: ROLE_A,
          checkedAt: "2026-12-15T09:17:44.717Z",
          board: "server",
          items: [],
        });
      }
      return Promise.reject(
        new ApiClientError("请求过于频繁", {
          status: 429,
          code: "RATE_LIMITED",
        })
      );
    },
    onStateChange: (next) => states.push(next),
  });

  // Initial idle state — zero network requests
  assert.equal(calls, 0);
  assert.equal(controller.getState().status, "idle");

  // Trigger peak query and deduplicate rapid second click
  const p1 = controller.query({ board: "peak" });
  const p2 = controller.query({ board: "peak" });
  assert.equal(calls, 1);
  assert.equal(controller.getState().status, "loading");
  assert.equal(await p2, false);

  // Switch board while peak is in-flight -> aborts peak and clears state
  controller.setScope(ROLE_A, { board: "server" });
  assert.equal(abortedSignals, 1);
  assert.equal(controller.getState().status, "idle");
  assert.equal(controller.getState().data, null);

  // Late peak resolution must be ignored
  pending.release?.(PEAK_FIXTURE);
  assert.equal(await p1, false);
  assert.equal(controller.getState().status, "idle");
  assert.equal(controller.getState().data, null);

  // Query server empty array -> distinct success with 0 items
  const okServer = await controller.query({ board: "server" });
  assert.equal(okServer, true);
  assert.equal(calls, 2);
  assert.equal(controller.getState().status, "success");
  assert.equal(controller.getState().data?.items.length, 0);

  // Invalid group -> error without firing network
  const badGroup = await controller.query({
    board: "gold",
    group: 6,
  } as unknown as RankingRequest);
  assert.equal(badGroup, false);
  assert.equal(calls, 2);
  assert.equal(controller.getState().status, "error");
  assert.equal(controller.getState().data, null);

  // Rate-limited 429 -> clears old data, does NOT auto-retry
  const okClub = await controller.query({ board: "club" });
  assert.equal(okClub, false);
  assert.equal(calls, 3);
  assert.equal(controller.getState().status, "error");
  assert.ok(controller.getState().error?.includes("429"));
  assert.equal(controller.getState().data, null);

  // Dispose aborts in-flight query cleanly
  const p3 = controller.query({ board: "peak" });
  controller.dispose();
  assert.equal(abortedSignals, 2);
  pending.release?.(PEAK_FIXTURE);
  assert.equal(await p3, false);
  assert.ok(states.length > 0);
});

test("B4 formatRankingError covers all required status codes (400/401/403/404/409/429/502/503)", () => {
  const statuses = [400, 401, 403, 404, 409, 429, 502, 503] as const;
  for (const status of statuses) {
    const msg = formatRankingError(
      new ApiClientError("", { status, code: "ERR" }),
      "peak"
    );
    assert.ok(msg.includes(String(status)), `missing status ${status}: ${msg}`);
  }
  const missingImg = formatRankingError(
    new ApiClientError("", { status: 404, code: "RESOURCE_NOT_FOUND" }),
    "duelImage"
  );
  assert.ok(missingImg.includes("404"));
  assert.ok(missingImg.includes("摘要图"));
});

test("B4 validateDuelDetailReport & isValidDuelReportForSvg verify identity, duel.targetId, and legacy compatibility", () => {
  const winDetail: MatchReport = {
    id: REPORT_WIN,
    roleId: ROLE_A,
    mode: "duel",
    opponentName: "南风",
    opponentServer: "503",
    result: "win",
    rounds: 12,
    powerSelf: "9007199254741003",
    powerOpponent: "8752123456789345",
    foughtAt: "2026-12-15T09:17:45.216Z",
    duel: {
      targetId: "21",
      targetVerified: true,
      selfName: "沉舟",
      selfServer: "111",
      selfDefeated: 1,
      opponentDefeated: 3,
      timeSource: "observed",
    },
    direction: "attack",
  };

  assert.equal(
    validateDuelDetailReport(winDetail, {
      id: REPORT_WIN,
      roleId: ROLE_A,
      expectedTargetId: "21",
    }).ok,
    true
  );

  // Mismatched duel.targetId is rejected
  const wrongTarget = validateDuelDetailReport(winDetail, {
    id: REPORT_WIN,
    roleId: ROLE_A,
    expectedTargetId: "99",
  });
  assert.equal(wrongTarget.ok, false);

  // Missing `duel` when expectedTargetId is known MUST be rejected (B4-02 legacy / missingnew)
  const legacyDuel: MatchReport = {
    ...winDetail,
    id: REPORT_UNKNOWN,
    duel: undefined,
  };
  const missingWhenKnown = validateDuelDetailReport(legacyDuel, {
    id: REPORT_UNKNOWN,
    roleId: ROLE_A,
    expectedTargetId: "21",
  });
  assert.equal(missingWhenKnown.ok, false);
  assert.equal(
    isValidDuelReportForSvg(legacyDuel, {
      roleId: ROLE_A,
      reportId: REPORT_UNKNOWN,
      expectedTargetId: "21",
    }),
    false
  );
  assert.equal(
    isValidDuelReportForSvg(winDetail, {
      roleId: ROLE_A,
      reportId: REPORT_WIN,
      expectedTargetId: "99",
    }),
    false
  );

  // True legacy duel (neither list nor detail has `duel`) still passes and allows SVG download
  assert.equal(
    validateDuelDetailReport(legacyDuel, {
      id: REPORT_UNKNOWN,
      roleId: ROLE_A,
    }).ok,
    true
  );
  assert.equal(
    isValidDuelReportForSvg(legacyDuel, {
      roleId: ROLE_A,
      reportId: REPORT_UNKNOWN,
    }),
    true
  );

  // Non-duel report cannot download duel SVG
  assert.equal(
    isValidDuelReportForSvg({ ...winDetail, mode: "arena" }),
    false
  );
  // Mismatched role cannot download duel SVG
  assert.equal(
    isValidDuelReportForSvg(winDetail, { roleId: ROLE_B }),
    false
  );
});

test("B4 fetchDuelSummarySvg validates status, media type, SVG schema, and parses 404 JSON error", async () => {
  assert.equal(isSvgContentType("image/svg+xml; charset=utf-8"), true);
  assert.equal(isSvgContentType("image/svg+xml"), true);
  assert.equal(isSvgContentType("application/json"), false);
  assert.equal(isSvgContentType("text/html"), false);
  assert.equal(
    parseSafeSvgFilename(
      `attachment; filename="duel-${REPORT_WIN}.svg"`,
      REPORT_WIN
    ),
    `duel-${REPORT_WIN}.svg`
  );
  assert.equal(
    parseSafeSvgFilename('attachment; filename="../../evil.html"', REPORT_WIN),
    `duel-${REPORT_WIN}.svg`
  );

  const originalFetch = globalThis.fetch;
  try {
    // 1. Valid 200 image/svg+xml response
    let capturedUrl = "";
    let capturedCreds: RequestCredentials | undefined;
    let capturedCache: RequestCache | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedCreds = init?.credentials;
      capturedCache = init?.cache;
      return new Response('<svg xmlns="http://www.w3.org/2000/svg"></svg>', {
        status: 200,
        headers: {
          "content-type": "image/svg+xml; charset=utf-8",
          "content-disposition": `attachment; filename="duel-${REPORT_WIN}.svg"`,
        },
      });
    }) as typeof fetch;

    const svgResult = await fetchDuelSummarySvg(ROLE_A, REPORT_WIN);
    assert.equal(
      capturedUrl,
      `/api/v1/game/roles/${ROLE_A}/duels/${REPORT_WIN}/summary.svg`
    );
    assert.equal(capturedCreds, "include");
    assert.equal(capturedCache, "no-store");
    assert.equal(svgResult.filename, `duel-${REPORT_WIN}.svg`);
    assert.ok(svgResult.svgText.startsWith("<svg"));

    // 2. Wrong content-type (text/html) rejected
    globalThis.fetch = (async () =>
      new Response("<svg></svg>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      })) as typeof fetch;
    await assert.rejects(
      () => fetchDuelSummarySvg(ROLE_A, REPORT_WIN),
      /响应类型异常/
    );

    // 3. 404 JSON error body converted into ApiClientError(404)
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: false,
          error: { code: "RESOURCE_NOT_FOUND", message: "资源不存在" },
          meta: {
            requestId: "fa32576b-b34d-42c0-9df8-e83c54709d47",
            timestamp: "2026-12-15T09:17:45.756Z",
          },
        }),
        {
          status: 404,
          headers: { "content-type": "application/json; charset=utf-8" },
        }
      )) as typeof fetch;

    await assert.rejects(
      () => fetchDuelSummarySvg(ROLE_A, REPORT_MISSING),
      (err: unknown) =>
        err instanceof ApiClientError &&
        err.status === 404 &&
        err.code === "RESOURCE_NOT_FOUND"
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("B4-01 validateOpponentActionResponse validates ActionResponseSchema and opponentTarget identity", () => {
  const validPayload = {
    actionId: "opponent",
    executedAt: "2026-12-15T10:00:00.000Z",
    opponentTarget: { roleId: ROLE_A, targetId: 21, verified: true },
    heroes: [
      { slot: 1, heroId: 101, name: "吕布", level: 4000 },
      { slot: 2, heroId: 102, name: "公孙瓒", level: 3000 },
    ],
  };

  const okVerified = validateOpponentActionResponse(validPayload, {
    roleId: ROLE_A,
    targetId: 21,
  });
  assert.equal(okVerified.ok, true);
  if (okVerified.ok) {
    assert.equal(okVerified.data.verified, true);
    assert.equal(okVerified.data.heroes.length, 2);
  }

  // Unverified legacy game response is allowed with verified=false preserved
  const okUnverified = validateOpponentActionResponse(
    {
      ...validPayload,
      opponentTarget: { roleId: ROLE_A, targetId: 21, verified: false },
    },
    { roleId: ROLE_A, targetId: 21 }
  );
  assert.equal(okUnverified.ok, true);
  if (okUnverified.ok) {
    assert.equal(okUnverified.data.verified, false);
  }

  // Wrong targetId (wrongbinding) rejected
  assert.equal(
    validateOpponentActionResponse(
      {
        ...validPayload,
        opponentTarget: { roleId: ROLE_A, targetId: 99, verified: true },
      },
      { roleId: ROLE_A, targetId: 21 }
    ).ok,
    false
  );

  // Wrong roleId (otherrole) rejected
  assert.equal(
    validateOpponentActionResponse(
      {
        ...validPayload,
        opponentTarget: { roleId: ROLE_B, targetId: 21, verified: true },
      },
      { roleId: ROLE_A, targetId: 21 }
    ).ok,
    false
  );

  // Missing opponentTarget rejected
  assert.equal(
    validateOpponentActionResponse(
      {
        actionId: "opponent",
        executedAt: "2026-12-15T10:00:00.000Z",
        heroes: validPayload.heroes,
      },
      { roleId: ROLE_A, targetId: 21 }
    ).ok,
    false
  );

  // Duplicate heroId rejected
  assert.equal(
    validateOpponentActionResponse(
      {
        ...validPayload,
        heroes: [
          { slot: 1, heroId: 101, name: "吕布" },
          { slot: 2, heroId: 101, name: "吕布" },
        ],
      },
      { roleId: ROLE_A, targetId: 21 }
    ).ok,
    false
  );
});

test("B4-01 createOpponentQueryController clears on edit, prevents late & ABA resurrection, and recovers after 502", async () => {
  const states: OpponentQueryState[] = [];
  let calls = 0;
  let abortedCount = 0;
  const resolvers: Array<(v: unknown) => void> = [];
  let mode: "delay" | "fail502" | "immediate" = "immediate";

  const makeOpponentResp = (roleId: string, targetId: number, verified = true) => ({
    actionId: "opponent",
    executedAt: "2026-12-15T10:00:00.000Z",
    opponentTarget: { roleId, targetId, verified },
    heroes: [{ slot: 1, heroId: 100 + targetId, name: `武将${targetId}` }],
  });

  const ctrl = createOpponentQueryController({
    initialRoleId: ROLE_A,
    initialTargetInput: "21",
    fetchOpponent: (roleId, targetId, signal) => {
      calls += 1;
      signal.addEventListener("abort", () => {
        abortedCount += 1;
      });
      if (mode === "fail502") {
        return Promise.reject(
          new ApiClientError("对手身份冲突", { status: 502, code: "GAME_ERROR" })
        );
      }
      if (mode === "delay") {
        return new Promise((resolve) => {
          resolvers.push(resolve);
        });
      }
      return Promise.resolve(makeOpponentResp(roleId, targetId, true));
    },
    onStateChange: (next) => states.push(next),
  });

  // 1. opponent-: query 21 -> returns -> edit to 87 -> clears 21 heroes immediately
  assert.equal(await ctrl.query("21"), true);
  assert.equal(ctrl.getState().status, "success");
  assert.equal(ctrl.getState().data?.targetId, 21);

  ctrl.setScope(ROLE_A, "87");
  assert.equal(ctrl.getState().status, "idle");
  assert.equal(ctrl.getState().data, null);

  // 2. opponentlate- & aba: delay 21 -> edit to 87 -> edit back to 21 -> release old 21 -> MUST NOT resurrect
  mode = "delay";
  const pending21 = ctrl.query("21");
  assert.equal(ctrl.getState().status, "loading");

  ctrl.setScope(ROLE_A, "87");
  assert.equal(abortedCount, 1);
  assert.equal(ctrl.getState().status, "idle");

  ctrl.setScope(ROLE_A, "21");
  assert.equal(ctrl.getState().status, "idle");

  resolvers.shift()?.(makeOpponentResp(ROLE_A, 21, true));
  assert.equal(await pending21, false);
  assert.equal(ctrl.getState().status, "idle");
  assert.equal(ctrl.getState().data, null);

  // 3. retryteam: 502 conflict on 21 -> edit to 87 -> manual query 87 succeeds
  mode = "fail502";
  assert.equal(await ctrl.query("21"), false);
  assert.equal(ctrl.getState().status, "error");
  assert.ok(ctrl.getState().error?.includes("502"));
  assert.equal(ctrl.getState().data, null);

  ctrl.setScope(ROLE_A, "87");
  assert.equal(ctrl.getState().status, "idle");
  mode = "immediate";
  assert.equal(await ctrl.query("87"), true);
  assert.equal(ctrl.getState().status, "success");
  assert.equal(ctrl.getState().data?.targetId, 87);
  assert.equal(calls, 4);
  assert.ok(states.length > 0);
  ctrl.dispose();
});

test("B4-02 fetchBattleReportDetail rejects mismatched target and missing duel when list target is known", async () => {
  const originalFetch = globalThis.fetch;
  try {
    // wronghistory-: list knew targetId=21, detail returns targetId=99
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            id: REPORT_WIN,
            roleId: ROLE_A,
            mode: "duel",
            opponentName: "错位对手",
            opponentServer: "503",
            result: "win",
            rounds: 8,
            powerSelf: "1000",
            powerOpponent: "900",
            foughtAt: "2026-12-15T09:17:45.216Z",
            duel: {
              targetId: "99",
              targetVerified: true,
              selfName: "沉舟",
              selfServer: "111",
              selfDefeated: 0,
              opponentDefeated: 5,
              timeSource: "game",
            },
          },
          meta: { requestId: "req-1", timestamp: "2026-12-15T09:17:45.216Z" },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        fetchBattleReportDetail({
          id: REPORT_WIN,
          roleId: ROLE_A,
          mode: "duel",
          expectedTargetId: "21",
        }),
      /目标角色 ID 与预期目标不一致/
    );

    // legacy: list knew targetId=21, detail deleted `duel` -> rejected
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            id: REPORT_WIN,
            roleId: ROLE_A,
            mode: "duel",
            opponentName: "南风",
            opponentServer: "503",
            result: "win",
            rounds: 8,
            powerSelf: "1000",
            powerOpponent: "900",
            foughtAt: "2026-12-15T09:17:45.216Z",
          },
          meta: { requestId: "req-2", timestamp: "2026-12-15T09:17:45.216Z" },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as typeof fetch;

    await assert.rejects(
      () =>
        fetchBattleReportDetail({
          id: REPORT_WIN,
          roleId: ROLE_A,
          mode: "duel",
          expectedTargetId: "21",
        }),
      /缺少预期的目标核对信息/
    );

    // truelegacy: list did NOT have duel (expectedTargetId undefined), detail has no duel -> allowed
    const trueLegacy = await fetchBattleReportDetail({
      id: REPORT_WIN,
      roleId: ROLE_A,
      mode: "duel",
    });
    assert.equal(trueLegacy.id, REPORT_WIN);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("B4-03 createDuelFlowController stops stale detail reads on dispose/edit and ends progress notice on failure", async () => {
  const makeDetail = (targetId?: string): MatchReport => ({
    id: REPORT_WIN,
    roleId: ROLE_A,
    mode: "duel",
    opponentName: "南风",
    opponentServer: "503",
    result: "win",
    rounds: 12,
    powerSelf: "9007199254741003",
    powerOpponent: "8752123456789345",
    foughtAt: "2026-12-15T09:17:45.216Z",
    ...(targetId
      ? {
          duel: {
            targetId,
            targetVerified: true,
            selfName: "沉舟",
            selfServer: "111",
            selfDefeated: 1,
            opponentDefeated: 3,
            timeSource: "observed" as const,
          },
        }
      : {}),
  });

  const actionResp = {
    actionId: "duel",
    executedAt: "2026-12-15T10:00:00.000Z",
    reportId: REPORT_WIN,
  };

  // 1. lateduel-: dispose before POST resolves -> zero detail GET, stale=true
  {
    const pendingAction: { release?: (v: unknown) => void } = {};
    let detailCalls = 0;
    const submittedFlags: boolean[] = [];
    const ctrl = createDuelFlowController({
      initialRoleId: ROLE_A,
      initialTargetInput: "21",
      submitDuel: () =>
        new Promise((resolve) => {
          pendingAction.release = resolve;
        }),
      fetchDuelDetail: () => {
        detailCalls += 1;
        return Promise.resolve(makeDetail("21"));
      },
      onDuelSubmitted: (_roleId, meta) => submittedFlags.push(meta.stale),
      onStateChange: () => {},
    });

    const p1 = ctrl.submit("21");
    // Double-click prevented
    assert.equal(await ctrl.submit("21"), false);
    ctrl.dispose();
    pendingAction.release?.(actionResp);
    assert.equal(await p1, false);
    assert.equal(detailCalls, 0);
    assert.deepEqual(submittedFlags, [true]);
  }

  // 2. editedaction: edit 21 -> 87 while POST is pending -> zero detail GET
  {
    const pendingAction: { release?: (v: unknown) => void } = {};
    let detailCalls = 0;
    const ctrl = createDuelFlowController({
      initialRoleId: ROLE_A,
      initialTargetInput: "21",
      submitDuel: () =>
        new Promise((resolve) => {
          pendingAction.release = resolve;
        }),
      fetchDuelDetail: () => {
        detailCalls += 1;
        return Promise.resolve(makeDetail("21"));
      },
      onStateChange: () => {},
    });

    const p = ctrl.submit("21");
    ctrl.setScope(ROLE_A, "87");
    pendingAction.release?.(actionResp);
    assert.equal(await p, false);
    assert.equal(detailCalls, 0);
    assert.equal(ctrl.getState().phase, "idle");
    assert.equal(ctrl.getState().data, null);
    assert.equal(ctrl.getState().actionInFlight, false);
    ctrl.dispose();
  }

  // 3. editedread: edit 21 -> 87 while detail GET is in-flight -> aborts & never shows 21 card
  {
    const pendingDetail: { release?: (v: unknown) => void } = {};
    let detailAborted = false;
    const ctrl = createDuelFlowController({
      initialRoleId: ROLE_A,
      initialTargetInput: "21",
      submitDuel: () => Promise.resolve(actionResp),
      fetchDuelDetail: (_reportId, signal) => {
        signal.addEventListener("abort", () => {
          detailAborted = true;
        });
        return new Promise((resolve) => {
          pendingDetail.release = resolve;
        });
      },
      onStateChange: () => {},
    });

    const p = ctrl.submit("21");
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(ctrl.getState().phase, "loading_detail");

    ctrl.setScope(ROLE_A, "87");
    assert.equal(detailAborted, true);
    pendingDetail.release?.(makeDetail("21"));
    assert.equal(await p, false);
    assert.equal(ctrl.getState().phase, "idle");
    assert.equal(ctrl.getState().data, null);
    ctrl.dispose();
  }

  // 4. badreport-, missingnew, recoverdetail: ends "正在核对", never retries POST
  for (const scenario of ["badreport", "missingnew", "recoverdetail"] as const) {
    let postCalls = 0;
    const history: DuelFlowState[] = [];
    const ctrl = createDuelFlowController({
      initialRoleId: ROLE_A,
      initialTargetInput: "21",
      submitDuel: () => {
        postCalls += 1;
        return Promise.resolve(actionResp);
      },
      fetchDuelDetail: () => {
        if (scenario === "badreport") return Promise.resolve(makeDetail("99"));
        if (scenario === "missingnew") return Promise.resolve(makeDetail(undefined));
        return Promise.reject(
          new ApiClientError("读取详情失败", { status: 502, code: "GAME_ERROR" })
        );
      },
      onStateChange: (s) => history.push(s),
    });

    assert.equal(await ctrl.submit("21"), false);
    assert.equal(postCalls, 1, `${scenario} must submit duel only once`);
    const finalState = ctrl.getState();
    assert.equal(finalState.phase, "error");
    assert.equal(finalState.notice, null, `${scenario} must clear 正在核对 notice`);
    assert.equal(finalState.data, null);
    assert.ok(finalState.error && finalState.error.length > 0);
    assert.ok(history.some((s) => s.phase === "loading_detail"));
    ctrl.dispose();
  }

  // 5. replace-: duel 21 succeeds -> edit to 87 -> clears 21 duel card immediately
  {
    const ctrl = createDuelFlowController({
      initialRoleId: ROLE_A,
      initialTargetInput: "21",
      submitDuel: () => Promise.resolve(actionResp),
      fetchDuelDetail: () => Promise.resolve(makeDetail("21")),
      onStateChange: () => {},
    });
    assert.equal(await ctrl.submit("21"), true);
    assert.equal(ctrl.getState().phase, "success");
    assert.equal(ctrl.getState().data?.expectedTargetId, "21");

    ctrl.setScope(ROLE_A, "87");
    assert.equal(ctrl.getState().phase, "idle");
    assert.equal(ctrl.getState().data, null);
    ctrl.dispose();
  }
});
