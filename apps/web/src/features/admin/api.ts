import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import {
  AccessPolicySchema,
  AdminResetPasswordResponseSchema,
  EditReleaseSchema,
  GameAssetChangeSchema,
  GameAssetCleanupRequestSchema,
  GameAssetCleanupSchema,
  GameAssetDiffSchema,
  GameAssetImportSchema,
  GameAssetJobSchema,
  GameAssetMappingSchema,
  GameAssetRemoteSyncRequestSchema,
  GameAssetRevisionSchema,
  GameAssetStateSchema,
  GameAssetUpstreamSchema,
  GameAssetVerifySchema,
  GameFileCacheEntrySchema,
  GameFileCacheParamsSchema,
  GameFileCacheRefreshSchema,
  GameFileCacheStateSchema,
  ManagedReleaseListSchema,
  ManagedReleaseSchema,
  NotificationConfirmationListSchema,
  ReleaseVersionSchema,
  SystemSchedulesSchema,
  UpdateSystemSchedulesRequestSchema,
  type AccessCodeItem,
  type AccessPolicy,
  type AdminResetPasswordResponse,
  type UpdateAccessPolicyRequest,
  type UpdateSystemSchedulesRequest,
  type AdminSystemStatusSchema,
  type AdminTaskLogsSchema,
  type AdminUserSummary,
  type BroadcastRequestSchema,
  type ChangelogEntry,
  type CodeBatchType,
  type ContactSchema,
  type FeedbackTicket,
  type GameAssetCleanup,
  type GameAssetJob,
  type GameAssetRemoteSyncRequest,
  type GameAssetState,
  type GameAssetUpstream,
  type GameFileCacheEntry,
  type GameFileCacheName,
  type GameFileCacheRefresh,
  type GenerateAccessCodesRequest,
  type MaintenanceConfig,
  type ReplyFeedbackRequest,
  type UpdateAdminUserRequest,
} from "@xyzw/contracts";
import { ApiClientError, apiFetch, refreshSessionSingleFlight } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";

export interface UpdateMaintenancePayload {
  enabled: boolean;
  title: string;
  message: string;
  estimatedEndAt: string | null;
}

export type BroadcastPayload = z.infer<typeof BroadcastRequestSchema>;
export type WechatContact = z.infer<typeof ContactSchema>;
export type AdminTaskLogItem = z.infer<
  typeof AdminTaskLogsSchema
>["items"][number];
export type AdminSystemStatus = z.infer<typeof AdminSystemStatusSchema>;

export function useUpdateAdminUserMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      userId,
      payload,
    }: {
      userId: string;
      payload: UpdateAdminUserRequest;
    }) =>
      apiFetch<AdminUserSummary>(
        `/api/v1/admin/users/${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        }
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminUsers });
    },
  });
}

export function useAdminInvitesQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminInvites,
    queryFn: () =>
      apiFetch<{ items: AccessCodeItem[] }>("/api/v1/admin/invites"),
    enabled,
    retry: false,
  });
}

export function useAdminActivationCodesQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminActivationCodes,
    queryFn: () =>
      apiFetch<{ items: AccessCodeItem[] }>("/api/v1/admin/activation-codes"),
    enabled,
    retry: false,
  });
}

export function useGenerateAccessCodesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: GenerateAccessCodesRequest) => {
      const endpoint =
        payload.type === "invite"
          ? "/api/v1/admin/invites"
          : "/api/v1/admin/activation-codes";
      return apiFetch<{ items: AccessCodeItem[] }>(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey:
          variables.type === "invite"
            ? queryKeys.adminInvites
            : queryKeys.adminActivationCodes,
      });
    },
  });
}

export function useRevokeAccessCodeMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      codeId,
      type,
    }: {
      codeId: string;
      type: CodeBatchType;
    }) => {
      const base =
        type === "invite"
          ? "/api/v1/admin/invites"
          : "/api/v1/admin/activation-codes";
      return apiFetch<AccessCodeItem>(
        `${base}/${encodeURIComponent(codeId)}/revoke`,
        {
          method: "POST",
        }
      );
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey:
          variables.type === "invite"
            ? queryKeys.adminInvites
            : queryKeys.adminActivationCodes,
      });
    },
  });
}

export function useAdminFeedbackQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminFeedback,
    queryFn: () =>
      apiFetch<{ items: FeedbackTicket[] }>("/api/v1/admin/feedback"),
    enabled,
    retry: false,
  });
}

export function useReplyFeedbackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      ticketId,
      payload,
    }: {
      ticketId: string;
      payload: ReplyFeedbackRequest;
    }) =>
      apiFetch<FeedbackTicket>(
        `/api/v1/admin/feedback/${encodeURIComponent(ticketId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        }
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminFeedback });
      void queryClient.invalidateQueries({ queryKey: queryKeys.myFeedback });
    },
  });
}

export function useAdminMaintenanceQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminMaintenance,
    queryFn: () => apiFetch<MaintenanceConfig>("/api/v1/admin/maintenance"),
    enabled,
    retry: false,
  });
}

export function useUpdateMaintenanceMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateMaintenancePayload) =>
      apiFetch<MaintenanceConfig>("/api/v1/admin/maintenance", {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.adminMaintenance,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.maintenance });
      void queryClient.invalidateQueries({ queryKey: queryKeys.systemHealth });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.adminSystemStatus,
      });
    },
  });
}

export type ManagedRelease = z.infer<typeof ManagedReleaseSchema>;
export type EditReleasePayload = z.infer<typeof EditReleaseSchema>;
export type NotificationConfirmationList = z.infer<
  typeof NotificationConfirmationListSchema
>;
export type GameAssetDiff = z.infer<typeof GameAssetDiffSchema>;

export function useBroadcastChangelogMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: BroadcastPayload) =>
      apiFetch<ChangelogEntry>("/api/v1/admin/changelog/broadcast", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.announcements });
      void queryClient.invalidateQueries({ queryKey: queryKeys.changelogs });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminReleases });
    },
  });
}

export function useAdminSystemSchedulesQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminSystemSchedules,
    queryFn: async () => {
      const raw = await apiFetch<unknown>("/api/v1/admin/system-schedules", {
        cache: "no-store",
      });
      return SystemSchedulesSchema.parse(raw);
    },
    enabled,
    retry: false,
  });
}

export function useUpdateAdminSystemSchedulesMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: UpdateSystemSchedulesRequest) => {
      const body = UpdateSystemSchedulesRequestSchema.parse(payload);
      const raw = await apiFetch<unknown>("/api/v1/admin/system-schedules", {
        method: "PUT",
        body: JSON.stringify(body),
        cache: "no-store",
      });
      return SystemSchedulesSchema.parse(raw);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.adminSystemSchedules,
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.systemTaskSchedules,
      });
    },
  });
}

export function useAdminReleasesQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminReleases,
    queryFn: async () => {
      const raw = await apiFetch<unknown>("/api/v1/admin/changelog", {
        cache: "no-store",
      });
      return ManagedReleaseListSchema.parse(raw);
    },
    enabled,
    retry: false,
  });
}

export function useEditReleaseMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      payload,
    }: {
      id: string;
      payload: EditReleasePayload;
    }): Promise<ManagedRelease> => {
      const body = EditReleaseSchema.parse(payload);
      const raw = await apiFetch<unknown>(
        `/api/v1/admin/changelog/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          body: JSON.stringify(body),
          cache: "no-store",
        }
      );
      return ManagedReleaseSchema.parse(raw);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminReleases });
      void queryClient.invalidateQueries({ queryKey: queryKeys.announcements });
      void queryClient.invalidateQueries({ queryKey: queryKeys.changelogs });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
    },
  });
}

export function useWithdrawReleaseMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      expectedUpdatedAt,
    }: {
      id: string;
      expectedUpdatedAt: string;
    }): Promise<ManagedRelease> => {
      const body = ReleaseVersionSchema.parse({ expectedUpdatedAt });
      const raw = await apiFetch<unknown>(
        `/api/v1/admin/changelog/${encodeURIComponent(id)}/withdraw`,
        {
          method: "POST",
          body: JSON.stringify(body),
          cache: "no-store",
        }
      );
      return ManagedReleaseSchema.parse(raw);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.adminReleases });
      void queryClient.invalidateQueries({ queryKey: queryKeys.announcements });
      void queryClient.invalidateQueries({ queryKey: queryKeys.changelogs });
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
    },
  });
}

export async function fetchReleaseConfirmations(
  id: string,
  cursor?: string,
  signal?: AbortSignal
): Promise<NotificationConfirmationList> {
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const raw = await apiFetch<unknown>(
    `/api/v1/admin/changelog/${encodeURIComponent(id)}/confirmations${qs}`,
    { cache: "no-store", signal }
  );
  return NotificationConfirmationListSchema.parse(raw);
}

/* ==================== H5 Shared Game Assets Admin (S4) ==================== */

export async function fetchAdminGameAssetsState(
  signal?: AbortSignal
): Promise<GameAssetState> {
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets", {
    cache: "no-store",
    signal,
  });
  return GameAssetStateSchema.parse(raw);
}

export function useAdminGameAssetsQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminGameAssets,
    queryFn: ({ signal }) => fetchAdminGameAssetsState(signal),
    enabled,
    retry: false,
  });
}

const fileCachePath = "/api/v1/admin/game-assets/file-cache";

export async function fetchAdminGameFileCache(signal?: AbortSignal) {
  return GameFileCacheStateSchema.parse(
    await apiFetch(fileCachePath, { cache: "no-store", signal }),
  );
}

export async function refreshAdminGameFileCache(
  target: GameFileCacheRefresh["target"],
) {
  const body = GameFileCacheRefreshSchema.parse({ target });
  return GameFileCacheStateSchema.parse(
    await apiFetch(fileCachePath + "/refresh", {
      method: "POST",
      cache: "no-store",
      body: JSON.stringify(body),
    }),
  );
}

export async function fetchAdminGameCacheFile(
  name: GameFileCacheName,
  entry: GameFileCacheEntry,
) {
  GameFileCacheParamsSchema.parse({ name });
  GameFileCacheEntrySchema.parse(entry);
  const request = () =>
    fetch(`${fileCachePath}/${name}/download?sha256=${entry.sha256}`, {
      credentials: "include",
      cache: "no-store",
      redirect: "error",
      headers: { Accept: "application/octet-stream, application/json" },
    });
  let res = await request();
  if (res.status === 401 && (await refreshSessionSingleFlight()))
    res = await request();
  if (!res.ok) {
    const stale = res.status === 409 || res.status === 404;
    throw new ApiClientError(
      stale
        ? "缓存已变更或损坏，请检查状态后重试"
        : "无法下载缓存文件，请检查管理员会话后重试",
      { status: res.status, code: stale ? "CONFLICT" : "INTERNAL_ERROR" },
    );
  }
  const invalid = () =>
    new ApiClientError("缓存文件校验失败，已取消下载", {
      status: res.status,
      code: "INVALID_DOWNLOAD",
    });
  if (
    res.status !== 200 ||
    res.headers.get("content-type")?.split(";")[0] !==
      "application/octet-stream"
  )
    throw invalid();
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength !== entry.bytes) throw invalid();
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (
      Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("") !==
      entry.sha256
    )
      throw invalid();
  }
  return new Blob([bytes], { type: "application/octet-stream" });
}

export async function fetchAdminGameAssetDiff(
  releaseId: string,
  signal?: AbortSignal
): Promise<GameAssetDiff> {
  const raw = await apiFetch<unknown>(
    `/api/v1/admin/game-assets/diff?releaseId=${encodeURIComponent(releaseId)}`,
    { cache: "no-store", signal }
  );
  return GameAssetDiffSchema.parse(raw);
}

export async function startAdminGameAssetImport(
  sourceId: string
): Promise<GameAssetJob> {
  const body = GameAssetImportSchema.parse({ sourceId });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/imports", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetJobSchema.parse(raw);
}

export async function fetchAdminGameAssetJob(
  jobId: string,
  signal?: AbortSignal
): Promise<GameAssetJob> {
  const raw = await apiFetch<unknown>(
    `/api/v1/admin/game-assets/jobs/${encodeURIComponent(jobId)}`,
    { cache: "no-store", signal }
  );
  return GameAssetJobSchema.parse(raw);
}

export async function cancelAdminGameAssetJob(
  jobId: string
): Promise<GameAssetJob> {
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/jobs/cancel", {
    method: "POST",
    body: JSON.stringify({ jobId }),
    cache: "no-store",
  });
  return GameAssetJobSchema.parse(raw);
}

export async function startAdminGameAssetVerify(
  releaseId: string,
  repair: boolean
): Promise<GameAssetJob> {
  const body = GameAssetVerifySchema.parse({ releaseId, repair });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/verify", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetJobSchema.parse(raw);
}

export async function publishAdminGameAssetRelease(
  releaseId: string,
  revision: number
): Promise<GameAssetState> {
  const body = GameAssetChangeSchema.parse({ releaseId, revision });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/publish", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetStateSchema.parse(raw);
}

export async function revokeAdminGameAssetRelease(
  releaseId: string,
  revision: number
): Promise<GameAssetState> {
  const body = GameAssetChangeSchema.parse({ releaseId, revision });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/revoke", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetStateSchema.parse(raw);
}

export async function rollbackAdminGameAssetRelease(
  revision: number
): Promise<GameAssetState> {
  const body = GameAssetRevisionSchema.parse({ revision });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/rollback", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetStateSchema.parse(raw);
}

export async function toggleAdminGameAssetMapping(
  revision: number,
  enabled: boolean
): Promise<GameAssetState> {
  const body = GameAssetMappingSchema.parse({ revision, enabled });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/mapping", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetStateSchema.parse(raw);
}

export async function toggleAdminGameAssetVariants(
  revision: number,
  variantsEnabled: boolean
): Promise<GameAssetState> {
  const body = GameAssetMappingSchema.parse({ revision, variantsEnabled });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/mapping", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetStateSchema.parse(raw);
}

export async function fetchAdminGameAssetsUpstream(
  signal?: AbortSignal
): Promise<GameAssetUpstream> {
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/upstream", {
    cache: "no-store",
    signal,
  });
  return GameAssetUpstreamSchema.parse(raw);
}

export async function startAdminGameAssetRemoteSync(
  input: GameAssetRemoteSyncRequest
): Promise<GameAssetJob> {
  const body = GameAssetRemoteSyncRequestSchema.parse(input);
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/sync", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetJobSchema.parse(raw);
}

export async function previewAdminGameAssetCleanup(
  signal?: AbortSignal
): Promise<GameAssetCleanup> {
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/cleanup", {
    cache: "no-store",
    signal,
  });
  return GameAssetCleanupSchema.parse(raw);
}

export async function executeAdminGameAssetCleanup(
  planId: string
): Promise<GameAssetCleanup> {
  const body = GameAssetCleanupRequestSchema.parse({ planId });
  const raw = await apiFetch<unknown>("/api/v1/admin/game-assets/cleanup", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return GameAssetCleanupSchema.parse(raw);
}

export function useAdminWechatContactsQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminWechatContacts,
    queryFn: () =>
      apiFetch<{ items: WechatContact[] }>("/api/v1/admin/wechat-contacts"),
    enabled,
    retry: false,
  });
}

export function useSaveWechatContactsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (items: WechatContact[]) =>
      apiFetch<{ items: WechatContact[] }>("/api/v1/admin/wechat-contacts", {
        method: "PUT",
        body: JSON.stringify({ items }),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.adminWechatContacts, data);
    },
  });
}

export function useAdminTaskLogsQuery(enabled: boolean, roleId?: string) {
  const qs = roleId ? `?roleId=${encodeURIComponent(roleId)}` : "";
  return useQuery({
    queryKey: queryKeys.adminTaskLogs(roleId),
    queryFn: () =>
      apiFetch<{ items: AdminTaskLogItem[] }>(`/api/v1/admin/task-logs${qs}`),
    enabled,
    retry: false,
  });
}

export function useAdminSystemStatusQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminSystemStatus,
    queryFn: () => apiFetch<AdminSystemStatus>("/api/v1/admin/system-status"),
    enabled,
    retry: false,
  });
}

export function useSystemAccessPolicyQuery() {
  return useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: async () =>
      AccessPolicySchema.parse(
        await apiFetch<unknown>("/api/v1/system/access-policy")
      ),
    staleTime: 30_000,
    retry: false,
  });
}

export function useAdminAccessPolicyQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.adminAccessPolicy,
    queryFn: async () =>
      AccessPolicySchema.parse(
        await apiFetch<unknown>("/api/v1/admin/access-policy")
      ),
    enabled,
    retry: false,
  });
}

export function useUpdateAccessPolicyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: UpdateAccessPolicyRequest) =>
      AccessPolicySchema.parse(
        await apiFetch<unknown>("/api/v1/admin/access-policy", {
          method: "PUT",
          body: JSON.stringify(payload),
        })
      ),
    onSuccess: (data: AccessPolicy) => {
      queryClient.setQueryData(queryKeys.adminAccessPolicy, data);
      queryClient.setQueryData(queryKeys.accessPolicy, data);
    },
  });
}

export function useAdminResetPasswordMutation() {
  return useMutation({
    mutationFn: async (userId: string): Promise<AdminResetPasswordResponse> =>
      AdminResetPasswordResponseSchema.parse(
        await apiFetch<unknown>(
          `/api/v1/admin/users/${encodeURIComponent(userId)}/reset-password`,
          {
            method: "POST",
          }
        )
      ),
  });
}
