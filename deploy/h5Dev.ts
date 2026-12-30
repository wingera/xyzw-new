import { readFileSync, existsSync, realpathSync, statSync, lstatSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import hashes from "./h5Assets.json" with { type: "json" };

import {
  H5_SHARED_ASSET_DEFAULTS,
  parsePublicRemoteImageRequest,
  type H5SharedAssetDefaults,
  type ParsedPublicImageAsset,
} from "@xyzw/shared";
import type { Connect } from "vite";
import { H5_GAME_PREFERENCE_OPTIONS, type H5CanvasGesture, type H5PreferenceContext } from "@xyzw/contracts";
import { installH5Preferences } from "../apps/web/src/features/game/h5/h5Preferences.ts";
import { installH5Audio } from "../apps/web/src/features/game/h5/h5Audio.ts";
import { installFrameRateController, type H5FrameWindow } from "../apps/web/src/features/game/h5/h5FrameRate.ts";
import type {
  GameAssetIndex,
  H5CachedFile,
  H5FeatureFailure,
  H5FeatureFailureReason,
  H5FeaturesStatusEvent,
  H5FrameEvent,
} from "@xyzw/contracts";

const root = fileURLToPath(new URL("./h5-client", import.meta.url));
const expected = new Map(Object.entries(hashes));
export const bundledH5ClientBuild = createHash("sha256")
  .update(JSON.stringify([...expected.keys()].sort().map((name) => [
    name,
    expected.get(name),
  ])))
  .digest("hex");
// Cocos uses anonymous HTML images on mobile and XHR blobs for ImageBitmap.
// Keep these exact HTTPS origins out of the script, worker and frame policies.
const avatarSources = [
  "https://thirdwx.qlogo.cn",
  "https://thirdqq.qlogo.cn",
  "https://mars-face.hortorgames.com",
  "https://p3.douyinpic.com",
  "https://p6.douyinpic.com",
].join(" ");

const internal = [
  "assets/internal/config.json",
  "assets/internal/index.js",
  "assets/internal/import/09/0967b326a.1f618.json",
  "assets/internal/native/02/0275e94c-56a7-410f-bd1a-fc7483f7d14a.cea68.png",
];
const sdk = "src/assets/launcher/common/libs/platform/hortor/HSDK.turnpass.min";
// The reference shell loads a platform mock before the engine and its login
// helper after it. The local client ships the matching files, so reuse them
// instead of injecting credentials or hand-written SDK shims.
const optionalAssets = [
  "basis/basis_transcoder.js",
  "basis/basis_transcoder.wasm",
];
const layouts = [
  {
    platform: "platform-mock.js",
    style: "assets/shell.css",
    settings: "cocos-settings.js",
    defines: "game-defines.js",
    main: "assets/main.js",
    engine: "assets/cocos2d-js-min.js",
    sdk: sdk + ".js",
    login: "sh1-bridge.js",
  },
  {
    platform: "patch.decrypted_readable.js",
    style: "style-mobile.1777a.css",
    settings: "src/settings.da7ef.js",
    defines: "game-defines.a175e.js",
    main: "main.2a00e.js",
    engine: "cocos2d-js-min.a5841.js",
    sdk: sdk + ".b480c.js",
    splash: "splash.85cfd.png",
    login: "sh1.js",
  },
];

function clientFiles(directory: string) {
  if (!path.isAbsolute(directory) || !existsSync(directory)) return;
  const base = realpathSync(directory);
  if (lstatSync(directory).isSymbolicLink()) return;
  const layout = layouts.find((item) => existsSync(path.join(base, item.main)));
  if (!layout) return;
  const files = new Map<string, string>();
  for (const name of [...internal, ...Object.values(layout)]) {
    const file = path.join(base, name);
    if (
      !statSync(file, { throwIfNoEntry: false })?.isFile() ||
      realpathSync(file) !== file
    )
      return;
    files.set(name, file);
  }
  for (const name of optionalAssets) {
    const file = path.join(base, name);
    if (!existsSync(file)) continue;
    if (
      !statSync(file, { throwIfNoEntry: false })?.isFile() ||
      realpathSync(file) !== file
    )
      return;
    files.set(name, file);
  }
  return { layout, files };
}

const featureRuntimePath = fileURLToPath(
  new URL("./h5-scripts/runtime.js", import.meta.url),
);

function installMonsterH5Helpers() {
  const win = window as Window & {
    __MONSTER_H5_TOOLBAR_SETTINGS__?: Record<string, unknown>;
    __MONSTER_H5_LONG_PRESS_CONTROL__?: { setEnabled: (enabled: boolean) => void };
    __MONSTER_SETUP_LONG_PRESS_AUTO_CLICK__?: (enabled?: boolean) => void;
    __MONSTER_H5_LONG_PRESS_AUTO_CLICK__?: boolean;
  };
  win.__MONSTER_H5_TOOLBAR_SETTINGS__ ??= {
    fps: 60,
    hideChat: false,
    hideDuelHeader: false,
    longPress: true,
    audio: false,
  };
  if (typeof win.__MONSTER_SETUP_LONG_PRESS_AUTO_CLICK__ === "function") return;
  win.__MONSTER_SETUP_LONG_PRESS_AUTO_CLICK__ = (initial?: boolean) => {
    if (win.__MONSTER_H5_LONG_PRESS_CONTROL__) {
      if (typeof initial === "boolean") {
        win.__MONSTER_H5_LONG_PRESS_CONTROL__.setEnabled(initial);
      }
      return;
    }
    win.__MONSTER_H5_LONG_PRESS_AUTO_CLICK__ = true;
    let enabled = initial !== false;
    let holdTimer: number | null = null;
    let repeatTimer: number | null = null;
    let activePoint: { clientX: number; clientY: number } | null = null;
    let activeMode: "touch" | "mouse" | null = null;

    const stopRepeat = () => {
      if (holdTimer !== null) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      if (repeatTimer !== null) {
        clearInterval(repeatTimer);
        repeatTimer = null;
      }
      activePoint = null;
      activeMode = null;
    };

    const pulse = () => {
      const canvas = document.getElementById("GameCanvas");
      if (!enabled || !canvas || !activePoint) {
        stopRepeat();
        return;
      }
      const { clientX, clientY } = activePoint;
      const common = {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        screenX: clientX,
        screenY: clientY,
        view: window,
      };
      if (activeMode === "touch" && typeof Touch === "function" && typeof TouchEvent === "function") {
        const touch = new Touch({
          identifier: 99,
          target: canvas,
          clientX,
          clientY,
          pageX: clientX,
          pageY: clientY,
          screenX: clientX,
          screenY: clientY,
          radiusX: 1,
          radiusY: 1,
          rotationAngle: 0,
          force: 1,
        });
        canvas.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] }));
        canvas.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [touch] }));
        return;
      }
      canvas.dispatchEvent(new MouseEvent("mousedown", { ...common, button: 0, buttons: 1 }));
      canvas.dispatchEvent(new MouseEvent("mouseup", { ...common, button: 0, buttons: 0 }));
      canvas.dispatchEvent(new MouseEvent("click", { ...common, button: 0, buttons: 0 }));
    };

    const beginHold = (mode: "touch" | "mouse", point: { clientX: number; clientY: number }) => {
      if (!enabled) return;
      stopRepeat();
      activeMode = mode;
      activePoint = point;
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        if (!enabled || !activePoint) return;
        pulse();
        repeatTimer = window.setInterval(pulse, 65);
      }, 380);
    };

    document.addEventListener("pointerdown", (e) => {
      if (!enabled || !e.isTrusted) return;
      if ((e.target as HTMLElement | null)?.id !== "GameCanvas") return;
      if (e.pointerType === "mouse" && e.button !== 2) return;
      beginHold(e.pointerType === "touch" ? "touch" : "mouse", { clientX: e.clientX, clientY: e.clientY });
    }, { capture: true, passive: true });
    document.addEventListener("pointermove", (e) => {
      if (activePoint && (e.target as HTMLElement | null)?.id === "GameCanvas") {
        activePoint = { clientX: e.clientX, clientY: e.clientY };
      }
    }, { capture: true, passive: true });
    for (const ev of ["pointerup", "pointercancel", "blur"] as const) {
      window.addEventListener(ev, stopRepeat, { capture: true, passive: true });
    }
    document.addEventListener("contextmenu", (e) => {
      if (enabled && (e.target as HTMLElement | null)?.id === "GameCanvas") {
        e.preventDefault();
      }
    }, { capture: true });

    win.__MONSTER_H5_LONG_PRESS_CONTROL__ = {
      setEnabled(next: boolean) {
        enabled = Boolean(next);
        if (!enabled) stopRepeat();
      },
    };
  };
}

// Serialized into the packaged client and its dedicated worker. The worker
// only accepts the same three static bundle families as the shipped launcher.
function isGameBundleUrl(raw: unknown): raw is string {
  return typeof raw === "string" && raw.length <= 1024 &&
    /^https:\/\/xxz-xyzw-res\.hortorgames\.com\/remote\/(?:game|launcher|TEST_REMOTE_MODULE)\/[A-Za-z0-9_./-]+\.jsc$/.test(raw) &&
    !raw.includes("..");
}

type BundleLoader = (
  url: string,
  complete: (code: string) => void,
  verifiedBytes?: ArrayBuffer,
) => Promise<void>;

// Serialized into the packaged bridge. Keep the authorized request in this
// closure, outside the worker, and never touch the global fetch function.
export function installH5FileCache(
  raw: unknown,
  headers: Record<string, string>,
  signal: AbortSignal,
) {
  const client = window as Window & {
    _CCSettings?: { bundleVers?: Record<string, string> };
    ensureBundleVers?: () => Promise<void>;
    loadJscAndDecode?: BundleLoader;
  };
  const ensure = client.ensureBundleVers;
  const load = client.loadJscAndDecode;
  if (
    !Array.isArray(raw) ||
    !raw.length ||
    raw.length > 3 ||
    !ensure ||
    !load ||
    signal.aborted ||
    !globalThis.crypto?.subtle
  )
    return;
  const files = new Map<string, H5CachedFile>();
  for (const row of raw) {
    const file = row as H5CachedFile;
    if (
      !file ||
      !["game", "main", "TEST_REMOTE_MODULE"].includes(file.name) ||
      typeof file.version !== "string" ||
      !/^v?\d+\.\d+\.\d+$/.test(file.version) ||
      typeof file.hash !== "string" ||
      !/^[a-f0-9]{5,64}$/.test(file.hash) ||
      typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes <= 0 ||
      file.bytes > 32 * 1024 * 1024
    )
      return;
    const bundle = file.name === "main" ? "launcher" : file.name;
    if (files.has(bundle)) return;
    files.set(bundle, file);
  }
  // Cocos clears _CCSettings immediately after initialization. Capture exact
  // URLs only after this window has its own validated official manifest.
  const selected = new Map<string, H5CachedFile>();
  client.ensureBundleVers = async () => {
    selected.clear();
    await ensure.call(client);
    const versions = client._CCSettings?.bundleVers;
    if (!versions || signal.aborted) return;
    for (const [bundle, file] of files) {
      if (file.version !== versions.codeVersion || file.hash !== versions[bundle]) continue;
      selected.set(
        "https://xxz-xyzw-res.hortorgames.com/remote/" + bundle + "/index." + file.hash + ".jsc",
        file,
      );
    }
  };
  const inFlight = new Map<string, { result: Promise<ArrayBuffer | undefined>; readers: number }>();
  // Browsers can evict the large game bundle from their HTTP cache even
  // between two successive launches. Keep one opaque body per bundle, never
  // the API request, its authorization headers or its response metadata.
  const localKey = (file: H5CachedFile) => "/game/.file-cache/" + file.name;
  async function checkedBytes(response: Response, file: H5CachedFile, deadline: AbortSignal) {
    const length = response.headers.get("content-length");
    if (
      response.status !== 200 ||
      response.redirected ||
      !response.body ||
      response.headers.get("content-type")?.split(";")[0] !== "application/octet-stream" ||
      (length !== null &&
        !response.headers.has("content-encoding") &&
        Number(length) !== file.bytes)
    ) {
      await response.body?.cancel();
      return;
    }
    const reader = response.body.getReader();
    const bytes = new Uint8Array(file.bytes);
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (deadline.aborted || offset + value.length > bytes.length) return;
        bytes.set(value, offset);
        offset += value.length;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (deadline.aborted || offset !== bytes.length) return;
    const actual = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (
      !deadline.aborted &&
      Array.from(actual, (v) => v.toString(16).padStart(2, "0")).join("") === file.sha256
    )
      return bytes.buffer;
  }
  async function localCopy(file: H5CachedFile, deadline: AbortSignal) {
    const cache = await globalThis.caches?.open("xyzw-h5-files-v1");
    if (!cache) return;
    const saved = await cache.match(localKey(file));
    const bytes =
      saved?.headers.get("x-xyzw-sha256") === file.sha256
        ? await checkedBytes(saved, file, deadline)
        : undefined;
    return { cache, bytes };
  }
  async function read(file: H5CachedFile) {
    const query = new URLSearchParams({
      version: file.version,
      hash: file.hash,
      sha256: file.sha256,
    });
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(file.bytes > 2 * 1024 * 1024 ? 6500 : 2500),
    ]);
    let timer: number | undefined;
    const local = await Promise.race([
      localCopy(file, deadline).catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = window.setTimeout(() => resolve(undefined), 500);
      }),
    ]).finally(() => window.clearTimeout(timer));
    if (deadline.aborted) return;
    const etag = '"' + file.sha256 + '"';
    const response = await fetch("/api/h5/file-cache/" + file.name + "?" + query, {
      headers: local?.bytes ? { ...headers, "If-None-Match": etag } : headers,
      credentials: "same-origin",
      redirect: "error",
      cache: local ? "no-store" : "default",
      signal: deadline,
    });
    if (response.status === 304 && !deadline.aborted && response.headers.get("etag") === etag)
      return local?.bytes;
    const bytes = await checkedBytes(response, file, deadline);
    if (local && bytes) {
      const saved = new Response(bytes, {
        headers: { "Content-Type": "application/octet-stream", "x-xyzw-sha256": file.sha256 },
      });
      void local.cache.put(localKey(file), saved).catch(() => {});
    }
    return bytes;
  }
  client.loadJscAndDecode = async (url, complete) => {
    if (signal.aborted) return;
    const file = selected.get(url);
    if (file) {
      let pending = inFlight.get(url);
      if (!pending) {
        pending = { result: read(file).catch(() => undefined), readers: 0 };
        inFlight.set(url, pending);
      }
      pending.readers++;
      const bytes = await pending.result;
      if (--pending.readers === 0) inFlight.delete(url);
      if (signal.aborted) return;
      if (bytes && selected.get(url) === file) {
        let delivered = false;
        try {
          // Only the last reader may transfer the original to its worker.
          const input = pending.readers ? bytes.slice(0) : bytes;
          await load.call(
            client,
            url,
            (code) => {
              if (signal.aborted) return;
              delivered = true;
              complete(code);
            },
            input,
          );
          return;
        } catch (error) {
          if (delivered) throw error;
        }
      }
    }
    if (!signal.aborted)
      return load.call(client, url, (code) => {
        if (!signal.aborted) complete(code);
      });
  };
}

function bundleWorkerMain(allowed: typeof isGameBundleUrl) {
  const scope = globalThis as unknown as {
    loadJscAndDecode: BundleLoader;
    onmessage(event: MessageEvent): void;
    postMessage(data: unknown): void;
  };
  scope.onmessage = async ({ data }) => {
    if (!Number.isSafeInteger(data?.id) || !allowed(data?.url)) return;
    const { id, url, bytes } = data;
    if (bytes !== undefined && (!(bytes instanceof ArrayBuffer) || !bytes.byteLength ||
        bytes.byteLength > 32 * 1024 * 1024)) return;
    try {
      await scope.loadJscAndDecode(url, (code) => scope.postMessage({ id, code }), bytes);
    } catch {
      scope.postMessage({ id, failed: true });
    }
  };
}

function installBundleWorker(allowed: typeof isGameBundleUrl) {
  const client = window as Window & {
    loadJscAndDecode?: BundleLoader;
    __xyzwH5Abort?: AbortController;
  };
  const signal = client.__xyzwH5Abort?.signal;
  const original = client.loadJscAndDecode;
  if (!original || !signal || signal.aborted || typeof Worker !== "function") return;
  let worker: Worker | undefined;
  let disabled = false;
  let sequence = 0;
  let idle: number | undefined;
  const pending = new Map<number, (code?: string) => void>();
  function stop() {
    clearTimeout(idle);
    worker?.terminate();
    worker = undefined;
  }
  function fail() {
    disabled = true;
    stop();
    for (const finish of [...pending.values()]) finish();
  }
  signal.addEventListener("abort", fail, { once: true });
  client.loadJscAndDecode = async (url, complete, bytes) => {
    if (signal.aborted) return;
    const fallback = () => original(url, (text) => {
      if (!signal.aborted) complete(text);
    }, bytes);
    if (disabled || !allowed(url)) return fallback();
    clearTimeout(idle);
    const code = await new Promise<string | undefined>((resolve) => {
      const id = ++sequence;
      const timeout = window.setTimeout(fail, 12_000);
      pending.set(id, (text) => {
        if (!pending.delete(id)) return;
        clearTimeout(timeout);
        if (!pending.size && worker) idle = window.setTimeout(stop, 15_000);
        resolve(text);
      });
      try {
        if (!worker) {
          worker = new Worker("/game/bundle-worker.js");
          worker.onerror = worker.onmessageerror = fail;
          worker.onmessage = ({ data }) => {
            const finish = pending.get(data?.id);
            if (finish) finish(typeof data.code === "string" ? data.code : undefined);
          };
        }
        if (bytes) worker.postMessage({ id, url, bytes }, [bytes]);
        else worker.postMessage({ id, url });
      } catch {
        fail();
      }
    });
    if (signal.aborted) return;
    // Never replay a callback if script evaluation on the main thread fails.
    if (code !== undefined) return complete(code);
    if (bytes) throw new Error("cached bundle unavailable");
    return fallback();
  };
}

function shell(layout: (typeof layouts)[number], clientBuild?: string) {
  let html = readFileSync(new URL("./h5Dev.html", import.meta.url), "utf8");
  for (const key of ["platform", "style", "settings", "defines", "main", "engine"] as const)
    html = html.replaceAll("{{" + key + "}}", layout[key]);
  const bridgeArgs = [layout.login, clientBuild ?? null].map((value) => JSON.stringify(value));
  bridgeArgs.push(
    installH5Preferences.toString(),
    JSON.stringify(H5_GAME_PREFERENCE_OPTIONS),
    installH5Audio.toString(),
    installFrameRateController.toString(),
  );
  if (clientBuild) bridgeArgs.push(installH5FileCache.toString());
  const monsterRuntime = existsSync(featureRuntimePath)
    ? readFileSync(featureRuntimePath, "utf8")
    : "";
  const bundleWorker = clientBuild
    ? "(" + installBundleWorker.toString() + ")(" + isGameBundleUrl.toString() + ");"
    : "";
  return new Map([
    ["index.html", html],
    ["bridge.js", "(" + bridge.toString() + ")(" + bridgeArgs.join(",") + ");(" + installH5Gestures.toString() + ")()"],
    [
      "preview.js",
      bundleWorker + "(" +
        preview.toString() +
        ")(" +
        JSON.stringify(H5_SHARED_ASSET_DEFAULTS) +
        "," +
        parsePublicRemoteImageRequest.toString() +
        ")",
    ],
    ["basis-worker.js", "(" + basisWorkerMain.toString() + ")()"],
    // Reuse the verified local launcher unchanged. No remote code executes
    // in the worker, and no session, device header or BIN is passed to it.
    ["bundle-worker.js", "self.window = self; importScripts(" + JSON.stringify("./" + layout.main) +
      ");(" + bundleWorkerMain.toString() + ")(" + isGameBundleUrl.toString() + ");"],
    [
      "feature-runtime.js",
      monsterRuntime + ";(" + installMonsterH5Helpers.toString() + ")();",
    ],
  ]);
}

function asset(directory: string, name: string, file: string) {
  const bytes = readFileSync(file);
  if (directory === root && createHash("sha256").update(bytes).digest("hex") !== expected.get(name))
    throw new Error("H5 客户端资源与清单不符 " + name);
  return bytes;
}

// Emit only the same client that the development server makes available.
export function bundledH5() {
  if (existsSync(new URL("../apps/web/public/game/", import.meta.url)))
    throw new Error("请移除重复的 apps/web/public/game/，统一使用 deploy/h5-client/");
  const client = clientFiles(root);
  if (!client || client.files.size !== expected.size)
    throw new Error("项目内 H5 客户端不完整，请核对 deploy/h5-client 和 deploy/h5Assets.json");
  const files = new Map<string, string | Buffer>(shell(client.layout, bundledH5ClientBuild));
  for (const [name, file] of client.files)
    files.set(name, asset(root, name, file));
  return files;
}

const mime = new Map([
  [".css", "text/css"],
  [".png", "image/png"],
  [".js", "text/javascript"],
  [".json", "application/json"],
  [".wasm", "application/wasm"],
]);

export function mountH5(directory: string): Connect.NextHandleFunction {
  return (req, res, next) => {
    if (
      !req.url?.startsWith("/game/") ||
      !path.isAbsolute(directory) ||
      !existsSync(directory) ||
      !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
        req.socket.remoteAddress ?? "",
      ) ||
      !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host ?? "")
    )
      return next();
    const name = req.url.slice(6).split("?")[0] ?? "";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405).end();
      return;
    }
    try {
      const client = clientFiles(directory);
      if (!client) {
        res.writeHead(404).end();
        return;
      }
      const { layout, files } = client;
      const clientBuild = directory === root ? bundledH5ClientBuild : undefined;
      if (name === "index.html") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader(
          "Content-Security-Policy",
          [
            // Only the same-origin workbench can embed the client.
            "frame-ancestors 'self'",
            "default-src 'none'",
            "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' https://xxz-xyzw-res.hortorgames.com",
            "worker-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            // The launcher reads its feature switches from comb-platform and
            // logs in through the game host; the game socket uses the same host.
            "connect-src 'self' https://xxz-xyzw.hortorgames.com wss://xxz-xyzw.hortorgames.com https://xxz-xyzw-res.hortorgames.com https://xxz-xyzw-alires.hortorgames.com https://comb-platform.hortorgames.com " + avatarSources,
            "img-src 'self' data: blob: https://xxz-xyzw-res.hortorgames.com https://xxz-xyzw-alires.hortorgames.com " + avatarSources,
            "font-src 'self' data: https://xxz-xyzw-res.hortorgames.com",
            "media-src 'self' blob: https://xxz-xyzw-res.hortorgames.com",
            "base-uri 'none'",
            "form-action 'none'",
          ].join("; "),
        );
        res.end(shell(layout, clientBuild).get(name));
        return;
      }
      const file = files.get(name);
      if (
        name === "bridge.js" ||
        name === "preview.js" ||
        name === "basis-worker.js" ||
        (name === "bundle-worker.js" && clientBuild) ||
        name === "feature-runtime.js" ||
        file
      ) {
        res.setHeader(
          "Content-Type",
          mime.get(path.extname(name)) ?? "application/octet-stream",
        );
        res.end(file ? asset(directory, name, file) : shell(layout, clientBuild).get(name));
        return;
      }
    } catch {
      res.writeHead(503).end();
      return;
    }
    res.writeHead(404).end();
  };
}
export const localH5 = mountH5(root);

// Runs before any game script. In a sandboxed frame the opaque origin offers
// no storage, so the client's platform calls would otherwise throw.
function bridge(
  login: string,
  clientBuild: string | null,
  installPreferences: typeof installH5Preferences,
  preferenceOptions: typeof H5_GAME_PREFERENCE_OPTIONS,
  installAudio: typeof installH5Audio,
  installFrames: typeof installFrameRateController,
  installCache?: typeof installH5FileCache,
) {
  const featureDeadline = Date.now() + 25_000;
  // Keep each launch isolated from other roles and previous launches.
  const opaque = window.origin === "null";
  const host = opaque
    ? null
    : window.parent !== window
      ? window.parent
      : window.opener;
  let onPreference: ReturnType<typeof installH5Preferences>;
  for (const key of opaque || host ? ["localStorage", "sessionStorage"] : []) {
    const items = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return items.size;
      },
      clear() {
        items.clear();
        if (key === "localStorage") onPreference?.(null, null);
      },
      key(i) {
        return [...items.keys()][i] ?? null;
      },
      getItem(k) {
        return items.get(String(k)) ?? null;
      },
      setItem(k, v) {
        const name = String(k);
        const value = String(v);
        items.set(name, value);
        if (key === "localStorage") onPreference?.(name, value);
      },
      removeItem(k) {
        const name = String(k);
        items.delete(name);
        if (key === "localStorage") onPreference?.(name, null);
      },
    };
    Object.defineProperty(window, key, { value: storage });
  }
  const client = window as Window & {
    __HORTOR_SDK__?: { tga: { track(): void } };
    __xyzwH5Ready?: Promise<boolean>;
    __xyzwH5Abort?: AbortController;
    __xyzwH5FeatureRuntime?: {
      signal: AbortSignal;
      scripts: string[];
      loaded: string[];
      failed: H5FeatureFailure[];
      onCleanup: (fn: () => void) => void;
    };
    HtmlIsLoaded?: boolean;
  };
  client.__HORTOR_SDK__ ??= { tga: { track: () => undefined } };

  // The client's platform shim only covers the calls it uses itself. Merge
  // the remaining WeChat APIs the Cocos runtime touches without replacing the
  // shim's own login flow, and keep the HSDK fallbacks scoped to the same idea.
  const storage = {
    getItem: (key: string) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key: string, value: string) => {
      try {
        localStorage.setItem(key, value);
      } catch {
        // Sandboxed storage can reject writes; the game keeps running.
      }
    },
  };
  const ok = <T>(options: unknown, value: T) => {
    const result = options as
      | { success?(value: T): void; complete?(): void }
      | undefined;
    result?.success?.(value);
    result?.complete?.();
    return value;
  };
  const systemInfo = () => ({
    brand: "dev",
    model: "PC",
    pixelRatio: window.devicePixelRatio || 1,
    screenWidth: window.screen?.width ?? window.innerWidth,
    screenHeight: window.screen?.height ?? window.innerHeight,
    windowWidth: window.innerWidth,
    windowHeight: window.innerHeight,
    platform: "windows",
    system: "Windows 10",
    version: "8.0.0",
    SDKVersion: "2.24.7",
    language: navigator.language || "zh_CN",
    theme: "light",
    benchmarkLevel: 3,
    memorySize: 4096,
  });
  const wxDefaults: Record<string, unknown> = {
    showModal: (options?: unknown) =>
      ok(options, { confirm: true, cancel: false }),
    showToast: (options?: unknown) => ok(options, {}),
    hideToast: (options?: unknown) => ok(options, {}),
    showLoading: (options?: unknown) => ok(options, {}),
    hideLoading: (options?: unknown) => ok(options, {}),
    showActionSheet: (options?: unknown) =>
      (options as { fail?(value: unknown): void } | undefined)?.fail?.({
        errMsg: "showActionSheet:fail cancel",
      }),
    getSystemInfoSync: systemInfo,
    getSystemInfo: (options?: unknown) =>
      Promise.resolve(systemInfo()).then((info) => ok(options, info)),
    getDeviceInfo: () => ({ benchmarkLevel: 3, memorySize: 4096 }),
    getStorageSync: (key: string) => storage.getItem("wx_" + key) ?? "",
    setStorageSync: (key: string, value: unknown) => {
      storage.setItem("wx_" + key, JSON.stringify(value));
      return { errMsg: "setStorageSync:ok" };
    },
    getStorageInfo: (options?: unknown) =>
      ok(options, { keys: [] as string[], currentSize: 0, limitSize: 10240 }),
    getLaunchOptionsSync: () => ({
      scene: 1000,
      query: {},
      path: "",
      shareTicket: "",
    }),
    getNetworkType: (options?: unknown) =>
      ok(options, { networkType: "wifi", signalStrength: 4 }),
    onShow: (callback?: (value: unknown) => void) =>
      setTimeout(
        () => callback?.({ scene: "0", query: {}, shareTicket: [] }),
        1000,
      ),
    onHide: () => undefined,
    setClipboardData: (options?: { data?: string }) => {
      if (options?.data)
        void navigator.clipboard
          ?.writeText(String(options.data))
          .catch(() => undefined);
      return ok(options, {});
    },
    getClipboardData: (options?: unknown) => ok(options, { data: "" }),
    getUpdateManager: () => ({
      applyUpdate: () => undefined,
      onCheckForUpdate: (callback?: (value: unknown) => void) =>
        setTimeout(() => callback?.({ hasUpdate: false }), 1000),
      onUpdateReady: () => undefined,
      onUpdateFailed: () => undefined,
    }),
    requestPayment: (options?: unknown) => ok(options, {}),
    requestMidasPayment: (options?: unknown) => ok(options, {}),
    requestMidasPaymentGameItem: (options?: unknown) => ok(options, {}),
    openCustomerServiceChat: (options?: unknown) => ok(options, {}),
    previewImage: () => undefined,
    vibrateShort: () => undefined,
    vibrateLong: () => undefined,
    triggerGC: () => undefined,
    request: (options?: {
      url?: string;
      method?: string;
      data?: unknown;
      success?(value: unknown): void;
      fail?(value: unknown): void;
      complete?(): void;
    }) => {
      const request = options ?? {};
      void fetch(String(request.url ?? ""), {
        method: request.method ?? "GET",
        body:
          request.data === undefined ? undefined : JSON.stringify(request.data),
        headers: { "Content-Type": "application/json" },
      })
        .then((response) => response.json())
        .then((data) => request.success?.({ data, statusCode: 200 }))
        .catch((error: unknown) =>
          request.fail?.({ errMsg: "request:fail " + String(error) }),
        )
        .finally(() => request.complete?.());
    },
  };
  const hsdDefaults: Record<string, unknown> = {
    weakLogin: async () => ({
      sign: "",
      timestamp: String(Date.now()),
      encryptCombUser: "",
    }),
    reportLoginState: () => undefined,
    onAddictionQuit: () => undefined,
    getGsSetting: () => ({}),
    checkSwitches: () => ({}),
    getDeviceInfo: async () => ({
      deviceUniqueId: "",
      gameId: "xyzwprod",
      gameTp: "minigame",
      uniqueId: "",
      sysInfo: {
        deviceSystem: "android",
        deviceModel: "",
        deviceBrand: "",
        deviceVersion: "",
        hortorSDKVersion: "",
        deviceName: "",
      },
    }),
    gameTrack: () => undefined,
  };
  for (const [name, defaults] of [
    ["wx", wxDefaults],
    ["HSDK", hsdDefaults],
  ] as const) {
    let current: Record<string, unknown> = { ...defaults };
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: true,
      get: () => current,
      set: (next: unknown) => {
        current = Object.assign(
          {},
          defaults,
          next && typeof next === "object" ? next : {},
        );
      },
    });
  }

  // The reference shell asks its host for a one-shot runtime session and
  // reads the role BIN from /api/h5/sessions/context. The local client has no
  // session gate, so provide the same handshake before the login helper runs.
  let finish: (ready: boolean) => void;
  client.__xyzwH5Ready = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  // The bridge loads before the required client scripts. A failed request
  // must end this launch even if preview.js itself could not be loaded.
  const lifetime = host ? new AbortController() : undefined;
  client.__xyzwH5Abort = lifetime;
  function fatal(code: "load-failed" | "login-unavailable") {
    if (!lifetime || lifetime.signal.aborted) return;
    lifetime.abort();
    const message: H5FrameEvent = {
      channel: "multi-game",
      version: 1,
      scope: "",
      type: "fatal",
      code,
    };
    const output = document.querySelector<HTMLElement>("#problem");
    if (output) {
      output.hidden = false;
      output.textContent =
        code === "load-failed"
          ? "游戏启动脚本加载失败。"
          : "游戏授权已失效，请重新启动。";
    }
    host?.postMessage(message, location.origin);
  }
  if (lifetime) {
    window.addEventListener(
      "error",
      (event) => {
        const tag = event.target;
        if (
          tag instanceof HTMLScriptElement &&
          tag.hasAttribute("data-h5-required")
        )
          fatal("load-failed");
      },
      { capture: true, signal: lifetime.signal },
    );
    window.addEventListener("pagehide", () => lifetime.abort(), { once: true });
    lifetime.signal.addEventListener(
      "abort",
      () => {
        localStorage.clear();
        sessionStorage.clear();
        finish(false);
      },
      { once: true },
    );
  }
  function report(stage: string) {
    try {
      host?.postMessage({ type: "xyfb-h5-boot-stage", stage }, location.origin);
    } catch {
      // Reporting is best-effort.
    }
  }
  function reportFeatures(
    phase: H5FeaturesStatusEvent["phase"],
    available: string[],
    loaded: string[],
    failed: H5FeatureFailure[],
  ) {
    try {
      const payload: H5FeaturesStatusEvent = {
        type: "xyfb-h5-features-status",
        phase,
        available: [...available],
        loaded: [...loaded],
        failed: failed.map((item) => ({ name: item.name, reason: item.reason })),
      };
      host?.postMessage(payload, location.origin);
    } catch {
      // Reporting is best-effort.
    }
  }
  function syncVisibleViewportVars() {
    try {
      const rootStyle = document.documentElement?.style;
      if (!rootStyle) return;
      const vv = window.visualViewport;
      const top = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
      const left = vv ? Math.max(0, Math.round(vv.offsetLeft)) : 0;
      const width = Math.max(1, Math.round(vv?.width ?? window.innerWidth ?? 375));
      const height = Math.max(1, Math.round(vv?.height ?? window.innerHeight ?? 667));
      rootStyle.setProperty("--h5-visible-viewport-top", `${top}px`);
      rootStyle.setProperty("--h5-visible-viewport-left", `${left}px`);
      rootStyle.setProperty("--h5-visible-viewport-width", `${width}px`);
      rootStyle.setProperty("--h5-visible-viewport-height", `${height}px`);
    } catch {
      // Ignore layout measurement failures during early boot.
    }
  }
  syncVisibleViewportVars();
  if (typeof window.addEventListener === "function") {
    window.addEventListener("resize", syncVisibleViewportVars, {
      passive: true,
      signal: lifetime?.signal,
    });
    window.visualViewport?.addEventListener?.("resize", syncVisibleViewportVars, {
      passive: true,
      signal: lifetime?.signal,
    });
  }
  function loadScript(src: string, errorMessage: string) {
    return new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.charset = "utf-8";
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(errorMessage));
      (document.head ?? document.documentElement).appendChild(script);
    });
  }
  function loadLogin() {
    return loadScript(login, "H5 client failed to load");
  }
  function unavailable() {
    finish(false);
  }
  function seed(data: {
    accountBase64: string;
    filename: string;
    binId: string;
  }) {
    const binary = atob(data.accountBase64);
    // Avoid allocating a multi-million-element array of two-character strings.
    const pairs = Array.from({ length: 256 }, (_, b) =>
      b.toString(16).padStart(2, "0"),
    );
    const pieces: string[] = [];
    const chunk = new Array<string>(8192);
    for (let start = 0; start < binary.length; start += 8192) {
      const end = Math.min(start + 8192, binary.length);
      chunk.length = end - start;
      for (let i = start; i < end; i++)
        chunk[i - start] = pairs[binary.charCodeAt(i)]!;
      pieces.push(chunk.join(""));
    }
    const hex = pieces.join("");
    const id = data.binId;
    const size =
      binary.length < 1024
        ? binary.length + " B"
        : (binary.length / 1024).toFixed(1) + " KB";
    localStorage.setItem(
      "bin_file_list",
      JSON.stringify([
        { id, name: data.filename, byteLength: binary.length, size, order: 0 },
      ]),
    );
    localStorage.setItem("bin_data_" + id, hex);
    localStorage.setItem("current_bin_id", id);
    localStorage.removeItem("actual_login_bin_id");
  }
  async function run(session: Record<string, unknown>) {
    if (!lifetime) return unavailable();
    const { signal } = lifetime;
    // Let the parser finish loading mandatory resources before spending the
    // one-time BIN. This does not issue a second preload request.
    if (document.readyState === "loading")
      await new Promise<void>((resolve) =>
        document.addEventListener("DOMContentLoaded", () => resolve(), {
          once: true,
        }),
      );
    if (signal.aborted) return;
    const cookieName = String(session?.cookieName ?? "");
    if (!/^XYFB_H5_[A-Za-z0-9_-]{16,128}$/.test(cookieName))
      return unavailable();
    const headers = {
      "X-H5-Cookie": cookieName,
      "X-H5-Device": crypto.randomUUID(),
      ...(clientBuild ? { "X-H5-Client-Build": clientBuild } : {}),
    };
    report("session");
    let body: {
      success?: boolean;
      data?: {
        accountBase64?: unknown;
        filename?: unknown;
        scripts?: unknown;
        featurePlan?: unknown;
        fileCache?: unknown;
        preferences?: H5PreferenceContext;
        expiresAt?: unknown;
      };
    } | null = null;
    try {
      const response = await fetch("/api/h5/sessions/context", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        redirect: "error",
        headers,
        credentials: "same-origin",
        cache: "no-store",
      });
      body = await response.json().catch(() => null);
      if (signal.aborted || !response.ok) return unavailable();
    } catch {
      return unavailable();
    }
    const data = body?.success === true ? body.data : undefined;
    if (
      !data ||
      typeof data.expiresAt !== "number" ||
      !Number.isSafeInteger(data.expiresAt) ||
      typeof data.accountBase64 !== "string" ||
      !data.accountBase64 ||
      typeof data.filename !== "string" ||
      !/^[^/\\]+\.bin$/i.test(data.filename)
    )
      return unavailable();
    const binId = data.filename.replace(/\.bin$/i, "");
    if (clientBuild && data.fileCache) {
      try { installCache?.(data.fileCache, headers, signal); }
      catch { /* Optional cache failures leave the official path intact. */ }
    }
    try {
      seed({
        accountBase64: data.accountBase64,
        filename: data.filename,
        binId: binId || "h5-bin",
      });
    } catch {
      return unavailable();
    }
    // The engine is now loaded, but no game or extension has run. Restore the
    // approved settings before Cocos caches its first reads and mute separately.
    const frame = window as H5FrameWindow;
    onPreference = installPreferences(frame, data.preferences, preferenceOptions, headers, signal);
    installAudio(frame, signal);
    installFrames(frame, frame.__xyzwPreferences?.fps ?? 60);
    report("bin");
    report("login");
    try {
      await loadLogin();
    } catch {
      return fatal("load-failed");
    }
    if (signal.aborted) return;
    // Only the role already selected in the workbench may be used here.
    document.getElementById("binTool")?.remove();
    const interval =
      1000 *
      Math.max(
        15,
        Math.min(600, Number(session?.heartbeatIntervalSeconds) || 20),
      );
    let expiresAt = data.expiresAt;
    let waitingForRefresh = false;
    let timer: number;
    function schedule(delay: number) {
      if (signal.aborted) return;
      const remaining = expiresAt - Date.now();
      if (remaining <= 0) return fatal("login-unavailable");
      timer = window.setTimeout(
        () => void heartbeat(),
        Math.min(delay, remaining),
      );
    }
    async function heartbeat() {
      if (signal.aborted) return;
      if (Date.now() >= expiresAt) return fatal("login-unavailable");
      try {
        const response = await fetch("/api/h5/sessions/heartbeat", {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: "{}",
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        });
        if (response.ok) {
          const result = await response.json();
          const next = result?.data?.expiresAt;
          if (result?.success !== true || !Number.isSafeInteger(next))
            return fatal("login-unavailable");
          expiresAt = next;
          waitingForRefresh = false;
          return schedule(interval);
        }
        // The parent renews its access cookie independently. Give that one
        // rotation time to finish. Never retry the single-use context request.
        if (response.status === 401 && !waitingForRefresh) {
          waitingForRefresh = true;
          return schedule(3000);
        }
        if (response.status !== 429 && response.status < 500)
          return fatal("login-unavailable");
      } catch {
        // A transient network error can recover within the current deadline.
      }
      schedule(3000);
    }
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    schedule(interval);
    if (signal.aborted) return;

    const featureNameRe = /^(d([1-9]|1[0-3])|f[1-5]|e[1-9])\.js$/;
    const rawScripts = Array.isArray(data.scripts) ? data.scripts : [];
    const availableScripts: string[] = [];
    const seenScripts = new Set<string>();
    for (const entry of rawScripts) {
      if (
        typeof entry === "string" &&
        featureNameRe.test(entry) &&
        !seenScripts.has(entry)
      ) {
        seenScripts.add(entry);
        availableScripts.push(entry);
        if (availableScripts.length >= 27) break;
      }
    }

    const loadedScripts: string[] = [];
    const failedScripts: H5FeatureFailure[] = [];
    const dependencies = new Map<string, string[]>();
    const blocked = new Map<string, H5FeatureFailureReason>();
    function readFeaturePlan(value: unknown) {
      const isRecord = (item: unknown): item is Record<string, unknown> =>
        item !== null && typeof item === "object" && !Array.isArray(item);
      if (!isRecord(value) || !isRecord(value.requires) ||
          !Array.isArray(value.blocked) || value.blocked.length > 27)
        return false;
      for (const [name, list] of Object.entries(value.requires)) {
        const index = availableScripts.indexOf(name);
        if (index < 0 || !Array.isArray(list) || list.length > 26 ||
            new Set(list).size !== list.length || list.some((item) => {
              const parent = typeof item === "string" ? availableScripts.indexOf(item) : -1;
              return parent < 0 || parent >= index;
            })) return false;
        dependencies.set(name, list);
      }
      for (const item of value.blocked) {
        if (!isRecord(item) || typeof item.name !== "string" ||
            !seenScripts.has(item.name) || blocked.has(item.name) ||
            (item.reason !== "incompatible-build" && item.reason !== "dependency-failed"))
          return false;
        blocked.set(item.name, item.reason);
      }
      return true;
    }
    if (data.featurePlan !== undefined && !readFeaturePlan(data.featurePlan)) {
      for (const name of availableScripts) blocked.set(name, "invalid-bundle");
    }
    if (availableScripts.length === 0) {
      reportFeatures("settled", [], [], []);
    } else {
      // Optional features share one deadline. Slow downloads and pending
      // initializers must not consume the whole 45s scene startup window.
      const remaining = Math.max(0, Math.min(10_000, featureDeadline - Date.now()));
      const deadline = Date.now() + remaining;
      const budget = new AbortController();
      const timer = window.setTimeout(() => budget.abort(), remaining);
      const loading = AbortSignal.any([signal, budget.signal]);
      const stopped = new Promise<void>((resolve) => {
        loading.addEventListener("abort", () => resolve(), { once: true });
      });
      const expired = () => {
        if (Date.now() >= deadline) budget.abort();
        return loading.aborted;
      };
      const running: AbortController[] = [];
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        while (running.length) running.pop()?.abort();
        delete client.__xyzwH5FeatureRuntime;
      }, { once: true });

      async function initialize(code: string) {
        const previous = client.__xyzwH5FeatureRuntime;
        const scope = new AbortController();
        const callbacks: Array<() => void> = [];
        function cleanup(fn: () => void) {
          try {
            void Promise.resolve(fn()).catch(() => {});
          } catch {
            // Continue releasing other resources if a cleanup throws.
          }
        }
        scope.signal.addEventListener("abort", () => {
          while (callbacks.length) cleanup(callbacks.pop()!);
        }, { once: true });
        const runtime = {
          signal: scope.signal,
          scripts: [...availableScripts],
          get loaded() { return [...loadedScripts]; },
          get failed() { return failedScripts.map((item) => ({ ...item })); },
          onCleanup(fn: () => void) {
            if (typeof fn !== "function") return;
            if (scope.signal.aborted) cleanup(fn);
            else callbacks.push(fn);
          },
        };
        client.__xyzwH5FeatureRuntime = runtime;
        running.push(scope);
        try {
          // Attach the rejection handler immediately. A late fulfillment
          // after cancellation must dispose its result, never revive a script.
          const result: unknown = (0, eval)(code);
          const initialized = Promise.resolve(result).then((value: unknown) => {
            if (typeof value === "function") runtime.onCleanup(value as () => void);
          });
          await Promise.race([initialized, stopped]);
          if (!expired()) return true;
        } catch {
          // A rejected initializer has the same semantics as a sync throw.
        }
        if (!signal.aborted) {
          running.pop();
          if (previous) client.__xyzwH5FeatureRuntime = previous;
          else delete client.__xyzwH5FeatureRuntime;
        }
        scope.abort();
        return false;
      }
      report("features");
      reportFeatures("loading", availableScripts, loadedScripts, failedScripts);
      // Fetch independent bundles ahead of evaluation, bounded by the next
      // three positions. Never prefetch a dependency until its parent ran.
      type Download = { code: string } | { reason: H5FeatureFailureReason };
      const pending = new Map<string, Promise<Download>>();
      let denied: H5FeatureFailureReason | undefined;
      const skipReason = (name: string): H5FeatureFailureReason | undefined =>
        blocked.get(name) ??
        (dependencies.get(name)?.some((parent) => !loadedScripts.includes(parent))
          ? "dependency-failed"
          : undefined);
      async function download(name: string): Promise<Download> {
        try {
          const response = await fetch(
            "/api/h5/features/" + encodeURIComponent(name) + "/bundle",
            {
              method: "GET",
              headers,
              credentials: "same-origin",
              cache: "no-store",
              redirect: "error",
              signal: loading,
            },
          );
          if (expired()) return { reason: denied ?? "aborted" };
          if (response.status === 401 || response.status === 409) {
            denied = response.status === 401 ? "unauthorized" : "conflict";
            budget.abort();
            return { reason: denied };
          }
          if (!response.ok)
            return { reason: response.status === 404 ? "not-found" : "http-error" };
          const type = response.headers.get("content-type");
          if (type && !/javascript|ecmascript/i.test(type))
            return { reason: "invalid-bundle" };
          const code = await response.text();
          return code.trim() && code.length <= 512 * 1024
            ? { code }
            : { reason: "invalid-bundle" };
        } catch {
          return { reason: denied ?? (expired() ? "aborted" : "network-error") };
        }
      }
      function fillWindow(start: number) {
        for (const name of availableScripts.slice(start, start + 3)) {
          if (expired()) return;
          if (!pending.has(name) && !skipReason(name))
            pending.set(name, download(name));
        }
      }
      if (!expired()) {
        fillWindow(0);
        if (!(client as { __MONSTER_H5_BUILTINS__?: unknown }).__MONSTER_H5_BUILTINS__) {
          try {
            await Promise.race([
              loadScript("feature-runtime.js", "H5 feature runtime failed to load"),
              stopped,
            ]);
          } catch {
            // Each extension still reports its own initialization failure.
          }
        }
      }
      for (const [index, name] of availableScripts.entries()) {
        if (signal.aborted) break;
        fillWindow(index);
        let reason = skipReason(name) ?? denied;
        if (!reason && !expired()) {
          const result = await Promise.race([pending.get(name), stopped]);
          pending.delete(name);
          if (signal.aborted) break;
          if (!result || expired()) reason = denied ?? "aborted";
          else if ("reason" in result) reason = result.reason;
          else if (await initialize(result.code)) loadedScripts.push(name);
          else reason = denied ?? (expired() ? "aborted" : "runtime-error");
        } else {
          reason ??= "aborted";
        }
        if (signal.aborted) break;
        if (reason) failedScripts.push({ name, reason });
        reportFeatures("loading", availableScripts, loadedScripts, failedScripts);
      }
      pending.clear();

      clearTimeout(timer);
      if (!signal.aborted) {
        reportFeatures(
          "settled",
          availableScripts,
          loadedScripts,
          failedScripts,
        );
      }
    }

    if (signal.aborted) return;
    report("boot");
    finish(true);
  }
  if (!host) {
    unavailable();
  } else {
    let attempts = 0;
    const request = setInterval(() => {
      attempts += 1;
      if (attempts > 10) {
        clearInterval(request);
        window.removeEventListener("message", onMessage);
        unavailable();
        return;
      }
      try {
        host.postMessage({ type: "xyfb-h5-session-request" }, location.origin);
      } catch {
        clearInterval(request);
        window.removeEventListener("message", onMessage);
        unavailable();
      }
    }, 500);
    function onMessage(event: MessageEvent) {
      if (event.source !== host || event.origin !== location.origin) return;
      const data = event.data as
        | { type?: unknown; session?: Record<string, unknown> }
        | undefined;
      if (data?.type !== "xyfb-h5-session-bootstrap") return;
      clearInterval(request);
      window.removeEventListener("message", onMessage);
      void run(data.session ?? {}).catch(() => unavailable());
    }
    window.addEventListener("message", onMessage);
    lifetime?.signal.addEventListener(
      "abort",
      () => {
        clearInterval(request);
        window.removeEventListener("message", onMessage);
      },
      { once: true },
    );
    try {
      host.postMessage({ type: "xyfb-h5-session-request" }, location.origin);
    } catch {
      clearInterval(request);
      window.removeEventListener("message", onMessage);
      return unavailable();
    }
    report("waiting");
  }
}

// Runs in the game frame or popup; reports boot state to the workbench.
function preview(
  sharedDefaults: H5SharedAssetDefaults,
  parsePublicImage: (
    rawUrl: unknown,
    bundleVers: Record<string, string | undefined> | null | undefined,
  ) => ParsedPublicImageAsset | null,
) {
  const output = document.querySelector<HTMLElement>("#problem")!;
  const client = window as Window & {
    HtmlIsLoaded?: boolean;
    __HORTOR_SDK__?: { tga: { track(): void } };
    __xyzwH5Ready?: Promise<boolean>;
    __xyzwH5Abort?: AbortController;
    PLATFORM?: string;
    GAME_VERSION?: string;
    _CCSettings?: { bundleVers?: Record<string, string> };
    ensureBundleVers?(): Promise<void>;
    installRemoteAssetLoader?(): void;
    boot?(): Promise<void>;
    cc?: {
      Director?: { EVENT_AFTER_SCENE_LAUNCH?: string; EVENT_AFTER_DRAW?: string };
      director?: {
        getScene?: () => unknown;
        once?: (event: string, listener: () => void) => void;
        off?: (event: string, listener: () => void) => void;
      };
      renderer?: {
        device?: { ext?: (name: string) => unknown };
      };
      Texture2D?: {
        prototype?: {
          initWithData?: (
            data: Uint8Array,
            format: number,
            width: number,
            height: number,
          ) => unknown;
          _format?: number;
        };
      };
      assetManager?: {
        downloader?: {
          bundleVers?: Record<string, string>;
          download?: (
            id: string,
            url: string,
            ext: string,
            options: Record<string, unknown>,
            onComplete?: (err: unknown, data?: unknown) => void,
          ) => unknown;
        };
      };
    };
  };
  type Failure = Extract<H5FrameEvent, { type: "fatal" }>["code"];
  if (client.__xyzwH5Abort?.signal.aborted) return;
  const installWsCommandTap = () => {
    type TapEntry = {
      dir: "out" | "in";
      at: number;
      url: string;
      bytes: Uint8Array;
      text?: string;
    };
    type TapListener = (entry: TapEntry) => void;
    const win = window as Window & {
      __xyzwCmdTap?: { setListener: (fn: TapListener | null) => void };
      WebSocket?: typeof WebSocket;
    };
    if (win.__xyzwCmdTap || typeof win.WebSocket !== "function") return;
    let listener: TapListener | null = null;
    const earlyBuffer: TapEntry[] = [];
    const MAX_EARLY_BUFFER = 120;
    const textEncoder =
      typeof TextEncoder === "function" ? new TextEncoder() : null;
    const shouldBufferEarly = () => {
      // bridge.js isolates window.sessionStorage inside the H5 iframe, whereas
      // the admin workbench writes the capture switch to the parent window.
      try {
        const hostWin =
          window.parent && window.parent !== window
            ? window.parent
            : window.opener;
        if (
          hostWin?.sessionStorage?.getItem?.("xyzw:h5-debug-capturing") === "1"
        ) {
          return true;
        }
      } catch {
        // Cross-origin host cannot expose sessionStorage.
      }
      try {
        return window.sessionStorage?.getItem?.("xyzw:h5-debug-capturing") === "1";
      } catch {
        return false;
      }
    };
    const isTapActive = () => Boolean(listener) || shouldBufferEarly();
    const stripQuery = (raw: string) => {
      try {
        const parsed = new URL(raw, location.href);
        return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
      } catch {
        return raw.split("?")[0] ?? "";
      }
    };
    const deliver = (entry: TapEntry) => {
      const fn = listener;
      if (fn) {
        try {
          fn(entry);
        } catch {
          // Never disturb game WebSocket traffic.
        }
        return;
      }
      if (shouldBufferEarly()) {
        if (earlyBuffer.length >= MAX_EARLY_BUFFER) earlyBuffer.shift();
        earlyBuffer.push(entry);
      }
    };
    const emit = (dir: "out" | "in", url: string, raw: unknown) => {
      if (!isTapActive()) return;
      const at = Date.now();
      const safeUrl = stripQuery(url);
      if (typeof raw === "string") {
        deliver({
          dir,
          at,
          url: safeUrl,
          bytes: textEncoder ? textEncoder.encode(raw) : new Uint8Array(0),
          text: raw,
        });
        return;
      }
      if (
        raw instanceof ArrayBuffer ||
        Object.prototype.toString.call(raw) === "[object ArrayBuffer]"
      ) {
        deliver({
          dir,
          at,
          url: safeUrl,
          bytes: new Uint8Array(raw as ArrayBuffer).slice(),
        });
        return;
      }
      if (ArrayBuffer.isView(raw)) {
        deliver({
          dir,
          at,
          url: safeUrl,
          bytes: new Uint8Array(
            raw.buffer,
            raw.byteOffset,
            raw.byteLength,
          ).slice(),
        });
        return;
      }
      if (typeof Blob !== "undefined" && raw instanceof Blob) {
        void raw
          .arrayBuffer()
          .then((buf) => {
            if (!isTapActive()) return;
            deliver({ dir, at, url: safeUrl, bytes: new Uint8Array(buf) });
          })
          .catch(() => {});
      }
    };
    const NativeWS = win.WebSocket;
    const origSend = NativeWS.prototype.send;
    NativeWS.prototype.send = function (
      this: WebSocket,
      data: Parameters<WebSocket["send"]>[0],
    ) {
      if (isTapActive()) emit("out", this.url || "", data);
      return origSend.call(this, data);
    };
    const PatchedWS = function (
      this: WebSocket,
      url: string | URL,
      protocols?: string | string[],
    ) {
      const ws =
        protocols !== undefined
          ? new NativeWS(url, protocols)
          : new NativeWS(url);
      const fallbackUrl = String(url);
      ws.addEventListener("message", (ev: MessageEvent) => {
        if (isTapActive()) emit("in", ws.url || fallbackUrl, ev.data);
      });
      return ws;
    } as unknown as typeof WebSocket;
    PatchedWS.prototype = NativeWS.prototype;
    Object.defineProperties(PatchedWS, {
      CONNECTING: { value: NativeWS.CONNECTING, enumerable: true },
      OPEN: { value: NativeWS.OPEN, enumerable: true },
      CLOSING: { value: NativeWS.CLOSING, enumerable: true },
      CLOSED: { value: NativeWS.CLOSED, enumerable: true },
    });
    win.WebSocket = PatchedWS;
    win.__xyzwCmdTap = {
      setListener(fn) {
        listener = typeof fn === "function" ? fn : null;
        if (listener && earlyBuffer.length > 0) {
          const pending = earlyBuffer.splice(0);
          for (const item of pending) {
            try {
              listener(item);
            } catch {
              // Ignore listener errors.
            }
          }
        }
      },
    };
  };
  installWsCommandTap();
  let settled = false;
  let bootStarted = false;
  function notify(code?: Failure) {
    const message: H5FrameEvent = {
      channel: "multi-game",
      version: 1,
      scope: "",
      ...(code ? { type: "fatal", code } : { type: "ready" }),
    };
    const host = window.parent !== window ? window.parent : window.opener;
    host?.postMessage(message, location.origin);
  }
  const sceneEvent = client.cc?.Director?.EVENT_AFTER_SCENE_LAUNCH;
  const onScene = () => {
    if (!settled && bootStarted && client.cc?.director?.getScene?.()) {
      settled = true;
      clearInterval(watch);
      clearTimeout(timeout);
      if (sceneEvent) client.cc?.director?.off?.(sceneEvent, onScene);
      notify();
    }
  };
  // A real scene event avoids waiting up to 300 ms after the first scene.
  // Keep the existing poll for older runtimes without Director events.
  const watch = window.setInterval(onScene, 300);
  const timeout = window.setTimeout(
    () =>
      problem("游戏场景加载超时，请检查平台服务和资源。", "startup-timeout"),
    45000,
  );
  client.__xyzwH5Abort?.signal.addEventListener(
    "abort",
    () => {
      settled = true;
      clearInterval(watch);
      clearTimeout(timeout);
      if (sceneEvent) client.cc?.director?.off?.(sceneEvent, onScene);
    },
    { once: true },
  );
  function problem(message: string, code: Failure = "load-failed") {
    if (settled) return;
    settled = true;
    clearInterval(watch);
    clearTimeout(timeout);
    client.__xyzwH5Abort?.abort();
    output.textContent = message;
    output.hidden = false;
    notify(code);
  }
  window.addEventListener("error", (event) => {
    if (event.message?.includes("onAddictionQuit"))
      problem(
        "当前客户端缺少游戏平台 SDK 的 onAddictionQuit 接口，无法继续登录。",
        "sdk-unavailable",
      );
  });
  function installSharedAssetHook() {
    if (
      typeof client.ensureBundleVers !== "function" ||
      typeof client.installRemoteAssetLoader !== "function"
    )
      return;
    let sharedIndex: GameAssetIndex | null = null;
    // Both full and delta releases are canonicalized by the publisher:
    // bundles by name, files by path. Keep those sorted arrays and resolve
    // just the requested image instead of rebuilding every URL on each boot.
    function lookup<T, K extends keyof T>(rows: T[], key: K, target: string) {
      let lo = 0, hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const row = rows[mid];
        const value = row?.[key];
        if (typeof value !== "string") return;
        if (value === target) return row;
        if (value < target) lo = mid + 1;
        else hi = mid;
      }
    }
    const validObject = (file: { sha256: string; bytes: number }) =>
      typeof file?.sha256 === "string" && /^[0-9a-f]{64}$/.test(file.sha256) &&
      Number.isSafeInteger(file.bytes) && file.bytes > 0 && file.bytes <= 16 * 1024 * 1024;
    const objectUrl = (file: { sha256: string; format: string }) =>
      "/game-assets/objects/" + file.sha256.slice(0, 2) + "/" + file.sha256 + "." + file.format;
    function imageEntry(index: GameAssetIndex, parsed: ParsedPublicImageAsset) {
      const bundle = lookup(index.bundles, "name", parsed.bundleName);
      if (!bundle || bundle.version !== parsed.bundleVersion ||
          !Array.isArray(bundle.files) || bundle.files.length > 20_000) return;
      const file = lookup(bundle.files, "path", parsed.relativePath);
      if (!file || !validObject(file) ||
          (file.format !== "png" && file.format !== "webp" && file.format !== "jpeg")) return;
      const variant = Array.isArray(file.variants) && file.variants.length <= 2
        ? file.variants.find((v) => v?.format === "ktx2" && validObject(v))
        : undefined;
      return {
        format: file.format, bytes: file.bytes, sha256: file.sha256, url: objectUrl(file),
        ktx2: variant && { sha256: variant.sha256, bytes: variant.bytes, url: objectUrl(variant) },
      };
    }
    let hits = 0;
    let ktx2Hits = 0;
    let fallbacks = 0;
    let statusTimer: number | undefined;
    let basisWorker: Worker | null = null;
    let ktx2Disabled = false;
    let ktx2ReqSeq = 0;
    const ktx2Pending = new Map<
      number,
      {
        resolve: (res: { width: number; height: number; data: ArrayBuffer }) => void;
        reject: () => void;
        timer: number;
      }
    >();
    const postAssetStatus = () => {
      if (client.__xyzwH5Abort?.signal.aborted) return;
      try {
        const host = window.parent !== window ? window.parent : window.opener;
        host?.postMessage(
          {
            type: "xyfb-h5-assets-status",
            releaseId: sharedIndex?.releaseId ?? null,
            hits,
            ktx2Hits,
            fallbacks,
          },
          location.origin,
        );
      } catch {
        // Status reporting is best-effort.
      }
    };
    const scheduleAssetStatus = () => {
      if (statusTimer !== undefined || client.__xyzwH5Abort?.signal.aborted)
        return;
      statusTimer = window.setTimeout(() => {
        statusTimer = undefined;
        postAssetStatus();
      }, 400);
    };
    const stopBasisWorker = () => {
      if (basisWorker) {
        try {
          basisWorker.terminate();
        } catch {
          // Ignore worker teardown error.
        }
        basisWorker = null;
      }
      for (const item of ktx2Pending.values()) {
        clearTimeout(item.timer);
        item.reject();
      }
      ktx2Pending.clear();
    };
    client.__xyzwH5Abort?.signal.addEventListener(
      "abort",
      () => {
        if (statusTimer !== undefined) {
          clearTimeout(statusTimer);
          statusTimer = undefined;
        }
        stopBasisWorker();
      },
      { once: true },
    );
    const detectKtx2Cap = (): {
      basisFormat: number;
      cocosPixelFormat: number;
    } | null => {
      if (
        typeof Worker !== "function" ||
        typeof WebAssembly !== "object"
      )
        return null;
      const hasExt = (name: string) => {
        try {
          const dev = client.cc?.renderer?.device;
          if (dev && typeof dev.ext === "function") {
            return Boolean(dev.ext(name));
          }
        } catch {
          // Probe via offscreen WebGL 1 canvas fallback below.
        }
        try {
          const canvas = document.createElement?.("canvas") as
            | HTMLCanvasElement
            | undefined;
          // Cocos Creator 2.4.x always uses WebGL 1; never probe WebGL 2.
          const gl = (canvas?.getContext?.("webgl") ??
            canvas?.getContext?.(
              "experimental-webgl",
            )) as WebGLRenderingContext | null | undefined;
          return Boolean(
            gl &&
              (gl.getExtension(name) ||
                gl.getExtension("WEBKIT_" + name) ||
                gl.getExtension("MOZ_" + name)),
          );
        } catch {
          return false;
        }
      };
      // Cocos2d 2.4.x natively uploads DXT5 (3) and ETC2 (29) via compressedTexImage2D.
      if (hasExt("WEBGL_compressed_texture_s3tc")) {
        return { basisFormat: 3, cocosPixelFormat: 3 };
      }
      if (hasExt("WEBGL_compressed_texture_etc")) {
        return { basisFormat: 1, cocosPixelFormat: 29 };
      }
      return null;
    };
    const decodeKtx2InWorker = (
      buffer: ArrayBuffer,
      basisFormat: number,
    ): Promise<{ width: number; height: number; data: ArrayBuffer }> => {
      if (ktx2Disabled || client.__xyzwH5Abort?.signal.aborted) {
        return Promise.reject(new Error("ktx2-disabled"));
      }
      if (!basisWorker) {
        try {
          basisWorker = new Worker("/game/basis-worker.js");
          basisWorker.onmessage = (event: MessageEvent) => {
            const msg = event.data as {
              id?: number;
              ok?: boolean;
              width?: number;
              height?: number;
              data?: ArrayBuffer;
            };
            const item =
              typeof msg?.id === "number" ? ktx2Pending.get(msg.id) : undefined;
            if (!item) return;
            ktx2Pending.delete(msg.id!);
            clearTimeout(item.timer);
            if (
              msg.ok &&
              typeof msg.width === "number" &&
              typeof msg.height === "number" &&
              msg.data &&
              Object.prototype.toString.call(msg.data) ===
                "[object ArrayBuffer]"
            ) {
              item.resolve({
                width: msg.width,
                height: msg.height,
                data: msg.data,
              });
            } else {
              item.reject();
            }
          };
          basisWorker.onerror = () => {
            ktx2Disabled = true;
            stopBasisWorker();
          };
        } catch {
          ktx2Disabled = true;
          return Promise.reject(new Error("worker-init-failed"));
        }
      }
      const id = ++ktx2ReqSeq;
      return new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
          ktx2Pending.delete(id);
          reject(new Error("ktx2-decode-timeout"));
        }, 6000);
        ktx2Pending.set(id, {
          resolve,
          reject: () => reject(new Error("ktx2-decode-failed")),
          timer,
        });
        try {
          basisWorker!.postMessage(
            { id, buffer, targetFormat: basisFormat },
            [buffer],
          );
        } catch {
          clearTimeout(timer);
          ktx2Pending.delete(id);
          ktx2Disabled = true;
          stopBasisWorker();
          reject(new Error("worker-post-failed"));
        }
      });
    };
    const origEnsure = client.ensureBundleVers.bind(client);
    const origInstall = client.installRemoteAssetLoader.bind(client);
    async function loadSharedIndex() {
      const platform =
        typeof client.PLATFORM === "string" && client.PLATFORM
          ? client.PLATFORM
          : sharedDefaults.platform;
      const build =
        typeof client.GAME_VERSION === "string" && client.GAME_VERSION
          ? client.GAME_VERSION
          : sharedDefaults.build;
      const manifestVersion = sharedDefaults.manifestVersion;
      try {
        const query = new URLSearchParams({ platform, build, manifestVersion, revalidate: "1" });
        const signals = [AbortSignal.timeout(sharedDefaults.indexTimeoutMs)];
        if (client.__xyzwH5Abort) signals.push(client.__xyzwH5Abort.signal);
        const res = await fetch(
          "/api/v1/game-assets/index?" + query.toString(),
          {
            method: "GET",
            priority: "low",
            credentials: "omit",
            cache: "no-cache",
            redirect: "error",
            signal: AbortSignal.any(signals),
          },
        );
        if (!res.ok) return;
        const body = (await res.json()) as { ok?: boolean; data?: GameAssetIndex } | null;
        const data = body?.ok === true ? body.data : undefined;
        if (
          !data ||
          data.schemaVersion !== 1 ||
          data.platform !== platform ||
          data.build !== build ||
          data.manifestVersion !== manifestVersion ||
          typeof data.releaseId !== "string" ||
          !Array.isArray(data.bundles) || data.bundles.length > 4096 ||
          client.__xyzwH5Abort?.signal.aborted
        ) return;
        sharedIndex = data;
        postAssetStatus();
      } catch {
        sharedIndex = null;
      }
    }
    let requested = false;
    client.ensureBundleVers = async () => {
      await origEnsure();
      const signal = client.__xyzwH5Abort?.signal;
      if (requested || signal?.aborted) return;
      requested = true;
      // Low priority alone cannot prevent a large index from blocking the
      // tiny internal bundle on a shared connection. Let Cocos draw first.
      const event = client.cc?.Director?.EVENT_AFTER_DRAW;
      const director = client.cc?.director;
      const begin = () => {
        if (!signal?.aborted) void loadSharedIndex();
      };
      if (event && director?.once) {
        director.once(event, begin);
        signal?.addEventListener("abort", () => director.off?.(event, begin), { once: true });
      } else {
        begin();
      }
    };
    client.installRemoteAssetLoader = () => {
      origInstall();
      const downloader = client.cc?.assetManager?.downloader;
      if (!downloader || typeof downloader.download !== "function")
        return;
      const origDownload = downloader.download.bind(downloader);
      const imageExts = new Set([".png", ".webp", ".jpg", ".jpeg"]);
      let resolvedKtx2Cap:
        | { basisFormat: number; cocosPixelFormat: number }
        | null
        | undefined;
      const getKtx2Cap = () => {
        // Defer caching until Cocos initializes its real WebGL 1 device so we
        // verify extension availability against the actual game context.
        if (client.cc?.renderer?.device) {
          if (resolvedKtx2Cap === undefined) resolvedKtx2Cap = detectKtx2Cap();
          return resolvedKtx2Cap;
        }
        return detectKtx2Cap();
      };
      const texProto = client.cc?.Texture2D?.prototype;
      if (texProto && typeof texProto.initWithData === "function") {
        const desc = Object.getOwnPropertyDescriptor(texProto, "_nativeAsset");
        if (desc?.set && !(desc.set as { __xyzwKtx2?: boolean }).__xyzwKtx2) {
          const origSet = desc.set;
          const wrappedSet = function (
            this: { _format?: number; _genMipmaps?: boolean },
            value: { _compressed?: boolean; _xyzwPixelFormat?: number },
          ) {
            if (
              value &&
              value._compressed &&
              typeof value._xyzwPixelFormat === "number"
            ) {
              this._format = value._xyzwPixelFormat;
              // Single-level KTX2 cannot call gl.generateMipmap(); leaving
              // _genMipmaps=true on POT textures leaves mipmaps incomplete -> black quad.
              this._genMipmaps = false;
            }
            return origSet.call(this, value);
          };
          (wrappedSet as { __xyzwKtx2?: boolean }).__xyzwKtx2 = true;
          Object.defineProperty(texProto, "_nativeAsset", {
            ...desc,
            set: wrappedSet,
          });
        }
      }
      const fetchVerifiedBytes = async (
        targetUrl: string,
        expectedBytes: number,
        expectedSha: string,
        pageAbort?: AbortSignal,
      ): Promise<ArrayBuffer | null> => {
        const signals = [AbortSignal.timeout(sharedDefaults.objectTimeoutMs)];
        if (pageAbort) signals.push(pageAbort);
        const res = await fetch(targetUrl, {
          method: "GET",
          credentials: "same-origin",
          redirect: "error",
          signal: AbortSignal.any(signals),
        });
        if (pageAbort?.aborted || !res.ok) return null;
        const buf = await res.arrayBuffer();
        if (pageAbort?.aborted || buf.byteLength !== expectedBytes) return null;
        const digest = new Uint8Array(
          await crypto.subtle.digest("SHA-256", buf),
        );
        if (pageAbort?.aborted) return null;
        let hex = "";
        for (let i = 0; i < digest.length; i += 1)
          hex += digest[i]!.toString(16).padStart(2, "0");
        return hex === expectedSha ? buf : null;
      };
      downloader.download = (id, url, ext, options, onComplete) => {
        const lowerExt = typeof ext === "string" ? ext.toLowerCase() : "";
        const activeIndex = sharedIndex;
        if (!activeIndex || !imageExts.has(lowerExt))
          return origDownload(id, url, ext, options, onComplete);
        const bundleVers =
          downloader.bundleVers ?? client._CCSettings?.bundleVers;
        const parsed = parsePublicImage(url, bundleVers);
        if (!parsed) return origDownload(id, url, ext, options, onComplete);
        const entry = imageEntry(activeIndex, parsed);
        if (!entry || !globalThis.crypto?.subtle)
          return origDownload(id, url, ext, options, onComplete);
        const pageAbort = client.__xyzwH5Abort?.signal;
        if (pageAbort?.aborted) return;
        let done = false;
        const fallbackOnce = () => {
          if (done || pageAbort?.aborted) return;
          done = true;
          fallbacks += 1;
          scheduleAssetStatus();
          origDownload(id, url, ext, options, onComplete);
        };
        void (async () => {
          let blobUrl: string | null = null;
          const onPageAbort = () => {
            done = true;
            if (blobUrl) {
              URL.revokeObjectURL(blobUrl);
              blobUrl = null;
            }
          };
          pageAbort?.addEventListener("abort", onPageAbort, { once: true });
          try {
            // Tier 1: KTX2 variant via same-origin Basis Worker when GPU supports S3TC/ETC2.
            // compressedTexImage2D ignores UNPACK_PREMULTIPLY_ALPHA_WEBGL and UNPACK_FLIP_Y_WEBGL,
            // so skip KTX2 for premultiplied/flipped textures (e.g. Spine atlases) and use Tier 2.
            const needsUnpackTransform = Boolean(
              options && (options.__premultiplyAlpha__ || options.__flipY__),
            );
            const ktx2Cap = needsUnpackTransform ? null : getKtx2Cap();
            if (entry.ktx2 && ktx2Cap && !ktx2Disabled) {
              try {
                const ktxBuf = await fetchVerifiedBytes(
                  entry.ktx2.url,
                  entry.ktx2.bytes,
                  entry.ktx2.sha256,
                  pageAbort,
                );
                if (done || pageAbort?.aborted) return;
                if (ktxBuf) {
                  const decoded = await decodeKtx2InWorker(
                    ktxBuf,
                    ktx2Cap.basisFormat,
                  );
                  if (done || pageAbort?.aborted) return;
                  // WebGL 1 compressedTexImage2D (DXT5 strictly, and ETC2 on mobile ANGLE/Metal)
                  // requires 4x4 block-aligned dimensions and exact 16-byte/block payload size;
                  // non-aligned sprites fall through cleanly to Tier 2 verified PNG/WebP/JPEG.
                  const expectedCompressedBytes =
                    decoded.width > 0 &&
                    decoded.height > 0 &&
                    (decoded.width & 3) === 0 &&
                    (decoded.height & 3) === 0
                      ? (decoded.width >> 2) * (decoded.height >> 2) * 16
                      : 0;
                  if (
                    expectedCompressedBytes > 0 &&
                    decoded.data.byteLength === expectedCompressedBytes
                  ) {
                    pageAbort?.removeEventListener("abort", onPageAbort);
                    done = true;
                    hits += 1;
                    ktx2Hits += 1;
                    scheduleAssetStatus();
                    onComplete?.(null, {
                      _data: new Uint8Array(decoded.data),
                      _compressed: true,
                      width: decoded.width,
                      height: decoded.height,
                      _xyzwPixelFormat: ktx2Cap.cocosPixelFormat,
                    });
                    return;
                  }
                }
              } catch {
                // Fall through to Tier 2 (verified same-release PNG/WebP/JPEG).
              }
            }
            if (done || pageAbort?.aborted) return;
            // Tier 2: Verified same-release PNG/WebP/JPEG shared object
            const buf = await fetchVerifiedBytes(
              entry.url,
              entry.bytes,
              entry.sha256,
              pageAbort,
            );
            if (done || pageAbort?.aborted) return;
            if (!buf) return fallbackOnce();
            const mimeType =
              entry.format === "jpeg"
                ? "image/jpeg"
                : entry.format === "webp"
                  ? "image/webp"
                  : "image/png";
            blobUrl = URL.createObjectURL(
              new Blob([buf], { type: mimeType }),
            );
            const img = new Image();
            img.onload = () => {
              pageAbort?.removeEventListener("abort", onPageAbort);
              if (blobUrl) {
                URL.revokeObjectURL(blobUrl);
                blobUrl = null;
              }
              if (done || pageAbort?.aborted) return;
              done = true;
              hits += 1;
              scheduleAssetStatus();
              onComplete?.(null, img);
            };
            img.onerror = () => {
              pageAbort?.removeEventListener("abort", onPageAbort);
              if (blobUrl) {
                URL.revokeObjectURL(blobUrl);
                blobUrl = null;
              }
              fallbackOnce();
            };
            img.src = blobUrl;
          } catch {
            pageAbort?.removeEventListener("abort", onPageAbort);
            if (blobUrl) {
              URL.revokeObjectURL(blobUrl);
              blobUrl = null;
            }
            fallbackOnce();
          }
        })();
      };
    };
  }
  async function start() {
    client.HtmlIsLoaded = true;
    if (!client.boot) return problem("未找到游戏启动程序。");
    installSharedAssetHook();
    try {
      bootStarted = true;
      if (sceneEvent) client.cc?.director?.once?.(sceneEvent, onScene);
      await client.boot();
    } catch {
      problem("游戏客户端启动失败，请检查资源和平台 SDK。");
    }
  }
  if (!client.__xyzwH5Ready)
    return problem("游戏启动组件加载失败。", "bridge-install-failed");
  void client.__xyzwH5Ready.then((ready) => {
    if (settled || !output.hidden) return;
    if (!ready)
      return problem("未能取得当前角色的 H5 登录授权。", "login-unavailable");
    void start();
  });
}

// Serialized into the game frame before the client starts. Keep this function self-contained.
export function installH5Gestures() {
  if (!window.parent || window.parent === window || window.origin === "null" ||
    typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  const host = window.parent;
  const canvas = () => document.getElementById("GameCanvas");
  let mode: "off" | "source" | "target" = "off";
  const pressed = new Map<number, H5CanvasGesture>();
  const source = new Map<number, H5CanvasGesture>();
  const phase = { pointerdown: "start", pointermove: "move", pointerup: "end", pointercancel: "cancel" } as const;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const send = (gesture: H5CanvasGesture) => host.postMessage({ type: "xyzw-h5-canvas-gesture", gesture }, location.origin);
  for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) {
    document.addEventListener(name, (e: PointerEvent) => {
      if (mode !== "source" || !e.isTrusted || e.pointerId < 0 || e.pointerId > 2147483647) return;
      const target = canvas();
      if (!target || (name === "pointerdown" ? e.target !== target || e.button !== 0 || source.size >= 10 : !source.has(e.pointerId))) return;
      const rect = target.getBoundingClientRect();
      if (!(rect.width && rect.height)) return;
      const gesture: H5CanvasGesture = { phase: phase[name], pointerId: e.pointerId,
        device: e.pointerType === "touch" || e.pointerType === "pen" ? e.pointerType : "mouse",
        x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
      if (name === "pointerup" || name === "pointercancel") source.delete(e.pointerId);
      else source.set(e.pointerId, gesture);
      send(gesture);
    }, { capture: true, passive: true });
  }
  function replay(g: H5CanvasGesture) {
    const target = canvas();
    if (!target || (g.phase === "start" ? pressed.has(g.pointerId) || pressed.size >= 10 : !pressed.has(g.pointerId))) return;
    const rect = target.getBoundingClientRect();
    const ended = g.phase === "end" || g.phase === "cancel";
    const xy = (point: H5CanvasGesture) => ({ clientX: rect.left + point.x * rect.width, clientY: rect.top + point.y * rect.height });
    const primary = !pressed.size || pressed.keys().next().value === g.pointerId;
    if (ended) pressed.delete(g.pointerId);
    else pressed.set(g.pointerId, g);
    const init = { ...xy(g), bubbles: true, cancelable: true, button: 0, buttons: ended ? 0 : 1, view: window };
    const name = { start: "pointerdown", move: "pointermove", end: "pointerup", cancel: "pointercancel" }[g.phase];
    if (typeof PointerEvent === "function") target.dispatchEvent(new PointerEvent(name, { ...init, pointerId: g.pointerId, pointerType: g.device, isPrimary: primary }));
    if (g.device === "touch" && typeof Touch === "function" && typeof TouchEvent === "function") {
      const touch = (p: H5CanvasGesture) => new Touch({ identifier: p.pointerId, target: target!, ...xy(p) });
      const touches = [...pressed.values()].filter(p => p.device === "touch").map(touch);
      const event = { start: "touchstart", move: "touchmove", end: "touchend", cancel: "touchcancel" }[g.phase];
      target.dispatchEvent(new TouchEvent(event, { ...init, touches, targetTouches: touches, changedTouches: [touch(g)] }));
    } else {
      const event = { start: "mousedown", move: "mousemove", end: "mouseup", cancel: "mouseup" }[g.phase];
      target.dispatchEvent(new MouseEvent(event, init));
    }
  }
  function cancel() {
    for (const g of source.values()) send({ ...g, phase: "cancel" });
    source.clear();
    for (const g of [...pressed.values()]) replay({ ...g, phase: "cancel" });
  }
  window.addEventListener("blur", cancel);
  window.addEventListener("pagehide", cancel);
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.origin !== location.origin || event.source !== host || !event.data || typeof event.data !== "object") return;
    const message = event.data as Record<string, unknown>;
    if (message.type === "xyzw-h5-sync-mode") {
      const next = message.mode;
      if (next !== "off" && next !== "source" && next !== "target") return;
      if (next !== mode) { cancel(); mode = next; }
      return;
    }
    if (mode !== "target" || message.type !== "xyzw-h5-replay-gesture" || !message.gesture || typeof message.gesture !== "object") return;
    const g = message.gesture as Partial<H5CanvasGesture>;
    if ((g.device !== "mouse" && g.device !== "touch" && g.device !== "pen") ||
      (g.phase !== "start" && g.phase !== "move" && g.phase !== "end" && g.phase !== "cancel") ||
      typeof g.pointerId !== "number" || !Number.isInteger(g.pointerId) || g.pointerId < 0 || g.pointerId > 2147483647 ||
      typeof g.x !== "number" || !Number.isFinite(g.x) || g.x < 0 || g.x > 1 ||
      typeof g.y !== "number" || !Number.isFinite(g.y) || g.y < 0 || g.y > 1) return;
    replay({ pointerId: g.pointerId, device: g.device, phase: g.phase, x: g.x, y: g.y });
  });
}

// Serialized as /game/basis-worker.js; decodes verified KTX2 buffers off the main thread.
function basisWorkerMain() {
  const scope = self as unknown as {
    importScripts: (...urls: string[]) => void;
    BASIS?: (opts?: Record<string, unknown>) => Promise<{
      initializeBasis: () => void;
      KTX2File: new (data: Uint8Array) => {
        isValid: () => boolean;
        getWidth: () => number;
        getHeight: () => number;
        startTranscoding: () => boolean;
        getImageTranscodedSizeInBytes: (
          level: number,
          layer: number,
          face: number,
          format: number,
        ) => number;
        transcodeImage: (
          dst: Uint8Array,
          level: number,
          layer: number,
          face: number,
          format: number,
          unused: number,
          channel0: number,
          channel1: number,
        ) => boolean;
        close: () => void;
        delete: () => void;
      };
    }>;
    postMessage: (msg: unknown, transfer?: Transferable[]) => void;
    onmessage: ((event: MessageEvent) => void) | null;
  };
  type BasisMod = Awaited<ReturnType<NonNullable<typeof scope.BASIS>>>;
  let readyPromise: Promise<BasisMod> | null = null;
  function ensureBasis(): Promise<BasisMod> {
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      scope.importScripts("/game/basis/basis_transcoder.js");
      if (typeof scope.BASIS !== "function") {
        throw new Error("BASIS loader unavailable");
      }
      const mod = await scope.BASIS({
        locateFile: () => "/game/basis/basis_transcoder.wasm",
      });
      mod.initializeBasis();
      return mod;
    })();
    return readyPromise;
  }
  scope.onmessage = async (event: MessageEvent) => {
    const req = event.data as {
      id?: number;
      buffer?: ArrayBuffer;
      targetFormat?: number;
    };
    const id = req?.id;
    if (
      typeof id !== "number" ||
      !req.buffer ||
      Object.prototype.toString.call(req.buffer) !== "[object ArrayBuffer]" ||
      typeof req.targetFormat !== "number"
    ) {
      return;
    }
    let ktx: InstanceType<BasisMod["KTX2File"]> | null = null;
    try {
      const mod = await ensureBasis();
      ktx = new mod.KTX2File(new Uint8Array(req.buffer));
      if (!ktx.isValid()) throw new Error("invalid ktx2");
      const width = ktx.getWidth();
      const height = ktx.getHeight();
      if (!width || !height || !ktx.startTranscoding()) {
        throw new Error("transcode init failed");
      }
      const size = ktx.getImageTranscodedSizeInBytes(0, 0, 0, req.targetFormat);
      if (!size || size <= 0) throw new Error("invalid transcoded size");
      const dst = new Uint8Array(size);
      if (!ktx.transcodeImage(dst, 0, 0, 0, req.targetFormat, 0, -1, -1)) {
        throw new Error("transcode failed");
      }
      scope.postMessage(
        { id, ok: true, width, height, data: dst.buffer },
        [dst.buffer],
      );
    } catch {
      scope.postMessage({ id, ok: false });
    } finally {
      try {
        ktx?.close();
        ktx?.delete();
      } catch {
        // Ignore cleanup errors.
      }
    }
  };
}
