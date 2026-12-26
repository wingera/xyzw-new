import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Maximize2,
  PanelTopOpen,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { relayCanvasGestures } from "../h5Sync";
import { H5RolePicker } from "./H5RolePicker";
import {
  EmbeddedGameFrame,
  H5StoppedErrorStage,
  formatRecordingDuration,
} from "../h5/H5EmbeddedFrame";
import { H5DesktopToolbar } from "../h5/H5DesktopToolbar";
import { H5MobileHeader, H5MinimizedPill } from "../h5/H5MobileToolbar";
import { H5StageControlsSheet } from "../h5/H5StageControlsSheet";
import {
  closeGameWindow,
  dismissStoppedSession,
  expandGamePanel,
  focusGameWindow,
  minimizeGamePanel,
  useH5WorkbenchStore,
} from "@/features/game/h5Window";
import {
  captureGameScreenshot,
  createGameCanvasRecorder,
  detectH5MediaCapabilities,
  type GameCanvasRecorderHandle,
} from "@/features/game/h5MediaTools";

export function H5GameHost() {
  const sessions = useH5WorkbenchStore((state) => state.sessions);
  const focusedRoleId = useH5WorkbenchStore((state) => state.focusedRoleId);
  const panelOpen = useH5WorkbenchStore((state) => state.panelOpen);

  const frameMapRef = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const hostRef = useRef<HTMLElement>(null);
  const [tiled, setTiled] = useState(false);
  const [columns, setColumns] = useState(2);
  const [picker, setPicker] = useState(false);
  const [controlsSheetOpen, setControlsSheetOpen] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [sync, setSync] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [fullscreen, setFullscreen] = useState(false);
  const recorderRef = useRef<GameCanvasRecorderHandle | null>(null);
  const [recordingRoleId, setRecordingRoleId] = useState<string | null>(null);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [capturingShot, setCapturingShot] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<{
    tone: "ok" | "warn" | "danger";
    text: string;
  } | null>(null);

  const handleFrameNode = useCallback(
    (roleId: string, node: HTMLIFrameElement | null) => {
      if (node) {
        frameMapRef.current.set(roleId, node);
      } else {
        frameMapRef.current.delete(roleId);
      }
    },
    []
  );

  const activeSessions = useMemo(
    () => Object.values(sessions).filter((session) => session.active),
    [sessions]
  );

  const stoppedErrorSession = useMemo(() => {
    if (!focusedRoleId) return null;
    const focused = sessions[focusedRoleId];
    return focused && !focused.active && focused.stoppedByError
      ? focused
      : null;
  }, [sessions, focusedRoleId]);

  const currentSession = useMemo(() => {
    if (stoppedErrorSession) return stoppedErrorSession;
    if (focusedRoleId) {
      const matched = activeSessions.find((s) => s.roleId === focusedRoleId);
      if (matched) return matched;
    }
    return activeSessions[0] ?? null;
  }, [activeSessions, focusedRoleId, stoppedErrorSession]);

  const ready = activeSessions.filter((s) => s.phase === "ready");
  const source =
    currentSession?.active && currentSession.phase === "ready"
      ? currentSession.roleId
      : null;
  const targetIds = ready
    .filter((s) => s.roleId !== source && !excluded.includes(s.roleId))
    .map((s) => s.roleId);
  const canSync = !!source && targetIds.length > 0 && panelOpen && !picker;
  const syncKey = JSON.stringify(ready.map((s) => [s.roleId, s.launchSeq]));
  const targetsKey = JSON.stringify(targetIds);

  useEffect(() => {
    if (!activeSessions.length) {
      setTiled(false);
      setPicker(false);
      setControlsSheetOpen(false);
      setChromeHidden(false);
      setExcluded([]);
    }
    if (!canSync) setSync(false);
  }, [canSync, activeSessions.length]);

  useEffect(() => {
    if (!sync || !canSync || !source) return;
    const main = frameMapRef.current.get(source)?.contentWindow;
    const targets = targetIds.flatMap((id) => {
      const frame = frameMapRef.current.get(id)?.contentWindow;
      return frame ? [frame] : [];
    });
    if (!main || !targets.length) {
      setSync(false);
      return;
    }
    return relayCanvasGestures(main, targets, window.location.origin);
  }, [sync, canSync, source, targetsKey, syncKey]);

  useEffect(() => {
    const change = () =>
      setFullscreen(
        Boolean(hostRef.current && document.fullscreenElement === hostRef.current)
      );
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);

  const exitFullscreen = async () => {
    if (
      document.fullscreenElement &&
      document.fullscreenElement === hostRef.current
    )
      await document.exitFullscreen();
  };

  const toggleFullscreen = async () => {
    try {
      if (fullscreen) await exitFullscreen();
      else if (hostRef.current?.requestFullscreen)
        await hostRef.current.requestFullscreen();
      else throw new Error();
    } catch {
      setMediaNotice({
        tone: "warn",
        text: "浏览器未允许全屏，可尝试“隐藏顶栏”获得全屏画面。",
      });
    }
  };

  useEffect(() => {
    if (!recordingRoleId || !recorderRef.current) return;
    const recorded = sessions[recordingRoleId];
    const stillValid =
      Boolean(recorded?.active) &&
      recorded?.phase === "ready" &&
      currentSession?.roleId === recordingRoleId;
    if (!stillValid) {
      recorderRef.current.stopAndRelease("角色切换或游戏会话结束，已自动停止录制");
    }
  }, [recordingRoleId, sessions, currentSession?.roleId]);

  useEffect(() => {
    return () => {
      recorderRef.current?.stopAndRelease("面板卸载");
      recorderRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!mediaNotice) return;
    const timer = window.setTimeout(() => setMediaNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [mediaNotice]);

  if (!currentSession) return null;

  const isStageVisible = panelOpen;
  const standalone =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("display") === "window";
  const switcherSessions = stoppedErrorSession
    ? [...activeSessions, stoppedErrorSession]
    : activeSessions;

  const isRecordingCurrent =
    recordingRoleId !== null && recordingRoleId === currentSession.roleId;
  const failedScriptCount = currentSession.featureStatus?.failed.length ?? 0;

  const handleCaptureScreenshot = async () => {
    if (!currentSession.active || currentSession.phase !== "ready") return;
    setCapturingShot(true);
    try {
      const iframe = frameMapRef.current.get(currentSession.roleId);
      const { filename } = await captureGameScreenshot(
        iframe,
        currentSession.roleName
      );
      setMediaNotice({
        tone: "ok",
        text: `已本地保存游戏截图：${filename}`,
      });
    } catch (error) {
      setMediaNotice({
        tone: "danger",
        text:
          error instanceof Error ? error.message : "导出游戏画面截图失败",
      });
    } finally {
      setCapturingShot(false);
    }
  };

  const handleToggleRecording = () => {
    if (!currentSession.active || currentSession.phase !== "ready") return;
    if (recorderRef.current?.active) {
      recorderRef.current.stopAndRelease("用户手动结束录制");
      return;
    }

    const iframe = frameMapRef.current.get(currentSession.roleId);
    const caps = detectH5MediaCapabilities(iframe);
    if (!caps.canRecord) {
      setMediaNotice({
        tone: "warn",
        text:
          caps.reason ??
          "当前浏览器或游戏画布不支持本地 WebM 录制。",
      });
      return;
    }

    try {
      setRecordingSeconds(0);
      setRecordingRoleId(currentSession.roleId);
      recorderRef.current = createGameCanvasRecorder(
        iframe,
        currentSession.roleName,
        {
          onTick: (secs) => setRecordingSeconds(secs),
          onStopped: ({ savedFilename, reason }) => {
            recorderRef.current = null;
            setRecordingRoleId(null);
            setRecordingSeconds(0);
            if (savedFilename) {
              setMediaNotice({
                tone: "ok",
                text: `已保存本地录像：${savedFilename}${reason ? `（${reason}）` : ""}`,
              });
            } else if (reason) {
              setMediaNotice({ tone: "warn", text: reason });
            }
          },
          onError: (message) => {
            recorderRef.current = null;
            setRecordingRoleId(null);
            setRecordingSeconds(0);
            setMediaNotice({ tone: "danger", text: message });
          },
        }
      );
    } catch (error) {
      recorderRef.current = null;
      setRecordingRoleId(null);
      setMediaNotice({
        tone: "danger",
        text: error instanceof Error ? error.message : "启动本地录像失败",
      });
    }
  };

  const handleMinimize = () => {
    void exitFullscreen();
    setSync(false);
    minimizeGamePanel();
  };

  const handleOpenPicker = async () => {
    setSync(false);
    await exitFullscreen();
    setPicker(true);
  };

  return (
    <>
      <section
        ref={hostRef}
        aria-label="H5 内嵌游戏"
        aria-hidden={!isStageVisible}
        inert={!isStageVisible}
        className={cn(
          "fixed inset-0 z-50 flex h-dvh flex-col bg-[var(--surface-game-stage)] transition-opacity duration-150",
          !chromeHidden && "pt-safe pb-safe bg-[var(--surface-elevated)]",
          !standalone &&
            !fullscreen &&
            "sm:inset-auto sm:right-4 sm:top-[4.5rem] sm:bottom-4 sm:h-auto sm:z-40 sm:max-w-[calc(100vw-2rem)] sm:overflow-hidden sm:rounded-[20px] sm:pt-0 sm:pb-0 sm:bg-[var(--surface-elevated)] sm:ring-1 sm:ring-[var(--border-subtle)] sm:shadow-[0_24px_64px_rgba(0,0,0,0.24)]",
          !standalone &&
            !fullscreen &&
            (tiled && columns === 2 ? "sm:w-[860px]" : "sm:w-[430px]"),
          isStageVisible
            ? "visible opacity-100 pointer-events-auto"
            : "invisible opacity-0 pointer-events-none"
        )}
      >
        {/* Compact single-row mobile header (44px) to prevent game canvas clipping */}
        {!chromeHidden && (
          <H5MobileHeader
            currentSession={currentSession}
            switcherCount={switcherSessions.length}
            isRecordingCurrent={isRecordingCurrent}
            controlsSheetOpen={controlsSheetOpen}
            failedScriptCount={failedScriptCount}
            sync={sync}
            onOpenControls={() => setControlsSheetOpen(true)}
            onHideChrome={() => setChromeHidden(true)}
            onMinimize={handleMinimize}
            onCloseRole={closeGameWindow}
            onDismissStopped={dismissStoppedSession}
          />
        )}

        {!chromeHidden && (
          <H5DesktopToolbar
            currentSession={currentSession}
            switcherSessions={switcherSessions}
            stoppedErrorSession={stoppedErrorSession}
            frame={frameMapRef.current.get(currentSession.roleId)}
            recordingRoleId={recordingRoleId}
            recordingSeconds={recordingSeconds}
            capturingShot={capturingShot}
            tiled={tiled}
            columns={columns}
            fullscreen={fullscreen}
            sync={sync}
            canSync={canSync}
            onHideChrome={() => setChromeHidden(true)}
            onMinimize={handleMinimize}
            onCloseRole={closeGameWindow}
            onDismissStopped={dismissStoppedSession}
            onFocusRole={focusGameWindow}
            onCaptureScreenshot={() => void handleCaptureScreenshot()}
            onToggleRecording={handleToggleRecording}
            onToggleTiled={() => setTiled((prev) => !prev)}
            onChangeColumns={setColumns}
            onOpenRolePicker={() => void handleOpenPicker()}
            onToggleFullscreen={() => void toggleFullscreen()}
            onToggleSync={() => setSync((prev) => !prev)}
            onPlaybackError={(text) => setMediaNotice({ tone: "warn", text })}
          />
        )}

        {picker && (
          <H5RolePicker sessions={activeSessions} close={() => setPicker(false)} />
        )}

        <H5StageControlsSheet
          open={controlsSheetOpen}
          onOpenChange={setControlsSheetOpen}
          currentSession={currentSession}
          switcherSessions={switcherSessions}
          sessionsById={sessions}
          frame={frameMapRef.current.get(currentSession.roleId)}
          recordingRoleId={recordingRoleId}
          recordingDurationLabel={formatRecordingDuration(recordingSeconds)}
          capturingShot={capturingShot}
          tiled={tiled}
          columns={columns}
          fullscreen={fullscreen}
          sync={sync}
          canSync={canSync}
          syncTargetIds={targetIds}
          onFocusRole={focusGameWindow}
          onCloseRole={closeGameWindow}
          onOpenRolePicker={() => void handleOpenPicker()}
          onCaptureScreenshot={() => void handleCaptureScreenshot()}
          onToggleRecording={handleToggleRecording}
          onToggleTiled={() => setTiled((prev) => !prev)}
          onChangeColumns={setColumns}
          onToggleFullscreen={() => void toggleFullscreen()}
          onToggleSync={() => setSync((prev) => !prev)}
          onPlaybackError={(text) => setMediaNotice({ tone: "warn", text })}
        />

        <div
          className={cn(
            "relative min-h-0 flex-1 bg-[var(--surface-game-stage)]",
            tiled && !stoppedErrorSession
              ? "grid auto-rows-[minmax(340px,1fr)] gap-1 overflow-y-auto"
              : "overflow-hidden"
          )}
          style={
            tiled && !stoppedErrorSession
              ? { gridTemplateColumns: "repeat(" + columns + ", minmax(0, 1fr))" }
              : undefined
          }
        >
          {chromeHidden && (
            <div className="pointer-events-none absolute inset-x-2 top-[max(0.5rem,env(safe-area-inset-top))] z-30 flex justify-end">
              <div className="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-black/65 p-1 text-white shadow-md ring-1 ring-white/20 backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => setChromeHidden(false)}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-[11px] font-medium hover:bg-white/15"
                  aria-label="展开顶栏"
                >
                  <PanelTopOpen className="h-3.5 w-3.5" />
                  <span>工具栏</span>
                </button>
                <button
                  type="button"
                  onClick={() => setControlsSheetOpen(true)}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full hover:bg-white/15"
                  aria-label="打开游戏控制菜单"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {mediaNotice && (
            <div className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex justify-center">
              <div
                role="status"
                className={cn(
                  "pointer-events-auto flex max-w-full items-center gap-2 rounded-full px-3 py-1.5 text-[11px] shadow-md ring-1 backdrop-blur-md",
                  mediaNotice.tone === "ok"
                    ? "bg-black/80 text-emerald-300 ring-emerald-400/30"
                    : mediaNotice.tone === "warn"
                      ? "bg-black/80 text-amber-300 ring-amber-400/30"
                      : "bg-black/80 text-rose-300 ring-rose-400/30"
                )}
              >
                <span className="truncate">{mediaNotice.text}</span>
                <button
                  type="button"
                  onClick={() => setMediaNotice(null)}
                  className="shrink-0 opacity-75 hover:opacity-100"
                  aria-label="关闭媒体提示"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {activeSessions.map((session) => (
            <div
              key={session.roleId}
              className={
                tiled && !stoppedErrorSession
                  ? "relative flex min-h-0 min-w-0 flex-col"
                  : "absolute inset-0"
              }
              style={
                !tiled && currentSession.roleId !== session.roleId
                  ? { pointerEvents: "none", visibility: "hidden" }
                  : undefined
              }
            >
              {tiled && !stoppedErrorSession && (
                <div className="flex min-h-9 shrink-0 items-center gap-1 bg-[var(--surface-panel)] px-2 text-xs">
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left"
                    aria-label={"设为当前角色 " + session.roleName}
                    aria-pressed={session.roleId === currentSession.roleId}
                    onClick={() => focusGameWindow(session.roleId)}
                  >
                    {session.roleId === currentSession.roleId ? "主 · " : ""}
                    {session.roleName}
                  </button>
                  {session.roleId !== currentSession.roleId && (
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        aria-label={"同步 " + session.roleName}
                        disabled={session.phase !== "ready"}
                        checked={
                          session.phase === "ready" &&
                          !excluded.includes(session.roleId)
                        }
                        onChange={(e) =>
                          setExcluded(
                            e.target.checked
                              ? excluded.filter((id) => id !== session.roleId)
                              : [...excluded, session.roleId]
                          )
                        }
                      />
                      同步
                    </label>
                  )}
                  <button
                    type="button"
                    className="p-1.5"
                    aria-label={"单独查看 " + session.roleName}
                    onClick={() => {
                      focusGameWindow(session.roleId);
                      setTiled(false);
                    }}
                  >
                    <Maximize2 className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    className="p-1.5"
                    aria-label={"关闭角色 " + session.roleName}
                    onClick={() => closeGameWindow(session.roleId)}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              )}
              <div
                key="viewport"
                className={
                  tiled && !stoppedErrorSession
                    ? "relative min-h-0 flex-1"
                    : "absolute inset-0"
                }
              >
                <EmbeddedGameFrame
                  session={session}
                  isFocused={
                    !stoppedErrorSession &&
                    (tiled || session.roleId === currentSession.roleId)
                  }
                  onFrameNode={handleFrameNode}
                />
              </div>
            </div>
          ))}

          {stoppedErrorSession && (
            <H5StoppedErrorStage session={stoppedErrorSession} />
          )}
        </div>
      </section>

      {!isStageVisible && activeSessions.length > 0 && (
        <H5MinimizedPill
          currentSession={currentSession}
          activeCount={activeSessions.length}
          isRecordingCurrent={isRecordingCurrent}
          onExpand={() => expandGamePanel(currentSession.roleId)}
          onClose={() => closeGameWindow(currentSession.roleId)}
        />
      )}
    </>
  );
}
