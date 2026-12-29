import type { H5Preferences } from "./h5Preferences";
import type { H5AudioControl } from "./h5Audio";

export const H5_FPS_OPTIONS = [15, 30, 60, 120] as const;
export type H5FpsOption = (typeof H5_FPS_OPTIONS)[number];

const H5_FPS_STORAGE_KEY = "xyzw.h5.targetFps";

export interface H5CocosGame {
  _prepared?: boolean;
  _paused?: boolean;
  _intervalId?: number;
  _frameTime?: number;
  config?: { frameRate?: number };
  setFrameRate: (fps: number) => void;
  getFrameRate?: () => number;
  _setAnimFrame?: () => void;
  _runMainLoop?: () => void;
}

export interface H5CocosDirector {
  _maxParticleDeltaTime?: number;
  mainLoop: (now?: number) => void;
}

export interface H5CocosAudioEngine {
  getMusicVolume: () => number;
  getEffectsVolume: () => number;
  setMusicVolume: (volume: number) => void;
  setEffectsVolume: (volume: number) => void;
}

export interface H5CocosNamespace {
  game?: H5CocosGame;
  director?: H5CocosDirector;
  audioEngine?: H5CocosAudioEngine;
}

export interface H5FrameWindow extends Window {
  cc?: H5CocosNamespace;
  requestAnimFrame?: (cb: FrameRequestCallback) => number;
  cancelAnimFrame?: (id: number) => void;
  __xyzwFpsCtrl?: H5FrameRateControllerState;
  __xyzwPreferences?: H5Preferences;
  __xyzwAudio?: H5AudioControl;
  __xyzwH5Abort?: AbortController;
}

interface H5FrameRateControllerState {
  targetFps: H5FpsOption;
  setTarget(fps: H5FpsOption): void;
}

export function isH5FpsOption(value: unknown): value is H5FpsOption {
  return (
    typeof value === "number" &&
    (H5_FPS_OPTIONS as readonly number[]).includes(value)
  );
}

export function loadSavedH5Fps(
  storage?: Pick<Storage, "getItem"> | null,
): H5FpsOption | null {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    const raw = store?.getItem(H5_FPS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return isH5FpsOption(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveH5Fps(
  fps: H5FpsOption,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    store?.setItem(H5_FPS_STORAGE_KEY, String(fps));
  } catch {
    // Ignore restricted/private storage errors.
  }
}

export function getSameOriginH5Window(
  frame?: HTMLIFrameElement | null,
): H5FrameWindow | undefined {
  try {
    const content = frame?.contentWindow as H5FrameWindow | null | undefined;
    if (
      content &&
      typeof window !== "undefined" &&
      content.location.origin === window.location.origin
    ) {
      return content;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// Also serialized into bridge.js so the selected cadence applies from the
// first Cocos draw, even with no toolbar or with a hidden mobile sheet.
export function installFrameRateController(
  win: H5FrameWindow,
  initialFps: H5FpsOption,
): H5FrameRateControllerState | null {
  if (win.__xyzwFpsCtrl) return win.__xyzwFpsCtrl;
  const game = win.cc?.game;
  const director = win.cc?.director;
  if (
    !game ||
    !director ||
    typeof director.mainLoop !== "function" ||
    typeof win.requestAnimationFrame !== "function" ||
    typeof win.cancelAnimationFrame !== "function"
  ) {
    return null;
  }

  const nativeRAF = win.requestAnimationFrame.bind(win);
  const nativeCAF = win.cancelAnimationFrame.bind(win);
  const signal = win.__xyzwH5Abort?.signal;
  if (signal?.aborted) return null;
  let deadline: number | undefined;
  let interval = 1000 / initialFps;
  let generation = 0;
  const state: H5FrameRateControllerState = {
    targetFps: initialFps,
    setTarget(fps) {
      if (signal?.aborted) return;
      if (state.targetFps !== fps) deadline = undefined;
      state.targetFps = fps;
      interval = 1000 / fps;
      if (game.config) game.config.frameRate = fps;
      game._frameTime = interval;
      director._maxParticleDeltaTime = interval / 500;
    },
  };

  // Timer IDs and rAF IDs have independent namespaces. Only cancel via
  // the scheduler selected by Cocos, never an unrelated timer with the same ID.
  const prevId = game._intervalId;
  if (prevId) {
    try {
      (win.cancelAnimFrame ?? nativeCAF).call(win, prevId);
    } catch {
      nativeCAF(prevId);
    }
    game._intervalId = 0;
  }

  win.requestAnimFrame = nativeRAF;
  win.cancelAnimFrame = nativeCAF;

  game._setAnimFrame = () => {
    state.setTarget(state.targetFps);
    win.requestAnimFrame = nativeRAF;
    win.cancelAnimFrame = nativeCAF;
  };

  game._runMainLoop = () => {
    if (!game._prepared || signal?.aborted) return;
    if (game._intervalId) nativeCAF(game._intervalId);
    const loop = ++generation;
    deadline = undefined;
    let lastTick: number | undefined;
    let refresh: number | undefined;
    game._paused = false;

    const tick = (now: number) => {
      if (loop !== generation || signal?.aborted) return;
      if (game._paused) {
        game._intervalId = 0;
        return;
      }
      game._intervalId = nativeRAF(tick);
      // Estimate the display period, ignoring stalls. Draw on the nearest
      // available refresh, without waiting a whole extra tick for timestamp
      // jitter. Keep phase across fractional ratios (e.g. 60 FPS on 144 Hz).
      const elapsed = lastTick === undefined ? 0 : now - lastTick;
      lastTick = now;
      if (elapsed > 0 && elapsed <= 25) {
        refresh = refresh === undefined ? elapsed : refresh + (elapsed - refresh) / 8;
      }
      const lead = Math.min((refresh ?? 0) * 0.45, interval * 0.32);
      if (deadline !== undefined && now < deadline - lead) return;
      deadline = deadline === undefined || now - deadline >= interval || elapsed > 1.5 * interval
        ? now + interval
        : deadline + interval;
      director.mainLoop(now);
    };

    game._intervalId = nativeRAF(tick);
  };

  signal?.addEventListener("abort", () => {
    generation++;
    if (game._intervalId) nativeCAF(game._intervalId);
    game._intervalId = 0;
  }, { once: true });
  // A deliberate selection writes ClientFPS. Temporary game/AFK requests
  // only refresh metadata and cannot silently replace the chosen cadence.
  game.setFrameRate = () => state.setTarget(state.targetFps);

  game.getFrameRate = () => state.targetFps;

  win.__xyzwFpsCtrl = state;
  state.setTarget(initialFps);
  if (game._prepared && !game._paused) {
    game._runMainLoop();
  }
  return state;
}

export function applyH5FrameRateToWindow(
  win: H5FrameWindow | undefined,
  fps: H5FpsOption,
): boolean {
  if (!win?.cc?.game) return false;
  const game = win.cc.game;
  const controller = installFrameRateController(win, fps);
  if (controller) {
    controller.setTarget(fps);
    if (game._prepared && !game._paused && !game._intervalId) {
      game._runMainLoop?.();
    }
    return true;
  }
  // Fallback when director/rAF is unavailable (e.g. non-standard runtime)
  game.setFrameRate(fps);
  return true;
}

export function readH5FrameRateFromWindow(
  win: H5FrameWindow | undefined,
): number | undefined {
  if (!win) return undefined;
  if (win.__xyzwFpsCtrl) return win.__xyzwFpsCtrl.targetFps;
  return win.cc?.game?.getFrameRate?.();
}

// Fallback for a runtime that loaded the director after the bridge ran.
// Legacy device-wide values never override another account's preferences.
export function initializeH5FrameRate(win: H5FrameWindow | undefined) {
  if (!win?.cc?.game || win.__xyzwFpsCtrl) return;
  const target = win.__xyzwPreferences?.fps ?? loadSavedH5Fps() ?? 60;
  applyH5FrameRateToWindow(win, target);
}
