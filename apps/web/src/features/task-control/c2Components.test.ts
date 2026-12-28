import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DailyTaskStatusCard } from "@/features/role-settings/components/DailyTaskStatusCard";
import { RoleLogsDailySection } from "@/features/tokens/components/quick-actions/RoleLogsDailySection";
import { ResourceLogsSection } from "@/features/game/components/ResourceLogsSection";
import { OperationLogsSection } from "./components/OperationLogsSection";
import type { DailyStatusViewState } from "./dailyStatus";
import type { ResourceLogsViewState } from "@/features/game/resourceLogs";
import type { OperationLogsViewState } from "./operationLogs";

const ROLE_A = "156cbaf7-1f62-4303-ac29-55a59613ac23";
const SAMPLE_3 = "d81af547-b394-4f98-9aa9-a1b165c42da3";
const BATCH_OPEN = "2b9e617c-c904-4aa6-a533-6d177f19be64";
const BATCH_FAILED = "d37febf8-3676-455d-b8b7-372b50e88f00";
const RUN_MANUAL = "cde635a1-bf6d-4029-bbac-3c52bfad5e3d";

test("C2 DailyTaskStatusCard renders emptyDay, verified claimStates, separate condition/rewardId, no claim button, and disables refresh on historical date", () => {
  const emptyState: DailyStatusViewState = {
    roleId: ROLE_A,
    selectedDate: "",
    data: {
      roleId: ROLE_A,
      sampledAt: null,
      configVersion: null,
      date: "2026-12-16",
      items: [],
    },
    loading: false,
    refreshing: false,
    error: null,
    errorStatus: null,
  };
  const emptyHtml = renderToStaticMarkup(
    React.createElement(DailyTaskStatusCard, {
      roleId: ROLE_A,
      todayShanghai: "2026-12-16",
      initialState: emptyState,
    })
  );
  assert.ok(emptyHtml.includes("待同步"));
  assert.ok(!emptyHtml.includes("条件 #1"));

  const verifiedState: DailyStatusViewState = {
    roleId: ROLE_A,
    selectedDate: "",
    data: {
      roleId: ROLE_A,
      sampledAt: "2026-12-15T17:04:26.891Z",
      configVersion: "demo",
      date: "2026-12-16",
      items: [
        {
          key: "daily.loginOnce",
          condition: 1,
          progress: null,
          target: 1,
          rewardId: 1,
          claimState: "claimed",
          status: "done",
          updatedAt: "2026-12-15T17:04:26.891Z",
          detail: "已领奖",
        },
        {
          key: "daily.arena",
          condition: 13,
          progress: 1,
          target: 1,
          rewardId: 8,
          claimState: "claimable",
          status: "done",
          updatedAt: "2026-12-15T17:04:26.891Z",
          detail: "1/1",
        },
        {
          key: "daily.shareOnce",
          condition: 2,
          progress: 1,
          target: 1,
          rewardId: null,
          claimState: "reached",
          status: "skipped",
          updatedAt: "2026-12-15T17:04:26.891Z",
        },
        {
          key: "daily.friendGold",
          condition: 3,
          progress: 0,
          target: 3,
          rewardId: 3,
          claimState: "incomplete",
          status: "pending",
          updatedAt: "2026-12-15T17:04:26.891Z",
        },
        {
          key: "daily.collectAnyJar",
          condition: 14,
          progress: null,
          target: 1,
          rewardId: 10,
          claimState: "unknown",
          status: "failed",
          updatedAt: "2026-12-15T17:04:26.891Z",
        },
      ],
    },
    loading: false,
    refreshing: false,
    error: null,
    errorStatus: null,
  };

  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(
      React.createElement(DailyTaskStatusCard, {
        roleId: ROLE_A,
        compact,
        todayShanghai: "2026-12-16",
        initialState: verifiedState,
      })
    );
    assert.ok(html.includes("已核验配置 demo"));
    assert.ok(html.includes("已领取"));
    assert.ok(html.includes("已核实可领取"));
    assert.ok(html.includes("已达参考目标"));
    assert.ok(html.includes("未完成"));
    assert.ok(html.includes("进度未知"));
    assert.ok(html.includes("条件 #13"));
    assert.ok(html.includes("领奖 ID #8"));
    assert.ok(html.includes("0 / 3"));
    assert.ok(html.includes("未知 / 1"));
    assert.ok(html.includes("执行：失败"));
    assert.ok(html.includes("执行：已跳过"));
    assert.ok(!html.includes("立即领取"));
    assert.ok(html.includes("可能顶号"));
  }

  // Historical date disables live refresh button
  const historicalHtml = renderToStaticMarkup(
    React.createElement(DailyTaskStatusCard, {
      roleId: ROLE_A,
      todayShanghai: "2026-12-16",
      initialState: { ...emptyState, selectedDate: "2026-12-15" },
    })
  );
  assert.ok(historicalHtml.includes("历史日期已禁用连服刷新"));
  assert.match(historicalHtml, /<button[^>]*disabled=""[^>]*>.*刷新并核验今日/);

  // C2-02 component guard: stale yesterday data on default today MUST NOT render claimable items
  const staleYesterdayHtml = renderToStaticMarkup(
    React.createElement(DailyTaskStatusCard, {
      roleId: ROLE_A,
      todayShanghai: "2026-12-16",
      initialState: {
        ...verifiedState,
        selectedDate: "",
        data: { ...verifiedState.data!, date: "2026-12-15" },
      },
    })
  );
  assert.ok(!staleYesterdayHtml.includes("已核实可领取"));
  assert.ok(staleYesterdayHtml.includes("待同步"));
});

test("C2 ResourceLogsSection renders same-sample grouping, unmerged legacy null rows, anchor pagination, and non-attribution disclaimer", () => {
  const state: ResourceLogsViewState = {
    roleId: ROLE_A,
    date: "",
    key: "",
    pageSize: 4,
    anchor: 8,
    pagination: { page: 1, pageSize: 4, total: 8, hasMore: true },
    items: [
      {
        id: 8,
        key: "wooden-chest",
        value: 47,
        delta: -21,
        sampleId: SAMPLE_3,
        createdAt: "2026-12-15T17:04:26.936Z",
      },
      {
        id: 7,
        key: "fish-pearl",
        value: 0,
        delta: -10,
        sampleId: SAMPLE_3,
        createdAt: "2026-12-15T17:04:26.936Z",
      },
      {
        id: 6,
        key: "salty-fish-coin",
        value: 10,
        delta: 10,
        sampleId: null,
        createdAt: "2026-12-15T17:04:26.936Z",
      },
    ],
    loading: false,
    loadingMore: false,
    error: null,
    errorStatus: null,
  };

  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(
      React.createElement(ResourceLogsSection, {
        roleId: ROLE_A,
        compact,
        todayShanghai: "2026-12-16",
        initialState: state,
      })
    );
    assert.ok(html.includes("同次采样 #d81af547（2 项）"));
    assert.ok(html.includes("旧记录（无采样 ID · 独立展示）"));
    assert.ok(html.includes("不归因于单次任务收益或消耗"));
    assert.ok(html.includes("锚点 #8"));
    assert.ok(html.includes("加载更多"));
  }

  // C2-05 component check: after 400 clears state, error & retry remain while old balance & load-more vanish
  const cleared400Html = renderToStaticMarkup(
    React.createElement(ResourceLogsSection, {
      roleId: ROLE_A,
      todayShanghai: "2026-12-16",
      initialState: {
        ...state,
        anchor: null,
        pagination: null,
        items: [],
        error: "参数错误（400）：无效页码",
        errorStatus: 400,
      },
    })
  );
  assert.ok(cleared400Html.includes("参数错误（400）"));
  assert.ok(cleared400Html.includes("重试"));
  assert.ok(!cleared400Html.includes("加载更多"));
  assert.ok(!cleared400Html.includes("同次采样 #d81af547"));
});

test("C2 OperationLogsSection renders big integer verbatim, unknown type/itemId, null vs empty array, unconfirmed alert, manual run, and partial page warning", () => {
  const state: OperationLogsViewState = {
    roleId: ROLE_A,
    date: "",
    runId: "",
    batchId: "",
    pageSize: 20,
    anchor: 7,
    pagination: { page: 1, pageSize: 20, total: 25, hasMore: true },
    items: [
      {
        id: 7,
        batchId: RUN_MANUAL,
        runId: RUN_MANUAL,
        source: "manual",
        action: "daily-tasks",
        sequence: 1,
        createdAt: "2026-12-15T17:04:26.994Z",
        receipt: {
          command: "mail_claimallattachment",
          requestedCount: null,
          requestedResource: null,
          status: "responded",
          rewards: [{ type: 3, itemId: 1034, quantity: "5", key: "fish-pearl" }],
          costs: [],
        },
      },
      {
        id: 6,
        batchId: BATCH_FAILED,
        runId: null,
        source: "action",
        action: "chest",
        sequence: 2,
        createdAt: "2026-12-15T17:04:26.977Z",
        receipt: {
          command: "item_openbox",
          requestedCount: 10,
          requestedResource: "wooden-chest",
          status: "unconfirmed",
          rewards: null,
          costs: null,
        },
      },
      {
        id: 3,
        batchId: BATCH_OPEN,
        runId: null,
        source: "action",
        action: "chest",
        sequence: 3,
        createdAt: "2026-12-15T17:04:26.960Z",
        receipt: {
          command: "item_openbox",
          requestedCount: 1,
          requestedResource: "wooden-chest",
          status: "responded",
          rewards: [
            { type: 52, itemId: 100001, quantity: "9007199254740993", key: "salty-fish-coin" },
            { type: 3, itemId: 1019, quantity: "21", key: null },
          ],
          costs: [{ type: 3, itemId: 2001, quantity: "1", key: "wooden-chest" }],
        },
      },
    ],
    loading: false,
    loadingMore: false,
    error: null,
    errorStatus: null,
  };

  for (const compact of [false, true]) {
    const html = renderToStaticMarkup(
      React.createElement(OperationLogsSection, {
        roleId: ROLE_A,
        compact,
        todayShanghai: "2026-12-16",
        initialState: state,
      })
    );
    assert.ok(html.includes("9007199254740993"));
    assert.ok(html.includes("未知物品 (type 3 / itemId 1019)"));
    assert.ok(html.includes("执行结果未确认，请先核对"));
    assert.ok(html.includes("未知（缺少可信奖励明细）"));
    assert.ok(html.includes("回包明确为空（无消耗明细）"));
    assert.ok(html.includes("手动任务"));
    assert.ok(html.includes("站内手动操作"));
    assert.ok(html.includes("本页明细不代表整批总计"));
    assert.ok(html.includes("锚点 #7"));
    assert.ok(html.includes("加载更多"));
  }
});

test("RoleLogsDailySection counts completed items (claimed + claimable + reached), surfaces sync errors, and shares state with DailyTaskStatusCard", () => {
  const unverifiedReachedState: DailyStatusViewState = {
    roleId: ROLE_A,
    selectedDate: "",
    data: {
      roleId: ROLE_A,
      sampledAt: "2026-12-15T17:04:26.891Z",
      configVersion: null,
      date: "2026-12-16",
      items: [
        {
          key: "daily.loginOnce",
          condition: 1,
          progress: 1,
          target: 1,
          rewardId: null,
          claimState: "reached",
          status: "done",
          updatedAt: "2026-12-15T17:04:26.891Z",
          detail: "1/1",
        },
        {
          key: "daily.arena",
          condition: 13,
          progress: 1,
          target: 1,
          rewardId: null,
          claimState: "reached",
          status: "done",
          updatedAt: "2026-12-15T17:04:26.891Z",
          detail: "1/1",
        },
        {
          key: "daily.friendGold",
          condition: 3,
          progress: 0,
          target: 3,
          rewardId: null,
          claimState: "incomplete",
          status: "pending",
          updatedAt: "2026-12-15T17:04:26.891Z",
          detail: "0/3",
        },
      ],
    },
    loading: false,
    refreshing: false,
    error: "连接游戏服失败（502）",
    errorStatus: 502,
  };

  const collapsedHtml = renderToStaticMarkup(
    React.createElement(RoleLogsDailySection, {
      roleId: ROLE_A,
      todayShanghai: "2026-12-16",
      dailyStatusState: unverifiedReachedState,
      dailyController: null,
      detailOpen: false,
      onToggleDetail: () => {},
    })
  );
  assert.ok(collapsedHtml.includes(">2<"));
  assert.ok(collapsedHtml.includes("已完成"));
  assert.ok(collapsedHtml.includes("67%"));
  assert.ok(collapsedHtml.includes("已达标 2"));
  assert.ok(collapsedHtml.includes("已同步 3 项 · 完成 2 项"));
  assert.ok(collapsedHtml.includes("连接游戏服失败（502）"));

  const expandedHtml = renderToStaticMarkup(
    React.createElement(RoleLogsDailySection, {
      roleId: ROLE_A,
      todayShanghai: "2026-12-16",
      dailyStatusState: unverifiedReachedState,
      dailyController: null,
      detailOpen: true,
      onToggleDetail: () => {},
    })
  );
  assert.ok(expandedHtml.includes("官方日常进度"));
  assert.ok(expandedHtml.includes("已达参考目标"));
  assert.equal(
    expandedHtml.match(/连接游戏服失败（502）/g)?.length ?? 0,
    1
  );
});
