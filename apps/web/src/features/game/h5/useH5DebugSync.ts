import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AppendH5DebugCapturesRequest,
  H5DebugCaptureEntry,
} from "@xyzw/contracts";
import { apiFetch } from "@/lib/api-client";
import { compactDebugValue } from "./h5BonInspect";

const MAX_BATCH_ENTRIES = 12;
const MAX_BATCH_BYTES = 512 * 1024;
const MAX_SINGLE_ENTRY_BYTES = 384 * 1024;
const FLUSH_INTERVAL_MS = 900;

const STANDARD_COMPACT = {
  maxDepth: 20,
  maxArrayItems: 200,
  maxObjectKeys: 400,
  maxStringLen: 4000,
  maxNodes: 14_000,
};

const TIGHT_COMPACT = {
  maxDepth: 10,
  maxArrayItems: 40,
  maxObjectKeys: 80,
  maxStringLen: 1000,
  maxNodes: 5_000,
};

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function compactEnvelope(
  envelope: Record<string, unknown> | undefined,
  options: typeof STANDARD_COMPACT,
): Record<string, unknown> | undefined {
  if (!envelope) return undefined;
  const compacted = compactDebugValue(envelope, options);
  return compacted && typeof compacted === "object" && !Array.isArray(compacted)
    ? (compacted as Record<string, unknown>)
    : undefined;
}

export function fitEntryForTransport(
  entry: H5DebugCaptureEntry,
): H5DebugCaptureEntry {
  const standard: H5DebugCaptureEntry = {
    ...entry,
    ...(entry.envelope !== undefined
      ? { envelope: compactEnvelope(entry.envelope, STANDARD_COMPACT) }
      : {}),
    ...(entry.body !== undefined
      ? { body: compactDebugValue(entry.body, STANDARD_COMPACT) }
      : {}),
    ...(entry.structure !== undefined
      ? { structure: compactDebugValue(entry.structure, STANDARD_COMPACT) }
      : {}),
  };
  if (utf8ByteLength(JSON.stringify(standard)) <= MAX_SINGLE_ENTRY_BYTES) {
    return standard;
  }

  const { envelope: _droppedEnvelope, ...withoutEnvelope } = standard;
  if (
    utf8ByteLength(JSON.stringify(withoutEnvelope)) <= MAX_SINGLE_ENTRY_BYTES
  ) {
    return withoutEnvelope;
  }

  const tight: H5DebugCaptureEntry = {
    ...withoutEnvelope,
    ...(entry.body !== undefined
      ? { body: compactDebugValue(entry.body, TIGHT_COMPACT) }
      : {}),
    ...(entry.structure !== undefined
      ? { structure: compactDebugValue(entry.structure, TIGHT_COMPACT) }
      : {}),
  };
  if (utf8ByteLength(JSON.stringify(tight)) <= MAX_SINGLE_ENTRY_BYTES) {
    return tight;
  }

  const withoutBody: H5DebugCaptureEntry = {
    ...tight,
    body: "[truncated: oversized payload; see structure]",
  };
  if (utf8ByteLength(JSON.stringify(withoutBody)) <= MAX_SINGLE_ENTRY_BYTES) {
    return withoutBody;
  }

  return {
    ...withoutBody,
    structure: "[truncated: oversized structure]",
  };
}

export interface H5DebugSyncState {
  syncedCount: number;
  pendingCount: number;
  syncing: boolean;
  lastError: string | null;
  enqueue: (entry: H5DebugCaptureEntry) => void;
  flushNow: () => Promise<void>;
  clearRemote: () => Promise<void>;
  resetCounter: () => void;
}

export function useH5DebugSync(options: {
  enabled: boolean;
  roleId?: string;
}): H5DebugSyncState {
  const { enabled, roleId } = options;
  const queueRef = useRef<H5DebugCaptureEntry[]>([]);
  const flushingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  const roleIdRef = useRef(roleId);

  const [syncedCount, setSyncedCount] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  enabledRef.current = enabled;
  roleIdRef.current = roleId;

  const flushNow = useCallback(async () => {
    if (flushingRef.current || queueRef.current.length === 0) return;
    if (!enabledRef.current) return;

    flushingRef.current = true;
    setSyncing(true);
    try {
      while (queueRef.current.length > 0 && enabledRef.current) {
        const batch: H5DebugCaptureEntry[] = [];
        let batchBytes = 128;

        while (
          queueRef.current.length > 0 &&
          batch.length < MAX_BATCH_ENTRIES
        ) {
          const candidate = fitEntryForTransport(queueRef.current[0]!);
          const candidateBytes = utf8ByteLength(JSON.stringify(candidate)) + 2;
          if (batch.length > 0 && batchBytes + candidateBytes > MAX_BATCH_BYTES) {
            break;
          }
          queueRef.current.shift();
          batch.push(candidate);
          batchBytes += candidateBytes;
        }

        setPendingCount(queueRef.current.length);
        if (batch.length === 0) break;

        const payload: AppendH5DebugCapturesRequest = {
          ...(roleIdRef.current ? { roleId: roleIdRef.current } : {}),
          entries: batch,
        };
        await apiFetch<{ accepted: number; total: number }>(
          "/api/v1/admin/h5-debug/captures",
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        );
        setSyncedCount((prev) => prev + batch.length);
        setLastError(null);
      }
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : "同步抓包到后端失败";
      setLastError(msg);
    } finally {
      flushingRef.current = false;
      setSyncing(false);
      setPendingCount(queueRef.current.length);
    }
  }, []);

  const enqueue = useCallback(
    (entry: H5DebugCaptureEntry) => {
      if (!enabledRef.current) return;
      queueRef.current.push(entry);
      if (queueRef.current.length > 150) {
        queueRef.current.splice(0, queueRef.current.length - 150);
      }
      setPendingCount(queueRef.current.length);

      if (queueRef.current.length >= MAX_BATCH_ENTRIES) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        void flushNow();
        return;
      }

      if (timerRef.current === null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          void flushNow();
        }, FLUSH_INTERVAL_MS);
      }
    },
    [flushNow],
  );

  const clearRemote = useCallback(async () => {
    queueRef.current = [];
    setPendingCount(0);
    try {
      await apiFetch<{ cleared: number }>("/api/v1/admin/h5-debug/captures", {
        method: "DELETE",
      });
      setSyncedCount(0);
      setLastError(null);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "清空后端记录失败";
      setLastError(msg);
    }
  }, []);

  const resetCounter = useCallback(() => {
    setSyncedCount(0);
    setLastError(null);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return {
    syncedCount,
    pendingCount,
    syncing,
    lastError,
    enqueue,
    flushNow,
    clearRemote,
    resetCounter,
  };
}
