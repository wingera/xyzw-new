import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpDown,
  Bell,
  ChevronDown,
  ChevronRight,
  Clock,
  FileArchive,
  KeyRound,
  LayoutGrid,
  List,
  ListOrdered,
  PauseCircle,
  PlayCircle,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Tag,
  Trash2,
  Users,
} from "lucide-react";
import type {
  BatchImportRolesResponse,
  CreateRoleRequest,
  RoleSummary,
  UpdateRoleRequest,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Panel";
import { ApiClientError } from "@/lib/api-client";
import { cn } from "@/lib/cn";
import { queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth.store";
import { useWorkspaceStore } from "@/stores/workspace.store";
import {
  parseSettingsConflicts,
  useBatchUpdateRoleSettingsMutation,
} from "@/features/role-settings/api";
import {
  BATCH_SETTINGS_MAX_ROLES,
  collectVersionMapFromLookup,
} from "@/features/role-settings/batchApply";
import { RoleTaskSettingsModal } from "@/features/role-settings/components/RoleTaskSettingsModal";
import {
  useBatchImportRolesMutation,
  useBinFilesQuery,
  useCreateRoleMutation,
  useDeleteRoleMutation,
  useRoleOrderQuery,
  useRolesQuery,
  useRoleTrashQuery,
  useSaveRoleOrderMutation,
  useUpdateRoleMutation,
} from "@/features/tokens/api";
import { type WxImportFeedbackOptions } from "@/features/tokens/binDisplay";
import { createPostImportFeedbackBanner } from "@/features/tokens/importRefresh";
import {
  areRoleOrdersEqual,
  buildFullRoleOrderPayload,
  formatRoleCardPower,
  loadCustomRoleOrder,
  matchesRoleSearch,
  resolveSelectionSummary,
  resolveServerRoleOrder,
  ROLE_SORT_LABELS,
  saveCustomRoleOrder,
  sortRoles,
  type RoleSortMode,
  type RoleStatusFilter,
  type RoleWithOptionalPower,
} from "@/features/tokens/roleListUtils";
import {
  resolveGameRoleId,
  resolveSafeAvatarUrl,
} from "@/features/tokens/roleResourceCache";
import { RoleFormDialog } from "@/features/tokens/components/RoleFormDialog";
import { RoleOrderDialog } from "@/features/tokens/components/RoleOrderDialog";
import { RoleTrashSection } from "@/features/tokens/components/RoleTrashSection";
import {
  TokenImportCenterDialog,
  type ImportMode,
} from "@/features/tokens/components/TokenImportCenterDialog";
import { RoleActivationDialog } from "@/features/tokens/components/RoleActivationDialog";
import { RoleOverviewCard } from "@/features/tokens/components/RoleOverviewCard";
import { RoleDetailPanel } from "@/features/tokens/components/RoleDetailPanel";
import { RoleTableView } from "@/features/tokens/components/RoleTableView";
import { AnnouncementDialog } from "@/features/tokens/components/AnnouncementDialog";
import {
  RoleQuickActionModal,
  type RoleQuickActionId,
} from "@/features/tokens/components/quick-actions/RoleQuickActionModal";
import { BinFilesSection } from "@/features/tokens/components/BinFilesSection";
import { BackupRestoreSection } from "@/features/tokens/components/BackupRestoreSection";

type TokensTab = "roles" | "bins" | "trash" | "backup";
type DesktopViewMode = "detail" | "table";

const VIEW_MODE_STORAGE_KEY = "xyzw_roles_desktop_view_mode";

interface BatchDeleteResultItem {
  roleId: string;
  roleName: string;
  status: "deleted" | "failed";
  error?: string;
}

const EMPTY_ROLES: RoleWithOptionalPower[] = [];

function isFutureTime(iso: string | null | undefined): boolean {
  if (!iso) return false;
  return new Date(iso).getTime() > Date.now();
}

function loadDesktopViewMode(): DesktopViewMode {
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "table"
      ? "table"
      : "detail";
  } catch {
    return "detail";
  }
}

function ListRowAvatar({
  avatarUrl,
  name,
}: {
  avatarUrl?: string | null;
  name: string;
}) {
  const safeUrl = resolveSafeAvatarUrl(avatarUrl);
  const [mode, setMode] = useState<"cors" | "plain" | "failed">("cors");
  useEffect(() => {
    setMode("cors");
  }, [safeUrl]);

  if (!safeUrl || mode === "failed") {
    return (
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[13px] font-bold text-[var(--ink-secondary)]">
        {name.trim().slice(0, 1).toUpperCase() || "R"}
      </div>
    );
  }
  return (
    <img
      key={`${safeUrl}:${mode}`}
      src={safeUrl}
      alt={name}
      crossOrigin={mode === "cors" ? "anonymous" : undefined}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setMode((prev) => (prev === "cors" ? "plain" : "failed"))}
      className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-black/10 dark:ring-white/15"
    />
  );
}

const SCOPE_ICON_FILTERS: readonly {
  id: RoleStatusFilter;
  label: string;
  icon: typeof Users;
}[] = [
  { id: "all", label: "全部角色", icon: Users },
  { id: "running", label: "调度开启", icon: PlayCircle },
  { id: "stopped", label: "调度暂停", icon: PauseCircle },
  { id: "paused_login", label: "暂停上号/冷却", icon: Clock },
];

export function TokensPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const currentUser = useAuthStore((state) => state.user);
  const activeRole = useWorkspaceStore((state) => state.activeRole);
  const setActiveRole = useWorkspaceStore((state) => state.setActiveRole);

  const rolesQuery = useRolesQuery();
  const roleOrderQuery = useRoleOrderQuery();
  const roleTrashQuery = useRoleTrashQuery();
  const binsQuery = useBinFilesQuery();
  const createRoleMutation = useCreateRoleMutation();
  const updateRoleMutation = useUpdateRoleMutation();
  const deleteRoleMutation = useDeleteRoleMutation();
  const saveRoleOrderMutation = useSaveRoleOrderMutation();
  const batchImportMutation = useBatchImportRolesMutation();
  const batchSettingsMutation = useBatchUpdateRoleSettingsMutation();

  const roles: RoleWithOptionalPower[] = rolesQuery.data?.items ?? EMPTY_ROLES;
  const roleSettingsById = useMemo(
    () => new Map(rolesQuery.data?.items.map((role) => [role.id, role.settingsMeta])),
    [rolesQuery.data]
  );

  const roleGroups = useMemo(() => {
    const map: Record<string, string> = {};
    for (const [id, meta] of roleSettingsById.entries()) {
      if (meta.groupLabel) map[id] = meta.groupLabel;
    }
    return map;
  }, [roleSettingsById]);

  const distinctGroups = useMemo(() => {
    return Array.from(new Set(Object.values(roleGroups))).sort((a, b) =>
      a.localeCompare(b, "zh-CN")
    );
  }, [roleGroups]);

  const [searchParams, setSearchParams] = useSearchParams();
  const selectedTab = searchParams.get("tab");
  const tab: TokensTab =
    selectedTab === "bins" ||
    selectedTab === "trash" ||
    selectedTab === "backup"
      ? selectedTab
      : "roles";
  function setTab(next: TokensTab) {
    const params = new URLSearchParams(searchParams);
    if (next === "roles") params.delete("tab");
    else params.set("tab", next);
    if (next !== "bins") params.delete("roleId");
    setSearchParams(params, { replace: true });
  }

  const [desktopViewMode, setDesktopViewMode] = useState<DesktopViewMode>(
    loadDesktopViewMode
  );
  const handleChangeViewMode = (mode: DesktopViewMode) => {
    setDesktopViewMode(mode);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write failure
    }
  };

  const [binMenuOpen, setBinMenuOpen] = useState(false);
  const binMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!binMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        binMenuRef.current &&
        !binMenuRef.current.contains(e.target as Node)
      ) {
        setBinMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [binMenuOpen]);

  const [keyword, setKeyword] = useState("");
  const [activeGroupFilter, setActiveGroupFilter] = useState<string>("");
  const [statusFilter, setStatusFilter] = useState<RoleStatusFilter>("all");
  const [batchGroupText, setBatchGroupText] = useState("");
  const [sortOrder, setSortOrder] = useState<RoleSortMode>("power_desc");
  const [customOrderIds, setCustomOrderIds] = useState<string[]>(() =>
    loadCustomRoleOrder(currentUser?.id)
  );
  const [orderDialogOpen, setOrderDialogOpen] = useState(false);
  const [orderSaveError, setOrderSaveError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [batchScopeDialogOpen, setBatchScopeDialogOpen] = useState(false);
  const [batchDeleteDialogOpen, setBatchDeleteDialogOpen] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchDeleteResults, setBatchDeleteResults] = useState<
    BatchDeleteResultItem[] | null
  >(null);

  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importInitialMode, setImportInitialMode] =
    useState<ImportMode>("wxqrcode");
  const [editRole, setEditRole] = useState<RoleSummary | null>(null);
  const [activateRole, setActivateRole] = useState<RoleSummary | null>(null);
  const [taskSettingsRole, setTaskSettingsRole] = useState<RoleSummary | null>(
    null
  );
  const [quickAction, setQuickAction] = useState<{
    role: RoleSummary;
    actionId: RoleQuickActionId;
  } | null>(null);

  useEffect(() => {
    if (tab !== "roles") {
      setQuickAction(null);
      setTaskSettingsRole(null);
    }
  }, [tab]);

  useEffect(() => {
    const loaded = loadCustomRoleOrder(currentUser?.id);
    setCustomOrderIds((prev) =>
      areRoleOrdersEqual(prev, loaded) ? prev : loaded
    );
  }, [currentUser?.id]);

  useEffect(() => {
    const serverOrder = resolveServerRoleOrder(
      roles,
      roleOrderQuery.data?.order
    );
    if (serverOrder.length === 0) return;
    setCustomOrderIds((prev) =>
      areRoleOrdersEqual(prev, serverOrder) ? prev : serverOrder
    );
    saveCustomRoleOrder(currentUser?.id, serverOrder);
  }, [roles, roleOrderQuery.data?.order, currentUser?.id]);

  const feedbackVersionRef = useRef(0);
  const [feedback, setFeedbackState] = useState<{
    tone: "info" | "ok" | "warn" | "danger";
    message: string;
    actionLabel?: string;
    actionDisabled?: boolean;
    onAction?: () => void;
  } | null>(null);
  const setFeedback = (
    next: {
      tone: "info" | "ok" | "warn" | "danger";
      message: string;
      actionLabel?: string;
      actionDisabled?: boolean;
      onAction?: () => void;
    } | null
  ) => {
    feedbackVersionRef.current += 1;
    setFeedbackState(next);
  };

  const hasActiveFilter = Boolean(
    keyword.trim() || activeGroupFilter || statusFilter !== "all"
  );

  const sortedAllRoles = useMemo(
    () => sortRoles(roles, sortOrder, customOrderIds),
    [roles, sortOrder, customOrderIds]
  );

  const filteredRoles = useMemo(() => {
    return sortedAllRoles.filter((role) => {
      if (activeGroupFilter && roleGroups[role.id] !== activeGroupFilter) {
        return false;
      }
      if (statusFilter === "running" && !role.autoTaskEnabled) {
        return false;
      }
      if (statusFilter === "stopped" && role.autoTaskEnabled) {
        return false;
      }
      if (statusFilter === "paused_login") {
        const meta = roleSettingsById.get(role.id);
        if (
          !isFutureTime(meta?.pausedUntil) &&
          !isFutureTime(meta?.reconnectAfter)
        ) {
          return false;
        }
      }
      return matchesRoleSearch(role, keyword, roleGroups[role.id]);
    });
  }, [
    sortedAllRoles,
    keyword,
    activeGroupFilter,
    statusFilter,
    roleGroups,
    roleSettingsById,
  ]);

  // Keep activeRole synced with a valid visible role for Desktop Detail Mode
  const selectedDetailRole = useMemo<RoleWithOptionalPower | null>(() => {
    if (filteredRoles.length === 0) return null;
    if (activeRole) {
      const matched = filteredRoles.find((r) => r.id === activeRole.id);
      if (matched) return matched;
    }
    return filteredRoles[0] ?? null;
  }, [filteredRoles, activeRole]);

  useEffect(() => {
    if (!activeRole && sortedAllRoles.length > 0) {
      const first = sortedAllRoles[0];
      if (first) {
        setActiveRole({
          id: first.id,
          name: first.name,
          server: first.server,
          connectionState: first.connectionState,
        });
      }
    }
  }, [activeRole, sortedAllRoles, setActiveRole]);

  const selectRoleAsActive = (role: RoleSummary) => {
    setActiveRole({
      id: role.id,
      name: role.name,
      server: role.server,
      connectionState: role.connectionState,
    });
  };

  const selectionSummary = useMemo(
    () => resolveSelectionSummary(selectedIds, roles, filteredRoles),
    [selectedIds, roles, filteredRoles]
  );
  const {
    validSelectedIds,
    visibleSelectedIds,
    hiddenSelectedIds,
    allVisibleSelected,
  } = selectionSummary;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      const visibleSet = new Set(filteredRoles.map((r) => r.id));
      setSelectedIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setSelectedIds((prev) =>
        Array.from(new Set([...prev, ...filteredRoles.map((r) => r.id)]))
      );
    }
  };

  const handleRefreshAll = () => {
    void rolesQuery.refetch();
    void roleOrderQuery.refetch();
    void roleTrashQuery.refetch();
    void binsQuery.refetch();
  };

  const handleSaveCustomOrder = async (orderedIds: string[]) => {
    setOrderSaveError(null);
    const fullOrder = buildFullRoleOrderPayload(orderedIds, roles);
    if (fullOrder.length === 0) return;
    if (fullOrder.length > 1000) {
      const msg = "单次最多同步 1000 个角色排序。";
      setOrderSaveError(msg);
      throw new Error(msg);
    }
    try {
      const saved = await saveRoleOrderMutation.mutateAsync(fullOrder);
      setCustomOrderIds(saved.order);
      saveCustomRoleOrder(currentUser?.id, saved.order);
      setSortOrder("custom");
      setFeedback({
        tone: "ok",
        message:
          "已将自定义角色排序保存至云端（跨设备自动同步，新角色将追加至末尾）。",
      });
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        void rolesQuery.refetch();
        void roleOrderQuery.refetch();
        const msg =
          "角色列表已在其他页面发生变化，已重新同步最新角色列表，请确认顺序后再次保存。";
        setOrderSaveError(msg);
        throw new Error(msg);
      }
      const msg =
        error instanceof ApiClientError
          ? error.message
          : "云端保存排序失败，请稍后重试。";
      setOrderSaveError(msg);
      throw error;
    }
  };

  const handleCreate = async (payload: CreateRoleRequest) => {
    setFeedback(null);
    const created = await createRoleMutation.mutateAsync(payload);
    selectRoleAsActive(created);
    setFeedback({
      tone: "ok",
      message: `已安全加密保存角色「${created.name}」`,
    });
  };

  const handleUpdate = async (roleId: string, payload: UpdateRoleRequest) => {
    setFeedback(null);
    const updated = await updateRoleMutation.mutateAsync({ roleId, payload });
    if (activeRole?.id === updated.id) {
      selectRoleAsActive(updated);
    }
    setFeedback({ tone: "ok", message: `已更新角色「${updated.name}」配置` });
  };

  const handleDelete = async (role: RoleSummary) => {
    setFeedback(null);
    try {
      await deleteRoleMutation.mutateAsync(role.id);
      if (activeRole?.id === role.id) setActiveRole(null);
      setSelectedIds((prev) => prev.filter((id) => id !== role.id));
      setFeedback({
        tone: "ok",
        message: `已将角色「${role.name}」移入回收站并关闭定时调度，可随时在回收站恢复或永久删除。`,
        actionLabel: "打开回收站",
        onAction: () => setTab("trash"),
      });
    } catch (error) {
      setFeedback({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "移入回收站失败",
      });
    }
  };

  const handleExecuteBatchDelete = async (targetIds: string[]) => {
    if (batchDeleting || targetIds.length === 0) return;
    setBatchDeleting(true);
    setFeedback(null);
    const results: BatchDeleteResultItem[] = [];

    for (const id of targetIds) {
      const role = roles.find((r) => r.id === id);
      const roleName = role ? `${role.name} (${role.server})` : id;
      try {
        await deleteRoleMutation.mutateAsync(id);
        if (activeRole?.id === id) setActiveRole(null);
        setSelectedIds((prev) => prev.filter((item) => item !== id));
        results.push({ roleId: id, roleName, status: "deleted" });
      } catch (error) {
        results.push({
          roleId: id,
          roleName,
          status: "failed",
          error: error instanceof ApiClientError ? error.message : "删除失败",
        });
      }
    }

    setBatchDeleting(false);
    const deletedCount = results.filter((r) => r.status === "deleted").length;
    const failedCount = results.filter((r) => r.status === "failed").length;

    if (failedCount === 0) {
      setBatchDeleteDialogOpen(false);
      setBatchDeleteResults(null);
      setFeedback({
        tone: "ok",
        message: `已将 ${deletedCount} 个角色移入回收站并停止定时调度，可在「回收站」恢复或二次确认永久删除。`,
        actionLabel: "查看回收站",
        onAction: () => setTab("trash"),
      });
    } else {
      setBatchDeleteResults(results);
      setFeedback({
        tone: deletedCount > 0 ? "warn" : "danger",
        message: `批量移入回收站未全部完成：成功 ${deletedCount} 个，失败 ${failedCount} 个。`,
      });
    }
  };

  const handleBatchImport = async (entries: CreateRoleRequest[]) => {
    setFeedback(null);
    const result = await batchImportMutation.mutateAsync({ entries });
    setFeedback({
      tone: "ok",
      message: `批量导入完成：新增 ${result.importedCount} 条，跳过 ${result.skippedCount} 条。`,
    });
  };

  const handleApplyBatchGroup = async (clear = false) => {
    if (validSelectedIds.length === 0) return;
    if (validSelectedIds.length > BATCH_SETTINGS_MAX_ROLES) {
      setFeedback({
        tone: "danger",
        message: `单批最多修改 ${BATCH_SETTINGS_MAX_ROLES} 个角色分组，当前已选 ${validSelectedIds.length} 个。`,
      });
      return;
    }
    const trimmed = batchGroupText.trim();
    if (!clear && !trimmed) {
      setFeedback({ tone: "info", message: "请先输入分组标签名称" });
      return;
    }
    const expectedVersions = collectVersionMapFromLookup(
      validSelectedIds,
      (id) => roleSettingsById.get(id)?.updatedAt
    );
    if (!expectedVersions) {
      void rolesQuery.refetch();
      setFeedback({
        tone: "warn",
        message:
          "部分所选角色的配置版本尚未加载完成，为避免覆盖其他窗口的修改已拦截提交，请稍候重试。",
      });
      return;
    }
    setFeedback(null);
    try {
      await batchSettingsMutation.mutateAsync({
        roleIds: validSelectedIds,
        payload: {
          groupLabel: clear ? null : trimmed,
          expectedUpdatedAt: expectedVersions,
        },
      });
      setBatchGroupText("");
      setFeedback({
        tone: "ok",
        message: clear
          ? `已清除 ${validSelectedIds.length} 个角色的分组标签。`
          : `已将 ${validSelectedIds.length} 个角色归入分组「${trimmed}」。`,
      });
    } catch (error) {
      const conflicts = parseSettingsConflicts(error);
      if (conflicts.length > 0) {
        for (const id of validSelectedIds) {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.roleSettings(id),
          });
        }
        setFeedback({
          tone: "warn",
          message: `检测到 ${conflicts.length} 个角色的配置已在其他窗口修改（409 冲突），已拦截本次批量分组并刷新最新状态，请核对后重试。`,
        });
        return;
      }
      setFeedback({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "批量保存分组失败",
      });
    }
  };

  const navigateToBatchSettings = (
    ids: string[],
    scope: "selected" | "filtered" | "all"
  ) => {
    if (ids.length === 0) {
      setFeedback({
        tone: "info",
        message: "当前没有可批量设置的目标角色。",
      });
      return;
    }
    if (ids.length > BATCH_SETTINGS_MAX_ROLES) {
      setFeedback({
        tone: "danger",
        message: `后端单批最多支持 ${BATCH_SETTINGS_MAX_ROLES} 个角色，当前范围为 ${ids.length} 个，请缩小筛选或手动勾选后重试。`,
      });
      return;
    }
    setBatchScopeDialogOpen(false);
    navigate(
      `/workspace/settings/batch?ids=${encodeURIComponent(ids.join(","))}&scope=${scope}`
    );
  };

  const handleClickBatchSettings = () => {
    if (roles.length === 0) {
      setFeedback({
        tone: "info",
        message: "请先添加至少一个角色再进行批量设置。",
      });
      return;
    }
    if (validSelectedIds.length > 0) {
      navigateToBatchSettings(validSelectedIds, "selected");
      return;
    }
    if (filteredRoles.length === 0) {
      setFeedback({
        tone: "warn",
        message:
          "当前筛选结果为空，已禁止批量设置。请调整筛选条件或手动勾选角色。",
      });
      return;
    }
    setBatchScopeDialogOpen(true);
  };

  const batchButtonCount =
    validSelectedIds.length > 0
      ? validSelectedIds.length
      : filteredRoles.length;

  const handleWxImported = (
    res: BatchImportRolesResponse,
    options?: WxImportFeedbackOptions
  ) => {
    const version = feedbackVersionRef.current + 1;
    feedbackVersionRef.current = version;
    const banner = createPostImportFeedbackBanner({
      queryClient,
      result: res,
      options,
      onOpenBins: () => setTab("bins"),
      onUpdateBanner: (nextBanner) => {
        if (feedbackVersionRef.current !== version) return;
        setFeedbackState(nextBanner);
      },
    });
    setFeedbackState(banner);
  };

  const openImport = (mode: ImportMode) => {
    setImportInitialMode(mode);
    setImportOpen(true);
  };

  const renderDesktopImportActions = () => (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => openImport("wxqrcode")}
        className="inline-flex h-9 items-center gap-1.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[12.5px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)]/45 hover:text-[var(--accent-primary)] cursor-pointer"
      >
        <QrCode className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
        <span>微信扫码</span>
      </button>

      <button
        type="button"
        onClick={() => openImport("manual")}
        className="inline-flex h-9 items-center gap-1.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[12.5px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary-soft)]/45 hover:text-[var(--accent-primary)] cursor-pointer"
      >
        <KeyRound className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
        <span>Token / URL</span>
      </button>

      <div ref={binMenuRef} className="relative">
        <button
          type="button"
          onClick={() => setBinMenuOpen((v) => !v)}
          aria-expanded={binMenuOpen}
          className="inline-flex h-9 items-center gap-1.5 rounded-[9px] border border-[var(--status-info)]/35 bg-[var(--status-info-soft)] px-3 text-[12.5px] font-medium text-[var(--status-info)] transition-colors hover:bg-[var(--status-info-soft)] cursor-pointer"
        >
          <FileArchive className="h-3.5 w-3.5" />
          <span>BIN 导入</span>
          <ChevronDown className="h-3.5 w-3.5" />
        </button>

        {binMenuOpen && (
          <div className="absolute right-0 z-30 mt-1.5 w-44 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-1 shadow-xl">
            <button
              type="button"
              onClick={() => {
                setBinMenuOpen(false);
                openImport("bin");
              }}
              className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill)] cursor-pointer"
            >
              <span>BIN 解析 / 导入</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBinMenuOpen(false);
                openImport("batch");
              }}
              className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill)] cursor-pointer"
            >
              <span>批量文本导入</span>
            </button>
            <div className="my-1 border-t border-[var(--border-subtle)]" />
            <button
              type="button"
              onClick={() => {
                setBinMenuOpen(false);
                setTab("bins");
              }}
              className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill)] cursor-pointer"
            >
              <span>BIN 仓库</span>
              {binsQuery.data?.items.length ? (
                <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                  {binsQuery.data.items.length}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              onClick={() => {
                setBinMenuOpen(false);
                setTab("backup");
              }}
              className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-2 text-left text-[12.5px] text-[var(--ink-primary)] hover:bg-[var(--surface-fill)] cursor-pointer"
            >
              <span>备份恢复</span>
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        title="刷新角色列表"
        aria-label="刷新角色列表"
        onClick={handleRefreshAll}
        className="inline-flex h-9 w-9 items-center justify-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
      >
        <RefreshCw
          className={`h-4 w-4 ${rolesQuery.isFetching || binsQuery.isFetching ? "animate-spin" : ""}`}
        />
      </button>
    </div>
  );

  const renderViewModeToggle = () => (
    <div
      role="group"
      aria-label="切换视图模式"
      className="inline-flex items-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5"
    >
      <button
        type="button"
        title="详情模式"
        aria-label="详情模式"
        aria-pressed={desktopViewMode === "detail"}
        onClick={() => {
          handleChangeViewMode("detail");
          if (tab !== "roles") setTab("roles");
        }}
        className={cn(
          "inline-flex h-8 w-8 items-center justify-center rounded-[7px] transition-colors cursor-pointer",
          desktopViewMode === "detail"
            ? "bg-[var(--accent-primary)] text-white shadow-2xs"
            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        )}
      >
        <LayoutGrid className="h-4 w-4" />
      </button>
      <button
        type="button"
        title="条形模式"
        aria-label="条形模式"
        aria-pressed={desktopViewMode === "table"}
        onClick={() => {
          handleChangeViewMode("table");
          if (tab !== "roles") setTab("roles");
        }}
        className={cn(
          "inline-flex h-8 w-8 items-center justify-center rounded-[7px] transition-colors cursor-pointer",
          desktopViewMode === "table"
            ? "bg-[var(--accent-primary)] text-white shadow-2xs"
            : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        )}
      >
        <List className="h-4 w-4" />
      </button>
    </div>
  );

  const trashCount = roleTrashQuery.data?.items.length ?? 0;
  const binsCount = binsQuery.data?.items.length ?? 0;

  return (
    <div className="space-y-4">
      {/* Global Feedback & Error Alerts */}
      {feedback && (
        <Alert tone={feedback.tone}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{feedback.message}</span>
            {feedback.actionLabel && feedback.onAction && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={feedback.actionDisabled}
                onClick={feedback.onAction}
              >
                {feedback.actionLabel}
              </Button>
            )}
          </div>
        </Alert>
      )}

      {rolesQuery.isError && (
        <Alert tone="danger" title="加载角色列表失败">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {rolesQuery.error instanceof ApiClientError
                ? rolesQuery.error.message
                : "无法连接 /api/v1/roles，请确认后端服务运行正常。"}
            </span>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void rolesQuery.refetch()}
            >
              重试
            </Button>
          </div>
        </Alert>
      )}

      {/* ==================== DESKTOP WORKBENCH (lg+) ==================== */}
      <div className="hidden lg:block">
        {desktopViewMode === "detail" ? (
          /* Monster 01-角色管理-详情模式.png: Left Role List + Right Role Detail Workspace */
          <div className="flex items-start gap-4">
            {/* Left Role List Column */}
            <aside className="sticky top-[72px] flex max-h-[calc(100dvh-96px)] w-[328px] xl:w-[348px] shrink-0 flex-col overflow-hidden rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] shadow-[0_1px_3px_rgba(18,42,31,0.04)]">
              {/* List Header */}
              <div className="flex items-center justify-between gap-2 px-3.5 pt-3.5 pb-2.5">
                <div className="flex items-center gap-1.5 text-[14px] font-semibold text-[var(--ink-primary)]">
                  <Users className="h-4 w-4 text-[var(--ink-secondary)]" />
                  <span>角色列表</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-muted)] tabular-nums">
                    共 {roles.length} 个 · 显示 {filteredRoles.length}
                  </span>
                  <button
                    type="button"
                    title="调整自定义排序"
                    aria-label="打开自定义角色排序弹窗"
                    onClick={() => setOrderDialogOpen(true)}
                    className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--ink-muted)] hover:bg-[var(--surface-fill)] hover:text-[var(--accent-primary)] cursor-pointer"
                  >
                    <ListOrdered className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Search + Section Select + 4 Scope Icon Toggles */}
              <div className="space-y-2.5 px-3.5 pb-3">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                  <input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="搜索角色、账号或角色 ID"
                    className="h-9 w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 pl-8.5 pr-3 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <select
                    aria-label="切换角色视图分类"
                    value={tab}
                    onChange={(e) => setTab(e.target.value as TokensTab)}
                    className="h-8 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 text-[12px] font-medium text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
                  >
                    <option value="roles">正常 ({roles.length})</option>
                    <option value="trash">回收站 ({trashCount})</option>
                    <option value="bins">BIN 仓库 ({binsCount})</option>
                    <option value="backup">备份恢复</option>
                  </select>

                  <div className="flex items-center gap-1">
                    {SCOPE_ICON_FILTERS.map((opt) => {
                      const Icon = opt.icon;
                      const active = statusFilter === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          title={opt.label}
                          aria-label={opt.label}
                          aria-pressed={active}
                          onClick={() => {
                            if (tab !== "roles") setTab("roles");
                            setStatusFilter(opt.id);
                          }}
                          className={cn(
                            "inline-flex h-8 w-8 items-center justify-center rounded-[8px] border transition-colors cursor-pointer",
                            active
                              ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                              : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:border-[var(--accent-primary)]/45 hover:text-[var(--ink-primary)]"
                          )}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Optional Group Filter Pills + Sort Select */}
                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex min-w-0 items-center gap-1 overflow-x-auto no-scrollbar">
                    {distinctGroups.length > 0 ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setActiveGroupFilter("")}
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 font-medium transition-colors cursor-pointer",
                            activeGroupFilter === ""
                              ? "bg-[var(--accent-primary)] text-white"
                              : "bg-[var(--surface-fill)] text-[var(--ink-secondary)]"
                          )}
                        >
                          全部分组
                        </button>
                        {distinctGroups.map((group) => (
                          <button
                            key={group}
                            type="button"
                            onClick={() =>
                              setActiveGroupFilter((prev) =>
                                prev === group ? "" : group
                              )
                            }
                            className={cn(
                              "shrink-0 rounded-full px-2 py-0.5 font-medium transition-colors cursor-pointer",
                              activeGroupFilter === group
                                ? "bg-[var(--accent-primary)] text-white"
                                : "bg-[var(--surface-fill)] text-[var(--ink-secondary)]"
                            )}
                          >
                            {group}
                          </button>
                        ))}
                      </>
                    ) : (
                      <span className="text-[var(--ink-muted)]">排序方式</span>
                    )}
                  </div>

                  <select
                    aria-label="角色列表排序方式"
                    value={sortOrder}
                    onChange={(e) =>
                      setSortOrder(e.target.value as RoleSortMode)
                    }
                    className="shrink-0 bg-transparent text-[11.5px] font-medium text-[var(--ink-secondary)] focus:outline-none cursor-pointer"
                  >
                    {(["power_desc", "name", "server", "custom"] as const).map(
                      (mode) => (
                        <option key={mode} value={mode}>
                          {ROLE_SORT_LABELS[mode]}
                        </option>
                      )
                    )}
                  </select>
                </div>

                {/* Monster Batch Bar: 全选已加载 · N | 批量设置 | Trash */}
                <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[12px]">
                  <label className="flex items-center gap-1.5 font-medium text-[var(--ink-secondary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      disabled={filteredRoles.length === 0}
                      onChange={toggleSelectAllVisible}
                      className="h-3.5 w-3.5 accent-[var(--accent-primary)]"
                    />
                    <span className="tabular-nums">
                      全选已加载 · {validSelectedIds.length}
                    </span>
                  </label>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={
                        roles.length === 0 ||
                        (validSelectedIds.length === 0 &&
                          filteredRoles.length === 0)
                      }
                      onClick={handleClickBatchSettings}
                      className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 text-[11.5px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] disabled:opacity-40 cursor-pointer"
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                      <span>批量设置</span>
                    </button>

                    <button
                      type="button"
                      title="批量移入回收站"
                      aria-label="批量移入回收站"
                      disabled={validSelectedIds.length === 0 || batchDeleting}
                      onClick={() => {
                        setBatchDeleteResults(null);
                        setBatchDeleteDialogOpen(true);
                      }}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] transition-colors hover:border-[var(--status-danger)] hover:text-[var(--status-danger)] disabled:opacity-35 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Compact Batch Group Assignment when roles are selected */}
                {validSelectedIds.length > 0 && (
                  <div className="space-y-1.5 rounded-[9px] bg-[var(--surface-fill)]/70 p-2 text-[11.5px]">
                    {hiddenSelectedIds.length > 0 && (
                      <div className="text-[11px] text-[var(--status-warn)]">
                        含 {hiddenSelectedIds.length} 个被筛选隐藏的已选角色
                      </div>
                    )}
                    <div className="flex items-center gap-1.5">
                      <input
                        value={batchGroupText}
                        onChange={(e) => setBatchGroupText(e.target.value)}
                        placeholder="批量分组标签"
                        maxLength={48}
                        className="h-7 min-w-0 flex-1 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 text-[11.5px] text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={
                          batchSettingsMutation.isPending ||
                          validSelectedIds.length > BATCH_SETTINGS_MAX_ROLES
                        }
                        onClick={() => void handleApplyBatchGroup(false)}
                        className="h-7 shrink-0 rounded-[7px] bg-[var(--accent-primary)] px-2 font-medium text-white disabled:opacity-40 cursor-pointer"
                      >
                        设为分组
                      </button>
                      <button
                        type="button"
                        disabled={
                          batchSettingsMutation.isPending ||
                          validSelectedIds.length > BATCH_SETTINGS_MAX_ROLES
                        }
                        onClick={() => void handleApplyBatchGroup(true)}
                        className="h-7 shrink-0 rounded-[7px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 text-[var(--ink-secondary)] disabled:opacity-40 cursor-pointer"
                      >
                        清除
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Scrollable Role Rows */}
              <div className="flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto overscroll-contain border-t border-[var(--border-subtle)]">
                {rolesQuery.isPending ? (
                  <div className="p-8 text-center text-[12.5px] text-[var(--ink-muted)]">
                    正在加载角色列表...
                  </div>
                ) : filteredRoles.length === 0 ? (
                  <div className="space-y-2 p-8 text-center text-[12.5px] text-[var(--ink-muted)]">
                    <div>
                      {roles.length === 0
                        ? "还没有添加游戏角色"
                        : "没有匹配的角色"}
                    </div>
                    {roles.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setKeyword("");
                          setActiveGroupFilter("");
                          setStatusFilter("all");
                        }}
                        className="text-[12px] font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                      >
                        清空筛选条件
                      </button>
                    )}
                  </div>
                ) : (
                  filteredRoles.map((role) => {
                    const isSelected =
                      tab === "roles" && selectedDetailRole?.id === role.id;
                    const checked = validSelectedIds.includes(role.id);
                    const meta = roleSettingsById.get(role.id);
                    const paused =
                      isFutureTime(meta?.pausedUntil) ||
                      isFutureTime(meta?.reconnectAfter);
                    const gameRoleId = resolveGameRoleId(role);
                    const groupLabel = roleGroups[role.id];

                    return (
                      <div
                        key={role.id}
                        onClick={() => {
                          selectRoleAsActive(role);
                          if (tab !== "roles") setTab("roles");
                        }}
                        className={cn(
                          "group flex cursor-pointer items-center gap-2.5 border-l-[3px] px-3 py-3 transition-colors",
                          isSelected
                            ? "border-l-[var(--accent-primary)] bg-[var(--accent-primary-soft)]/50"
                            : "border-l-transparent hover:bg-[var(--surface-canvas)]"
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleSelect(role.id)}
                          aria-label={`勾选 ${role.name}`}
                          className="h-4 w-4 shrink-0 accent-[var(--accent-primary)] cursor-pointer"
                        />

                        <ListRowAvatar
                          avatarUrl={role.avatarUrl}
                          name={role.name}
                        />

                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-[13.5px] font-semibold text-[var(--ink-primary)]">
                              {role.name}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 text-[11px] font-medium",
                                paused
                                  ? "text-[var(--status-warn)]"
                                  : role.autoTaskEnabled
                                    ? "text-[var(--status-ok)]"
                                    : "text-[var(--ink-muted)]"
                              )}
                            >
                              {paused
                                ? "暂停中"
                                : role.autoTaskEnabled
                                  ? "运行中"
                                  : "已停止"}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 truncate text-[11.5px] text-[var(--ink-muted)]">
                            <span className="font-mono text-[var(--status-info)]">
                              {gameRoleId ? `ID ${gameRoleId}` : role.tokenMasked}
                            </span>
                            <span>·</span>
                            <span className="font-mono">{role.server}</span>
                            {groupLabel && (
                              <>
                                <span>·</span>
                                <span className="truncate">{groupLabel}</span>
                              </>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-[var(--ink-muted)] tabular-nums">
                            战力 {formatRoleCardPower(role.power)}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </aside>

            {/* Right Detail Panel Container */}
            <div className="min-w-0 flex-1 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] shadow-[0_1px_3px_rgba(18,42,31,0.04)]">
              {/* Top Toolbar: View Switcher + Import Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
                <div className="flex items-center gap-2.5">
                  {renderViewModeToggle()}
                  {tab !== "roles" && (
                    <Badge tone="accent">
                      {tab === "bins"
                        ? "BIN 仓库"
                        : tab === "trash"
                          ? "回收站"
                          : "备份恢复"}
                    </Badge>
                  )}
                </div>
                {renderDesktopImportActions()}
              </div>

              {/* Detail Body */}
              <div className="p-5">
                {tab === "roles" &&
                  (rolesQuery.isPending ? (
                    <div className="py-20 text-center text-[13px] text-[var(--ink-muted)]">
                      正在加载角色详情...
                    </div>
                  ) : selectedDetailRole ? (
                    <RoleDetailPanel
                      key={selectedDetailRole.id}
                      role={selectedDetailRole}
                      groupLabel={roleGroups[selectedDetailRole.id]}
                      pausedUntil={
                        roleSettingsById.get(selectedDetailRole.id)?.pausedUntil
                      }
                      reconnectAfter={
                        roleSettingsById.get(selectedDetailRole.id)
                          ?.reconnectAfter
                      }
                      settingsUpdatedAt={
                        roleSettingsById.get(selectedDetailRole.id)?.updatedAt
                      }
                      updating={updateRoleMutation.isPending}
                      onToggleAutoTask={(enabled) =>
                        void handleUpdate(selectedDetailRole.id, {
                          autoTaskEnabled: enabled,
                        })
                      }
                      onRename={async (nextName) => {
                        await handleUpdate(selectedDetailRole.id, {
                          name: nextName,
                        });
                      }}
                      onEdit={() => setEditRole(selectedDetailRole)}
                      onActivate={() => setActivateRole(selectedDetailRole)}
                      onOpenTaskSettings={() => {
                        selectRoleAsActive(selectedDetailRole);
                        setTaskSettingsRole(selectedDetailRole);
                      }}
                      onOpenQuickAction={(actionId) => {
                        selectRoleAsActive(selectedDetailRole);
                        setQuickAction({
                          role: selectedDetailRole,
                          actionId,
                        });
                      }}
                      onDelete={() => void handleDelete(selectedDetailRole)}
                    />
                  ) : (
                    <div className="space-y-3 py-20 text-center">
                      <div className="text-[15px] font-semibold text-[var(--ink-primary)]">
                        {roles.length === 0
                          ? "还没有添加游戏角色"
                          : "没有匹配筛选条件的角色"}
                      </div>
                      <p className="text-[13px] text-[var(--ink-secondary)]">
                        {roles.length === 0
                          ? "点击右上角「微信扫码」「Token / URL」或「BIN 导入」添加第一个角色。"
                          : "请调整左侧搜索词或筛选状态。"}
                      </p>
                      {roles.length === 0 && (
                        <div className="pt-1">
                          <Button onClick={() => openImport("wxqrcode")}>
                            <Plus className="h-4 w-4" />
                            添加第一个角色
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}

                {tab === "bins" && <BinFilesSection />}

                {tab === "trash" && (
                  <RoleTrashSection
                    onRoleRestored={(roleName) => {
                      setFeedback({
                        tone: "ok",
                        message: `角色「${roleName}」已从回收站恢复（调度默认关闭）。`,
                      });
                    }}
                  />
                )}

                {tab === "backup" && <BackupRestoreSection roles={roles} />}
              </div>
            </div>
          </div>
        ) : (
          /* Monster 02-角色管理-条形模式.png: Full-Width Compact Table Card */
          <div className="overflow-hidden rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] shadow-[0_1px_3px_rgba(18,42,31,0.04)]">
            {/* Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3">
              <div className="flex items-center gap-3">
                {renderViewModeToggle()}
                <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--ink-primary)]">
                  <Users className="h-4 w-4 text-[var(--ink-secondary)]" />
                  <span>角色列表</span>
                  <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--ink-muted)] tabular-nums">
                    共 {roles.length} 个 · 当前显示 {filteredRoles.length}
                  </span>
                </div>
              </div>
              {renderDesktopImportActions()}
            </div>

            {/* Filter & Sort Toolbar */}
            <div className="space-y-3 border-b border-[var(--border-subtle)] px-5 py-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative min-w-[260px] flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
                  <input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="搜索角色、账号或角色 ID"
                    className="h-9 w-full rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 pl-9 pr-3 text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none"
                  />
                </div>

                <select
                  aria-label="切换视图分类"
                  value={tab}
                  onChange={(e) => setTab(e.target.value as TokensTab)}
                  className="h-9 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 text-[12.5px] font-medium text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
                >
                  <option value="roles">正常 ({roles.length})</option>
                  <option value="trash">回收站 ({trashCount})</option>
                  <option value="bins">BIN 仓库 ({binsCount})</option>
                  <option value="backup">备份恢复</option>
                </select>

                <div className="flex items-center gap-1">
                  {SCOPE_ICON_FILTERS.map((opt) => {
                    const Icon = opt.icon;
                    const active = statusFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        title={opt.label}
                        aria-label={opt.label}
                        aria-pressed={active}
                        onClick={() => {
                          if (tab !== "roles") setTab("roles");
                          setStatusFilter(opt.id);
                        }}
                        className={cn(
                          "inline-flex h-9 w-9 items-center justify-center rounded-[9px] border transition-colors cursor-pointer",
                          active
                            ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                            : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:border-[var(--accent-primary)]/45"
                        )}
                      >
                        <Icon className="h-4 w-4" />
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="排序方式"
                    value={sortOrder}
                    onChange={(e) =>
                      setSortOrder(e.target.value as RoleSortMode)
                    }
                    className="h-9 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 text-[12.5px] font-medium text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none cursor-pointer"
                  >
                    {(["power_desc", "name", "server", "custom"] as const).map(
                      (mode) => (
                        <option key={mode} value={mode}>
                          {ROLE_SORT_LABELS[mode]}
                        </option>
                      )
                    )}
                  </select>
                  <button
                    type="button"
                    title="自定义排序"
                    aria-label="自定义角色排序"
                    onClick={() => setOrderDialogOpen(true)}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] cursor-pointer"
                  >
                    <ListOrdered className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {tab === "roles" && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 font-medium text-[var(--ink-secondary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        disabled={filteredRoles.length === 0}
                        onChange={toggleSelectAllVisible}
                        className="h-4 w-4 accent-[var(--accent-primary)]"
                      />
                      <span className="tabular-nums">
                        全选已加载 · {validSelectedIds.length}
                      </span>
                    </label>

                    {distinctGroups.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Tag className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                        <button
                          type="button"
                          onClick={() => setActiveGroupFilter("")}
                          className={cn(
                            "rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer",
                            activeGroupFilter === ""
                              ? "bg-[var(--accent-primary)] text-white"
                              : "bg-[var(--surface-fill)] text-[var(--ink-secondary)]"
                          )}
                        >
                          全部分组
                        </button>
                        {distinctGroups.map((group) => (
                          <button
                            key={group}
                            type="button"
                            onClick={() =>
                              setActiveGroupFilter((prev) =>
                                prev === group ? "" : group
                              )
                            }
                            className={cn(
                              "rounded-full px-2.5 py-0.5 text-[11.5px] font-medium cursor-pointer",
                              activeGroupFilter === group
                                ? "bg-[var(--accent-primary)] text-white"
                                : "bg-[var(--surface-fill)] text-[var(--ink-secondary)]"
                            )}
                          >
                            {group}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {validSelectedIds.length > 0 && (
                      <>
                        <input
                          value={batchGroupText}
                          onChange={(e) => setBatchGroupText(e.target.value)}
                          placeholder="输入分组标签"
                          maxLength={48}
                          className="h-8 w-36 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-[12px] text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
                        />
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={
                            batchSettingsMutation.isPending ||
                            validSelectedIds.length > BATCH_SETTINGS_MAX_ROLES
                          }
                          onClick={() => void handleApplyBatchGroup(false)}
                        >
                          设为分组
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={
                            batchSettingsMutation.isPending ||
                            validSelectedIds.length > BATCH_SETTINGS_MAX_ROLES
                          }
                          onClick={() => void handleApplyBatchGroup(true)}
                        >
                          清除分组
                        </Button>
                      </>
                    )}

                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={
                        roles.length === 0 ||
                        (validSelectedIds.length === 0 &&
                          filteredRoles.length === 0)
                      }
                      onClick={handleClickBatchSettings}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      批量设置
                      {batchButtonCount > 0 ? ` (${batchButtonCount})` : ""}
                    </Button>

                    <button
                      type="button"
                      title="批量移入回收站"
                      aria-label="批量移入回收站"
                      disabled={validSelectedIds.length === 0 || batchDeleting}
                      onClick={() => {
                        setBatchDeleteResults(null);
                        setBatchDeleteDialogOpen(true);
                      }}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:border-[var(--status-danger)] hover:text-[var(--status-danger)] disabled:opacity-35 cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Table / Sub-Tab Content */}
            {tab === "roles" &&
              (rolesQuery.isPending ? (
                <div className="p-12 text-center text-[13px] text-[var(--ink-muted)]">
                  正在加载角色列表...
                </div>
              ) : filteredRoles.length === 0 ? (
                <div className="space-y-3 p-14 text-center">
                  <div className="text-[15px] font-semibold text-[var(--ink-primary)]">
                    {roles.length === 0 ? "还没有添加游戏角色" : "没有匹配的角色"}
                  </div>
                  {roles.length === 0 && (
                    <Button onClick={() => openImport("wxqrcode")}>
                      <Plus className="h-4 w-4" />
                      添加第一个角色
                    </Button>
                  )}
                </div>
              ) : (
                <RoleTableView
                  roles={filteredRoles}
                  selectedIds={validSelectedIds}
                  activeRoleId={selectedDetailRole?.id ?? null}
                  roleGroups={roleGroups}
                  roleMetaById={roleSettingsById}
                  updating={updateRoleMutation.isPending}
                  onToggleSelect={toggleSelect}
                  onSelectDetail={(role) => {
                    selectRoleAsActive(role);
                    handleChangeViewMode("detail");
                  }}
                  onToggleAutoTask={(roleId, enabled) =>
                    void handleUpdate(roleId, { autoTaskEnabled: enabled })
                  }
                  onOpenTaskSettings={(role) => {
                    selectRoleAsActive(role);
                    setTaskSettingsRole(role);
                  }}
                  onOpenQuickAction={(role, actionId) => {
                    selectRoleAsActive(role);
                    setQuickAction({ role, actionId });
                  }}
                  onActivate={(role) => setActivateRole(role)}
                  onEdit={(role) => setEditRole(role)}
                  onDelete={(role) => void handleDelete(role)}
                />
              ))}

            {tab === "bins" && (
              <div className="p-5">
                <BinFilesSection />
              </div>
            )}

            {tab === "trash" && (
              <div className="p-5">
                <RoleTrashSection
                  onRoleRestored={(roleName) => {
                    setFeedback({
                      tone: "ok",
                      message: `角色「${roleName}」已从回收站恢复（调度默认关闭）。`,
                    });
                  }}
                />
              </div>
            )}

            {tab === "backup" && (
              <div className="p-5">
                <BackupRestoreSection roles={roles} />
              </div>
            )}
          </div>
        )}
      </div>

      {/* ==================== MOBILE WORKBENCH (< lg, Monster 01-角色管理-移动端.png) ==================== */}
      <div className="mx-auto max-w-[820px] space-y-3.5 lg:hidden">
        {/* Announcement Banner (Mobile) */}
        <button
          type="button"
          onClick={() => setAnnouncementOpen(true)}
          className="flex w-full items-center justify-between gap-2 rounded-[12px] border border-[var(--accent-primary)]/20 bg-[var(--accent-primary-soft)]/70 px-3.5 py-2.5 text-left transition-colors active:scale-[0.99] cursor-pointer"
        >
          <span className="flex items-center gap-2 text-[13px] font-semibold text-[var(--accent-primary)]">
            <Bell className="h-4 w-4 shrink-0" />
            <span>公告通知</span>
          </span>
          <span className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[var(--accent-primary)]">
            查看最新公告
            <ChevronRight className="h-4 w-4" />
          </span>
        </button>

        {/* Search + Circular Emerald + Button */}
        <div className="flex items-center gap-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]" />
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索角色、账号或角色 ID"
              className="h-11 rounded-full pl-10"
            />
          </div>
          <button
            type="button"
            aria-label="导入或添加角色"
            onClick={() => openImport("wxqrcode")}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-white shadow-sm active:scale-95 cursor-pointer"
          >
            <Plus className="h-5 w-5" />
          </button>
        </div>

        {/* Status Dropdown + Scope Chips */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 text-[12px]">
          <select
            aria-label="切换角色列表分类"
            value={tab}
            onChange={(e) => setTab(e.target.value as TokensTab)}
            className="h-8 shrink-0 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2 font-medium text-[var(--ink-primary)]"
          >
            <option value="roles">正常</option>
            <option value="trash">回收站 ({trashCount})</option>
            <option value="bins">BIN ({binsCount})</option>
            <option value="backup">备份恢复</option>
          </select>

          {tab === "roles" &&
            SCOPE_ICON_FILTERS.map((opt) => {
              const Icon = opt.icon;
              const active = statusFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  className={cn(
                    "inline-flex h-8 shrink-0 items-center gap-1 rounded-[9px] border px-2.5 font-medium transition-colors cursor-pointer",
                    active
                      ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                      : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)]"
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{opt.label}</span>
                </button>
              );
            })}
        </div>

        {tab === "roles" && (
          <>
            {/* Monster 3-Column Mobile Batch Bar: 全选 | 批量设置 | 删除选中 */}
            <div className="grid grid-cols-3 gap-2 text-[12.5px]">
              <label className="flex h-9 items-center justify-center gap-1.5 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] font-medium text-[var(--ink-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  disabled={filteredRoles.length === 0}
                  onChange={toggleSelectAllVisible}
                  className="h-4 w-4 accent-[var(--accent-primary)]"
                />
                <span>
                  全选
                  {validSelectedIds.length > 0
                    ? `(${validSelectedIds.length})`
                    : ""}
                </span>
              </label>

              <button
                type="button"
                disabled={
                  roles.length === 0 ||
                  (validSelectedIds.length === 0 && filteredRoles.length === 0)
                }
                onClick={handleClickBatchSettings}
                className="flex h-9 items-center justify-center gap-1 rounded-[9px] border border-[var(--accent-primary)]/45 bg-[var(--surface-panel)] font-medium text-[var(--accent-primary)] disabled:opacity-40 cursor-pointer"
              >
                <span>批量设置</span>
              </button>

              <button
                type="button"
                disabled={validSelectedIds.length === 0 || batchDeleting}
                onClick={() => {
                  setBatchDeleteResults(null);
                  setBatchDeleteDialogOpen(true);
                }}
                className="flex h-9 items-center justify-center gap-1 rounded-[9px] border border-[var(--status-danger)]/35 bg-[var(--status-danger-soft)]/50 font-medium text-[var(--status-danger)] disabled:opacity-40 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>删除选中</span>
              </button>
            </div>

            {/* Sort & Group Bar (Mobile) */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--ink-secondary)]">
              <div className="flex items-center gap-1.5">
                <ArrowUpDown className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                <select
                  aria-label="移动端排序方式"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value as RoleSortMode)}
                  className="bg-transparent font-medium text-[var(--ink-primary)] focus:outline-none"
                >
                  {(["power_desc", "name", "server", "custom"] as const).map(
                    (mode) => (
                      <option key={mode} value={mode}>
                        {ROLE_SORT_LABELS[mode]}
                      </option>
                    )
                  )}
                </select>
                <button
                  type="button"
                  onClick={() => setOrderDialogOpen(true)}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-[var(--surface-fill)] cursor-pointer"
                  aria-label="自定义排序"
                >
                  <ListOrdered className="h-3.5 w-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={handleRefreshAll}
                className="inline-flex items-center gap-1 text-[var(--ink-secondary)] cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${rolesQuery.isFetching ? "animate-spin" : ""}`}
                />
                <span>刷新</span>
              </button>
            </div>

            {/* Mobile Role Cards */}
            {rolesQuery.isPending ? (
              <Panel className="p-10 text-center text-[13px] text-[var(--ink-muted)]">
                正在加载角色列表...
              </Panel>
            ) : filteredRoles.length === 0 ? (
              <Panel className="space-y-3 p-10 text-center">
                <div className="text-[15px] font-semibold text-[var(--ink-primary)]">
                  {roles.length === 0 ? "还没有添加游戏角色" : "没有匹配的角色"}
                </div>
                {roles.length === 0 && (
                  <Button size="md" onClick={() => openImport("wxqrcode")}>
                    <Plus className="h-4 w-4" />
                    添加第一个角色
                  </Button>
                )}
              </Panel>
            ) : (
              <div className="space-y-3.5">
                {filteredRoles.map((role) => {
                  const settingsMeta = roleSettingsById.get(role.id);
                  return (
                    <RoleOverviewCard
                      key={role.id}
                      role={role}
                      selected={validSelectedIds.includes(role.id)}
                      isActiveRole={activeRole?.id === role.id}
                      groupLabel={roleGroups[role.id]}
                      pausedUntil={settingsMeta?.pausedUntil}
                      reconnectAfter={settingsMeta?.reconnectAfter}
                      settingsUpdatedAt={settingsMeta?.updatedAt}
                      updating={updateRoleMutation.isPending}
                      onToggleSelect={() => toggleSelect(role.id)}
                      onSetActive={() => selectRoleAsActive(role)}
                      onToggleAutoTask={(enabled) =>
                        void handleUpdate(role.id, { autoTaskEnabled: enabled })
                      }
                      onEdit={() => setEditRole(role)}
                      onActivate={() => setActivateRole(role)}
                      onOpenQuickAction={(actionId) =>
                        setQuickAction({ role, actionId })
                      }
                      onDelete={() => void handleDelete(role)}
                    />
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === "bins" && <BinFilesSection />}
        {tab === "trash" && (
          <RoleTrashSection
            onRoleRestored={(roleName) => {
              setFeedback({
                tone: "ok",
                message: `角色「${roleName}」已从回收站恢复（调度默认关闭）。`,
              });
            }}
          />
        )}
        {tab === "backup" && <BackupRestoreSection roles={roles} />}
      </div>

      {/* ==================== SHARED DIALOGS & MODALS ==================== */}
      <Dialog
        open={batchScopeDialogOpen}
        onOpenChange={setBatchScopeDialogOpen}
        title="确认批量设置的目标范围"
        description="你尚未勾选具体角色，请明确选择本次批量设置要生效的角色范围（绝不会无提示扩大范围）。"
        maxWidthClassName="sm:max-w-[460px]"
      >
        <div className="space-y-4">
          {hasActiveFilter && filteredRoles.length !== roles.length ? (
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() =>
                  navigateToBatchSettings(
                    filteredRoles.map((r) => r.id),
                    "filtered"
                  )
                }
                className="flex w-full items-center justify-between gap-3 rounded-[14px] border border-[var(--accent-primary)]/45 bg-[var(--accent-primary-soft)]/35 px-4 py-3 text-left transition-colors hover:bg-[var(--accent-primary-soft)]/55 cursor-pointer"
              >
                <div className="space-y-0.5">
                  <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
                    仅操作当前筛选结果
                  </div>
                  <p className="text-[12px] text-[var(--ink-secondary)]">
                    仅对当前筛选可见的 {filteredRoles.length} 个角色生效
                  </p>
                </div>
                <Badge tone="accent" className="tabular-nums">
                  {filteredRoles.length} 个
                </Badge>
              </button>

              <button
                type="button"
                onClick={() =>
                  navigateToBatchSettings(
                    roles.map((r) => r.id),
                    "all"
                  )
                }
                className="flex w-full items-center justify-between gap-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-4 py-3 text-left transition-colors hover:bg-[var(--surface-fill)]/60 cursor-pointer"
              >
                <div className="space-y-0.5">
                  <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
                    操作全部角色
                  </div>
                  <p className="text-[12px] text-[var(--ink-secondary)]">
                    忽略当前筛选，对账号下全部 {roles.length} 个角色生效
                  </p>
                </div>
                <Badge tone="neutral" className="tabular-nums">
                  {roles.length} 个
                </Badge>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <Alert tone="info">
                当前未勾选特定角色，即将对账号下全部{" "}
                <strong className="font-mono">{roles.length}</strong>{" "}
                个角色进入批量设置（单批上限 {BATCH_SETTINGS_MAX_ROLES} 个）。
              </Alert>
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  onClick={() => setBatchScopeDialogOpen(false)}
                >
                  取消
                </Button>
                <Button
                  onClick={() =>
                    navigateToBatchSettings(
                      roles.map((r) => r.id),
                      "all"
                    )
                  }
                >
                  确认进入（{roles.length} 个角色）
                </Button>
              </div>
            </div>
          )}

          {hasActiveFilter && filteredRoles.length !== roles.length && (
            <div className="flex justify-end pt-1">
              <Button
                variant="secondary"
                onClick={() => setBatchScopeDialogOpen(false)}
              >
                取消
              </Button>
            </div>
          )}
        </div>
      </Dialog>

      <Dialog
        open={batchDeleteDialogOpen}
        onOpenChange={(open) => {
          if (!batchDeleting) setBatchDeleteDialogOpen(open);
        }}
        title="确认批量移入回收站"
        description="角色移入回收站后将立即停止定时调度与游戏占用；可随时在回收站恢复或二次确认永久删除。"
        maxWidthClassName="sm:max-w-[500px]"
      >
        <div className="space-y-4">
          {batchDeleteResults ? (
            <div className="space-y-3">
              <Alert tone="warn">
                已移入回收站{" "}
                {batchDeleteResults.filter((r) => r.status === "deleted").length}{" "}
                个，失败{" "}
                {batchDeleteResults.filter((r) => r.status === "failed").length}{" "}
                个。
              </Alert>
              <div className="max-h-52 divide-y divide-[var(--border-subtle)] overflow-y-auto rounded-[12px] border border-[var(--border-subtle)] px-3 text-[12px]">
                {batchDeleteResults.map((row) => (
                  <div
                    key={row.roleId}
                    className="flex items-center justify-between gap-2 py-2"
                  >
                    <span className="truncate font-medium text-[var(--ink-primary)]">
                      {row.roleName}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      {row.error && (
                        <span className="text-[11px] text-[var(--status-danger)]">
                          {row.error}
                        </span>
                      )}
                      <Badge
                        tone={row.status === "deleted" ? "ok" : "danger"}
                      >
                        {row.status === "deleted" ? "已移入" : "失败"}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  disabled={batchDeleting}
                  onClick={() => setBatchDeleteDialogOpen(false)}
                >
                  关闭
                </Button>
                {batchDeleteResults.some((r) => r.status === "failed") && (
                  <Button
                    variant="danger"
                    disabled={batchDeleting}
                    onClick={() =>
                      void handleExecuteBatchDelete(
                        batchDeleteResults
                          .filter((r) => r.status === "failed")
                          .map((r) => r.roleId)
                      )
                    }
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    仅重试失败项
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <>
              <Alert tone="warn">
                即将把已勾选的{" "}
                <strong className="font-mono">{validSelectedIds.length}</strong>{" "}
                个角色移入回收站并关闭调度。
              </Alert>
              <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto rounded-[10px] bg-[var(--surface-fill)]/55 p-2.5 text-[11px]">
                {validSelectedIds.map((id) => {
                  const r = roles.find((item) => item.id === id);
                  return (
                    <Badge key={id} tone="neutral">
                      {r ? `${r.name} · ${r.server}` : id}
                    </Badge>
                  );
                })}
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  variant="secondary"
                  disabled={batchDeleting}
                  onClick={() => setBatchDeleteDialogOpen(false)}
                >
                  取消
                </Button>
                <Button
                  variant="danger"
                  disabled={batchDeleting || validSelectedIds.length === 0}
                  onClick={() =>
                    void handleExecuteBatchDelete(validSelectedIds)
                  }
                >
                  {batchDeleting
                    ? "处理中..."
                    : `确认移入回收站 (${validSelectedIds.length})`}
                </Button>
              </div>
            </>
          )}
        </div>
      </Dialog>

      <RoleOrderDialog
        open={orderDialogOpen}
        onOpenChange={(open) => {
          setOrderDialogOpen(open);
          if (!open) setOrderSaveError(null);
        }}
        roles={sortedAllRoles}
        saving={saveRoleOrderMutation.isPending}
        updatedAt={roleOrderQuery.data?.updatedAt ?? null}
        errorMessage={orderSaveError}
        onSaveOrder={handleSaveCustomOrder}
      />

      <AnnouncementDialog
        open={announcementOpen}
        onOpenChange={setAnnouncementOpen}
      />

      <RoleTaskSettingsModal
        role={taskSettingsRole}
        onClose={() => setTaskSettingsRole(null)}
      />

      <RoleQuickActionModal
        role={quickAction?.role ?? null}
        actionId={quickAction?.actionId ?? null}
        onClose={() => setQuickAction(null)}
      />

      <TokenImportCenterDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        initialMode={importInitialMode}
        roles={roles}
        submitting={
          createRoleMutation.isPending || batchImportMutation.isPending
        }
        onCreateSingle={handleCreate}
        onBatchImport={handleBatchImport}
        onBinUploaded={(count) => {
          setFeedback({
            tone: "ok",
            message: `已加密上传 ${count} 个完整 BIN 原件至「BIN 仓库」。`,
          });
          setTab("bins");
        }}
        onWxImported={handleWxImported}
      />

      <RoleFormDialog
        open={Boolean(editRole)}
        onOpenChange={(open) => {
          if (!open) setEditRole(null);
        }}
        editingRole={editRole}
        submitting={
          createRoleMutation.isPending || updateRoleMutation.isPending
        }
        onCreate={handleCreate}
        onUpdate={handleUpdate}
      />

      <RoleActivationDialog
        role={activateRole}
        onOpenChange={(open) => {
          if (!open) setActivateRole(null);
        }}
      />
    </div>
  );
}
