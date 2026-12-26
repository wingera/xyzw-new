import {
  AlertCircle,
  Camera,
  Columns2,
  Maximize2,
  Plus,
  Square,
  Users,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import {
  H5_FEATURE_FAILURE_LABELS,
  type H5WindowState,
} from "@/features/game/h5Window";
import { cn } from "@/lib/cn";
import { H5PlaybackControls } from "../components/H5PlaybackControls";

export interface H5StageControlsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentSession: H5WindowState;
  switcherSessions: readonly H5WindowState[];
  sessionsById: Readonly<Record<string, H5WindowState>>;
  frame?: HTMLIFrameElement;
  recordingRoleId: string | null;
  recordingDurationLabel: string;
  capturingShot: boolean;
  tiled: boolean;
  columns: number;
  fullscreen: boolean;
  sync: boolean;
  canSync: boolean;
  syncTargetIds: readonly string[];
  onFocusRole: (roleId: string) => void;
  onCloseRole: (roleId: string) => void;
  onOpenRolePicker: () => void;
  onCaptureScreenshot: () => void;
  onToggleRecording: () => void;
  onToggleTiled: () => void;
  onChangeColumns: (cols: number) => void;
  onToggleFullscreen: () => void;
  onToggleSync: () => void;
  onPlaybackError: (message: string) => void;
}

function statusDotClass(session: H5WindowState, isRecording: boolean) {
  if (isRecording) return "bg-[var(--status-danger)] animate-pulse";
  if (session.phase === "ready") return "bg-[var(--status-ok-fill)]";
  if (session.phase === "stopped") return "bg-[var(--status-danger)]";
  return "bg-[var(--status-warn)] animate-pulse";
}

export function H5StageControlsSheet({
  open,
  onOpenChange,
  currentSession,
  switcherSessions,
  sessionsById,
  frame,
  recordingRoleId,
  recordingDurationLabel,
  capturingShot,
  tiled,
  columns,
  fullscreen,
  sync,
  canSync,
  syncTargetIds,
  onFocusRole,
  onCloseRole,
  onOpenRolePicker,
  onCaptureScreenshot,
  onToggleRecording,
  onToggleTiled,
  onChangeColumns,
  onToggleFullscreen,
  onToggleSync,
  onPlaybackError,
}: H5StageControlsSheetProps) {
  const isReady = currentSession.active && currentSession.phase === "ready";
  const isRecordingCurrent =
    recordingRoleId !== null && recordingRoleId === currentSession.roleId;
  const failedScripts = currentSession.featureStatus?.failed ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="游戏控制与多开"
      description={`${currentSession.roleName}${currentSession.roleServer ? ` · ${currentSession.roleServer}` : ""}`}
      maxWidthClassName="sm:max-w-[460px]"
    >
      <div className="space-y-4">
        {/* 1. 画面与媒体控制 */}
        {isReady && (
          <section className="space-y-2">
            <h4 className="text-[12px] font-semibold text-[var(--ink-secondary)]">
              画面、声音与录制
            </h4>
            <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2.5">
              <H5PlaybackControls
                key={currentSession.launchSeq}
                roleId={currentSession.roleId}
                frame={frame}
                onError={onPlaybackError}
              />
              <Button
                variant="secondary"
                size="sm"
                className="h-8 px-2.5 text-[12px]"
                disabled={capturingShot}
                onClick={onCaptureScreenshot}
                aria-label="截取游戏主画布 PNG 并保存到本地"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>{capturingShot ? "截图中…" : "截图"}</span>
              </Button>
              <Button
                variant={isRecordingCurrent ? "danger" : "secondary"}
                size="sm"
                className="h-8 px-2.5 text-[12px]"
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
                      停止 {recordingDurationLabel}
                    </span>
                  </>
                ) : (
                  <>
                    <Video className="h-3.5 w-3.5" />
                    <span>录制</span>
                  </>
                )}
              </Button>
            </div>
          </section>
        )}

        {/* 2. 多开窗口与视图控制 */}
        {currentSession.active && (
          <section className="space-y-2">
            <h4 className="text-[12px] font-semibold text-[var(--ink-secondary)]">
              窗口布局与同步
            </h4>
            <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2.5">
              <Button
                size="sm"
                variant={tiled ? "primary" : "secondary"}
                aria-pressed={tiled}
                onClick={onToggleTiled}
              >
                <Columns2 className="h-3.5 w-3.5" />
                平铺
              </Button>
              {tiled &&
                [1, 2].map((n) => (
                  <Button
                    key={n}
                    size="sm"
                    variant={columns === n ? "primary" : "secondary"}
                    aria-pressed={columns === n}
                    onClick={() => onChangeColumns(n)}
                  >
                    {n} 列
                  </Button>
                ))}
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  onOpenChange(false);
                  onOpenRolePicker();
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                添加角色
              </Button>
              <Button
                size="sm"
                variant={fullscreen ? "primary" : "secondary"}
                aria-pressed={fullscreen}
                onClick={onToggleFullscreen}
              >
                <Maximize2 className="h-3.5 w-3.5" />
                {fullscreen ? "退出全屏" : "全屏"}
              </Button>
              {(tiled || sync) && (
                <Button
                  size="sm"
                  variant={sync ? "danger" : "secondary"}
                  aria-pressed={sync}
                  disabled={!canSync}
                  onClick={onToggleSync}
                >
                  {sync ? "停止同步" : "同步操作"}
                </Button>
              )}
              {sync && (
                <p role="status" className="w-full text-[11px] text-[var(--status-danger)]">
                  同步中 · {currentSession.roleName} →{" "}
                  {syncTargetIds.map((id) => sessionsById[id]?.roleName).join("、")}
                </p>
              )}
            </div>
          </section>
        )}

        {/* 3. 已打开的角色列表 */}
        {switcherSessions.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-secondary)]">
                <Users className="h-3.5 w-3.5" />
                已打开的角色（{switcherSessions.length}）
              </h4>
            </div>
            <div className="space-y-1.5">
              {switcherSessions.map((session) => {
                const selected = session.roleId === currentSession.roleId;
                const isRec = recordingRoleId === session.roleId;
                return (
                  <div
                    key={session.roleId}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-[10px] border px-2.5 py-2",
                      selected
                        ? "border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)]/50"
                        : "border-[var(--border-subtle)] bg-[var(--surface-panel)]"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onFocusRole(session.roleId);
                        onOpenChange(false);
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                      <span
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          statusDotClass(session, isRec)
                        )}
                      />
                      <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                        {session.roleName}
                      </span>
                      {session.roleServer && (
                        <span className="shrink-0 rounded-full bg-[var(--surface-fill)] px-2 py-0.5 text-[10px] text-[var(--ink-secondary)]">
                          {session.roleServer}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onCloseRole(session.roleId)}
                      className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-fill)] text-[var(--ink-secondary)] hover:bg-[var(--surface-fill-hover)] hover:text-[var(--status-danger)]"
                      aria-label={`结束 ${session.roleName} 的游戏会话`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* 4. 扩展脚本与共享资源状态 */}
        {(currentSession.sharedAssets?.releaseId || failedScripts.length > 0) && (
          <section className="space-y-1.5 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-2.5 text-[11px] text-[var(--ink-secondary)]">
            {currentSession.sharedAssets?.releaseId && (
              <div className="font-mono text-[11px]">
                共享资源命中 {currentSession.sharedAssets.hits}
                {(currentSession.sharedAssets.ktx2Hits ?? 0) > 0
                  ? `（KTX2 ${currentSession.sharedAssets.ktx2Hits}）`
                  : ""}
                {currentSession.sharedAssets.fallbacks > 0
                  ? ` · 回退 ${currentSession.sharedAssets.fallbacks}`
                  : ""}
              </div>
            )}
            {failedScripts.length > 0 && (
              <div className="flex items-start gap-1.5 text-[var(--status-warn)]">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  部分脚本未加载（未重取 BIN）：
                  {failedScripts
                    .map(
                      (item) =>
                        `${item.name}（${H5_FEATURE_FAILURE_LABELS[item.reason]}）`
                    )
                    .join("、")}
                </span>
              </div>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
