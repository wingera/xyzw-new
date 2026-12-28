import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  FileArchive,
  Link2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Square,
  Upload,
} from "lucide-react";
import type { z } from "zod";
import {
  BIN_MAX_BYTES,
  BIN_PREVIEW_FILE_BYTES,
  BIN_PREVIEW_FILES,
  BinUploadSchema,
  CreateRoleRequestSchema,
  ImportUrlSchema,
  ScanImportSchema,
  AuthorizedRolesSchema,
  WechatAvailabilitySchema,
  type BatchImportRolesResponse,
  type BinBatchPreview,
  type CreateRoleRequest,
  type RoleSummary,
  ScanStartSchema,
  ScanStatusSchema,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { Tabs } from "@/components/ui/Tabs";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth.store";
import {
  useBinBatchPreviewMutation,
  useBinFilesQuery,
  useBinImportPreviewMutation,
  useConfirmBinImportMutation,
  useUploadBinMutation,
  type BinImportPreviewResponse,
} from "@/features/tokens/api";
import {
  buildBinBatchImportPayload,
  createBinPreviewSessionGuard,
  describeBinPreviewFileStatus,
  isBinPreviewExpired,
  validateBinBatchPreviewFiles,
  type BinPreviewSessionGuard,
  type BinPreviewVariant,
} from "@/features/tokens/binBatchPreview";
import {
  formatBinConflictMessage,
  formatRoleOptionLabel,
  formatWxImportFeedback,
  type WxImportFeedbackOptions,
} from "@/features/tokens/binDisplay";
import {
  buildImportFeedbackOptions,
  refreshRolesAndBins,
  runWxScanImportAndRefresh,
} from "@/features/tokens/importRefresh";
import {
  formatWxRolePower,
  formatWxSelectAllLabel,
  hasDuplicateWxRoleNames,
  hasWxRolePower,
  toggleAllWxRoleSelection,
  toggleWxRoleSelection,
} from "@/features/tokens/wxRoleDisplay";
import {
  formatBytes,
  guessRoleIdFromFilename,
  inspectBase64Token,
  parseBatchLines,
  parseUrlTokenSource,
  type PendingBinUpload,
} from "@/features/tokens/tokenImportHelpers";

export type ImportMode = "manual" | "url" | "bin" | "wxqrcode" | "batch";

type ScanStart = z.infer<typeof ScanStartSchema>;
type AuthorizedRole = z.infer<typeof AuthorizedRolesSchema>["items"][number];

interface TokenImportCenterDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMode?: ImportMode;
  roles: RoleSummary[];
  submitting: boolean;
  onCreateSingle: (payload: CreateRoleRequest) => Promise<void>;
  onBatchImport: (entries: CreateRoleRequest[]) => Promise<void>;
  onBinUploaded?: (count: number) => void;
  onWxImported?: (
    res: BatchImportRolesResponse,
    options?: WxImportFeedbackOptions
  ) => void;
}

export function TokenImportCenterDialog({
  open,
  onOpenChange,
  initialMode = "manual",
  roles,
  submitting,
  onCreateSingle,
  onBatchImport,
  onBinUploaded,
  onWxImported,
}: TokenImportCenterDialogProps) {
  const queryClient = useQueryClient();
  const currentUserId = useAuthStore((s) => s.user?.id ?? "");
  const binsQuery = useBinFilesQuery();
  const uploadBinMutation = useUploadBinMutation();
  const binPreviewMutation = useBinImportPreviewMutation();
  const binBatchPreviewMutation = useBinBatchPreviewMutation();
  const binConfirmMutation = useConfirmBinImportMutation();
  const binDefaultRoleSelectId = useId();
  const scannedRolesWithoutBin = binsQuery.data?.scannedRolesWithoutBin ?? [];
  const missingByRoleId = useMemo(
    () => new Map(scannedRolesWithoutBin.map((role) => [role.roleId, role])),
    [scannedRolesWithoutBin]
  );
  const [mode, setMode] = useState<ImportMode>(initialMode);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [okMessage, setOkMessage] = useState<string | null>(null);
  const [refreshWarning, setRefreshWarning] = useState<{
    result: BatchImportRolesResponse;
    options: WxImportFeedbackOptions;
    retrying: boolean;
  } | null>(null);

  useEffect(() => {
    if (open) {
      if (initialMode !== "bin") {
        invalidateBinPreview();
      }
      setMode(initialMode);
      setErrorMessage(null);
      setOkMessage(null);
      setRefreshWarning(null);
    }
  }, [open, initialMode]);

  // Manual state
  const [manualName, setManualName] = useState("");
  const [manualServer, setManualServer] = useState("");
  const [manualToken, setManualToken] = useState("");
  const [manualAutoTask, setManualAutoTask] = useState(true);

  // URL import state
  const [sourceUrl, setSourceUrl] = useState("");
  const [urlRoleName, setUrlRoleName] = useState("");
  const [urlServer, setUrlServer] = useState("");
  const [urlProxyLoading, setUrlProxyLoading] = useState(false);

  // BIN complete-file upload state (POST /api/v1/bins/upload) & BE-05 preview import
  const [binSubMode, setBinSubMode] = useState<"warehouse" | "import">("warehouse");
  const [defaultBinRoleId, setDefaultBinRoleId] = useState("");
  const [binUploads, setBinUploads] = useState<PendingBinUpload[]>([]);
  const [binUploading, setBinUploading] = useState(false);
  const [binProgress, setBinProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const stopBinUploadRef = useRef(false);
  const [binImportPreview, setBinImportPreview] =
    useState<BinImportPreviewResponse | null>(null);
  const [binPreviewFilename, setBinPreviewFilename] = useState("");
  const [binImportSelectedId, setBinImportSelectedId] = useState("");
  const [binImportTemplate, setBinImportTemplate] = useState("{server}-{name}");
  const [binImportVariant, setBinImportVariant] = useState<"batch" | "single">("batch");
  const [binBatchPreview, setBinBatchPreview] =
    useState<BinBatchPreview | null>(null);
  const [binBatchFilenames, setBinBatchFilenames] = useState<string[]>([]);
  const [binBatchSelectedIds, setBinBatchSelectedIds] = useState<string[]>([]);
  const [binPreviewExpiredFlag, setBinPreviewExpiredFlag] = useState(false);
  const [binPreviewLoading, setBinPreviewLoading] =
    useState<BinPreviewVariant | null>(null);
  const binPreviewGuardRef = useRef<BinPreviewSessionGuard | null>(null);
  if (!binPreviewGuardRef.current) {
    binPreviewGuardRef.current = createBinPreviewSessionGuard({
      open,
      accountId: currentUserId,
    });
  }
  // Synchronously reflect prop/account invalidations before any in-flight microtask resolves
  binPreviewGuardRef.current.setAccountId(currentUserId);
  binPreviewGuardRef.current.setOpen(open);

  const clearBinPreviewState = () => {
    setBinPreviewLoading(null);
    setBinImportPreview(null);
    setBinImportSelectedId("");
    setBinPreviewFilename("");
    setBinBatchPreview(null);
    setBinBatchFilenames([]);
    setBinBatchSelectedIds([]);
    setBinPreviewExpiredFlag(false);
  };

  const invalidateBinPreview = () => {
    binPreviewGuardRef.current?.invalidate();
    clearBinPreviewState();
  };

  const handleModeChange = (next: ImportMode) => {
    if (next !== "bin") {
      invalidateBinPreview();
    }
    setMode(next);
    setErrorMessage(null);
    setOkMessage(null);
    setRefreshWarning(null);
  };

  // Clear temporary BIN preview tokens whenever user account changes or dialog closes (including parent-controlled close)
  useEffect(() => {
    const guard = binPreviewGuardRef.current;
    if (!guard) return;
    if (open) {
      guard.setOpen(true);
    } else {
      guard.setOpen(false);
      clearBinPreviewState();
      setErrorMessage(null);
      setOkMessage(null);
      setRefreshWarning(null);
    }
    return () => {
      guard.setOpen(false);
    };
  }, [open]);

  useEffect(() => {
    binPreviewGuardRef.current?.setAccountId(currentUserId);
    clearBinPreviewState();
  }, [currentUserId]);

  const activeBinPreviewExpiresAt =
    binBatchPreview?.expiresAt ?? binImportPreview?.expiresAt ?? null;

  useEffect(() => {
    if (!activeBinPreviewExpiresAt) {
      setBinPreviewExpiredFlag(false);
      return;
    }
    const remaining = Date.parse(activeBinPreviewExpiresAt) - Date.now();
    if (remaining <= 0) {
      setBinPreviewExpiredFlag(true);
      setBinBatchPreview(null);
      setBinBatchFilenames([]);
      setBinBatchSelectedIds([]);
      setBinImportPreview(null);
      setBinImportSelectedId("");
      setBinPreviewFilename("");
      setErrorMessage("当前 BIN 预检凭证已过期，已清空旧确认，请重新选择文件预检。");
      return;
    }
    setBinPreviewExpiredFlag(false);
    const timer = window.setTimeout(() => {
      setBinPreviewExpiredFlag(true);
      setBinBatchPreview(null);
      setBinBatchFilenames([]);
      setBinBatchSelectedIds([]);
      setBinImportPreview(null);
      setBinImportSelectedId("");
      setBinPreviewFilename("");
      setErrorMessage("当前 BIN 预检凭证已过期，已清空旧确认，请重新选择文件预检。");
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [activeBinPreviewExpiresAt]);

  // Batch text/JSON state
  const [batchText, setBatchText] = useState("");

  // Wechat QR scan session state
  const [scanSession, setScanSession] = useState<ScanStart | null>(null);
  const [scanStatus, setScanStatus] = useState<
    "idle" | "starting" | "pending" | "approved" | "expired"
  >("idle");
  const [wxRoles, setWxRoles] = useState<AuthorizedRole[]>([]);
  const [selectedWxIds, setSelectedWxIds] = useState<string[]>([]);
  const [wxNameTemplate, setWxNameTemplate] = useState("{server}-{name}");
  const [wxImporting, setWxImporting] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const wxRequest = useRef<AbortController | null>(null);

  const tokenPreview = useMemo(
    () => inspectBase64Token(manualToken),
    [manualToken]
  );
  const urlPreview = useMemo(() => parseUrlTokenSource(sourceUrl), [sourceUrl]);
  const batchPreview = useMemo(() => parseBatchLines(batchText), [batchText]);

  useEffect(() => {
    if (!open || mode !== "wxqrcode") return;
    const controller = new AbortController();
    const { signal } = controller;
    setConfigured(null);
    setScanSession(null);
    setScanStatus("idle");
    setWxRoles([]);
    setSelectedWxIds([]);
    void apiFetch<unknown>("/api/v1/wechat-proxy/availability", { signal })
      .then((data) => {
        if (!signal.aborted) setConfigured(WechatAvailabilitySchema.parse(data).configured);
      })
      .catch(() => {
        if (!signal.aborted) setErrorMessage("无法检查微信授权服务，请重新打开扫码入口。");
      });
    return () => {
      controller.abort();
      wxRequest.current?.abort();
    };
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== "wxqrcode" || !scanSession || !configured) return;
    const controller = new AbortController();
    const { signal } = controller;
    const base = `/api/v1/wechat-proxy/${encodeURIComponent(scanSession.scanId)}`;
    let timer: number;
    const expire = (message = "二维码已过期，请重新生成。") => {
      controller.abort();
      window.clearTimeout(timer);
      setWxRoles([]);
      setSelectedWxIds([]);
      setScanSession(null);
      setScanStatus("expired");
      setErrorMessage(message);
    };
    const deadline = window.setTimeout(
      expire, Math.max(0, Date.parse(scanSession.expiresAt) - Date.now())
    );
    const poll = async () => {
      try {
        const res = ScanStatusSchema.parse(
          await apiFetch<unknown>(base + "/status", { signal })
        );
        if (signal.aborted) return;
        if (res.status === "expired") return expire();
        if (res.status === "pending") {
          timer = window.setTimeout(poll, 2500);
          return;
        }
        const list = AuthorizedRolesSchema.parse(
          await apiFetch<unknown>(base + "/roles", { signal })
        );
        if (signal.aborted) return;
        setWxRoles(list.items);
        setSelectedWxIds([]);
        setScanStatus("approved");
      } catch (err) {
        if (!signal.aborted) expire(err instanceof ApiClientError ? err.message : "无法读取微信授权结果");
      }
    };
    timer = window.setTimeout(poll, 2500);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
  }, [open, mode, scanSession, configured]);

  const handleStartWxScan = async () => {
    if (!configured || wxImporting) return;
    wxRequest.current?.abort();
    const controller = new AbortController();
    wxRequest.current = controller;
    const { signal } = controller;
    setScanSession(null);
    setErrorMessage(null);
    setOkMessage(null);
    setWxRoles([]);
    setSelectedWxIds([]);
    setScanStatus("starting");
    try {
      const started = await apiFetch<unknown>(
        "/api/v1/wechat-proxy/qrconnect",
        { method: "POST", signal }
      );
      if (signal.aborted) return;
      setScanSession(ScanStartSchema.parse(started));
      setScanStatus("pending");
    } catch (err) {
      if (signal.aborted) return;
      setScanSession(null);
      setScanStatus("idle");
      setErrorMessage(
        err instanceof ApiClientError
          ? err.message
          : "无法创建扫码会话，请确认后端外部授权服务已配置。"
      );
    }
  };

  const handleImportWxRoles = async () => {
    const signal = wxRequest.current?.signal;
    if (!signal || signal.aborted || !scanSession || scanStatus !== "approved"
      || selectedWxIds.length === 0 || wxImporting) return;
    setErrorMessage(null);
    setOkMessage(null);
    setRefreshWarning(null);
    const parsed = ScanImportSchema.safeParse({
      ids: selectedWxIds,
      template: wxNameTemplate,
    });
    if (!parsed.success) {
      setErrorMessage(
        parsed.error.issues[0]?.message ?? "请检查命名模板（支持 {server} 与 {name}）"
      );
      return;
    }

    setWxImporting(true);
    try {
      const { response: res, feedbackOptions } =
        await runWxScanImportAndRefresh({
          queryClient,
          scanId: scanSession.scanId,
          payload: parsed.data,
        });

      if (signal.aborted) return;

      setScanSession(null);
      setScanStatus("idle");
      setWxRoles([]);
      setSelectedWxIds([]);
      if (feedbackOptions.refreshFailed) {
        setOkMessage(null);
        setRefreshWarning({
          result: res,
          options: feedbackOptions,
          retrying: false,
        });
      } else {
        setRefreshWarning(null);
        setOkMessage(formatWxImportFeedback(res, feedbackOptions));
      }
      onWxImported?.(res, feedbackOptions);
      onOpenChange(false);
    } catch (err) {
      if (signal.aborted) return;
      setErrorMessage(
        err instanceof ApiClientError ? err.message : "导入扫码角色失败"
      );
    } finally {
      setWxImporting(false);
    }
  };

  const handleManualSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);
    const parsed = CreateRoleRequestSchema.safeParse({
      name: manualName,
      server: manualServer || tokenPreview.server || "默认区服",
      rawToken: manualToken,
      autoTaskEnabled: manualAutoTask,
    });
    if (!parsed.success) {
      setErrorMessage(parsed.error.issues[0]?.message ?? "请检查输入内容");
      return;
    }
    try {
      await onCreateSingle(parsed.data);
      setManualName("");
      setManualServer("");
      setManualToken("");
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "导入角色失败");
    }
  };

  const handleUrlSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!urlPreview.valid) {
      setErrorMessage(urlPreview.error ?? "请输入有效链接");
      return;
    }

    // If URL has inline query token parameter, import directly via /api/v1/roles
    if (urlPreview.token) {
      const parsed = CreateRoleRequestSchema.safeParse({
        name: urlRoleName || urlPreview.name || "URL导入角色",
        server: urlServer || urlPreview.server || "默认区服",
        rawToken: urlPreview.token,
        autoTaskEnabled: true,
      });
      if (!parsed.success) {
        setErrorMessage(parsed.error.issues[0]?.message ?? "解析出的角色信息无效");
        return;
      }
      try {
        await onCreateSingle(parsed.data);
        setSourceUrl("");
        setUrlRoleName("");
        setUrlServer("");
        onOpenChange(false);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "URL 导入失败");
      }
      return;
    }

    // Otherwise call server-side allowlisted HTTPS proxy endpoint
    const proxyPayload = ImportUrlSchema.safeParse({
      url: sourceUrl.trim(),
      name: urlRoleName.trim() || undefined,
      server: urlServer.trim() || undefined,
    });
    if (!proxyPayload.success) {
      setErrorMessage(
        "远程代理仅允许标准 HTTPS 域名（不可含端口、账号密码、锚点或明文凭据参数）。"
      );
      return;
    }

    setUrlProxyLoading(true);
    try {
      await apiFetch<RoleSummary>("/api/v1/roles/import-url-proxy", {
        method: "POST",
        body: JSON.stringify(proxyPayload.data),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.roles });
      void queryClient.invalidateQueries({ queryKey: queryKeys.bins });
      setSourceUrl("");
      setUrlRoleName("");
      setUrlServer("");
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError
          ? err.message
          : "URL 远程代理导入失败，请确认服务端已配置允许的来源域名。"
      );
    } finally {
      setUrlProxyLoading(false);
    }
  };

  const handleBinFilesChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    setErrorMessage(null);
    setOkMessage(null);
    if (files.length === 0) return;

    const accepted: PendingBinUpload[] = [];
    const rejected: string[] = [];

    for (const file of files) {
      if (file.size === 0) {
        rejected.push(`${file.name}：不允许上传空文件`);
        continue;
      }
      if (file.size > BIN_MAX_BYTES) {
        rejected.push(`${file.name}：超过 16 MiB 体积上限`);
        continue;
      }
      const roleId = defaultBinRoleId || guessRoleIdFromFilename(file.name, roles);
      const checked = BinUploadSchema.safeParse({
        filename: file.name,
        roleId: roleId || undefined,
      });
      if (!checked.success) {
        rejected.push(
          `${file.name}：文件名须以 .bin 结尾，仅允许字母、数字、空格与 _().- 且不含路径`
        );
        continue;
      }
      accepted.push({
        id: `${file.name}-${file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file,
        roleId,
        status: "pending",
      });
    }

    if (rejected.length > 0) {
      setErrorMessage(rejected.join("；"));
    }
    if (accepted.length > 0) {
      setBinUploads((prev) => [...accepted, ...prev]);
    }
  };

  const handleBinUploadSubmit = async (onlyFailed = false) => {
    setErrorMessage(null);
    setOkMessage(null);
    const pendingItems = binUploads.filter((item) =>
      onlyFailed
        ? item.status === "error" || item.status === "cancelled"
        : item.status !== "done"
    );
    if (pendingItems.length === 0 || binUploading) return;

    stopBinUploadRef.current = false;
    setBinUploading(true);
    setBinProgress({ current: 0, total: pendingItems.length });
    let succeededCount = 0;
    let cancelledCount = 0;
    const failedMessages: string[] = [];

    for (let i = 0; i < pendingItems.length; i += 1) {
      const item = pendingItems[i]!;
      if (stopBinUploadRef.current) {
        cancelledCount += 1;
        setBinUploads((prev) =>
          prev.map((row) =>
            row.id === item.id
              ? { ...row, status: "cancelled", message: "已停止，未上传" }
              : row
          )
        );
        continue;
      }

      setBinProgress({ current: i + 1, total: pendingItems.length });
      const checked = BinUploadSchema.safeParse({
        filename: item.file.name,
        roleId: item.roleId || undefined,
      });
      if (!checked.success) {
        const msg = "文件名或关联角色 ID 校验未通过";
        failedMessages.push(`${item.file.name}：${msg}`);
        setBinUploads((prev) =>
          prev.map((row) =>
            row.id === item.id ? { ...row, status: "error", message: msg } : row
          )
        );
        continue;
      }

      setBinUploads((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? { ...row, status: "uploading", message: undefined }
            : row
        )
      );

      try {
        const uploaded = await uploadBinMutation.mutateAsync({
          file: item.file,
          roleId: item.roleId || undefined,
        });
        succeededCount += 1;
        setBinUploads((prev) =>
          prev.map((row) =>
            row.id === item.id
              ? {
                  ...row,
                  status: "done",
                  message: `已保存（SHA-256: ${uploaded.sha256.slice(0, 12)}…）`,
                }
              : row
          )
        );
      } catch (err) {
        const targetScannedRole = item.roleId
          ? missingByRoleId.get(item.roleId)
          : undefined;
        const msg =
          err instanceof ApiClientError
            ? err.status === 409
              ? formatBinConflictMessage(err.message, targetScannedRole)
              : err.message
            : "上传完整 .bin 文件失败";
        failedMessages.push(`${item.file.name}：${msg}`);
        setBinUploads((prev) =>
          prev.map((row) =>
            row.id === item.id ? { ...row, status: "error", message: msg } : row
          )
        );
      }
    }

    setBinUploading(false);
    setBinProgress(null);

    if (
      succeededCount > 0 &&
      failedMessages.length === 0 &&
      cancelledCount === 0
    ) {
      onBinUploaded?.(succeededCount);
      setBinUploads([]);
      onOpenChange(false);
    } else if (succeededCount > 0 || cancelledCount > 0) {
      if (succeededCount > 0) onBinUploaded?.(succeededCount);
      setOkMessage(
        `已完成 ${succeededCount} 个上传${failedMessages.length > 0 ? `，失败 ${failedMessages.length} 个` : ""}${cancelledCount > 0 ? `，未执行 ${cancelledCount} 个` : ""}。`
      );
      if (failedMessages.length > 0) {
        setErrorMessage(failedMessages.join("；"));
      }
    } else if (failedMessages.length > 0) {
      setErrorMessage(failedMessages.join("；"));
    }
  };

  const handleBatchSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setErrorMessage(null);
    if (batchPreview.valid.length === 0) {
      setErrorMessage("没有可导入的有效角色记录");
      return;
    }
    try {
      await onBatchImport(batchPreview.valid);
      setBatchText("");
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "批量导入失败");
    }
  };

  const handleBinImportFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setErrorMessage(null);
    setOkMessage(null);
    setRefreshWarning(null);
    invalidateBinPreview();
    if (file.size === 0) {
      setErrorMessage("不允许选择空 .bin 文件。");
      return;
    }
    if (file.size > BIN_MAX_BYTES) {
      setErrorMessage("单个 .bin 文件不能超过 16 MiB。");
      return;
    }
    const validName = BinUploadSchema.safeParse({ filename: file.name });
    if (!validName.success) {
      setErrorMessage("文件名必须以 .bin 结尾且不含非法路径字符。");
      return;
    }
    const ticket = binPreviewGuardRef.current?.begin("single");
    if (!ticket) return;
    setBinPreviewLoading("single");
    try {
      const preview = await binPreviewMutation.mutateAsync({
        file,
        signal: ticket.signal,
      });
      if (!binPreviewGuardRef.current?.isCurrent(ticket)) return;
      setBinPreviewLoading(null);
      setBinImportPreview(preview);
      setBinPreviewFilename(file.name);
      setBinImportSelectedId(preview.items.length === 1 ? preview.items[0]!.id : "");
    } catch (error) {
      if (!binPreviewGuardRef.current?.isCurrent(ticket)) return;
      setBinPreviewLoading(null);
      setErrorMessage(
        error instanceof ApiClientError
          ? error.message
          : "解析 .bin 候选角色失败，请确认已在当前会话完成同账号微信扫码授权。"
      );
    }
  };

  const handleBinBatchFilesChange = async (
    event: ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    setErrorMessage(null);
    setOkMessage(null);
    setRefreshWarning(null);
    invalidateBinPreview();

    const validated = validateBinBatchPreviewFiles(files);
    if (!validated.ok) {
      setErrorMessage(validated.error);
      return;
    }

    const ticket = binPreviewGuardRef.current?.begin("batch");
    if (!ticket) return;
    setBinPreviewLoading("batch");
    try {
      const preview = await binBatchPreviewMutation.mutateAsync({
        files: validated.files,
        signal: ticket.signal,
      });
      if (!binPreviewGuardRef.current?.isCurrent(ticket)) return;
      setBinPreviewLoading(null);
      setBinBatchPreview(preview);
      setBinBatchFilenames(validated.files.map((f) => f.name));
      setBinBatchSelectedIds(preview.items.map((item) => item.id));
    } catch (error) {
      if (!binPreviewGuardRef.current?.isCurrent(ticket)) return;
      setBinPreviewLoading(null);
      setErrorMessage(
        error instanceof ApiClientError
          ? error.message
          : "批量预检 .bin 候选角色失败，请确认已完成同账号直连微信扫码授权。"
      );
    }
  };

  const handleToggleBinBatchRoleId = (roleId: string) => {
    setBinBatchSelectedIds((prev) =>
      prev.includes(roleId)
        ? prev.filter((id) => id !== roleId)
        : [...prev, roleId]
    );
  };

  const handleConfirmBinBatchImport = async () => {
    if (!binBatchPreview || binConfirmMutation.isPending) return;
    setErrorMessage(null);
    setOkMessage(null);
    setRefreshWarning(null);
    const built = buildBinBatchImportPayload({
      preview: binBatchPreview,
      selectedIds: binBatchSelectedIds,
      template: binImportTemplate,
    });
    if (!built.ok) {
      if (isBinPreviewExpired(binBatchPreview.expiresAt)) {
        setBinBatchPreview(null);
        setBinBatchSelectedIds([]);
        setBinPreviewExpiredFlag(true);
      }
      setErrorMessage(built.error);
      return;
    }
    try {
      const res = await binConfirmMutation.mutateAsync(built.payload);
      invalidateBinPreview();
      const refresh = await refreshRolesAndBins(queryClient);
      const binFeedbackOptions = buildImportFeedbackOptions({
        source: "bin_import",
        result: res,
        refresh,
      });
      if (binFeedbackOptions.refreshFailed) {
        setOkMessage(null);
        setRefreshWarning({
          result: res,
          options: binFeedbackOptions,
          retrying: false,
        });
      } else {
        setRefreshWarning(null);
        setOkMessage(formatWxImportFeedback(res, binFeedbackOptions));
      }
      onWxImported?.(res, binFeedbackOptions);
    } catch (error) {
      setErrorMessage(
        error instanceof ApiClientError
          ? error.message
          : "确认批量导入 BIN 角色失败，请重新预检后再试。"
      );
    }
  };

  const handleConfirmBinImport = async () => {
    if (!binImportPreview || !binImportSelectedId || binConfirmMutation.isPending) {
      return;
    }
    setErrorMessage(null);
    setOkMessage(null);
    setRefreshWarning(null);
    const parsed = ScanImportSchema.safeParse({
      ids: [binImportSelectedId],
      template: binImportTemplate,
    });
    if (!parsed.success) {
      setErrorMessage(
        parsed.error.issues[0]?.message ?? "请检查命名模板（支持 {server} 与 {name}）"
      );
      return;
    }
    try {
      const res = await binConfirmMutation.mutateAsync({
        uploadToken: binImportPreview.uploadToken,
        ids: parsed.data.ids,
        template: parsed.data.template,
      });
      invalidateBinPreview();
      const refresh = await refreshRolesAndBins(queryClient);
      const binFeedbackOptions = buildImportFeedbackOptions({
        source: "bin_import",
        result: res,
        refresh,
      });
      if (binFeedbackOptions.refreshFailed) {
        setOkMessage(null);
        setRefreshWarning({
          result: res,
          options: binFeedbackOptions,
          retrying: false,
        });
      } else {
        setRefreshWarning(null);
        setOkMessage(formatWxImportFeedback(res, binFeedbackOptions));
      }
      onWxImported?.(res, binFeedbackOptions);
    } catch (error) {
      setErrorMessage(
        error instanceof ApiClientError
          ? error.message
          : "确认导入 BIN 角色失败，请重新扫码授权后重试。"
      );
    }
  };

  const handleRetryDialogRefresh = async () => {
    if (!refreshWarning || refreshWarning.retrying) return;
    const current = refreshWarning;
    setRefreshWarning({ ...current, retrying: true });
    const refresh = await refreshRolesAndBins(queryClient);
    const nextOptions = buildImportFeedbackOptions({
      source: current.options.source ?? "wx_scan",
      result: current.result,
      refresh,
    });
    if (nextOptions.refreshFailed) {
      setRefreshWarning({
        result: current.result,
        options: nextOptions,
        retrying: false,
      });
    } else {
      setRefreshWarning(null);
      setOkMessage(formatWxImportFeedback(current.result, nextOptions));
    }
    onWxImported?.(current.result, nextOptions);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          binPreviewGuardRef.current?.setOpen(false);
          clearBinPreviewState();
          setErrorMessage(null);
          setOkMessage(null);
          setRefreshWarning(null);
        }
        onOpenChange(next);
      }}
      title="Token 导入中心"
      description="支持 5 种导入方式，凭证由后端经 AES-256-GCM 加密托管。"
      maxWidthClassName="sm:max-w-[640px]"
    >
      <div className="space-y-5">
        <Tabs<ImportMode>
          value={mode}
          onValueChange={handleModeChange}
          className="w-full"
          items={[
            { value: "manual", label: "手动输入" },
            { value: "url", label: "URL 代理" },
            { value: "bin", label: "BIN 文件" },
            { value: "wxqrcode", label: "微信扫码" },
            { value: "batch", label: "批量文本" },
          ]}
        />

        {errorMessage && <Alert tone="danger">{errorMessage}</Alert>}
        {refreshWarning && (
          <Alert tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {formatWxImportFeedback(
                  refreshWarning.result,
                  refreshWarning.options
                )}
              </span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={refreshWarning.retrying}
                onClick={() => void handleRetryDialogRefresh()}
              >
                {refreshWarning.retrying ? "刷新中..." : "立即刷新"}
              </Button>
            </div>
          </Alert>
        )}
        {okMessage && <Alert tone="ok">{okMessage}</Alert>}

        {mode === "manual" && (
          <form onSubmit={handleManualSubmit} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--ink-primary)]">
                  角色名称
                </label>
                <Input
                  placeholder="例如 一区主号"
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-[13px] font-medium text-[var(--ink-primary)]">
                  所属区服
                </label>
                <Input
                  placeholder={tokenPreview.server ?? "例如 S1024"}
                  className="font-mono"
                  value={manualServer}
                  onChange={(e) => setManualServer(e.target.value)}
                  required={!tokenPreview.server}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[13px] font-medium text-[var(--ink-primary)]">
                  Base64 / 角色 Token 原文
                </label>
                {tokenPreview.rawLength > 0 && (
                  <Badge tone={tokenPreview.validBase64 ? "ok" : "neutral"}>
                    {tokenPreview.validBase64
                      ? `已解析 JSON · ${tokenPreview.roleId ?? "有效载荷"}`
                      : `长度 ${tokenPreview.rawLength} 字符`}
                  </Badge>
                )}
              </div>
              <textarea
                rows={4}
                placeholder="粘贴抓包或导出的角色 Token..."
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                required
                className="w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] p-3.5 font-mono text-[13px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
              />
            </div>

            <div className="rounded-[12px] bg-[var(--surface-fill)]/70 px-3.5 py-3">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                    纳入自动任务调度
                  </span>
                  <p className="text-[11px] text-[var(--ink-muted)]">
                    游戏服 WSS 网关由服务端白名单统一管理，客户端不可覆写地址。
                  </p>
                </div>
                <Switch
                  checked={manualAutoTask}
                  onCheckedChange={setManualAutoTask}
                  label="纳入自动任务调度"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "加密保存中..." : "导入并保存角色"}
              </Button>
            </div>
          </form>
        )}

        {mode === "url" && (
          <form onSubmit={handleUrlSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--ink-primary)]">
                <Link2 className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                <span>Token 来源链接（支持白名单 HTTPS 服务端代理拉取）</span>
              </label>
              <Input
                placeholder="https://allowed-source.example.com/role-export"
                className="font-mono"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                required
              />
            </div>

            {urlPreview.valid && (
              <div className="rounded-[12px] bg-[var(--surface-fill)]/70 p-3.5 text-[12px] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--ink-secondary)]">目标主机</span>
                  <span className="font-mono font-medium text-[var(--ink-primary)]">
                    {urlPreview.host}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--ink-secondary)]">导入模式</span>
                  <Badge
                    tone={
                      urlPreview.token
                        ? "ok"
                        : urlPreview.canUseProxy
                          ? "accent"
                          : "warn"
                    }
                  >
                    {urlPreview.token
                      ? "本地提取查询参数"
                      : urlPreview.canUseProxy
                        ? "服务端 HTTPS 白名单代理"
                        : "不符合代理安全要求"}
                  </Badge>
                </div>
              </div>
            )}

            {urlPreview.isInsecureHttp && (
              <Alert tone="warn">
                远程代理仅允许 HTTPS 来源，请勿使用明文 HTTP。
              </Alert>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-[13px] font-medium text-[var(--ink-primary)]">
                  角色名称（可选覆盖）
                </label>
                <Input
                  placeholder={urlPreview.name ?? "留空沿用来源名称"}
                  value={urlRoleName}
                  onChange={(e) => setUrlRoleName(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-[13px] font-medium text-[var(--ink-primary)]">
                  区服（可选覆盖）
                </label>
                <Input
                  placeholder={urlPreview.server ?? "留空沿用来源区服"}
                  className="font-mono"
                  value={urlServer}
                  onChange={(e) => setUrlServer(e.target.value)}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button type="submit" disabled={submitting || urlProxyLoading}>
                {urlProxyLoading || submitting ? "拉取导入中..." : "解析并导入"}
              </Button>
            </div>
          </form>
        )}

        {mode === "bin" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <Tabs<"warehouse" | "import">
                value={binSubMode}
                onValueChange={(next) => {
                  if (next !== "import") {
                    invalidateBinPreview();
                  }
                  setBinSubMode(next);
                  setErrorMessage(null);
                  setOkMessage(null);
                }}
                items={[
                  { value: "warehouse", label: "上传至 BIN 仓库" },
                  { value: "import", label: "解析 BIN 导入角色" },
                ]}
              />
            </div>

            {binSubMode === "import" ? (
              <div className="space-y-4">
                <Alert tone="info" title="本地 .bin 候选角色预览与导入（需同账号直连扫码授权）">
                  <div className="space-y-1.5">
                    <p>
                      请先在「微信扫码」页完成同一账号的直连扫码确认（暂不点导入），再回到此处上传{" "}
                      <code className="font-mono">.bin</code>{" "}
                      文件预检候选角色并多选确认导入。当前不支持无扫码独立登录导入。
                    </p>
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => handleModeChange("wxqrcode")}
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        去微信扫码授权
                      </Button>
                    </div>
                  </div>
                </Alert>

                <Tabs<"batch" | "single">
                  value={binImportVariant}
                  onValueChange={(next) => {
                    invalidateBinPreview();
                    setBinImportVariant(next);
                    setErrorMessage(null);
                    setOkMessage(null);
                  }}
                  items={[
                    { value: "batch", label: `批量预检（1–${BIN_PREVIEW_FILES} 件）` },
                    { value: "single", label: "单文件预检（16 MiB）" },
                  ]}
                />

                {binImportVariant === "batch" ? (
                  <>
                    <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-fill)]/50 px-4 py-6 text-center transition-colors hover:bg-[var(--surface-fill)]">
                      <FileArchive className="h-6 w-6 text-[var(--accent-primary)]" />
                      <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                        {binPreviewLoading === "batch"
                          ? "正在批量预检 .bin 文件与角色身份..."
                          : "选择 1–50 个 .bin 文件批量预检"}
                      </div>
                      <div className="text-[12px] text-[var(--ink-secondary)]">
                        单文件上限 {Math.round(BIN_PREVIEW_FILE_BYTES / (1024 * 1024))} MiB，合计上限{" "}
                        {Math.round(BIN_MAX_BYTES / (1024 * 1024))} MiB；新预检会自动替换旧预检
                      </div>
                      <input
                        type="file"
                        accept=".bin"
                        multiple
                        disabled={
                          binPreviewLoading === "batch" ||
                          binConfirmMutation.isPending
                        }
                        onChange={(e) => void handleBinBatchFilesChange(e)}
                        className="sr-only"
                      />
                    </label>

                    {binBatchPreview && (
                      <div className="space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--ink-primary)]">
                              批量预检结果（共 {binBatchPreview.files.length} 件，可导入{" "}
                              {binBatchPreview.items.length} 个角色）
                            </span>
                            {binBatchPreview.uploadToken === null && (
                              <Badge tone="warn">无可导入候选</Badge>
                            )}
                          </div>
                          <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                            凭证有效至 {new Date(binBatchPreview.expiresAt).toLocaleTimeString()}
                          </span>
                        </div>

                        {binBatchPreview.items.length > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)]">
                            <span>
                              已选 {binBatchSelectedIds.length} / {binBatchPreview.items.length} 个可导入角色
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                className="cursor-pointer text-[var(--accent-primary)] hover:underline"
                                onClick={() =>
                                  setBinBatchSelectedIds(
                                    binBatchPreview.items.map((item) => item.id)
                                  )
                                }
                              >
                                全选可导入
                              </button>
                              <button
                                type="button"
                                className="cursor-pointer text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                                onClick={() => setBinBatchSelectedIds([])}
                              >
                                清空选择
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)]">
                          {binBatchPreview.files.map((entry) => {
                            const filename =
                              binBatchFilenames[entry.index] ??
                              `文件 #${entry.index + 1}`;
                            const statusMeta = describeBinPreviewFileStatus(
                              entry,
                              binBatchFilenames
                            );
                            const matchedRole =
                              entry.status === "ready"
                                ? binBatchPreview.items.find(
                                    (item) => item.id === entry.roleId
                                  )
                                : undefined;
                            const isChecked =
                              entry.status === "ready" &&
                              binBatchSelectedIds.includes(entry.roleId);
                            return (
                              <div
                                key={`${entry.index}-${filename}`}
                                className={`flex flex-wrap items-start justify-between gap-2 px-3 py-2.5 text-[12px] ${
                                  isChecked
                                    ? "bg-[var(--accent-primary-soft)]/35"
                                    : ""
                                }`}
                              >
                                <div className="flex min-w-0 flex-1 items-start gap-2">
                                  {entry.status === "ready" ? (
                                    <input
                                      type="checkbox"
                                      aria-label={`选择导入 ${filename}`}
                                      checked={isChecked}
                                      onChange={() =>
                                        handleToggleBinBatchRoleId(entry.roleId)
                                      }
                                      className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent-primary)]"
                                    />
                                  ) : (
                                    <span
                                      className="mt-0.5 inline-block h-4 w-4 shrink-0"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="truncate font-mono text-[12px] font-medium text-[var(--ink-primary)]">
                                        {filename}
                                      </span>
                                      <Badge tone={statusMeta.tone} className="text-[10px]">
                                        {statusMeta.label}
                                      </Badge>
                                      {matchedRole && (
                                        <Badge tone="accent" className="font-mono text-[10px]">
                                          {matchedRole.server}
                                          {matchedRole.slot !== undefined
                                            ? matchedRole.slot === 0
                                              ? " · 基础位"
                                              : ` · 分号 ${matchedRole.slot}`
                                            : ""}
                                        </Badge>
                                      )}
                                    </div>
                                    {matchedRole ? (
                                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
                                        <span className="font-medium text-[var(--ink-primary)]">
                                          {matchedRole.name}
                                        </span>
                                        <span className="font-mono text-[var(--ink-muted)]">
                                          ID {matchedRole.id}
                                        </span>
                                        <span className="font-mono">
                                          战力 {formatWxRolePower(matchedRole.power)}
                                        </span>
                                      </div>
                                    ) : (
                                      <p className="text-[11px] text-[var(--ink-secondary)]">
                                        {statusMeta.description}
                                      </p>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-[12px] font-medium text-[var(--ink-primary)]">
                            角色命名模板
                          </label>
                          <Input
                            value={binImportTemplate}
                            onChange={(e) => setBinImportTemplate(e.target.value)}
                            placeholder="{server}-{name}"
                            className="h-9 font-mono text-[12px]"
                          />
                        </div>

                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={binConfirmMutation.isPending}
                            onClick={() => invalidateBinPreview()}
                          >
                            清空预检
                          </Button>
                          <Button
                            type="button"
                            disabled={
                              binBatchPreview.uploadToken === null ||
                              binBatchSelectedIds.length === 0 ||
                              binPreviewExpiredFlag ||
                              binConfirmMutation.isPending
                            }
                            onClick={() => void handleConfirmBinBatchImport()}
                          >
                            {binConfirmMutation.isPending
                              ? "导入关联中..."
                              : `确认导入已选（${binBatchSelectedIds.length}）`}
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-fill)]/50 px-4 py-6 text-center transition-colors hover:bg-[var(--surface-fill)]">
                      <FileArchive className="h-6 w-6 text-[var(--accent-primary)]" />
                      <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                        {binPreviewLoading === "single"
                          ? "正在核验并解析 .bin 候选角色..."
                          : binPreviewFilename
                            ? `重新选择 .bin（当前：${binPreviewFilename}）`
                            : "选择单个 .bin 文件预览候选角色"}
                      </div>
                      <div className="text-[12px] text-[var(--ink-secondary)]">
                        单文件上限 16 MiB；预览阶段不持久化文件，确认后自动创建或补存缺失 BIN
                      </div>
                      <input
                        type="file"
                        accept=".bin"
                        disabled={
                          binPreviewLoading === "single" ||
                          binConfirmMutation.isPending
                        }
                        onChange={(e) => void handleBinImportFileChange(e)}
                        className="sr-only"
                      />
                    </label>

                    {binImportPreview && (
                      <div className="space-y-3 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                          <span className="font-semibold text-[var(--ink-primary)]">
                            已核验候选角色（请选择 1 项导入）
                          </span>
                          <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                            凭证有效至 {new Date(binImportPreview.expiresAt).toLocaleTimeString()}
                          </span>
                        </div>

                        {binImportPreview.items.length === 0 ? (
                          <div className="py-3 text-center text-[12px] text-[var(--ink-muted)]">
                            该 .bin 未匹配到当前已授权账号下的候选角色。
                          </div>
                        ) : (
                          <div className="divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)]">
                            {binImportPreview.items.map((item) => (
                              <label
                                key={item.id}
                                className={`flex items-center justify-between gap-2 px-3 py-2.5 text-[13px] cursor-pointer ${
                                  binImportSelectedId === item.id
                                    ? "bg-[var(--accent-primary-soft)]/40"
                                    : "hover:bg-[var(--surface-fill)]/50"
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <input
                                    type="radio"
                                    name="bin-import-candidate"
                                    checked={binImportSelectedId === item.id}
                                    onChange={() => setBinImportSelectedId(item.id)}
                                    className="accent-[var(--accent-primary)]"
                                  />
                                  <Badge tone="accent" className="font-mono text-[11px]">
                                    {item.server}
                                    {item.slot !== undefined
                                      ? item.slot === 0
                                        ? " · 基础位"
                                        : ` · 分号 ${item.slot}`
                                      : ""}
                                  </Badge>
                                  <span className="truncate font-medium text-[var(--ink-primary)]">
                                    {item.name}
                                  </span>
                                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                                    ID {item.id}
                                  </span>
                                </div>
                                <span className="shrink-0 font-mono text-[12px] text-[var(--ink-secondary)] tabular-nums">
                                  战力 {formatWxRolePower(item.power)}
                                </span>
                              </label>
                            ))}
                          </div>
                        )}

                        <div className="space-y-1.5">
                          <label className="text-[12px] font-medium text-[var(--ink-primary)]">
                            角色命名模板
                          </label>
                          <Input
                            value={binImportTemplate}
                            onChange={(e) => setBinImportTemplate(e.target.value)}
                            placeholder="{server}-{name}"
                            className="h-9 font-mono text-[12px]"
                          />
                        </div>

                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={binConfirmMutation.isPending}
                            onClick={() => invalidateBinPreview()}
                          >
                            取消预览
                          </Button>
                          <Button
                            type="button"
                            disabled={!binImportSelectedId || binConfirmMutation.isPending}
                            onClick={() => void handleConfirmBinImport()}
                          >
                            {binConfirmMutation.isPending ? "导入关联中..." : "确认导入并关联 BIN"}
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              <>
            <Alert tone="info" title="完整 .bin 原件上传至 BIN 仓库">
              服务端直连 <code className="font-mono">POST /api/v1/bins/upload</code> 加密托管完整 .bin 文件（上限 16 MiB），用于为已有角色补传或绑定 H5 启动文件并自动核对角色 ID、区服与分号。
            </Alert>

            <div className="space-y-1.5">
              <label
                htmlFor={binDefaultRoleSelectId}
                className="block text-[13px] font-medium text-[var(--ink-primary)]"
              >
                默认关联角色（可选，也可在下表逐个调整）
              </label>
              <select
                id={binDefaultRoleSelectId}
                value={defaultBinRoleId}
                disabled={binUploading}
                onChange={(e) => setDefaultBinRoleId(e.target.value)}
                className="h-10 w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] px-3 text-[13px] text-[var(--ink-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none"
              >
                <option value="">不预设（按文件名尝试匹配或保持未关联）</option>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {formatRoleOptionLabel(role, missingByRoleId)}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-fill)]/50 px-4 py-6 text-center transition-colors hover:bg-[var(--surface-fill)]">
              <FileArchive className="h-6 w-6 text-[var(--accent-primary)]" />
              <div className="text-[14px] font-medium text-[var(--ink-primary)]">
                点击选择单个或多个完整 .bin 原件
              </div>
              <div className="text-[12px] text-[var(--ink-secondary)]">
                支持 PX / PL 格式完整二进制文件，单文件上限 16 MiB；向同一角色重复上传同内容文件会自动去重
              </div>
              <input
                type="file"
                accept=".bin"
                multiple
                disabled={binUploading}
                onChange={handleBinFilesChange}
                className="sr-only"
              />
            </label>

            {binUploads.length > 0 && (
              <div className="divide-y divide-[var(--border-subtle)] rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] overflow-hidden text-[13px]">
                {binUploads.map((item) => (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        {item.status === "done" && (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                        )}
                        <span className="truncate font-mono text-[12px] font-medium text-[var(--ink-primary)]">
                          {item.file.name}
                        </span>
                        <Badge
                          tone={
                            item.status === "done"
                              ? "ok"
                              : item.status === "error"
                                ? "danger"
                                : item.status === "cancelled"
                                  ? "warn"
                                  : item.status === "uploading"
                                    ? "accent"
                                    : "neutral"
                          }
                          className="tabular-nums"
                        >
                          {item.status === "uploading"
                            ? "上传中"
                            : item.status === "cancelled"
                              ? "未执行"
                              : formatBytes(item.file.size)}
                        </Badge>
                      </div>
                      {item.message && (
                        <div
                          className={`text-[11px] ${
                            item.status === "error"
                              ? "text-[var(--status-danger)]"
                              : "text-[var(--status-ok)]"
                          }`}
                        >
                          {item.message}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label={`为 ${item.file.name} 选择关联角色`}
                        value={item.roleId}
                        disabled={binUploading || item.status === "done"}
                        onChange={(e) => {
                          const nextRoleId = e.target.value;
                          setBinUploads((prev) =>
                            prev.map((row) =>
                              row.id === item.id
                                ? {
                                    ...row,
                                    roleId: nextRoleId,
                                    status: row.status === "error" ? "pending" : row.status,
                                    message: row.status === "error" ? undefined : row.message,
                                  }
                                : row
                            )
                          );
                        }}
                        className="h-8 max-w-[180px] rounded-[8px] bg-[var(--surface-fill)] px-2.5 text-[12px] text-[var(--ink-primary)]"
                      >
                        <option value="">不关联角色</option>
                        {roles.map((role) => (
                          <option key={role.id} value={role.id}>
                            {formatRoleOptionLabel(role, missingByRoleId)}
                          </option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={binUploading}
                        onClick={() =>
                          setBinUploads((prev) =>
                            prev.filter((row) => row.id !== item.id)
                          )
                        }
                      >
                        移除
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {binProgress && (
              <div className="space-y-1.5 rounded-[12px] bg-[var(--surface-fill)]/70 px-3.5 py-2.5 text-[12px]">
                <div className="flex items-center justify-between text-[var(--ink-secondary)]">
                  <span>正在逐个上传加密 BIN 原件…</span>
                  <span className="font-mono font-medium tabular-nums">
                    {binProgress.current} / {binProgress.total}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-subtle)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent-primary)] transition-all"
                    style={{
                      width: `${Math.round((binProgress.current / Math.max(1, binProgress.total)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-muted)]">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                直连 POST /api/v1/bins/upload
              </span>
              <div className="flex flex-wrap gap-2">
                {binUploading ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      stopBinUploadRef.current = true;
                    }}
                  >
                    <Square className="h-3.5 w-3.5" />
                    停止后续上传
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => onOpenChange(false)}
                  >
                    取消
                  </Button>
                )}
                {!binUploading &&
                  binUploads.some(
                    (item) =>
                      item.status === "error" || item.status === "cancelled"
                  ) && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void handleBinUploadSubmit(true)}
                    >
                      仅重试失败/未执行项
                    </Button>
                  )}
                <Button
                  type="button"
                  disabled={
                    binUploading ||
                    binUploads.filter((item) => item.status !== "done")
                      .length === 0
                  }
                  onClick={() => void handleBinUploadSubmit(false)}
                >
                  <Upload className="h-3.5 w-3.5" />
                  {binUploading
                    ? "完整文件上传中..."
                    : `上传 ${binUploads.filter((item) => item.status !== "done").length} 个 BIN 原件`}
                </Button>
              </div>
            </div>
              </>
            )}
          </div>
        )}

        {mode === "wxqrcode" && (
          <div className="space-y-4">
            <Alert tone="info">
              微信直连扫码会自动保存并关联对应角色的登录 BIN，支持同区最多 3 个分号独立展示与导入。凭证到期前或过期后重新扫码提交同一已核验且 H5 就绪的角色，将直接覆盖更新其加密游戏凭证、战力/头像与对应扫码 BIN（保留原名称、任务设置与资源基线，手动上传的 BIN 会保留；仅打开二维码、导 BIN 或切服不触发覆盖）。
            </Alert>
            <div className="flex flex-col items-center gap-3 rounded-[14px] bg-[var(--surface-fill)]/60 p-6 text-center">
              {scanSession && scanStatus === "pending" ? (
                <>
                  <div className="rounded-[16px] bg-white p-3 ring-1 ring-[var(--border-subtle)]">
                    <img
                      src={scanSession.qrUrl}
                      alt="微信登录二维码"
                      width={152}
                      height={152}
                      referrerPolicy="no-referrer"
                      onError={() => {
                        setScanSession(null);
                        setScanStatus("idle");
                        setErrorMessage("微信二维码加载失败，请重新生成。");
                      }}
                    />
                  </div>
                  <div className="space-y-0.5">
                    <Badge tone="accent">等待手机微信扫码确认...</Badge>
                    <p className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                      有效期至 {new Date(scanSession.expiresAt).toLocaleTimeString()}
                    </p>
                  </div>
                </>
              ) : scanStatus === "approved" ? (
                <Alert tone={wxRoles.length ? "ok" : "info"}>
                  {wxRoles.length ? "微信已确认，请核对区服并勾选要导入的角色。" : "微信已确认，当前账号没有可导入的角色。"}
                </Alert>
              ) : (
                <>
                  <div className="flex h-24 w-24 items-center justify-center rounded-[16px] bg-[var(--surface-panel)] ring-1 ring-[var(--border-subtle)]">
                    <QrCode className="h-10 w-10 text-[var(--ink-muted)]" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-[14px] font-semibold text-[var(--ink-primary)]">
                      微信扫码授权取号
                    </div>
                    <p className="max-w-sm text-[12px] leading-[18px] text-[var(--ink-secondary)]">
                      {configured === false
                        ? "当前服务器尚未配置微信游戏授权服务，请联系管理员。"
                        : "用手机微信扫码确认后，选择要导入的区服角色。"}
                    </p>
                  </div>
                </>
              )}

              <Button
                variant="secondary"
                size="sm"
                disabled={!configured || scanStatus === "starting" || wxImporting}
                onClick={() => void handleStartWxScan()}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${scanStatus === "starting" ? "animate-spin" : ""}`}
                />
                {scanSession ? "重新生成二维码" : "生成登录二维码"}
              </Button>
            </div>

            {wxRoles.length > 0 && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[var(--ink-primary)]">
                      已授权区服角色（勾选导入 {selectedWxIds.length}/{wxRoles.length}）
                    </span>
                    {hasDuplicateWxRoleNames(wxRoles) && (
                      <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                        含跨服同名角色，请按区号与战力区分
                      </span>
                    )}
                  </div>
                  {wxRoles.length > 1 && (
                    <button
                      type="button"
                      disabled={wxImporting}
                      onClick={() =>
                        setSelectedWxIds(toggleAllWxRoleSelection(selectedWxIds, wxRoles))
                      }
                      className="text-[12px] font-medium text-[var(--accent-primary)] transition-opacity hover:opacity-80 disabled:opacity-40 cursor-pointer"
                    >
                      {formatWxSelectAllLabel(selectedWxIds.length, wxRoles.length)}
                    </button>
                  )}
                </div>

                <div className="overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-panel)]">
                  <div
                    aria-hidden="true"
                    className="hidden sm:grid sm:grid-cols-[1rem_minmax(5.5rem,auto)_minmax(0,1fr)_auto] sm:items-center sm:gap-3 border-b border-[var(--border-subtle)] bg-[var(--surface-fill)]/55 px-3.5 py-2 text-[11px] font-medium text-[var(--ink-secondary)]"
                  >
                    <span />
                    <span>区号</span>
                    <span>角色名称</span>
                    <span className="text-right">战力</span>
                  </div>

                  <div className="max-h-64 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                    {wxRoles.map((r) => {
                      const checked = selectedWxIds.includes(r.id);
                      const hasPower = hasWxRolePower(r.power);
                      const powerText = formatWxRolePower(r.power);
                      return (
                        <label
                          key={r.id}
                          className={`grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 px-3.5 py-3 min-h-[44px] cursor-pointer transition-colors sm:grid-cols-[1rem_minmax(5.5rem,auto)_minmax(0,1fr)_auto] sm:gap-x-3 sm:gap-y-0 sm:py-2.5 ${
                            checked
                              ? "bg-[var(--accent-primary-soft)]/40"
                              : "hover:bg-[var(--surface-fill)]/50"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedWxIds((prev) =>
                                toggleWxRoleSelection(prev, r.id)
                              )
                            }
                            className="col-start-1 row-start-1 h-4 w-4 shrink-0 accent-[var(--accent-primary)] cursor-pointer"
                          />
                          <span className="col-start-2 row-start-1 justify-self-start max-w-full truncate rounded-[7px] bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono text-[12px] font-semibold tracking-[-0.01em] text-[var(--accent-primary)] tabular-nums">
                            {r.server}
                            {r.slot !== undefined && (r.slot === 0 ? " · 基础位" : " · 分号 " + r.slot)}
                          </span>
                          <span
                            title={r.name}
                            className="col-start-2 col-span-2 row-start-2 min-w-0 truncate text-[14px] font-medium text-[var(--ink-primary)] sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:text-[13px]"
                          >
                            {r.name}
                            <span className="ml-2 font-mono text-xs text-[var(--ink-secondary)]">
                              ID {r.id}
                            </span>
                          </span>
                          <span className="col-start-3 row-start-1 justify-self-end inline-flex items-baseline gap-1 whitespace-nowrap text-right tabular-nums sm:col-start-4 sm:row-start-1">
                            <span className="text-[11px] font-medium text-[var(--ink-muted)]">
                              战力
                            </span>
                            <span
                              className={`font-mono text-[13px] font-semibold ${
                                hasPower
                                  ? "text-[var(--ink-primary)]"
                                  : "text-[var(--ink-muted)]"
                              }`}
                            >
                              {powerText}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-[13px] font-medium text-[var(--ink-primary)]">
                角色自动命名模板
              </label>
              <Input
                value={wxNameTemplate}
                onChange={(e) => setWxNameTemplate(e.target.value)}
                className="font-mono text-[13px]"
                placeholder="{server}-{name}"
              />
              {!wxNameTemplate.includes("{name}") &&
                selectedWxIds.length > 1 &&
                (() => {
                  const servers = new Set<string>();
                  let hasSameServer = false;
                  for (const role of wxRoles) {
                    if (!selectedWxIds.includes(role.id)) continue;
                    if (servers.has(role.server)) {
                      hasSameServer = true;
                      break;
                    }
                    servers.add(role.server);
                  }
                  return hasSameServer;
                })() && (
                  <Alert tone="info">
                    当前勾选了同区多个角色且模板未包含{" "}
                    <code className="font-mono">{"{name}"}</code>
                    ，服务端将按分号/角色 ID 自动追加后缀消歧（不再静默跳过）；若需更直观展示，仍建议保留{" "}
                    <code className="font-mono">{"{server}-{name}"}</code>。
                  </Alert>
                )}
            </div>

            {wxRoles.length > 0 && (
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  disabled={wxImporting || selectedWxIds.length === 0}
                  onClick={() => void handleImportWxRoles()}
                >
                  {wxImporting
                    ? "授权导入中..."
                    : `导入已选 ${selectedWxIds.length} 个角色`}
                </Button>
              </div>
            )}
          </div>
        )}

        {mode === "batch" && (
          <form onSubmit={handleBatchSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[13px] font-medium text-[var(--ink-primary)]">
                  逐行「角色名|区服|Token」或 JSON 数组
                </label>
                <div className="flex items-center gap-1.5">
                  <Badge tone={batchPreview.valid.length > 0 ? "ok" : "neutral"}>
                    有效 {batchPreview.valid.length}
                  </Badge>
                  {batchPreview.errors.length > 0 && (
                    <Badge tone="danger">异常 {batchPreview.errors.length}</Badge>
                  )}
                </div>
              </div>
              <textarea
                rows={7}
                placeholder={
                  "一区主号|S1024|your_game_token_01\n一区小号|S1024|your_game_token_02"
                }
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                className="w-full rounded-[10px] border border-transparent bg-[var(--surface-fill)] p-3.5 font-mono text-[12px] leading-5 text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--accent-primary)] focus:bg-[var(--surface-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
              />
            </div>

            {batchPreview.errors.length > 0 && (
              <Alert tone="warn" title="以下行格式有误（导入时将跳过）">
                <ul className="list-disc pl-4 space-y-0.5">
                  {batchPreview.errors.slice(0, 5).map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </Alert>
            )}

            <div className="flex items-center justify-between pt-1">
              <span className="inline-flex items-center gap-1 text-[12px] text-[var(--ink-muted)]">
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                直连 POST /api/v1/roles/import
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => onOpenChange(false)}
                >
                  取消
                </Button>
                <Button
                  type="submit"
                  disabled={submitting || batchPreview.valid.length === 0}
                >
                  {submitting
                    ? "批量导入中..."
                    : `导入 ${batchPreview.valid.length} 个角色`}
                </Button>
              </div>
            </div>
          </form>
        )}

        {mode === "manual" && (
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>请勿向第三方分享角色 Token 原文，本系统仅服务端静态加密存储。</span>
          </div>
        )}
      </div>
    </Dialog>
  );
}
