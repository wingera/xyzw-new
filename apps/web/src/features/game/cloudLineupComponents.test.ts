import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  CloudLineup,
  LineupPreview,
  LineupReview,
  RoleSummary,
  TeamSnapshot,
} from "@xyzw/contracts";
import { queryKeys } from "@/lib/query-keys";
import { EquipmentAnchorsSchema, TeamSnapshotSchema } from "@xyzw/contracts";
import { LineupAssistantPanel } from "./components/LineupAssistantPanel";
import {
  OpponentFormationBoard,
  TeamFormationGrid,
  UnorderedHeroGrid,
} from "./components/LineupFormationBoard";
import { CloudLineupContent } from "@/features/tokens/components/quick-actions/CoreQuickActionsContent";
import { lineupResearchCandidates } from "./lineupResearch";
import type {
  CloudLineupReviewState,
  TeamsData,
} from "./cloudLineupReview";

const ROLE_ID = "850330df-171d-497a-a812-8a7317456753";
const LINEUP_SNAPSHOT_ID = "11111111-1111-4111-8111-111111111111";
const LINEUP_DRAFT_ID = "22222222-2222-4222-8222-222222222222";
const UPDATED_AT = "2026-12-15T08:00:00.000Z";
const CHECKED_AT = "2026-12-15T08:02:00.000Z";

function makeRole(): RoleSummary {
  return {
    id: ROLE_ID,
    name: "测试主号",
    server: "S1",
    tokenMasked: "****",
    connectionState: "disconnected",
    autoTaskEnabled: false,
    lastActiveAt: null,
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeSavedSnapshot(): TeamSnapshot {
  return {
    teamId: 1,
    toyId: 8,
    clubTech: { "2": 0 },
    heroes: [
      {
        position: 0,
        heroId: 101,
        fish: 33,
        pearls: { id: 11, skillId: 9, slotMap: { "1": 0 } },
        equip: { "1": { level: 10, quenchTimes: 0 } },
        enchant: { "1": 37 },
      },
      { position: 1, heroId: 102 },
    ],
  };
}

function makeSeededClient(current?: TeamsData): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const items: CloudLineup[] = [
    {
      id: LINEUP_SNAPSHOT_ID,
      name: "盐场五人快照",
      scenario: "盐场",
      slots: [{ slot: 1, heroName: "武将101", roleTag: "主C" }],
      updatedAt: UPDATED_AT,
      snapshot: makeSavedSnapshot(),
    },
    {
      id: LINEUP_DRAFT_ID,
      name: "手工笔记草稿",
      scenario: "推图",
      slots: [{ slot: 1, heroName: "吕布", roleTag: "主C" }],
      updatedAt: UPDATED_AT,
      snapshot: null,
    },
  ];
  client.setQueryData(queryKeys.gameCloudLineups(ROLE_ID), { items });
  if (current) client.setQueryData(queryKeys.gameCurrentLineups(ROLE_ID), current);
  return client;
}

function renderDualEntries(
  initialReviewState?: CloudLineupReviewState,
  client = makeSeededClient()
): {
  desktopHtml: string;
  modalHtml: string;
} {
  const role = makeRole();
  const desktopHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(LineupAssistantPanel, {
          role,
          initialReviewState,
        })
      )
    )
  );
  const modalHtml = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        QueryClientProvider,
        { client },
        React.createElement(CloudLineupContent, {
          role,
          onClose: () => {},
          initialReviewState,
        })
      )
    )
  );
  return { desktopHtml, modalHtml };
}

test("both cloud lineup entries show the active slot separately from saved snapshots", () => {
  const changed = { teamId: 3, heroes: [{ position: 0, heroId: 113 }] };
  for (const active of [3, 1]) {
    const client = makeSeededClient({
      active,
      items: active === 3 ? [makeSavedSnapshot(), changed] : [{ ...changed, teamId: 1 }],
    });
    const entries = renderDualEntries(undefined, client);
    for (const html of Object.values(entries)) {
      const [current = "", saved = ""] = html.split("保存当前阵容");
      assert.ok(current.includes(`当前卡槽：${active}号槽`));
      assert.ok(current.includes("曹仁"));
      assert.ok(!current.includes("司马懿"));
      assert.ok(saved.includes("司马懿"));
      assert.equal(saved.includes("与当前站位不同"), active === 1);
    }
  }
});

test("current and saved quench lines remain distinct, with both faces and no raw equipment IDs", () => {
  const current = makeSavedSnapshot();
  current.heroes[0]!.equipmentAnchors = {
    1: {
      primary: [{ slot: 1, colorId: 7, attrId: 12, attrNum: 0.28, isLocked: true }],
      secondary: [{ slot: 3, colorId: 6, attrId: 17, attrNum: 30 }],
    },
  };
  const stored = structuredClone(current);
  stored.heroes[0]!.equipmentAnchors![1]!.primary![0]!.attrNum = 0.26;
  const client = makeSeededClient({ active: 1, items: [current] });
  client.setQueryData<{ items: CloudLineup[] }>(queryKeys.gameCloudLineups(ROLE_ID), prev => ({
    items: prev!.items.map(item => item.snapshot ? { ...item, snapshot: stored } : item),
  }));
  for (const html of Object.values(renderDualEntries(undefined, client))) {
    const [live = "", saved = ""] = html.split("保存当前阵容");
    for (const section of [live, saved]) {
      assert.match(section, /装备洗练/);
      assert.match(section, /红 1 条 · 橙 1 条/);
      assert.match(section, /部位 1 · 第 2 面/);
      assert.match(section, /槽 3 · 橙.*属性 #17.*数值 30/);
      assert.match(section, /已锁定/);
    }
    assert.match(live, /数值 0\.28/);
    assert.match(saved, /数值 0\.26/);
  }
  const line = { slot: 1, colorId: 6 };
  for (const invalid of [
    { 1: { primary: [line, line] } }, { 5: { primary: [line] } },
    { 1: { primary: [{ ...line, enchantUId: 999 }] } },
    { 1: { primary: [{ ...line, slot: 13 }] } },
    { 1: { primary: [{ ...line, colorId: 9 }] } },
    { 1: { primary: [] } }, {},
  ]) assert.equal(EquipmentAnchorsSchema.safeParse(invalid).success, false);
  assert.ok(TeamSnapshotSchema.safeParse(makeSavedSnapshot()).success);
});

test("a failed sync hides stale active heroes while preserving the cloud snapshot", async () => {
  const client = makeSeededClient({
    active: 3, items: [{ teamId: 3, heroes: [{ position: 0, heroId: 113 }] }],
  });
  const queryKey = queryKeys.gameCurrentLineups(ROLE_ID);
  await assert.rejects(client.fetchQuery({
    queryKey,
    queryFn: async () => { throw new Error("sync failed"); },
  }));
  assert.ok(client.getQueryData(queryKey));
  for (const html of Object.values(renderDualEntries(undefined, client))) {
    assert.ok(!html.includes("曹仁"));
    assert.ok(html.includes("未取得当前阵容"));
    assert.ok(html.includes("司马懿"));
  }
});

test("C1 dual entries render saved list, manual draft guard, standalone slot sync, and connect warning", () => {
  const { desktopHtml, modalHtml } = renderDualEntries();
  for (const html of [desktopHtml, modalHtml]) {
    assert.ok(html.includes("可能顶号"));
    assert.ok(html.includes("同步游戏卡槽"));
    assert.ok(!html.includes("当前卡槽：1号槽"));
    assert.ok(html.includes("盐场五人快照"));
    assert.ok(html.includes("预览差异"));
    assert.ok(html.includes("手工草稿（不可应用）"));
    assert.ok(html.includes("不可应用"));
    assert.ok(html.includes("min-w-0 max-w-full"));
  }
  assert.ok(modalHtml.includes("完成"));
});

test("C1 dual entries render preview diff with slot switch, raw positions, 6 asset types, paired op count, and default unchecked restoreAssets", () => {
  const saved = makeSavedSnapshot();
  const current: TeamSnapshot = {
    teamId: 1,
    toyId: 2,
    clubTech: { "2": 1 },
    heroes: [
      { position: 0, heroId: 102 },
      {
        position: 1,
        heroId: 101,
        equip: { "1": { level: 20, quenchTimes: 0 } },
        enchant: { "1": 37 },
      },
    ],
  };
  const preview: LineupPreview = {
    roleId: ROLE_ID,
    lineupId: LINEUP_SNAPSHOT_ID,
    updatedAt: UPDATED_AT,
    checkedAt: CHECKED_AT,
    active: 2,
    saved,
    current,
    canApply: true,
    positions: [
      { position: 0, saved: 101, current: 102, status: "different" },
      { position: 1, saved: 102, current: 101, status: "different" },
    ],
    assets: [
      {
        field: "toyId",
        saved: 8,
        current: 2,
        status: "different",
        reason: "ready",
        operation: "switch_toy",
        attempted: false,
      },
      {
        field: "clubTech",
        saved: { "2": 0 },
        current: { "2": 1 },
        status: "different",
        reason: "compare_only",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "equip",
        saved: { "1": { level: 10, quenchTimes: 0 } },
        current: { "1": { level: 20, quenchTimes: 0 } },
        status: "different",
        reason: "compare_only",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "enchant",
        saved: { "1": 37 },
        current: { "1": 37 },
        status: "matched",
        reason: "matched",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "fish",
        saved: 33,
        current: null,
        status: "different",
        reason: "ready",
        operation: "load_pair",
        attempted: false,
      },
      {
        heroId: 101,
        field: "pearls",
        saved: { id: 11, skillId: 9, slotMap: { "1": 0 } },
        current: null,
        status: "different",
        reason: "ready",
        operation: "load_pair",
        attempted: false,
      },
    ],
    assetResult: "partial",
    previewHash: "a".repeat(64),
  };

  const state: CloudLineupReviewState = {
    roleId: ROLE_ID,
    selectedLineupId: LINEUP_SNAPSHOT_ID,
    selectedLineupName: "盐场五人快照",
    selectedUpdatedAt: UPDATED_AT,
    selectedTeamId: 1,
    phase: "preview_ready",
    preview,
    restoreAssets: false,
    applyResult: null,
    error: null,
    errorStatus: null,
    staleNotice: null,
  };

  const { desktopHtml, modalHtml } = renderDualEntries(state);
  for (const html of [desktopHtml, modalHtml]) {
    assert.ok(html.includes("当前激活：2 号槽"));
    assert.ok(html.includes("将从 2 号切至 1 号"));
    assert.ok(html.includes("位置 0"));
    assert.ok(html.includes("位置 1"));
    assert.ok(html.includes("郭嘉 (#102)"));
    assert.ok(html.includes("司马懿 (#101)"));
    assert.ok(html.includes("驱蚊花露水 (#8)"));
    assert.ok(html.includes("皮鞋手机 (#2)"));
    // Equipment expanded by part
    assert.ok(html.includes("部位 1："));
    assert.ok(html.includes("Lv.10 / 淬炼 0 次"));
    assert.ok(html.includes("Lv.20 / 淬炼 0 次"));
    // Pearl ID, skill, slotMap
    assert.ok(html.includes("ID 11 · 技能 9 · 槽位 1:0"));
    // Empty slot vs unknown distinction
    assert.ok(html.includes("空位（未装配）"));
    // Pair counts as 1 (total 2: switch_toy + load_pair)
    assert.ok(html.includes("2 次"));
    assert.ok(html.includes("配对计 1 次"));
    // Restore checkbox unchecked by default
    assert.ok(html.includes("确认应用（仅站位）"));
    assert.ok(html.includes("overflow-x-auto"));
  }
});

test("cloud lineup offers only known one-level technology differences in both entries", () => {
  const saved = { ...makeSavedSnapshot(), clubTech: { 101: 2, 102: 2, 103: 3, 151: 1, 201: 1, 202: 4, "0202": 3 } };
  const current = { ...saved, clubTech: { 101: 1, 103: 1, 151: 0, 201: 1, 202: 3 } };
  assert.deepEqual(lineupResearchCandidates({ saved, current }), [
    { researchId: 101, currentLevel: 1, savedLevel: 2 },
  ]);
  assert.deepEqual(lineupResearchCandidates({ saved, current: { ...current, clubTech: undefined } }), []);

  const preview: LineupPreview = {
    roleId: ROLE_ID,
    lineupId: LINEUP_SNAPSHOT_ID,
    updatedAt: UPDATED_AT,
    checkedAt: CHECKED_AT,
    active: 1,
    saved,
    current,
    canApply: true,
    positions: [
      { position: 0, saved: 101, current: 101, status: "matched" },
      { position: 1, saved: 102, current: 102, status: "matched" },
    ],
    assets: [{
      field: "clubTech",
      saved: saved.clubTech,
      current: current.clubTech,
      status: "different",
      reason: "compare_only",
      operation: "none",
      attempted: false,
    }],
    assetResult: "partial",
    previewHash: "a".repeat(64),
  };
  const { desktopHtml, modalHtml } = renderDualEntries({
    roleId: ROLE_ID,
    selectedLineupId: LINEUP_SNAPSHOT_ID,
    selectedLineupName: "盐场五人快照",
    selectedUpdatedAt: UPDATED_AT,
    selectedTeamId: 1,
    phase: "preview_ready",
    preview,
    restoreAssets: false,
    applyResult: null,
    error: null,
    errorStatus: null,
    staleNotice: null,
  });
  for (const html of [desktopHtml, modalHtml]) {
    assert.match(html, /aria-label="科技单项升级候选"/);
    assert.equal((html.match(/Lv\.1 → Lv\.2/g) ?? []).length, 1);
    assert.ok(!html.includes("确认执行"));
  }
});

test("C1 dual entries render occupied holderHeroId, unavailable vs missing, and canApply=false disabled confirm", () => {
  const saved = makeSavedSnapshot();
  const preview: LineupPreview = {
    roleId: ROLE_ID,
    lineupId: LINEUP_SNAPSHOT_ID,
    updatedAt: UPDATED_AT,
    checkedAt: CHECKED_AT,
    active: 1,
    saved,
    current: { teamId: 1, heroes: [{ position: 1, heroId: 102 }] },
    canApply: false,
    positions: [
      { position: 0, saved: 101, current: null, status: "hero_missing" },
      { position: 1, saved: 102, current: 102, status: "matched" },
    ],
    assets: [
      {
        field: "toyId",
        saved: 8,
        current: null,
        status: "different",
        reason: "missing",
        operation: "none",
        attempted: false,
      },
      {
        field: "clubTech",
        saved: { "2": 0 },
        current: null,
        status: "unavailable",
        reason: "unverified",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "equip",
        saved: { "1": { level: 10, quenchTimes: 0 } },
        current: null,
        status: "unavailable",
        reason: "hero_missing",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "enchant",
        saved: { "1": 37 },
        current: null,
        status: "unavailable",
        reason: "hero_missing",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "fish",
        saved: 33,
        current: null,
        status: "different",
        reason: "occupied",
        operation: "none",
        attempted: false,
        holderHeroId: 102,
      },
      {
        heroId: 101,
        field: "pearls",
        saved: { id: 11, skillId: 9, slotMap: { "1": 0 } },
        current: null,
        status: "different",
        reason: "occupied",
        operation: "none",
        attempted: false,
        holderHeroId: 102,
      },
    ],
    assetResult: "partial",
    previewHash: "b".repeat(64),
  };

  const state: CloudLineupReviewState = {
    roleId: ROLE_ID,
    selectedLineupId: LINEUP_SNAPSHOT_ID,
    selectedLineupName: "盐场五人快照",
    selectedUpdatedAt: UPDATED_AT,
    selectedTeamId: 1,
    phase: "preview_ready",
    preview,
    restoreAssets: false,
    applyResult: null,
    error: null,
    errorStatus: null,
    staleNotice: null,
  };

  const { desktopHtml, modalHtml } = renderDualEntries(state);
  for (const html of [desktopHtml, modalHtml]) {
    assert.ok(html.includes("当前禁止应用该阵容"));
    assert.ok(html.includes("缺武将"));
    assert.ok(html.includes("空位"));
    assert.ok(html.includes("占用武将：郭嘉 (#102)"));
    assert.ok(html.includes("未拥有"));
    assert.ok(html.includes("未知（无法核实）"));
    // Confirm button is disabled
    assert.match(html, /<button[^>]*disabled=""[^>]*>.*确认应用/);
  }
});

test("C1 dual entries render readback_failed / stopped warning and missing review warning accurately", () => {
  const saved = makeSavedSnapshot();
  const stoppedReview: LineupReview = {
    roleId: ROLE_ID,
    lineupId: LINEUP_SNAPSHOT_ID,
    updatedAt: UPDATED_AT,
    checkedAt: CHECKED_AT,
    active: 1,
    saved,
    current: saved,
    canApply: true,
    positions: [
      { position: 0, saved: 101, current: 101, status: "matched" },
      { position: 1, saved: 102, current: 102, status: "matched" },
    ],
    assets: [
      {
        field: "toyId",
        saved: 8,
        current: 2,
        status: "different",
        reason: "readback_failed",
        operation: "none",
        attempted: true,
      },
      {
        field: "clubTech",
        saved: { "2": 0 },
        current: { "2": 0 },
        status: "matched",
        reason: "matched",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "equip",
        saved: { "1": { level: 10, quenchTimes: 0 } },
        current: { "1": { level: 10, quenchTimes: 0 } },
        status: "matched",
        reason: "matched",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "enchant",
        saved: { "1": 37 },
        current: { "1": 37 },
        status: "matched",
        reason: "matched",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "fish",
        saved: 33,
        current: null,
        status: "different",
        reason: "stopped",
        operation: "none",
        attempted: false,
      },
      {
        heroId: 101,
        field: "pearls",
        saved: { id: 11, skillId: 9, slotMap: { "1": 0 } },
        current: null,
        status: "different",
        reason: "stopped",
        operation: "none",
        attempted: false,
      },
    ],
    assetResult: "partial",
  };
  const teamsWithStopped: TeamsData = {
    active: 1,
    items: [saved],
    review: stoppedReview,
  };

  const { desktopHtml: stoppedDesktop, modalHtml: stoppedModal } =
    renderDualEntries({
      roleId: ROLE_ID,
      selectedLineupId: LINEUP_SNAPSHOT_ID,
      selectedLineupName: "盐场五人快照",
      selectedUpdatedAt: UPDATED_AT,
      selectedTeamId: 1,
      phase: "applied",
      preview: null,
      restoreAssets: false,
      applyResult: {
        teams: teamsWithStopped,
        review: stoppedReview,
        reviewMissing: false,
        lineupId: LINEUP_SNAPSHOT_ID,
        lineupName: "盐场五人快照",
        restoreAssetsRequested: true,
      },
      error: null,
      errorStatus: null,
      staleNotice: null,
    });

  for (const html of [stoppedDesktop, stoppedModal]) {
    assert.ok(html.includes("不承诺已自动回滚"));
    assert.ok(html.includes("写入后未确认"));
    assert.ok(html.includes("后续装配已停止"));
    assert.ok(html.includes("已尝试发送命令（不代表成功）"));
  }

  // Missing review response MUST NOT claim full recovery
  const { desktopHtml: missingDesktop, modalHtml: missingModal } =
    renderDualEntries({
      roleId: ROLE_ID,
      selectedLineupId: LINEUP_SNAPSHOT_ID,
      selectedLineupName: "盐场五人快照",
      selectedUpdatedAt: UPDATED_AT,
      selectedTeamId: 1,
      phase: "applied",
      preview: null,
      restoreAssets: false,
      applyResult: {
        teams: { active: 1, items: [saved] },
        review: null,
        reviewMissing: true,
        lineupId: LINEUP_SNAPSHOT_ID,
        lineupName: "盐场五人快照",
        restoreAssetsRequested: false,
      },
      error: null,
      errorStatus: null,
      staleNotice: null,
    });

  for (const html of [missingDesktop, missingModal]) {
    assert.ok(html.includes("回执缺少核验详情（review）"));
    assert.ok(html.includes("不能宣称站位与资产已完整恢复"));
  }
});

test("C1-01 dual entries suppress old preview and confirm button during/after slot sync while showing staleNotice", () => {
  const { desktopHtml, modalHtml } = renderDualEntries({
    roleId: ROLE_ID,
    selectedLineupId: null,
    selectedLineupName: null,
    selectedUpdatedAt: null,
    selectedTeamId: null,
    phase: "idle",
    preview: null,
    restoreAssets: false,
    applyResult: null,
    error: null,
    errorStatus: null,
    staleNotice:
      "已重新同步游戏卡槽，旧预览与装配勾选已清空，请同步完成后手动重新预览。",
    slotSyncing: true,
  });

  for (const html of [desktopHtml, modalHtml]) {
    assert.ok(html.includes("旧预览与装配勾选已清空"));
    assert.ok(!html.includes("确认应用（"));
    assert.ok(html.includes("读取中..."));
  }
});

test("both lineup entries display the equipment part and two quench faces without the comparison fingerprint", () => {
  const pairFingerprint = "b".repeat(64);
  const savedFace = { face: 0, pairFingerprint } as const;
  const currentFace = { face: 1, pairFingerprint } as const;
  const quenchIdentity = { gameRoleId: "42", serverId: 1_000_028 };
  const snapshot = (quench: typeof savedFace | typeof currentFace): TeamSnapshot => ({
    teamId: 1,
    quenchIdentity,
    heroes: [{ position: 0, heroId: 101, quench: { 2: quench } }],
  });
  const preview: LineupPreview = {
    roleId: ROLE_ID, lineupId: LINEUP_SNAPSHOT_ID,
    updatedAt: UPDATED_AT, checkedAt: CHECKED_AT, active: 1,
    saved: snapshot(savedFace), current: snapshot(currentFace), canApply: true,
    positions: [{ position: 0, saved: 101, current: 101, status: "matched" }],
    assets: [{
      field: "quench", heroId: 101, part: 2, saved: savedFace, current: currentFace,
      status: "different", reason: "ready", attempted: false, operation: "switch_quench",
    }],
    assetResult: "partial", previewHash: "a".repeat(64),
    steps: [{ operation: "switch_quench", heroId: 101, part: 2, face: 0 }],
  };
  const { desktopHtml, modalHtml } = renderDualEntries({
    roleId: ROLE_ID, selectedLineupId: LINEUP_SNAPSHOT_ID,
    selectedLineupName: "盐场五人快照", selectedUpdatedAt: UPDATED_AT,
    selectedTeamId: 1, phase: "preview_ready", preview, restoreAssets: false,
    applyResult: null, error: null, errorStatus: null, staleNotice: null,
  });
  for (const html of [desktopHtml, modalHtml]) {
    assert.match(html, /装备洗练面 · 部位 2/);
    assert.match(html, /洗练面 1/);
    assert.match(html, /洗练面 2/);
    assert.match(html, /确认应用（仅站位）/);
    assert.ok(!html.includes(pairFingerprint));
  }
});

test("LineupFormationBoard renders 5-slot formation grid, fish/pearl/weapon labels, and front/back opponent lanes", () => {
  const snapshotHtml = renderToStaticMarkup(
    React.createElement(TeamFormationGrid, {
      snapshot: {
        teamId: 1,
        toyId: 8,
        clubTech: { "101": 60 },
        heroes: [
          {
            position: 0,
            heroId: 101,
            fish: 1304,
            pearls: { id: 11, skillId: 1033007, slotMap: { "1": 6, "2": 5 } },
          },
          { position: 1, heroId: 113, fish: 1213 },
        ],
      },
    })
  );
  assert.ok(snapshotHtml.includes("司马懿"));
  assert.ok(snapshotHtml.includes("曹仁"));
  assert.ok(snapshotHtml.includes("赤羽"));
  assert.ok(snapshotHtml.includes("龙鱼·坚盾"));
  assert.ok(snapshotHtml.includes("碎盾"));
  assert.ok(snapshotHtml.includes("1:红色(6)"));
  assert.ok(snapshotHtml.includes("驱蚊花露水 (#8)"));
  assert.ok(snapshotHtml.includes("司马懿队"));
  assert.ok(snapshotHtml.includes("空位"));

  const opponentHtml = renderToStaticMarkup(
    React.createElement(OpponentFormationBoard, {
      targetId: 9001,
      verified: true,
      heroes: [
        { slot: 1, heroId: 111, level: 4000 },
        { slot: 3, heroId: 106, level: 4000 },
        { slot: 4, heroId: 105, name: "周瑜", level: 4000 },
      ],
    })
  );
  assert.ok(opponentHtml.includes("前排（1–2 号位）"));
  assert.ok(opponentHtml.includes("后排（3–5 号位）"));
  assert.ok(opponentHtml.includes("流派：吴国"));
  assert.ok(opponentHtml.includes("孙策 (#111)"));
  assert.ok(opponentHtml.includes("太史慈 (#106)"));
  assert.ok(opponentHtml.includes("周瑜"));

  const unorderedHtml = renderToStaticMarkup(
    React.createElement(UnorderedHeroGrid, {
      heroIds: [101, 113],
    })
  );
  assert.ok(unorderedHtml.includes("司马懿"));
  assert.ok(unorderedHtml.includes("曹仁"));
  assert.ok(!unorderedHtml.includes("前排（1–2 号位）"));
});
