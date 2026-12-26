import {
  Gamepad2,
  Maximize2,
  Minimize2,
  PanelTopClose,
  Power,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import type { H5WindowState } from "@/features/game/h5Window";
import { statusDotClass } from "./H5EmbeddedFrame";

export interface H5MobileHeaderProps {
  currentSession: H5WindowState;
  switcherCount: number;
  isRecordingCurrent: boolean;
  controlsSheetOpen: boolean;
  failedScriptCount: number;
  sync: boolean;
  onOpenControls: () => void;
  onHideChrome: () => void;
  onMinimize: () => void;
  onCloseRole: (roleId: string) => void;
  onDismissStopped: (roleId: string) => void;
}

export function H5MobileHeader({
  currentSession,
  switcherCount,
  isRecordingCurrent,
  controlsSheetOpen,
  failedScriptCount,
  sync,
  onOpenControls,
  onHideChrome,
  onMinimize,
  onCloseRole,
  onDismissStopped,
}: H5MobileHeaderProps) {
  return (
    <header className="liquid-glass-bar flex h-11 shrink-0 items-center justify-between gap-1.5 px-2.5 sm:hidden">
      <button
        type="button"
        onClick={onOpenControls}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
        aria-label="查看角色与游戏状态"
      >
        <span
          className={cn(
            "h-2 w-2 shrink-0 rounded-full",
            isRecordingCurrent
              ? "bg-[var(--status-danger)] animate-pulse"
              : statusDotClass(currentSession)
          )}
          aria-hidden="true"
        />
        <span className="truncate text-[13px] font-semibold text-[var(--ink-primary)]">
          {currentSession.roleName}
        </span>
        {currentSession.roleServer && (
          <span className="hidden min-[380px]:inline-block shrink-0 rounded-full bg-[var(--surface-fill)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
            {currentSession.roleServer}
          </span>
        )}
        {switcherCount > 1 && (
          <span className="shrink-0 rounded-full bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--accent-primary)]">
            +{switcherCount - 1}
          </span>
        )}
      </button>

      <div className="flex shrink-0 items-center gap-1">
        {currentSession.active ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              className="relative h-8 px-2 text-[12px]"
              onClick={onOpenControls}
              aria-label="打开游戏控制菜单"
              aria-expanded={controlsSheetOpen}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span className="hidden min-[375px]:inline">控制</span>
              {(failedScriptCount > 0 || isRecordingCurrent || sync) && (
                <span
                  className={cn(
                    "absolute right-1 top-1 h-1.5 w-1.5 rounded-full",
                    isRecordingCurrent || sync
                      ? "bg-[var(--status-danger)]"
                      : "bg-[var(--status-warn)]"
                  )}
                />
              )}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 px-0"
              onClick={onHideChrome}
              aria-label="隐藏顶栏以全屏显示游戏画面"
              title="隐藏顶栏"
            >
              <PanelTopClose className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 w-8 px-0"
              onClick={onMinimize}
              aria-label="收起游戏画面，后台继续运行"
              title="收起（后台继续运行）"
            >
              <Minimize2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="h-8 px-2 text-[12px]"
              onClick={() => onCloseRole(currentSession.roleId)}
              aria-label="结束游戏并释放角色占用"
            >
              <Power className="h-3.5 w-3.5 text-[var(--status-danger)]" />
              <span className="hidden min-[400px]:inline">结束</span>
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
  );
}

export function H5MinimizedPill({
  currentSession,
  activeCount,
  isRecordingCurrent,
  onExpand,
  onClose,
}: {
  currentSession: H5WindowState;
  activeCount: number;
  isRecordingCurrent: boolean;
  onExpand: () => void;
  onClose: () => void;
}) {
  return (
    <div className="fixed right-4 bottom-[calc(5.25rem+env(safe-area-inset-bottom,0px))] z-40 lg:bottom-5">
      <div className="liquid-glass flex items-center gap-1.5 rounded-full p-1.5 pl-3">
        <button
          type="button"
          onClick={onExpand}
          className="flex cursor-pointer items-center gap-2 pr-1 text-left transition-transform active:scale-[0.98]"
          aria-label={`展开 ${currentSession.roleName} 的内嵌 H5 游戏`}
        >
          <span
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              isRecordingCurrent
                ? "bg-[var(--status-danger)] animate-pulse"
                : statusDotClass(currentSession)
            )}
          />
          <Gamepad2 className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <span className="max-w-[140px] truncate text-[13px] font-semibold text-[var(--ink-primary)]">
            {currentSession.roleName}
          </span>
          {activeCount > 1 && (
            <span className="rounded-full bg-[var(--accent-primary-soft)] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-primary)]">
              +{activeCount - 1}
            </span>
          )}
          <Maximize2 className="h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-fill)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-fill-hover)] hover:text-[var(--status-danger)]"
          aria-label={`结束 ${currentSession.roleName} 的游戏`}
          title="结束游戏"
        >
          <Power className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
