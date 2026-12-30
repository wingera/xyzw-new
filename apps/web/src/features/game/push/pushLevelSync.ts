import { useQuery, type QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";

export interface SyncedPushLevel {
  level: number;
  syncedAtMs: number;
}

export interface PushLevelResponseLike {
  level?: number | null;
  executedAt?: string | null;
}

export interface PushStatusLike {
  running: boolean;
  level: number | null;
  run?: {
    startedAt?: string | null;
    finishedAt?: string | null;
  } | null;
}

export function extractSyncedPushLevel(
  response: PushLevelResponseLike | null | undefined,
  nowMs = Date.now()
): SyncedPushLevel | null {
  if (
    !response ||
    typeof response.level !== "number" ||
    !Number.isInteger(response.level) ||
    response.level < 0
  ) {
    return null;
  }
  const parsedAt = response.executedAt
    ? Date.parse(response.executedAt)
    : Number.NaN;
  return {
    level: response.level,
    syncedAtMs: Number.isFinite(parsedAt) ? parsedAt : nowMs,
  };
}

export function recordSyncedPushLevel(
  queryClient: QueryClient,
  roleId: string,
  response: PushLevelResponseLike | null | undefined
): SyncedPushLevel | null {
  const next = extractSyncedPushLevel(response);
  if (!next) return null;
  queryClient.setQueryData<SyncedPushLevel>(
    queryKeys.gamePushSyncedLevel(roleId),
    next
  );
  return next;
}

export function useSyncedPushLevel(roleId: string): SyncedPushLevel | null {
  const query = useQuery<SyncedPushLevel | null>({
    queryKey: queryKeys.gamePushSyncedLevel(roleId),
    queryFn: () => null,
    enabled: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return query.data ?? null;
}

/**
 * Resolves the stage number shown in the push console without discarding live
 * `actionId: "level"` reads or reverting fresher post-run progress.
 */
export function resolveDisplayedPushLevel(
  pushStatus: PushStatusLike | null | undefined,
  syncedLevel: SyncedPushLevel | null | undefined
): number | null {
  const statusLevel =
    typeof pushStatus?.level === "number" && Number.isInteger(pushStatus.level)
      ? pushStatus.level
      : null;

  if (pushStatus?.running && statusLevel !== null) {
    return statusLevel;
  }

  if (syncedLevel) {
    if (statusLevel === null) {
      return syncedLevel.level;
    }
    const runTimestamp =
      pushStatus?.run?.finishedAt ?? pushStatus?.run?.startedAt;
    const runMs = runTimestamp ? Date.parse(runTimestamp) : Number.NaN;
    if (!Number.isFinite(runMs) || syncedLevel.syncedAtMs >= runMs) {
      return syncedLevel.level;
    }
  }

  return statusLevel ?? syncedLevel?.level ?? null;
}
