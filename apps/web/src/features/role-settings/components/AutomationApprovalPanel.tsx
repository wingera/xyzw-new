import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Flame,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type {
  AutomationApproval,
  AutomationApprovalKey,
  AutomationKey,
  AutomationPreview,
  DailyExtrasPreview,
  TorchPreview,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/Switch";
import { ApiClientError } from "@/lib/api-client";
import { isAbortError } from "@/features/game/campPreview";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";
import {
  fetchRoleAutomationApproval,
  previewRoleAutomation,
  previewRoleDailyExtras,
  previewRoleTorch,
  saveRoleAutomationApproval,
} from "@/features/role-settings/api";
import {
  ALL_APPROVAL_KEYS,
  ALL_AUTOMATION_KEYS,
  AUTOMATION_CHECK_STATUS_META,
  buildDailyExtrasPreviewDraft,
  buildRevokeAllAutomationPayload,
  buildUpdateAutomationPayload,
  createDraftFromApproval,
  DAILY_EXTRA_META,
  DAILY_EXTRA_STATUS_META,
  describeAutomationKeyMeta,
  formatAutomationApiError,
  formatAutomationExpense,
  isDraftBoundToApproval,
  reconcileApprovalAfterPreview,
  reconcileApprovalSnapshot,
  resolveEffectiveApprovalSummary,
  TORCH_OPTIONS,
  TORCH_STATUS_META,
  type AutomationDraft,
} from "@/features/role-settings/automation";
import type { RoleTaskSettingsValues } from "@/features/role-settings/catalog";
import { AutomationExtraOptionsSection } from "./AutomationExtraOptionsSection";

export interface AutomationApprovalSyncState {
  roleId: string;
  approval: AutomationApproval | null;
  loading: boolean;
  loadError: string | null;
}

interface AutomationApprovalPanelProps {
  roleId: string;
  roleName: string;
  roleSettingsUpdatedAt: string | null;
  currentSettings: RoleTaskSettingsValues;
  onApprovalChanged?: (approval: AutomationApproval) => void;
  onApprovalStateChange?: (state: AutomationApprovalSyncState) => void;
}

type SubTab = "grants" | "torch" | "daily" | "extra";

export function AutomationApprovalPanel({
  roleId,
  roleName,
  roleSettingsUpdatedAt,
  currentSettings,
  onApprovalChanged,
  onApprovalStateChange,
}: AutomationApprovalPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [subTab, setSubTab] = useState<SubTab>("grants");

  const [approval, setApproval] = useState<AutomationApproval | null>(null);
  const [draft, setDraft] = useState<AutomationDraft | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<{
    tone: "ok" | "warn" | "danger";
    message: string;
  } | null>(null);
  const [driftNotice, setDriftNotice] = useState<{
    tone: "warn" | "danger";
    message: string;
    requiresReload: boolean;
  } | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);

  // 27-task preview state
  const [selectedPreviewKeys, setSelectedPreviewKeys] = useState<
    AutomationKey[]
  >([]);
  const [cheerLegionInput, setCheerLegionInput] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewResult, setPreviewResult] = useState<AutomationPreview | null>(
    null
  );
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Torch preview state
  const [torchPreviewItemId, setTorchPreviewItemId] = useState<
    1008 | 1009 | 1010
  >(1008);
  const [torchPreviewLoading, setTorchPreviewLoading] = useState(false);
  const [torchPreview, setTorchPreview] = useState<TorchPreview | null>(null);
  const [torchPreviewError, setTorchPreviewError] = useState<string | null>(
    null
  );

  // Daily extras preview state
  const [dailyPreviewLoading, setDailyPreviewLoading] = useState(false);
  const [dailyPreview, setDailyPreview] = useState<DailyExtrasPreview | null>(
    null
  );
  const [dailyPreviewError, setDailyPreviewError] = useState<string | null>(
    null
  );

  const reqSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const onApprovalChangedRef = useRef(onApprovalChanged);
  onApprovalChangedRef.current = onApprovalChanged;
  const onApprovalStateChangeRef = useRef(onApprovalStateChange);
  onApprovalStateChangeRef.current = onApprovalStateChange;
  const approvalRef = useRef<AutomationApproval | null>(approval);
  approvalRef.current = approval;
  const draftRef = useRef<AutomationDraft | null>(draft);
  draftRef.current = draft;
  const lastAutoSyncVersionRef = useRef<string | null>(null);

  const abortActiveRequest = useCallback(() => {
    reqSeqRef.current += 1;
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
  }, []);

  const resetInFlightLoading = useCallback(() => {
    setLoading(false);
    setSaving(false);
    setPreviewLoading(false);
    setTorchPreviewLoading(false);
    setDailyPreviewLoading(false);
  }, []);

  const abortInFlight = useCallback(() => {
    abortActiveRequest();
    resetInFlightLoading();
  }, [abortActiveRequest, resetInFlightLoading]);

  const loadApproval = useCallback(
    async (options?: { preserveDraftOnDrift?: boolean }) => {
      const preserveDraft = Boolean(options?.preserveDraftOnDrift);
      if (!preserveDraft) {
        lastAutoSyncVersionRef.current = null;
      }
      abortInFlight();
      const seq = reqSeqRef.current;
      const ctrl = new AbortController();
      activeAbortRef.current = ctrl;
      setLoading(true);
      setLoadError(null);
      if (!preserveDraft) {
        setDriftNotice(null);
      }
      try {
        const data = await fetchRoleAutomationApproval(roleId, ctrl.signal);
        if (seq !== reqSeqRef.current) return;
        if (preserveDraft && approvalRef.current && draftRef.current) {
          const reconciled = reconcileApprovalSnapshot(
            approvalRef.current,
            draftRef.current,
            data,
            "settings_drift"
          );
          setApproval(reconciled.nextApproval);
          setDraft(reconciled.nextDraft);
          onApprovalChangedRef.current?.(reconciled.nextApproval);
          if (reconciled.autoReloaded) {
            setValidationErrors([]);
            setSaveNotice(null);
            if (reconciled.nextApproval.options["push.torch"]) {
              setTorchPreviewItemId(
                reconciled.nextApproval.options["push.torch"].itemId
              );
            } else {
              setTorchPreviewItemId(1008);
            }
            const cheerGrant = reconciled.nextApproval.grants.find(
              (g) => g.key === "club.monthlyCheer"
            );
            setCheerLegionInput(
              cheerGrant && cheerGrant.key === "club.monthlyCheer"
                ? cheerGrant.legionId
                : ""
            );
          }
          if (reconciled.notice) {
            setDriftNotice({
              tone: reconciled.requiresExplicitReload ? "danger" : "warn",
              message: reconciled.notice,
              requiresReload: reconciled.requiresExplicitReload,
            });
          } else {
            setDriftNotice(null);
          }
        } else {
          setApproval(data);
          setDraft(createDraftFromApproval(data));
          setValidationErrors([]);
          setDriftNotice(null);
          onApprovalChangedRef.current?.(data);
          if (data.options["push.torch"]) {
            setTorchPreviewItemId(data.options["push.torch"].itemId);
          } else {
            setTorchPreviewItemId(1008);
          }
          const cheerGrant = data.grants.find(
            (g) => g.key === "club.monthlyCheer"
          );
          setCheerLegionInput(
            cheerGrant && cheerGrant.key === "club.monthlyCheer"
              ? cheerGrant.legionId
              : ""
          );
        }
      } catch (error) {
        if (seq !== reqSeqRef.current || isAbortError(error)) return;
        if (!preserveDraft) {
          setApproval(null);
          setDraft(null);
        }
        setLoadError(formatAutomationApiError(error, "读取逐角色授权"));
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [abortInFlight, roleId]
  );

  useEffect(() => {
    lastAutoSyncVersionRef.current = null;
    setApproval(null);
    setDraft(null);
    setLoadError(null);
    setDriftNotice(null);
    setSelectedPreviewKeys([]);
    setCheerLegionInput("");
    setTorchPreviewItemId(1008);
    setPreviewResult(null);
    setPreviewError(null);
    setTorchPreview(null);
    setTorchPreviewError(null);
    setDailyPreview(null);
    setDailyPreviewError(null);
    setSaveNotice(null);
    setValidationErrors([]);
    resetInFlightLoading();
    void loadApproval();
    return () => {
      abortActiveRequest();
    };
  }, [roleId, loadApproval, abortActiveRequest, resetInFlightLoading]);

  useEffect(() => {
    onApprovalStateChangeRef.current?.({
      roleId,
      approval,
      loading,
      loadError,
    });
  }, [roleId, approval, loading, loadError]);

  const enabledAutomationKeys = useMemo(
    () =>
      ALL_AUTOMATION_KEYS.filter((k) => Boolean(currentSettings[k] === true)),
    [currentSettings]
  );

  const effectiveSummary = useMemo(
    () =>
      resolveEffectiveApprovalSummary({
        roleId,
        roleSettingsUpdatedAt,
        approval,
        loading,
        loadError,
      }),
    [roleId, roleSettingsUpdatedAt, approval, loading, loadError]
  );

  const settingsVersionDrifted = effectiveSummary.isDrifted;

  useEffect(() => {
    if (!roleSettingsUpdatedAt) return;
    if (!approval || approval.roleId !== roleId) return;
    if (approval.settingsUpdatedAt === roleSettingsUpdatedAt) {
      if (lastAutoSyncVersionRef.current === roleSettingsUpdatedAt) {
        lastAutoSyncVersionRef.current = null;
      }
      return;
    }
    if (lastAutoSyncVersionRef.current === roleSettingsUpdatedAt) {
      return;
    }
    lastAutoSyncVersionRef.current = roleSettingsUpdatedAt;
    void loadApproval({ preserveDraftOnDrift: true });
  }, [roleId, roleSettingsUpdatedAt, approval, loadApproval]);

  const togglePreviewKey = (key: AutomationKey) => {
    setSelectedPreviewKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleRunAutomationPreview = async (overrideKeys?: AutomationKey[]) => {
    const keys = overrideKeys ?? selectedPreviewKeys;
    if (keys.length === 0) {
      setPreviewError("请至少勾选 1 项待试算的自动任务（最多 27 项）。");
      return;
    }
    abortInFlight();
    const seq = reqSeqRef.current;
    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewResult(null);

    const trimmedCheer = cheerLegionInput.trim();
    const includeCheer =
      keys.includes("club.monthlyCheer") && /^[1-9]\d{0,30}$/.test(trimmedCheer);
    if (
      keys.includes("club.monthlyCheer") &&
      trimmedCheer.length > 0 &&
      !includeCheer
    ) {
      setPreviewLoading(false);
      setPreviewError("月赛助威试算军团 ID 必须为正整数。");
      return;
    }

    try {
      const res = await previewRoleAutomation(
        roleId,
        {
          keys,
          ...(includeCheer ? { cheerLegionId: trimmedCheer } : {}),
        },
        ctrl.signal
      );
      if (seq !== reqSeqRef.current) return;
      setPreviewResult(res);
      const currentApproval = approvalRef.current;
      const currentDraft = draftRef.current;
      // If local approval or draft base drifted in gameRoleId, approval version, or settings version,
      // refresh the server snapshot and strictly reconcile without rebinding a stale draft to a new version.
      if (
        !currentApproval ||
        !currentDraft ||
        currentApproval.gameRoleId !== res.gameRoleId ||
        currentApproval.updatedAt !== res.approvalUpdatedAt ||
        currentApproval.settingsUpdatedAt !== res.settingsUpdatedAt ||
        currentDraft.base.gameRoleId !== res.gameRoleId ||
        currentDraft.base.updatedAt !== res.approvalUpdatedAt ||
        currentDraft.base.settingsUpdatedAt !== res.settingsUpdatedAt
      ) {
        const fresh = await fetchRoleAutomationApproval(roleId, ctrl.signal);
        if (seq !== reqSeqRef.current) return;
        const reconciled = reconcileApprovalAfterPreview(
          approvalRef.current,
          draftRef.current,
          fresh
        );
        setApproval(reconciled.nextApproval);
        setDraft(reconciled.nextDraft);
        onApprovalChangedRef.current?.(reconciled.nextApproval);
        if (reconciled.autoReloaded) {
          setValidationErrors([]);
          setSaveNotice(null);
          if (reconciled.nextApproval.options["push.torch"]) {
            setTorchPreviewItemId(
              reconciled.nextApproval.options["push.torch"].itemId
            );
          }
        }
        if (reconciled.notice) {
          setDriftNotice({
            tone: reconciled.requiresExplicitReload ? "danger" : "warn",
            message: reconciled.notice,
            requiresReload: reconciled.requiresExplicitReload,
          });
        }
      }
    } catch (error) {
      if (seq !== reqSeqRef.current || isAbortError(error)) return;
      setPreviewError(formatAutomationApiError(error, "自动任务试算"));
    } finally {
      if (seq === reqSeqRef.current) {
        setPreviewLoading(false);
      }
    }
  };

  const handleRunTorchPreview = async () => {
    abortInFlight();
    const seq = reqSeqRef.current;
    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    setTorchPreviewLoading(true);
    setTorchPreviewError(null);
    setTorchPreview(null);
    try {
      const res = await previewRoleTorch(roleId, torchPreviewItemId, ctrl.signal);
      if (seq !== reqSeqRef.current) return;
      setTorchPreview(res);
    } catch (error) {
      if (seq !== reqSeqRef.current || isAbortError(error)) return;
      setTorchPreviewError(formatAutomationApiError(error, "推图火把试算"));
    } finally {
      if (seq === reqSeqRef.current) {
        setTorchPreviewLoading(false);
      }
    }
  };

  const handleRunDailyPreview = async () => {
    if (!draft) return;
    const built = buildDailyExtrasPreviewDraft(draft.options);
    if (!built.ok) {
      setDailyPreviewError(built.error);
      return;
    }
    abortInFlight();
    const seq = reqSeqRef.current;
    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    setDailyPreviewLoading(true);
    setDailyPreviewError(null);
    setDailyPreview(null);
    try {
      const res = await previewRoleDailyExtras(roleId, built.draft, ctrl.signal);
      if (seq !== reqSeqRef.current) return;
      setDailyPreview(res);
    } catch (error) {
      if (seq !== reqSeqRef.current || isAbortError(error)) return;
      setDailyPreviewError(formatAutomationApiError(error, "扩展日常试算"));
    } finally {
      if (seq === reqSeqRef.current) {
        setDailyPreviewLoading(false);
      }
    }
  };

  const handleSave = async () => {
    if (!approval || !draft) return;
    setSaveNotice(null);
    const built = buildUpdateAutomationPayload(draft, approval);
    if (!built.ok) {
      setValidationErrors(built.errors);
      return;
    }
    setValidationErrors([]);
    abortInFlight();
    const seq = reqSeqRef.current;
    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    setSaving(true);
    try {
      const updated = await saveRoleAutomationApproval(
        roleId,
        built.payload,
        ctrl.signal
      );
      if (seq !== reqSeqRef.current) return;
      setApproval(updated);
      setDraft(createDraftFromApproval(updated));
      setDriftNotice(null);
      onApprovalChangedRef.current?.(updated);
      setSaveNotice({
        tone: "ok",
        message: `已保存任务参数（${updated.grants.length} 项可选参数、${Object.keys(updated.options).length} 项扩展设置）。保存本身不启动任务，开启对应开关后将按系统设定的执行时间自动触发。`,
      });
    } catch (error) {
      if (seq !== reqSeqRef.current || isAbortError(error)) return;
      setSaveNotice({
        tone: "danger",
        message: formatAutomationApiError(error, "保存逐角色授权"),
      });
      if (error instanceof ApiClientError && error.status === 409) {
        void loadApproval();
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setSaving(false);
      }
    }
  };

  const handleRevokeAll = async () => {
    if (!approval) return;
    setSaveNotice(null);
    setValidationErrors([]);
    abortInFlight();
    const seq = reqSeqRef.current;
    const ctrl = new AbortController();
    activeAbortRef.current = ctrl;
    setSaving(true);
    try {
      const updated = await saveRoleAutomationApproval(
        roleId,
        buildRevokeAllAutomationPayload(approval),
        ctrl.signal
      );
      if (seq !== reqSeqRef.current) return;
      setApproval(updated);
      setDraft(createDraftFromApproval(updated));
      setDriftNotice(null);
      onApprovalChangedRef.current?.(updated);
      setSaveNotice({
        tone: "warn",
        message:
          "已撤回当前角色的全部逐项授权并清空所有扩展选项。如需停用具体任务，请同时关闭上方对应任务开关。",
      });
    } catch (error) {
      if (seq !== reqSeqRef.current || isAbortError(error)) return;
      setSaveNotice({
        tone: "danger",
        message: formatAutomationApiError(error, "撤回全部授权"),
      });
      if (error instanceof ApiClientError && error.status === 409) {
        void loadApproval();
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setSaving(false);
      }
    }
  };

  const draftVersionMismatch = Boolean(
    approval && draft && !isDraftBoundToApproval(draft, approval)
  );

  const reloadDraftFromLatestApproval = () => {
    if (!approval) return;
    setDraft(createDraftFromApproval(approval));
    setDriftNotice(null);
    setValidationErrors([]);
    setSaveNotice(null);
    if (approval.options["push.torch"]) {
      setTorchPreviewItemId(approval.options["push.torch"].itemId);
    }
    const cheerGrant = approval.grants.find((g) => g.key === "club.monthlyCheer");
    setCheerLegionInput(
      cheerGrant && cheerGrant.key === "club.monthlyCheer"
        ? cheerGrant.legionId
        : ""
    );
  };

  const applyPreviewRecommendation = (
    key: AutomationApprovalKey,
    amount?: number,
    legionId?: string | null
  ) => {
    if (draftVersionMismatch) return;
    setDraft((prev) => {
      if (!prev) return prev;
      const cur = prev.grants[key];
      return {
        ...prev,
        grants: {
          ...prev.grants,
          [key]: {
            enabled: true,
            maxCostInput:
              key === "club.monthlyCheer"
                ? "1"
                : amount !== undefined
                  ? String(amount)
                  : cur.maxCostInput,
            legionIdInput: legionId ?? cur.legionIdInput,
          },
        },
      };
    });
  };

  const busy =
    loading ||
    saving ||
    previewLoading ||
    torchPreviewLoading ||
    dailyPreviewLoading;
  const editDisabled = saving || draftVersionMismatch;

  return (
    <Panel className="overflow-hidden border border-[var(--accent-primary)]/25">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() =>
            setExpanded((prev) => {
              const next = !prev;
              if (next) {
                void loadApproval({ preserveDraftOnDrift: true });
              }
              return next;
            })
          }
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-[14px] font-semibold text-[var(--ink-primary)]">
              <span>27 项条件任务试算、可选参数与扩展选项</span>
              {effectiveSummary.status === "synced" ? (
                <>
                  <Badge
                    tone={
                      (effectiveSummary.grantsCount ?? 0) > 0 ? "ok" : "neutral"
                    }
                  >
                    已设参数 {effectiveSummary.grantsCount ?? 0}/18
                  </Badge>
                  <Badge
                    tone={
                      (effectiveSummary.optionsCount ?? 0) > 0
                        ? "accent"
                        : "neutral"
                    }
                  >
                    扩展选项 {effectiveSummary.optionsCount ?? 0}
                  </Badge>
                </>
              ) : effectiveSummary.status === "error" ? (
                <Badge tone="danger">参数读取失败 · 待核对</Badge>
              ) : effectiveSummary.status === "drifted" ? (
                <Badge tone="warn">设置已更新 · 可按需重读</Badge>
              ) : (
                <Badge tone="neutral">参数读取中...</Badge>
              )}
              {draftVersionMismatch && (
                <Badge tone="danger">草稿基于旧版本 · 需重载</Badge>
              )}
            </div>
            <p className="text-[11px] text-[var(--ink-secondary)]">
              任务开关打开即可直接执行，不再需要单独授权；以下预算上限与军团目标为可选任务参数（改设置或续期不失效，不进入模板或分享短码）。4
              项安全禁用项（人民币礼包/删信）按策略跳过。
            </p>
          </div>
          {expanded ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
          )}
        </button>

        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void loadApproval()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          重读参数
        </Button>
      </div>

      {expanded && (
        <div className="space-y-4 border-t border-[var(--border-subtle)] p-4">
          {loadError && (
            <Alert tone="danger" title="无法读取逐角色授权状态">
              {loadError}
            </Alert>
          )}

          {approval && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-[var(--surface-fill)]/55 px-3 py-2 text-[11px] text-[var(--ink-secondary)]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
                <span>
                  游戏身份：
                  <strong className="text-[var(--ink-primary)]">
                    {approval.gameRoleId ?? "待核实（需先试算）"}
                  </strong>
                </span>
                <span>
                  绑定设置版本：{formatShanghaiDateTime(approval.settingsUpdatedAt)}
                </span>
                <span>
                  授权版本：{formatShanghaiDateTime(approval.updatedAt)}
                </span>
              </div>
              {approval.gameRoleId === null && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void handleRunAutomationPreview([
                      enabledAutomationKeys[0] ?? "event.recruitWelfare",
                    ])
                  }
                >
                  <Eye className="h-3.5 w-3.5" />
                  只读试算并核实身份
                </Button>
              )}
            </div>
          )}

          {approval && approval.gameRoleId === null && (
            <Alert tone="warn" title="尚未核实当前角色游戏 ID">
              未确认游戏身份时不可提交授权或扩展选项（可先点击右上角「只读试算并核实身份」联网确认后重新读取授权版本；主动试算可能影响在线会话）。
            </Alert>
          )}

          {settingsVersionDrifted && (
            <Alert tone="warn" title="角色设置版本已变化">
              你刚刚修改过上方角色设置。请先点击「重读授权」获取最新设置版本与授权版本后再人工核对保存（切勿重放旧版本确认）。
            </Alert>
          )}

          {(driftNotice || draftVersionMismatch) && (
            <Alert
              tone={
                draftVersionMismatch || driftNotice?.tone === "danger"
                  ? "danger"
                  : "warn"
              }
              title={
                draftVersionMismatch
                  ? "草稿基于旧版本，已禁止直接保存"
                  : "服务端授权状态已更新并重载"
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {driftNotice?.message ??
                    "检测到服务端授权版本、设置版本或游戏身份已变化。当前草稿基于旧版本生成，禁止直接以新版本提交旧授权；请重载最新授权后再重新核对。"}
                </span>
                {draftVersionMismatch && approval && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={reloadDraftFromLatestApproval}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    重载最新授权
                  </Button>
                )}
              </div>
            </Alert>
          )}

          {/* Sub-navigation */}
          <div className="flex flex-wrap gap-1.5 rounded-[12px] bg-[var(--surface-fill)] p-1 text-[12px]">
            {(
              [
                { id: "grants", label: "27 项试算 & 18 项授权" },
                { id: "torch", label: "推图自动火把" },
                { id: "daily", label: "三项扩展日常" },
                { id: "extra", label: "卡槽 / 题表 / 黑市兜底" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id)}
                className={`cursor-pointer rounded-[9px] px-3 py-1.5 font-medium transition-colors ${
                  subTab === item.id
                    ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {draft && approval && subTab === "grants" && (
            <div className="space-y-4">
              {/* Preview Selector & Trigger */}
              <div className="space-y-2.5 rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                      主动只读试算（27 项自动任务）
                    </div>
                    <p className="text-[11px] text-[var(--ink-muted)]">
                      点击后连接游戏服核对条件、费用与军团目标（可能顶号），不执行购买、报名、领取或预占次数。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setSelectedPreviewKeys([...ALL_AUTOMATION_KEYS])}
                    >
                      全选 27 项
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy || enabledAutomationKeys.length === 0}
                      onClick={() =>
                        setSelectedPreviewKeys([...enabledAutomationKeys])
                      }
                    >
                      已开项 ({enabledAutomationKeys.length})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setSelectedPreviewKeys([...ALL_APPROVAL_KEYS])}
                    >
                      18 项需授权
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy || selectedPreviewKeys.length === 0}
                      onClick={() => setSelectedPreviewKeys([])}
                    >
                      清空
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {ALL_AUTOMATION_KEYS.map((key) => {
                    const meta = describeAutomationKeyMeta(key);
                    const selected = selectedPreviewKeys.includes(key);
                    const switchOn = Boolean(currentSettings[key] === true);
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={selected}
                        disabled={busy}
                        onClick={() => togglePreviewKey(key)}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                          selected
                            ? "border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] font-semibold text-[var(--accent-primary)]"
                            : "border-[var(--border-subtle)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        <span>{meta.label}</span>
                        {switchOn && (
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />
                        )}
                      </button>
                    );
                  })}
                </div>

                {selectedPreviewKeys.includes("club.monthlyCheer") && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-[12px]">
                    <label
                      htmlFor={`cheer-legion-${roleId}`}
                      className="text-[var(--ink-secondary)]"
                    >
                      月赛助威试算军团 ID（可选）：
                    </label>
                    <Input
                      id={`cheer-legion-${roleId}`}
                      type="text"
                      inputMode="numeric"
                      value={cheerLegionInput}
                      onChange={(e) => setCheerLegionInput(e.target.value)}
                      placeholder="正整数军团 ID"
                      className="h-8 w-44 font-mono text-xs"
                    />
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy || selectedPreviewKeys.length === 0}
                    onClick={() => void handleRunAutomationPreview()}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {previewLoading
                      ? "正在联网试算..."
                      : `联网试算所选 (${selectedPreviewKeys.length})`}
                  </Button>
                </div>

                {previewError && <Alert tone="danger">{previewError}</Alert>}

                {previewResult && (
                  <div className="space-y-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3 text-[12px]">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-muted)] font-mono tabular-nums">
                      <span>
                        试算时间：{formatShanghaiDateTime(previewResult.checkedAt)}{" "}
                        · 游戏 ID {previewResult.gameRoleId}
                      </span>
                      <span>
                        共 {previewResult.items.length} 项（ready 仅代表本次条件满足）
                      </span>
                    </div>
                    <div className="max-h-72 divide-y divide-[var(--border-subtle)] overflow-y-auto">
                      {previewResult.items.map((item) => {
                        const meta = describeAutomationKeyMeta(item.key);
                        const st = AUTOMATION_CHECK_STATUS_META[item.status];
                        const isApprovalKey = meta.requiresApproval;
                        return (
                          <div
                            key={item.key}
                            className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-[var(--ink-primary)]">
                                  {meta.label}
                                </span>
                                <Badge tone={st.tone}>{st.label}</Badge>
                                <Badge tone="neutral">{meta.moduleLabel}</Badge>
                                {meta.parentLabel && (
                                  <span className="text-[10px] text-[var(--ink-muted)]">
                                    依赖：{meta.parentLabel}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-[var(--ink-secondary)]">
                                {item.reason}
                              </p>
                              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                                <span>
                                  报价：{formatAutomationExpense(item.expense)}
                                </span>
                                {item.legionId && (
                                  <span>目标军团：{item.legionId}</span>
                                )}
                              </div>
                            </div>
                            {isApprovalKey &&
                              (item.expense || item.legionId) && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={editDisabled}
                                  onClick={() =>
                                    applyPreviewRecommendation(
                                      item.key as AutomationApprovalKey,
                                      item.expense?.amount,
                                      item.legionId
                                    )
                                  }
                                >
                                  填入下方授权
                                </Button>
                              )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* 18 Per-role Approval Grants */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                    逐角色显式授权清单（18 项：16 项消耗额度 + 营地报名 + 月赛助威）
                  </div>
                  <span className="text-[11px] text-[var(--ink-muted)]">
                    已有 true 开关不会自动生效，须在此逐项勾选并设置上限/军团后保存
                  </span>
                </div>

                <div className="divide-y divide-[var(--border-subtle)] rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)]">
                  {ALL_APPROVAL_KEYS.map((key) => {
                    const meta = describeAutomationKeyMeta(key);
                    const row = draft.grants[key];
                    const isCampSignup = key === "club.campSignup";
                    const isMonthlyCheer = key === "club.monthlyCheer";
                    const switchOn = Boolean(currentSettings[key] === true);
                    return (
                      <div
                        key={key}
                        className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <input
                            id={`grant-${roleId}-${key}`}
                            type="checkbox"
                            checked={row.enabled}
                            disabled={editDisabled}
                            onChange={(e) =>
                              setDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      grants: {
                                        ...prev.grants,
                                        [key]: {
                                          ...prev.grants[key],
                                          enabled: e.target.checked,
                                        },
                                      },
                                    }
                                  : prev
                              )
                            }
                            className="mt-1 h-4 w-4 accent-[var(--accent-primary)]"
                          />
                          <label
                            htmlFor={`grant-${roleId}-${key}`}
                            className="min-w-0 cursor-pointer space-y-0.5"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-[var(--ink-primary)]">
                              <span>{meta.label}</span>
                              <Badge tone="neutral" className="text-[10px]">
                                {meta.moduleLabel}
                              </Badge>
                              <Badge
                                tone={switchOn ? "ok" : "neutral"}
                                className="text-[10px]"
                              >
                                {switchOn ? "开关已开" : "开关关闭"}
                              </Badge>
                            </div>
                            <div className="text-[11px] text-[var(--ink-muted)]">
                              {isCampSignup
                                ? "须指定本军团正整数 ID（周日 20:00–24:00）"
                                : isMonthlyCheer
                                  ? "须指定目标军团 ID，单次固定上限 1 个拍手器"
                                  : "设置单次允许消耗的该种物品或金砖最大整数数量（1–1,000,000）"}
                            </div>
                          </label>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2 pl-6 sm:pl-0">
                          {(isCampSignup || isMonthlyCheer) && (
                            <Input
                              type="text"
                              inputMode="numeric"
                              aria-label={`${meta.label}军团 ID`}
                              placeholder="军团 ID"
                              disabled={!row.enabled || editDisabled}
                              value={row.legionIdInput}
                              onChange={(e) =>
                                setDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        grants: {
                                          ...prev.grants,
                                          [key]: {
                                            ...prev.grants[key],
                                            legionIdInput: e.target.value,
                                          },
                                        },
                                      }
                                    : prev
                                )
                              }
                              className="h-8 w-32 font-mono text-xs"
                            />
                          )}
                          {isMonthlyCheer && (
                            <Badge tone="neutral" className="font-mono text-[11px]">
                              上限固定 1
                            </Badge>
                          )}
                          {!isCampSignup && !isMonthlyCheer && (
                            <Input
                              type="text"
                              inputMode="numeric"
                              aria-label={`${meta.label}额度上限`}
                              placeholder="额度上限"
                              disabled={!row.enabled || editDisabled}
                              value={row.maxCostInput}
                              onChange={(e) =>
                                setDraft((prev) =>
                                  prev
                                    ? {
                                        ...prev,
                                        grants: {
                                          ...prev.grants,
                                          [key]: {
                                            ...prev.grants[key],
                                            maxCostInput: e.target.value,
                                          },
                                        },
                                      }
                                    : prev
                                )
                              }
                              className="h-8 w-32 font-mono text-xs"
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {draft && approval && subTab === "torch" && (
            <div className="space-y-3.5">
              <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5 space-y-3">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--ink-primary)]">
                  <Flame className="h-4 w-4 text-[var(--status-warn)]" />
                  <span>B2 推图自动火把配置（跨类型每日共用 1 次上限）</span>
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                  仅在推图模块首次确认关卡和阵容后检查，库存充足且当前无火把生效时下发 1
                  份并回读核验；超时或回读不符立即停止，绝不补发、购买、换用其他类型或叠加。
                </p>

                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="space-y-1 text-[12px]">
                    <span className="font-medium text-[var(--ink-primary)]">
                      自动使用火把类型（保存后生效）
                    </span>
                    <select
                      aria-label="推图自动火把类型"
                      value={draft.options.pushTorchItemId}
                      disabled={editDisabled}
                      onChange={(e) => {
                        const val = e.target.value as
                          | ""
                          | "1008"
                          | "1009"
                          | "1010";
                        setDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                options: {
                                  ...prev.options,
                                  pushTorchItemId: val,
                                },
                              }
                            : prev
                        );
                        if (val) {
                          setTorchPreviewItemId(
                            Number(val) as 1008 | 1009 | 1010
                          );
                        }
                      }}
                      className="h-9 w-full rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 text-xs text-[var(--ink-primary)]"
                    >
                      <option value="">关闭自动火把（默认）</option>
                      {TORCH_OPTIONS.map((t) => (
                        <option key={t.itemId} value={String(t.itemId)}>
                          {t.label}（#{t.itemId} · ≥{t.minLevel}关 ·{" "}
                          {t.durationLabel} · 1次/日）
                        </option>
                      ))}
                    </select>
                  </label>

                  <div className="space-y-1 text-[12px]">
                    <span className="block font-medium text-[var(--ink-primary)]">
                      联网只读试算（不消耗火把，可能顶号）
                    </span>
                    <div className="flex items-center gap-2">
                      <select
                        aria-label="试算火把类型"
                        value={String(torchPreviewItemId)}
                        disabled={torchPreviewLoading}
                        onChange={(e) =>
                          setTorchPreviewItemId(
                            Number(e.target.value) as 1008 | 1009 | 1010
                          )
                        }
                        className="h-9 flex-1 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-2.5 text-xs text-[var(--ink-primary)]"
                      >
                        {TORCH_OPTIONS.map((t) => (
                          <option key={t.itemId} value={String(t.itemId)}>
                            {t.label} (#{t.itemId})
                          </option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void handleRunTorchPreview()}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {torchPreviewLoading ? "试算中..." : "试算火把"}
                      </Button>
                    </div>
                  </div>
                </div>

                {torchPreviewError && (
                  <Alert tone="danger">{torchPreviewError}</Alert>
                )}

                {torchPreview && (
                  <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3 space-y-1.5 text-[12px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge tone={TORCH_STATUS_META[torchPreview.status].tone}>
                          {TORCH_STATUS_META[torchPreview.status].label}
                        </Badge>
                        <span className="font-mono text-xs text-[var(--ink-primary)]">
                          火把 #{torchPreview.itemId}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                        {formatShanghaiDateTime(torchPreview.checkedAt)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 font-mono text-[11px] tabular-nums">
                      <div>当前关卡：{torchPreview.level}</div>
                      <div>
                        背包库存：
                        {torchPreview.stock === null
                          ? "未知"
                          : torchPreview.stock}
                      </div>
                      <div>
                        剩余生效：
                        {torchPreview.activeSeconds === null
                          ? "未知"
                          : `${torchPreview.activeSeconds} 秒`}
                      </div>
                      <div>单次时长：{torchPreview.durationSeconds} 秒</div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {draft && approval && subTab === "daily" && (
            <div className="space-y-3.5">
              <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--ink-primary)]">
                    <Sparkles className="h-4 w-4 text-[var(--accent-primary)]" />
                    <span>另行启用的三项扩展日常任务（归属 daily-tasks）</span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busy || draftVersionMismatch}
                    onClick={() => void handleRunDailyPreview()}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {dailyPreviewLoading ? "试算中..." : "试算已勾选日常"}
                  </Button>
                </div>
                <p className="text-[11px] text-[var(--ink-secondary)]">
                  缺项即关闭，与模板、155
                  项原设置和手动助手隔离；所有每日上限按上海自然日计算，保存不触发上号。
                </p>

                <div className="divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)]">
                  {/* Arena Pass */}
                  <div className="flex items-center justify-between gap-3 p-3">
                    <div className="space-y-0.5">
                      <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
                        {DAILY_EXTRA_META["daily.arenaPass"].label}
                      </div>
                      <p className="text-[11px] text-[var(--ink-muted)]">
                        {DAILY_EXTRA_META["daily.arenaPass"].hint}
                      </p>
                    </div>
                    <Switch
                      checked={draft.options.arenaPass}
                      disabled={editDisabled}
                      label={DAILY_EXTRA_META["daily.arenaPass"].label}
                      onCheckedChange={(checked) =>
                        setDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                options: { ...prev.options, arenaPass: checked },
                              }
                            : prev
                        )
                      }
                    />
                  </div>

                  {/* Hangup Extend */}
                  <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-0.5">
                      <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
                        {DAILY_EXTRA_META["daily.hangupExtend"].label}
                      </div>
                      <p className="text-[11px] text-[var(--ink-muted)]">
                        {DAILY_EXTRA_META["daily.hangupExtend"].hint}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        type="text"
                        inputMode="numeric"
                        aria-label="挂机自动加钟每日上限"
                        disabled={!draft.options.hangupExtendEnabled || editDisabled}
                        value={draft.options.hangupExtendMaxPerDay}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  options: {
                                    ...prev.options,
                                    hangupExtendMaxPerDay: e.target.value,
                                  },
                                }
                              : prev
                          )
                        }
                        className="h-8 w-20 font-mono text-xs"
                      />
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        次/日 (1–4)
                      </span>
                      <Switch
                        checked={draft.options.hangupExtendEnabled}
                        disabled={editDisabled}
                        label={DAILY_EXTRA_META["daily.hangupExtend"].label}
                        onCheckedChange={(checked) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  options: {
                                    ...prev.options,
                                    hangupExtendEnabled: checked,
                                  },
                                }
                              : prev
                          )
                        }
                      />
                    </div>
                  </div>

                  {/* Monthly Arena */}
                  <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-0.5">
                      <div className="text-[12px] font-semibold text-[var(--ink-primary)]">
                        {DAILY_EXTRA_META["daily.monthlyArena"].label}
                      </div>
                      <p className="text-[11px] text-[var(--ink-muted)]">
                        {DAILY_EXTRA_META["daily.monthlyArena"].hint}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        type="text"
                        inputMode="numeric"
                        aria-label="月度竞技场每日上限"
                        disabled={!draft.options.monthlyArenaEnabled || editDisabled}
                        value={draft.options.monthlyArenaMaxPerDay}
                        onChange={(e) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  options: {
                                    ...prev.options,
                                    monthlyArenaMaxPerDay: e.target.value,
                                  },
                                }
                              : prev
                          )
                        }
                        className="h-8 w-20 font-mono text-xs"
                      />
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        次/日 (1–10)
                      </span>
                      <Switch
                        checked={draft.options.monthlyArenaEnabled}
                        disabled={editDisabled}
                        label={DAILY_EXTRA_META["daily.monthlyArena"].label}
                        onCheckedChange={(checked) =>
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  options: {
                                    ...prev.options,
                                    monthlyArenaMaxPerDay:
                                      prev.options.monthlyArenaMaxPerDay,
                                    monthlyArenaEnabled: checked,
                                  },
                                }
                              : prev
                          )
                        }
                      />
                    </div>
                  </div>
                </div>

                {dailyPreviewError && (
                  <Alert tone="danger">{dailyPreviewError}</Alert>
                )}

                {dailyPreview && (
                  <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3 space-y-2 text-[12px]">
                    <div className="flex items-center justify-between text-[11px] text-[var(--ink-muted)] font-mono tabular-nums">
                      <span>扩展日常试算结果（不授予执行资格、不发起挑战）</span>
                      <span>{formatShanghaiDateTime(dailyPreview.checkedAt)}</span>
                    </div>
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {dailyPreview.items.map((item) => {
                        const st = DAILY_EXTRA_STATUS_META[item.status];
                        return (
                          <div key={item.key} className="py-2 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-[var(--ink-primary)]">
                                {DAILY_EXTRA_META[item.key].label}
                              </span>
                              <Badge tone={st.tone}>{st.label}</Badge>
                              <span className="font-mono text-[11px] text-[var(--ink-secondary)]">
                                计划次数：{item.planned}
                              </span>
                            </div>
                            <p className="text-[11px] text-[var(--ink-muted)]">
                              {item.reason}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {draft && approval && subTab === "extra" && (
            <AutomationExtraOptionsSection
              draft={draft}
              editDisabled={editDisabled}
              setDraft={setDraft}
            />
          )}

          {validationErrors.length > 0 && (
            <Alert tone="danger" title="请先修正以下字段">
              <ul className="list-disc pl-4 space-y-0.5 text-[12px]">
                {validationErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </Alert>
          )}

          {saveNotice && (
            <Alert tone={saveNotice.tone}>
              <div className="flex items-center gap-1.5">
                {saveNotice.tone === "ok" ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : (
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                )}
                <span>{saveNotice.message}</span>
              </div>
            </Alert>
          )}

          {approval && draft && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    busy ||
                    draftVersionMismatch ||
                    settingsVersionDrifted ||
                    Boolean(loadError)
                  }
                  onClick={() => void handleSave()}
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? "保存中..." : "保存参数与扩展设置"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={reloadDraftFromLatestApproval}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {draftVersionMismatch ? "重载最新授权" : "还原已保存"}
                </Button>
              </div>
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => void handleRevokeAll()}
              >
                撤回全部授权并清空扩展
              </Button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
