import { createHash, randomUUID } from "node:crypto";
import type { FastifyBaseLogger, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  BIN_MAX_BYTES,
  BIN_PREVIEW_FILES,
  BIN_PREVIEW_FILE_BYTES,
  BinBatchPreviewSchema,
  BinImportPreviewSchema,
  BinUploadSchema,
  type BinPreviewFile,
} from "@xyzw/contracts";
import { bon, unpack } from "@xyzw/protocol";
import { ApiError } from "../../plugins/errorHandler.js";
import { digest, sealBytes } from "../../infrastructure/crypto.js";
import { previewContext, previewItem } from "./binPreview.js";
import {
  GameResponseError,
  gameRoleId,
  listGameRoles,
  readLoginServer,
  type DirectRole,
  type ServerListDiagnostic,
} from "./direct.js";
import { accountDigest, type SameRoleConflictReason } from "./roleFiles.js";
import type { HttpTransport } from "../../infrastructure/transport.js";

export type BinImportConflictReason =
  | "preview_invalid"
  | "preview_target_missing"
  | "preview_changed"
  | "role_paused"
  | "role_busy"
  | "reserve_conflict"
  | "renew_state_changed"
  | "existing_role_server_conflict"
  | "upload_identity_unmatched"
  | SameRoleConflictReason;

const BIN_CONFLICT_MESSAGES: Record<BinImportConflictReason, string> = {
  preview_invalid: "当前 BIN 预览已过期或失效，请重新选择 .bin 文件解析",
  preview_target_missing: "当前 BIN 预览中未找到所选角色，请重新解析后重试",
  preview_changed: "导入过程中 BIN 预览已过期或被替换，请重新选择 .bin 文件解析",
  role_paused: "所选角色当前处于暂停或防顶号冷却中，请先恢复后再导入",
  role_busy: "所选角色正在执行任务或已打开 H5，请稍后再试",
  reserve_conflict: "所选角色正在执行任务、已打开 H5 或系统维护中，请稍后再试",
  duplicate_scanned_role: "检测到同一游戏角色存在重复记录，无法自动覆盖导入",
  account_mismatch: "该角色已绑定其他微信账号，无法用当前凭证覆盖导入",
  duplicate_profiled_role: "检测到同一游戏角色存在重复记录，无法自动覆盖导入",
  stored_server_conflict: "该角色已存在且保存的区服槽位与当前选择冲突，无法覆盖导入",
  renew_state_changed: "导入过程中角色状态或凭证已变化，请刷新后重试",
  existing_role_server_conflict:
    "该角色已存在但绑定的区服槽位与当前选择不一致，请先检查已有角色",
  upload_identity_unmatched:
    "上传的 BIN 原件与所选角色身份核验未通过，请重新上传",
};

export function binImportConflict(
  log: Pick<FastifyBaseLogger, "warn">,
  reason: BinImportConflictReason,
  detail?: Record<string, unknown>,
): never {
  log.warn({ event: "wechat.bin_import.conflict", reason, ...detail });
  throw new ApiError(409, "CONFLICT", BIN_CONFLICT_MESSAGES[reason]);
}

const MAX_COMB_USER = 64 * 1024;
const MAX_BATCH_BIN_ACCOUNTS = 10;

export type DirectAccount = {
  combUser: Record<string, unknown>;
  roles: Map<string, DirectRole>;
};

export type StoredPreviewFile = {
  filename: string;
  encrypted: Buffer;
  contextKey: string;
};

export type BinImportSession = {
  session: string;
  owner: string;
  expiresAt: string;
  uploadToken: string;
  busy: boolean;
  allowAccountRoles: boolean;
  accounts: Map<string, DirectAccount>;
  roleAccount: Map<string, string>;
  files: Map<string, StoredPreviewFile>;
  releaseScan?: () => void;
};

type ExtractedBin = {
  combUser: Record<string, unknown>;
  serverId: number | null;
  declaredRoleId: string | null;
  accountKey: string;
  fingerprint: string;
};

const rawBinSchema = z.object({
  platform: z.literal("hortor"),
  info: z.unknown(),
  serverId: z.unknown().optional(),
  roleId: z.unknown().optional(),
});

function parseCombUser(raw: unknown): Record<string, unknown> | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;
  if (!Object.keys(record).length) return null;
  if (Buffer.byteLength(JSON.stringify(record)) > MAX_COMB_USER) return null;
  return record;
}

function parseOptionalRoleId(value: unknown): string | null | undefined {
  if (
    value == null ||
    value === 0 ||
    value === 0n ||
    (typeof value === "string" && /^0*$/.test(value.trim()))
  )
    return null;
  const parsed = gameRoleId.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function extractBinCredential(
  key: string,
  owner: string,
  bytes: Uint8Array,
): { credential: ExtractedBin; unpackedBytes: number } | null {
  let body: Uint8Array | undefined;
  try {
    body = unpack(bytes, 8 * 1024 * 1024);
    const decoded = bon.decode(body);
    const parsed = rawBinSchema.safeParse(decoded);
    if (!parsed.success) return null;
    const combUser = parseCombUser(parsed.data.info);
    if (!combUser) return null;
    const serverId = readLoginServer({ serverId: parsed.data.serverId });
    if (serverId === null) return null;
    const declaredRoleId = parseOptionalRoleId(parsed.data.roleId);
    if (declaredRoleId === undefined) return null;
    const accountKey =
      accountDigest(key, owner, combUser.uid) ??
      digest(key, "h5-bin-account:" + owner + ":" + JSON.stringify(combUser));
    const fingerprint = createHash("sha256").update(body).digest("hex");
    return {
      unpackedBytes: body.length,
      credential: {
        combUser,
        serverId: serverId ?? null,
        declaredRoleId,
        accountKey,
        fingerprint,
      },
    };
  } catch {
    return null;
  } finally {
    body?.fill(0);
  }
}

function sortRoles(roles: DirectRole[]) {
  return [...roles].sort((a, b) => (b.power ?? -1) - (a.power ?? -1));
}

function matchBinRole(
  roles: Iterable<DirectRole>,
  serverId: number,
  declaredRoleId: string | null,
) {
  const found: DirectRole[] = [];
  for (const role of roles) {
    if (
      role.serverId === serverId &&
      (!declaredRoleId || declaredRoleId === role.id)
    )
      found.push(role);
  }
  return found;
}

function failServerList(error: unknown): never {
  if (error instanceof GameResponseError) {
    throw new ApiError(502, "PROTOCOL_ERROR", "读取角色列表失败。" + error.message);
  }
  if (error instanceof ApiError) throw error;
  throw new ApiError(
    502,
    "PROTOCOL_ERROR",
    "BIN 凭证有效，但读取游戏角色列表失败，请稍后重试。",
  );
}

export async function previewStandaloneSingleBin(params: {
  key: string;
  owner: string;
  session: string;
  filename: string;
  bytes: Buffer;
  expiresAt: string;
  transport: HttpTransport;
  onDiagnostic?: (diag: ServerListDiagnostic) => void;
}) {
  const { key, owner, session, filename, bytes, expiresAt, transport, onDiagnostic } =
    params;
  const extracted = extractBinCredential(key, owner, bytes);
  if (!extracted) {
    throw new ApiError(
      400,
      "VALIDATION_ERROR",
      "无法识别 BIN 的账号凭证，请上传有效的游戏登录 .bin 文件",
    );
  }
  const { combUser, serverId, declaredRoleId, accountKey } = extracted.credential;
  const roster = sortRoles(
    await listGameRoles(transport, combUser, onDiagnostic).catch(failServerList),
  );
  const roleMap = new Map(roster.map((item) => [item.id, item]));
  const matched =
    serverId !== null ? matchBinRole(roster, serverId, declaredRoleId) : [];
  const matchedRole = matched.length === 1 ? matched[0]! : null;
  const uploadToken = randomUUID();
  const files = new Map<string, StoredPreviewFile>();
  if (matchedRole) {
    files.set(matchedRole.id, {
      filename,
      contextKey: matchedRole.id,
      encrypted: sealBytes(
        key,
        previewContext(owner, uploadToken, matchedRole.id),
        bytes,
      ),
    });
  }
  const roleAccount = new Map(roster.map((item) => [item.id, accountKey]));
  const preview: BinImportSession = {
    session,
    owner,
    expiresAt,
    uploadToken,
    busy: false,
    allowAccountRoles: true,
    accounts: new Map([[accountKey, { combUser, roles: roleMap }]]),
    roleAccount,
    files,
  };
  const result = BinImportPreviewSchema.parse({
    uploadToken,
    expiresAt,
    items: roster.map(previewItem),
    matchedRoleId: matchedRole?.id ?? null,
  });
  return { preview, result };
}

const tooLarge = () =>
  new ApiError(
    413,
    "VALIDATION_ERROR",
    "文件数量、体积或解包总量超过批量预览上限",
  );
const invalidBatch = () =>
  new ApiError(400, "VALIDATION_ERROR", "请按顺序提交 BIN 文件");

type ParsedBatchFile = {
  index: number;
  filename: string;
  credential: ExtractedBin;
  encrypted: Buffer;
};

type BatchCandidate = {
  role: DirectRole;
  accountKey: string;
  fingerprint: string;
  original: StoredPreviewFile;
  indexes: number[];
  ambiguous: boolean;
};

export async function previewStandaloneBatchBins(params: {
  req: FastifyRequest;
  key: string;
  owner: string;
  session: string;
  expiresAt: string;
  transport: HttpTransport;
  onDiagnostic?: (diag: ServerListDiagnostic) => void;
}) {
  const { req, key, owner, session, expiresAt, transport, onDiagnostic } = params;
  if (!req.isMultipart()) throw invalidBatch();
  const uploadToken = randomUUID();
  const files: BinPreviewFile[] = [];
  const validFiles: ParsedBatchFile[] = [];
  const accountSamples = new Map<string, Record<string, unknown>>();
  let transferred = 0;
  let decoded = 0;
  const limits = {
    files: BIN_PREVIEW_FILES,
    fields: 0,
    parts: BIN_PREVIEW_FILES + 1,
    fileSize: BIN_PREVIEW_FILE_BYTES + 1,
  };
  try {
    for await (const part of req.parts({ limits })) {
      if (part.type !== "file" || part.fieldname !== "file") throw invalidBatch();
      const bytes = await part.toBuffer();
      try {
        transferred += bytes.length;
        if (
          part.file.truncated ||
          bytes.length > BIN_PREVIEW_FILE_BYTES ||
          transferred > BIN_MAX_BYTES ||
          files.length >= BIN_PREVIEW_FILES
        )
          throw tooLarge();
        const index = files.length;
        files.push({ index, status: "invalid" });
        const validName = BinUploadSchema.safeParse({ filename: part.filename });
        if (!validName.success || !bytes.length) continue;
        const extracted = extractBinCredential(key, owner, bytes);
        if (!extracted) continue;
        decoded += extracted.unpackedBytes;
        if (decoded > 32 * 1024 * 1024) throw tooLarge();
        const { credential } = extracted;
        if (credential.serverId === null) continue;
        if (!accountSamples.has(credential.accountKey)) {
          if (accountSamples.size >= MAX_BATCH_BIN_ACCOUNTS) {
            throw new ApiError(
              400,
              "VALIDATION_ERROR",
              `单次批量预检最多支持 ${MAX_BATCH_BIN_ACCOUNTS} 个不同游戏账号的 BIN 文件，请分批上传`,
            );
          }
          accountSamples.set(credential.accountKey, credential.combUser);
        }
        validFiles.push({
          index,
          filename: validName.data.filename,
          credential,
          encrypted: sealBytes(
            key,
            previewContext(owner, uploadToken, `batch:${index}`),
            bytes,
          ),
        });
      } finally {
        bytes.fill(0);
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const types = req.server.multipartErrors;
    if (
      error instanceof types.RequestFileTooLargeError ||
      error instanceof types.FilesLimitError ||
      error instanceof types.PartsLimitError
    )
      throw tooLarge();
    throw invalidBatch();
  }
  if (!files.length) throw invalidBatch();

  const accounts = new Map<string, DirectAccount>();
  let firstError: unknown;
  for (const [accountKey, combUser] of accountSamples) {
    try {
      const roster = await listGameRoles(transport, combUser, onDiagnostic);
      accounts.set(accountKey, {
        combUser,
        roles: new Map(roster.map((item) => [item.id, item])),
      });
    } catch (error) {
      firstError ??= error;
    }
  }
  if (accountSamples.size > 0 && accounts.size === 0 && firstError) {
    failServerList(firstError);
  }

  const candidates = new Map<string, BatchCandidate>();
  for (const item of validFiles) {
    const account = accounts.get(item.credential.accountKey);
    if (!account || item.credential.serverId === null) continue;
    const matches = matchBinRole(
      account.roles.values(),
      item.credential.serverId,
      item.credential.declaredRoleId,
    );
    const role = matches[0];
    if (!role || matches.length !== 1) {
      files[item.index] = {
        index: item.index,
        status: role ? "ambiguous" : "unmatched",
      };
      continue;
    }
    const existing = candidates.get(role.id);
    if (existing) {
      existing.indexes.push(item.index);
      if (
        existing.accountKey !== item.credential.accountKey ||
        existing.fingerprint !== item.credential.fingerprint
      ) {
        existing.ambiguous = true;
      }
      continue;
    }
    candidates.set(role.id, {
      role,
      accountKey: item.credential.accountKey,
      fingerprint: item.credential.fingerprint,
      indexes: [item.index],
      ambiguous: false,
      original: {
        filename: item.filename,
        contextKey: `batch:${item.index}`,
        encrypted: item.encrypted,
      },
    });
  }

  const selectedFiles = new Map<string, StoredPreviewFile>();
  const roleAccount = new Map<string, string>();
  const items = [];
  for (const candidate of candidates.values()) {
    if (candidate.ambiguous) {
      for (const index of candidate.indexes) {
        files[index] = { index, status: "ambiguous" };
      }
      continue;
    }
    const first = candidate.indexes[0]!;
    files[first] = { index: first, status: "ready", roleId: candidate.role.id };
    for (const index of candidate.indexes.slice(1)) {
      files[index] = { index, status: "duplicate", duplicateOf: first };
    }
    selectedFiles.set(candidate.role.id, candidate.original);
    roleAccount.set(candidate.role.id, candidate.accountKey);
    items.push(previewItem(candidate.role));
  }

  const preview: BinImportSession | undefined = selectedFiles.size
    ? {
        session,
        owner,
        expiresAt,
        uploadToken,
        busy: false,
        allowAccountRoles: false,
        accounts,
        roleAccount,
        files: selectedFiles,
      }
    : undefined;

  const result = BinBatchPreviewSchema.parse({
    files,
    items,
    expiresAt,
    uploadToken: selectedFiles.size ? uploadToken : null,
  });
  return { preview, result };
}
