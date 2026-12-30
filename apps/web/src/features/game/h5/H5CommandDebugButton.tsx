import { useEffect, useRef, useState } from "react";
import { Bug } from "lucide-react";
import type { H5DebugCaptureEntry } from "@xyzw/contracts";
import { Button } from "@/components/ui/Button";
import { useAuthStore } from "@/stores/auth.store";
import { getSameOriginH5Window } from "./h5FrameRate";
import {
  inspectH5CommandBytes,
  type InspectedH5CommandFrame,
} from "./h5BonInspect";
import {
  H5CommandDebugDialog,
  type CapturedCommand,
} from "./H5CommandDebugDialog";
import { useH5DebugSync } from "./useH5DebugSync";

interface H5CmdTapEntry {
  dir: "out" | "in";
  at: number;
  url: string;
  bytes: Uint8Array;
  text?: string;
}

interface H5WindowWithCmdTap extends Window {
  __xyzwCmdTap?: {
    setListener: (fn: ((entry: H5CmdTapEntry) => void) | null) => void;
  };
}

const MAX_CAPTURED = 200;
const HEARTBEAT_CMD_RE = /^(_sys\/|heartbeat|ping|pong|heart)/i;
const CAPTURING_STORAGE_KEY = "xyzw:h5-debug-capturing";

function loadSavedCapturing(): boolean {
  try {
    return window.sessionStorage.getItem(CAPTURING_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveCapturing(active: boolean): void {
  try {
    if (active) {
      window.sessionStorage.setItem(CAPTURING_STORAGE_KEY, "1");
    } else {
      window.sessionStorage.removeItem(CAPTURING_STORAGE_KEY);
    }
  } catch {
    // Ignore storage restriction in private browsing.
  }
}

function clampText(
  value: string | null | undefined,
  max: number,
): string | null | undefined {
  if (typeof value !== "string") return value;
  return value.length > max ? value.slice(0, max) : value;
}

function isNoiseFrame(frame: InspectedH5CommandFrame): boolean {
  if (!frame.ok) return frame.byteLength <= 2;
  const hasErr = frame.code !== null && frame.code !== 0;
  return !hasErr && (!frame.cmd || HEARTBEAT_CMD_RE.test(frame.cmd));
}

function toCaptureEntry(item: CapturedCommand): H5DebugCaptureEntry {
  const safeUrl = clampText(item.url, 256) ?? undefined;
  if (!item.frame.ok) {
    return {
      capturedAt: new Date(item.at).toISOString(),
      dir: item.dir,
      format: item.frame.format,
      url: safeUrl,
      byteLength: item.frame.byteLength,
      decodeError: clampText(item.frame.reason, 200),
      rawHexPreview: clampText(item.frame.rawHexPreview, 128),
    };
  }
  return {
    capturedAt: new Date(item.at).toISOString(),
    dir: item.dir,
    format: item.frame.format,
    cmd: clampText(item.frame.cmd, 128),
    seq: item.frame.seq,
    resp: item.frame.resp,
    ack: item.frame.ack,
    packetTime: item.frame.packetTime,
    code: item.frame.code,
    error: clampText(item.frame.error, 400),
    compressed: item.frame.compressed,
    byteLength: item.frame.byteLength,
    url: safeUrl,
    envelope: item.frame.envelope,
    structure: item.frame.structure,
    body: item.frame.body,
  };
}

export function H5CommandDebugButton({
  frame,
  roleId,
}: {
  frame?: HTMLIFrameElement;
  roleId?: string;
}) {
  const isAdmin = useAuthStore((state) => state.user?.role === "admin");
  const [open, setOpen] = useState(false);
  const [capturing, setCapturing] = useState<boolean>(() =>
    loadSavedCapturing(),
  );
  const [autoSync, setAutoSync] = useState(true);
  const [tapAvailable, setTapAvailable] = useState(false);
  const [records, setRecords] = useState<CapturedCommand[]>([]);
  const nextIdRef = useRef(1);

  const sync = useH5DebugSync({
    enabled: isAdmin && autoSync,
    roleId,
  });
  const enqueueSyncRef = useRef(sync.enqueue);
  enqueueSyncRef.current = sync.enqueue;

  useEffect(() => {
    if (!isAdmin) return;
    saveCapturing(capturing);
  }, [capturing, isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    let attachedTap: H5WindowWithCmdTap["__xyzwCmdTap"] | null = null;

    const handleEntry = (entry: H5CmdTapEntry) => {
      const inspected = inspectH5CommandBytes(
        entry.bytes,
        entry.text !== undefined ? { text: entry.text } : undefined,
      );
      const id = nextIdRef.current++;
      const next: CapturedCommand = {
        id,
        dir: entry.dir,
        at: entry.at,
        url: entry.url,
        frame: inspected,
      };
      setRecords((prev) => [next, ...prev].slice(0, MAX_CAPTURED));
      if (!isNoiseFrame(inspected)) {
        enqueueSyncRef.current(toCaptureEntry(next));
      }
    };

    const syncTapAttachment = () => {
      const win = getSameOriginH5Window(frame) as H5WindowWithCmdTap | null;
      const tap = win?.__xyzwCmdTap ?? null;
      setTapAvailable(Boolean(tap));
      if (!capturing) {
        if (attachedTap) {
          attachedTap.setListener(null);
          attachedTap = null;
        }
        tap?.setListener(null);
        return;
      }
      if (tap && tap !== attachedTap) {
        attachedTap?.setListener(null);
        tap.setListener(handleEntry);
        attachedTap = tap;
      } else if (!tap) {
        attachedTap = null;
      }
    };

    syncTapAttachment();
    frame?.addEventListener("load", syncTapAttachment);
    const pollTimer = capturing
      ? window.setInterval(syncTapAttachment, 1500)
      : null;

    return () => {
      frame?.removeEventListener("load", syncTapAttachment);
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
      }
      attachedTap?.setListener(null);
      attachedTap = null;
    };
  }, [frame, capturing, isAdmin]);

  useEffect(() => {
    if (!open || !isAdmin) return;
    const win = getSameOriginH5Window(frame) as H5WindowWithCmdTap | null;
    setTapAvailable(Boolean(win?.__xyzwCmdTap));
  }, [open, frame, isAdmin]);

  if (!isAdmin) return null;

  const handleOpen = () => {
    setOpen(true);
    setCapturing(true);
  };

  return (
    <>
      <Button
        size="sm"
        variant={capturing ? "primary" : "ghost"}
        className="h-7 px-2 text-[11px]"
        onClick={handleOpen}
        aria-label="打开 H5 命令抓包调试面板"
      >
        <Bug className="h-3.5 w-3.5" />
        <span>调试</span>
        {records.length > 0 && (
          <span className="rounded-full bg-black/15 px-1.5 font-mono text-[10px] tabular-nums">
            {records.length}
          </span>
        )}
      </Button>

      <H5CommandDebugDialog
        open={open}
        onOpenChange={setOpen}
        tapAvailable={tapAvailable}
        capturing={capturing}
        onToggleCapturing={() => setCapturing((v) => !v)}
        autoSync={autoSync}
        onToggleAutoSync={setAutoSync}
        sync={sync}
        records={records}
        isNoiseFrame={isNoiseFrame}
        onClear={() => {
          setRecords([]);
          void sync.clearRemote();
        }}
      />
    </>
  );
}
