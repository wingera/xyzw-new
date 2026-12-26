import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import type {
  BatchImportRolesResponse,
  BinFileSummary,
  RoleSummary,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { clearCsrfTokenCache } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { fetchBinFilesList, fetchRolesList } from "@/features/tokens/api";
import { TokenImportCenterDialog } from "@/features/tokens/components/TokenImportCenterDialog";
import {
  createPostImportFeedbackBanner,
  runWxScanImportAndRefresh,
  type PostImportFeedbackBanner,
} from "@/features/tokens/importRefresh";

const SCAN_ID = "99999999-9999-4999-8999-999999999999";
const PROXY_ROLE_ID = "22222222-2222-4222-8222-222222222222";
const DIRECT_ROLE_ID = "11111111-1111-4111-8111-111111111111";
const BIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function error502(message = "Bad Gateway"): Response {
  return jsonResponse(
    {
      ok: false,
      error: { code: "UPSTREAM_ERROR", message },
      meta: { requestId: "req_502", timestamp: "2026-12-20T08:00:00.000Z" },
    },
    502
  );
}

function listItem(role: RoleSummary) {
  return {
    ...role,
    settingsMeta: {
      updatedAt: role.createdAt,
      groupLabel: null,
      pausedUntil: null,
      reconnectAfter: null,
    },
  };
}

const proxyRole: RoleSummary = {
  id: PROXY_ROLE_ID,
  name: "S1-代理角色",
  server: "S1",
  tokenMasked: "tok_***",
  connectionState: "disconnected",
  autoTaskEnabled: true,
  lastActiveAt: null,
  createdAt: "2026-12-20T08:00:00.000Z",
  gameRoleId: null,
};

const directRole: RoleSummary = {
  id: DIRECT_ROLE_ID,
  name: "1001服-咸鱼大王",
  server: "1001服",
  tokenMasked: "tok_***",
  connectionState: "disconnected",
  autoTaskEnabled: true,
  lastActiveAt: null,
  createdAt: "2026-12-20T08:00:00.000Z",
  gameRoleId: "440462810",
};

const directBin: BinFileSummary = {
  id: BIN_ID,
  filename: "direct.bin",
  sizeBytes: 2048,
  sha256: "0123456789abcdef0123456789abcdef",
  roleId: DIRECT_ROLE_ID,
  roleName: directRole.name,
  uploadedAt: "2026-12-20T08:00:00.000Z",
  source: "wechat_direct_scan",
  identityStatus: "matched",
};

test("one role list request carries versions, groups and pauses for 150 roles", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const paths: string[] = [];
  const items = Array.from({ length: 150 }, (_, i) => {
    const row = listItem({ ...proxyRole, id: crypto.randomUUID() });
    return {
      ...row,
      settingsMeta: {
        ...row.settingsMeta,
        groupLabel: "group-" + i,
        pausedUntil: i === 149 ? "2030-01-01T00:00:00.000Z" : null,
      },
    };
  });
  globalThis.fetch = async (input) => {
    paths.push(String(input));
    return jsonResponse({ ok: true, data: { items } });
  };
  const list = await fetchRolesList();
  assert.equal(list.items.length, 150);
  assert.deepEqual(list.items[149]?.settingsMeta, items[149]?.settingsMeta);
  assert.deepEqual(paths, ["/api/v1/roles"]);
  globalThis.fetch = async () => jsonResponse({ ok: true, data: { items: [proxyRole] } });
  await assert.rejects(fetchRolesList());
});

async function flushAsync() {
  for (let i = 0; i < 12; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function renderBannerHtml(banner: PostImportFeedbackBanner): string {
  return renderToStaticMarkup(
    React.createElement(
      Alert,
      { tone: banner.tone },
      React.createElement(
        "div",
        null,
        React.createElement("span", null, banner.message),
        React.createElement(
          Button,
          {
            type: "button",
            size: "sm",
            variant: "secondary",
            disabled: banner.actionDisabled,
          },
          banner.actionLabel
        )
      )
    )
  );
}

for (const failureMode of ["roles_502", "bins_502", "both_502"] as const) {
  test(`P2-02 ${failureMode}: post-import refresh 502 surfaces warning instead of stale cache and retry only refetches lists without re-posting import`, async () => {
    const originalFetch = globalThis.fetch;
    clearCsrfTokenCache();

    let importCalls = 0;
    let rolesCalls = 0;
    let binsCalls = 0;
    let failRoles = false;
    let failBins = false;

    const importResult: BatchImportRolesResponse = {
      importedCount: 0,
      skippedCount: 1,
      items: [],
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/v1/auth/csrf") {
        return jsonResponse({ ok: true, data: { csrfToken: "csrf_test" } });
      }
      if (url === `/api/v1/wechat-proxy/${SCAN_ID}/import` && method === "POST") {
        importCalls += 1;
        return jsonResponse({ ok: true, data: importResult });
      }
      if (url === "/api/v1/roles") {
        rolesCalls += 1;
        if (failRoles) return error502("角色网关 502");
        return jsonResponse({ ok: true, data: { items: [listItem(proxyRole)] } });
      }
      if (url === "/api/v1/bins") {
        binsCalls += 1;
        if (failBins) return error502("BIN 仓库 502");
        return jsonResponse({
          ok: true,
          data: { items: [], scannedRolesWithoutBin: [] },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    try {
      // Attach live QueryObservers matching mounted useRolesQuery/useBinFilesQuery hooks
      const rolesObserver = new QueryObserver(queryClient, {
        queryKey: queryKeys.roles,
        queryFn: () => fetchRolesList(),
        retry: false,
      });
      const binsObserver = new QueryObserver(queryClient, {
        queryKey: queryKeys.bins,
        queryFn: () => fetchBinFilesList(),
        retry: false,
        staleTime: 0,
      });
      const unsubRoles = rolesObserver.subscribe(() => {});
      const unsubBins = binsObserver.subscribe(() => {});

      try {
        // Wait for the mounted observers to complete initial pre-load of /roles and /bins
        await flushAsync();
        assert.equal(rolesCalls, 1);
        assert.equal(binsCalls, 1);
        assert.equal(queryClient.getQueryState(queryKeys.roles)?.status, "success");
        assert.equal(queryClient.getQueryState(queryKeys.bins)?.status, "success");

        // Inject 502 for post-import refresh
        failRoles = failureMode === "roles_502" || failureMode === "both_502";
        failBins = failureMode === "bins_502" || failureMode === "both_502";

        const { response, feedbackOptions } = await runWxScanImportAndRefresh({
          queryClient,
          scanId: SCAN_ID,
          payload: { ids: ["provider-sel-1"], template: "{server}-{name}" },
        });

        assert.equal(importCalls, 1);
        assert.equal(rolesCalls, 2);
        assert.equal(binsCalls, 2);
        assert.deepEqual(response, importResult);
        assert.equal(feedbackOptions.refreshFailed, true);
        assert.equal(feedbackOptions.binSummary, undefined);

        let openedBins = 0;
        const updates: PostImportFeedbackBanner[] = [];
        let currentBanner = createPostImportFeedbackBanner({
          queryClient,
          result: response,
          options: feedbackOptions,
          onOpenBins: () => {
            openedBins += 1;
          },
          onUpdateBanner: (next) => {
            currentBanner = next;
            updates.push(next);
          },
        });

        assert.equal(currentBanner.tone, "warn");
        assert.equal(currentBanner.actionLabel, "立即刷新");
        assert.match(currentBanner.message, /新增 0 个角色，跳过 1 个已有角色/);
        assert.match(currentBanner.message, /列表刷新失败/);
        assert.match(currentBanner.message, /502/);
        assert.doesNotMatch(currentBanner.message, /已自动保存并关联/);
        assert.doesNotMatch(currentBanner.message, /可直接用于 H5 启动/);

        const warnHtml = renderBannerHtml(currentBanner);
        assert.ok(warnHtml.includes("立即刷新"));
        assert.ok(warnHtml.includes("列表刷新失败"));

        // First retry while 502 persists: must keep warning & retry entry, and NEVER re-post import
        currentBanner.onAction();
        await flushAsync();
        assert.equal(importCalls, 1, "retry must not re-submit import");
        assert.equal(rolesCalls, 3);
        assert.equal(binsCalls, 3);
        assert.equal(currentBanner.tone, "warn");
        assert.equal(currentBanner.actionLabel, "立即刷新");
        assert.equal(currentBanner.actionDisabled, false);

        // Second retry after endpoints recover to 200: only refetches lists, then updates banner
        failRoles = false;
        failBins = false;
        currentBanner.onAction();
        await flushAsync();

        assert.equal(importCalls, 1, "successful retry must still never re-submit import");
        assert.equal(rolesCalls, 4);
        assert.equal(binsCalls, 4);
        assert.equal(currentBanner.tone, "info");
        assert.equal(currentBanner.actionLabel, "查看 BIN 仓库");
        assert.match(currentBanner.message, /未能确认本次涉及角色的 BIN 关联状态/);
        assert.doesNotMatch(currentBanner.message, /已自动保存并关联/);
        assert.doesNotMatch(currentBanner.message, /可直接用于 H5 启动/);

        currentBanner.onAction();
        assert.equal(openedBins, 1);
        assert.ok(updates.length >= 2);
      } finally {
        unsubRoles();
        unsubBins();
      }
    } finally {
      queryClient.clear();
      clearCsrfTokenCache();
      globalThis.fetch = originalFetch;
    }
  });
}

test("P2-01 + P2-02 end-to-end: direct linked import recovers cleanly after 502 retry and dialog renders without crashing", async () => {
  const originalFetch = globalThis.fetch;
  clearCsrfTokenCache();

  let importCalls = 0;
  let failBins = true;
  const importResult: BatchImportRolesResponse = {
    importedCount: 1,
    skippedCount: 0,
    items: [directRole],
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url === "/api/v1/auth/csrf") {
      return jsonResponse({ ok: true, data: { csrfToken: "csrf_direct" } });
    }
    if (url === `/api/v1/wechat-proxy/${SCAN_ID}/import` && method === "POST") {
      importCalls += 1;
      return jsonResponse({ ok: true, data: importResult });
    }
    if (url === "/api/v1/roles") {
      return jsonResponse({ ok: true, data: { items: [listItem(directRole)] } });
    }
    if (url === "/api/v1/bins") {
      if (failBins) return error502("BIN 502");
      return jsonResponse({
        ok: true,
        data: { items: [directBin], scannedRolesWithoutBin: [] },
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as typeof fetch;

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  try {
    // Pre-populate cache with a stale matched BIN to prove 502 refresh never falls back to stale cache
    failBins = false;
    await queryClient.fetchQuery({
      queryKey: queryKeys.roles,
      queryFn: () => fetchRolesList(),
    });
    await queryClient.fetchQuery({
      queryKey: queryKeys.bins,
      queryFn: () => fetchBinFilesList(),
    });
    failBins = true;

    // Verify TokenImportCenterDialog renders cleanly under QueryClientProvider
    const dialogHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(TokenImportCenterDialog, {
          open: false,
          onOpenChange: () => {},
          initialMode: "wxqrcode",
          roles: [],
          submitting: false,
          onCreateSingle: async () => {},
          onBatchImport: async () => {},
        })
      )
    );
    assert.equal(typeof dialogHtml, "string");

    const { response, feedbackOptions } = await runWxScanImportAndRefresh({
      queryClient,
      scanId: SCAN_ID,
      payload: { ids: ["440462810"], template: "{server}-{name}" },
    });

    assert.equal(importCalls, 1);
    assert.equal(feedbackOptions.refreshFailed, true);
    assert.equal(feedbackOptions.binSummary, undefined);

    let banner = createPostImportFeedbackBanner({
      queryClient,
      result: response,
      options: feedbackOptions,
      onOpenBins: () => {},
      onUpdateBanner: (next) => {
        banner = next;
      },
    });
    assert.equal(banner.tone, "warn");
    assert.equal(banner.actionLabel, "立即刷新");

    // Recover /bins and click retry -> resolves direct linked BIN without re-posting import
    failBins = false;
    banner.onAction();
    await flushAsync();

    assert.equal(importCalls, 1);
    assert.equal(banner.tone, "ok");
    assert.equal(banner.actionLabel, "查看 BIN 仓库");
    assert.match(banner.message, /已在「BIN 仓库」查到本次 1 个角色的已关联登录 BIN（身份已核实）/);
  } finally {
    queryClient.clear();
    clearCsrfTokenCache();
    globalThis.fetch = originalFetch;
  }
});

test("P2-01 end-to-end same-server proxy selection ID collision vs non-collision control never borrows role Alpha's matched BIN", async () => {
  const originalFetch = globalThis.fetch;
  clearCsrfTokenCache();

  const alphaRole: RoleSummary = {
    id: "44444444-4444-4444-8444-444444444444",
    name: "1001服-角色甲",
    server: "1001服",
    tokenMasked: "tok_***",
    connectionState: "disconnected",
    autoTaskEnabled: true,
    lastActiveAt: null,
    createdAt: "2026-12-20T08:00:00.000Z",
    gameRoleId: "90001",
  };
  const betaRole: RoleSummary = {
    id: "55555555-5555-4555-8555-555555555555",
    name: "1001服-角色乙",
    server: "1001服",
    tokenMasked: "tok_***",
    connectionState: "disconnected",
    autoTaskEnabled: true,
    lastActiveAt: null,
    createdAt: "2026-12-20T08:05:00.000Z",
    gameRoleId: "95002",
  };
  const alphaBin: BinFileSummary = {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    filename: "alpha.bin",
    sizeBytes: 2048,
    sha256: "fedcba9876543210fedcba9876543210",
    roleId: alphaRole.id,
    roleName: alphaRole.name,
    uploadedAt: "2026-12-20T08:00:00.000Z",
    source: "manual_upload",
    fileRoleId: "90001",
    identityStatus: "matched",
  };

  for (const selectionId of ["90001", "80999"] as const) {
    let round = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/v1/auth/csrf") {
        return jsonResponse({ ok: true, data: { csrfToken: "csrf_collision" } });
      }
      if (url === `/api/v1/wechat-proxy/${SCAN_ID}/import` && method === "POST") {
        round += 1;
        const data: BatchImportRolesResponse =
          round === 1
            ? { importedCount: 1, skippedCount: 0, items: [betaRole] }
            : { importedCount: 0, skippedCount: 1, items: [] };
        return jsonResponse({ ok: true, data });
      }
      if (url === "/api/v1/roles") {
        return jsonResponse({
          ok: true,
          data: { items: [alphaRole, betaRole].map(listItem) },
        });
      }
      if (url === "/api/v1/bins") {
        return jsonResponse({
          ok: true,
          data: { items: [alphaBin], scannedRolesWithoutBin: [] },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    try {
      // Round 1: first import of Beta (created) -> missing BIN, never borrows Alpha's BIN
      const first = await runWxScanImportAndRefresh({
        queryClient,
        scanId: SCAN_ID,
        payload: { ids: [selectionId], template: "{server}-{name}" },
      });
      const firstBanner = createPostImportFeedbackBanner({
        queryClient,
        result: first.response,
        options: first.feedbackOptions,
        onOpenBins: () => {},
        onUpdateBanner: () => {},
      });
      assert.equal(first.feedbackOptions.binSummary?.missingCount, 1);
      assert.equal(first.feedbackOptions.binSummary?.linkedMatchedCount, 0);
      assert.equal(firstBanner.tone, "info");
      assert.match(firstBanner.message, /未在「BIN 仓库」查到本次导入角色的关联启动文件/);
      assert.doesNotMatch(firstBanner.message, /身份已核实/);

      // Round 2: duplicate import of Beta (skipped) -> unresolved, NEVER borrows Alpha's BIN
      const second = await runWxScanImportAndRefresh({
        queryClient,
        scanId: SCAN_ID,
        payload: { ids: [selectionId], template: "{server}-{name}" },
      });
      const secondBanner = createPostImportFeedbackBanner({
        queryClient,
        result: second.response,
        options: second.feedbackOptions,
        onOpenBins: () => {},
        onUpdateBanner: () => {},
      });
      assert.equal(second.feedbackOptions.binSummary?.unresolvedCount, 1);
      assert.equal(second.feedbackOptions.binSummary?.linkedMatchedCount, 0);
      assert.equal(secondBanner.tone, "info");
      assert.match(secondBanner.message, /未能确认本次涉及角色的 BIN 关联状态/);
      assert.doesNotMatch(secondBanner.message, /已关联登录 BIN/);
      assert.doesNotMatch(secondBanner.message, /身份已核实/);
    } finally {
      queryClient.clear();
    }
  }

  clearCsrfTokenCache();
  globalThis.fetch = originalFetch;
});
