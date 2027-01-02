import { z } from "zod";
import { TeamIdSchema } from "./game.js";
import { TaskLogEntrySchema } from "./workbench.js";

const slot = TeamIdSchema.nullable();
export const PushLineupsSchema = z
  .strictObject({
    enabled: z.boolean(),
    main: slot,
    huatuo: slot,
    dongzhuo: slot,
    weiweiyu: slot,
  })
  .refine(
    (v) =>
      !v.enabled ||
      [v.main, v.huatuo, v.dongzhuo, v.weiweiyu].some((id) => id !== null),
  );
export type PushLineups = z.infer<typeof PushLineupsSchema>;
export function defaultPushLineups(): PushLineups {
  return {
    enabled: false,
    main: null,
    huatuo: null,
    dongzhuo: null,
    weiweiyu: null,
  };
}
export const PushLineupRecordSchema = z.strictObject({
  roleId: z.uuid(),
  lineups: PushLineupsSchema,
  updatedAt: z.iso.datetime(),
});
export type PushLineupRecord = z.infer<typeof PushLineupRecordSchema>;
export const UpdatePushLineupsSchema = z.strictObject({
  lineups: PushLineupsSchema,
  expectedUpdatedAt: z.iso.datetime(),
});
export type UpdatePushLineups = z.infer<typeof UpdatePushLineupsSchema>;
export const PushLineupPreviewRequestSchema = z.strictObject({
  lineups: PushLineupsSchema,
});
export type PushLineupPreviewRequest = z.infer<
  typeof PushLineupPreviewRequestSchema
>;
export const PushLineupPreviewSchema = z.strictObject({
  roleId: z.uuid(),
  checkedAt: z.iso.datetime(),
  lineups: PushLineupsSchema,
  level: z.int().positive().nullable(),
  boss: z.enum(["main", "huatuo", "dongzhuo", "weiweiyu"]).nullable(),
  active: TeamIdSchema,
  target: slot,
  returnTo: slot,
  status: z.enum(["keep", "switch", "unknown_stage", "unavailable"]),
  slots: z
    .array(
      z.strictObject({
        teamId: TeamIdSchema,
        status: z.enum(["usable", "locked", "empty", "unknown"]),
        heroCount: z.int().min(0).max(5).nullable(),
      }),
    )
    .length(6),
});
export type PushLineupPreview = z.infer<typeof PushLineupPreviewSchema>;
export const PushLogCategorySchema = z.enum([
  "result",
  "connection",
  "lineup",
  "progress",
  "detail",
]);
export type PushLogCategory = z.infer<typeof PushLogCategorySchema>;
export const PUSH_LOG_CATEGORY_LABELS = {
  result: "挑战结果",
  connection: "连接事件",
  lineup: "阵容切换",
  progress: "推图进度",
  detail: "协议明细",
} as const satisfies Record<PushLogCategory, string>;
export const PushLogsQuerySchema = z.strictObject({
  runId: z.uuid().optional(),
  category: z.enum(["all", ...PushLogCategorySchema.options]).optional(),
  detail: z.enum(["true", "false"]).optional(),
  keyword: z.string().trim().max(100).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  includeCsv: z.enum(["true", "false"]).optional(),
});
export type PushLogsQuery = z.infer<typeof PushLogsQuerySchema>;
export const PushLogEntrySchema = TaskLogEntrySchema.extend({
  category: PushLogCategorySchema,
  stage: z.int().nonnegative().nullable(),
}).strict();
export type PushLogEntry = z.infer<typeof PushLogEntrySchema>;
export const PushLogsSchema = z
  .strictObject({
    roleId: z.uuid(),
    runId: z.uuid().nullable(),
    items: z.array(PushLogEntrySchema).max(100),
    csv: z.string().nullable(),
    truncated: z.boolean(),
  })
  .refine(
    ({ runId, items, truncated }) =>
      runId === null
        ? !truncated && items.length === 0
        : items.every((item) => item.runId === runId),
    { message: "推图日志与运行记录不一致" },
  );
export type PushLogs = z.infer<typeof PushLogsSchema>;
