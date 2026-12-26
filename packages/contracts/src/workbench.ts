import { z } from "zod";
import { GAME_MODULE_KEYS, TASK_RUN_STATUSES } from "@xyzw/shared";
import { PaginationMetaSchema } from "./envelope.js";
import {
  ResourcesSchema,
  LogPageQuerySchema,
  LogPageSchema,
  matchesLogPage,
  onShanghaiDate,
} from "./resources.js";

export const RoleConnectionStateSchema = z.enum([
  "unconfigured",
  "disconnected",
  "connecting",
  "connected",
  "error",
]);

export type RoleConnectionState = z.infer<typeof RoleConnectionStateSchema>;

export const GameServerIdSchema = z.int().positive().max(1_000_000_000);

export const RoleSummarySchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(64),
  server: z.string().min(1).max(64),
  tokenMasked: z.string(),
  connectionState: RoleConnectionStateSchema,
  autoTaskEnabled: z.boolean(),
  lastActiveAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  gameRoleId: z.string().min(1).max(128).nullable().optional(),
  serverId: GameServerIdSchema.optional(),
  avatarUrl: z
    .url({ protocol: /^https$/ })
    .max(1024)
    .nullable()
    .optional(),
  power: z.int().nonnegative().nullish(),
  sortOrder: z.int().nonnegative().nullish(),
  vipUntil: z.iso.datetime().nullish(),
  lastResources: ResourcesSchema.nullable().optional(),
});

export type RoleSummary = z.infer<typeof RoleSummarySchema>;

export const RoleParamsSchema = z.object({ roleId: z.uuid() });
export const RoleSettingsMetaSchema = z.strictObject({
  pausedUntil: z.iso.datetime().nullable(),
  reconnectAfter: z.iso.datetime().nullable(),
  groupLabel: z.string().trim().min(1).max(48).nullable(),
  updatedAt: z.iso.datetime(),
});
export type RoleSettingsMeta = z.infer<typeof RoleSettingsMetaSchema>;
export const RoleListQuerySchema = LogPageQuerySchema.pick({
  page: true,
  pageSize: true,
}).extend({ q: z.string().trim().max(128).optional() });
export const RoleListSchema = z.object({
  items: z.array(RoleSummarySchema.extend({ settingsMeta: RoleSettingsMetaSchema })),
  pagination: PaginationMetaSchema.optional(),
});
export type RoleList = z.infer<typeof RoleListSchema>;
const orderIds = z
  .array(z.uuid())
  .max(1000)
  .refine((ids) => new Set(ids).size === ids.length);
export const RoleOrderRequestSchema = z.strictObject({
  roleIds: orderIds.refine((ids) => ids.length > 0),
});
export const RoleOrderSchema = z.strictObject({
  order: orderIds,
  updatedAt: z.iso.datetime().nullable(),
});
export const RoleTrashSchema = z.strictObject({
  items: z.array(
    RoleSummarySchema.extend({
      deletedAt: z.iso.datetime(),
      remainingDays: z.int().nonnegative().nullable(),
    }),
  ),
});
export const RoleDeleteSchema = z.object({ deleted: z.literal(true) });
export const ProtocolStatusSchema = z.object({
  status: z.enum(["unconfigured", "ready"]),
  adapterName: z.string(),
});

export const CreateRoleRequestSchema = z.object({
  name: z.string().trim().min(1, "请输入角色名称").max(64),
  server: z.string().trim().min(1, "请输入所属区服").max(64),
  rawToken: z.string().trim().min(8, "Token 长度不能少于 8 位").max(4096),
  autoTaskEnabled: z.boolean().optional(),
});

export type CreateRoleRequest = z.infer<typeof CreateRoleRequestSchema>;

export const UpdateRoleRequestSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  server: z.string().trim().min(1).max(64).optional(),
  rawToken: z.string().trim().min(8).max(4096).optional(),
  autoTaskEnabled: z.boolean().optional(),
});

export type UpdateRoleRequest = z.infer<typeof UpdateRoleRequestSchema>;

export const BatchImportRolesRequestSchema = z
  .object({
    entries: z
      .array(CreateRoleRequestSchema)
      .min(1, "至少包含一条角色记录")
      .max(100),
  })
  .describe("批量导入角色 Token。请通过 BIN 仓库上传完整的角色文件。");

export type BatchImportRolesRequest = z.infer<
  typeof BatchImportRolesRequestSchema
>;

export const RoleImportOutcomeSchema = z.strictObject({
  candidateId: z.string().min(1).max(128),
  roleId: RoleParamsSchema.shape.roleId,
  status: z.enum(["imported", "renewed", "skipped"]),
});
export type RoleImportOutcome = z.infer<typeof RoleImportOutcomeSchema>;

export const BatchImportRolesResponseSchema = z.object({
  importedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  items: z.array(RoleSummarySchema),
  outcomes: z.array(RoleImportOutcomeSchema).max(100).optional(),
});

export type BatchImportRolesResponse = z.infer<
  typeof BatchImportRolesResponseSchema
>;

export const BinFileSummarySchema = z.object({
  id: z.string(),
  filename: z.string().min(1).max(128),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().min(16).max(64),
  roleId: z.string().nullable(),
  roleName: z.string().nullable(),
  uploadedAt: z.string().datetime(),
  source: z.enum(["wechat_direct_scan", "manual_upload"]).optional(),
  fileRoleId: z.string().max(128).nullish(),
  fileServerId: z.int().positive().nullish(),
  slot: z.int().min(0).max(2).nullish(),
  identityStatus: z
    .enum(["matched", "mismatch", "unverified", "missing"])
    .optional(),
});

export type BinFileSummary = z.infer<typeof BinFileSummarySchema>;

export const BinParamsSchema = z.object({ binId: z.uuid() });
export const UpdateBinRoleSchema = z
  .strictObject({
    roleId: z.uuid().nullable(),
    requireH5Match: z.literal(true).optional(),
  })
  .refine((input) => !input.requireH5Match || input.roleId !== null);
export type UpdateBinRole = z.infer<typeof UpdateBinRoleSchema>;
export const BinUploadSchema = z
  .strictObject({
    filename: z
      .string()
      .max(128)
      .regex(/^[\p{L}\p{N}_-][\p{L}\p{N} _().-]*\.bin$/iu)
      .refine((name) => !name.includes("..")),
    roleId: z.uuid().optional(),
  })
  .describe("关联角色时，同名且内容相同的重复上传返回已有文件。");
export const ScannedRoleWithoutBinSchema = z.strictObject({
  roleId: RoleParamsSchema.shape.roleId,
  roleName: RoleSummarySchema.shape.name,
  server: RoleSummarySchema.shape.server,
  gameRoleId: z.string().min(1).max(128),
  slot: z.int().min(0).max(2),
});
export const BinListSchema = z.object({
  items: z.array(BinFileSummarySchema),
  scannedRolesWithoutBin: z.array(ScannedRoleWithoutBinSchema).default([]),
});
export const BinDeleteSchema = z.object({ deleted: z.literal(true) });
export const BIN_MAX_BYTES = 16 * 1024 * 1024;

export const RoleBackupSnapshotSchema = z.strictObject({
  version: z.literal("3.0"),
  exportedAt: z.string().datetime(),
  roles: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(64),
        server: z.string().min(1).max(64),
        autoTaskEnabled: z.boolean(),
        groupLabel: z.string().trim().min(1).max(48).nullable().optional(),
      }),
    )
    .refine(
      (rows) =>
        new Set(rows.map((r) => JSON.stringify([r.server, r.name]))).size ===
        rows.length,
    ),
});

export type RoleBackupSnapshot = z.infer<typeof RoleBackupSnapshotSchema>;

export const GameModuleKeySchema = z.enum(GAME_MODULE_KEYS);

export const TaskScheduleConfigSchema = z.object({
  roleId: z.string(),
  roleName: z.string().optional(),
  enabled: z.boolean(),
  cronExpression: z
    .string()
    .trim()
    .min(9, "请输入有效的 5 段 Cron 表达式")
    .max(64),
  enabledModules: z.array(GameModuleKeySchema),
  updatedAt: z.string().datetime(),
});

export type TaskScheduleConfig = z.infer<typeof TaskScheduleConfigSchema>;

export const UpdateTaskScheduleRequestSchema = z.object({
  enabled: z.boolean(),
  cronExpression: z
    .string()
    .trim()
    .max(64)
    .regex(
      /^(\S+\s+){4}\S+$/,
      "Cron 表达式必须为标准 5 段格式（分 时 日 月 周）",
    ),
  enabledModules: z.array(GameModuleKeySchema),
});

export type UpdateTaskScheduleRequest = z.infer<
  typeof UpdateTaskScheduleRequestSchema
>;

export const TriggerTaskRunRequestSchema = z.object({
  modules: z.array(GameModuleKeySchema).optional(),
});

export type TriggerTaskRunRequest = z.infer<typeof TriggerTaskRunRequestSchema>;

export const TaskRunSummarySchema = z.object({
  id: z.string(),
  roleId: z.string(),
  roleName: z.string(),
  trigger: z.enum(["manual", "schedule"]),
  status: z.enum(TASK_RUN_STATUSES),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
  summary: z.string(),
});

export type TaskRunSummary = z.infer<typeof TaskRunSummarySchema>;

export const TaskLogEntrySchema = z.object({
  id: z.string(),
  runId: z.string(),
  level: z.enum(["info", "warn", "error"]),
  message: z.string(),
  createdAt: z.string().datetime(),
});

export type TaskLogEntry = z.infer<typeof TaskLogEntrySchema>;

export const TaskRunParamsSchema = z.object({ runId: z.uuid() });
export const TaskRunsQuerySchema = LogPageQuerySchema.extend({
  roleId: z.uuid().optional(),
  status: TaskRunSummarySchema.shape.status.optional(),
});
export const TaskConfigListSchema = z.object({
  items: z.array(TaskScheduleConfigSchema),
});
export const TaskRunListSchema = z
  .object({
    pagination: LogPageSchema.optional(),
    date: z.iso.date().nullable().optional(),
    roleId: z.uuid().nullable().optional(),
    status: TaskRunSummarySchema.shape.status.optional(),
    items: z.array(TaskRunSummarySchema),
  })
  .refine(
    ({ pagination, date, roleId, status, items }) =>
      (!pagination ||
        (roleId !== undefined &&
          date !== undefined &&
          matchesLogPage(pagination, items.length))) &&
      new Set(items.map((x) => x.id)).size === items.length &&
      items.every(
        (row) =>
          (!roleId || roleId === row.roleId) &&
          (!status || status === row.status) &&
          onShanghaiDate(row.startedAt, date),
      ),
  );
export const TaskLogsQuerySchema = LogPageQuerySchema.extend({
  roleId: z.uuid().optional(),
});
export const TaskLogListSchema = z
  .object({
    pagination: LogPageSchema.optional(),
    date: z.iso.date().nullable().optional(),
    roleId: z.uuid().optional(),
    runId: z.uuid().optional(),
    items: z.array(TaskLogEntrySchema).max(100),
  })
  .refine(
    ({ pagination, date, runId, roleId, items }) =>
      (!pagination ||
        (roleId !== undefined &&
          runId !== undefined &&
          date !== undefined &&
          matchesLogPage(pagination, items.length))) &&
      new Set(items.map((x) => x.id)).size === items.length &&
      items.every(
        (row) =>
          row.runId === (runId ?? items[0]?.runId) &&
          onShanghaiDate(row.createdAt, date),
      ),
  );
export const StopTaskResponseSchema = z.object({ stopped: z.boolean() });
