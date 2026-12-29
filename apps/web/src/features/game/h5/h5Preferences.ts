import type { H5GamePreferences, H5PreferenceContext } from "@xyzw/contracts";
import type { H5FpsOption, H5FrameWindow } from "./h5FrameRate";

export interface H5Preferences {
  readonly fps: H5FpsOption;
  readonly failed: boolean;
  chooseFps(fps: H5FpsOption): void;
  subscribe(listener: () => void): () => void;
  flush(): Promise<void> | undefined;
}

// Serialized into bridge.js. This closure owns the runtime headers and only
// sees writes from this launch's temporary localStorage, never sessionStorage.
export function installH5Preferences(
  win: H5FrameWindow,
  context: H5PreferenceContext | undefined,
  allowed: Record<string, readonly string[]>,
  headers: Record<string, string>,
  signal: AbortSignal,
) {
  if (!context || typeof context.gameRoleId !== "string" || !context.gameRoleId ||
      context.gameRoleId.length > 128 || !context.values || signal.aborted) return;
  const pixelKey = "PREF#" + context.gameRoleId + "#PIXEL_LEVEL";
  const keys = new Map<string, keyof H5GamePreferences>();
  const settings = new Map<string, string>();
  const storage = win.localStorage;
  const gameFps = (fps: number) => fps <= 30 ? 30 : 60;
  for (const key of Object.keys(allowed) as (keyof H5GamePreferences)[]) {
    const actual = key === "PIXEL_LEVEL" ? pixelKey : key;
    keys.set(actual, key);
    const value = context.values[key];
    if (typeof value !== "string" || !allowed[key]?.includes(value)) continue;
    settings.set(key, value);
    if (key !== "ClientFPS") storage.setItem(actual, value);
  }
  const selected = () => Number(settings.get("ClientFPS") ?? 60) as H5FpsOption;
  // The native dialog only offers 30/60. The toolbar also supports 15/120.
  storage.setItem("ClientFPS", String(gameFps(selected())));
  let mirroring = false;
  let dirty = false;
  let failed = false;
  let pending: Promise<void> | undefined;
  let timer: number | undefined;
  let retryMs = 1000;
  let csrf: string | undefined;
  const listeners = new Set<() => void>();
  function notify() {
    win.__xyzwFpsCtrl?.setTarget(selected());
    for (const listener of listeners) listener();
  }
  function schedule(delay: number) {
    if (pending || timer !== undefined || signal.aborted) return;
    timer = win.setTimeout(() => { void flush(); }, delay);
  }
  function changed(fps = false) {
    dirty = true;
    if (fps) notify();
    schedule(120);
  }
  async function save() {
    const options: RequestInit = {
      credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    };
    if (!csrf) {
      const res = await win.fetch("/api/v1/auth/csrf", options);
      if (!res.ok) return false;
      const result = await res.json();
      const value = result?.data?.csrfToken;
      if (result?.ok !== true || typeof value !== "string" || value.length < 16 ||
          value.length > 128 || signal.aborted) return false;
      csrf = value;
    }
    if (signal.aborted) return false;
    const res = await win.fetch("/api/h5/sessions/preferences", {
      ...options,
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify(Object.fromEntries(settings)),
      keepalive: true,
    });
    if (res.status === 403) csrf = undefined;
    if (!res.ok) return false;
    const result = await res.json();
    return result?.success === true && result.data?.saved === true;
  }
  function flush(): Promise<void> | undefined {
    win.clearTimeout(timer);
    timer = undefined;
    if (pending || !dirty || signal.aborted) return pending;
    pending = (async () => {
      // Serialize snapshots. If a setting changes in flight the newest
      // snapshot is written last, including when closing the game quickly.
      while (dirty && !signal.aborted) {
        dirty = false;
        const ok = await save().catch(() => false);
        if (signal.aborted) return;
        if (failed !== !ok) {
          failed = !ok;
          notify();
        }
        if (!ok) {
          dirty = true;
          break;
        }
        retryMs = 1000;
      }
    })().finally(() => {
      pending = undefined;
      if (!dirty || signal.aborted) return;
      schedule(retryMs);
      retryMs = Math.min(30_000, retryMs * 2);
    });
    return pending;
  }
  win.__xyzwPreferences = {
    get fps() { return selected(); },
    get failed() { return failed; },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush,
    chooseFps(fps) {
      if (signal.aborted || !allowed.ClientFPS?.includes(String(fps))) return;
      mirroring = true;
      try {
        const native = gameFps(fps);
        storage.setItem("ClientFPS", String(native));
        // Cocos also caches reads in memory after the first settings dialog.
        const game = win as Window & {
          __require?: (name: string) => {
            LocalStorage?: { instance?: { setNumber(key: string, value: number): void } };
          };
        };
        game.__require?.("LocalStorage")?.LocalStorage?.instance?.setNumber("ClientFPS", native);
      } catch {
        // Some older game builds only have the storage API.
      } finally {
        mirroring = false;
      }
      if (settings.get("ClientFPS") === String(fps)) return;
      settings.set("ClientFPS", String(fps));
      changed(true);
    },
  };
  signal.addEventListener("abort", () => {
    win.clearTimeout(timer);
    listeners.clear();
    settings.clear();
    csrf = undefined;
    delete win.__xyzwPreferences;
  }, { once: true });

  return (name: string | null, value: string | null) => {
    if (signal.aborted || mirroring) return;
    if (name === null) {
      if (settings.size) {
        settings.clear();
        changed(true);
      }
      return;
    }
    const key = keys.get(name);
    if (!key) return;
    if (value === null) {
      if (!settings.delete(key)) return;
    } else {
      if (!allowed[key]?.includes(value) || settings.get(key) === value) return;
      settings.set(key, value);
    }
    changed(key === "ClientFPS");
  };
}
