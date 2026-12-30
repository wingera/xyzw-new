import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  CloudUpload,
  Eye,
  Pencil,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wrench,
} from "lucide-react";
import type { CloudLineup, LineupApplicationReceipt, RoleSummary } from "@xyzw/contracts";
import { formatHeroLabel, formatLegionTechLabel } from "@xyzw/shared";
import {
  DraftSlotsGrid,
  TeamFormationGrid,
} from "@/features/game/components/LineupFormationBoard";
import { GameOperationWorkbench } from "@/features/game/components/GameOperationWorkbench";
import {
  lineupResearchCandidates,
  type LineupResearchCandidate,
} from "@/features/game/lineupResearch";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import {
  fetchCloudLineupApplication,
  previewCloudLineupRaw,
  submitCloudLineupApplication,
  useCloudLineupsQuery,
  useCreateCloudLineupMutation,
  useCurrentLineupsQuery,
  useDeleteCloudLineupMutation,
  useRenameCloudLineupMutation,
} from "@/features/game/api";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";
import { generateResourceBatchRequestId } from "@/features/game/resourceBatches";
import { LineupSaveForm, type CaptureSlot } from "../lineup/LineupSaveForm";
import { LineupEquipmentDetails } from "../lineup/LineupEquipmentDetails";
import { FullLineupRestore, useFullLineupRestore } from "./FullLineupRestore";
import {
  ASSET_FIELD_LABELS,
  ASSET_OPERATION_LABELS,
  ASSET_REASON_META,
  ASSET_RESULT_META,
  ASSET_STATUS_META,
  CLOUD_LINEUP_CONNECT_WARNING,
  CLOUD_LINEUP_RESTORE_NOTE,
  POSITION_STATUS_META,
  createCloudLineupReviewController,
  createInitialCloudLineupReviewState,
  formatAssetNullCurrent,
  formatClubTechEntries,
  formatEquipmentParts,
  formatLineupStepLabel,
  formatNumericMap,
  formatPearlSnapshot,
  formatPositionHero,
  formatScalarAssetValue,
  groupAssetDiffs,
  isOptionalAssetLineupStep,
  summarizeApplyOutcome,
  summarizePlannedOperations,
  type CloudLineupReviewController,
  type CloudLineupReviewState,
  type LineupAssetDiff,
  type LineupReview,
} from "@/features/game/cloudLineupReview";

export interface CloudLineupWorkspaceProps {
  role: RoleSummary;
  compact?: boolean;
  onClose?: () => void;
  /** Optional preloaded review state for SSR / component unit tests. */
  initialReviewState?: CloudLineupReviewState;
}

function renderAssetValue(
  row: LineupAssetDiff,
  side: "saved" | "current"
) {
  if (side === "current" && row.current === null) {
    return (
      <span className="text-[var(--ink-muted)]">
        {formatAssetNullCurrent(row)}
      </span>
    );
  }

  switch (row.field) {
    case "toyId": {
      const val = side === "saved" ? row.saved : row.current;
      return (
        <span className="font-mono tabular-nums">
          {formatScalarAssetValue("toyId", val, row.status, row.reason)}
        </span>
      );
    }
    case "fish": {
      const val = side === "saved" ? row.saved : row.current;
      return (
        <span className="font-mono tabular-nums">
          {formatScalarAssetValue("fish", val, row.status, row.reason)}
        </span>
      );
    }
    case "pearls": {
      const val = side === "saved" ? row.saved : row.current;
      return (
        <span className="font-mono tabular-nums break-words">
          {formatPearlSnapshot(val, row.status, row.reason)}
        </span>
      );
    }
    case "crystal": {
      const value = side === "saved" ? row.saved : row.current;
      return value && (
        <span className="font-mono tabular-nums">
          {value.face} 号面 #{value.activeId}，另一面 #{value.reserveId}
        </span>
      );
    }
    case "quench": {
      const value = side === "saved" ? row.saved : row.current;
      return value && (
        <span className="font-mono tabular-nums">
          洗练面 {value.face + 1}
        </span>
      );
    }
    case "equip": {
      const val = side === "saved" ? row.saved : row.current;
      const parts = formatEquipmentParts(val);
      if (parts === null) {
        return (
          <span className="text-[var(--ink-muted)]">未知（无法核实）</span>
        );
      }
      if (parts.length === 0) {
        return <span className="text-[var(--ink-muted)]">空记录</span>;
      }
      return (
        <ul className="space-y-0.5 font-mono text-[11px] tabular-nums">
          {parts.map((part) => (
            <li key={part.part} className="break-words">
              <span className="text-[var(--ink-muted)]">部位 {part.part}：</span>
              <span>{part.summary}</span>
            </li>
          ))}
        </ul>
      );
    }
    case "clubTech": {
      const val = side === "saved" ? row.saved : row.current;
      const entries = formatClubTechEntries(val);
      if (entries === null) {
        return (
          <span className="text-[var(--ink-muted)]">未知（无法核实）</span>
        );
      }
      if (entries.length === 0) {
        return <span className="text-[var(--ink-muted)]">空记录</span>;
      }
      return (
        <div className="flex flex-wrap gap-1 font-mono text-[11px] tabular-nums">
          {entries.map((text) => (
            <span
              key={text}
              className="rounded bg-[var(--surface-fill)] px-1.5 py-0.5"
            >
              {text}
            </span>
          ))}
        </div>
      );
    }
    case "enchant": {
      const val = side === "saved" ? row.saved : row.current;
      const entries = formatNumericMap(val, "部位 ");
      if (entries === null) {
        return (
          <span className="text-[var(--ink-muted)]">未知（无法核实）</span>
        );
      }
      if (entries.length === 0) {
        return <span className="text-[var(--ink-muted)]">空记录</span>;
      }
      return (
        <div className="flex flex-wrap gap-1 font-mono text-[11px] tabular-nums">
          {entries.map((text) => (
            <span
              key={text}
              className="rounded bg-[var(--surface-fill)] px-1.5 py-0.5"
            >
              {text}
            </span>
          ))}
        </div>
      );
    }
  }
}

function ReviewDetailBody({
  review,
  mode,
  compact,
}: {
  review: LineupReview;
  mode: "preview" | "readback";
  compact: boolean;
}) {
  const assetGroups = useMemo(
    () => groupAssetDiffs(review.assets),
    [review.assets]
  );
  const resultMeta = ASSET_RESULT_META[review.assetResult];
  const slotSwitching = review.active !== review.saved.teamId;

  return (
    <div className="min-w-0 max-w-full space-y-3">
      {/* Meta badges */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <Badge tone="accent">当前激活：{review.active} 号槽</Badge>
        <Badge tone={slotSwitching ? "warn" : "ok"}>
          目标卡槽：{review.saved.teamId} 号槽
          {mode === "preview"
            ? slotSwitching
              ? `（将从 ${review.active} 号切至 ${review.saved.teamId} 号）`
              : "（保持激活）"
            : ""}
        </Badge>
        <Badge
          tone={
            resultMeta.tone === "info" ? "neutral" : resultMeta.tone
          }
        >
          资产核验：{resultMeta.label}
        </Badge>
        <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
          核对时间：{formatShanghaiDateTime(review.checkedAt)}
        </span>
      </div>

      {/* Positions comparison */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[12px]">
          <span className="font-semibold text-[var(--ink-primary)]">
            站位比对（当前 → 保存，保留原始位置编号）
          </span>
          <span className="text-[11px] text-[var(--ink-muted)]">
            共 {review.positions.length} 个位置
          </span>
        </div>

        <div
          role="region"
          tabIndex={0}
          aria-label="站位差异对比表"
          className="max-w-full overflow-x-auto rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)]"
        >
          <table className="w-full min-w-[280px] border-collapse text-left text-[11px]">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/50 text-[var(--ink-secondary)]">
                <th className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                  原始位置
                </th>
                <th className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                  当前 → 保存
                </th>
                <th className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                  状态
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] font-mono tabular-nums">
              {review.positions.map((pos) => {
                const statusMeta = POSITION_STATUS_META[pos.status];
                return (
                  <tr key={pos.position}>
                    <td className="px-2.5 py-1.5 font-semibold text-[var(--ink-primary)] whitespace-nowrap">
                      位置 {pos.position}
                    </td>
                    <td className="px-2.5 py-1.5 text-[var(--ink-primary)] whitespace-nowrap">
                      <span
                        className={
                          pos.current === null
                            ? "text-[var(--ink-muted)]"
                            : undefined
                        }
                      >
                        {formatPositionHero(pos.current)}
                      </span>
                      <span className="mx-1.5 text-[var(--ink-muted)]">→</span>
                      <span
                        className={
                          pos.saved === null
                            ? "text-[var(--ink-muted)]"
                            : "font-semibold"
                        }
                      >
                        {formatPositionHero(pos.saved)}
                      </span>
                    </td>
                    <td className="px-2.5 py-1.5 whitespace-nowrap">
                      <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Assets comparison */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[12px]">
          <span className="font-semibold text-[var(--ink-primary)]">
            快照资产明细（仅列快照已记录项，共 {review.assets.length} 项）
          </span>
          <span className="text-[11px] text-[var(--ink-muted)]">
            {resultMeta.description}
          </span>
        </div>

        {review.assets.length === 0 ? (
          <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2.5 text-[11px] text-[var(--ink-secondary)]">
            该阵容快照未记录玩具、科技或武将养成资产，仅执行卡槽与站位比对。
          </div>
        ) : (
          <div className="space-y-2">
            {assetGroups.map((group) => (
              <div
                key={group.key}
                className="min-w-0 max-w-full overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)]"
              >
                <div className="border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/45 px-3 py-1.5 text-[11px] font-semibold text-[var(--ink-primary)]">
                  {group.title}
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {group.rows.map((row) => {
                    const statusMeta = ASSET_STATUS_META[row.status];
                    const reasonMeta = ASSET_REASON_META[row.reason];
                    const rowKey = `${"heroId" in row ? row.heroId : "team"}-${row.field}${row.field === "quench" ? "-" + row.part : ""}`;
                    return (
                      <div
                        key={rowKey}
                        className={`px-3 py-2 text-[11px] ${
                          compact ? "space-y-1.5" : "space-y-1.5"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--ink-primary)]">
                              {ASSET_FIELD_LABELS[row.field]}
                              {row.field === "quench" && ` · 部位 ${row.part}`}
                            </span>
                            <Badge tone={statusMeta.tone}>
                              {statusMeta.label}
                            </Badge>
                            <Badge tone={reasonMeta.tone}>
                              {reasonMeta.label}
                            </Badge>
                            {row.holderHeroId !== undefined && (
                              <Badge tone="warn" className="font-mono">
                                占用武将：{formatHeroLabel(row.holderHeroId)}
                              </Badge>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {mode === "preview" && row.operation !== "none" && (
                              <Badge tone="accent">
                                预计操作：{ASSET_OPERATION_LABELS[row.operation]}
                                {row.operation === "load_pair"
                                  ? "（配对计 1 次）"
                                  : ""}
                              </Badge>
                            )}
                            {mode === "readback" && row.attempted && (
                              <Badge tone="neutral">
                                已尝试发送命令（不代表成功）
                              </Badge>
                            )}
                          </div>
                        </div>

                        <div className="grid gap-1.5 sm:grid-cols-2">
                          <div className="min-w-0 rounded-[8px] bg-[var(--surface-fill)]/40 px-2.5 py-1.5">
                            <div className="mb-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
                              保存快照值
                            </div>
                            <div className="text-[var(--ink-primary)]">
                              {renderAssetValue(row, "saved")}
                            </div>
                          </div>
                          <div className="min-w-0 rounded-[8px] bg-[var(--surface-fill)]/40 px-2.5 py-1.5">
                            <div className="mb-0.5 text-[10px] font-medium text-[var(--ink-muted)]">
                              实时读取值
                            </div>
                            <div className="text-[var(--ink-primary)]">
                              {renderAssetValue(row, "current")}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function CloudLineupWorkspace({
  role,
  compact = false,
  onClose,
  initialReviewState,
}: CloudLineupWorkspaceProps) {
  const queryClient = useQueryClient();
  const restoreCheckboxId = useId();
  const [saveFormOpen, setSaveFormOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    tone: "ok" | "info" | "danger";
    message: string;
  } | null>(null);

  const cloudQuery = useCloudLineupsQuery(role.id, true);
  const currentTeamsQuery = useCurrentLineupsQuery(role.id, false);
  const createMutation = useCreateCloudLineupMutation(role.id);
  const renameMutation = useRenameCloudLineupMutation(role.id);
  const deleteMutation = useDeleteCloudLineupMutation(role.id);

  const [reviewState, setReviewState] = useState<CloudLineupReviewState>(
    () => initialReviewState ?? createInitialCloudLineupReviewState(role.id)
  );
  const controllerRef = useRef<CloudLineupReviewController | null>(null);
  const [application, setApplication] = useState<{
    roleId: string;
    requestId: string;
    receipt: LineupApplicationReceipt | null;
    message?: string;
  } | null>(null);
  const currentApplication = application?.roleId === role.id ? application : null;
  const receiptStorageKey = `xyzw.lineup-application.${role.id}`;
  const checkingReceipt = useRef(false);

  useEffect(() => {
    try {
      const requestId = window.sessionStorage.getItem(receiptStorageKey);
      if (requestId && /^[0-9a-f-]{36}$/i.test(requestId))
        setApplication({ roleId: role.id, requestId, receipt: null });
    } catch {
      // The current tab still retains the request number in state.
    }
  }, [role.id, receiptStorageKey]);

  async function checkApplication(requestId: string) {
    if (checkingReceipt.current) return;
    checkingReceipt.current = true;
    try {
      const receipt = await fetchCloudLineupApplication(role.id, requestId);
      setApplication((entry) => {
        if (entry?.roleId !== role.id || entry.requestId !== requestId)
          return entry;
        if (receipt.status === "pending" && entry.receipt && entry.receipt.status !== "pending")
          return entry;
        return { roleId: role.id, requestId, receipt };
      });
    } catch (error) {
      const message = error instanceof ApiClientError && error.status === 404
        ? "暂未找到该请求的回执。请稍后重查或先读取当前阵容核对。"
        : "读取回执失败，请稍后重查。";
      setApplication((entry) => entry?.roleId === role.id && entry.requestId === requestId
        ? { ...entry, message }
        : entry,
      );
    } finally {
      checkingReceipt.current = false;
    }
  }

  const [slotFilter, setSlotFilter] = useState<"all" | number>("all");
  const [slotPickerOpen, setSlotPickerOpen] = useState(false);
  const [manualOpsOpen, setManualOpsOpen] = useState(false);
  const [researchSelection, setResearchSelection] = useState<{
    preview: NonNullable<CloudLineupReviewState["preview"]>;
    candidate: LineupResearchCandidate;
  } | null>(null);
  // A failed refetch retains React Query's last successful data.
  const currentTeams = currentTeamsQuery.isError ? undefined : currentTeamsQuery.data;
  const activeSlot = currentTeams?.items.find((t) => t.teamId === currentTeams.active);

  // Wait for the mounted observer. StrictMode disposes the first subscription
  // immediately, aborting its request before the second one can receive it.
  const { refetch: syncSlots } = currentTeamsQuery;
  useEffect(() => {
    if (initialReviewState) return;
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) void syncSlots({ cancelRefetch: false });
    });
    return () => { mounted = false; };
  }, [role.id, initialReviewState, syncSlots]);
  const savedLineups = cloudQuery.data?.items ?? [];

  useEffect(() => {
    const controller = createCloudLineupReviewController({
      initialRoleId: role.id,
      previewLineup: previewCloudLineupRaw,
      applyLineup: async (roleId, lineupId, request, signal) => {
        const requestId = generateResourceBatchRequestId();
        try {
          window.sessionStorage.setItem(receiptStorageKey, requestId);
        } catch {
          // Keep the number in state when storage is unavailable.
        }
        setApplication({ roleId, requestId, receipt: null });
        const receipt = await submitCloudLineupApplication(roleId, lineupId, requestId, request, signal);
        if (!signal.aborted)
          setApplication((entry) => entry?.requestId === requestId
            ? { roleId, requestId, receipt }
            : entry,
          );
        if (receipt.status === "applied" && receipt.result) return receipt.result;
        const uncertain = receipt.status === "unconfirmed";
        const { confirmed, unconfirmed } = receipt.progress;
        throw new ApiClientError(
          uncertain ? "部分阵容步骤尚待核对，请按回执检查当前阵容"
            : receipt.status === "pending" ? "阵容仍在执行，请查询回执"
            : "阵容应用已停止，请重新读取和预览",
          {
            status: receipt.failure?.status ?? (uncertain ? 502 : 409),
            code: receipt.failure?.code ?? (uncertain ? "PROTOCOL_ERROR" : "CONFLICT"),
            details: confirmed.length || unconfirmed ? [{
              kind: "lineup_interrupted",
              roleId,
              lineupId,
              updatedAt: receipt.updatedAt,
              teamId: receipt.teamId,
              ...receipt.progress,
            }] : undefined,
          },
        );
      },
      onStateChange: setReviewState,
      onApplySuccess: (teams) => {
        queryClient.setQueryData(queryKeys.gameCurrentLineups(role.id), teams);
        setSaveFormOpen(false);
      },
      onLineupNotFound: (missingId) => {
        queryClient.setQueryData<{ items: CloudLineup[] }>(
          queryKeys.gameCloudLineups(role.id),
          (prev) =>
            prev
              ? { items: prev.items.filter((item) => item.id !== missingId) }
              : prev
        );
        void queryClient.invalidateQueries({
          queryKey: queryKeys.gameCloudLineups(role.id),
        });
      },
      onLineupConflict: () => {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.gameCloudLineups(role.id),
        });
      },
    });
    controllerRef.current = controller;
    if (!initialReviewState) {
      setReviewState(controller.getState());
    }
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [role.id, queryClient, receiptStorageKey]);

  useEffect(() => {
    setNotice(null);
    setRenamingId(null);
    setRenameText("");
    setConfirmDeleteId(null);
    setSaveFormOpen(false);
    controllerRef.current?.setRole(role.id);
  }, [role.id]);

  useEffect(() => {
    if (!cloudQuery.data) return;
    controllerRef.current?.syncLineups(cloudQuery.data.items);
  }, [cloudQuery.data]);

  const handleSaveSlot = async (input: CaptureSlot) => {
    const controller = controllerRef.current;
    const { name, teamId } = input;
    setNotice(null);
    try {
      await createMutation.mutateAsync(input);
      if (controllerRef.current !== controller) return;
      setSaveFormOpen(false);
      setNotice({
        tone: "ok",
        message: `已从游戏服采集 ${teamId} 号卡槽并保存为云端阵容「${name}」。`,
      });
    } catch (error) {
      if (controllerRef.current !== controller) return;
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "采集保存阵容失败",
      });
    }
  };

  const handleRename = async (id: string) => {
    const trimmed = renameText.trim();
    if (!trimmed) return;
    setNotice(null);
    controllerRef.current?.invalidateLineup(
      id,
      "已重命名该云端阵容，旧预览与勾选状态已清空，请重新预览。"
    );
    try {
      await renameMutation.mutateAsync({ id, name: trimmed });
      setRenamingId(null);
      setRenameText("");
      setNotice({ tone: "ok", message: `已重命名为「${trimmed}」。` });
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError ? error.message : "重命名失败",
      });
    }
  };

  const handleDelete = async (item: CloudLineup) => {
    setNotice(null);
    controllerRef.current?.invalidateLineup(
      item.id,
      `已删除云端阵容「${item.name}」，旧预览与勾选状态已清空。`
    );
    try {
      await deleteMutation.mutateAsync(item.id);
      setConfirmDeleteId(null);
      setNotice({ tone: "ok", message: `已删除云端阵容「${item.name}」。` });
    } catch (error) {
      setNotice({
        tone: "danger",
        message: error instanceof ApiClientError ? error.message : "删除失败",
      });
    }
  };

  const handleRequestPreview = (item: CloudLineup) => {
    setNotice(null);
    void controllerRef.current?.requestPreview(item);
  };

  const handleConfirmApply = () => {
    if (currentApplication?.receipt?.status === "pending") return;
    setNotice(null);
    void controllerRef.current?.confirmApply();
  };

  const fullRestore = useFullLineupRestore(role.id);
  const isBusyApplying = reviewState.phase === "applying" || fullRestore.busy || Boolean(fullRestore.preview);
  const isSlotSyncing =
    Boolean(reviewState.slotSyncing) || currentTeamsQuery.isFetching;

  const handleManualSyncSlots = async () => {
    if (isBusyApplying || isSlotSyncing || createMutation.isPending) return;
    const controller = controllerRef.current;
    setNotice(null);
    setSaveFormOpen(false);
    controller?.beginSlotSync();
    try {
      await syncSlots();
    } finally {
      controller?.finishSlotSync();
    }
  };

  const matchedPreview =
    !isSlotSyncing &&
    reviewState.roleId === role.id &&
    reviewState.phase === "preview_ready" &&
    reviewState.preview &&
    reviewState.preview.roleId === role.id
      ? reviewState.preview
      : null;
  const researchCandidates = matchedPreview
    ? lineupResearchCandidates(matchedPreview)
    : [];
  const activeResearch =
    researchSelection?.preview === matchedPreview
      ? researchSelection.candidate
      : null;

  const matchedApplyResult =
    reviewState.roleId === role.id &&
    reviewState.applyResult &&
    (!reviewState.applyResult.review ||
      reviewState.applyResult.review.roleId === role.id)
      ? reviewState.applyResult
      : null;

  const plannedOps = useMemo(
    () =>
      matchedPreview
        ? summarizePlannedOperations(matchedPreview.assets)
        : null,
    [matchedPreview]
  );

  const applyOutcome = useMemo(
    () =>
      matchedApplyResult
        ? summarizeApplyOutcome(
            matchedApplyResult.teams,
            matchedApplyResult.review,
            matchedApplyResult.lineupName
          )
        : null,
    [matchedApplyResult]
  );

  const selectedLineupInList = reviewState.selectedLineupId
    ? savedLineups.find((x) => x.id === reviewState.selectedLineupId) ?? null
    : null;

  const filteredSavedLineups = useMemo(
    () =>
      savedLineups.filter(
        (item) => slotFilter === "all" || item.snapshot?.teamId === slotFilter
      ),
    [savedLineups, slotFilter]
  );

  return (
    <div className="min-w-0 max-w-full space-y-[18px] rounded-[14px] bg-[var(--surface-canvas)] p-3.5 text-[var(--ink-primary)] dark:bg-[var(--surface-canvas)] dark:text-[var(--ink-primary)]">
      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {reviewState.staleNotice && (
        <Alert tone="warn">{reviewState.staleNotice}</Alert>
      )}

      {(cloudQuery.isError || currentTeamsQuery.isError) && (
        <Alert tone="danger">
          {currentTeamsQuery.error instanceof ApiClientError
            ? currentTeamsQuery.error.message
            : cloudQuery.error instanceof ApiClientError
              ? cloudQuery.error.message
              : "读取云端阵容或游戏卡槽失败"}
        </Alert>
      )}

      {/* 1. 当前阵容 — 1:1 Monster lineup-dialog__current-card */}
      <section className="grid min-w-0 gap-[14px] rounded-[14px] border border-[var(--border-subtle)] bg-white p-[14px] shadow-[0_3px_12px_rgba(30,78,52,0.04)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-[16px] font-bold leading-[1.4] text-[var(--accent-primary-hover)] dark:text-[var(--ink-primary)]">
            当前阵容
          </h3>
          <div className="flex items-center gap-2">
            <span className="text-[12px] text-[var(--ink-muted)]">
              当前卡槽：{currentTeams ? `${currentTeams.active}号槽` : "待同步"}
            </span>
            <button
              type="button"
              disabled={isSlotSyncing || isBusyApplying || createMutation.isPending}
              onClick={() => void handleManualSyncSlots()}
              className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-tinted)] px-2.5 text-[11px] font-medium text-[var(--accent-primary)] transition-colors hover:bg-[var(--status-ok-soft)] disabled:opacity-45 cursor-pointer"
            >
              <RefreshCw
                className={`h-3 w-3 ${isSlotSyncing ? "animate-spin" : ""}`}
              />
              {isSlotSyncing ? "读取中..." : "同步游戏卡槽"}
            </button>
          </div>
        </div>

        {activeSlot ? <TeamFormationGrid snapshot={activeSlot} compact={compact} /> : (
          <p className="text-xs text-[var(--ink-muted)]" role="status">
            {isSlotSyncing ? "正在读取当前阵容…" : "未取得当前阵容，请同步游戏卡槽。"}
          </p>
        )}

        {activeSlot && <LineupEquipmentDetails snapshot={activeSlot} />}
        <button
          type="button"
          disabled={!currentTeams || isSlotSyncing || createMutation.isPending || isBusyApplying}
          aria-expanded={saveFormOpen}
          onClick={() => setSaveFormOpen((open) => !open)}
          className="flex h-[40px] w-full items-center justify-center gap-1.5 rounded-[8px] border border-[var(--status-ok)] bg-white text-[13px] font-semibold text-[var(--status-ok)] transition-colors hover:bg-[var(--accent-primary-soft)] disabled:opacity-45 cursor-pointer dark:bg-transparent"
        >
          <CloudUpload className="h-4 w-4" />
          <span>保存当前阵容</span>
        </button>

        {saveFormOpen && currentTeams && (
          <LineupSaveForm
            key={role.id}
            currentTeams={currentTeams}
            busy={isSlotSyncing || isBusyApplying}
            saving={createMutation.isPending}
            onSave={handleSaveSlot}
          />
        )}
      </section>

      {/* 2. 已保存阵容 — 1:1 Monster lineup-dialog__workspace */}
      <section className="grid min-w-0 gap-[12px]">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <h3 className="m-0 text-[16px] font-bold leading-[1.4] text-[var(--accent-primary-hover)] dark:text-[var(--ink-primary)]">
            已保存阵容
          </h3>
          <span className="text-[12px] text-[var(--ink-muted)] tabular-nums">
            共 {savedLineups.length} 套
          </span>
        </div>

        {/* Slot Picker + Refresh Bar — 1:1 Monster custom mint trigger + 3-col grid picker */}
        <div className="space-y-2.5">
          <div className="flex min-w-0 items-stretch gap-[10px]">
            <button
              type="button"
              aria-expanded={slotPickerOpen}
              aria-label="切换已保存阵容卡槽筛选"
              onClick={() => setSlotPickerOpen((v) => !v)}
              className={`flex min-h-[54px] min-w-0 flex-1 items-center justify-between gap-2.5 rounded-[10px] border px-3.5 py-2 text-left transition-all cursor-pointer ${
                slotPickerOpen
                  ? "border-[var(--status-ok)] bg-[var(--accent-primary-soft)] text-[var(--status-ok)] shadow-[0_2px_10px_rgba(0,140,96,0.1)]"
                  : "border-[var(--border-strong)] bg-[var(--accent-primary-soft)] text-[var(--status-ok)] hover:bg-[var(--accent-primary-soft)]"
              }`}
            >
              <div className="grid min-w-0 gap-[2px]">
                <strong className="truncate text-[14px] font-bold leading-[1.3]">
                  {slotFilter === "all" ? "全部卡槽" : `${slotFilter}号槽`}
                </strong>
                <small className="truncate text-[11px] font-normal text-[var(--ink-secondary)] tabular-nums">
                  {filteredSavedLineups.length} 套阵容 · 按卡槽筛选
                </small>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-[var(--status-ok)] transition-transform duration-200 ${
                  slotPickerOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            <button
              type="button"
              disabled={cloudQuery.isFetching || isBusyApplying}
              onClick={() => void cloudQuery.refetch()}
              className="inline-flex w-[76px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-[10px] border border-[var(--border-strong)] bg-white px-2 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-tinted)] disabled:opacity-45 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${cloudQuery.isFetching ? "animate-spin" : ""}`}
              />
              <span>刷新</span>
            </button>
          </div>

          {slotPickerOpen && (
            <div className="rounded-[12px] border border-[var(--border-strong)] bg-white p-3 shadow-[0_8px_24px_rgba(30,78,52,0.08)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
              <div className="mb-2 flex items-center justify-between px-0.5 text-[12px]">
                <span className="font-semibold text-[var(--accent-primary-hover)] dark:text-[var(--ink-primary)]">
                  选择卡槽筛选
                </span>
                <span className="text-[11px] text-[var(--ink-muted)]">
                  共 {savedLineups.length} 套已保存
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {(["all", 1, 2, 3, 4, 5, 6] as const).map((slotOption) => {
                  const selected = slotFilter === slotOption;
                  const count =
                    slotOption === "all"
                      ? savedLineups.length
                      : savedLineups.filter(
                          (item) => item.snapshot?.teamId === slotOption
                        ).length;
                  const isActiveSlot =
                    slotOption !== "all" && currentTeams?.active === slotOption;
                  return (
                    <button
                      key={String(slotOption)}
                      type="button"
                      onClick={() => {
                        setSlotFilter(slotOption);
                        setSlotPickerOpen(false);
                      }}
                      className={`relative flex min-h-[60px] flex-col justify-between rounded-[10px] border px-2.5 py-2 text-left transition-all cursor-pointer ${
                        selected
                          ? "border-[var(--status-ok)] bg-[var(--accent-primary-soft)] text-[var(--status-ok)] shadow-[0_2px_8px_rgba(0,140,96,0.12)]"
                          : "border-[var(--border-subtle)] bg-[var(--surface-tinted)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-tinted)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[13px] font-semibold">
                          {slotOption === "all" ? "全部卡槽" : `${slotOption}号槽`}
                        </span>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {count} 套
                        </span>
                        {isActiveSlot && (
                          <span className="rounded bg-[var(--status-ok)]/12 px-1 py-0.5 text-[9px] font-semibold leading-none text-[var(--status-ok)]">
                            当前
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Preview Loading */}
        {reviewState.phase === "previewing" && (
          <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white px-4 py-4 space-y-2 shadow-[0_3px_12px_rgba(30,78,52,0.04)]">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <span className="font-semibold text-[var(--ink-primary)]">
                正在读取游戏卡槽并核验「{reviewState.selectedLineupName}」差异...
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => controllerRef.current?.cancelPreview()}
              >
                取消预览
              </Button>
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              只读取实时卡槽与角色资料，不切换卡槽、不上阵、不装配；请稍候。
            </p>
          </div>
        )}

        {currentApplication && (
          <div className="space-y-2" aria-live="polite">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span>阵容执行回执 <code>{currentApplication.requestId}</code></span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void checkApplication(currentApplication.requestId)}
              >
                查询回执
              </Button>
            </div>
            {currentApplication.message && <Alert tone="warn">{currentApplication.message}</Alert>}
            {currentApplication.receipt && (
              <div className="space-y-1 text-[12px] text-[var(--ink-secondary)]">
                <p>{({
                  pending: "执行中",
                  applied: "已回读确认",
                  rejected: "发出前停止",
                  unconfirmed: "结果需核对",
                })[currentApplication.receipt.status]}</p>
                {currentApplication.receipt.progress.confirmed.map((step, index) => (
                  <p key={index}>已确认 · {formatLineupStepLabel(step)}</p>
                ))}
                {currentApplication.receipt.progress.unconfirmed && (
                  <p>待核对 · {formatLineupStepLabel(currentApplication.receipt.progress.unconfirmed)}</p>
                )}
                {currentApplication.receipt.progress.remaining.map((step, index) => (
                  <p key={index}>未执行 · {formatLineupStepLabel(step)}</p>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Preview / Apply Error */}
        {(reviewState.phase === "preview_error" ||
          reviewState.phase === "apply_error") &&
          reviewState.error && (
            <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white px-4 py-3 space-y-2.5">
              <Alert
                tone="danger"
                title={
                  reviewState.phase === "apply_error"
                    ? "云端阵容应用未完成"
                    : "云端阵容预览未完成"
                }
              >
                {reviewState.error}
              </Alert>

              {reviewState.phase === "apply_error" &&
                reviewState.interruption &&
                reviewState.interruption.roleId === role.id && (
                  <div
                    role="region"
                    aria-label="云阵容中断步骤明细"
                    className="rounded-[12px] border border-[var(--status-warn)]/45 bg-[var(--status-warn-soft)]/30 p-3 space-y-2 text-[12px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold text-[var(--ink-primary)]">
                        中途中断步骤核对（{reviewState.interruption.teamId} 号槽 · 已清空旧预览，不会自动续跑）
                      </span>
                      <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                        版本 {formatShanghaiDateTime(reviewState.interruption.updatedAt)}
                      </span>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-3 text-[11px]">
                      <div className="rounded-[8px] bg-[var(--surface-panel)] p-2 space-y-1">
                        <div className="font-semibold text-[var(--status-ok)]">
                          已确认执行（{reviewState.interruption.confirmed.length}）
                        </div>
                        {reviewState.interruption.confirmed.length === 0 ? (
                          <div className="text-[var(--ink-muted)]">无</div>
                        ) : (
                          <ol className="list-decimal pl-4 space-y-0.5 text-[var(--ink-primary)]">
                            {reviewState.interruption.confirmed.map((step, i) => (
                              <li key={`conf-${i}`}>{formatLineupStepLabel(step)}</li>
                            ))}
                          </ol>
                        )}
                      </div>

                      <div className="rounded-[8px] bg-[var(--surface-panel)] p-2 space-y-1">
                        <div className="font-semibold text-[var(--status-danger)]">
                          待核对步骤（{reviewState.interruption.unconfirmed ? 1 : 0}）
                        </div>
                        {reviewState.interruption.unconfirmed ? (
                          <div className="font-medium text-[var(--ink-primary)]">
                            {formatLineupStepLabel(reviewState.interruption.unconfirmed)}
                          </div>
                        ) : (
                          <div className="text-[var(--ink-muted)]">无</div>
                        )}
                      </div>

                      <div className="rounded-[8px] bg-[var(--surface-panel)] p-2 space-y-1">
                        <div className="font-semibold text-[var(--ink-secondary)]">
                          未执行步骤（{reviewState.interruption.remaining.length}）
                        </div>
                        {reviewState.interruption.remaining.length === 0 ? (
                          <div className="text-[var(--ink-muted)]">无</div>
                        ) : (
                          <ol className="list-decimal pl-4 space-y-0.5 text-[var(--ink-secondary)]">
                            {reviewState.interruption.remaining.map((step, i) => (
                              <li key={`rem-${i}`}>{formatLineupStepLabel(step)}</li>
                            ))}
                          </ol>
                        )}
                      </div>
                    </div>
                  </div>
                )}

              <div className="flex flex-wrap items-center gap-2">
                {reviewState.phase === "preview_error" &&
                  selectedLineupInList?.snapshot && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => handleRequestPreview(selectedLineupInList)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      手动重新预览
                    </Button>
                  )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isSlotSyncing || isBusyApplying || createMutation.isPending}
                  onClick={() => void handleManualSyncSlots()}
                >
                  同步游戏卡槽
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => controllerRef.current?.cancelPreview()}
                >
                  关闭提示
                </Button>
              </div>
            </div>
          )}

        {/* Applying in-progress */}
        {reviewState.phase === "applying" && (
          <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white px-4 py-4 space-y-1.5">
            <div className="flex items-center gap-2 text-[12px] font-semibold text-[var(--ink-primary)]">
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent-primary)]" />
              <span>
                正在应用云端阵容「{reviewState.selectedLineupName}」并回读核验...
              </span>
            </div>
            <p className="text-[11px] text-[var(--ink-muted)]">
              应用期间禁止重复提交；若关闭窗口或切换角色，已发出的游戏指令可能已部分生效，稍后请先同步卡槽核对。
            </p>
          </div>
        )}

        {/* Active Preview Panel */}
        {matchedPreview && (
          <div className="rounded-[14px] border border-[var(--border-strong)] bg-white px-4 py-3.5 space-y-3 shadow-[0_3px_12px_rgba(30,78,52,0.06)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <Eye className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                  应用前差异预览 · {reviewState.selectedLineupName}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedLineupInList?.snapshot && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => handleRequestPreview(selectedLineupInList)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重新预览
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => controllerRef.current?.cancelPreview()}
                >
                  取消
                </Button>
              </div>
            </div>

            {!matchedPreview.canApply && (
              <Alert tone="danger" title="当前禁止应用该阵容">
                检测到目标武将缺失或无法核实换阵条件（canApply=false），已禁用确认应用；请先在游戏内核对武将拥有状态后重新预览。
              </Alert>
            )}

            <ReviewDetailBody
              review={matchedPreview}
              mode="preview"
              compact={compact}
            />

            {researchCandidates.length > 0 && (
              <section aria-label="科技单项升级候选" className="space-y-2">
                <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
                  科技单项升级候选
                </div>
                <p className="text-[11px] text-[var(--ink-secondary)]">
                  阵容应用只比较科技。升一级需单独预览实时费用并确认。
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {researchCandidates.map((candidate) => {
                    const selected =
                      activeResearch?.researchId === candidate.researchId;
                    return (
                      <Button
                        key={candidate.researchId}
                        type="button"
                        size="sm"
                        variant="secondary"
                        aria-expanded={selected}
                        onClick={() => {
                          setManualOpsOpen(false);
                          setResearchSelection(
                            selected ? null : { preview: matchedPreview, candidate }
                          );
                        }}
                      >
                        {formatLegionTechLabel(candidate.researchId)} · Lv.
                        {candidate.currentLevel} → Lv.{candidate.savedLevel}
                      </Button>
                    );
                  })}
                </div>
                {activeResearch && (
                  <GameOperationWorkbench
                    key={`${role.id}:${matchedPreview.previewHash}:${activeResearch.researchId}`}
                    role={role}
                    lineupResearch={activeResearch}
                    title="科技单项升级"
                    compact
                  />
                )}
              </section>
            )}

            {/* Server-ordered execution steps */}
            {matchedPreview.steps && matchedPreview.steps.length > 0 && (
              <div
                role="region"
                aria-label="服务端预计执行顺序"
                className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 space-y-2 text-[12px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-semibold text-[var(--ink-primary)]">
                    服务端执行顺序（共 {matchedPreview.steps.length} 步）
                  </span>
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    区分站位步骤与勾选后才会执行的资产装配步骤
                  </span>
                </div>
                <ol className="space-y-1 text-[11px]">
                  {matchedPreview.steps.map((step, idx) => {
                    const isAsset = isOptionalAssetLineupStep(step);
                    return (
                      <li
                        key={`step-${idx}-${step.operation}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] bg-[var(--surface-panel)] px-2.5 py-1.5"
                      >
                        <span className="text-[var(--ink-primary)]">
                          <span className="mr-1.5 font-mono text-[var(--ink-muted)]">
                            {idx + 1}.
                          </span>
                          {formatLineupStepLabel(step)}
                        </span>
                        <Badge
                          tone={
                            isAsset
                              ? reviewState.restoreAssets
                                ? "accent"
                                : "neutral"
                              : "ok"
                          }
                          className="text-[10px]"
                        >
                          {isAsset
                            ? reviewState.restoreAssets
                              ? "可选装配（已勾选执行）"
                              : "可选装配（勾选后执行）"
                            : "站位步骤"}
                        </Badge>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {/* Planned Operations + Explicit Restore Checkbox */}
            <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] p-3 space-y-2.5">
              <div className="text-[11px] text-[var(--ink-secondary)]">
                {plannedOps && plannedOps.totalCount > 0 ? (
                  <span>
                    勾选下方装配选项后，预计执行{" "}
                    <strong className="font-semibold text-[var(--ink-primary)]">
                      {plannedOps.totalCount} 次
                    </strong>{" "}
                    资产操作：{plannedOps.descriptions.join("；")}（鱼灵与鱼珠成对装配合并计 1 次）。
                  </span>
                ) : (
                  <span>
                    暂无可恢复的资产。可以切换卡槽或调整站位。
                  </span>
                )}
              </div>

              <label
                htmlFor={restoreCheckboxId}
                className={`flex min-h-[44px] items-start gap-2.5 rounded-[8px] px-2 py-1.5 text-[12px] transition-colors ${
                  matchedPreview.canApply
                    ? "cursor-pointer hover:bg-[var(--surface-fill)]/50 text-[var(--ink-primary)]"
                    : "cursor-not-allowed opacity-60 text-[var(--ink-muted)]"
                }`}
              >
                <input
                  id={restoreCheckboxId}
                  type="checkbox"
                  checked={reviewState.restoreAssets}
                  disabled={!matchedPreview.canApply}
                  onChange={(e) =>
                    controllerRef.current?.setRestoreAssets(e.target.checked)
                  }
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--status-ok)] cursor-pointer disabled:cursor-not-allowed"
                />
                <span className="leading-5">
                  同时恢复已核验的可选资产（默认关闭）。水晶或洗练切面作用于武将，会反映到使用该武将的其他卡槽。
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-[var(--ink-muted)]">
                  将提交本次预览的实时卡槽与摘要指纹；若游戏状态变化则返回 409 并要求重新预览。
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    !matchedPreview.canApply || isBusyApplying || isSlotSyncing ||
                    currentApplication?.receipt?.status === "pending"
                  }
                  onClick={handleConfirmApply}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {reviewState.restoreAssets
                    ? "确认应用（含可选装配）"
                    : "确认应用（仅站位）"}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Post-Apply Readback Panel */}
        {matchedApplyResult && applyOutcome && (
          <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white px-4 py-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {applyOutcome.hasReadbackFailureOrStop ||
                matchedApplyResult.reviewMissing ? (
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--status-warn)]" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--status-ok)]" />
                )}
                <span className="text-[13px] font-semibold text-[var(--ink-primary)]">
                  应用回读核验 · {matchedApplyResult.lineupName}
                </span>
                <Badge tone="neutral">
                  {matchedApplyResult.restoreAssetsRequested
                    ? "本次已勾选可选装配"
                    : "本次未勾选资产装配"}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={isSlotSyncing || isBusyApplying || createMutation.isPending}
                  onClick={() => void handleManualSyncSlots()}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isSlotSyncing ? "animate-spin" : ""}`}
                  />
                  同步游戏卡槽
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => controllerRef.current?.dismissApplyResult()}
                >
                  收起回读
                </Button>
              </div>
            </div>

            <Alert tone={applyOutcome.tone} title={applyOutcome.title}>
              {applyOutcome.message}
            </Alert>

            <p className="text-[11px] text-[var(--ink-muted)]">
              说明：HTTP 200 仅确认站位已回读；资产行中的「已尝试发送命令」仅代表发起过写入，不能作为成功依据。
            </p>

            {matchedApplyResult.review && (
              <ReviewDetailBody
                review={matchedApplyResult.review}
                mode="readback"
                compact={compact}
              />
            )}
          </div>
        )}

        <FullLineupRestore state={fullRestore} />
        {/* Saved Cloud Lineups Cards */}
        {cloudQuery.isPending ? (
          <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white p-6 text-center text-xs text-[var(--ink-muted)]">
            正在读取服务端云端阵容...
          </div>
        ) : filteredSavedLineups.length === 0 ? (
          <div className="rounded-[14px] border border-[var(--border-subtle)] bg-white p-6 text-center text-xs text-[var(--ink-muted)]">
            暂无已保存阵容，点击上方「保存当前阵容」即可保存当前卡槽。
          </div>
        ) : (
          <div className="grid min-w-0 gap-[14px]">
            {filteredSavedLineups.map((item) => {
              const isSelected = reviewState.selectedLineupId === item.id;
              const isPreviewingThis =
                reviewState.phase === "previewing" && isSelected;
              const sameSlot = item.snapshot && activeSlot?.teamId === item.snapshot.teamId;
              const sameHeroes = sameSlot && activeSlot && item.snapshot &&
                activeSlot.heroes.length === item.snapshot.heroes.length &&
                item.snapshot.heroes.every((h) => activeSlot.heroes.some(
                  (live) => h.position === live.position && h.heroId === live.heroId
                ));
              return (
                <article
                  key={item.id}
                  className={`grid min-w-0 max-w-full gap-[14px] rounded-[14px] border bg-white p-[14px] shadow-[0_3px_12px_rgba(30,78,52,0.04)] transition-colors dark:bg-[var(--surface-panel)] ${
                    isSelected
                      ? "border-[var(--status-ok)]"
                      : "border-[var(--border-subtle)] dark:border-[var(--border-subtle)]"
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {renamingId === item.id ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input
                            value={renameText}
                            onChange={(e) => setRenameText(e.target.value)}
                            className="h-8 w-44 text-xs"
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={renameMutation.isPending}
                            onClick={() => void handleRename(item.id)}
                          >
                            确定
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setRenamingId(null)}
                          >
                            取消
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                          <h4 className="m-0 text-[15px] font-bold leading-[1.4] text-[var(--accent-primary-hover)] break-all dark:text-[var(--ink-primary)]">
                            {item.name}
                          </h4>
                          {item.snapshot ? (
                            <span className="rounded-[5px] bg-[var(--surface-tinted)] px-[7px] py-[2px] text-[11px] leading-[1.5] text-[var(--ink-muted)]">
                              {item.snapshot.teamId}号槽
                            </span>
                          ) : (
                            <span className="rounded-[5px] bg-[var(--surface-tinted)] px-[7px] py-[2px] text-[11px] leading-[1.5] text-[var(--ink-muted)]">
                              手工草稿（不可应用）
                            </span>
                          )}
                          {sameSlot && (
                            <span className="text-[11px] leading-[1.5] text-[var(--ink-secondary)]">
                              {sameHeroes ? "与当前站位一致" : "与当前站位不同"}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {formatShanghaiDateTime(item.updatedAt)}
                    </span>
                  </div>

                  {/* Formation Visual Body */}
                  {item.snapshot ? (
                    <TeamFormationGrid snapshot={item.snapshot} compact />
                  ) : (
                    <DraftSlotsGrid slots={item.slots} />
                  )}
                  {item.snapshot && <LineupEquipmentDetails snapshot={item.snapshot} />}

                  {item.snapshot && confirmDeleteId !== item.id && (
                    <Button className="w-full" size="sm"
                      disabled={isBusyApplying || isSlotSyncing || reviewState.phase === "previewing" || currentApplication?.receipt?.status === "pending"}
                      onClick={() => {
                        controllerRef.current?.invalidateLineup(item.id, "已切换到整套阵容核对");
                        void fullRestore.prepare(item);
                      }}>应用整套阵容</Button>
                  )}
                  {/* Card Footer Action Bar */}
                  <div className="grid grid-cols-3 gap-[6px] border-t border-[var(--border-subtle)] pt-[12px]">
                    {confirmDeleteId === item.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="inline-flex h-[38px] items-center justify-center rounded-[8px] border border-[var(--border-strong)] bg-white text-[12px] font-medium text-[var(--ink-secondary)] cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={deleteMutation.isPending}
                          onClick={() => void handleDelete(item)}
                          className="col-span-2 inline-flex h-[38px] items-center justify-center rounded-[8px] bg-[var(--status-danger)] text-[12px] font-semibold text-white cursor-pointer disabled:opacity-45"
                        >
                          确认删除
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={
                            !item.snapshot ||
                            isBusyApplying ||
                            isPreviewingThis ||
                            isSlotSyncing
                          }
                          onClick={() => handleRequestPreview(item)}
                          className="inline-flex h-[38px] items-center justify-center gap-1 rounded-[8px] bg-[var(--status-ok)] px-2 text-[12px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45 cursor-pointer"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>
                            {!item.snapshot
                              ? "不可应用"
                              : isPreviewingThis
                                ? "预览中..."
                                : "预览差异"}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label="重命名"
                          disabled={isBusyApplying}
                          onClick={() => {
                            setRenamingId(item.id);
                            setRenameText(item.name);
                          }}
                          className="inline-flex h-[38px] items-center justify-center gap-1 rounded-[8px] border border-[var(--border-strong)] bg-white px-2 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-tinted)] disabled:opacity-45 cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          <span>重命名</span>
                        </button>
                        <button
                          type="button"
                          aria-label="删除"
                          disabled={deleteMutation.isPending || isBusyApplying}
                          onClick={() => setConfirmDeleteId(item.id)}
                          className="inline-flex h-[38px] items-center justify-center gap-1 rounded-[8px] border border-[var(--status-danger)]/30 bg-[var(--status-danger-soft)] px-2 text-[12px] font-medium text-[var(--status-danger)] transition-colors hover:bg-[var(--status-danger-soft)] disabled:opacity-45 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>删除</span>
                        </button>
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Independent entry for hero/equipment/pearl manual operations (never triggered by lineup switch) */}
      <section className="rounded-[14px] border border-[var(--border-subtle)] bg-white p-3.5 space-y-3 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--accent-primary-hover)] dark:text-[var(--ink-primary)]">
              <Wrench className="h-3.5 w-3.5 text-[var(--status-ok)] dark:text-[var(--accent-primary)]" />
              <span>独立入口：武将、装备与鱼珠手动操作</span>
            </div>
            <p className="text-[11px] text-[var(--ink-secondary)] dark:text-[var(--ink-muted)]">
              「应用整套阵容」按快照分阶段恢复。只调站位或单独装配可用「预览差异」，其他单项操作可在下方分别核对。
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-expanded={manualOpsOpen}
            onClick={() => {
              setResearchSelection(null);
              setManualOpsOpen((v) => !v);
            }}
          >
            {manualOpsOpen ? "收起手动操作" : "展开武将/装备/鱼珠操作"}
          </Button>
        </div>

        {manualOpsOpen && (
          <GameOperationWorkbench
            role={role}
            allowedGroups={["heroes", "equipment_pearls"]}
            defaultKind="book.upgrade"
            title="武将图鉴与装备鱼珠手动操作"
            compact
          />
        )}
      </section>

      {/* Understated Safety Footnote */}
      <p className="m-0 px-0.5 text-[11px] leading-[1.6] text-[var(--ink-muted)]">
        {CLOUD_LINEUP_CONNECT_WARNING} {CLOUD_LINEUP_RESTORE_NOTE}
      </p>

      {onClose && (
        <div className="flex justify-end border-t border-[var(--border-subtle)] pt-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            完成
          </Button>
        </div>
      )}
    </div>
  );
}
