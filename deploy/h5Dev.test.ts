import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import type { H5PreferenceContext } from "@xyzw/contracts";
import type { H5Preferences } from "../apps/web/src/features/game/h5/h5Preferences.ts";
import { bundledH5, bundledH5ClientBuild, installH5FileCache, installH5Gestures, localH5, mountH5 } from "./h5Dev.ts";

test("H5 synchronizes only the selected source canvas and releases target pointers on mode change", () => {
  const origin = "https://example.invalid";
  const win = new Map<string, (e: Record<string, unknown>) => void>();
  const doc = new Map<string, (e: Record<string, unknown>) => void>();
  const posted: Array<{ gesture: { phase: string; x: number; y: number } }> = [];
  const delivered: Array<{ type: string; clientX: number; clientY: number }> = [];
  const parent = { postMessage: (data: typeof posted[number], destination: string) => {
    assert.equal(destination, origin);
    posted.push(data);
  } };
  const canvas = {
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 300 }),
    dispatchEvent: (e: typeof delivered[number]) => delivered.push(e),
  };
  class Synthetic {
    type: string;
    constructor(type: string, init: object) { this.type = type; Object.assign(this, init); }
  }
  runInNewContext("(" + installH5Gestures.toString() + ")()", {
    location: { origin }, window: { origin, parent, addEventListener: win.set.bind(win) },
    document: { getElementById: () => canvas, addEventListener: doc.set.bind(doc) },
    PointerEvent: Synthetic, MouseEvent: Synthetic,
  });
  const message = (data: object, source: object = parent, from = origin) =>
    win.get("message")!({ data, source, origin: from });
  const mode = (value: string) => ({ type: "xyzw-h5-sync-mode", mode: value });
  const start = { target: canvas, isTrusted: true, clientX: 60, clientY: 170, button: 0, pointerId: 4, pointerType: "mouse" };
  message(mode("source"), {}, origin);
  doc.get("pointerdown")!(start);
  assert.equal(posted.length, 0);
  message(mode("source"));
  doc.get("pointerdown")!({ ...start, target: {} });
  doc.get("pointerdown")!({ ...start, isTrusted: false });
  assert.equal(posted.length, 0);
  doc.get("pointerdown")!(start);
  assert.equal(posted[0]?.gesture.x, 0.25);
  assert.equal(posted[0]?.gesture.y, 0.5);
  message(mode("target"));
  assert.equal(posted.at(-1)?.gesture.phase, "cancel");
  const replay = { type: "xyzw-h5-replay-gesture", gesture: posted[0]!.gesture };
  message(replay, parent, "https://elsewhere.invalid");
  message({ ...replay, gesture: { ...replay.gesture, x: Infinity } });
  assert.equal(delivered.length, 0);
  message(replay);
  message(replay);
  assert.deepEqual(delivered.map(e => [e.type, e.clientX, e.clientY]), [["pointerdown",60,170], ["mousedown",60,170]]);
  message(mode("off"));
  assert.equal(delivered.at(-2)?.type, "pointercancel");
  message(replay);
  assert.equal(delivered.length, 4);
});

const internal = [
  "assets/internal/config.json",
  "assets/internal/index.js",
  "assets/internal/import/09/0967b326a.1f618.json",
  "assets/internal/native/02/0275e94c-56a7-410f-bd1a-fc7483f7d14a.cea68.png",
];
const sdk = "src/assets/launcher/common/libs/platform/hortor/HSDK.turnpass.min";

test("H5 development mount serves one complete client layout with its platform and login helpers", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "h5-assets-"));
  const mount = mountH5(root);
  const server = createServer((req, res) =>
    mount(req, res, () => res.writeHead(404).end()),
  );
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port + "/game/";
  const put = (name: string) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "/* test */");
  };
  for (const name of [
    ...internal,
    "style-mobile.1777a.css",
    "splash.85cfd.png",
    "src/settings.da7ef.js",
    "game-defines.a175e.js",
    "main.2a00e.js",
    "cocos2d-js-min.a5841.js",
    sdk + ".b480c.js",
    "patch.decrypted_readable.js",
    "sh1.js",
    // These belong to the other shell and must never be mixed in.
    "local-bootstrap.js",
    "patch.js",
    "platform-mock.js",
  ])
    put(name);
  const entry = () => fetch(base + "index.html");
  const oldPage = await entry();
  assert.equal(oldPage.status, 200);
  const oldHtml = await oldPage.text();
  const csp = oldPage.headers.get("content-security-policy") ?? "";
  assert.match(csp, /frame-ancestors 'self'/);
  assert.doesNotMatch(csp, /sandbox/);
  assert.match(csp, /connect-src 'self' https:\/\/xxz-xyzw\.hortorgames\.com /);
  assert.match(csp, /wss:\/\/xxz-xyzw\.hortorgames\.com/);
  assert.match(csp, /https:\/\/comb-platform\.hortorgames\.com/);
  assert.match(oldHtml, /patch\.decrypted_readable\.js/);
  assert.match(oldHtml, /main\.2a00e\.js/);
  assert.match(oldHtml, /bridge\.js/);
  assert.doesNotMatch(oldHtml, /sh1\.js/);
  assert.doesNotMatch(oldHtml, /\{\{/);

  // The new engine layout replaces every script and resource name.
  for (const name of [
    "assets/main.js",
    "assets/shell.css",
    "assets/cocos2d-js-min.js",
    "cocos-settings.js",
    "game-defines.js",
    sdk + ".js",
    "platform-mock.js",
    "sh1-bridge.js",
  ])
    put(name);
  const page = await entry();
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /assets\/main\.js/);
  assert.match(html, /platform-mock\.js/);
  assert.doesNotMatch(html, /sh1-bridge\.js/);
  assert.doesNotMatch(html, /\{\{|main\.2a00e|patch\.decrypted_readable/);
  for (const [, file] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    assert.equal((await fetch(base + file + "?v=1")).status, 200, file);
  }
  for (const name of [
    "main.2a00e.js",
    "local-bootstrap.js",
    "patch.js",
    "patch.decrypted_readable.js",
    "sh1.js",
  ]) {
    assert.equal((await fetch(base + name)).status, 404, name);
  }

  // A layout is all-or-nothing: one missing platform file closes the mount.
  rmSync(join(root, "platform-mock.js"));
  assert.equal((await entry()).status, 404);
  put("platform-mock.js");

  const bridge = await (await fetch(base + "bridge.js")).text();
  assert.match(bridge, /"sh1-bridge\.js"/);

  await t.test(
    "an embedded client contacts its parent and keeps storage local",
    () => {
      const origin = new URL(base).origin;
      const requests: string[] = [];
      const parent = {
        postMessage(message: { type: string }, target: string) {
          assert.equal(target, origin);
          requests.push(message.type);
        },
      };
      const sandbox = {
        origin,
        location: { origin },
        parent,
        opener: { postMessage: () => assert.fail("unexpected popup message") },
        localStorage: {},
        sessionStorage: {},
        AbortController,
        setInterval: () => 1,
        addEventListener: () => {},
      };
      const nativeStorage = sandbox.localStorage;
      runInNewContext("globalThis.window = globalThis;\n" + bridge, sandbox);
      assert.ok(requests.includes("xyfb-h5-session-request"));
      assert.notEqual(sandbox.localStorage, nativeStorage);
      assert.notEqual(sandbox.localStorage, sandbox.sessionStorage);
    },
  );

  await t.test(
    "a launch without a workbench session never loads the account picker",
    async () => {
      const nativeLocalStorage = {};
      const nativeSessionStorage = {};
      const urlOrigin = new URL(base).origin;
      for (const origin of ["null", urlOrigin]) {
        const sandbox = {
          origin,
          location: { origin: urlOrigin },
          get localStorage() {
            if (origin === "null")
              throw new DOMException("Blocked", "SecurityError");
            return nativeLocalStorage;
          },
          get sessionStorage() {
            if (origin === "null")
              throw new DOMException("Blocked", "SecurityError");
            return nativeSessionStorage;
          },
          document: { createElement: () => assert.fail("unexpected script") },
        };
        const [local, session, ready]: [Storage, Storage, Promise<boolean>] =
          runInNewContext(
            "globalThis.window = globalThis;\n" +
              bridge +
              ";\n[window.localStorage, window.sessionStorage, window.__xyzwH5Ready]",
            sandbox,
          );
        assert.equal(await ready, false);
        if (origin === "null") {
          local.setItem("h5-test", "local");
          session.setItem("h5-test", "session");
          assert.equal(local.getItem("h5-test"), "local");
          assert.equal(session.getItem("h5-test"), "session");
        } else {
          assert.equal(local, nativeLocalStorage);
          assert.equal(session, nativeSessionStorage);
        }
      }
    },
  );

  assert.equal(
    (await fetch(base + "index.html", { method: "POST" })).status,
    405,
  );
  rmSync(join(root, "assets/main.js"));
  symlinkSync(join(root, "platform-mock.js"), join(root, "assets/main.js"));
  assert.equal((await entry()).status, 404);
});

test("the packaged game and local server use the same complete project assets", async (t) => {
  const files = bundledH5();
  const server = createServer((req, res) =>
    localH5(req, res, () => res.writeHead(404).end()),
  );
  t.after(() => {
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port + "/game/";
  const html = String(files.get("index.html"));
  assert.doesNotMatch(html, /\{\{|file:\/\/|h5-client\.path/);
  for (const [, name] of html.matchAll(/(?:src|href)="([^"]+)"/g))
    assert.ok(name && files.has(name));
  assert.ok(files.has("bridge.js") && files.has("preview.js"));
  const nginx = readFileSync(
    new URL("./nginx/xyzw.conf", import.meta.url),
    "utf8",
  );
  assert.ok(nginx.includes('set $xyzw_game_cache "no-store"'));
  const cacheable = [
    ...nginx.matchAll(/if \(\$request_uri = "\/game\/([^"]+)"\)/g),
  ].map((match) => match[1]);
  assert.deepEqual(
    cacheable.sort(),
    [...files.keys()].filter((name) => name.endsWith(".png")).sort(),
  );
  for (const [name, bytes] of files) {
    const response = await fetch(base + name);
    assert.equal(response.status, 200, name);
    if (name === "index.html") {
      const policy = response.headers.get("content-security-policy");
      assert.ok(policy && nginx.includes(policy));
      assert.ok(!nginx.split("location ^~ /game/")[0]?.includes("unsafe-eval"));
      // Cocos selects an HTML image or an XHR blob based on platform support.
      // Loading avatars must never grant script or worker execution.
      const directives = policy.split("; ").map((part) => part.split(" "));
      for (const origin of [
        "https://thirdwx.qlogo.cn",
        "https://thirdqq.qlogo.cn",
        "https://mars-face.hortorgames.com",
        "https://p3.douyinpic.com",
        "https://p6.douyinpic.com",
      ]) {
        assert.deepEqual(
          directives.filter((words) => words.includes(origin)).map(([key]) => key).sort(),
          ["connect-src", "img-src"],
          origin,
        );
        assert.equal(nginx.split(origin).length - 1, 2, origin);
      }
      for (const [key, ...sources] of directives) {
        if (key === "img-src" || key === "connect-src")
          assert.ok(sources.every((v) => !v.includes("*") && !/^https?:$/.test(v)));
      }
    }
    assert.ok(
      Buffer.from(await response.arrayBuffer()).equals(Buffer.from(bytes)),
      name,
    );
  }
  for (const name of [
    "index.html.bak",
    "h5-client.path",
    "diagnose_require.js",
    "multi-game.html",
  ])
    assert.equal((await fetch(base + name)).status, 404);
});

// Run just our generated bridge and preview with a synthetic parent, clock,
// login helper and scene. No downloaded engine, BIN or game service is used.
function gamePage(
  mode: "success" | "login-error" | "boot-error" | "delayed-scene" = "success",
  emitSceneEvent = false,
  preferences?: H5PreferenceContext,
) {
  const files = bundledH5();
  const origin = "https://workbench.test";
  const output = { hidden: true, textContent: "" };
  const messages: { type: string; code?: string }[] = [];
  const requests: string[] = [];
  const heartbeatStatuses: number[] = [];
  const updates: unknown[] = [];
  const saveResults: (number | Promise<number>)[] = [];
  const parent = {
    postMessage(message: { type: string; code?: string }, target: string) {
      assert.equal(target, origin);
      messages.push(message);
    },
  };
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  function listen(name: string, fn: (event: unknown) => void) {
    const group = listeners.get(name) ?? new Set();
    group.add(fn);
    listeners.set(name, group);
  }
  function fire(name: string, event: unknown = {}) {
    for (const fn of listeners.get(name) ?? []) fn(event);
  }
  const timers = new Map<
    number,
    { fn: () => void; delay: number; repeat: boolean }
  >();
  let seq = 0;
  function timer(fn: () => void, delay: number, repeat: boolean) {
    timers.set(++seq, { fn, delay, repeat });
    return seq;
  }
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  async function run(delay: number) {
    const match = [...timers].find(([, task]) => task.delay === delay);
    assert.ok(match, "missing timer " + delay);
    if (!match[1].repeat) timers.delete(match[0]);
    match[1].fn();
    await flush();
  }
  class Script {
    hasAttribute(key: string) {
      return key === "data-h5-required";
    }
  }
  let boots = 0;
  let scene: object | null = mode === "delayed-scene" ? null : {};
  let onScene: (() => void) | undefined;
  const canvases = new Map<string, { id: string }>();
  if (mode === "delayed-scene")
    canvases.set("LoadingCanvas", { id: "LoadingCanvas" });
  const document = {
    readyState: "loading",
    addEventListener: listen,
    querySelector: () => output,
    createElement: () => new Script(),
    getElementById: (id: string) => canvases.get(id) ?? null,
    head: {
      appendChild(script: { onload(): void; onerror(): void }) {
        if (mode === "login-error") script.onerror();
        else script.onload();
      },
    },
  };
  const sandbox = {
    origin,
    location: { origin },
    parent,
    document,
    HTMLScriptElement: Script,
    addEventListener: listen,
    removeEventListener(name: string, fn: (event: unknown) => void) {
      listeners.get(name)?.delete(fn);
    },
    setTimeout: (fn: () => void, ms: number) => timer(fn, ms, false),
    setInterval: (fn: () => void, ms: number) => timer(fn, ms, true),
    clearTimeout: (id: number) => timers.delete(id),
    clearInterval: (id: number) => timers.delete(id),
    crypto,
    atob,
    AbortController,
    AbortSignal,
    localStorage: {} as Storage,
    sessionStorage: {} as Storage,
    cc: {
      Director: emitSceneEvent ? { EVENT_AFTER_SCENE_LAUNCH: "after-scene" } : undefined,
      director: {
        getScene: () => scene,
        once(event: string, callback: () => void) {
          assert.equal(event, "after-scene");
          onScene = callback;
        },
        off() { onScene = undefined; },
      },
    },
    async boot() {
      boots++;
      if (mode === "boot-error") throw new Error("synthetic failure");
    },
    async fetch(url: string, init: RequestInit) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      requests.push(url);
      if (url === "/api/v1/auth/csrf")
        return Response.json({ ok: true, data: { csrfToken: "test".repeat(10) } });
      if (url === "/api/h5/sessions/preferences") {
        assert.equal(init.method, "PUT");
        const headers = new Headers(init.headers);
        assert.ok(headers.has("x-h5-cookie") && headers.has("x-h5-device"));
        assert.equal(headers.get("x-csrf-token"), "test".repeat(10));
        updates.push(JSON.parse(String(init.body)));
        const status = await (saveResults.shift() ?? 200);
        return Response.json({ success: status === 200, data: { saved: status === 200 } }, { status });
      }
      const context = url === "/api/h5/sessions/context";
      const status = context ? 200 : (heartbeatStatuses.shift() ?? 200);
      return Response.json(
        {
          success: status === 200,
          data: {
            expiresAt: Date.now() + 60000,
            ...(context && { filename: "sample.bin", accountBase64: "AQID", preferences }),
          },
        },
        { status },
      );
    },
  };
  runInNewContext(
    "globalThis.window=globalThis;\n" + files.get("bridge.js"),
    sandbox,
  );
  function authorize(source: object = parent, from = origin) {
    fire("message", {
      source,
      origin: from,
      data: {
        type: "xyfb-h5-session-bootstrap",
        session: {
          cookieName: "XYFB_H5_0123456789abcdef",
          heartbeatIntervalSeconds: 20,
        },
      },
    });
  }
  return {
    authorize,
    run,
    timers,
    heartbeatStatuses,
    requests,
    messages,
    storage: sandbox.localStorage,
    session: sandbox.sessionStorage,
    get preferences() { return (sandbox as { __xyzwPreferences?: H5Preferences }).__xyzwPreferences; },
    updates, saveResults,
    addGameCanvas: () => canvases.set("GameCanvas", { id: "GameCanvas" }),
    launchScene() {
      assert.ok(canvases.has("GameCanvas"));
      scene = {};
      onScene?.();
    },
    get boots() {
      return boots;
    },
    error: () => fire("error", { target: new Script() }),
    leave: () => fire("pagehide"),
    async parse() {
      runInNewContext(String(files.get("preview.js")), sandbox);
      document.readyState = "complete";
      fire("DOMContentLoaded");
      await flush();
    },
  };
}

test("a launched scene reports ready once without waiting for the polling interval", async () => {
  const page = gamePage("delayed-scene", true);
  page.authorize();
  await page.parse();
  assert.equal(page.messages.some((m) => m.type === "ready"), false);
  page.addGameCanvas();
  page.launchScene();
  page.launchScene();
  assert.equal(page.messages.filter((m) => m.type === "ready").length, 1);
  assert.ok(![...page.timers.values()].some((item) => item.delay === 300));
  page.leave();
});

test("a failed mandatory script stops before collection, even with a valid HTML entry", async () => {
  const html = String(bundledH5().get("index.html"));
  assert.match(html, /<script data-h5-required [^>]*src="game-defines[^"]+"/);
  const page = gamePage();
  page.authorize();
  page.error();
  page.error();
  await page.parse();
  assert.equal(page.boots, 0);
  assert.deepEqual(page.requests, []);
  assert.deepEqual(
    page.messages.filter((m) => m.type === "fatal").map((m) => m.code),
    ["load-failed"],
  );
  assert.equal(page.timers.size, 0);
});

test("only the parent starts the scene and a transient heartbeat error retries without collecting again", async () => {
  const page = gamePage();
  page.authorize({});
  page.authorize(undefined, "https://untrusted.test");
  await page.parse();
  await page.run(300);
  assert.equal(
    page.messages.some((m) => m.type === "ready"),
    false,
  );
  assert.equal(page.requests.length, 0);
  page.authorize();
  page.authorize();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(page.boots, 1);
  assert.equal(page.storage.getItem("bin_data_sample"), "010203");
  await page.run(300);
  assert.equal(page.messages.filter((m) => m.type === "ready").length, 1);
  page.heartbeatStatuses.push(503, 200, 401, 200, 401, 401);
  await page.run(20000);
  await page.run(3000);
  assert.equal(
    page.messages.some((m) => m.type === "fatal"),
    false,
  );
  await page.run(20000);
  await page.run(3000);
  assert.equal(
    page.messages.some((m) => m.type === "fatal"),
    false,
  );
  await page.run(20000);
  await page.run(3000);
  assert.equal(page.messages.at(-1)?.code, "login-unavailable");
  assert.equal(page.requests.filter((p) => p.endsWith("context")).length, 1);
  assert.equal(page.storage.length, 0);
  assert.equal(page.timers.size, 0);
});

test("login script errors, boot rejection, timeouts and early close leave no timers or credentials", async () => {
  for (const mode of [
    "login-error",
    "boot-error",
    "timeout",
    "close",
  ] as const) {
    const page = gamePage(
      mode === "timeout" || mode === "close" ? "success" : mode,
    );
    page.authorize();
    if (mode === "close") page.leave();
    await page.parse();
    if (mode === "timeout") await page.run(45000);
    assert.equal(page.timers.size, 0, mode);
    assert.equal(page.storage.length, 0, mode);
    assert.equal(
      page.messages.some((m) => m.type === "ready"),
      false,
    );
    if (mode === "close") assert.equal(page.requests.length, 0);
    else
      assert.equal(
        page.messages.at(-1)?.code,
        mode === "timeout" ? "startup-timeout" : "load-failed",
      );
  }
});

test("a loading canvas and an empty game canvas cannot signal scene readiness across close and reopen", async () => {
  const open = async () => {
    const page = gamePage("delayed-scene");
    page.authorize();
    await page.parse();
    assert.equal(page.boots, 1);
    await page.run(300);
    assert.equal(page.messages.some((m) => m.type === "ready"), false);
    page.addGameCanvas();
    await page.run(300);
    assert.equal(page.messages.some((m) => m.type === "ready"), false);
    return page;
  };
  const old = await open();
  old.leave();
  old.launchScene();
  assert.equal(old.timers.size, 0);
  assert.equal(old.storage.length, 0);
  assert.equal(old.messages.some((m) => m.type === "ready"), false);

  const current = await open();
  current.launchScene();
  await current.run(300);
  assert.equal(current.messages.filter((m) => m.type === "ready").length, 1);
  assert.equal(current.requests.filter((p) => p.endsWith("context")).length, 1);
  assert.equal(old.messages.some((m) => m.type === "ready"), false);
  current.leave();
  assert.equal(current.timers.size, 0);
});

// Exercise only the packaged version loader. Do not execute remote scripts,
// bootstrap an account, or depend on a particular production code version.
function manifestLoader() {
  const files = bundledH5();
  const requests: string[] = [];
  let reply: Response;
  const window = {
    _CCSettings: { bundleVers: { internal: "" } as Record<string, string> },
    async ensureBundleVers(): Promise<void> {
      throw new Error("packaged manifest loader not installed");
    },
  };
  runInNewContext(String(files.get("main.2a00e.js")), {
    window,
    async fetch(url: string, options: RequestInit) {
      requests.push(url);
      assert.equal(options.method, "POST");
      assert.equal(options.body, "");
      assert.equal(options.cache, "no-store");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      return reply;
    },
  });
  return {
    requests,
    current: () => window._CCSettings.bundleVers,
    async load(response: Response) {
      reply = response;
      await window.ensureBundleVers();
    },
  };
}

test("the packaged H5 launcher follows the example manifest channel and atomically refreshes the bundle map", async () => {
  const client = manifestLoader();
  const first = {
    codeVersion: "v2.58.1",
    launcher: "e1798",
    game: "637cb",
    oldBundle: "12345",
  };
  const second = { codeVersion: "3.0.0", launcher: "01234", game: "abcd0" };
  await client.load(
    Response.json({ body: { bundleVers: JSON.stringify(first) } }),
  );
  const pinned = client.current();
  assert.deepEqual({ ...pinned }, { ...first, internal: "" });
  await client.load(
    Response.json({ body: JSON.stringify({ bundleVers: second }) }),
  );
  assert.deepEqual({ ...client.current() }, { ...second, internal: "" });
  assert.deepEqual({ ...pinned }, { ...first, internal: "" });
  const url =
    "https://xxz-xyzw.hortorgames.com/login/manifest?platform=hortor&version=0.1.0-androidh5";
  assert.deepEqual(client.requests, [url, url]);
});

test("a failed or incomplete manifest cannot borrow old versions or partially replace the current map", async () => {
  const client = manifestLoader();
  const current = { codeVersion: "v2.58.1", launcher: "e1798", game: "637cb" };
  const wrap = (bundleVers: unknown) => Response.json({ body: { bundleVers } });
  await client.load(wrap(current));
  const before = client.current();
  for (const response of [
    new Response("unavailable", { status: 503 }),
    new Response("<html>unavailable</html>"),
    wrap(null),
    wrap([]),
    wrap("garbage"),
    wrap({ game: "12345", codeVersion: "v3.0.0" }),
    wrap({ launcher: "12345", codeVersion: "v3.0.0" }),
    wrap({ launcher: "12345", game: "abcde" }),
    wrap({ ...current, game: "../other" }),
    wrap({ ...current, launcher: "a?other" }),
    wrap({ ...current, codeVersion: "v2.58.1?" }),
    wrap({ ...current, ["__proto__"]: "abcde" }),
    wrap({ ...current, constructor: "abcde" }),
  ]) {
    await assert.rejects(client.load(response));
    assert.equal(client.current(), before);
    assert.deepEqual({ ...before }, { ...current, internal: "" });
  }
});

test("packaged preview.js parses { ok: true, data, meta } shared asset index, hits shared objects, and falls back once on hash mismatch while keeping /api/h5/sessions/* success format", async () => {
  const files = bundledH5();
  const origin = "https://workbench.test";
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
  ]);
  const pngSha = createHash("sha256").update(pngBytes).digest("hex");
  const objectUrl = `/game-assets/objects/${pngSha.slice(0, 2)}/${pngSha}.png`;
  const remoteUrl =
    "https://xxz-xyzw-res.hortorgames.com/remote/game/native/01/hero.png";

  const indexData = {
    schemaVersion: 1,
    releaseId: "rel-20261220",
    platform: "h5web",
    build: "1.89.8-wx",
    manifestVersion: "0.1.0-androidh5",
    bundles: [
      {
        name: "game",
        version: "637cb",
        files: [
          {
            path: "native/01/hero.png",
            format: "png",
            sha256: pngSha,
            bytes: pngBytes.byteLength,
          },
        ],
      },
    ],
  };

  async function runScenario(opts: {
    indexEnvelope: unknown;
    delayIndex?: boolean;
    closeBeforeDraw?: boolean;
    objectBytes?: Uint8Array;
    objectHandler?: (init?: RequestInit) => Promise<Response>;
    abortDuringObjectFetch?: boolean;
  }) {
    const messages: Array<{
      type: string;
      releaseId?: string;
      hits?: number;
      fallbacks?: number;
    }> = [];
    const fetchedUrls: string[] = [];
    const objectSignals: Array<AbortSignal | undefined> = [];
    const origDownloadCalls: string[] = [];
    let completedImage: unknown = null;
    let releaseIndex: (() => void) | undefined;
    let afterDraw: (() => void) | undefined;
    let installed = false;
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const listen = (name: string, fn: (event: unknown) => void) => {
      const group = listeners.get(name) ?? new Set();
      group.add(fn);
      listeners.set(name, group);
    };
    const fire = (name: string, event: unknown = {}) => {
      for (const fn of listeners.get(name) ?? []) fn(event);
    };
    const output = { hidden: true, textContent: "" };
    const parent = {
      postMessage(message: { type: string }, target: string) {
        assert.equal(target, origin);
        messages.push(message);
      },
    };
    class Script {
      hasAttribute(key: string) {
        return key === "data-h5-required";
      }
    }
    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    const downloader: {
      bundleVers: Record<string, string>;
      download: (
        id: string,
        url: string,
        ext: string,
        options: unknown,
        onComplete?: (err: unknown, img?: unknown) => void,
      ) => void;
    } = {
      bundleVers: { game: "637cb" },
      download(_id, url, _ext, _options, onComplete) {
        origDownloadCalls.push(url);
        onComplete?.(null, { fromOrigin: url });
      },
    };
    const document = {
      readyState: "loading",
      addEventListener: listen,
      querySelector: () => output,
      createElement: () => new Script(),
      getElementById: () => null,
      head: {
        appendChild(script: { onload(): void }) {
          script.onload();
        },
      },
    };
    const sandbox = {
      origin,
      location: { origin },
      parent,
      document,
      HTMLScriptElement: Script,
      Image: MockImage,
      Blob,
      URLSearchParams,
      URL: {
        createObjectURL: () => "blob:mock-shared-image",
        revokeObjectURL: () => {},
      },
      addEventListener: listen,
      removeEventListener(name: string, fn: (event: unknown) => void) {
        listeners.get(name)?.delete(fn);
      },
      setTimeout: (fn: () => void, ms: number) => {
        if (ms === 400) queueMicrotask(fn);
        return 1;
      },
      setInterval: () => 1,
      clearTimeout: () => {},
      clearInterval: () => {},
      crypto,
      atob,
      AbortController,
      AbortSignal,
      localStorage: {} as Storage,
      sessionStorage: {} as Storage,
      PLATFORM: "h5web",
      GAME_VERSION: "1.89.8-wx",
      _CCSettings: { bundleVers: { game: "637cb" } },
      cc: {
        Director: { EVENT_AFTER_DRAW: "draw" },
        director: {
          getScene: () => ({}),
          once(key: string, callback: () => void) {
            assert.equal(key, "draw");
            afterDraw = callback;
          },
          off() { afterDraw = undefined; },
        },
        assetManager: { downloader },
      },
      async ensureBundleVers() {},
      installRemoteAssetLoader() {},
      async boot() {
        await this.ensureBundleVers();
        this.installRemoteAssetLoader();
        installed = true;
      },
      async fetch(url: string, init?: RequestInit) {
        fetchedUrls.push(url);
        if (url === "/api/h5/sessions/context") {
          return Response.json({
            success: true,
            data: {
              expiresAt: Date.now() + 60_000,
              filename: "sample.bin",
              accountBase64: "AQID",
            },
          });
        }
        if (url.startsWith("/api/v1/game-assets/index?")) {
          assert.ok(url.endsWith("&revalidate=1"));
          assert.equal(init?.cache, "no-cache");
          assert.equal(init?.credentials, "omit");
          if (opts.delayIndex)
            await new Promise<void>((resolve) => { releaseIndex = resolve; });
          return Response.json(opts.indexEnvelope, { status: 200 });
        }
        if (url === objectUrl) {
          objectSignals.push(init?.signal ?? undefined);
          if (opts.objectHandler) return opts.objectHandler(init);
          return new Response(opts.objectBytes ?? pngBytes, {
            status: 200,
            headers: { "content-type": "image/png" },
          });
        }
        return new Response("", { status: 404 });
      },
    };

    runInNewContext(
      "globalThis.window=globalThis;\n" + files.get("bridge.js"),
      sandbox,
    );
    fire("message", {
      source: parent,
      origin,
      data: {
        type: "xyfb-h5-session-bootstrap",
        session: {
          cookieName: "XYFB_H5_0123456789abcdef",
          heartbeatIntervalSeconds: 20,
        },
      },
    });
    runInNewContext(String(files.get("preview.js")), sandbox);
    document.readyState = "complete";
    fire("DOMContentLoaded");
    await new Promise<void>((resolve) => setTimeout(resolve, 25));

    assert.ok(installed && afterDraw);
    assert.ok(!fetchedUrls.some((url) => url.includes("/game-assets/index")));
    const draw = afterDraw;
    if (opts.closeBeforeDraw) {
      fire("pagehide");
      assert.equal(afterDraw, undefined);
      draw();
      assert.ok(!fetchedUrls.some((url) => url.includes("/game-assets/index")));
      return { messages, fetchedUrls, objectSignals, origDownloadCalls, completedImage, abortedSeen: false };
    }
    draw();
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (opts.delayIndex) {
      assert.ok(installed, "shared mapping must never block game startup");
      downloader.download("early", remoteUrl, ".png", {}, () => {});
      assert.deepEqual(origDownloadCalls, [remoteUrl]);
      assert.ok(releaseIndex);
      releaseIndex();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (opts.abortDuringObjectFetch) {
      let abortedSeen = false;
      downloader.download("hero", remoteUrl, ".png", {}, (_err, img) => {
        completedImage = img;
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
      const sig = objectSignals[0];
      assert.ok(sig, "shared object fetch must carry an AbortSignal");
      sig.addEventListener(
        "abort",
        () => {
          abortedSeen = true;
        },
        { once: true },
      );
      fire("pagehide");
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
      return {
        messages,
        fetchedUrls,
        objectSignals,
        origDownloadCalls,
        completedImage,
        abortedSeen,
      };
    }

    await new Promise<void>((resolve) => {
      downloader.download("hero", remoteUrl, ".png", {}, (_err, img) => {
        completedImage = img;
        resolve();
      });
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 15));

    return {
      messages,
      fetchedUrls,
      objectSignals,
      origDownloadCalls,
      completedImage,
      abortedSeen: false,
    };
  }

  // 1. Valid Fastify { ok: true, data, meta } envelope hits shared object without calling origin downloader
  const hitRun = await runScenario({
    indexEnvelope: {
      ok: true,
      data: indexData,
      meta: {
        requestId: "req-h5-1",
        timestamp: "2026-12-20T10:00:00.000Z",
      },
    },
  });
  assert.equal(
    hitRun.fetchedUrls.filter((u) => u === objectUrl).length,
    1,
    "shared object should be fetched once",
  );
  assert.equal(hitRun.origDownloadCalls.length, 0);
  assert.ok(hitRun.completedImage);
  const lastHitStatus = hitRun.messages
    .filter((m) => m.type === "xyfb-h5-assets-status")
    .at(-1);
  assert.equal(lastHitStatus?.releaseId, "rel-20261220");
  assert.equal(lastHitStatus?.hits, 1);
  assert.equal(lastHitStatus?.fallbacks, 0);

  // The public release is sorted by bundle name and then by relative path.
  // Probe both sides of each midpoint, not just a single-element fixture.
  const targetFile = indexData.bundles[0]!.files[0]!;
  for (const [before, after] of [[0, 2], [2, 0], [3, 3]] as const) {
    const siblings = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        name: prefix + i, version: "637cb", files: [],
      }));
    const neighbors = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        ...targetFile, path: prefix + i + ".png", sha256: "f".repeat(64),
      }));
    const bundles = [
      ...siblings("a", before),
      { ...indexData.bundles[0]!, files: [
        ...neighbors("a", after), targetFile, ...neighbors("z", before),
      ] },
      ...siblings("z", after),
    ];
    const lookup = await runScenario({ indexEnvelope: { ok: true, data: { ...indexData, bundles } } });
    assert.equal(lookup.origDownloadCalls.length, 0);
    assert.equal(lookup.fetchedUrls.filter((url) => url === objectUrl).length, 1);
  }
  const malformed = await runScenario({
    indexEnvelope: { ok: true, data: { ...indexData, bundles: [
      { name: "game", version: "637cb", files: [{ ...targetFile, sha256: "../invalid" }] },
    ] } },
  });
  assert.deepEqual(malformed.origDownloadCalls, [remoteUrl]);
  assert.ok(!malformed.fetchedUrls.some((u) => u.includes("/game-assets/objects/")));

  const late = await runScenario({
    delayIndex: true, indexEnvelope: { ok: true, data: indexData },
  });
  assert.deepEqual(late.origDownloadCalls, [remoteUrl]);
  assert.equal(late.fetchedUrls.filter((u) => u === objectUrl).length, 1);
  assert.ok(late.completedImage);
  await runScenario({ closeBeforeDraw: true, indexEnvelope: { ok: true, data: indexData } });

  // 2. Hash mismatch on shared object falls back to origin downloader exactly once
  const corrupted = new Uint8Array(pngBytes);
  corrupted[corrupted.length - 1] ^= 0xff;
  const fallbackRun = await runScenario({
    indexEnvelope: {
      ok: true,
      data: indexData,
      meta: {
        requestId: "req-h5-2",
        timestamp: "2026-12-20T10:00:01.000Z",
      },
    },
    objectBytes: corrupted,
  });
  assert.equal(
    fallbackRun.fetchedUrls.filter((u) => u === objectUrl).length,
    1,
  );
  assert.deepEqual(fallbackRun.origDownloadCalls, [remoteUrl]);
  const lastFallbackStatus = fallbackRun.messages
    .filter((m) => m.type === "xyfb-h5-assets-status")
    .at(-1);
  assert.equal(lastFallbackStatus?.hits, 0);
  assert.equal(lastFallbackStatus?.fallbacks, 1);

  // 3. Wrong { success: true } envelope on /api/v1/game-assets/index is ignored cleanly
  const wrongEnvelopeRun = await runScenario({
    indexEnvelope: {
      success: true,
      data: indexData,
    },
  });
  assert.equal(
    wrongEnvelopeRun.fetchedUrls.filter((u) => u === objectUrl).length,
    0,
  );
  assert.deepEqual(wrongEnvelopeRun.origDownloadCalls, [remoteUrl]);

  // 4. Shared object fetch carries timeout AbortSignal and falls back once on timeout without re-collecting BIN
  const timeoutRun = await runScenario({
    indexEnvelope: {
      ok: true,
      data: indexData,
      meta: {
        requestId: "req-h5-4",
        timestamp: "2026-12-23T10:00:00.000Z",
      },
    },
    objectHandler: async (init) => {
      assert.ok(init?.signal, "shared object fetch must pass AbortSignal");
      throw new DOMException("Timed out", "TimeoutError");
    },
  });
  assert.equal(
    timeoutRun.fetchedUrls.filter((u) => u === "/api/h5/sessions/context").length,
    1,
    "object timeout must never re-collect BIN",
  );
  assert.equal(
    timeoutRun.fetchedUrls.filter((u) => u === objectUrl).length,
    1,
  );
  assert.deepEqual(timeoutRun.origDownloadCalls, [remoteUrl]);
  const lastTimeoutStatus = timeoutRun.messages
    .filter((m) => m.type === "xyfb-h5-assets-status")
    .at(-1);
  assert.equal(lastTimeoutStatus?.hits, 0);
  assert.equal(lastTimeoutStatus?.fallbacks, 1);

  // 5. Window teardown aborts in-flight shared object fetch and does not trigger origin fallback
  const teardownRun = await runScenario({
    indexEnvelope: {
      ok: true,
      data: indexData,
      meta: {
        requestId: "req-h5-5",
        timestamp: "2026-12-23T10:00:01.000Z",
      },
    },
    abortDuringObjectFetch: true,
    objectHandler: (init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      }),
  });
  assert.equal(teardownRun.abortedSeen, true);
  assert.equal(teardownRun.origDownloadCalls.length, 0);
});

test("packaged preview.js supports KTX2 Basis Worker transcoding and two-tier fallback to same-release PNG (V11)", async () => {
  const files = bundledH5();
  assert.ok(files.has("basis-worker.js"), "basis-worker.js must be bundled");
  assert.ok(
    files.has("basis/basis_transcoder.js") &&
      files.has("basis/basis_transcoder.wasm"),
    "Basis transcoder static assets must be bundled",
  );
  // Syntax-check generated basis-worker.js
  new Function(String(files.get("basis-worker.js")));

  const origin = "https://workbench.test";
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04,
  ]);
  const pngSha = createHash("sha256").update(pngBytes).digest("hex");
  const ktx2Bytes = new Uint8Array([
    0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const ktx2Sha = createHash("sha256").update(ktx2Bytes).digest("hex");
  const pngUrl = `/game-assets/objects/${pngSha.slice(0, 2)}/${pngSha}.png`;
  const ktx2Url = `/game-assets/objects/${ktx2Sha.slice(0, 2)}/${ktx2Sha}.ktx2`;
  const remoteUrl =
    "https://xxz-xyzw-res.hortorgames.com/remote/game/native/01/hero.png";

  async function runKtxScenario(
    workerOk: boolean,
    opts?: {
      width?: number;
      height?: number;
      byteLength?: number;
      downloadOptions?: Record<string, unknown>;
    },
  ) {
    const messages: Array<{
      type: string;
      hits?: number;
      ktx2Hits?: number;
      fallbacks?: number;
    }> = [];
    const fetchedUrls: string[] = [];
    const origDownloadCalls: string[] = [];
    let completedAsset: unknown = null;
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    const listen = (name: string, fn: (event: unknown) => void) => {
      const group = listeners.get(name) ?? new Set();
      group.add(fn);
      listeners.set(name, group);
    };
    const fire = (name: string, event: unknown = {}) => {
      for (const fn of listeners.get(name) ?? []) fn(event);
    };
    const decodedWidth = opts?.width ?? 16;
    const decodedHeight = opts?.height ?? 16;
    const decodedBytes =
      opts?.byteLength ??
      Math.ceil(decodedWidth / 4) * Math.ceil(decodedHeight / 4) * 16;
    class MockWorker {
      url: string;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(url: string) {
        this.url = url;
        assert.equal(url, "/game/basis-worker.js");
      }
      postMessage(msg: { id: number; targetFormat: number }) {
        assert.equal(msg.targetFormat, 3);
        queueMicrotask(() => {
          if (workerOk) {
            this.onmessage?.({
              data: {
                id: msg.id,
                ok: true,
                width: decodedWidth,
                height: decodedHeight,
                data: new Uint8Array(decodedBytes).buffer,
              },
            });
          } else {
            this.onmessage?.({ data: { id: msg.id, ok: false } });
          }
        });
      }
      terminate() {}
    }
    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    class Script {
      hasAttribute(key: string) {
        return key === "data-h5-required";
      }
    }
    const output = { hidden: true, textContent: "" };
    const parent = {
      postMessage(message: { type: string }) {
        messages.push(message);
      },
    };
    const downloader: {
      bundleVers: Record<string, string>;
      download: (
        id: string,
        url: string,
        ext: string,
        options: unknown,
        onComplete?: (err: unknown, asset?: unknown) => void,
      ) => void;
    } = {
      bundleVers: { game: "637cb" },
      download(_id, url, _ext, _options, onComplete) {
        origDownloadCalls.push(url);
        onComplete?.(null, { fromOrigin: url });
      },
    };
    const document = {
      readyState: "loading",
      addEventListener: listen,
      querySelector: () => output,
      createElement: () => new Script(),
      getElementById: () => null,
      head: { appendChild(script: { onload(): void }) { script.onload(); } },
    };
    class MockTexture2D {
      _format = 16;
      _genMipmaps = true;
      initWithDataCalls: Array<{
        format: number;
        genMipmaps: boolean;
        width: number;
        height: number;
      }> = [];
      initWithData(
        _data: Uint8Array,
        format: number,
        width: number,
        height: number,
      ) {
        this.initWithDataCalls.push({
          format,
          genMipmaps: this._genMipmaps,
          width,
          height,
        });
      }
      set _nativeAsset(value: {
        _compressed?: boolean;
        _data?: Uint8Array;
        width: number;
        height: number;
      }) {
        if (value._compressed && value._data) {
          this.initWithData(value._data, this._format, value.width, value.height);
        }
      }
    }
    const sandbox = {
      origin,
      location: { origin },
      parent,
      document,
      HTMLScriptElement: Script,
      Image: MockImage,
      Worker: MockWorker,
      WebAssembly,
      Blob,
      URLSearchParams,
      URL: {
        createObjectURL: () => "blob:mock-shared-png",
        revokeObjectURL: () => {},
      },
      addEventListener: listen,
      removeEventListener(name: string, fn: (event: unknown) => void) {
        listeners.get(name)?.delete(fn);
      },
      setTimeout: (fn: () => void, ms: number) => {
        if (ms === 400) queueMicrotask(fn);
        return 1;
      },
      setInterval: () => 1,
      clearTimeout: () => {},
      clearInterval: () => {},
      crypto,
      atob,
      AbortController,
      AbortSignal,
      localStorage: {} as Storage,
      sessionStorage: {} as Storage,
      PLATFORM: "h5web",
      GAME_VERSION: "1.89.8-wx",
      _CCSettings: { bundleVers: { game: "637cb" } },
      cc: {
        director: { getScene: () => ({}) },
        Texture2D: MockTexture2D,
        renderer: {
          device: {
            ext: (name: string) => name === "WEBGL_compressed_texture_s3tc",
          },
        },
        assetManager: { downloader },
      },
      async ensureBundleVers() {},
      installRemoteAssetLoader() {},
      async boot() {
        await this.ensureBundleVers();
        this.installRemoteAssetLoader();
      },
      async fetch(url: string) {
        fetchedUrls.push(url);
        if (url === "/api/h5/sessions/context") {
          return Response.json({
            success: true,
            data: {
              expiresAt: Date.now() + 60_000,
              filename: "sample.bin",
              accountBase64: "AQID",
            },
          });
        }
        if (url.startsWith("/api/v1/game-assets/index?")) {
          return Response.json({
            ok: true,
            data: {
              schemaVersion: 1,
              releaseId: "rel-ktx-20261223",
              platform: "h5web",
              build: "1.89.8-wx",
              manifestVersion: "0.1.0-androidh5",
              bundles: [
                {
                  name: "game",
                  version: "637cb",
                  files: [
                    {
                      path: "native/01/hero.png",
                      format: "png",
                      sha256: pngSha,
                      bytes: pngBytes.byteLength,
                      variants: [
                        {
                          format: "ktx2",
                          encoding: "etc1s",
                          sha256: ktx2Sha,
                          bytes: ktx2Bytes.byteLength,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            meta: {
              requestId: "req-ktx-1",
              timestamp: "2026-12-23T11:30:00.000Z",
            },
          });
        }
        if (url === ktx2Url) return new Response(ktx2Bytes, { status: 200 });
        if (url === pngUrl) return new Response(pngBytes, { status: 200 });
        return new Response("", { status: 404 });
      },
    };
    runInNewContext(
      "globalThis.window=globalThis;\n" + files.get("bridge.js"),
      sandbox,
    );
    fire("message", {
      source: parent,
      origin,
      data: {
        type: "xyfb-h5-session-bootstrap",
        session: {
          cookieName: "XYFB_H5_0123456789abcdef",
          heartbeatIntervalSeconds: 20,
        },
      },
    });
    runInNewContext(String(files.get("preview.js")), sandbox);
    document.readyState = "complete";
    fire("DOMContentLoaded");
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    await new Promise<void>((resolve) => {
      downloader.download(
        "hero",
        remoteUrl,
        ".png",
        opts?.downloadOptions ?? {},
        (_err, asset) => {
          completedAsset = asset;
          resolve();
        },
      );
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
    return {
      messages,
      fetchedUrls,
      origDownloadCalls,
      completedAsset,
      Texture2D: MockTexture2D,
    };
  }

  // 1. KTX2 hit produces compressed texture asset, disables mipmap generation, and reports ktx2Hits=1
  const ktxHit = await runKtxScenario(true);
  assert.equal(ktxHit.origDownloadCalls.length, 0);
  assert.ok(ktxHit.fetchedUrls.includes(ktx2Url));
  assert.ok(!ktxHit.fetchedUrls.includes(pngUrl));
  const tex = ktxHit.completedAsset as {
    _compressed?: boolean;
    _data?: Uint8Array;
    width: number;
    height: number;
    _xyzwPixelFormat?: number;
  };
  assert.equal(tex._compressed, true);
  assert.equal(tex.width, 16);
  assert.equal(tex._xyzwPixelFormat, 3);
  const texInstance = new ktxHit.Texture2D();
  texInstance._nativeAsset = tex;
  assert.deepEqual(texInstance.initWithDataCalls, [
    { format: 3, genMipmaps: false, width: 16, height: 16 },
  ]);
  const ktxStatus = ktxHit.messages
    .filter((m) => m.type === "xyfb-h5-assets-status")
    .at(-1);
  assert.equal(ktxStatus?.hits, 1);
  assert.equal(ktxStatus?.ktx2Hits, 1);
  assert.equal(ktxStatus?.fallbacks, 0);

  // 2. Worker failure falls back to same-release PNG (Tier 2), never calling origin CDN
  const ktxFallback = await runKtxScenario(false);
  assert.equal(ktxFallback.origDownloadCalls.length, 0);
  assert.ok(ktxFallback.fetchedUrls.includes(ktx2Url));
  assert.ok(ktxFallback.fetchedUrls.includes(pngUrl));
  const fbStatus = ktxFallback.messages
    .filter((m) => m.type === "xyfb-h5-assets-status")
    .at(-1);
  assert.equal(fbStatus?.hits, 1);
  assert.equal(fbStatus?.ktx2Hits, 0);
  assert.equal(fbStatus?.fallbacks, 0);

  // 3. Premultiplied-alpha or flipY textures skip KTX2 and load Tier-2 PNG directly
  const pmaRun = await runKtxScenario(true, {
    downloadOptions: { __premultiplyAlpha__: true },
  });
  assert.equal(pmaRun.origDownloadCalls.length, 0);
  assert.ok(!pmaRun.fetchedUrls.includes(ktx2Url));
  assert.ok(pmaRun.fetchedUrls.includes(pngUrl));

  // 4. Non-4x4-aligned KTX2 dimensions fall back to Tier-2 PNG instead of uploading invalid blocks
  const oddSizeRun = await runKtxScenario(true, { width: 13, height: 17 });
  assert.equal(oddSizeRun.origDownloadCalls.length, 0);
  assert.ok(oddSizeRun.fetchedUrls.includes(ktx2Url));
  assert.ok(oddSizeRun.fetchedUrls.includes(pngUrl));
  const oddStatus = oddSizeRun.messages
    .filter((m) => m.type === "xyfb-h5-assets-status")
    .at(-1);
  assert.equal(oddStatus?.hits, 1);
  assert.equal(oddStatus?.ktx2Hits, 0);
});

async function runFeatureScenario(options: {
  scripts: string[];
  featurePlan?: unknown;
  pendingDownload?: string;
  loginDelay?: number;
  bundles: Record<
    string,
    { status: number; body?: string; contentType?: string }
  >;
}) {
  const files = bundledH5();
  const origin = "https://workbench.test";
  let now = Date.now();
  let expire: (() => void) | undefined;
  const messages: Array<Record<string, unknown>> = [];
  const requests: Array<{
    url: string;
    cookie: string | null;
    device: string | null;
    build: string | null;
  }> = [];
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const listen = (name: string, fn: (event: unknown) => void) => {
    const group = listeners.get(name) ?? new Set();
    group.add(fn);
    listeners.set(name, group);
  };
  const fire = (name: string, event: unknown = {}) => {
    for (const fn of listeners.get(name) ?? []) fn(event);
  };
  const parent = {
    postMessage(message: Record<string, unknown>, target: string) {
      assert.equal(target, origin);
      messages.push(structuredClone(message));
    },
  };
  class Script {
    hasAttribute() {
      return false;
    }
    onload() {}
    onerror() {}
  }
  const output = { hidden: true, textContent: "" };
  let boots = 0;
  const sandbox: Record<string, unknown> = {
    origin,
    Date: { now: () => now },
    location: { origin },
    parent,
    document: {
      readyState: "complete",
      addEventListener: listen,
      querySelector: () => output,
      createElement: () => new Script(),
      getElementById: () => null,
      head: {
        appendChild(script: Script) {
          now += options.loginDelay ?? 0;
          script.onload();
        },
      },
    },
    HTMLScriptElement: Script,
    addEventListener: listen,
    removeEventListener(name: string, fn: (event: unknown) => void) {
      listeners.get(name)?.delete(fn);
    },
    setTimeout(fn: () => void, ms: number) {
      if (ms === 10_000) {
        expire = fn;
        return 2;
      }
      return 1;
    },
    setInterval: () => 1,
    clearTimeout(id: number) {
      if (id === 2) expire = undefined;
    },
    clearInterval: () => {},
    crypto,
    atob,
    AbortController,
    AbortSignal,
    localStorage: {},
    sessionStorage: {},
    cc: { director: { getScene: () => ({}) } },
    __initCount: 0,
    __cleanupCount: 0,
    async boot() {
      boots += 1;
    },
    async fetch(url: string, init: RequestInit) {
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.cache, "no-store");
      assert.equal(init.redirect, "error");
      const hdrs = (init.headers ?? {}) as Record<string, string>;
      requests.push({
        url,
        cookie: hdrs["X-H5-Cookie"] ?? null,
        device: hdrs["X-H5-Device"] ?? null,
        build: hdrs["X-H5-Client-Build"] ?? null,
      });
      if (url === "/api/h5/sessions/context") {
        return Response.json({
          success: true,
          data: {
            filename: "sample.bin",
            accountBase64: "AQID",
            scripts: options.scripts,
            featurePlan: options.featurePlan,
            expiresAt: Date.now() + 60_000,
          },
        });
      }
      const match = /^\/api\/h5\/features\/([^/]+)\/bundle$/.exec(url);
      if (match) {
        const name = decodeURIComponent(match[1]!);
        if (name === options.pendingDownload) {
          return new Promise<Response>((_, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          });
        }
        const spec = options.bundles[name];
        if (!spec) {
          return new Response("Not Found", {
            status: 404,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(spec.body ?? "", {
          status: spec.status,
          headers: {
            "content-type":
              spec.contentType ?? "text/javascript; charset=utf-8",
          },
        });
      }
      return Response.json({
        success: true,
        data: { expiresAt: Date.now() + 60_000 },
      });
    },
  };
  runInNewContext(
    "globalThis.window=globalThis;\n" + files.get("bridge.js"),
    sandbox,
  );
  runInNewContext(String(files.get("preview.js")), sandbox);

  fire("message", {
    source: parent,
    origin,
    data: {
      type: "xyfb-h5-session-bootstrap",
      session: {
        cookieName: "XYFB_H5_0123456789abcdef",
        heartbeatIntervalSeconds: 20,
        scripts: options.scripts,
      },
    },
  });
  for (let i = 0; i < 12; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return {
    sandbox,
    messages,
    requests,
    get boots() {
      return boots;
    },
    leave: () => fire("pagehide"),
    expire() {
      assert.ok(expire);
      expire();
    },
    status: () => messages.filter((m) => m.type === "xyfb-h5-features-status").at(-1),
  };
}

test("H5 bridge loads approved feature bundles once with matching headers, cleans up on teardown, skips empty manifests, and never re-collects BIN on bundle failures", async () => {
  // 1. Empty manifest makes zero bundle requests
  const emptyRun = await runFeatureScenario({ scripts: [], bundles: {} });
  assert.equal(
    emptyRun.requests.filter((r) => r.url.includes("/api/h5/features/")).length,
    0,
  );
  assert.equal(
    emptyRun.requests.filter((r) => r.url === "/api/h5/sessions/context").length,
    1,
  );
  assert.equal(emptyRun.boots, 1);
  const emptyStatus = emptyRun.messages
    .filter((m) => m.type === "xyfb-h5-features-status")
    .at(-1);
  assert.deepEqual(emptyStatus, {
    type: "xyfb-h5-features-status",
    phase: "settled",
    available: [],
    loaded: [],
    failed: [],
  });

  // 2. Approved read-only sample script loads once with exact context cookie/device, initializes once, and runs cleanup on pagehide
  const sampleScript = `
    globalThis.__initCount += 1;
    window.__xyzwH5FeatureRuntime.onCleanup(() => {
      globalThis.__cleanupCount += 1;
    });
  `;
  const okRun = await runFeatureScenario({
    scripts: ["d1.js", "d1.js", "../evil.js"],
    bundles: {
      "d1.js": { status: 200, body: sampleScript },
    },
  });
  const contextReq = okRun.requests.find(
    (r) => r.url === "/api/h5/sessions/context",
  );
  const bundleReqs = okRun.requests.filter((r) =>
    r.url.startsWith("/api/h5/features/"),
  );
  assert.equal(bundleReqs.length, 1);
  assert.equal(bundleReqs[0]?.url, "/api/h5/features/d1.js/bundle");
  assert.equal(bundleReqs[0]?.cookie, contextReq?.cookie);
  assert.equal(bundleReqs[0]?.device, contextReq?.device);
  assert.equal(contextReq?.build, bundledH5ClientBuild);
  assert.equal(okRun.sandbox.__initCount, 1);
  assert.equal(okRun.sandbox.__cleanupCount, 0);
  assert.equal(okRun.boots, 1);
  const okStatus = okRun.messages
    .filter((m) => m.type === "xyfb-h5-features-status")
    .at(-1);
  assert.deepEqual(okStatus, {
    type: "xyfb-h5-features-status",
    phase: "settled",
    available: ["d1.js"],
    loaded: ["d1.js"],
    failed: [],
  });
  okRun.leave();
  assert.equal(okRun.sandbox.__cleanupCount, 1);
  assert.equal(okRun.sandbox.__xyzwH5FeatureRuntime, undefined);

  // 3. Unpublished (404), runtime error, and valid script in one manifest: never re-fetches BIN and reports exact failures
  const mixedRun = await runFeatureScenario({
    scripts: ["d1.js", "f1.js", "e1.js"],
    bundles: {
      "d1.js": { status: 404, body: '{"ok":false}', contentType: "application/json" },
      "f1.js": { status: 200, body: 'throw new Error("boom");' },
      "e1.js": { status: 200, body: "globalThis.__initCount += 1;" },
    },
  });
  assert.equal(
    mixedRun.requests.filter((r) => r.url === "/api/h5/sessions/context").length,
    1,
    "bundle failures must never re-fetch /api/h5/sessions/context",
  );
  assert.equal(mixedRun.sandbox.__initCount, 1);
  assert.equal(mixedRun.boots, 1);
  const mixedStatus = mixedRun.messages
    .filter((m) => m.type === "xyfb-h5-features-status")
    .at(-1);
  assert.deepEqual(mixedStatus, {
    type: "xyfb-h5-features-status",
    phase: "settled",
    available: ["d1.js", "f1.js", "e1.js"],
    loaded: ["e1.js"],
    failed: [
      { name: "d1.js", reason: "not-found" },
      { name: "f1.js", reason: "runtime-error" },
    ],
  });
});

test("H5 bridge skips incompatible and dependent bundles while still starting independent extensions and the game", async () => {
  const sample = "globalThis.__initCount += 1;";
  const run = await runFeatureScenario({
    scripts: ["d1.js", "d2.js", "d3.js", "d4.js", "d5.js"],
    featurePlan: {
      requires: { "d2.js": ["d1.js"], "d4.js": ["d3.js"] },
      blocked: [{ name: "d3.js", reason: "incompatible-build" }],
    },
    bundles: {
      "d1.js": { status: 200, body: "throw Error('initialization');" },
      "d2.js": { status: 200, body: sample },
      "d3.js": { status: 200, body: sample },
      "d4.js": { status: 200, body: sample },
      "d5.js": { status: 200, body: sample },
    },
  });
  assert.deepEqual(run.requests.filter((r) => r.url.includes("/bundle")).map((r) => r.url), [
    "/api/h5/features/d1.js/bundle", "/api/h5/features/d5.js/bundle",
  ]);
  assert.deepEqual(run.status()?.failed, [
    { name: "d1.js", reason: "runtime-error" },
    { name: "d2.js", reason: "dependency-failed" },
    { name: "d3.js", reason: "incompatible-build" },
    { name: "d4.js", reason: "dependency-failed" },
  ]);
  assert.equal(run.sandbox.__initCount, 1);
  assert.equal(run.boots, 1);
});

test("feature promises settle in order, clean up on failure and keep prior scripts alive", async () => {
  const run = await runFeatureScenario({
    scripts: ["d1.js", "d2.js", "d3.js"],
    bundles: {
      "d1.js": {
        status: 200,
        body: `(async () => {
          await Promise.resolve();
          globalThis.__initCount++;
          return () => globalThis.__cleanupCount++;
        })()`,
      },
      "d2.js": {
        status: 200,
        body: `__xyzwH5FeatureRuntime.onCleanup(() => globalThis.__cleanupCount++);
          Promise.reject(new Error("async init failed"))`,
      },
      "d3.js": {
        status: 200,
        body: 'if (__initCount !== 1 || __cleanupCount !== 1) throw Error("order");',
      },
    },
  });
  assert.equal(run.boots, 1);
  assert.deepEqual(run.status(), {
    type: "xyfb-h5-features-status",
    phase: "settled",
    available: ["d1.js", "d2.js", "d3.js"],
    loaded: ["d1.js", "d3.js"],
    failed: [{ name: "d2.js", reason: "runtime-error" }],
  });
  assert.equal(run.sandbox.__cleanupCount, 1);
  run.leave();
  assert.equal(run.sandbox.__cleanupCount, 2);
});

for (const pending of ["download", "initialization"] as const) {
  test("a pending " + pending + " cannot exhaust game startup or fetch another BIN", async () => {
    const run = await runFeatureScenario({
      scripts: ["d1.js", "d2.js", "d3.js"],
      pendingDownload: pending === "download" ? "d2.js" : undefined,
      bundles: {
        "d1.js": { status: 200, body: "() => globalThis.__cleanupCount++" },
        "d2.js": {
          status: 200,
          body: `globalThis.scope = __xyzwH5FeatureRuntime.signal;
            new Promise(resolve => { globalThis.finishLate = resolve; })`,
        },
      },
    });
    assert.equal(run.boots, 0);
    run.expire();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(run.boots, 1);
    assert.deepEqual(run.requests.map((request) => request.url), [
      "/api/h5/sessions/context",
      "/api/h5/features/d1.js/bundle",
      "/api/h5/features/d2.js/bundle",
      "/api/h5/features/d3.js/bundle",
    ]);
    const status = run.status();
    assert.equal(status?.phase, "settled");
    assert.deepEqual(status?.loaded, ["d1.js"]);
    assert.deepEqual(status?.failed, [
      { name: "d2.js", reason: "aborted" },
      { name: "d3.js", reason: "aborted" },
    ]);
    assert.equal(run.sandbox.__cleanupCount, 0);
    if (pending === "initialization") {
      assert.equal((run.sandbox.scope as AbortSignal).aborted, true);
      runInNewContext("finishLate(() => globalThis.__cleanupCount++)", run.sandbox);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(run.sandbox.__cleanupCount, 1);
      assert.equal(run.status(), status);
    }
    run.leave();
    assert.equal(run.sandbox.__cleanupCount, pending === "download" ? 1 : 2);
  });
}

test("prefetch stays bounded, never runs later bundles early or fetches a pending dependency", async () => {
  const run = await runFeatureScenario({
    scripts: ["d1.js", "d2.js", "d3.js", "d4.js", "d5.js"],
    pendingDownload: "d1.js",
    featurePlan: { requires: { "d2.js": ["d1.js"] }, blocked: [] },
    bundles: { "d3.js": { status: 200, body: "__initCount++" } },
  });
  assert.deepEqual(run.requests.slice(1).map(({ url }) => url), [
    "/api/h5/features/d1.js/bundle", "/api/h5/features/d3.js/bundle",
  ]);
  assert.equal(run.sandbox.__initCount, 0);
  run.leave();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(run.sandbox.__initCount, 0);
  assert.equal(run.boots, 0);
});

for (const status of [401, 409]) {
  test("parallel extension authorization failure " + status + " stops remaining work", async () => {
    const run = await runFeatureScenario({
      scripts: ["d1.js", "d2.js", "d3.js", "d4.js"],
      pendingDownload: "d1.js",
      bundles: {
        "d2.js": { status },
        "d3.js": { status: 200, body: "__initCount++" },
      },
    });
    assert.equal(run.boots, 1);
    assert.equal(run.sandbox.__initCount, 0);
    assert.equal(run.requests.filter(({ url }) => url.endsWith("/context")).length, 1);
    assert.ok(!run.requests.some(({ url }) => url.includes("d4.js")));
    assert.deepEqual(run.status()?.loaded, []);
    assert.deepEqual(run.status()?.failed, ["d1.js", "d2.js", "d3.js", "d4.js"].map(
      (name) => ({ name, reason: status === 401 ? "unauthorized" : "conflict" }),
    ));
  });
}

test("closing during initialization aborts the extension without reporting ready", async () => {
  const run = await runFeatureScenario({
    scripts: ["d1.js"],
    bundles: {
      "d1.js": {
        status: 200,
        body: `__xyzwH5FeatureRuntime.onCleanup(() => globalThis.__cleanupCount++);
          new Promise(() => {})`,
      },
    },
  });
  run.leave();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(run.boots, 0);
  assert.equal(run.sandbox.__cleanupCount, 1);
  assert.equal(run.sandbox.__xyzwH5FeatureRuntime, undefined);
  assert.equal(run.status()?.phase, "loading");
});

test("a late login skips optional scripts to preserve scene startup time", async () => {
  const run = await runFeatureScenario({
    scripts: ["d1.js"],
    loginDelay: 25_000,
    bundles: { "d1.js": { status: 200, body: "globalThis.__initCount++" } },
  });
  assert.deepEqual(run.requests.map((r) => r.url), ["/api/h5/sessions/context"]);
  assert.deepEqual(run.status()?.failed, [{ name: "d1.js", reason: "aborted" }]);
  assert.equal(run.sandbox.__initCount, 0);
  assert.equal(run.boots, 1);
  run.leave();
});

test("packaged worker uses only the local launcher and recognized static bundle URLs", async () => {
  const worker = String(bundledH5().get("bundle-worker.js"));
  const calls: string[] = [];
  const replies: unknown[] = [];
  const scope = {
    importScripts(url: string) {
      assert.equal(url, "./main.2a00e.js");
    },
    async loadJscAndDecode(url: string, done: (source: string) => void) {
      calls.push(url);
      done("synthetic");
    },
    postMessage(msg: unknown) { replies.push(structuredClone(msg)); },
    onmessage: async (_event: { data: unknown }) => {},
  };
  runInNewContext("globalThis.self = globalThis;" + worker, scope);
  const url = "https://xxz-xyzw-res.hortorgames.com/remote/game/index.test.jsc";
  for (const invalid of [
    url + "?q=1", url + "#part", url.replace("game/", "unrelated/"),
    url.replace("https:", "http:"), url.replace("game/", "game/../"),
    url.replace(".com/", ".com.example.org/"), "/game/index.html",
  ]) await scope.onmessage({ data: { id: 1, url: invalid } });
  assert.deepEqual(calls, []);
  await scope.onmessage({ data: { id: 2, url } });
  assert.deepEqual(calls, [url]);
  assert.deepEqual(replies, [{ id: 2, code: "synthetic" }]);
});

test("bundle callbacks are correlated, never replayed on throw, and abandoned on close", async () => {
  const files = bundledH5();
  const url = "https://xxz-xyzw-res.hortorgames.com/remote/launcher/index.demo.jsc";
  const sent: Array<{ id: number; url: string }> = [];
  let worker: MockWorker;
  let stops = 0;
  let fallback = 0;
  const calls: string[] = [];
  class MockWorker {
    constructor(path: string) {
      assert.equal(path, "/game/bundle-worker.js");
      worker = this;
    }
    onmessage: (event: { data: object }) => void = () => {};
    onerror: () => void = () => {};
    postMessage(message: { id: number; url: string }) { sent.push(structuredClone(message)); }
    terminate() { stops++; }
  }
  const create = () => {
    const controller = new AbortController();
    const win = {
      Worker: MockWorker,
      __xyzwH5Abort: controller,
      __xyzwH5Ready: new Promise(() => {}),
      async loadJscAndDecode(_url: string, done: (text: string) => void) {
        fallback++;
        done("fallback");
      },
      document: { querySelector: () => ({ hidden: true }) },
      setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
      addEventListener() {},
    };
    runInNewContext("globalThis.window = globalThis;" + files.get("preview.js"), win);
    return win;
  };
  const win = create();
  const a = win.loadJscAndDecode(url, (text) => calls.push(text));
  const b = win.loadJscAndDecode(url, (text) => calls.push(text));
  assert.deepEqual(sent, [{ id: 1, url }, { id: 2, url }]);
  worker!.onmessage({ data: { id: 2, code: "B" } });
  worker!.onmessage({ data: { id: 1, code: "A" } });
  worker!.onmessage({ data: { id: 1, code: "late" } });
  await Promise.all([a, b]);
  assert.deepEqual(calls, ["B", "A"]);
  const failure = win.loadJscAndDecode(url, () => { throw new Error("callback"); });
  worker!.onmessage({ data: { id: 3, code: "fail" } });
  await assert.rejects(failure, /callback/);
  assert.equal(fallback, 0);
  const ended = win.loadJscAndDecode(url, (text) => calls.push(text));
  win.__xyzwH5Abort.abort();
  await ended;
  assert.equal(stops, 1);
  assert.equal(fallback, 0);
  const retry = create().loadJscAndDecode(url, (text) => calls.push(text));
  worker!.onerror();
  await retry;
  assert.equal(fallback, 1);
  assert.deepEqual(calls, ["B", "A", "fallback"]);
});

const testJsc = new Uint8Array([91, 3, 20, 45, 231, 18, 0]);
const fileMeta = {
  name: "main",
  version: "v2.60.2",
  hash: "e1798",
  sha256: createHash("sha256").update(testJsc).digest("hex"),
  bytes: testJsc.byteLength,
};
const officialJsc = "https://xxz-xyzw-res.hortorgames.com/remote/launcher/index.e1798.jsc";
const syntheticBody = (body = testJsc) =>
  new Response(body, { headers: { "Content-Type": "application/octet-stream" } });

function fileCachePage(
  options: {
    files?: unknown[];
    response?: () => Promise<Response> | Response;
    local?: { open(name: string): Promise<unknown> };
    failCached?: boolean;
  } = {},
) {
  const controller = new AbortController();
  const requests: string[] = [];
  const official: string[] = [];
  const delivered: number[] = [];
  const validators: (string | null)[] = [];
  const metadata = options.files ?? [fileMeta];
  const versions: Record<string, string> = {
    codeVersion: fileMeta.version,
    launcher: fileMeta.hash,
    game: "52abc",
    TEST_REMOTE_MODULE: "9caa6",
  };
  const page = {
    _CCSettings: { bundleVers: versions } as { bundleVers: typeof versions } | undefined,
    async ensureBundleVers() {},
    async loadJscAndDecode(url: string, done: (code: string) => void, bytes?: ArrayBuffer) {
      if (!bytes) {
        official.push(url);
        done("official");
        return;
      }
      if (options.failCached) throw new Error("invalid local payload");
      const copy = structuredClone(bytes, { transfer: [bytes] });
      delivered.push(copy.byteLength);
      done("cached");
    },
    async fetch(url: string, init: RequestInit) {
      requests.push(url);
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.redirect, "error");
      validators.push(new Headers(init.headers).get("if-none-match"));
      assert.ok(init.cache === "default" || init.cache === "no-store");
      assert.ok(init.signal);
      assert.equal(new Headers(init.headers).get("x-h5-device"), "synthetic-device");
      return options.response ? await options.response() : syntheticBody();
    },
    crypto: globalThis.crypto,
    URLSearchParams,
    AbortSignal,
    setTimeout,
    clearTimeout,
    Response,
    controller,
    metadata,
    caches: options.local,
  };
  runInNewContext(
    "globalThis.window = globalThis;(" +
      installH5FileCache.toString() +
      ")(metadata, {'X-H5-Device':'synthetic-device'}, controller.signal)",
    page,
  );
  return { page, versions, requests, official, delivered, controller, validators };
}

test("H5 only uses exact official versions and paths, and coalesces verified bytes before worker transfer", async () => {
  const run = fileCachePage({
    files: [
      fileMeta,
      { ...fileMeta, name: "game", hash: "52abc" },
      { ...fileMeta, name: "TEST_REMOTE_MODULE", hash: "9caa6" },
    ],
  });
  const results: string[] = [];
  const load = (url = officialJsc) => run.page.loadJscAndDecode(url, (code) => results.push(code));
  await load();
  assert.deepEqual(run.official, [officialJsc]);
  await run.page.ensureBundleVers();
  run.page._CCSettings = undefined;
  await Promise.all([load(), load()]);
  assert.deepEqual(run.delivered, [testJsc.length, testJsc.length]);
  assert.deepEqual(run.requests, [
    "/api/h5/file-cache/main?version=v2.60.2&hash=e1798&sha256=" + fileMeta.sha256,
  ]);
  await load(officialJsc.replace("launcher/index.e1798", "game/index.52abc"));
  await load(officialJsc.replace("launcher/index.e1798", "TEST_REMOTE_MODULE/index.9caa6"));
  assert.match(run.requests[1]!, /^\/api\/h5\/file-cache\/game\?/);
  assert.match(run.requests[2]!, /^\/api\/h5\/file-cache\/TEST_REMOTE_MODULE\?/);
  for (const url of [
    officialJsc + "?x=1",
    officialJsc + "#part",
    officialJsc.replace("e1798", "fffff"),
    officialJsc.replace("launcher/", "main/"),
    officialJsc.replace(".com/", ".com.other/"),
  ]) {
    await load(url);
    assert.equal(run.official.at(-1), url);
  }
  run.page._CCSettings = { bundleVers: run.versions };
  run.versions.codeVersion = "v2.60.3";
  await run.page.ensureBundleVers();
  await load();
  run.versions.codeVersion = fileMeta.version;
  run.versions.launcher = "12345";
  await run.page.ensureBundleVers();
  await load();
  assert.equal(run.requests.length, 3);
  assert.equal(run.official.length, 8);
  assert.deepEqual(results.slice(0, 5), ["official", "cached", "cached", "cached", "cached"]);
});

test("H5 falls back once on cache errors, corruption and timeout without replaying callbacks", async () => {
  for (const response of [
    () => new Response("", { status: 404 }),
    () => new Response("", { status: 401 }),
    () => new Response("wrong type"),
    () => syntheticBody(new Uint8Array(3)),
    () => syntheticBody(new Uint8Array(testJsc.length)),
    () => {
      throw new DOMException("timeout", "TimeoutError");
    },
  ]) {
    const run = fileCachePage({ response });
    await run.page.ensureBundleVers();
    let delivered = 0;
    await run.page.loadJscAndDecode(officialJsc, () => delivered++);
    assert.equal(delivered, 1);
    assert.deepEqual(run.official, [officialJsc]);
    assert.deepEqual(run.delivered, []);
  }
  const bad = fileCachePage({ failCached: true });
  await bad.page.ensureBundleVers();
  await bad.page.loadJscAndDecode(officialJsc, () => {});
  assert.deepEqual(bad.official, [officialJsc]);
  const run = fileCachePage();
  await run.page.ensureBundleVers();
  await assert.rejects(
    run.page.loadJscAndDecode(officialJsc, () => {
      throw new Error("callback failed");
    }),
    /callback failed/,
  );
  assert.deepEqual(run.official, []);
});

test("H5 cache rejects duplicate descriptors and discards a late response after window close", async () => {
  const malformed = fileCachePage({ files: [fileMeta, fileMeta] });
  await malformed.page.ensureBundleVers();
  await malformed.page.loadJscAndDecode(officialJsc, () => {});
  assert.deepEqual(malformed.requests, []);
  assert.deepEqual(malformed.official, [officialJsc]);
  let finish!: (value: Response) => void;
  const run = fileCachePage({
    response: () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  });
  await run.page.ensureBundleVers();
  const late = run.page.loadJscAndDecode(officialJsc, () => assert.fail("late callback"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  run.controller.abort();
  finish(syntheticBody());
  await late;
  assert.equal(run.requests.length, 1);
  assert.equal(run.official.length, 0);
  assert.equal(run.delivered.length, 0);
});

test("a shared H5 browser copy needs an intact body and a fresh authorized 304, and stores no session headers", async () => {
  const objects = new Map<string, Response>();
  const local = {
    async open(name: string) {
      assert.equal(name, "xyzw-h5-files-v1");
      return {
        async match(key: string) {
          return objects.get(key)?.clone();
        },
        async put(key: string, value: Response) {
          objects.set(key, value);
        },
      };
    },
  };
  const etag = '"' + fileMeta.sha256 + '"';
  const launch = async (response: () => Response) => {
    const run = fileCachePage({ local, response });
    await run.page.ensureBundleVers();
    await run.page.loadJscAndDecode(officialJsc, () => {});
    return run;
  };
  const first = await launch(() => syntheticBody());
  assert.deepEqual(first.delivered, [testJsc.byteLength]);
  assert.deepEqual(first.validators, [null]);
  assert.deepEqual([...objects.keys()], ["/game/.file-cache/main"]);
  const stored = objects.get("/game/.file-cache/main")!;
  assert.deepEqual([...stored.headers.keys()].sort(), ["content-type", "x-xyzw-sha256"]);
  const second = await launch(() => new Response(null, { status: 304, headers: { etag } }));
  assert.deepEqual(second.validators, [etag]);
  assert.deepEqual(second.delivered, [testJsc.byteLength]);
  for (const status of [401, 404, 304]) {
    const denied = await launch(() => new Response(null, { status }));
    assert.deepEqual(denied.official, [officialJsc]);
    assert.deepEqual(denied.delivered, []);
  }
  objects.set(
    "/game/.file-cache/main",
    new Response(new Uint8Array(testJsc.length), { headers: stored.headers }),
  );
  const replaced = await launch(() => syntheticBody());
  assert.deepEqual(replaced.validators, [null]);
  assert.deepEqual(replaced.delivered, [testJsc.byteLength]);
  assert.equal(objects.size, 1);
  const blocked = fileCachePage({
    local: {
      async open() {
        throw new Error("disabled");
      },
    },
  });
  await blocked.page.ensureBundleVers();
  await blocked.page.loadJscAndDecode(officialJsc, () => {});
  assert.deepEqual(blocked.delivered, [testJsc.byteLength]);
});

test("the packaged bridge restores only validated game preferences before boot and isolates cleanup", async () => {
  const page = gamePage("success", false, {
    gameRoleId: "123",
    values: { MUSIC_OPEN: "false", PIXEL_LEVEL: "2", ClientFPS: "120", AFK_GAP: "1" },
  });
  page.authorize();
  await page.parse();
  assert.equal(page.boots, 1);
  const prefs = page.preferences!;
  assert.equal(page.storage.getItem("MUSIC_OPEN"), "false");
  assert.equal(page.storage.getItem("PREF#123#PIXEL_LEVEL"), "2");
  assert.equal(page.storage.getItem("PIXEL_LEVEL"), null);
  assert.equal(page.storage.getItem("ClientFPS"), "60");
  assert.equal(prefs.fps, 120);
  assert.equal(prefs.flush(), undefined);
  page.storage.setItem("MUSIC_OPEN", "false");
  page.storage.setItem("PREF#456#PIXEL_LEVEL", "0");
  page.session.setItem("SOUND_OPEN", "false");
  page.storage.setItem("CLICK_EFFECT_OPEN", "other");
  page.storage.setItem("bin_data_sample", "0000");
  page.storage.setItem("uid", "123");
  page.storage.setItem("constructor", "false");
  assert.equal(prefs.flush(), undefined);
  let changes = 0;
  const off = prefs.subscribe(() => changes++);
  page.storage.setItem("PREF#123#PIXEL_LEVEL", "0");
  page.storage.setItem("SOUND_OPEN", "false");
  page.storage.removeItem("AFK_GAP");
  page.storage.setItem("ClientFPS", "30");
  assert.equal(prefs.fps, 30);
  assert.equal(changes, 1);
  await page.run(120);
  assert.deepEqual(page.updates, [{
    MUSIC_OPEN: "false", PIXEL_LEVEL: "0", SOUND_OPEN: "false", ClientFPS: "30",
  }]);
  off();
  prefs.chooseFps(15);
  assert.equal(changes, 1);
  assert.equal(prefs.fps, 15);
  assert.equal(page.storage.getItem("ClientFPS"), "30");
  await prefs.flush();
  assert.deepEqual(page.updates[1], {
    MUSIC_OPEN: "false", PIXEL_LEVEL: "0", SOUND_OPEN: "false", ClientFPS: "15",
  });
  page.leave();
  assert.equal(page.preferences, undefined);
  assert.equal(page.storage.length, 0);
  assert.equal(page.session.length, 0);
  assert.equal(page.timers.size, 0);
  assert.equal(page.updates.length, 2);
  assert.equal(page.requests.filter((u) => u.endsWith("/context")).length, 1);
});

test("H5 saves are serialized, renew a stale CSRF token, retry failures and never flush teardown", async () => {
  const page = gamePage("success", false, { gameRoleId: "2", values: {} });
  page.authorize();
  await page.parse();
  const prefs = page.preferences!;
  assert.equal(prefs.fps, 60);
  assert.equal(page.storage.getItem("MUSIC_OPEN"), null);
  page.saveResults.push(403, 503);
  page.storage.setItem("VIBRATE_OPEN", "true");
  await prefs.flush();
  assert.equal(prefs.failed, true);
  await page.run(1000);
  assert.equal(prefs.failed, true);
  await page.run(2000);
  assert.equal(prefs.failed, false);
  assert.equal(page.requests.filter((u) => u.endsWith("/csrf")).length, 2);
  let finish!: (status: number) => void;
  page.saveResults.push(new Promise((resolve) => { finish = resolve; }));
  page.storage.setItem("VIBRATE_OPEN", "false");
  const pending = prefs.flush();
  page.storage.setItem("SIMPLIFY_FLY_NUMBER", "true");
  assert.equal(prefs.flush(), pending);
  finish(200);
  await pending;
  assert.deepEqual(page.updates.slice(-2), [
    { VIBRATE_OPEN: "false" },
    { VIBRATE_OPEN: "false", SIMPLIFY_FLY_NUMBER: "true" },
  ]);
  page.storage.clear();
  await prefs.flush();
  assert.deepEqual(page.updates.at(-1), {});
  page.storage.setItem("SOUND_OPEN", "true");
  page.leave();
  assert.equal(page.timers.size, 0);
  assert.equal(prefs.flush(), undefined);
  assert.deepEqual(page.updates.at(-1), {});
});

test("H5 WS command tap reads parent capturing flag across isolated sessionStorage, buffers early binary/text frames, and strips query strings", () => {
  const files = bundledH5();
  const origin = "https://workbench.test";

  const runProbe = (parentCapturing: boolean) => {
    const sockets: Array<{
      url: string;
      listeners: Map<string, Array<(ev: unknown) => void>>;
      send(data: unknown): void;
      emitMessage(data: unknown): void;
    }> = [];
    class FakeWebSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      url: string;
      listeners = new Map<string, Array<(ev: unknown) => void>>();
      constructor(url: string) {
        this.url = url;
        sockets.push(this);
      }
      addEventListener(type: string, fn: (ev: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      send(_data: unknown) {}
      emitMessage(data: unknown) {
        for (const fn of this.listeners.get("message") ?? []) fn({ data });
      }
    }

    const parentStorage = new Map<string, string>(
      parentCapturing ? [["xyzw:h5-debug-capturing", "1"]] : [],
    );
    const parent = {
      postMessage: () => {},
      sessionStorage: {
        getItem: (k: string) => parentStorage.get(k) ?? null,
      },
    };
    const sandbox: Record<string, unknown> = {
      origin,
      location: { origin, href: origin + "/game/index.html" },
      parent,
      URL,
      TextEncoder,
      AbortController,
      AbortSignal,
      WebSocket: FakeWebSocket,
      localStorage: {},
      sessionStorage: {},
      document: {
        readyState: "loading",
        addEventListener: () => {},
        querySelector: () => ({ hidden: true, textContent: "" }),
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 1,
      setInterval: () => 1,
      clearTimeout: () => {},
      clearInterval: () => {},
    };

    runInNewContext(
      "globalThis.window = globalThis;\n" +
        String(files.get("bridge.js")) +
        ";\n" +
        String(files.get("preview.js")),
      sandbox,
    );

    // bridge.js isolated window.sessionStorage, so iframe's own storage is empty
    const iframeStorage = sandbox.sessionStorage as Storage;
    assert.equal(iframeStorage.getItem("xyzw:h5-debug-capturing"), null);

    const PatchedWS = sandbox.WebSocket as typeof FakeWebSocket;
    const ws = new PatchedWS("wss://xxz-xyzw.hortorgames.com/agent?p=SECRET_TOKEN");
    ws.send(new Uint8Array([0x70, 0x78, 0x01, 0x02, 0x03]).buffer);
    ws.emitMessage('{"cmd":"hello_text"}');

    const received: Array<{
      dir: string;
      url: string;
      bytes: Uint8Array;
      text?: string;
    }> = [];
    const tap = sandbox.__xyzwCmdTap as {
      setListener: (fn: (entry: (typeof received)[number]) => void) => void;
    };
    tap.setListener((entry) => received.push(entry));
    return received;
  };

  const disabled = runProbe(false);
  assert.equal(disabled.length, 0);

  const enabled = runProbe(true);
  assert.equal(enabled.length, 2);
  assert.equal(enabled[0]!.dir, "out");
  assert.equal(enabled[0]!.url, "wss://xxz-xyzw.hortorgames.com/agent");
  assert.deepEqual([...enabled[0]!.bytes], [0x70, 0x78, 0x01, 0x02, 0x03]);
  assert.equal(enabled[1]!.dir, "in");
  assert.equal(enabled[1]!.url, "wss://xxz-xyzw.hortorgames.com/agent");
  assert.equal(enabled[1]!.text, '{"cmd":"hello_text"}');
});
