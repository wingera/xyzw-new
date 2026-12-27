import { memo, useCallback, useEffect, useRef } from "react";
import { getSameOriginH5Window, initializeH5FrameRate } from "./h5FrameRate";
import { Link } from "react-router";
import { AlertCircle, Check, Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import {
  attachGameFrame,
  dismissStoppedSession,
  openGameWindow,
  type H5BootStage,
  type H5WindowState,
} from "@/features/game/h5Window";

const BASE_BOOT_STEPS: ReadonlyArray<{ key: H5BootStage; label: string }> = [
  { key: "waiting", label: "等待授权" },
  { key: "session", label: "读取上下文" },
  { key: "bin", label: "载入配置" },
  { key: "login", label: "初始化登录" },
  { key: "boot", label: "启动引擎" },
];

const FEATURE_BOOT_STEPS: ReadonlyArray<{ key: H5BootStage; label: string }> = [
  { key: "waiting", label: "等待授权" },
  { key: "session", label: "读取上下文" },
  { key: "bin", label: "载入配置" },
  { key: "login", label: "初始化登录" },
  { key: "features", label: "扩展脚本" },
  { key: "boot", label: "启动引擎" },
];

function getBootSteps(session: H5WindowState) {
  return session.scripts && session.scripts.length > 0
    ? FEATURE_BOOT_STEPS
    : BASE_BOOT_STEPS;
}

function getActiveStepIndex(
  session: H5WindowState,
  steps: ReadonlyArray<{ key: H5BootStage; label: string }>
): number {
  if (session.phase === "ready") return steps.length;
  if (session.bootStage) {
    const idx = steps.findIndex((step) => step.key === session.bootStage);
    if (idx >= 0) return idx;
  }
  if (session.phase === "connecting") return 0;
  return -1;
}

export function statusDotClass(session: H5WindowState) {
  if (session.phase === "ready") return "bg-[var(--status-ok-fill)]";
  if (session.phase === "stopped") return "bg-[var(--status-danger)]";
  return "bg-[var(--status-warn)] animate-pulse";
}

export function statusText(session: H5WindowState) {
  if (session.phase === "launching") return "启动中";
  if (session.phase === "connecting") return "连接中";
  if (session.phase === "loading") return "加载中";
  if (session.phase === "ready") return "运行中";
  return session.stoppedByError ? "启动失败" : "已结束";
}

export function formatFeatureSummary(session: H5WindowState): string {
  if (!session.active) return "";
  const fs = session.featureStatus;
  const availableCount = fs?.available.length ?? session.scripts?.length ?? 0;
  if (availableCount === 0) {
    return session.phase === "ready" ? " · 未启用扩展脚本" : "";
  }
  const loadedCount = fs?.loaded.length ?? 0;
  const failedCount = fs?.failed.length ?? 0;
  if (!fs || fs.phase === "idle") {
    return ` · 可用脚本 ${availableCount} 个（待加载）`;
  }
  if (fs.phase === "loading") {
    return ` · 可用 ${availableCount} / 加载中 (${loadedCount + failedCount}/${availableCount})`;
  }
  if (failedCount > 0) {
    return ` · 可用 ${availableCount} / 已加载 ${loadedCount} / 失败 ${failedCount}`;
  }
  return ` · 可用 ${availableCount} / 已加载 ${loadedCount}`;
}

export function formatRecordingDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

interface EmbeddedGameFrameProps {
  session: H5WindowState;
  isFocused: boolean;
  onFrameNode: (roleId: string, node: HTMLIFrameElement | null) => void;
}

export const EmbeddedGameFrame = memo(function EmbeddedGameFrame({
  session,
  isFocused,
  onFrameNode,
}: EmbeddedGameFrameProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    if (session.phase !== "ready") return;
    try {
      initializeH5FrameRate(getSameOriginH5Window(frame.current));
    } catch {
      // An unsupported or unloading client keeps its original frame scheduler.
    }
  }, [session.phase, session.launchSeq]);
  const frameRef = useCallback(
    (node: HTMLIFrameElement | null) => {
      frame.current = node;
      attachGameFrame(session.roleId, session.launchSeq, node);
      onFrameNode(session.roleId, node);
    },
    [session.roleId, session.launchSeq, onFrameNode]
  );

  const bootSteps = getBootSteps(session);
  const activeStepIdx = getActiveStepIndex(session, bootSteps);

  return (
    <div
      aria-hidden={!isFocused}
      inert={!isFocused}
      className={cn(
        "absolute inset-0 transition-opacity duration-150",
        isFocused
          ? "visible z-10 opacity-100 pointer-events-auto"
          : "invisible z-0 opacity-0 pointer-events-none"
      )}
    >
      {session.frameSrc ? (
        <>
          <iframe
            key={`${session.roleId}:${session.launchSeq}`}
            ref={frameRef}
            src={session.frameSrc}
            title={`H5 游戏 · ${session.roleName}`}
            referrerPolicy="no-referrer"
            allow="autoplay; fullscreen; clipboard-write"
            className="h-full w-full border-0 bg-[var(--surface-game-stage)]"
          />
          {session.phase !== "ready" && (
            <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-col items-center gap-2">
              <div className="inline-flex max-w-full items-center gap-2 rounded-full bg-black/80 px-3 py-1.5 text-[12px] font-medium text-white shadow-sm ring-1 ring-white/15 backdrop-blur-md">
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" />
                <span className="truncate">{session.message}</span>
              </div>
              <ol
                aria-label="H5 启动阶段"
                className="flex max-w-full flex-wrap items-center justify-center gap-1 rounded-[12px] bg-black/75 px-2.5 py-1.5 text-[10px] text-white/75 ring-1 ring-white/10 backdrop-blur-md"
              >
                {bootSteps.map((step, index) => {
                  const done = activeStepIdx > index;
                  const current = activeStepIdx === index;
                  return (
                    <li
                      key={step.key}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5",
                        done
                          ? "bg-emerald-500/20 text-emerald-300"
                          : current
                            ? "bg-[var(--accent-primary)]/25 text-white font-semibold"
                            : "text-white/45"
                      )}
                    >
                      {done && <Check className="h-2.5 w-2.5" />}
                      <span>{step.label}</span>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </>
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-white">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/15">
            <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-primary)]" />
          </div>
          <div className="space-y-1">
            <p className="text-[15px] font-semibold">
              {session.roleName}
              {session.roleServer ? ` · ${session.roleServer}` : ""}
            </p>
            <p role="status" className="text-[13px] text-white/75">
              {session.message}
            </p>
          </div>
        </div>
      )}
    </div>
  );
});

export function H5StoppedErrorStage({
  session,
}: {
  session: H5WindowState;
}) {
  return (
    <div className="relative z-20 flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--status-danger-soft)] text-[var(--status-danger)]">
        <AlertCircle className="h-6 w-6" />
      </div>
      <div className="max-w-[300px] space-y-1.5">
        <p className="text-[15px] font-semibold text-white">
          {session.roleName}
          {session.roleServer ? ` · ${session.roleServer}` : ""}
        </p>
        <p role="alert" className="text-[13px] leading-5 text-white/80">
          {session.message}
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {session.binId && (
          <Button
            size="sm"
            onClick={() =>
              openGameWindow(session.roleId, session.binId!, {
                name: session.roleName,
                server: session.roleServer,
                enabled: session.presetEnabled,
              })
            }
          >
            <RotateCw className="h-3.5 w-3.5" />
            重新启动
          </Button>
        )}
        <Button
          size="sm"
          variant={session.binId ? "secondary" : "primary"}
          asChild
          onClick={() => dismissStoppedSession(session.roleId)}
        >
          <Link
            to={`/workspace/game/${encodeURIComponent(session.roleId)}`}
            className="no-underline"
          >
            重新启动页
          </Link>
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => dismissStoppedSession(session.roleId)}
        >
          关闭
        </Button>
      </div>
    </div>
  );
}
