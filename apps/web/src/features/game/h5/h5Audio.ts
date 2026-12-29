export interface H5AudioControl {
  readonly muted: boolean;
  setMuted(value: boolean): void;
}

type Clip = {
  _element?: HTMLAudioElement | {
    _gainObj?: GainNode;
    _context?: AudioContext;
  };
};

// Serialized into the dedicated game frame. Route the Cocos output through
// one master gain per context, leaving every clip's intended volume alone.
export function installH5Audio(win: Window, signal: AbortSignal) {
  const client = win as Window & {
    __xyzwAudio?: H5AudioControl;
    __MONSTER_H5_TOOLBAR_SETTINGS__?: { audio: boolean };
    cc?: {
      _Audio?: { prototype: { _createElement(this: Clip): void } };
      audioEngine?: { _id2audio?: Record<string, Clip> };
    };
  };
  const proto = client.cc?._Audio?.prototype;
  if (signal.aborted || client.__xyzwAudio || !proto?._createElement) return;
  const create = proto._createElement;
  const outputs = new Map<AudioContext, GainNode>();
  const media = new Set<WeakRef<HTMLAudioElement>>();
  let muted = true;
  function route(clip: Clip) {
    const element = clip._element;
    if (!element) return;
    if ("muted" in element) {
      element.muted = muted;
      for (const ref of media) {
        const current = ref.deref();
        if (current === element) return;
        if (!current) media.delete(ref);
      }
      media.add(new WeakRef(element));
      return;
    }
    const { _context: context, _gainObj: source } = element;
    if (!context || !source) return;
    let output = outputs.get(context);
    if (!output) {
      output = context.createGain();
      output.gain.value = muted ? 0 : 1;
      output.connect(context.destination);
      outputs.set(context, output);
    }
    source.disconnect();
    source.connect(output);
  }
  proto._createElement = function (this: Clip) {
    create.call(this);
    route(this);
  };
  for (const clip of Object.values(client.cc?.audioEngine?._id2audio ?? {})) route(clip);
  client.__xyzwAudio = {
    get muted() { return muted; },
    setMuted(value) {
      muted = value;
      if (client.__MONSTER_H5_TOOLBAR_SETTINGS__)
        client.__MONSTER_H5_TOOLBAR_SETTINGS__.audio = !muted;
      for (const [context, output] of outputs) {
        output.gain.value = muted ? 0 : 1;
        if (!muted && context.state === "suspended") void context.resume().catch(() => {});
      }
      for (const ref of media) {
        const element = ref.deref();
        if (element) element.muted = muted;
        else media.delete(ref);
      }
    },
  };
  signal.addEventListener("abort", () => {
    proto._createElement = create;
    for (const output of outputs.values()) output.disconnect();
    outputs.clear();
    for (const ref of media) {
      const element = ref.deref();
      if (element) element.muted = true;
    }
    media.clear();
    delete client.__xyzwAudio;
  }, { once: true });
}
