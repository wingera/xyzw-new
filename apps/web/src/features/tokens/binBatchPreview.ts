import {
  BatchImportRolesResponseSchema,
  BIN_MAX_BYTES,
  BIN_PREVIEW_FILE_BYTES,
  BIN_PREVIEW_FILES,
  BinBatchPreviewSchema,
  BinImportRequestSchema,
  BinUploadSchema,
  type BatchImportRolesResponse,
  type BinBatchPreview,
  type BinPreviewFile,
} from "@xyzw/contracts";

export type { BinBatchPreview, BinPreviewFile };
export {
  BIN_MAX_BYTES,
  BIN_PREVIEW_FILE_BYTES,
  BIN_PREVIEW_FILES,
  BinBatchPreviewSchema,
  BinImportRequestSchema,
  BatchImportRolesResponseSchema,
};

export interface BinBatchFileValidationResult {
  ok: true;
  files: File[];
  totalBytes: number;
}

export interface BinBatchFileValidationError {
  ok: false;
  error: string;
}

/**
 * Validates 1..50 .bin files for POST /api/v1/roles/import-bin/batch/preview:
 * - each file > 0 and <= BIN_PREVIEW_FILE_BYTES (1 MiB)
 * - total bytes <= BIN_MAX_BYTES (16 MiB)
 * - filename satisfies BinUploadSchema
 */
export function validateBinBatchPreviewFiles(
  files: readonly File[]
): BinBatchFileValidationResult | BinBatchFileValidationError {
  if (files.length === 0) {
    return { ok: false, error: "请至少选择 1 个 .bin 文件进行批量预检。" };
  }
  if (files.length > BIN_PREVIEW_FILES) {
    return {
      ok: false,
      error: `单次批量预检最多选择 ${BIN_PREVIEW_FILES} 个 .bin 文件（当前选择了 ${files.length} 个）。`,
    };
  }
  let totalBytes = 0;
  for (const file of files) {
    if (file.size <= 0) {
      return { ok: false, error: `${file.name} 为空文件，已拦截预检。` };
    }
    if (file.size > BIN_PREVIEW_FILE_BYTES) {
      return {
        ok: false,
        error: `${file.name} 超过批量预检单文件上限 1 MiB（如需上传更大的单文件，请使用单文件导入入口，上限 16 MiB）。`,
      };
    }
    const nameCheck = BinUploadSchema.safeParse({ filename: file.name });
    if (!nameCheck.success) {
      return {
        ok: false,
        error: `${file.name} 文件名不合法（须以 .bin 结尾且不含非法路径字符）。`,
      };
    }
    totalBytes += file.size;
  }
  if (totalBytes > BIN_MAX_BYTES) {
    return {
      ok: false,
      error: "所选 .bin 文件合计体积超过 16 MiB 上限，请分批预检。",
    };
  }
  return { ok: true, files: [...files], totalBytes };
}

/**
 * Builds multipart FormData by repeatedly appending each file under the same "file" key.
 * Callers must NOT manually set Content-Type / multipart boundary headers.
 */
export function buildBinBatchPreviewFormData(files: readonly File[]): FormData {
  const formData = new FormData();
  for (const file of files) {
    formData.append("file", file);
  }
  return formData;
}

export interface BinPreviewStatusMeta {
  label: string;
  tone: "ok" | "warn" | "danger" | "neutral";
  description: string;
}

export function describeBinPreviewFileStatus(
  entry: BinPreviewFile,
  filenames: readonly string[]
): BinPreviewStatusMeta {
  switch (entry.status) {
    case "ready":
      return {
        label: "可导入",
        tone: "ok",
        description: `匹配到游戏角色 ID ${entry.roleId}，勾选后确认导入。`,
      };
    case "duplicate": {
      const originName =
        filenames[entry.duplicateOf] ?? `第 ${entry.duplicateOf + 1} 个文件`;
      return {
        label: "重复文件",
        tone: "neutral",
        description: `与「${originName}」指向同一角色，已跳过重复项。`,
      };
    }
    case "invalid":
      return {
        label: "文件无效",
        tone: "danger",
        description: "文件内容损坏或不是有效的 BIN 登录文件。",
      };
    case "account_mismatch":
      return {
        label: "账号不符",
        tone: "danger",
        description: "该 BIN 属于其他游戏账号，与当前微信扫码授权账号不一致。",
      };
    case "unmatched":
      return {
        label: "未匹配角色",
        tone: "warn",
        description: "未在该 BIN 所属游戏账号的角色列表中找到对应区服角色。",
      };
    case "ambiguous":
      return {
        label: "身份或内容冲突",
        tone: "danger",
        description:
          "同角色存在内容冲突或身份无法唯一归属，已禁止导入，请核对原件后重试。",
      };
  }
}

export function isBinPreviewExpired(
  expiresAt: string,
  nowMs = Date.now()
): boolean {
  const ts = Date.parse(expiresAt);
  return Number.isNaN(ts) || nowMs >= ts;
}

/**
 * Builds & validates the POST /api/v1/roles/import-bin payload strictly from
 * the latest preview's uploadToken and a non-empty subset of ready role IDs.
 * Never passes filenames as role identities.
 */
export function buildBinBatchImportPayload(params: {
  preview: BinBatchPreview;
  selectedIds: readonly string[];
  template: string;
  nowMs?: number;
}):
  | { ok: true; payload: { uploadToken: string; ids: string[]; template: string } }
  | { ok: false; error: string } {
  if (params.preview.uploadToken === null) {
    return {
      ok: false,
      error: "本次批量预检没有可导入的候选角色（uploadToken 为空），无法确认导入。",
    };
  }
  if (isBinPreviewExpired(params.preview.expiresAt, params.nowMs)) {
    return {
      ok: false,
      error: "当前 BIN 预检结果已过期，已清空旧确认，请重新选择文件预检。",
    };
  }
  const readyIdSet = new Set(params.preview.items.map((item) => item.id));
  const validIds = [...new Set(params.selectedIds)].filter((id) =>
    readyIdSet.has(id)
  );
  if (validIds.length === 0) {
    return { ok: false, error: "请至少勾选 1 个可导入的候选角色。" };
  }
  const parsed = BinImportRequestSchema.safeParse({
    uploadToken: params.preview.uploadToken,
    ids: validIds,
    template: params.template,
  });
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "导入参数或命名模板校验未通过（支持 {server} 与 {name}）。",
    };
  }
  return { ok: true, payload: parsed.data };
}

export function parseBinBatchPreviewResponse(
  raw: unknown,
  expectedFileCount: number
): { ok: true; data: BinBatchPreview } | { ok: false; error: string } {
  const parsed = BinBatchPreviewSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: "服务端返回的批量 BIN 预检结果不符合共享契约，已拒绝使用。",
    };
  }
  if (parsed.data.files.length !== expectedFileCount) {
    return {
      ok: false,
      error: `批量 BIN 预检返回的文件条数（${parsed.data.files.length}）与上传数（${expectedFileCount}）不一致，已拦截。`,
    };
  }
  return { ok: true, data: parsed.data };
}

export function parseBinImportResponse(raw: unknown): BatchImportRolesResponse {
  return BatchImportRolesResponseSchema.parse(raw);
}

export type BinPreviewVariant = "single" | "batch";

export interface BinPreviewSessionTicket {
  seq: number;
  accountId: string;
  variant: BinPreviewVariant;
  signal: AbortSignal;
}

export interface BinPreviewSessionGuard {
  /** Syncs dialog open state; closing immediately invalidates & aborts any in-flight preview. */
  setOpen: (open: boolean) => boolean;
  /** Syncs current user account; switching accounts immediately invalidates & aborts any in-flight preview. */
  setAccountId: (accountId: string) => boolean;
  /** Starts a new single or batch preview on a shared sequence, invalidating any older request. */
  begin: (variant: BinPreviewVariant) => BinPreviewSessionTicket | null;
  /** Invalidates and aborts any in-flight single or batch preview immediately. */
  invalidate: () => void;
  /** Checks whether a callback still belongs to the active open dialog, account, and latest preview sequence. */
  isCurrent: (
    ticket: Pick<BinPreviewSessionTicket, "seq" | "accountId">
  ) => boolean;
  getSeq: () => number;
}

export function createBinPreviewSessionGuard(initial: {
  open: boolean;
  accountId: string;
}): BinPreviewSessionGuard {
  let isOpen = initial.open;
  let currentAccountId = initial.accountId;
  let seq = 0;
  let activeAbort: AbortController | null = null;

  const invalidate = () => {
    seq += 1;
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
  };

  return {
    setOpen: (nextOpen) => {
      const wasOpen = isOpen;
      isOpen = nextOpen;
      if (!nextOpen) {
        invalidate();
        return wasOpen;
      }
      return false;
    },
    setAccountId: (nextAccountId) => {
      if (nextAccountId === currentAccountId) return false;
      currentAccountId = nextAccountId;
      invalidate();
      return true;
    },
    begin: (variant) => {
      if (!isOpen) return null;
      invalidate();
      const ctrl = new AbortController();
      activeAbort = ctrl;
      return {
        seq,
        accountId: currentAccountId,
        variant,
        signal: ctrl.signal,
      };
    },
    invalidate,
    isCurrent: (ticket) =>
      isOpen && ticket.seq === seq && ticket.accountId === currentAccountId,
    getSeq: () => seq,
  };
}
