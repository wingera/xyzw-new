import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  GameFileCacheNameSchema,
  GameFileCacheStateSchema,
  type GameFileCacheState,
} from "@xyzw/contracts";
import { queryKeys } from "@/lib/query-keys";
import {
  fetchAdminGameCacheFile,
  fetchAdminGameFileCache,
  refreshAdminGameFileCache,
} from "@/features/admin/api";
import { GameFileCachePanel } from "./GameFileCachePanel";

const contents = new Uint8Array([1, 0, 2, 99]);
const entry = {
  version: "v2.58.1",
  hash: "637cb",
  bytes: contents.length,
  sha256: createHash("sha256").update(contents).digest("hex"),
  updatedAt: "2026-12-29T08:00:00.000Z",
};

function sample(): GameFileCacheState {
  return {
    gameVersion: "v2.60.2",
    files: GameFileCacheNameSchema.options.map((name) => ({
      name,
      upstreamHash: name === "main" ? "e1798" : entry.hash,
      cached: name === "game" ? null : { ...entry },
      damaged: false,
    })),
  };
}

function render(state: GameFileCacheState, online = true, configured = true) {
  const client = new QueryClient();
  client.setQueryData(queryKeys.adminGameFileCache, state);
  return renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(GameFileCachePanel, {
        enabled: false,
        configured,
        remoteSyncEnabled: online,
      }),
    ),
  );
}

test("admin file cache displays actual totals, version drift and safe offline actions", () => {
  const state = sample();
  state.runtime = { enabled: true, delivered: 3, revalidated: 2, missed: 1 };
  const html = render(state);
  assert.match(html, /H5 优先使用/);
  assert.match(html, /发送 3 次 · 浏览器复用 2 次 · 未命中 1 次/);
  for (const value of [
    "文件缓存",
    "全部更新",
    "游戏版本",
    "v2.60.2",
    "v2.58.1",
    "2 / 3",
    "8 B",
    "637cb",
    "e1798",
    "未缓存",
    "可更新",
    "版本不同",
  ])
    assert.ok(html.includes(value), value);
  assert.match(html, /aria-label="下载 game"[^>]*disabled/);
  assert.doesNotMatch(html, /aria-label="下载 main"[^>]*disabled/);
  const offline = render(state, false);
  assert.match(offline, /在线同步已关闭/);
  assert.match(offline, /aria-label="刷新 main"[^>]*disabled/);
  assert.doesNotMatch(offline, /aria-label="下载 main"[^>]*disabled/);
  const disabled = render(state, false, false);
  assert.match(disabled, /GAME_ASSETS_ROOT/);
  assert.doesNotMatch(disabled, /v2.58.1/);
  state.files[0]!.damaged = true;
  state.files[1]!.cached!.version = "2.60.2";
  const mixed = render(state);
  assert.match(mixed, /混合版本/);
  assert.match(mixed, /已损坏/);
  assert.match(mixed, /aria-label="下载 game"[^>]*disabled/);
  assert.throws(() =>
    GameFileCacheStateSchema.parse({
      ...state,
      files: Array(3).fill(state.files[0]),
    }),
  );
});

test("cache API uses strict targets, CSRF and digest-pinned binary downloads", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const base = "/api/v1/admin/game-assets/file-cache";
  const calls: string[] = [];
  let mode = "ok";
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/v1/auth/csrf")
      return Response.json({ ok: true, data: { csrfToken: "synthetic-test" } });
    calls.push(url);
    assert.equal(init?.credentials, "include");
    assert.equal(init?.cache, "no-store");
    if (url === base + "/refresh") {
      assert.equal(init?.method, "POST");
      assert.equal(
        new Headers(init.headers).get("X-CSRF-Token"),
        "synthetic-test",
      );
      assert.deepEqual(JSON.parse(String(init.body)), { target: "all" });
    }
    if (url === base || url === base + "/refresh")
      return Response.json({ ok: true, data: sample() });
    assert.equal(url, base + "/main/download?sha256=" + entry.sha256);
    if (mode === "expired") return new Response("", { status: 409 });
    if (mode === "html") return new Response("<html></html>");
    return new Response(
      mode === "ok" ? contents : new Uint8Array(contents.length),
      {
        headers: { "content-type": "application/octet-stream" },
      },
    );
  };
  assert.deepEqual(await fetchAdminGameFileCache(), sample());
  assert.deepEqual(await refreshAdminGameFileCache("all"), sample());
  const file = await fetchAdminGameCacheFile("main", entry);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), contents);
  for (mode of ["expired", "html", "corrupt"])
    await assert.rejects(fetchAdminGameCacheFile("main", entry));
  await assert.rejects(
    fetchAdminGameCacheFile("main", { ...entry, sha256: "../" }),
  );
  assert.equal(calls.length, 6);
});
