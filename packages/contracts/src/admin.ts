import { z } from "zod";
import { USER_ROLES } from "@xyzw/shared";

export const AdminUserSummarySchema = z.object({
  id: z.string(),
  username: z.string(),
  email: z.string().email().nullable(),
  role: z.enum(USER_ROLES),
  status: z.enum(["active", "suspended"]),
  mfaEnabled: z.boolean(),
  roleCount: z.number().int().nonnegative(),
  lastLoginAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

export type AdminUserSummary = z.infer<typeof AdminUserSummarySchema>;

export const UpdateAdminUserRequestSchema = z.object({
  role: z.enum(USER_ROLES).optional(),
  status: z.enum(["active", "suspended"]).optional(),
});

export type UpdateAdminUserRequest = z.infer<
  typeof UpdateAdminUserRequestSchema
>;

export const CodeBatchTypeSchema = z.enum(["invite", "activation"]);
export type CodeBatchType = z.infer<typeof CodeBatchTypeSchema>;

export const AccessCodeItemSchema = z.object({
  id: z.string(),
  code: z.string(),
  type: CodeBatchTypeSchema,
  planDays: z.number().int().nonnegative().optional(),
  status: z.enum(["unused", "used", "revoked"]),
  usedBy: z.string().nullable(),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime().nullable(),
});

export type AccessCodeItem = z.infer<typeof AccessCodeItemSchema>;

export const GenerateAccessCodesRequestSchema = z.object({
  type: CodeBatchTypeSchema,
  count: z.number().int().min(1).max(100),
  planDays: z.number().int().min(1).max(3650).optional(),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export type GenerateAccessCodesRequest = z.infer<
  typeof GenerateAccessCodesRequestSchema
>;

export const FeedbackTicketSchema = z.object({
  id: z.string(),
  userId: z.string(),
  username: z.string(),
  category: z.enum(["bug", "feature", "account", "other"]),
  title: z.string().trim().min(2).max(100),
  content: z.string().trim().min(5).max(2000),
  status: z.enum(["open", "in_progress", "resolved"]),
  adminReply: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type FeedbackTicket = z.infer<typeof FeedbackTicketSchema>;

export const CreateFeedbackRequestSchema = z.object({
  category: z.enum(["bug", "feature", "account", "other"]),
  title: z.string().trim().min(2, "标题至少 2 个字").max(100),
  content: z.string().trim().min(5, "描述至少 5 个字").max(2000),
});

export type CreateFeedbackRequest = z.infer<typeof CreateFeedbackRequestSchema>;

export const ReplyFeedbackRequestSchema = z.object({
  status: z.enum(["open", "in_progress", "resolved"]),
  adminReply: z.string().trim().min(1, "请输入回复内容").max(1000),
});

export type ReplyFeedbackRequest = z.infer<typeof ReplyFeedbackRequestSchema>;

export const MaintenanceConfigSchema = z.object({
  enabled: z.boolean(),
  title: z.string().trim().min(1).max(80),
  message: z.string().trim().min(1).max(400),
  estimatedEndAt: z.string().nullable(),
  updatedAt: z.string().datetime(),
});

export type MaintenanceConfig = z.infer<typeof MaintenanceConfigSchema>;

export const UpdateMaintenanceRequestSchema = MaintenanceConfigSchema.omit({
  updatedAt: true,
}).extend({
  estimatedEndAt: z.iso.datetime({ offset: true }).nullable(),
});
export const AdminUserParamsSchema = z.object({ userId: z.uuid() });
export const AdminUserListSchema = z.object({
  items: z.array(AdminUserSummarySchema),
});
export const AdminUserSearchSchema = z.strictObject({
  q: z.string().trim().max(320),
  before: z.strictObject({ createdAt: z.iso.datetime(), id: z.uuid() }).optional(),
});
export type AdminUserSearch = z.infer<typeof AdminUserSearchSchema>;
export const ADMIN_USER_PAGE_SIZE = 100;
export const AdminUserPageSchema = z.strictObject({
  items: z.array(AdminUserSummarySchema).max(ADMIN_USER_PAGE_SIZE),
  totalUsers: z.int().nonnegative(),
  hasMore: z.boolean(),
}).refine(({ items, totalUsers, hasMore }) =>
  items.length <= totalUsers &&
  (!hasMore || items.length === ADMIN_USER_PAGE_SIZE) &&
  new Set(items.map((u) => u.id)).size === items.length,
);
export type AdminUserPage = z.infer<typeof AdminUserPageSchema>;
export const AccessCodeListSchema = z.object({
  items: z.array(AccessCodeItemSchema),
});
export const AccessCodeParamsSchema = z.object({ codeId: z.uuid() });
export const RedeemActivationRequestSchema = z.strictObject({
  code: z.string().trim().min(4).max(64),
});
export const RedeemActivationResponseSchema = z.object({
  activated: z.literal(true),
  expiresAt: z.iso.datetime(),
});
export const RedeemRoleActivationResponseSchema = z.strictObject({
  roleId: z.uuid(),
  activated: z.literal(true),
  expiresAt: z.iso.datetime(),
});
export type RedeemRoleActivationResponse = z.infer<
  typeof RedeemRoleActivationResponseSchema
>;
export const AdminResetPasswordResponseSchema = z.strictObject({
  userId: z.uuid(),
  temporaryPassword: z.string().min(16).max(64),
  sessionsRevoked: z.literal(true),
});
export type AdminResetPasswordResponse = z.infer<
  typeof AdminResetPasswordResponseSchema
>;
export const FeedbackListSchema = z.object({
  items: z.array(FeedbackTicketSchema),
});
export const FeedbackParamsSchema = z.object({ ticketId: z.uuid() });

export const ChangelogEntrySchema = z.object({
  pinned: z.boolean().optional(),
  updatedAt: z.iso.datetime().optional(),
  confirmationRequired: z.boolean().optional(),
  id: z.string(),
  version: z.string(),
  title: z.string(),
  summary: z.string(),
  highlights: z.array(z.string()),
  publishedAt: z.string().datetime(),
});

export type ChangelogEntry = z.infer<typeof ChangelogEntrySchema>;

export const BroadcastRequestSchema = z.strictObject({
  version: z.string().trim().min(1).max(40),
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(2000),
  highlights: z.array(z.string().trim().min(1).max(400)).max(32),
  announce: z.boolean().optional(),
  pinned: z.boolean().optional(),
  confirmationRequired: z.boolean().optional(),
});
export const ChangelogListSchema = z.object({
  items: z.array(ChangelogEntrySchema),
});
export const NotificationSchema = ChangelogEntrySchema.extend({
  confirmedAt: z.iso.datetime().nullable().optional(),
  readAt: z.iso.datetime().nullable(),
});
export const NotificationListSchema = z.object({
  items: z.array(NotificationSchema),
});
export const NotificationParamsSchema = z.object({ id: z.uuid() });

export const ManagedReleaseSchema = ChangelogEntrySchema.extend({
  id: z.uuid(),
  announce: z.boolean(),
  pinned: z.boolean(),
  updatedAt: z.iso.datetime(),
  confirmationRequired: z.boolean(),
  withdrawnAt: z.iso.datetime().nullable(),
  recipients: z.int().nonnegative(),
  readCount: z.int().nonnegative(),
  confirmedCount: z.int().nonnegative(),
});
export const ManagedReleaseListSchema = z.strictObject({
  items: z.array(ManagedReleaseSchema).max(100),
});
export const EditReleaseSchema = BroadcastRequestSchema.partial()
  .extend({
    expectedUpdatedAt: z.iso.datetime(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedUpdatedAt"));
export const ReleaseVersionSchema = z.strictObject({
  expectedUpdatedAt: z.iso.datetime(),
});
export const NotificationConfirmationListSchema = z.strictObject({
  id: z.uuid(),
  updatedAt: z.iso.datetime(),
  items: z
    .array(
      z.strictObject({
        userId: z.uuid(),
        readAt: z.iso.datetime().nullable(),
        confirmedAt: z.iso.datetime().nullable(),
      }),
    )
    .max(100),
  nextCursor: z.uuid().nullable(),
});
export const ConfirmationQuerySchema = z.strictObject({
  cursor: z.uuid().optional(),
});

export const H5DebugFrameFormatSchema = z.enum([
  "px",
  "pl",
  "bon",
  "json",
  "text",
  "binary",
]);

export type H5DebugFrameFormat = z.infer<typeof H5DebugFrameFormatSchema>;

export const H5DebugCaptureEntrySchema = z.strictObject({
  capturedAt: z.iso.datetime({ offset: true }),
  dir: z.enum(["out", "in"]),
  format: H5DebugFrameFormatSchema.optional(),
  cmd: z.string().trim().max(128).nullable().optional(),
  seq: z.int().nullable().optional(),
  resp: z.int().nullable().optional(),
  ack: z.int().nullable().optional(),
  packetTime: z
    .union([z.number().finite(), z.string().max(64)])
    .nullable()
    .optional(),
  code: z.int().nullable().optional(),
  error: z.string().max(400).nullable().optional(),
  compressed: z.boolean().optional(),
  byteLength: z.int().nonnegative().max(16_777_216),
  url: z.string().max(256).optional(),
  decodeError: z.string().max(200).nullable().optional(),
  rawHexPreview: z.string().max(128).nullable().optional(),
  envelope: z.record(z.string(), z.unknown()).optional(),
  structure: z.unknown().optional(),
  body: z.unknown().optional(),
});

export type H5DebugCaptureEntry = z.infer<typeof H5DebugCaptureEntrySchema>;

export const H5DebugCaptureRecordSchema = H5DebugCaptureEntrySchema.extend({
  id: z.uuid(),
  receivedAt: z.iso.datetime(),
  roleId: z.string().max(64).nullable(),
});

export type H5DebugCaptureRecord = z.infer<typeof H5DebugCaptureRecordSchema>;

export const AppendH5DebugCapturesRequestSchema = z.strictObject({
  roleId: z.string().trim().min(1).max(64).optional(),
  entries: z.array(H5DebugCaptureEntrySchema).min(1).max(30),
});

export type AppendH5DebugCapturesRequest = z.infer<
  typeof AppendH5DebugCapturesRequestSchema
>;

export const AppendH5DebugCapturesResponseSchema = z.strictObject({
  accepted: z.int().nonnegative(),
  total: z.int().nonnegative(),
});

export const H5DebugCaptureListQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cmd: z.string().trim().max(128).optional(),
  dir: z.enum(["out", "in"]).optional(),
  q: z.string().trim().max(128).optional(),
});

export const H5DebugCaptureListResponseSchema = z.strictObject({
  total: z.int().nonnegative(),
  items: z.array(H5DebugCaptureRecordSchema),
});

export const ClearH5DebugCapturesResponseSchema = z.strictObject({
  cleared: z.int().nonnegative(),
});
