import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RoleSummary } from "@xyzw/contracts";
import { queryKeys } from "@/lib/query-keys";
import { PushStageContent } from "@/features/tokens/components/quick-actions/PushStageQuickContent";
import {
  extractSyncedPushLevel,
  recordSyncedPushLevel,
  resolveDisplayedPushLevel,
} from "./pushLevelSync";

const ROLE_A = "850330df-171d-497a-a812-8a7317456753";
const ROLE_B = "950330df-171d-497a-a812-8a7317456754";

test("extractSyncedPushLevel validates non-negative integer levels and timestamps", () => {
  assert.equal(extractSyncedPushLevel(null), null);
  assert.equal(extractSyncedPushLevel({ executedAt: "2026-12-29T12:00:00.000Z" }), null);
  assert.equal(
    extractSyncedPushLevel({ level: -1, executedAt: "2026-12-29T12:00:00.000Z" }),
    null
  );
  assert.deepEqual(
    extractSyncedPushLevel({ level: 6824, executedAt: "2026-12-29T12:00:00.000Z" }),
    { level: 6824, syncedAtMs: Date.parse("2026-12-29T12:00:00.000Z") }
  );
});

test("resolveDisplayedPushLevel handles idle sync, stale runs, startup grace, live runs, and post-run progress", () => {
  const t0 = Date.parse("2026-12-29T12:00:00.000Z");
  const t1 = Date.parse("2026-12-29T12:05:00.000Z");

  // 1. Never ran a push job before -> display live synced level instead of null
  assert.equal(
    resolveDisplayedPushLevel(
      { running: false, level: null, run: null },
      { level: 6824, syncedAtMs: t0 }
    ),
    6824
  );

  // 2. Old push run from earlier had stale level -> newer live level sync wins
  assert.equal(
    resolveDisplayedPushLevel(
      {
        running: false,
        level: 5000,
        run: {
          startedAt: "2026-12-28T10:00:00.000Z",
          finishedAt: "2026-12-28T10:10:00.000Z",
        },
      },
      { level: 6824, syncedAtMs: t0 }
    ),
    6824
  );

  // 3. Push job just started (pushStatus.level still null) -> keep synced level instead of flashing —
  assert.equal(
    resolveDisplayedPushLevel(
      { running: true, level: null, run: null },
      { level: 6824, syncedAtMs: t0 }
    ),
    6824
  );

  // 4. Active push loop reports live stage -> live pushStatus.level wins
  assert.equal(
    resolveDisplayedPushLevel(
      { running: true, level: 6826, run: null },
      { level: 6824, syncedAtMs: t0 }
    ),
    6826
  );

  // 5. Push job finished after earlier sync -> fresher post-run level wins and does not revert
  assert.equal(
    resolveDisplayedPushLevel(
      {
        running: false,
        level: 6850,
        run: {
          startedAt: "2026-12-29T12:01:00.000Z",
          finishedAt: "2026-12-29T12:04:00.000Z",
        },
      },
      { level: 6824, syncedAtMs: t0 }
    ),
    6850
  );

  // 6. Manual level sync after push job finished -> fresher synced level wins again
  assert.equal(
    resolveDisplayedPushLevel(
      {
        running: false,
        level: 6850,
        run: {
          startedAt: "2026-12-29T12:01:00.000Z",
          finishedAt: "2026-12-29T12:04:00.000Z",
        },
      },
      { level: 6860, syncedAtMs: t1 }
    ),
    6860
  );
});

test("PushStageContent displays live synced stage from React Query cache isolated per role", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  recordSyncedPushLevel(client, ROLE_A, {
    level: 6824,
    executedAt: "2026-12-29T12:00:00.000Z",
  });
  client.setQueryData(queryKeys.gamePushStatus(ROLE_A), {
    running: false,
    level: null,
    run: null,
    logs: [],
  });
  client.setQueryData(queryKeys.gamePushStatus(ROLE_B), {
    running: false,
    level: null,
    run: null,
    logs: [],
  });

  const baseRole: RoleSummary = {
    id: ROLE_A,
    name: "测试号",
    server: "503服",
    tokenMasked: "****1234",
    connectionState: "connected",
    autoTaskEnabled: true,
    lastActiveAt: "2026-12-29T00:00:00.000Z",
    createdAt: "2026-12-29T00:00:00.000Z",
    gameRoleId: "1001",
    avatarUrl: null,
    power: 1000000,
  };

  const htmlA = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(PushStageContent, { role: baseRole, onClose: () => {} })
    )
  );
  assert.ok(htmlA.includes("6824"));
  assert.ok(htmlA.includes("已通过 6823 / 10000 关"));
  assert.ok(htmlA.includes("68.23%"));

  const htmlB = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(PushStageContent, {
        role: { ...baseRole, id: ROLE_B },
        onClose: () => {},
      })
    )
  );
  assert.equal(htmlB.includes("6824"), false);
  assert.ok(htmlB.includes("已通过 — / 10000 关"));
});
