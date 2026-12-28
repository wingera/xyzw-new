import { z } from "zod";
import { CreateRoleRequestSchema, GameServerIdSchema } from "./workbench.js";
const { name, server } = CreateRoleRequestSchema.shape;
export const ImportUrlSchema = z.strictObject({
  url: z
    .string()
    .max(2048)
    .pipe(z.url({ protocol: /^https$/ }))
    .refine((raw) => {
      const u = new URL(raw);
      return (
        !u.username &&
        !u.password &&
        !u.hash &&
        !u.port &&
        !Array.from(u.searchParams.keys()).some((k) =>
          /token|credential|password|secret|authorization/i.test(k),
        )
      );
    }),
  name: name.optional(),
  server: server.optional(),
});
export const MAX_AUTHORIZED_ROLES = 500;
export const MAX_SCAN_IMPORT_ROLES = 100;
export const AuthorizedRoleSchema = z.strictObject({
  id: z.string().min(1).max(128),
  name,
  server,
  serverId: GameServerIdSchema.optional(),
  slot: z.int().min(0).max(2).optional(),
  power: z.number().nonnegative().nullable().optional(),
});
export const AuthorizedRolesSchema = z.object({
  items: z
    .array(AuthorizedRoleSchema)
    .max(MAX_AUTHORIZED_ROLES)
    .refine((items) => new Set(items.map((r) => r.id)).size === items.length),
});
export const ScanParamsSchema = z.strictObject({ scanId: z.uuid() });
const https = z.url({ protocol: /^https$/ });
export const ScanStartSchema = ScanParamsSchema.extend({
  qrUrl: https,
  expiresAt: z.iso.datetime(),
});
export const ScanStatusSchema = z.strictObject({
  status: z.enum(["pending", "approved", "expired"]),
});
export const WechatAvailabilitySchema = z.object({
  configured: z.boolean(),
  mode: z.enum(["direct", "authorized_service", "unavailable"]).optional(),
  supportsBinImport: z.boolean().optional(),
  supportsRescanRenewal: z.boolean().optional(),
});
export const ScanImportSchema = z
  .strictObject({
    ids: z
      .array(AuthorizedRoleSchema.shape.id)
      .min(1)
      .max(MAX_SCAN_IMPORT_ROLES)
      .refine((ids) => new Set(ids).size === ids.length),
    template: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^(?:\{server\}|\{name\}|[^{}])+$/u)
      .default("{server}-{name}"),
  })
  .describe(
    "导入已选角色。直连重扫同一已核验角色时更新游戏凭证及唯一匹配的扫码原件，保留手动上传文件，跳过重复建角。",
  );
export const SwitchServerSchema = z.strictObject({
  id: AuthorizedRoleSchema.shape.id,
  serverId: AuthorizedRoleSchema.shape.serverId,
});

export const BinImportPreviewSchema = AuthorizedRolesSchema.extend({
  uploadToken: z.uuid(),
  expiresAt: z.iso.datetime(),
  matchedRoleId: AuthorizedRoleSchema.shape.id.nullable().optional(),
});
export const BIN_PREVIEW_FILES = 50;
export const BIN_PREVIEW_FILE_BYTES = 1024 * 1024;
const fileIndex = z
  .int()
  .min(0)
  .max(BIN_PREVIEW_FILES - 1);
export const BinPreviewFileSchema = z.discriminatedUnion("status", [
  z.strictObject({
    index: fileIndex,
    status: z.literal("ready"),
    roleId: AuthorizedRoleSchema.shape.id,
  }),
  z.strictObject({
    index: fileIndex,
    status: z.literal("duplicate"),
    duplicateOf: fileIndex,
  }),
  z.strictObject({
    index: fileIndex,
    status: z.enum(["invalid", "account_mismatch", "unmatched", "ambiguous"]),
  }),
]);
export type BinPreviewFile = z.infer<typeof BinPreviewFileSchema>;
export const BinBatchPreviewSchema = BinImportPreviewSchema.extend({
  files: z.array(BinPreviewFileSchema).min(1).max(BIN_PREVIEW_FILES),
  uploadToken: z.uuid().nullable(),
})
  .strict()
  .refine(({ files, items, uploadToken }) => {
    const ready = files.flatMap((row) =>
      row.status === "ready" ? [row.roleId] : [],
    );
    return (
      (uploadToken !== null) === !!ready.length &&
      ready.length === items.length &&
      ready.every((id, i) => items[i]?.id === id) &&
      files.every(
        (file, i) =>
          file.index === i &&
          (file.status !== "duplicate" ||
            (file.duplicateOf < i &&
              files[file.duplicateOf]?.status === "ready")),
      )
    );
  });
export type BinBatchPreview = z.infer<typeof BinBatchPreviewSchema>;
export const BinImportRequestSchema = ScanImportSchema.extend({
  ids: ScanImportSchema.shape.ids.max(MAX_SCAN_IMPORT_ROLES),
  uploadToken: z.uuid(),
});
