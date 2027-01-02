import { createHash, randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import {
  BIN_MAX_BYTES,
  BIN_PREVIEW_FILES,
  BIN_PREVIEW_FILE_BYTES,
  BinUploadSchema,
  BinBatchPreviewSchema,
  type BinPreviewFile,
} from "@xyzw/contracts";
import { bon, unpack } from "@xyzw/protocol";
import { ApiError, conflict } from "../../plugins/errorHandler.js";
import { sealBytes } from "../../infrastructure/crypto.js";
import { accountDigest, fileIdentity } from "./roleFiles.js";
import type { DirectRole } from "./direct.js";

type PreviewFile = { filename: string; encrypted: Buffer };
export type BinPreview = {
  uploadToken: string;
  files: Map<string, PreviewFile>;
};
export function previewContext(owner: string, token: string, roleId: string) {
  return "preview:" + owner + ":" + token + ":" + roleId;
}
export function previewItem(role: DirectRole) {
  return {
    id: role.id,
    name: role.name,
    server: role.server,
    serverId: role.serverId,
    power: role.power,
    slot: Math.floor(role.serverId / 1_000_000),
  };
}

const tooLarge = () =>
  new ApiError(
    413,
    "VALIDATION_ERROR",
    "文件数量、体积或解包总量超过批量预览上限",
  );
const invalid = () =>
  new ApiError(400, "VALIDATION_ERROR", "请按顺序提交 BIN 文件");
type Candidate = {
  role: DirectRole;
  fingerprint: string;
  original: PreviewFile;
  indexes: number[];
  ambiguous: boolean;
};
export async function previewBins(
  req: FastifyRequest,
  key: string,
  owner: string,
  account: {
    combUser: Record<string, unknown>;
    roles: Map<string, DirectRole>;
  },
  expiresAt: string,
) {
  const expected = accountDigest(key, owner, account.combUser.uid);
  if (!expected) throw conflict();
  if (!req.isMultipart()) throw invalid();
  const uploadToken = randomUUID();
  const files: BinPreviewFile[] = [];
  const candidates = new Map<string, Candidate>();
  let transferred = 0,
    decoded = 0;
  function inspect(index: number, filename: string, bytes: Buffer) {
    const valid = BinUploadSchema.safeParse({ filename });
    if (!valid.success || !bytes.length) return;
    let body: Uint8Array | undefined;
    try {
      try {
        body = unpack(bytes, 8 * 1024 * 1024);
      } catch {
        return;
      }
      decoded += body.length;
      if (decoded > 32 * 1024 * 1024) throw tooLarge();
      let raw: unknown;
      try {
        raw = bon.decode(body);
      } catch {
        return;
      }
      const entry = fileIdentity.safeParse(raw);
      if (!entry.success || !entry.data.info?.uid) return;
      const { info, serverId, roleId } = entry.data;
      if (accountDigest(key, owner, info.uid) !== expected) {
        files[index] = { index, status: "account_mismatch" };
        return;
      }
      const matches = [...account.roles.values()].filter(
        (r) => r.serverId === serverId && (!roleId || roleId === r.id),
      );
      const role = matches[0];
      if (!role || matches.length !== 1) {
        files[index] = { index, status: role ? "ambiguous" : "unmatched" };
        return;
      }
      // Identical BON wrapped with a different transport mask is still the
      // same upload. Keep the first original and reject contradictory copies.
      const fingerprint = createHash("sha256").update(body).digest("hex");
      const existing = candidates.get(role.id);
      if (existing) {
        existing.indexes.push(index);
        if (existing.fingerprint !== fingerprint) existing.ambiguous = true;
        return;
      }
      candidates.set(role.id, {
        role,
        fingerprint,
        indexes: [index],
        ambiguous: false,
        original: {
          filename: valid.data.filename,
          encrypted: sealBytes(
            key,
            previewContext(owner, uploadToken, role.id),
            bytes,
          ),
        },
      });
    } finally {
      body?.fill(0);
    }
  }
  const limits = {
    files: BIN_PREVIEW_FILES,
    fields: 0,
    parts: BIN_PREVIEW_FILES + 1,
    fileSize: BIN_PREVIEW_FILE_BYTES + 1,
  };
  try {
    for await (const part of req.parts({ limits })) {
      if (part.type !== "file" || part.fieldname !== "file") throw invalid();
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
        inspect(index, part.filename, bytes);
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
    throw invalid();
  }
  if (!files.length) throw invalid();
  const selected = new Map<string, PreviewFile>();
  const items = [];
  for (const { role, indexes, original, ambiguous } of candidates.values()) {
    if (ambiguous) {
      for (const index of indexes)
        files[index] = { index, status: "ambiguous" };
      continue;
    }
    const first = indexes[0]!;
    files[first] = { index: first, status: "ready", roleId: role.id };
    for (const index of indexes.slice(1))
      files[index] = { index, status: "duplicate", duplicateOf: first };
    selected.set(role.id, original);
    items.push(previewItem(role));
  }
  return {
    preview: selected.size ? { uploadToken, files: selected } : undefined,
    result: BinBatchPreviewSchema.parse({
      files,
      items,
      expiresAt,
      uploadToken: selected.size ? uploadToken : null,
    }),
  };
}
