import type { FastifyRequest } from "fastify";
import * as c from "@xyzw/contracts";
import { ApiError } from "../core/errors.js";

const invalid = () =>
  new ApiError(400, "VALIDATION_ERROR", "请上传单个有效的 .bin 文件");
const tooLarge = () =>
  new ApiError(413, "VALIDATION_ERROR", "文件大小超过 16 MiB");
export async function upload(req: FastifyRequest) {
  if (!req.isMultipart()) throw invalid();
  let filename: string | undefined, roleId: unknown, bytes: Buffer | undefined;
  try {
    for await (const part of req.parts()) {
      if (part.type === "file") {
        if (part.fieldname !== "file" || bytes) throw invalid();
        filename = part.filename;
        bytes = await part.toBuffer();
        if (part.file.truncated || bytes.length > c.BIN_MAX_BYTES)
          throw tooLarge();
      } else {
        if (
          part.fieldname !== "roleId" ||
          roleId !== undefined ||
          part.valueTruncated
        )
          throw invalid();
        roleId = part.value;
      }
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof req.server.multipartErrors.RequestFileTooLargeError)
      throw tooLarge();
    throw invalid();
  }
  if (!bytes?.length) throw invalid();
  return { ...c.BinUploadSchema.parse({ filename, roleId }), bytes };
}

export const multipartOptions = {
  preservePath: true,
  limits: {
    files: 1,
    fields: 1,
    parts: 3,
    fieldSize: 64,
    fileSize: c.BIN_MAX_BYTES + 1,
  },
};

const invalidBatch = () =>
  new ApiError(400, "VALIDATION_ERROR", "请按顺序提交 BIN 文件");
const batchTooLarge = () =>
  new ApiError(
    413,
    "VALIDATION_ERROR",
    "文件数量、体积或解包总量超过批量预览上限",
  );

// The visitor must consume each file before returning. Never retain plaintext
// across files or while waiting for an account lookup.
export async function readBinBatch(
  req: FastifyRequest,
  visit: (filename: string, bytes: Buffer) => void,
) {
  if (!req.isMultipart()) throw invalidBatch();
  let count = 0, transferred = 0;
  const limits = {
    files: c.BIN_PREVIEW_FILES,
    fields: 0,
    parts: c.BIN_PREVIEW_FILES + 1,
    fileSize: c.BIN_PREVIEW_FILE_BYTES + 1,
  };
  try {
    for await (const part of req.parts({ limits })) {
      if (part.type !== "file" || part.fieldname !== "file") throw invalidBatch();
      const bytes = await part.toBuffer();
      try {
        transferred += bytes.length;
        if (
          part.file.truncated ||
          bytes.length > c.BIN_PREVIEW_FILE_BYTES ||
          transferred > c.BIN_MAX_BYTES ||
          count >= c.BIN_PREVIEW_FILES
        )
          throw batchTooLarge();
        count++;
        visit(part.filename, bytes);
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
      throw batchTooLarge();
    throw invalidBatch();
  }
  if (!count) throw invalidBatch();
}
