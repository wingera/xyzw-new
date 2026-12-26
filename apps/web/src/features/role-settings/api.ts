import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  AutomationApprovalSchema,
  AutomationPreviewRequestSchema,
  AutomationPreviewSchema,
  CreatedTaskShareSchema,
  CreateTaskShareSchema,
  DailyExtrasPreviewRequestSchema,
  DailyExtrasPreviewSchema,
  SettingsConflictSchema,
  SettingsPreviewSchema,
  TaskShareListSchema,
  TaskSharePreviewRequestSchema,
  TaskSharePreviewSchema,
  TaskShareRevokeSchema,
  TorchPreviewRequestSchema,
  TorchPreviewSchema,
  UpdateAutomationApprovalSchema,
  type AutomationApproval,
  type AutomationPreview,
  type AutomationPreviewRequest,
  type CreateTaskShare,
  type DailyExtras,
  type DailyExtrasPreview,
  type RoleSettingValues,
  type RoleSettings,
  type TorchPreview,
  type UpdateAutomationApproval,
  type UpdateRoleSettingsRequest,
} from "@xyzw/contracts";
import type { z } from "zod";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";

export type SettingsConflictItem = z.infer<typeof SettingsConflictSchema>;
export type SettingsPreviewResponse = z.infer<typeof SettingsPreviewSchema>;

export function parseSettingsConflicts(error: unknown): SettingsConflictItem[] {
  if (
    !(error instanceof ApiClientError) ||
    error.status !== 409 ||
    !Array.isArray(error.details)
  ) {
    return [];
  }
  const parsed: SettingsConflictItem[] = [];
  for (const item of error.details) {
    const res = SettingsConflictSchema.safeParse(item);
    if (res.success) {
      parsed.push(res.data);
    }
  }
  return parsed;
}

export type RoleSettingsResponse = RoleSettings;

export interface BatchRoleSettingsItem extends RoleSettingsResponse {
  roleId: string;
}

export function useRoleSettingsQuery(roleId: string | null, enabled = true) {
  return useQuery({
    queryKey: queryKeys.roleSettings(roleId ?? ""),
    queryFn: ({ signal }) =>
      apiFetch<RoleSettingsResponse>(
        `/api/v1/roles/${encodeURIComponent(roleId!)}/settings`,
        { signal }
      ),
    enabled: Boolean(roleId) && enabled,
    retry: false,
  });
}

export function useRolesSettingsQueries(roleIds: string[]) {
  return useQueries({
    queries: roleIds.map((roleId) => ({
      queryKey: queryKeys.roleSettings(roleId),
      queryFn: ({ signal }) =>
        apiFetch<RoleSettingsResponse>(
          `/api/v1/roles/${encodeURIComponent(roleId)}/settings`,
          { signal }
        ),
      staleTime: 30_000,
      retry: false,
    })),
  });
}

export type VersionedUpdateRoleSettingsRequest = Omit<
  UpdateRoleSettingsRequest,
  "expectedUpdatedAt"
> & {
  expectedUpdatedAt: string;
};

export function useUpdateRoleSettingsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      roleId,
      payload,
    }: {
      roleId: string;
      payload: VersionedUpdateRoleSettingsRequest;
    }) =>
      apiFetch<RoleSettingsResponse>(
        `/api/v1/roles/${encodeURIComponent(roleId)}/settings`,
        {
          method: "PUT",
          body: JSON.stringify(payload),
        }
      ),
    onSuccess: (data, variables) => {
      queryClient.setQueryData(queryKeys.roleSettings(variables.roleId), data);
    },
    onSettled: (_, error) => {
      if (!error || parseSettingsConflicts(error).length)
        return queryClient.invalidateQueries({ queryKey: queryKeys.roles, exact: true });
    },
  });
}

export interface BatchRoleSettingsPayload
  extends Omit<UpdateRoleSettingsRequest, "expectedUpdatedAt"> {
  expectedUpdatedAt: Record<string, string>;
}

export function useBatchUpdateRoleSettingsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      roleIds,
      payload,
    }: {
      roleIds: string[];
      payload: BatchRoleSettingsPayload;
    }) =>
      apiFetch<{ items: BatchRoleSettingsItem[] }>(
        "/api/v1/roles/settings/batch",
        {
          method: "PUT",
          body: JSON.stringify({ roleIds, ...payload }),
        }
      ),
    onSuccess: (data) => {
      for (const item of data.items) {
        const { roleId, ...record } = item;
        queryClient.setQueryData(queryKeys.roleSettings(roleId), record);
      }
    },
    onSettled: (_, error) => {
      if (!error || parseSettingsConflicts(error).length)
        return queryClient.invalidateQueries({ queryKey: queryKeys.roles, exact: true });
    },
  });
}

export async function fetchBatchSettingsPreview(
  roleIds: string[],
  patch: Partial<RoleSettingValues>,
  signal?: AbortSignal
): Promise<SettingsPreviewResponse> {
  return SettingsPreviewSchema.parse(
    await apiFetch<unknown>("/api/v1/roles/settings/batch/preview", {
      method: "POST",
      body: JSON.stringify({ roleIds, patch }),
      signal,
    })
  );
}

export function useBatchSettingsPreviewMutation() {
  return useMutation({
    mutationFn: ({
      roleIds,
      patch,
    }: {
      roleIds: string[];
      patch: Partial<RoleSettingValues>;
    }): Promise<SettingsPreviewResponse> =>
      fetchBatchSettingsPreview(roleIds, patch),
  });
}

/* ==================== BE-15 Automation Approvals & Previews ==================== */

export async function fetchRoleAutomationApproval(
  roleId: string,
  signal?: AbortSignal
): Promise<AutomationApproval> {
  const raw = await apiFetch<unknown>(
    `/api/v1/roles/${encodeURIComponent(roleId)}/settings/automation`,
    { cache: "no-store", signal }
  );
  const parsed = AutomationApprovalSchema.safeParse(raw);
  if (!parsed.success || parsed.data.roleId !== roleId) {
    throw new Error("服务端返回的逐角色授权数据格式异常或角色不匹配，请重试。");
  }
  return parsed.data;
}

export function useRoleAutomationApprovalQuery(
  roleId: string | null,
  enabled = true
) {
  return useQuery({
    queryKey: queryKeys.roleAutomation(roleId ?? ""),
    queryFn: ({ signal }) => fetchRoleAutomationApproval(roleId!, signal),
    enabled: Boolean(roleId) && enabled,
    retry: false,
  });
}

export async function saveRoleAutomationApproval(
  roleId: string,
  payload: UpdateAutomationApproval,
  signal?: AbortSignal
): Promise<AutomationApproval> {
  const body = UpdateAutomationApprovalSchema.parse(payload);
  const raw = await apiFetch<unknown>(
    `/api/v1/roles/${encodeURIComponent(roleId)}/settings/automation`,
    {
      method: "PUT",
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    }
  );
  const parsed = AutomationApprovalSchema.safeParse(raw);
  if (!parsed.success || parsed.data.roleId !== roleId) {
    throw new Error("服务端返回的授权保存结果异常，请重新读取核对。");
  }
  return parsed.data;
}

export async function previewRoleAutomation(
  roleId: string,
  request: AutomationPreviewRequest,
  signal?: AbortSignal
): Promise<AutomationPreview> {
  const body = AutomationPreviewRequestSchema.parse(request);
  const raw = await apiFetch<unknown>(
    `/api/v1/roles/${encodeURIComponent(roleId)}/settings/automation/preview`,
    {
      method: "POST",
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    }
  );
  const parsed = AutomationPreviewSchema.safeParse(raw);
  if (!parsed.success || parsed.data.roleId !== roleId) {
    throw new Error("服务端返回的自动任务试算结果异常或角色不匹配，已丢弃。");
  }
  return parsed.data;
}

export async function previewRoleTorch(
  roleId: string,
  itemId: 1008 | 1009 | 1010,
  signal?: AbortSignal
): Promise<TorchPreview> {
  const body = TorchPreviewRequestSchema.parse({ itemId });
  const raw = await apiFetch<unknown>(
    `/api/v1/roles/${encodeURIComponent(roleId)}/settings/automation/torch-preview`,
    {
      method: "POST",
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    }
  );
  const parsed = TorchPreviewSchema.safeParse(raw);
  if (!parsed.success || parsed.data.roleId !== roleId) {
    throw new Error("服务端返回的推图火把试算结果异常或角色不匹配，已丢弃。");
  }
  return parsed.data;
}

export async function previewRoleDailyExtras(
  roleId: string,
  draft: DailyExtras,
  signal?: AbortSignal
): Promise<DailyExtrasPreview> {
  const body = DailyExtrasPreviewRequestSchema.parse(draft);
  const raw = await apiFetch<unknown>(
    `/api/v1/roles/${encodeURIComponent(roleId)}/settings/automation/daily-preview`,
    {
      method: "POST",
      body: JSON.stringify(body),
      cache: "no-store",
      signal,
    }
  );
  const parsed = DailyExtrasPreviewSchema.safeParse(raw);
  if (!parsed.success || parsed.data.roleId !== roleId) {
    throw new Error("服务端返回的扩展日常试算结果异常或角色不匹配，已丢弃。");
  }
  return parsed.data;
}

/* ==================== Task Share Short Codes (/api/v1/tasks/shares) ==================== */

export type TaskShareRecord = z.infer<typeof TaskShareListSchema>["items"][number];
export type CreatedTaskShare = z.infer<typeof CreatedTaskShareSchema>;
export type TaskSharePreview = z.infer<typeof TaskSharePreviewSchema>;

export async function fetchTaskShares(
  signal?: AbortSignal
): Promise<{ items: TaskShareRecord[] }> {
  const raw = await apiFetch<unknown>("/api/v1/tasks/shares", {
    cache: "no-store",
    signal,
  });
  const parsed = TaskShareListSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的分享短码列表格式异常。");
  }
  return parsed.data;
}

export function useTaskSharesQuery(enabled = true) {
  return useQuery({
    queryKey: queryKeys.taskShares,
    queryFn: ({ signal }) => fetchTaskShares(signal),
    enabled,
    retry: false,
  });
}

export async function createTaskShare(
  payload: CreateTaskShare,
  signal?: AbortSignal
): Promise<CreatedTaskShare> {
  const body = CreateTaskShareSchema.parse(payload);
  const raw = await apiFetch<unknown>("/api/v1/tasks/shares", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  const parsed = CreatedTaskShareSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的分享短码格式异常。");
  }
  return parsed.data;
}

export async function previewTaskShare(
  code: string,
  signal?: AbortSignal
): Promise<TaskSharePreview> {
  const body = TaskSharePreviewRequestSchema.parse({ code });
  const raw = await apiFetch<unknown>("/api/v1/tasks/shares/preview", {
    method: "POST",
    body: JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  const parsed = TaskSharePreviewSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的短码预览数据格式异常。");
  }
  return parsed.data;
}

export async function revokeTaskShare(
  shareId: string,
  signal?: AbortSignal
): Promise<{ revoked: true }> {
  const raw = await apiFetch<unknown>(
    `/api/v1/tasks/shares/${encodeURIComponent(shareId)}`,
    {
      method: "DELETE",
      cache: "no-store",
      signal,
    }
  );
  const parsed = TaskShareRevokeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("服务端返回的撤销结果格式异常。");
  }
  return parsed.data;
}
