import test from "node:test";
import assert from "node:assert/strict";
import type { H5SessionBootstrap } from "@xyzw/contracts";
import { ApiClientError } from "@/lib/api-client";
import { missingH5Requirements } from "./h5Features";
import {
  createH5WorkbenchController,
  isSameWorkbenchOrigin,
  type H5ControllerDeps,
} from "./h5Window";

const ORIGIN = "http://localhost:5173";
const ROLE_ID = "11111111-1111-4111-8111-111111111111";
const BIN_ID = "22222222-2222-4222-8222-222222222222";
const LEASE_ID = "33333333-3333-4333-8333-333333333333";

test("preset dependency hints cover missing transitive choices and clear when repaired", () => {
  const features = [
    { id: "d1", name: "Base", category: "test", published: true },
    { id: "d2", name: "First", category: "test", published: true, requires: ["d1"] },
    { id: "d3", name: "Second", category: "test", published: true, requires: ["d2"] },
  ];
  assert.deepEqual(missingH5Requirements(["d3"], features), ["d3 需要先启用 d2"]);
  assert.deepEqual(missingH5Requirements(["d2", "d3"], features), ["d2 需要先启用 d1"]);
  assert.deepEqual(missingH5Requirements(["d1", "d2", "d3", "f1"], features), []);
  assert.deepEqual(missingH5Requirements([], features), []);
});

function makeBootstrap(): H5SessionBootstrap {
  return {
    type: "xyfb-h5-session-bootstrap",
    session: {
      cookieName: "XYFB_H5_0123456789abcdef0123456789abcdef",
      expiresAt: Date.now() + 60_000,
      heartbeatIntervalSeconds: 20,
      serverId: "1001",
      scripts: [],
    },
  };
}

function createHarness(overrides: Partial<H5ControllerDeps> = {}) {
  const listeners = new Map<string, Set<EventListener>>();
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextTimerId = 1;
  let currentNow = 1_700_000_000_000;
  let authChangeCallback: (() => void) | null = null;
  const closedLeases: Array<{ roleId: string; leaseId: string }> = [];

  const deps: H5ControllerDeps = {
    launchH5: async (roleId, request) => ({
      leaseId: LEASE_ID,
      expiresAt: new Date(currentNow + 60_000).toISOString(),
      role: { id: roleId, name: "测试咸鱼", server: "100服" },
      binId: request?.binId ?? BIN_ID,
    }),
    fetchH5Context: async (roleId) => ({
      expiresAt: new Date(currentNow + 60_000).toISOString(),
      role: { id: roleId, name: "测试咸鱼", server: "100服" },
      binId: BIN_ID,
      preset: { enabled: [] },
    }),
    issueH5Session: async () => makeBootstrap(),
    renewH5: async (roleId) => ({
      leaseId: LEASE_ID,
      expiresAt: new Date(currentNow + 80_000).toISOString(),
      role: { id: roleId, name: "测试咸鱼", server: "100服" },
      binId: BIN_ID,
    }),
    closeH5: async (roleId, leaseId) => {
      closedLeases.push({ roleId, leaseId });
      return { closed: true };
    },
    clientPath: "/game/index.html",
    getOrigin: () => ORIGIN,
    addWindowListener: (type, listener, options) => {
      let bucket = listeners.get(type);
      if (!bucket) {
        bucket = new Set();
        listeners.set(type, bucket);
      }
      bucket.add(listener);
      options.signal?.addEventListener(
        "abort",
        () => {
          bucket?.delete(listener);
        },
        { once: true }
      );
    },
    subscribeAuthUserChange: (cb) => {
      authChangeCallback = cb;
      return () => {
        if (authChangeCallback === cb) authChangeCallback = null;
      };
    },
    setTimeout: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => {
      if (id !== undefined) timers.delete(id);
    },
    now: () => currentNow,
    ...overrides,
  };

  const controller = createH5WorkbenchController(deps);

  function dispatchMessage(event: {
    origin: string;
    source: unknown;
    data: unknown;
  }) {
    for (const listener of [...(listeners.get("message") ?? [])]) {
      listener(event as unknown as Event);
    }
  }

  function triggerAuthChange() {
    authChangeCallback?.();
  }

  async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
    }
  }

  return {
    controller,
    closedLeases,
    timers,
    dispatchMessage,
    triggerAuthChange,
    flushMicrotasks,
    advanceNow(ms: number) {
      currentNow += ms;
    },
  };
}

test("isSameWorkbenchOrigin accepts exact same origin and rejects opaque/cross-origin", () => {
  assert.equal(isSameWorkbenchOrigin({ origin: ORIGIN }, ORIGIN), true);
  assert.equal(isSameWorkbenchOrigin({ origin: "null" }, ORIGIN), false);
  assert.equal(
    isSameWorkbenchOrigin({ origin: "https://evil.example" }, ORIGIN),
    false
  );
  assert.equal(
    isSameWorkbenchOrigin({ origin: "http://localhost:5174" }, ORIGIN),
    false
  );
});

test("embedded H5 lifecycle mounts iframe after session bootstrap and enforces origin/source checks", async () => {
  const harness = createHarness();
  const { controller } = harness;

  controller.openGameWindow(ROLE_ID, BIN_ID, {
    name: "测试咸鱼",
    server: "100服",
  });

  // Immediately visible in workbench before session finishes; iframe src must not load yet
  let state = controller.useStore.getState();
  assert.equal(state.panelOpen, true);
  assert.equal(state.focusedRoleId, ROLE_ID);
  assert.equal(state.sessions[ROLE_ID]?.phase, "launching");
  assert.equal(state.sessions[ROLE_ID]?.frameSrc, null);

  await harness.flushMicrotasks();

  state = controller.useStore.getState();
  assert.equal(state.sessions[ROLE_ID]?.phase, "connecting");
  assert.equal(state.sessions[ROLE_ID]?.frameSrc, "/game/index.html");

  const sent: Array<{ payload: unknown; targetOrigin: string }> = [];
  const iframeWindow = {
    postMessage(payload: unknown, targetOrigin: string) {
      sent.push({ payload, targetOrigin });
    },
  };
  const otherWindow = {
    postMessage() {
      assert.fail("untrusted source must never receive bootstrap");
    },
  };

  controller.attachGameFrame(ROLE_ID, state.sessions[ROLE_ID]!.launchSeq, {
    contentWindow: iframeWindow,
  });

  // Spoofed source or opaque/foreign origin must be ignored
  harness.dispatchMessage({
    origin: ORIGIN,
    source: otherWindow,
    data: { type: "xyfb-h5-session-request" },
  });
  harness.dispatchMessage({
    origin: "null",
    source: iframeWindow,
    data: { type: "xyfb-h5-session-request" },
  });
  harness.dispatchMessage({
    origin: "https://evil.example",
    source: iframeWindow,
    data: { type: "xyfb-h5-session-request" },
  });
  assert.equal(sent.length, 0);

  // Genuine same-origin iframe request receives bootstrap
  harness.dispatchMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { type: "xyfb-h5-session-request" },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.targetOrigin, ORIGIN);
  assert.equal(
    (sent[0]?.payload as H5SessionBootstrap).type,
    "xyfb-h5-session-bootstrap"
  );
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.phase, "loading");

  // Boot stage clears bootstrap once BIN is fetched
  harness.dispatchMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { type: "xyfb-h5-boot-stage", stage: "bin" },
  });
  harness.dispatchMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { type: "xyfb-h5-session-request" },
  });
  assert.equal(sent.length, 1);

  // Ready event marks scene loaded
  harness.dispatchMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: { channel: "multi-game", version: 1, scope: "", type: "ready" },
  });
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.phase, "ready");

  // Minimizing keeps session active & iframe mounted; refocusing re-expands without relaunch
  controller.minimizeGamePanel();
  assert.equal(controller.useStore.getState().panelOpen, false);
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.active, true);
  assert.equal(
    controller.useStore.getState().sessions[ROLE_ID]?.frameSrc,
    "/game/index.html"
  );

  controller.openGameWindow(ROLE_ID, BIN_ID);
  assert.equal(controller.useStore.getState().panelOpen, true);
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.phase, "ready");

  // Auth user switch closes game and releases lease once
  harness.triggerAuthChange();
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.active, false);
  assert.equal(controller.useStore.getState().panelOpen, false);
  assert.deepEqual(harness.closedLeases, [{ roleId: ROLE_ID, leaseId: LEASE_ID }]);
});

test("fatal frame event releases lease and keeps error visible in workbench until dismissed", async () => {
  const harness = createHarness();
  const { controller } = harness;
  controller.openGameWindow(ROLE_ID, BIN_ID);
  await harness.flushMicrotasks();

  const iframeWindow = { postMessage() {} };
  const launchSeq = controller.useStore.getState().sessions[ROLE_ID]!.launchSeq;
  controller.attachGameFrame(ROLE_ID, launchSeq, { contentWindow: iframeWindow });

  harness.dispatchMessage({
    origin: ORIGIN,
    source: iframeWindow,
    data: {
      channel: "multi-game",
      version: 1,
      scope: "",
      type: "fatal",
      code: "login-unavailable",
    },
  });

  const afterFatal = controller.useStore.getState();
  assert.equal(afterFatal.sessions[ROLE_ID]?.active, false);
  assert.equal(afterFatal.sessions[ROLE_ID]?.frameSrc, null);
  assert.equal(afterFatal.sessions[ROLE_ID]?.stoppedByError, true);
  assert.equal(afterFatal.sessions[ROLE_ID]?.message, "未能取得当前角色的登录授权。");
  assert.equal(afterFatal.panelOpen, true);
  assert.equal(afterFatal.focusedRoleId, ROLE_ID);
  assert.deepEqual(harness.closedLeases, [{ roleId: ROLE_ID, leaseId: LEASE_ID }]);

  controller.dismissStoppedSession(ROLE_ID);
  assert.equal(controller.useStore.getState().panelOpen, false);
  assert.equal(controller.useStore.getState().focusedRoleId, null);
});

test("closing during in-flight launchH5 still releases acquired lease", async () => {
  let resolveLaunch!: (value: Awaited<ReturnType<H5ControllerDeps["launchH5"]>>) => void;
  const harness = createHarness({
    launchH5: () =>
      new Promise((resolve) => {
        resolveLaunch = resolve;
      }),
  });
  const { controller } = harness;

  controller.openGameWindow(ROLE_ID, BIN_ID);
  controller.closeGameWindow(ROLE_ID);

  resolveLaunch({
    leaseId: LEASE_ID,
    expiresAt: new Date(1_700_000_060_000).toISOString(),
    role: { id: ROLE_ID, name: "测试咸鱼", server: "100服" },
    binId: BIN_ID,
  });
  await harness.flushMicrotasks();

  assert.deepEqual(harness.closedLeases, [{ roleId: ROLE_ID, leaseId: LEASE_ID }]);
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.frameSrc, null);
});

test("transient 503 renewal retries within lease window and recovers", async () => {
  let renewCalls = 0;
  const harness = createHarness({
    renewH5: async (roleId) => {
      renewCalls += 1;
      if (renewCalls === 1) {
        throw new ApiClientError("服务暂不可用", {
          status: 503,
          code: "SERVICE_UNAVAILABLE",
        });
      }
      return {
        leaseId: LEASE_ID,
        expiresAt: new Date(1_700_000_120_000).toISOString(),
        role: { id: roleId, name: "测试咸鱼", server: "100服" },
        binId: BIN_ID,
      };
    },
  });
  const { controller, timers } = harness;

  controller.openGameWindow(ROLE_ID, BIN_ID);
  await harness.flushMicrotasks();

  // Trigger the 20s renewal timer
  const firstRenew = [...timers.values()].find((t) => t.ms === 20000);
  assert.ok(firstRenew);
  firstRenew.fn();
  await harness.flushMicrotasks();

  // Still active and scheduled a 3s retry
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.active, true);
  const retryTimer = [...timers.values()].find((t) => t.ms === 3000);
  assert.ok(retryTimer);

  retryTimer.fn();
  await harness.flushMicrotasks();
  assert.equal(renewCalls, 2);
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.active, true);
  assert.equal(harness.closedLeases.length, 0);
});

test("duplicate launch on same role focuses existing session without calling launchH5 twice and supports multi-role switching", async () => {
  const ROLE_B = "44444444-4444-4444-8444-444444444444";
  const BIN_B = "55555555-5555-4555-8555-555555555555";
  const LEASE_B = "66666666-6666-4666-8666-666666666666";
  const launchCalls: Array<{ roleId: string; enabled?: string[] }> = [];

  const harness = createHarness({
    launchH5: async (roleId, request) => {
      launchCalls.push({ roleId, enabled: request?.enabled });
      return {
        leaseId: roleId === ROLE_B ? LEASE_B : LEASE_ID,
        expiresAt: new Date(1_700_000_060_000).toISOString(),
        role: { id: roleId, name: roleId === ROLE_B ? "二号咸鱼" : "一号咸鱼", server: "100服" },
        binId: request?.binId ?? (roleId === ROLE_B ? BIN_B : BIN_ID),
      };
    },
    fetchH5Context: async (roleId) => ({
      expiresAt: new Date(1_700_000_060_000).toISOString(),
      role: { id: roleId, name: roleId === ROLE_B ? "二号咸鱼" : "一号咸鱼", server: "100服" },
      binId: roleId === ROLE_B ? BIN_B : BIN_ID,
      preset: { enabled: roleId === ROLE_ID ? ["d1"] : [] },
    }),
    issueH5Session: async () => ({
      type: "xyfb-h5-session-bootstrap",
      session: {
        cookieName: "XYFB_H5_0123456789abcdef0123456789abcdef",
        expiresAt: Date.now() + 60_000,
        heartbeatIntervalSeconds: 20,
        serverId: "1001",
        scripts: ["d1.js"],
      },
    }),
  });
  const { controller } = harness;

  controller.openGameWindow(ROLE_ID, BIN_ID, {
    name: "一号咸鱼",
    server: "100服",
    enabled: ["d1"],
  });
  await harness.flushMicrotasks();

  // Duplicate call on same role must NOT call launchH5 again
  controller.minimizeGamePanel();
  controller.openGameWindow(ROLE_ID, BIN_ID, { enabled: ["d1"] });
  assert.equal(launchCalls.length, 1);
  assert.deepEqual(launchCalls[0]?.enabled, ["d1"]);
  assert.equal(controller.useStore.getState().panelOpen, true);
  assert.deepEqual(controller.useStore.getState().sessions[ROLE_ID]?.scripts, [
    "d1.js",
  ]);

  // Launch second role independently and switch back & forth
  controller.openGameWindow(ROLE_B, BIN_B, { name: "二号咸鱼", server: "100服" });
  await harness.flushMicrotasks();
  assert.equal(launchCalls.length, 2);
  assert.equal(controller.useStore.getState().focusedRoleId, ROLE_B);
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.active, true);
  assert.equal(controller.useStore.getState().sessions[ROLE_B]?.active, true);

  controller.focusGameWindow(ROLE_ID);
  assert.equal(controller.useStore.getState().focusedRoleId, ROLE_ID);

  // Closing ROLE_ID leaves ROLE_B active and focused
  controller.closeGameWindow(ROLE_ID);
  assert.equal(controller.useStore.getState().sessions[ROLE_ID]?.active, false);
  assert.equal(controller.useStore.getState().sessions[ROLE_B]?.active, true);
  assert.equal(controller.useStore.getState().focusedRoleId, ROLE_B);
});

test("H5 feature status tracks available/loaded/failed per window, isolates dual windows, and resets cleanly on close/restart", async () => {
  const ROLE_B = "44444444-4444-4444-8444-444444444444";
  const BIN_B = "55555555-5555-4555-8555-555555555555";
  const LEASE_B = "66666666-6666-4666-8666-666666666666";

  const harness = createHarness({
    launchH5: async (roleId, request) => ({
      leaseId: roleId === ROLE_B ? LEASE_B : LEASE_ID,
      expiresAt: new Date(1_700_000_060_000).toISOString(),
      role: { id: roleId, name: roleId === ROLE_B ? "二号咸鱼" : "一号咸鱼", server: "100服" },
      binId: request?.binId ?? (roleId === ROLE_B ? BIN_B : BIN_ID),
    }),
    fetchH5Context: async (roleId) => ({
      expiresAt: new Date(1_700_000_060_000).toISOString(),
      role: { id: roleId, name: roleId === ROLE_B ? "二号咸鱼" : "一号咸鱼", server: "100服" },
      binId: roleId === ROLE_B ? BIN_B : BIN_ID,
      preset: { enabled: roleId === ROLE_ID ? ["d1", "f1"] : ["e1"] },
    }),
    issueH5Session: async (roleId) => ({
      type: "xyfb-h5-session-bootstrap",
      session: {
        cookieName:
          roleId === ROLE_ID
            ? "XYFB_H5_aaaaaaaaaaaaaaaaaaaaaaaa"
            : "XYFB_H5_bbbbbbbbbbbbbbbbbbbbbbbb",
        expiresAt: Date.now() + 60_000,
        heartbeatIntervalSeconds: 20,
        serverId: "1001",
        scripts: roleId === ROLE_ID ? ["d1.js", "f1.js"] : ["e1.js"],
      },
    }),
  });
  const { controller } = harness;

  controller.openGameWindow(ROLE_ID, BIN_ID, { enabled: ["d1", "f1"] });
  controller.openGameWindow(ROLE_B, BIN_B, { enabled: ["e1"] });
  await harness.flushMicrotasks();

  const winA = { postMessage() {} };
  const winB = { postMessage() {} };
  const seqA = controller.useStore.getState().sessions[ROLE_ID]!.launchSeq;
  const seqB = controller.useStore.getState().sessions[ROLE_B]!.launchSeq;
  controller.attachGameFrame(ROLE_ID, seqA, { contentWindow: winA });
  controller.attachGameFrame(ROLE_B, seqB, { contentWindow: winB });

  // Window A reports loaded d1.js, failed f1.js, plus an unapproved extra e1.js that must be stripped
  harness.dispatchMessage({
    origin: ORIGIN,
    source: winA,
    data: {
      type: "xyfb-h5-features-status",
      phase: "settled",
      available: ["d1.js", "f1.js", "e1.js"],
      loaded: ["d1.js", "e1.js"],
      failed: [{ name: "f1.js", reason: "not-found" }],
    },
  });

  assert.deepEqual(controller.useStore.getState().sessions[ROLE_ID]?.featureStatus, {
    phase: "settled",
    available: ["d1.js", "f1.js"],
    loaded: ["d1.js"],
    failed: [{ name: "f1.js", reason: "not-found" }],
  });
  // Window B remains completely unaffected by Window A
  assert.deepEqual(controller.useStore.getState().sessions[ROLE_B]?.featureStatus, {
    phase: "idle",
    available: ["e1.js"],
    loaded: [],
    failed: [],
  });

  // Closing Window A clears its feature status and prevents stale state on restart
  controller.closeGameWindow(ROLE_ID);
  assert.deepEqual(controller.useStore.getState().sessions[ROLE_ID]?.featureStatus, {
    phase: "idle",
    available: [],
    loaded: [],
    failed: [],
  });

  // Late message from old winA must be ignored
  harness.dispatchMessage({
    origin: ORIGIN,
    source: winA,
    data: {
      type: "xyfb-h5-features-status",
      phase: "settled",
      available: ["d1.js"],
      loaded: ["d1.js"],
      failed: [],
    },
  });
  assert.deepEqual(controller.useStore.getState().sessions[ROLE_ID]?.featureStatus, {
    phase: "idle",
    available: [],
    loaded: [],
    failed: [],
  });
});

test("an explicit close drains pending settings before releasing the lease, with a deadline", async () => {
  for (const outcome of ["saved", "timeout", "logout"] as const) {
    const h = createHarness();
    const { controller } = h;
    controller.openGameWindow(ROLE_ID, BIN_ID);
    await h.flushMicrotasks();
    const session = controller.useStore.getState().sessions[ROLE_ID]!;
    let finish!: () => void;
    let flushes = 0;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    controller.attachGameFrame(ROLE_ID, session.launchSeq, {
      contentWindow: {
        postMessage() {},
        __xyzwPreferences: { flush() { flushes++; return pending; } },
      },
    });
    controller.closeGameWindow(ROLE_ID);
    controller.closeGameWindow(ROLE_ID);
    assert.equal(flushes, 1);
    assert.equal(h.closedLeases.length, 0);
    if (outcome === "timeout")
      [...h.timers.values()].find((t) => t.ms === 1800)!.fn();
    if (outcome === "logout") h.triggerAuthChange();
    if (outcome !== "saved") assert.equal(h.closedLeases.length, 1);
    finish();
    await h.flushMicrotasks();
    assert.equal(h.closedLeases.length, 1);
    assert.equal(h.timers.size, 0);
  }
});
