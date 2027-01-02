import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DuelSeries } from "@xyzw/contracts";
import {
  computeDuelSeriesStats,
  formatHolyBeastBadge,
  resolveHolyBeastStars,
  summarizeSideCultivation,
} from "./duelMetrics";
import {
  appendCorsCacheBust,
  buildScreenshotSvgMarkup,
  clampScreenshotScale,
  computeCoverCropRect,
  isSameOriginUrl,
  sanitizeScreenshotFilename,
} from "./domScreenshot";
import {
  OpponentFormationBoard,
  SparringPreviewArenaCard,
} from "./SparringFormationCards";
import { DuelReportDetailCard } from "../components/DuelReportDetailCard";
import { DuelSeriesControls, type useDuelSeries } from "../components/DuelSeriesControls";

const ROLE_ID = "850330df-171d-497a-a812-8a7317456753";
const REQ_ID = "cf490fca-bd64-4380-86dc-b1a7976e1e3f";

test("four saints star/level formatting and side cultivation summary handle active, inactive, and unknown", () => {
  assert.equal(resolveHolyBeastStars({ holyBeastActive: false, holyBeastLevel: 0 }), 0);
  assert.equal(resolveHolyBeastStars({ holyBeastActive: true, holyBeastLevel: 0 }), 1);
  assert.equal(resolveHolyBeastStars({ holyBeastActive: true, holyBeastLevel: 12 }), 2);
  assert.equal(resolveHolyBeastStars({ holyBeastActive: true, holyBeastLevel: 25 }), 3);

  const activeBadge = formatHolyBeastBadge({ holyBeastActive: true, holyBeastLevel: 12 });
  assert.equal(activeBadge?.active, true);
  assert.equal(activeBadge?.starsText, "★★");
  assert.equal(activeBadge?.levelText, "12阶");
  assert.equal(activeBadge?.label, "★★ 12阶");

  const inactiveBadge = formatHolyBeastBadge({ holyBeastActive: false, holyBeastLevel: 0 });
  assert.equal(inactiveBadge?.active, false);
  assert.equal(inactiveBadge?.label, "未开四圣");

  assert.equal(formatHolyBeastBadge({}), null);

  const summary = summarizeSideCultivation([
    { redQuench: 8, quenchHoles: 16, holyBeastActive: true, holyBeastLevel: 20 },
    { redQuench: 6, quenchHoles: 16, holyBeastActive: false, holyBeastLevel: 0 },
  ]);
  assert.deepEqual(summary, {
    redQuench: 14,
    quenchHoles: 32,
    holyBeastCount: 1,
    heroCount: 2,
  });

  // Never fabricate 0 when cultivation data is absent
  assert.deepEqual(summarizeSideCultivation([{}]), {
    redQuench: null,
    quenchHoles: null,
    holyBeastCount: null,
    heroCount: 1,
  });
});

test("computeDuelSeriesStats computes win rate and drop rates accurately without counting unknown as loss", () => {
  const series: DuelSeries = {
    roleId: ROLE_ID,
    requestId: REQ_ID,
    selection: { source: "player", targetId: 88, count: 5 },
    status: "completed",
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt: "2026-12-29T10:01:00.000Z",
    inFlight: null,
    message: null,
    rounds: [
      { targetId: 88, reportId: "11111111-1111-4111-8111-111111111111", outcome: "win", selfDefeated: 1, opponentDefeated: 5 },
      { targetId: 88, reportId: "22222222-2222-4222-8222-222222222222", outcome: "win", selfDefeated: 0, opponentDefeated: 5 },
      { targetId: 88, reportId: "33333333-3333-4333-8333-333333333333", outcome: "loss", selfDefeated: 5, opponentDefeated: 2 },
      { targetId: 88, reportId: "44444444-4444-4444-8444-444444444444", outcome: "win", selfDefeated: 2, opponentDefeated: 5 },
      { targetId: 88, reportId: "55555555-5555-4555-8555-555555555555", outcome: "unknown", selfDefeated: null, opponentDefeated: null },
    ],
  };

  const stats = computeDuelSeriesStats(series);
  assert.equal(stats.total, 5);
  assert.equal(stats.completed, 5);
  assert.equal(stats.wins, 3);
  assert.equal(stats.losses, 1);
  assert.equal(stats.unknown, 1);
  assert.equal(stats.winRateText, "75.00%");
  // selfDefeated sum = 8 across 4 known rounds -> 8 / 20 = 40.00%
  assert.equal(stats.selfDropRateText, "40.00%");
  // opponentDefeated sum = 17 across 4 known rounds -> 17 / 20 = 85.00%
  assert.equal(stats.opponentDropRateText, "85.00%");
});

test("screenshot helpers sanitize filenames, clamp canvas scale, and escape embedded style markup", () => {
  assert.equal(
    sanitizeScreenshotFilename("切磋战果/对手:123*456.png"),
    "切磋战果_对手_123_456.png"
  );
  assert.equal(sanitizeScreenshotFilename("   "), "xyzw-sparring-result.png");
  assert.equal(clampScreenshotScale(600, 800, 2), 2);
  assert.ok(clampScreenshotScale(3000, 800, 2) <= 4096 / 3000);

  const svg = buildScreenshotSvgMarkup({
    width: 640,
    height: 480,
    padding: 14,
    isDark: true,
    backgroundColor: "#0e1411",
    fontFamily: "system-ui",
    color: "#f1f6f3",
    cssText: ".a{color:red}]]></style><script>",
    tokenVarsCss: "--surface-canvas:#0e1411;",
    innerXhtml: "<div>ok</div>",
  });
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes('class="dark"'));
  assert.ok(svg.includes("--surface-canvas:#0e1411;"));
  assert.equal(svg.includes("]]></style><script>"), false);

  assert.equal(isSameOriginUrl("/team/105.png", "https://91xyzw.xq5007.cn"), true);
  assert.equal(
    isSameOriginUrl(
      "https://mars-face.hortorgames.com/xxz-xyzw-head-img/release/1/1.jpg",
      "https://91xyzw.xq5007.cn"
    ),
    false
  );
  assert.equal(
    appendCorsCacheBust(
      "https://thirdwx.qlogo.cn/mmopen/sample/132",
      "42"
    ),
    "https://thirdwx.qlogo.cn/mmopen/sample/132?_xyzw_cors=42"
  );
  assert.equal(appendCorsCacheBust("data:image/png;base64,abc", "42"), null);
  assert.deepEqual(computeCoverCropRect(200, 100, 100, 100), {
    sx: 50,
    sy: 0,
    sw: 100,
    sh: 100,
  });
  assert.deepEqual(computeCoverCropRect(100, 200, 100, 100), {
    sx: 0,
    sy: 50,
    sw: 100,
    sh: 100,
  });
});

test("SparringPreviewArenaCard, OpponentFormationBoard, and DuelSeriesControls render red quench, four saints, win rate, and capture ignore markers", () => {
  const previewHtml = renderToStaticMarkup(
    React.createElement(SparringPreviewArenaCard, {
      selfRole: { name: "己方", server: "S1", gameRoleId: "11", power: "100000000" },
      opponent: { targetId: 88 },
      selfHeroes: [
        { slot: 1, heroId: 101, level: 4000, redQuench: 6, quenchHoles: 16, holyBeastActive: true, holyBeastLevel: 12 },
      ],
      opponentHeroes: [
        { slot: 1, heroId: 107, level: 4000, redQuench: 10, quenchHoles: 16, holyBeastActive: true, holyBeastLevel: 24 },
        { slot: 3, heroId: 108, level: 4000, redQuench: 4, quenchHoles: 16, holyBeastActive: false, holyBeastLevel: 0 },
      ],
      opponentVerified: true,
      opponentProfile: {
        name: "强敌",
        server: "503服",
        power: "250000000",
        clubName: "青岚",
        redQuench: 14,
        quenchHoles: 32,
        holyBeastCount: 1,
      },
    })
  );
  assert.ok(previewHtml.includes("强敌"));
  assert.ok(previewHtml.includes("青岚"));
  assert.ok(previewHtml.includes("红淬 14"));
  assert.equal(previewHtml.includes("孔"), false);
  assert.ok(previewHtml.includes("四圣 1/2"));
  assert.ok(previewHtml.includes("10红"));
  assert.ok(previewHtml.includes("★★★"));
  assert.ok(previewHtml.includes("24阶"));
  assert.ok(previewHtml.includes("未开四圣"));
  assert.ok(previewHtml.includes("★★"));
  assert.ok(previewHtml.includes("12阶"));

  const boardHtml = renderToStaticMarkup(
    React.createElement(OpponentFormationBoard, {
      targetId: 88,
      verified: true,
      heroes: [
        { slot: 1, heroId: 107, level: 4000, redQuench: 10, quenchHoles: 16, holyBeastActive: true, holyBeastLevel: 24 },
      ],
      opponentProfile: { name: "强敌", redQuench: 10, quenchHoles: 16, holyBeastCount: 1 },
    })
  );
  assert.ok(boardHtml.includes("红淬 10"));
  assert.ok(boardHtml.includes("★★★"));
  assert.ok(boardHtml.includes("24阶"));

  const series: DuelSeries = {
    roleId: ROLE_ID,
    requestId: REQ_ID,
    selection: { source: "player", targetId: 88, count: 4 },
    status: "completed",
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt: "2026-12-29T10:01:00.000Z",
    inFlight: null,
    message: null,
    rounds: [
      { targetId: 88, reportId: "11111111-1111-4111-8111-111111111111", outcome: "win", selfDefeated: 1, opponentDefeated: 5 },
      { targetId: 88, reportId: "22222222-2222-4222-8222-222222222222", outcome: "win", selfDefeated: 1, opponentDefeated: 5 },
      { targetId: 88, reportId: "33333333-3333-4333-8333-333333333333", outcome: "win", selfDefeated: 2, opponentDefeated: 5 },
      { targetId: 88, reportId: "44444444-4444-4444-8444-444444444444", outcome: "loss", selfDefeated: 5, opponentDefeated: 3 },
    ],
  };
  const control = {
    count: "4",
    setCount: () => {},
    start: () => {},
    submit: async () => {},
    series,
    active: false,
    busy: false,
    sending: false,
    unknown: null,
    error: "",
    refresh: async () => ({} as never),
  } as unknown as ReturnType<typeof useDuelSeries>;

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const seriesHtml = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(DuelSeriesControls, { control })
    )
  );
  assert.ok(seriesHtml.includes("切磋结果总结"));
  assert.ok(seriesHtml.includes("胜率"));
  assert.ok(seriesHtml.includes("75.00%"));
  assert.ok(seriesHtml.includes("我方掉将率"));
  assert.ok(seriesHtml.includes("45.00%"));
  assert.ok(seriesHtml.includes("敌方掉将率"));
  assert.ok(seriesHtml.includes("90.00%"));
  assert.ok(seriesHtml.includes("下载战果图片"));
  assert.ok(seriesHtml.includes('data-capture-ignore="true"'));

  const detailHtml = renderToStaticMarkup(
    React.createElement(DuelReportDetailCard, {
      expectedRoleId: ROLE_ID,
      expectedReportId: "11111111-1111-4111-8111-111111111111",
      expectedTargetId: "88",
      report: {
        id: "11111111-1111-4111-8111-111111111111",
        roleId: ROLE_ID,
        mode: "duel",
        opponentName: "强敌",
        opponentServer: "503",
        result: "win",
        rounds: 8,
        powerSelf: "100000000",
        powerOpponent: "250000000",
        foughtAt: "2026-12-29T10:00:00.000Z",
        duel: {
          targetId: "88",
          targetVerified: true,
          selfVerified: true,
          selfName: "己方",
          selfServer: "1",
          selfAvatarUrl: "https://thirdwx.qlogo.cn/mmopen/sample/132",
          opponentAvatarUrl: "https://mars-face.hortorgames.com/xxz-xyzw-head-img/release/88/1.jpg",
          selfDefeated: 1,
          opponentDefeated: 5,
          timeSource: "game",
        },
      },
    })
  );
  assert.ok(detailHtml.includes('src="https://thirdwx.qlogo.cn/mmopen/sample/132"'));
  assert.ok(detailHtml.includes('src="https://mars-face.hortorgames.com/xxz-xyzw-head-img/release/88/1.jpg"'));
  assert.match(detailHtml, /crossorigin="anonymous"/i);
  assert.match(detailHtml, /referrerpolicy="no-referrer"/i);
});

test("Sparring preview, opponent board, and duel detail render self & opponent pets with icon, level, red count, and stars", () => {
  const selfPet = {
    petId: 701,
    level: 280,
    starId: 1061,
    redQuench: 6,
  };
  const opponentPet = {
    petId: 702,
    level: 300,
    starId: 2086,
    redQuench: 8,
  };

  const previewHtml = renderToStaticMarkup(
    React.createElement(SparringPreviewArenaCard, {
      selfRole: { name: "己方", server: "S1", gameRoleId: "11", power: "100000000" },
      opponent: { targetId: 88 },
      selfHeroes: [{ slot: 1, heroId: 101, level: 4000 }],
      opponentHeroes: [{ slot: 1, heroId: 107, level: 4000 }],
      opponentVerified: true,
      selfProfile: { pet: selfPet },
      opponentProfile: { name: "强敌", pet: opponentPet },
    }),
  );
  assert.ok(previewHtml.includes('data-sparring-pet="self"'));
  assert.ok(previewHtml.includes('data-sparring-pet="opponent"'));
  assert.ok(previewHtml.includes("黄金章鱼"));
  assert.ok(previewHtml.includes("Lv.280"));
  assert.ok(previewHtml.includes("6红"));
  assert.ok(previewHtml.includes("12星"));
  assert.ok(previewHtml.includes("赤兔马"));
  assert.ok(previewHtml.includes("Lv.300"));
  assert.ok(previewHtml.includes("8红"));
  assert.ok(previewHtml.includes("17星"));
  assert.match(previewHtml, /\/game-assets\/objects\/25\/256905733fcd/);
  assert.match(previewHtml, /\/game-assets\/objects\/c0\/c02c6a302ac9/);
  assert.equal(previewHtml.includes("孔"), false);

  // Explicit null shows unequipped state without fabricating a pet
  const emptyPetHtml = renderToStaticMarkup(
    React.createElement(OpponentFormationBoard, {
      targetId: 88,
      verified: true,
      heroes: [{ slot: 1, heroId: 107, level: 4000 }],
      opponentProfile: { name: "强敌", pet: null },
    }),
  );
  assert.ok(emptyPetHtml.includes("宠物 · 未上阵"));

  // DuelReportDetailCard falls back to duel.selfPet / duel.opponentPet when profiles are omitted
  const detailHtml = renderToStaticMarkup(
    React.createElement(DuelReportDetailCard, {
      expectedRoleId: ROLE_ID,
      expectedReportId: "11111111-1111-4111-8111-111111111111",
      expectedTargetId: "88",
      report: {
        id: "11111111-1111-4111-8111-111111111111",
        roleId: ROLE_ID,
        mode: "duel",
        opponentName: "强敌",
        opponentServer: "503",
        result: "win",
        rounds: 8,
        powerSelf: "100000000",
        powerOpponent: "250000000",
        foughtAt: "2026-12-29T10:00:00.000Z",
        duel: {
          targetId: "88",
          targetVerified: true,
          selfVerified: true,
          selfName: "己方",
          selfServer: "1",
          selfDefeated: 1,
          opponentDefeated: 5,
          timeSource: "game",
          selfPet,
          opponentPet,
        },
      },
    }),
  );
  assert.ok(detailHtml.includes("黄金章鱼"));
  assert.ok(detailHtml.includes("Lv.280"));
  assert.ok(detailHtml.includes("6红"));
  assert.ok(detailHtml.includes("12星"));
  assert.ok(detailHtml.includes("赤兔马"));
  assert.ok(detailHtml.includes("Lv.300"));
  assert.ok(detailHtml.includes("8红"));
  assert.ok(detailHtml.includes("17星"));
});
