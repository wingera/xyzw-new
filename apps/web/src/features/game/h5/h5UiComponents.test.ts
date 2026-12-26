import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import type { RoleSummary } from "@xyzw/contracts";
import type { H5FeatureItem } from "../api";
import type { H5WindowState } from "../h5Window";
import { H5ScriptPicker } from "./H5ScriptPicker";
import { H5LaunchModalContent } from "@/features/tokens/components/quick-actions/H5LaunchModalContent";
import { H5MobileHeader, H5MinimizedPill } from "./H5MobileToolbar";

const SAMPLE_ROLE: RoleSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "测试咸鱼",
  server: "100服",
  tokenMasked: "tok***1234",
  connectionState: "connected",
  autoTaskEnabled: false,
  lastActiveAt: null,
  createdAt: "2026-12-20T00:00:00.000Z",
};

const SAMPLE_FEATURES: H5FeatureItem[] = [
  {
    id: "d1",
    name: "Monster",
    category: "日常使用",
    version: "1.0.5",
    description: "Monster - 游戏功能助手",
    published: true,
  },
  {
    id: "f4",
    name: "自动蟠桃1.0",
    category: "游戏副本",
    version: "1.0.0",
    description: "在蟠桃面板中自动布阵、上船",
    conflictsWith: ["f5"],
    published: true,
  },
  {
    id: "f5",
    name: "自动蟠桃2.0",
    category: "游戏副本",
    version: "2.0.3",
    description: "自动布阵上船并挑战敌方",
    conflictsWith: ["f4"],
    published: true,
  },
  {
    id: "e1",
    name: "俱乐部增强",
    category: "游戏增强",
    version: "1.0.1",
    description: "在俱乐部成员列表显示常用阵容标签",
    published: true,
  },
];

test("H5ScriptPicker renders Monster categories, checkboxes, descriptions, and mutual exclusion hints", () => {
  const html = renderToStaticMarkup(
    React.createElement(H5ScriptPicker, {
      features: SAMPLE_FEATURES,
      enabledIds: ["d1", "f5"],
      onToggleFeature: () => {},
      onAddCustomId: () => true,
      onRemoveId: () => {},
      onClearAll: () => {},
    })
  );

  assert.ok(html.includes("H5 脚本选项"));
  assert.ok(html.includes("已勾选 2 / 4"));
  for (const cat of ["全部", "日常使用", "游戏副本", "游戏增强"]) {
    assert.ok(html.includes(cat), `missing category ${cat}`);
  }
  assert.ok(html.includes('type="checkbox"'));
  assert.ok(html.includes("Monster - 游戏功能助手"));
  assert.ok(html.includes("与 自动蟠桃1.0 互斥"));
});

test("H5LaunchModalContent removes manual BIN confirmation checkbox and shows script picker", () => {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  qc.setQueryData(["game", "h5", "features"], { items: SAMPLE_FEATURES });
  qc.setQueryData(["game", SAMPLE_ROLE.id, "h5", "preset"], { enabled: ["d1"] });
  qc.setQueryData(["game", SAMPLE_ROLE.id, "h5", "status"], { state: "ready" });
  qc.setQueryData(["bins"], {
    items: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        roleId: SAMPLE_ROLE.id,
        filename: "role.bin",
        sizeBytes: 1024,
        sha256: "a".repeat(64),
        source: "wechat_direct_scan",
        uploadedAt: "2026-12-26T00:00:00.000Z",
      },
    ],
    scannedRolesWithoutBin: [],
  });

  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(
        QueryClientProvider,
        { client: qc },
        React.createElement(H5LaunchModalContent, {
          role: SAMPLE_ROLE,
          onClose: () => {},
        })
      )
    )
  );

  assert.ok(!html.includes("确认使用此角色登录"));
  assert.ok(!html.includes("确认登录角色"));
  assert.ok(!html.includes("启动文件（BIN）"));
  assert.ok(html.includes("H5 脚本选项"));
  assert.ok(html.includes("Monster"));
});

test("H5MobileHeader and H5MinimizedPill render compact mobile controls without stacking bars", () => {
  const session: H5WindowState = {
    roleId: SAMPLE_ROLE.id,
    roleName: SAMPLE_ROLE.name,
    roleServer: SAMPLE_ROLE.server,
    phase: "ready",
    active: true,
    message: "游戏场景已加载。",
    frameSrc: "/game/index.html",
    launchSeq: 1,
  };

  const headerHtml = renderToStaticMarkup(
    React.createElement(H5MobileHeader, {
      currentSession: session,
      switcherCount: 2,
      isRecordingCurrent: false,
      controlsSheetOpen: false,
      failedScriptCount: 0,
      sync: false,
      onOpenControls: () => {},
      onHideChrome: () => {},
      onMinimize: () => {},
      onCloseRole: () => {},
      onDismissStopped: () => {},
    })
  );

  assert.ok(headerHtml.includes("h-11"));
  assert.ok(headerHtml.includes("+1"));
  assert.ok(headerHtml.includes("打开游戏控制菜单"));
  assert.ok(headerHtml.includes("隐藏顶栏以全屏显示游戏画面"));
  assert.ok(headerHtml.includes("收起游戏画面，后台继续运行"));
  assert.ok(headerHtml.includes("结束游戏并释放角色占用"));

  const pillHtml = renderToStaticMarkup(
    React.createElement(H5MinimizedPill, {
      currentSession: session,
      activeCount: 2,
      isRecordingCurrent: false,
      onExpand: () => {},
      onClose: () => {},
    })
  );
  assert.ok(pillHtml.includes("测试咸鱼"));
  assert.ok(pillHtml.includes("+1"));
});
