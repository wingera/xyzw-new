import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { recordSyncedPushLevel } from "@/features/game/push/pushLevelSync";
import {
  ConfirmLineupApplicationSchema,
  LineupApplicationReceiptSchema,
} from "@xyzw/contracts";
import type { z } from "zod";
import type {
  ActionResponseSchema,
  AllianceHint,
  AllianceName,
  ApiErrorBody,
  ApplyLineupRequest,
  AuthorizedRolesSchema,
  CampPreview,
  CampPreviewRequest,
  CampRecords,
  CampRecordsRequest,
  CampStrategy,
  CampStrategyPreview,
  CampStrategyPreviewRequest,
  CampStrategyRecord,
  CloudLineup,
  CreateLineupSchema,
  DuelSummary,
  GameContacts,
  GameContactsRequest,
  GameOperation,
  GameOperationExecute,
  GameOperationKind,
  GameOperationOptions,
  GameOperationOptionsRequest,
  GameOperationPreview,
  GameOperationReady,
  GameOperationReceipt,
  H5Context,
  H5IdentityQuery,
  H5LaunchRequestSchema,
  H5SessionBootstrap,
  LineupAssetDiff,
  LineupPreview,
  LineupPreviewRequest,
  LineupReview,
  MonthlyReports,
  MonthlyReportsQuery,
  PeachLineup,
  PeachLineupRequest,
  PeachLive,
  PushLineupPreview,
  PushLineupPreviewRequest,
  PushLineupRecord,
  PushLineups,
  PushLogCategory,
  PushLogEntry,
  PushLogs,
  PushLogsQuery,
  PushStatusSchema,
  Ranking,
  RankingRequest,
  Report,
  ReportListItemSchema,
  ReportModeSchema,
  ResourceAction,
  ResourceBatch,
  ResourceBatchReason,
  ResourceBatchStart,
  ResourceBatchVerification,
  ResourceLogsQuery,
  ResourceLogsSchema,
  ResourcesSchema,
  RoleAction,
  RoleSummary,
  SaltAlliances,
  SaltAlliancesRequest,
  SaltGroups,
  SaltGroupsRequest,
  TeamSnapshot,
  UpdateCampStrategy,
  UpdatePushLineups,
  WarDate,
  BatchResource,
} from "@xyzw/contracts";
import {
  ApplyLineupRequestSchema,
  CAMP_DAILY_LIMIT,
  CAMP_ROUND_LIMIT,
  CampPreviewRequestSchema,
  CampPreviewSchema,
  CampRecordsRequestSchema,
  CampRecordsSchema,
  CampStrategyPreviewRequestSchema,
  CampStrategyPreviewSchema,
  CampStrategyRecordSchema,
  CampStrategySchema,
  DuelImageParamsSchema,
  DuelImageSchema,
  GameContactsRequestSchema,
  GameContactsSchema,
  GameOperationExecuteSchema,
  GameOperationListSchema,
  GameOperationOptionsRequestSchema,
  GameOperationOptionsSchema,
  GameOperationParamsSchema,
  GameOperationPreviewRequestSchema,
  GameOperationPreviewSchema,
  GameOperationReceiptSchema,
  GameOperationVerificationSchema,
  GameOperationVerifyRequestSchema,
  H5ClosedSchema,
  H5ContextSchema,
  H5FeaturesSchema,
  H5IdentitySchema,
  H5LaunchSchema,
  H5PresetSchema,
  H5SessionBootstrapSchema,
  H5StatusSchema,
  LineupPreviewRequestSchema,
  LineupPreviewSchema,
  LineupReviewSchema,
  LineupsSchema,
  MonthlyReportsQuerySchema,
  MonthlyReportsSchema,
  PeachLineupRequestSchema,
  PeachLineupSchema,
  PeachLiveRequestSchema,
  PeachLiveSchema,
  PushLineupPreviewRequestSchema,
  PushLineupPreviewSchema,
  PushLineupRecordSchema,
  PushLineupsSchema,
  PushLogsQuerySchema,
  PushLogsSchema,
  RankingRequestSchema,
  RankingSchema,
  ResourceActionSchema,
  ResourceBatchControlSchema,
  ResourceBatchLookupSchema,
  ResourceBatchParamsSchema,
  ResourceBatchQuerySchema,
  ResourceBatchSchema,
  ResourceBatchStartSchema,
  ResourceBatchVerificationSchema,
  ResourceLogsQuerySchema,
  ResourceLogsSchema as ResourceLogsRuntimeSchema,
  ResourcesSchema as ResourcesRuntimeSchema,
  RoleActionSchema,
  SaltAlliancesRequestSchema,
  SaltAlliancesSchema,
  SaltGroupsRequestSchema,
  SaltGroupsSchema,
  SwitchServerSchema,
  TeamsSchema,
  UpdateCampStrategySchema,
  UpdatePushLineupsSchema,
} from "@xyzw/contracts";
import {
  ApiClientError,
  apiFetch,
  refreshSessionSingleFlight,
} from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { writeCachedRoleResources } from "@/features/tokens/roleResourceCache";
import {
  isValidWarMonth,
  validateBattleReportDetail,
  validateBattleReportsList,
  type BattleReportDetailExpectation,
} from "@/features/game/warAnalytics";
import {
  isSvgContentType,
  parseSafeSvgFilename,
  triggerSvgDownload,
  validateRankingResponse,
} from "@/features/game/rankings";

export type ResourcesResponse = z.infer<typeof ResourcesSchema>;
export type ResourceLogsResponse = z.infer<typeof ResourceLogsSchema>;
export type TeamsResponse = z.infer<typeof TeamsSchema>;
export type CreateLineupPayload = z.infer<typeof CreateLineupSchema>;
export type H5LaunchRequest = NonNullable<z.infer<typeof H5LaunchRequestSchema>>;
export type H5Preset = z.infer<typeof H5PresetSchema>;
export type { H5Context, H5SessionBootstrap };
export type PushStatus = z.infer<typeof PushStatusSchema>;
export type ActionResponse = z.infer<typeof ActionResponseSchema>;
export type ReportMode = z.infer<typeof ReportModeSchema>;
export type ReportListItem = z.infer<typeof ReportListItemSchema>;
export type AuthorizedRolesResponse = z.infer<typeof AuthorizedRolesSchema>;
export type H5FeaturesResponse = z.infer<typeof H5FeaturesSchema>;
export type H5FeatureItem = H5FeaturesResponse["items"][number];
export type MonthlyReportsResponse = z.infer<typeof MonthlyReportsSchema>;
export type {
  AllianceHint,
  AllianceName,
  ApplyLineupRequest,
  BatchResource,
  CampPreview,
  CampPreviewRequest,
  CampRecords,
  CampRecordsRequest,
  CampStrategy,
  CampStrategyPreview,
  CampStrategyPreviewRequest,
  CampStrategyRecord,
  DuelSummary,
  GameContacts,
  GameContactsRequest,
  GameOperation,
  GameOperationExecute,
  GameOperationKind,
  GameOperationOptions,
  GameOperationOptionsRequest,
  GameOperationPreview,
  GameOperationReady,
  GameOperationReceipt,
  LineupAssetDiff,
  LineupPreview,
  LineupPreviewRequest,
  LineupReview,
  MonthlyReports,
  MonthlyReportsQuery,
  PeachLineup,
  PeachLineupRequest,
  PeachLive,
  PushLineupPreview,
  PushLineupPreviewRequest,
  PushLineupRecord,
  PushLineups,
  PushLogCategory,
  PushLogEntry,
  PushLogs,
  PushLogsQuery,
  Ranking,
  RankingRequest,
  ResourceAction,
  ResourceBatch,
  ResourceBatchReason,
  ResourceBatchStart,
  ResourceBatchVerification,
  SaltAlliances,
  SaltAlliancesRequest,
  SaltGroups,
  SaltGroupsRequest,
  UpdateCampStrategy,
  UpdatePushLineups,
  WarDate,
};
export {
  ApplyLineupRequestSchema,
  CAMP_DAILY_LIMIT,
  CAMP_ROUND_LIMIT,
  CampStrategySchema,
  LineupPreviewRequestSchema,
  LineupPreviewSchema,
  LineupReviewSchema,
  PushLineupsSchema,
  RankingRequestSchema,
  RankingSchema,
  ResourceActionSchema,
  ResourceBatchLookupSchema,
  ResourceBatchParamsSchema,
  ResourceBatchQuerySchema,
  ResourceBatchSchema,
  ResourceBatchStartSchema,
  ResourceBatchVerificationSchema,
  TeamsSchema,
};

const roleGameBase = (roleId: string) =>
  `/api/v1/game/roles/${encodeURIComponent(roleId)}`;

export function useRoleResourcesQuery(roleId: string, enabled = false) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: queryKeys.gameResources(roleId),
    queryFn: async ({ signal }) => {
      const data = ResourcesRuntimeSchema.parse(
        await apiFetch<unknown>(`${roleGameBase(roleId)}/resources/refresh`, {
          method: "POST",
          body: JSON.stringify({}),
          cache: "no-store",
          signal,
        })
      );
      writeCachedRoleResources(roleId, data);
      queryClient.setQueryData<{ items: RoleSummary[] }>(
        queryKeys.roles,
        (prev) => {
          if (!prev) return prev;
          return {
            items: prev.items.map((item) =>
              item.id === roleId ? { ...item, lastResources: data } : item
            ),
          };
        }
      );
      return data;
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export async function fetchRoleResourceLogsPageRaw(
  roleId: string,
  query?: ResourceLogsQuery,
  signal?: AbortSignal
): Promise<unknown> {
  const parsed = ResourceLogsQuerySchema.parse(query ?? {});
  const qs = new URLSearchParams();
  if (parsed.date) qs.set("date", parsed.date);
  if (parsed.key) qs.set("key", parsed.key);
  if (parsed.page) qs.set("page", parsed.page);
  if (parsed.pageSize) qs.set("pageSize", parsed.pageSize);
  if (parsed.anchor) qs.set("anchor", parsed.anchor);
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return apiFetch<unknown>(`${roleGameBase(roleId)}/resource-logs${suffix}`, {
    cache: "no-store",
    signal,
  });
}

export async function fetchRoleResourceLogsPage(
  roleId: string,
  query?: ResourceLogsQuery,
  signal?: AbortSignal
): Promise<ResourceLogsResponse> {
  return ResourceLogsRuntimeSchema.parse(
    await fetchRoleResourceLogsPageRaw(roleId, query, signal)
  );
}

export function useRoleResourceLogsQuery(
  roleId: string,
  enabled = false,
  query?: ResourceLogsQuery
) {
  return useQuery({
    queryKey: [
      ...queryKeys.gameResourceLogs(roleId),
      query?.date ?? "",
      query?.key ?? "",
      query?.page ?? "1",
      query?.pageSize ?? "",
      query?.anchor ?? "",
    ] as const,
    queryFn: ({ signal }) => fetchRoleResourceLogsPage(roleId, query, signal),
    enabled,
    retry: false,
  });
}

export function useCurrentLineupsQuery(roleId: string, enabled = false) {
  return useQuery({
    queryKey: queryKeys.gameCurrentLineups(roleId),
    queryFn: async ({ signal }) =>
      TeamsSchema.parse(
        await apiFetch<unknown>(`${roleGameBase(roleId)}/lineups/current`, {
          cache: "no-store",
          signal,
        })
      ),
    enabled,
    retry: false,
  });
}

export function useCloudLineupsQuery(roleId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.gameCloudLineups(roleId),
    queryFn: async ({ signal }) =>
      LineupsSchema.parse(
        await apiFetch<unknown>(`${roleGameBase(roleId)}/lineups`, {
          cache: "no-store",
          signal,
        })
      ),
    enabled,
    retry: false,
  });
}

export function useCreateCloudLineupMutation(roleId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateLineupPayload) =>
      apiFetch<CloudLineup>(`${roleGameBase(roleId)}/lineups`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.gameCloudLineups(roleId),
      });
    },
  });
}

export function useRenameCloudLineupMutation(roleId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      apiFetch<CloudLineup>(
        `${roleGameBase(roleId)}/lineups/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ name }),
        }
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.gameCloudLineups(roleId),
      });
    },
  });
}

export function useDeleteCloudLineupMutation(roleId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ deleted: true }>(
        `${roleGameBase(roleId)}/lineups/${encodeURIComponent(id)}`,
        {
          method: "DELETE",
        }
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.gameCloudLineups(roleId),
      });
    },
  });
}

export async function previewCloudLineupRaw(
  roleId: string,
  lineupId: string,
  request: LineupPreviewRequest,
  signal?: AbortSignal
): Promise<unknown> {
  const payload = LineupPreviewRequestSchema.parse(request);
  return apiFetch<unknown>(
    `${roleGameBase(roleId)}/lineups/${encodeURIComponent(lineupId)}/preview`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      cache: "no-store",
      signal,
    }
  );
}

export async function applyCloudLineupRaw(
  roleId: string,
  lineupId: string,
  request: NonNullable<ApplyLineupRequest>,
  signal?: AbortSignal
): Promise<unknown> {
  const payload = ApplyLineupRequestSchema.parse(request);
  return apiFetch<unknown>(
    `${roleGameBase(roleId)}/lineups/${encodeURIComponent(lineupId)}/apply`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      cache: "no-store",
      signal,
    }
  );
}

export async function submitCloudLineupApplication(
  roleId: string,
  lineupId: string,
  requestId: string,
  request: ApplyLineupRequest,
  signal: AbortSignal,
) {
  const body = ConfirmLineupApplicationSchema.parse({ ...request, requestId });
  const raw = await apiFetch<unknown>(
    `${roleGameBase(roleId)}/lineups/${encodeURIComponent(lineupId)}/applications`,
    { method: "POST", body: JSON.stringify(body), signal, cache: "no-store" },
  );
  const receipt = LineupApplicationReceiptSchema.parse(raw);
  if (receipt.roleId !== roleId || receipt.lineupId !== lineupId ||
      receipt.requestId !== requestId || receipt.updatedAt !== request.preview.expectedUpdatedAt ||
      receipt.teamId !== request.expected.teamId || receipt.restoreAssets !== (request.restoreAssets ?? false))
    throw new Error("阵容执行回执与本次选择不一致，请按原请求号查询。");
  return receipt;
}

export async function fetchCloudLineupApplication(roleId: string, requestId: string) {
  const raw = await apiFetch<unknown>(
    `${roleGameBase(roleId)}/lineups/applications/${encodeURIComponent(requestId)}`,
    { cache: "no-store" },
  );
  const receipt = LineupApplicationReceiptSchema.parse(raw);
  if (receipt.roleId !== roleId || receipt.requestId !== requestId)
    throw new Error("阵容回执与当前角色或请求号不一致。");
  return receipt;
}

export function useApplyCloudLineupMutation(roleId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      expected,
      restoreAssets,
      preview,
    }: {
      id: string;
      expected: TeamSnapshot;
      restoreAssets?: boolean;
      preview: ApplyLineupRequest["preview"];
    }) => {
      const body = ApplyLineupRequestSchema.parse({
        expected,
        restoreAssets,
        preview,
      });
      const raw = await apiFetch<unknown>(
        `${roleGameBase(roleId)}/lineups/${encodeURIComponent(id)}/apply`,
        {
          method: "POST",
          body: JSON.stringify(body),
          cache: "no-store",
        }
      );
      return TeamsSchema.parse(raw);
    },
    onSuccess: (teams) => {
      queryClient.setQueryData(queryKeys.gameCurrentLineups(roleId), teams);
    },
  });
}

export function useH5FeaturesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.gameH5Features,
    enabled,
    queryFn: async ({ signal }) =>
      H5FeaturesSchema.parse(
        await apiFetch<unknown>("/api/v1/game/h5/features", {
          signal,
          cache: "no-store",
        })
      ),
    staleTime: 60_000,
    retry: false,
  });
}

export function useH5StatusQuery(roleId: string) {
  return useQuery({
    queryKey: ["game", roleId, "h5", "status"],
    queryFn: async ({ signal }) => H5StatusSchema.parse(
      await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/status`, { signal, cache: "no-store" })
    ),
    staleTime: 0,
    refetchInterval: (query) =>
      ["busy", "paused"].includes(query.state.data?.state ?? "") ? 5000 : false,
    retry: false,
  });
}

export function useH5IdentityQuery(roleId: string, selection: H5IdentityQuery, enabled = true) {
  return useQuery({
    queryKey: ["game", roleId, "h5", "identity", selection],
    enabled,
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams();
      if (selection.binId) query.set("binId", selection.binId);
      if (selection.candidateId) query.set("candidateId", selection.candidateId);
      return H5IdentitySchema.parse(
        await apiFetch<unknown>(
          roleGameBase(roleId) + "/h5/identity" + (query.size ? "?" + query : ""),
          {
            signal,
            cache: "no-store",
          }
        )
      );
    },
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function useH5PresetQuery(roleId: string, enabled = true) {
  return useQuery({
    queryKey: ["game", roleId, "h5", "preset"],
    enabled,
    queryFn: async ({ signal }) =>
      H5PresetSchema.parse(
        await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/preset`, {
          signal,
          cache: "no-store",
        })
      ),
    staleTime: 0,
    retry: false,
  });
}

export function useSaveH5PresetMutation(roleId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (preset: H5Preset) =>
      H5PresetSchema.parse(
        await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/preset`, {
          method: "PUT",
          body: JSON.stringify(preset),
        })
      ),
    onSuccess: (saved) => {
      queryClient.setQueryData(["game", roleId, "h5", "preset"], saved);
    },
  });
}

export async function launchH5(
  roleId: string,
  request?: H5LaunchRequest,
  signal?: AbortSignal
) {
  const hasBody =
    request !== undefined &&
    (request.enabled !== undefined || request.binId !== undefined);
  return H5LaunchSchema.parse(
    await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/launch`, {
      method: "POST",
      ...(hasBody ? { body: JSON.stringify(request) } : {}),
      cache: "no-store",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
        : AbortSignal.timeout(10000),
    })
  );
}

export async function fetchH5Context(
  roleId: string,
  leaseId: string,
  signal?: AbortSignal
): Promise<H5Context> {
  return H5ContextSchema.parse(
    await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/context`, {
      method: "POST",
      body: JSON.stringify({ leaseId }),
      cache: "no-store",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
        : AbortSignal.timeout(10000),
    })
  );
}

export async function issueH5Session(
  roleId: string,
  leaseId: string,
  signal?: AbortSignal
): Promise<H5SessionBootstrap> {
  return H5SessionBootstrapSchema.parse(
    await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/session`, {
      method: "POST",
      body: JSON.stringify({ leaseId }),
      cache: "no-store",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
        : AbortSignal.timeout(10000),
    })
  );
}

export async function renewH5(roleId: string, leaseId: string) {
  return H5LaunchSchema.parse(
    await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/renew`, {
      method: "POST",
      body: JSON.stringify({ leaseId }),
      signal: AbortSignal.timeout(10000),
    })
  );
}

export async function closeH5(roleId: string, leaseId: string) {
  return H5ClosedSchema.parse(
    await apiFetch<unknown>(`${roleGameBase(roleId)}/h5/close`, {
      method: "POST",
      body: JSON.stringify({ leaseId }),
      keepalive: true,
    })
  );
}

export function usePushStatusQuery(roleId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.gamePushStatus(roleId),
    queryFn: () => apiFetch<PushStatus>(`${roleGameBase(roleId)}/push/status`),
    enabled,
    refetchInterval: (query) => (query.state.data?.running ? 5000 : false),
    retry: false,
  });
}

export async function executeRoleActionRaw(
  roleId: string,
  payload: RoleAction,
  signal?: AbortSignal
): Promise<unknown> {
  const parsed = RoleActionSchema.parse(payload);
  return apiFetch<unknown>(`${roleGameBase(roleId)}/actions`, {
    method: "POST",
    body: JSON.stringify(parsed),
    cache: "no-store",
    signal,
  });
}

export async function startResourceBatchRaw(
  roleId: string,
  request: ResourceBatchStart,
  signal?: AbortSignal
): Promise<unknown> {
  const parsed = ResourceBatchStartSchema.parse(request);
  return apiFetch<unknown>(`${roleGameBase(roleId)}/resource-batches`, {
    method: "POST",
    body: JSON.stringify(parsed),
    cache: "no-store",
    signal,
  });
}

export async function fetchLatestResourceBatchRaw(
  roleId: string,
  query?: { requestId?: string },
  signal?: AbortSignal
): Promise<unknown> {
  const parsed = ResourceBatchQuerySchema.parse(query ?? {});
  const qs = new URLSearchParams();
  if (parsed.requestId) {
    qs.set("requestId", parsed.requestId);
  }
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return apiFetch<unknown>(
    `${roleGameBase(roleId)}/resource-batches${suffix}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );
}

export async function fetchResourceBatchByIdRaw(
  roleId: string,
  batchId: string,
  signal?: AbortSignal
): Promise<unknown> {
  const parsed = ResourceBatchParamsSchema.parse({ roleId, batchId });
  return apiFetch<unknown>(
    `${roleGameBase(parsed.roleId)}/resource-batches/${encodeURIComponent(parsed.batchId)}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );
}

export async function stopResourceBatchRaw(
  roleId: string,
  batchId: string,
  signal?: AbortSignal
): Promise<unknown> {
  const parsed = ResourceBatchParamsSchema.parse({ roleId, batchId });
  const body = ResourceBatchControlSchema.parse({});
  return apiFetch<unknown>(
    `${roleGameBase(parsed.roleId)}/resource-batches/${encodeURIComponent(parsed.batchId)}/stop`,
    {
      method: "POST",
      body: JSON.stringify(body ?? {}),
      cache: "no-store",
      signal,
    }
  );
}

export async function verifyResourceBatchRaw(
  roleId: string,
  batchId: string,
  signal?: AbortSignal
): Promise<unknown> {
  const parsed = ResourceBatchParamsSchema.parse({ roleId, batchId });
  const body = ResourceBatchControlSchema.parse({});
  return apiFetch<unknown>(
    `${roleGameBase(parsed.roleId)}/resource-batches/${encodeURIComponent(parsed.batchId)}/verify`,
    {
      method: "POST",
      body: JSON.stringify(body ?? {}),
      cache: "no-store",
      signal,
    }
  );
}

export function useRoleActionMutation(roleId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: RoleAction) =>
      apiFetch<ActionResponse>(`${roleGameBase(roleId)}/actions`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSuccess: (data, variables) => {
      if (variables.actionId === "level") {
        recordSyncedPushLevel(queryClient, roleId, data);
      }
      if (variables.actionId === "push.start" || variables.actionId === "push.stop" || variables.actionId === "level") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.gamePushStatus(roleId) });
      }
      if (variables.actionId === "salt" || variables.actionId === "peach" || variables.actionId === "camp" || variables.actionId === "arena.records" || variables.actionId === "duel") {
        void queryClient.invalidateQueries({ queryKey: ["game", "battle-reports"] });
      }
    },
  });
}

export async function fetchCampPreview(
  roleId: string,
  request: CampPreviewRequest = {},
  signal?: AbortSignal
): Promise<CampPreview> {
  const payload = CampPreviewRequestSchema.parse(request);
  const parsed = CampPreviewSchema.parse(
    await apiFetch<unknown>(`${roleGameBase(roleId)}/camp/preview`, {
      method: "POST",
      body: JSON.stringify(payload),
      cache: "no-store",
      signal,
    })
  );
  if (parsed.roleId !== roleId) {
    throw new Error("营地预览响应与当前角色不一致，已忽略过期结果。");
  }
  return parsed;
}

export async function fetchCampStrategy(
  roleId: string,
  signal?: AbortSignal
): Promise<CampStrategyRecord> {
  const raw = await apiFetch<unknown>(`${roleGameBase(roleId)}/camp/strategy`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  const parsed = CampStrategyRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的营地策略数据格式异常，已拦截，请稍后重新读取。");
  }
  if (parsed.data.roleId !== roleId) {
    throw new Error("营地策略响应与当前角色不一致，已忽略过期结果。");
  }
  return parsed.data;
}

export async function saveCampStrategy(
  roleId: string,
  request: UpdateCampStrategy,
  signal?: AbortSignal
): Promise<CampStrategyRecord> {
  const payloadParsed = UpdateCampStrategySchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("营地策略保存参数不符合契约要求，请检查输入后再试。");
  }
  const raw = await apiFetch<unknown>(`${roleGameBase(roleId)}/camp/strategy`, {
    method: "PUT",
    body: JSON.stringify(payloadParsed.data),
    cache: "no-store",
    signal,
  });
  const parsed = CampStrategyRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "服务端返回的保存结果格式异常，暂无法确认是否已生效；已保留本地草稿，请先点击「重读配置」核对后再操作。"
    );
  }
  if (parsed.data.roleId !== roleId) {
    throw new Error(
      "营地策略保存响应与当前角色不一致，暂无法确认保存结果；已保留本地草稿，请先点击「重读配置」核对。"
    );
  }
  return parsed.data;
}

export async function fetchCampStrategyPreview(
  roleId: string,
  request: CampStrategyPreviewRequest,
  signal?: AbortSignal
): Promise<CampStrategyPreview> {
  const payloadParsed = CampStrategyPreviewRequestSchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("营地策略试算参数不符合契约要求，请检查输入后再试。");
  }
  const raw = await apiFetch<unknown>(
    `${roleGameBase(roleId)}/camp/strategy/preview`,
    {
      method: "POST",
      body: JSON.stringify(payloadParsed.data),
      cache: "no-store",
      signal,
    }
  );
  const parsed = CampStrategyPreviewSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "服务端返回的营地策略试算结果格式异常，已拦截并清空旧候选，请稍后手动重试。"
    );
  }
  if (parsed.data.roleId !== roleId) {
    throw new Error("营地策略试算响应与当前角色不一致，已忽略过期结果。");
  }
  return parsed.data;
}

export async function fetchPushLineups(
  roleId: string,
  signal?: AbortSignal
): Promise<PushLineupRecord> {
  const raw = await apiFetch<unknown>(`${roleGameBase(roleId)}/push/lineups`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  const parsed = PushLineupRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的推图卡槽配置格式异常，已拦截，请稍后重新读取。");
  }
  if (parsed.data.roleId !== roleId) {
    throw new Error("推图卡槽响应与当前角色不一致，已忽略过期结果。");
  }
  return parsed.data;
}

export async function savePushLineups(
  roleId: string,
  request: UpdatePushLineups,
  signal?: AbortSignal
): Promise<PushLineupRecord> {
  const payloadParsed = UpdatePushLineupsSchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("推图卡槽保存参数不符合契约要求，请检查输入后再试。");
  }
  const raw = await apiFetch<unknown>(`${roleGameBase(roleId)}/push/lineups`, {
    method: "PUT",
    body: JSON.stringify(payloadParsed.data),
    cache: "no-store",
    signal,
  });
  const parsed = PushLineupRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "服务端返回的保存结果格式异常，暂无法确认是否已生效；已保留本地草稿，请先点击「重读配置」核对后再操作。"
    );
  }
  if (parsed.data.roleId !== roleId) {
    throw new Error(
      "推图卡槽保存响应与当前角色不一致，暂无法确认保存结果；已保留本地草稿，请先点击「重读配置」核对。"
    );
  }
  return parsed.data;
}

export async function fetchPushLineupPreview(
  roleId: string,
  request: PushLineupPreviewRequest,
  signal?: AbortSignal
): Promise<PushLineupPreview> {
  const payloadParsed = PushLineupPreviewRequestSchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("推图卡槽试算参数不符合契约要求，请检查输入后再试。");
  }
  const raw = await apiFetch<unknown>(
    `${roleGameBase(roleId)}/push/lineups/preview`,
    {
      method: "POST",
      body: JSON.stringify(payloadParsed.data),
      cache: "no-store",
      signal,
    }
  );
  const parsed = PushLineupPreviewSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      "服务端返回的推图卡槽试算结果格式异常，已拦截并清空旧结果，请稍后手动重试。"
    );
  }
  if (parsed.data.roleId !== roleId) {
    throw new Error("推图卡槽试算响应与当前角色不一致，已忽略过期结果。");
  }
  return parsed.data;
}

export async function fetchPushLogs(
  roleId: string,
  query: PushLogsQuery = {},
  signal?: AbortSignal
): Promise<PushLogs> {
  const queryParsed = PushLogsQuerySchema.safeParse(query);
  if (!queryParsed.success) {
    throw new Error("推图日志筛选参数不符合契约要求，请检查输入后再试。");
  }
  const params = new URLSearchParams();
  const validQuery = queryParsed.data;
  if (validQuery.runId) params.set("runId", validQuery.runId);
  if (validQuery.category) params.set("category", validQuery.category);
  if (validQuery.detail) params.set("detail", validQuery.detail);
  if (validQuery.keyword) params.set("keyword", validQuery.keyword);
  if (validQuery.order) params.set("order", validQuery.order);
  if (validQuery.includeCsv) params.set("includeCsv", validQuery.includeCsv);

  const suffix = params.toString() ? `?${params.toString()}` : "";
  const raw = await apiFetch<unknown>(
    `${roleGameBase(roleId)}/push/logs${suffix}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );
  const parsed = PushLogsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的推图日志格式异常，已拦截，请稍后重试。");
  }
  if (parsed.data.roleId !== roleId) {
    throw new Error("推图日志响应与当前角色不一致，已忽略过期结果。");
  }
  return parsed.data;
}

export type { BattleReportDetailExpectation };

export async function fetchBattleReports(
  params: { roleId?: string; mode?: ReportMode },
  signal?: AbortSignal
): Promise<{ items: ReportListItem[] }> {
  const qs = new URLSearchParams();
  if (params.roleId) qs.set("roleId", params.roleId);
  if (params.mode) qs.set("mode", params.mode);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";

  const raw = await apiFetch<unknown>(`/api/v1/game/battle-reports${suffix}`, {
    cache: "no-store",
    signal,
  });
  const checked = validateBattleReportsList(raw, {
    roleId: params.roleId,
    mode: params.mode,
  });
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return checked.data;
}

export function useBattleReportsQuery(
  params: { roleId?: string; mode?: ReportMode },
  enabled = true
) {
  return useQuery({
    queryKey: queryKeys.gameBattleReports(params.roleId, params.mode),
    queryFn: ({ signal }) => fetchBattleReports(params, signal),
    enabled,
    retry: false,
  });
}

export async function fetchBattleReportDetailRaw(
  id: string,
  signal?: AbortSignal
): Promise<unknown> {
  return apiFetch<unknown>(
    `/api/v1/game/battle-reports/${encodeURIComponent(id)}`,
    { cache: "no-store", signal }
  );
}

export async function fetchBattleReportDetail(
  expected: BattleReportDetailExpectation,
  signal?: AbortSignal
): Promise<Report> {
  const raw = await fetchBattleReportDetailRaw(expected.id, signal);
  const checked = validateBattleReportDetail(raw, expected);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return checked.data;
}

export function useBattleReportDetailQuery(
  target: BattleReportDetailExpectation | null
) {
  return useQuery({
    queryKey: queryKeys.gameBattleReportDetail(
      target?.id ?? "",
      target?.roleId,
      target?.mode,
      target?.date,
      target?.expectedTargetId
    ),
    queryFn: ({ signal }) => fetchBattleReportDetail(target!, signal),
    enabled: Boolean(target?.id),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export async function fetchMonthlyBattleReports(
  params: {
    roleId: string;
    mode: "club_war" | "peach";
    month: string;
    includeCsv?: boolean;
  },
  signal?: AbortSignal
): Promise<MonthlyReports> {
  const queryCandidate: MonthlyReportsQuery = {
    roleId: params.roleId,
    mode: params.mode,
    month: params.month,
    ...(params.includeCsv !== undefined
      ? { includeCsv: params.includeCsv ? "true" : "false" }
      : {}),
  };
  const queryParsed = MonthlyReportsQuerySchema.safeParse(queryCandidate);
  if (!queryParsed.success) {
    throw new Error("月报查询参数不符合契约要求，请核对角色、玩法与月份。");
  }
  const qs = new URLSearchParams({
    roleId: queryParsed.data.roleId,
    mode: queryParsed.data.mode,
    month: queryParsed.data.month,
  });
  if (queryParsed.data.includeCsv !== undefined) {
    qs.set("includeCsv", queryParsed.data.includeCsv);
  }
  const raw = await apiFetch<unknown>(
    `/api/v1/game/battle-reports/monthly?${qs.toString()}`,
    { method: "GET", cache: "no-store", signal }
  );
  const parsed = MonthlyReportsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的月报数据格式异常，已拦截，请稍后刷新重试。");
  }
  if (
    parsed.data.roleId !== queryParsed.data.roleId ||
    parsed.data.mode !== queryParsed.data.mode ||
    parsed.data.month !== queryParsed.data.month
  ) {
    throw new Error("月报响应与当前选择的角色、玩法或月份不一致，已丢弃过期结果。");
  }
  return parsed.data;
}

export function useMonthlyBattleReportsQuery(
  params: {
    roleId: string;
    mode: "club_war" | "peach";
    month: string;
    includeCsv?: boolean;
  },
  enabled = true
) {
  const includeCsv = Boolean(params.includeCsv);
  return useQuery({
    queryKey: queryKeys.gameMonthlyBattleReports(
      params.roleId,
      params.mode,
      params.month,
      includeCsv
    ),
    queryFn: ({ signal }) =>
      fetchMonthlyBattleReports(
        {
          roleId: params.roleId,
          mode: params.mode,
          month: params.month,
          includeCsv,
        },
        signal
      ),
    enabled: Boolean(params.roleId && isValidWarMonth(params.month)) && enabled,
    retry: false,
  });
}

export async function fetchSaltAlliances(
  roleId: string,
  request: SaltAlliancesRequest,
  signal?: AbortSignal
): Promise<SaltAlliances> {
  const payloadParsed = SaltAlliancesRequestSchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("请勾选 1 至 5 个不重复的有效俱乐部 ID 后再查询公告。");
  }
  const raw = await apiFetch<unknown>(`${roleGameBase(roleId)}/salt/alliances`, {
    method: "POST",
    body: JSON.stringify(payloadParsed.data),
    cache: "no-store",
    signal,
  });
  const parsed = SaltAlliancesSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的实时盐场公告结果格式异常，已清空旧结果。");
  }
  const expectedIds = payloadParsed.data.clubIds;
  if (
    parsed.data.roleId !== roleId ||
    parsed.data.items.length !== expectedIds.length ||
    !parsed.data.items.every((item, idx) => item.clubId === expectedIds[idx])
  ) {
    throw new Error("实时盐场公告响应与当前角色或所选俱乐部顺序不一致，已丢弃过期结果。");
  }
  return parsed.data;
}

export async function fetchPeachLineup(
  roleId: string,
  request: PeachLineupRequest,
  signal?: AbortSignal
): Promise<PeachLineup> {
  const payloadParsed = PeachLineupRequestSchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("对手当前阵容请求参数不符合契约要求，请核对后再试。");
  }
  const raw = await apiFetch<unknown>(`${roleGameBase(roleId)}/peach/lineup`, {
    method: "POST",
    body: JSON.stringify(payloadParsed.data),
    cache: "no-store",
    signal,
  });
  const parsed = PeachLineupSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的当前阵容格式异常，已清空旧结果，请稍后重试。");
  }
  if (
    parsed.data.roleId !== roleId ||
    parsed.data.reportId !== payloadParsed.data.reportId ||
    parsed.data.memberId !== payloadParsed.data.memberId
  ) {
    throw new Error("当前阵容响应与目标角色、战报或对手成员不一致，已丢弃过期结果。");
  }
  return parsed.data;
}

export async function fetchRanking(
  roleId: string,
  request: RankingRequest,
  signal?: AbortSignal
): Promise<Ranking> {
  const payloadParsed = RankingRequestSchema.safeParse(request);
  if (!payloadParsed.success) {
    throw new Error("榜单查询参数不符合契约要求，请核对榜单类型与分组后再试。");
  }
  const raw = await apiFetch<unknown>(`${roleGameBase(roleId)}/rankings`, {
    method: "POST",
    body: JSON.stringify(payloadParsed.data),
    cache: "no-store",
    signal,
  });
  const checked = validateRankingResponse(raw, {
    roleId,
    request: payloadParsed.data,
  });
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  return checked.data;
}

export interface DuelSummarySvgResult {
  svgText: string;
  filename: string;
  contentType: string;
}

export async function fetchDuelSummarySvg(
  roleId: string,
  reportId: string,
  signal?: AbortSignal
): Promise<DuelSummarySvgResult> {
  const paramsParsed = DuelImageParamsSchema.safeParse({ roleId, reportId });
  if (!paramsParsed.success) {
    throw new Error("切磋摘要图请求参数无效，已拦截下载。");
  }
  const path = `${roleGameBase(paramsParsed.data.roleId)}/duels/${encodeURIComponent(
    paramsParsed.data.reportId
  )}/summary.svg`;

  const requestOnce = async (refreshedAuth: boolean): Promise<Response> => {
    const res = await fetch(path, {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      headers: {
        Accept: "image/svg+xml, application/json",
      },
      signal,
    });
    if (res.status === 401 && !refreshedAuth) {
      const refreshedUser = await refreshSessionSingleFlight();
      if (refreshedUser) {
        return requestOnce(true);
      }
    }
    return res;
  };

  const response = await requestOnce(false);
  const contentType = response.headers.get("content-type");

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
    const message =
      body && !body.ok && body.error?.message
        ? body.error.message
        : response.status === 404
          ? "未找到对应的切磋摘要图"
          : "下载切磋摘要图失败";
    throw new ApiClientError(message, {
      status: response.status,
      code: body && !body.ok && body.error?.code ? body.error.code : "INTERNAL_ERROR",
      requestId: body && !body.ok ? body.meta?.requestId : undefined,
      details: body && !body.ok ? body.error?.details : undefined,
    });
  }

  if (response.status !== 200 || !isSvgContentType(contentType)) {
    throw new Error("服务端返回的切磋摘要图响应类型异常，已拦截下载。");
  }

  const svgText = await response.text();
  const parsedSvg = DuelImageSchema.safeParse(svgText);
  if (!parsedSvg.success) {
    throw new Error("服务端返回的切磋摘要图内容校验未通过，已拦截下载。");
  }

  return {
    svgText: parsedSvg.data,
    filename: parseSafeSvgFilename(
      response.headers.get("content-disposition"),
      paramsParsed.data.reportId
    ),
    contentType: contentType ?? "image/svg+xml; charset=utf-8",
  };
}

export async function downloadDuelSummarySvg(
  roleId: string,
  reportId: string,
  signal?: AbortSignal
): Promise<DuelSummarySvgResult> {
  const result = await fetchDuelSummarySvg(roleId, reportId, signal);
  const triggered = triggerSvgDownload(result.svgText, result.filename);
  if (!triggered) {
    throw new Error("当前浏览器环境无法触发 SVG 文件下载。");
  }
  return result;
}

export function useRoleServersQuery(roleId: string, enabled = false) {
  return useQuery({
    queryKey: queryKeys.gameServers(roleId),
    queryFn: () =>
      apiFetch<AuthorizedRolesResponse>(`${roleGameBase(roleId)}/servers`),
    enabled,
    retry: false,
  });
}

export function useSwitchRoleServerMutation(roleId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (target: z.input<typeof SwitchServerSchema>) =>
      apiFetch<RoleSummary>(`${roleGameBase(roleId)}/switch`, {
        method: "POST",
        body: JSON.stringify(SwitchServerSchema.parse(target)),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.roleAutomation(roleId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.gameOperationsList(roleId),
      });
    },
  });
}

/* ==================== Role Operations (22 Manual Operations) ==================== */

export async function fetchGameOperationOptionsRaw(
  roleId: string,
  request: GameOperationOptionsRequest,
  signal?: AbortSignal
): Promise<unknown> {
  const body = GameOperationOptionsRequestSchema.parse(request);
  return apiFetch<unknown>(`${roleGameBase(roleId)}/operations/options`, {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

export async function previewGameOperationRaw(
  roleId: string,
  operation: GameOperation,
  signal?: AbortSignal
): Promise<unknown> {
  const body = GameOperationPreviewRequestSchema.parse({ operation });
  return apiFetch<unknown>(`${roleGameBase(roleId)}/operations/preview`, {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

export async function executeGameOperationRaw(
  roleId: string,
  payload: GameOperationExecute,
  signal?: AbortSignal
): Promise<unknown> {
  const body = GameOperationExecuteSchema.parse(payload);
  return apiFetch<unknown>(`${roleGameBase(roleId)}/operations/execute`, {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

export async function fetchGameOperationsListRaw(
  roleId: string,
  signal?: AbortSignal
): Promise<unknown> {
  return apiFetch<unknown>(`${roleGameBase(roleId)}/operations`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
}

export async function fetchGameOperationReceiptRaw(
  roleId: string,
  requestId: string,
  signal?: AbortSignal
): Promise<unknown> {
  const params = GameOperationParamsSchema.parse({ roleId, requestId });
  return apiFetch<unknown>(
    `${roleGameBase(params.roleId)}/operations/${encodeURIComponent(params.requestId)}`,
    {
      method: "GET",
      cache: "no-store",
      signal,
    }
  );
}

export async function verifyGameOperationRaw(
  roleId: string,
  requestId: string,
  signal?: AbortSignal
): Promise<unknown> {
  const params = GameOperationParamsSchema.parse({ roleId, requestId });
  const body = GameOperationVerifyRequestSchema.parse({});
  return apiFetch<unknown>(
    `${roleGameBase(params.roleId)}/operations/${encodeURIComponent(params.requestId)}/verify`,
    {
      method: "POST",
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    }
  );
}

/* ==================== 4 Read-Only Game Queries ==================== */

export async function fetchCampRecordsRaw(
  roleId: string,
  request: CampRecordsRequest,
  signal?: AbortSignal
): Promise<unknown> {
  const body = CampRecordsRequestSchema.parse(request);
  return apiFetch<unknown>(`${roleGameBase(roleId)}/camp/records`, {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

export async function fetchSaltGroupsRaw(
  roleId: string,
  request: SaltGroupsRequest,
  signal?: AbortSignal
): Promise<unknown> {
  const body = SaltGroupsRequestSchema.parse(request);
  return apiFetch<unknown>(`${roleGameBase(roleId)}/salt/groups`, {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

export async function fetchPeachLiveRaw(
  roleId: string,
  signal?: AbortSignal
): Promise<unknown> {
  const body = PeachLiveRequestSchema.parse({});
  return apiFetch<unknown>(`${roleGameBase(roleId)}/peach/live`, {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

export async function fetchGameContactsRaw(
  roleId: string,
  request: GameContactsRequest,
  signal?: AbortSignal
): Promise<unknown> {
  const body = GameContactsRequestSchema.parse(request);
  return apiFetch<unknown>(`${roleGameBase(roleId)}/contacts`, {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
}

export {
  CampRecordsRequestSchema,
  CampRecordsSchema,
  GameContactsRequestSchema,
  GameContactsSchema,
  GameOperationExecuteSchema,
  GameOperationListSchema,
  GameOperationOptionsRequestSchema,
  GameOperationOptionsSchema,
  GameOperationPreviewRequestSchema,
  GameOperationPreviewSchema,
  GameOperationReceiptSchema,
  GameOperationVerificationSchema,
  PeachLiveRequestSchema,
  PeachLiveSchema,
  SaltGroupsRequestSchema,
  SaltGroupsSchema,
};
