import { useEffect, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useAuthStore } from "@/stores/auth.store";
import { H5CommandDebugButton } from "../h5/H5CommandDebugButton";
import {
  H5_FPS_OPTIONS,
  applyH5FrameRateToWindow,
  getSameOriginH5Window,
  initializeH5FrameRate,
  isH5FpsOption,
  readH5FrameRateFromWindow,
  saveH5Fps,
} from "../h5/h5FrameRate";

export function H5PlaybackControls({
  frame,
  roleId,
  onError,
}: {
  frame?: HTMLIFrameElement;
  roleId?: string;
  onError: (message: string) => void;
}) {
  const isAdmin = useAuthStore((state) => state.user?.role === "admin");
  const [fps, setFps] = useState<number | undefined>(() => {
    return readH5FrameRateFromWindow(getSameOriginH5Window(frame));
  });
  const [muted, setMuted] = useState(() => {
    const win = getSameOriginH5Window(frame);
    const audio = win?.cc?.audioEngine;
    return win?.__xyzwAudio?.muted ??
      (audio?.getMusicVolume?.() === 0 && audio.getEffectsVolume?.() === 0);
  });
  const [saveFailed, setSaveFailed] = useState(false);
  const [volumes, setVolumes] = useState({ music: 1, effects: 1 });

  useEffect(() => {
    const win = getSameOriginH5Window(frame);
    if (!win?.cc?.game) return;
    try {
      initializeH5FrameRate(win);
      const update = () => {
        setFps(readH5FrameRateFromWindow(win));
        setSaveFailed(!!win.__xyzwPreferences?.failed);
        if (win.__xyzwAudio) setMuted(win.__xyzwAudio.muted);
      };
      update();
      return win.__xyzwPreferences?.subscribe(update);
    } catch {
      // Keep UI usable even if runtime is still initializing.
    }
  }, [frame]);

  function toggleAudio() {
    const win = getSameOriginH5Window(frame);
    const audio = win?.cc?.audioEngine;
    try {
      if (win?.__xyzwAudio) {
        win.__xyzwAudio.setMuted(!win.__xyzwAudio.muted);
        setMuted(win.__xyzwAudio.muted);
        return;
      }
      if (!audio) throw new Error();
      if (!muted) {
        setVolumes({
          music: audio.getMusicVolume(),
          effects: audio.getEffectsVolume(),
        });
      }
      audio.setMusicVolume(muted ? volumes.music : 0);
      audio.setEffectsVolume(muted ? volumes.effects : 0);
      setMuted(!muted);
    } catch {
      onError("当前游戏画面暂时无法调整声音。");
    }
  }

  return (
    <div className="flex items-center gap-1">
      <select
        aria-label="游戏帧率"
        value={fps ?? ""}
        className="h-7 rounded-lg bg-[var(--surface-fill)] px-1 text-xs"
        onChange={(event) => {
          const next = Number(event.target.value);
          const win = getSameOriginH5Window(frame);
          try {
            if (!isH5FpsOption(next)) throw new Error();
            if (!applyH5FrameRateToWindow(win, next)) throw new Error();
            if (win?.__xyzwPreferences) win.__xyzwPreferences.chooseFps(next);
            else saveH5Fps(next);
            setFps(next);
          } catch {
            onError("当前游戏画面暂时无法切换帧率。");
          }
        }}
      >
        <option value="" disabled>
          帧率
        </option>
        {H5_FPS_OPTIONS.map((n) => (
          <option key={n} value={n}>
            {n} FPS
          </option>
        ))}
      </select>
      <Button
        size="sm"
        variant="ghost"
        aria-label={muted ? "开启声音" : "静音"}
        aria-pressed={muted}
        onClick={toggleAudio}
      >
        {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
      </Button>
      {saveFailed && <span role="status">设置未保存，正在重试</span>}
      {isAdmin && <H5CommandDebugButton frame={frame} roleId={roleId} />}
    </div>
  );
}
