import {
  Camera,
  Minimize2,
  PanelTopClose,
  Power,
  Square,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import type { H5WindowState } from "@/features/game/h5Window";
import { H5PlaybackControls } from "../components/H5PlaybackControls";
import {
  formatFeatureSummary,
  formatRecordingDuration,
  statusDotClass,
  statusText,
} from "./H5EmbeddedFrame";

export interface H5DesktopToolbarProps {
  currentSession: H5WindowState;
  switcherSessions: readonly H5WindowState[];
  stoppedErrorSession: H5WindowState | null;
  frame?: HTMLIFrameElement;
  recordingRoleId: string | null;
  recordingSeconds: number;
  capturingShot: boolean;
  tiled: boolean;
  columns: number;
  fullscreen: boolean;
  sync: boolean;
  canSync: boolean;
  onHideChrome: () => void;
  onMinimize: () => void;
  onCloseRole: (roleId: string) => void;
  onDismissStopped: (roleId: string) => void;
  onFocusRole: (roleId: string) => void;
  onCaptureScreenshot: () => void;
  onToggleRecording: () => void;
  onToggleTiled: () => void;
  onChangeColumns: (cols: number) => void;
  onOpenRolePicker: () => void;
  onToggleFullscreen: () => void;
  onToggleSync: () => void;
  onPlaybackError: (message: string) => void;
}

export function H5DesktopToolbar({
  currentSession,
  switcherSessions,
  stoppedErrorSession,
  frame,
  recordingRoleId,
  recordingSeconds,
  capturingShot,
  tiled,
  columns,
  fullscreen,
  sync,
  canSync,
  onHideChrome,
  onMinimize,
  onCloseRole,
  onDismissStopped,
  onFocusRole,
  onCaptureScreenshot,
  onToggleRecording,
  onToggleTiled,
  onChangeColumns,
  onOpenRolePicker,
  onToggleFullscreen,
  onToggleSync,
  onPlaybackError,
}: H5DesktopToolbarProps) {
  const isRecordingCurrent =
    recordingRoleId !== null && recordingRoleId === currentSession.roleId;

  return (
    <>
      <header className="liquid-glass-bar hidden shrink-0 items-center justify-between gap-2 px-3.5 py-2 sm:flex">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "h-2.5 w-2.5 shrink-0 rounded-full",
              statusDotClass(currentSession)
            )}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[14px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                {currentSession.roleName}
              </span>
              {currentSession.roleServer && (
                <span className="shrink-0 rounded-full bg-[var(--surface-fill)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                  {currentSession.roleServer}
                </span>
              )}
            </div>
            <p className="truncate text-[11px] text-[var(--ink-muted)]">
              H5 内嵌游戏 · {statusText(currentSession)}
              {formatFeatureSummary(currentSession)}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {currentSession.active ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={onHideChrome}
                aria-label="隐藏顶栏以全屏显示游戏画面"
                title="隐藏顶栏"
              >
                <PanelTopClose className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={onMinimize}
                aria-label="收起游戏画面，后台继续运行"
                title="收起（后台继续运行）"
              >
                <Minimize2 className="h-4 w-4" />
                <span>收起</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onCloseRole(currentSession.roleId)}
                aria-label="结束游戏并释放角色占用"
              >
                <Power className="h-3.5 w-3.5 text-[var(--status-danger)]" />
                <span>结束</span>
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onDismissStopped(currentSession.roleId)}
              aria-label="关闭游戏面板"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </header>

      {currentSession.active && (
        <div className="hidden shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--surface-panel)]/90 px-2.5 py-1.5 text-[11px] sm:flex">
          <div className="flex flex-wrap items-center gap-1">
            {currentSession.phase === "ready" && (
              <>
                <H5PlaybackControls
                  key={currentSession.launchSeq}
                  roleId={currentSession.roleId}
                  frame={frame}
                  onError={onPlaybackError}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  disabled={capturingShot}
                  onClick={onCaptureScreenshot}
                  aria-label="截取游戏主画布 PNG 并保存到本地"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>{capturingShot ? "截图中…" : "截图"}</span>
                </Button>
                <Button
                  variant={isRecordingCurrent ? "danger" : "ghost"}
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  onClick={onToggleRecording}
                  aria-label={
                    isRecordingCurrent
                      ? "停止录制并本地保存 WebM"
                      : "开始录制游戏主画布为本地 WebM"
                  }
                >
                  {isRecordingCurrent ? (
                    <>
                      <Square className="h-3 w-3 fill-current" />
                      <span className="font-mono tabular-nums">
                        {formatRecordingDuration(recordingSeconds)}
                      </span>
                    </>
                  ) : (
                    <>
                      <Video className="h-3.5 w-3.5" />
                      <span>录制</span>
                    </>
                  )}
                </Button>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="sm"
              className="h-7 px-2 text-[11px]"
              variant={tiled ? "primary" : "secondary"}
              aria-pressed={tiled}
              onClick={onToggleTiled}
            >
              平铺
            </Button>
            {tiled &&
              [1, 2].map((n) => (
                <Button
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  key={n}
                  variant={columns === n ? "primary" : "secondary"}
                  aria-pressed={columns === n}
                  onClick={() => onChangeColumns(n)}
                >
                  {n} 列
                </Button>
              ))}
            <Button
              size="sm"
              className="h-7 px-2 text-[11px]"
              variant="secondary"
              onClick={onOpenRolePicker}
            >
              添加角色
            </Button>
            <Button
              size="sm"
              className="h-7 px-2 text-[11px]"
              variant="secondary"
              aria-pressed={fullscreen}
              onClick={onToggleFullscreen}
            >
              {fullscreen ? "退出全屏" : "全屏"}
            </Button>
            {(tiled || sync) && (
              <Button
                size="sm"
                className="h-7 px-2 text-[11px]"
                variant={sync ? "danger" : "secondary"}
                aria-pressed={sync}
                disabled={!canSync}
                onClick={onToggleSync}
              >
                {sync ? "停止同步" : "同步操作"}
              </Button>
            )}
          </div>
        </div>
      )}

      {switcherSessions.length > 1 && (!tiled || stoppedErrorSession) && (
        <div className="no-scrollbar hidden shrink-0 items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-1.5 sm:flex">
          {switcherSessions.map((session) => {
            const selected = session.roleId === currentSession.roleId;
            const isRec = recordingRoleId === session.roleId;
            return (
              <div
                key={session.roleId}
                className={cn(
                  "inline-flex shrink-0 items-center rounded-full text-[12px] font-medium transition-colors",
                  selected
                    ? "bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]"
                    : "bg-[var(--surface-fill)] text-[var(--ink-secondary)] hover:bg-[var(--surface-fill-hover)] hover:text-[var(--ink-primary)]"
                )}
              >
                <button
                  type="button"
                  onClick={() => onFocusRole(session.roleId)}
                  className="inline-flex cursor-pointer items-center gap-1.5 py-1 pl-2.5 pr-1.5"
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 rounded-full",
                      isRec
                        ? "bg-[var(--status-danger)] animate-pulse"
                        : statusDotClass(session)
                    )}
                  />
                  <span className="max-w-[110px] truncate">
                    {session.roleName}
                  </span>
                  {session.roleServer && (
                    <span className="text-[10px] opacity-70">
                      {session.roleServer}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onCloseRole(session.roleId)}
                  className="mr-1 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full opacity-60 transition-opacity hover:bg-black/10 hover:opacity-100"
                  aria-label={`结束 ${session.roleName} 的游戏会话`}
                  title="结束此角色游戏"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
