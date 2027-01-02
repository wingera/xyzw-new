import type { H5AudioControl } from "./h5Audio";

export type H5FpsOption = 15 | 30 | 60 | 120;

export interface H5Preferences {
  readonly fps: H5FpsOption;
  readonly failed: boolean;
  chooseFps(fps: H5FpsOption): void;
  subscribe(listener: () => void): () => void;
  flush(): Promise<void> | undefined;
}

export interface H5FrameRateControllerState {
  targetFps: H5FpsOption;
  setTarget(fps: H5FpsOption): void;
}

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
