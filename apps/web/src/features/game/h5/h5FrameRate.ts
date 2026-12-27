export const H5_FPS_OPTIONS = [15, 30, 60, 120] as const;
export type H5FpsOption = (typeof H5_FPS_OPTIONS)[number];

const H5_FPS_STORAGE_KEY = "xyzw.h5.targetFps";
const FRAME_EPSILON_MS = 1.5;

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
}

interface H5FrameRateControllerState {
  targetFps: H5FpsOption;
  lastRenderMs: number | null;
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

function syncGameFrameMeta(
  game: H5CocosGame,
  director: H5CocosDirector | undefined,
  fps: H5FpsOption,
) {
  if (game.config) game.config.frameRate = fps;
  game._frameTime = 1000 / fps;
  if (director) director._maxParticleDeltaTime = (game._frameTime / 1000) * 2;
}

function installFrameRateController(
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
  const state: H5FrameRateControllerState = {
    targetFps: initialFps,
    lastRenderMs: null,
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
    syncGameFrameMeta(game, director, state.targetFps);
    win.requestAnimFrame = nativeRAF;
    win.cancelAnimFrame = nativeCAF;
  };

  game._runMainLoop = () => {
    if (!game._prepared) return;
    if (game._intervalId) {
      nativeCAF(game._intervalId);
      game._intervalId = 0;
    }
    state.lastRenderMs = null;
    game._paused = false;

    const tick = (now: number) => {
      if (game._paused) {
        game._intervalId = 0;
        return;
      }
      game._intervalId = nativeRAF(tick);
      const interval = 1000 / state.targetFps;
      const last = state.lastRenderMs;
      if (last !== null && now - last < interval - FRAME_EPSILON_MS) return;
      // Preserve sub-frame phase on non-divisible refresh rates (e.g. 144 Hz).
      // Drop missed deadlines after a stall instead of drawing catch-up bursts.
      state.lastRenderMs = last === null || now - last >= 2 * interval
        ? now
        : last + interval;
      director.mainLoop(now);
    };

    game._intervalId = nativeRAF(tick);
  };

  // Prevent internal game tasks (e.g. HighFPSStartTask / AFK idle handler)
  // from silently resetting the user's chosen FPS cap back to 30/60.
  game.setFrameRate = () => syncGameFrameMeta(game, director, state.targetFps);

  game.getFrameRate = () => state.targetFps;

  win.__xyzwFpsCtrl = state;
  syncGameFrameMeta(game, director, state.targetFps);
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
    if (controller.targetFps !== fps) controller.lastRenderMs = null;
    controller.targetFps = fps;
    syncGameFrameMeta(game, win.cc.director, fps);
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

// Apply a preference when the scene is ready, even if the toolbar is hidden.
// Leaving the storage empty keeps a deliberate per-device choice distinguishable.
export function initializeH5FrameRate(win: H5FrameWindow | undefined) {
  if (!win?.cc?.game || win.__xyzwFpsCtrl) return;
  const saved = loadSavedH5Fps();
  const current = readH5FrameRateFromWindow(win);
  const target = saved ?? (current === 30 ? 60 : current);
  if (isH5FpsOption(target)) applyH5FrameRateToWindow(win, target);
}
