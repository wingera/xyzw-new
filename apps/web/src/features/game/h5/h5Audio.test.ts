import test from "node:test";
import assert from "node:assert/strict";
import { installH5Audio } from "./h5Audio";
import type { H5FrameWindow } from "./h5FrameRate";

test("each launch mutes current and future Cocos channels without changing game volume or playback", () => {
  let resumes = 0;
  const master = { gain: { value: 1 }, connect() {}, disconnect() {} };
  const context = {
    destination: {}, createGain: () => master, state: "suspended",
    async resume() { resumes++; },
  };
  class Channel {
    output: unknown;
    _element = {
      _context: context, _gainObj: {
        gain: { value: 0.7 }, disconnect: () => { this.output = null; },
        connect: (target: unknown) => { this.output = target; },
      },
    };
    _createElement() { this.output = context.destination; }
  }
  const create = Channel.prototype._createElement;
  const playing = new Channel();
  const dom = { _element: { muted: false, volume: 0.3 } };
  const win = { cc: { _Audio: Channel, audioEngine: { _id2audio: { playing, dom } } } } as unknown as H5FrameWindow;
  const lifetime = new AbortController();
  installH5Audio(win, lifetime.signal);
  installH5Audio(win, lifetime.signal);
  assert.equal(playing.output, master);
  assert.equal(master.gain.value, 0);
  assert.equal(dom._element.muted, true);
  const effect = new Channel();
  effect._createElement();
  assert.equal(effect.output, master);
  playing._element._gainObj.gain.value = 0;
  win.__xyzwAudio!.setMuted(false);
  assert.equal(resumes, 1);
  assert.equal(dom._element.muted, false);
  assert.equal(dom._element.volume, 0.3);
  assert.equal(master.gain.value, 1);
  assert.equal(playing._element._gainObj.gain.value, 0);
  assert.equal(effect._element._gainObj.gain.value, 0.7);
  win.__xyzwAudio!.setMuted(true);
  assert.equal(master.gain.value, 0);
  lifetime.abort();
  assert.equal(Channel.prototype._createElement, create);
  assert.equal(win.__xyzwAudio, undefined);
});
