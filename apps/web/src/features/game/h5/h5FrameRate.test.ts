import test from "node:test";
import assert from "node:assert/strict";
import {
  applyH5FrameRateToWindow,
  initializeH5FrameRate,
  loadSavedH5Fps,
  readH5FrameRateFromWindow,
  saveH5Fps,
  type H5FrameWindow,
} from "./h5FrameRate";

function createMockH5Window() {
  let nextRafId = 100;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const clearedTimeouts: number[] = [];
  const cancelled: number[] = [];
  let mainLoopCalls = 0;

  const game = {
    _prepared: true,
    _paused: false,
    _intervalId: 7, // simulate prior Cocos timer/rAF ID
    _frameTime: 1000 / 30,
    config: { frameRate: 30 },
    setFrameRate(fps: number) {
      this.config.frameRate = fps;
    },
    getFrameRate() {
      return this.config.frameRate;
    },
    _setAnimFrame() {},
    _runMainLoop() {},
  };

  const director = {
    _maxParticleDeltaTime: 0,
    mainLoop() {
      mainLoopCalls += 1;
    },
  };

  const win = {
    cc: { game, director },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = ++nextRafId;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    cancelAnimFrame(id: number) {
      cancelled.push(id);
      rafQueue.delete(id);
    },
    clearTimeout(id: number) {
      clearedTimeouts.push(id);
    },
  } as unknown as H5FrameWindow;

  function stepFrames(count: number, intervalMs: number, startMs = 1000) {
    mainLoopCalls = 0;
    for (let i = 0; i < count; i += 1) {
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      const now = startMs + i * intervalMs;
      for (const [, cb] of pending) {
        cb(now);
      }
    }
    return mainLoopCalls;
  }

  return { win, game, director, clearedTimeouts, cancelled, stepFrames, rafQueue };
}

test("h5FrameRate persists and validates saved FPS preference", () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  assert.equal(loadSavedH5Fps(storage), null);
  saveH5Fps(60, storage);
  assert.equal(loadSavedH5Fps(storage), 60);
  saveH5Fps(120, storage);
  assert.equal(loadSavedH5Fps(storage), 120);
  map.set("xyzw.h5.targetFps", "999");
  assert.equal(loadSavedH5Fps(storage), null);
});

test("applyH5FrameRateToWindow enforces exact 15/30/60/120 FPS via pure rAF on 120Hz displays and blocks game resets", () => {
  const { win, game, clearedTimeouts, cancelled, stepFrames } = createMockH5Window();

  assert.equal(applyH5FrameRateToWindow(win, 120), true);
  assert.deepEqual(cancelled, [7]);
  assert.deepEqual(clearedTimeouts, []);
  assert.equal(readH5FrameRateFromWindow(win), 120);

  // 120Hz display (8.333ms/frame) over 120 ticks (~1s): 120 FPS runs every tick
  assert.equal(stepFrames(120, 1000 / 120, 1000), 120);

  // Internal game HighFPSStartTask / AFK reset to 30 must be ignored while locked
  game.setFrameRate(30);
  assert.equal(game.getFrameRate?.(), 120);
  assert.equal(game.config.frameRate, 120);
  assert.equal(stepFrames(120, 1000 / 120, 3000), 120);

  // Switch to 60 FPS on 120Hz display -> ~60 mainLoop calls per 120 ticks
  assert.equal(applyH5FrameRateToWindow(win, 60), true);
  assert.equal(stepFrames(120, 1000 / 120, 5000), 60);

  // Switch to 30 FPS on 120Hz display -> ~30 mainLoop calls per 120 ticks
  assert.equal(applyH5FrameRateToWindow(win, 30), true);
  assert.equal(stepFrames(120, 1000 / 120, 7000), 30);

  // Switch to 15 FPS on 60Hz display (16.667ms/frame) over 60 ticks -> ~15 calls
  assert.equal(applyH5FrameRateToWindow(win, 15), true);
  assert.equal(stepFrames(60, 1000 / 60, 9000), 15);
});

test("120 FPS is capped on faster displays and cannot outrun the refresh rate", () => {
  for (const hz of [60, 90, 120, 144, 165, 240]) {
    const { win, stepFrames, rafQueue } = createMockH5Window();
    applyH5FrameRateToWindow(win, 120);
    assert.equal(stepFrames(hz * 10, 1000 / hz, 0), Math.min(hz, 120) * 10);
    assert.equal(rafQueue.size, 1);
  }
});

test("a stall drops obsolete deadlines and repeated setup preserves a user's choice", () => {
  const { win, game, stepFrames, rafQueue } = createMockH5Window();
  initializeH5FrameRate(win);
  assert.equal(game.getFrameRate(), 60);
  assert.equal(stepFrames(120, 1000 / 120, 0), 60);
  applyH5FrameRateToWindow(win, 30);
  initializeH5FrameRate(win);
  assert.equal(game.getFrameRate(), 30);
  assert.equal(stepFrames(1, 0, 1000), 1);
  assert.equal(stepFrames(2, 1000 / 60, 1380), 1);
  game._paused = true;
  assert.equal(stepFrames(5, 1000 / 60, 1500), 0);
  assert.equal(rafQueue.size, 0);
  game._runMainLoop();
  assert.equal(stepFrames(60, 1000 / 60, 2000), 30);
  assert.equal(rafQueue.size, 1);
});

test("60 FPS stays on cadence from the first draw across high-refresh displays and jitter", () => {
  for (const hz of [60, 75, 90, 120, 144, 165, 240]) {
    const { win, game, director, rafQueue } = createMockH5Window();
    game._prepared = false;
    game._intervalId = 0;
    const abort = win.__xyzwH5Abort = new AbortController();
    const stamps: number[] = [];
    director.mainLoop = (now?: number) => { stamps.push(now!); };
    initializeH5FrameRate(win);
    assert.equal(rafQueue.size, 0);
    game._prepared = true;
    game._setAnimFrame();
    game._runMainLoop();
    const stale = [...rafQueue.values()][0]!;
    game._runMainLoop();
    stale(0);
    for (let i = 0; i < hz * 20; i++) {
      const entries = [...rafQueue.values()];
      assert.equal(entries.length, 1);
      rafQueue.clear();
      entries[0]!(i * 1000 / hz + Math.sin(i * 0.47) * 0.65);
    }
    assert.equal(stamps.length, 1200, String(hz));
    assert.ok(stamps.every((now, i) =>
      Math.abs(now - i * 1000 / 60) <= 1000 / hz * 0.7 + 1), String(hz));
    const staleAfterClose = [...rafQueue.values()][0]!;
    abort.abort();
    staleAfterClose(21_000);
    assert.equal(rafQueue.size, 0);
    assert.equal(stamps.length, 1200);
  }
});
