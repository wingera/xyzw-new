import {
  sqliteTable,
  text,
  integer,
  index,
  blob,
} from "drizzle-orm/sqlite-core";
import { TASK_RUN_STATUSES, type GameModuleKey } from "@xyzw/shared";
import type { CreateTaskTemplate, PushLogCategory } from "@xyzw/contracts";
import { users } from "./auth.js";
import { roles } from "./roles.js";

const owner = () =>
  text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" });
const created = () => text("created_at").notNull();
const updated = () => text("updated_at").notNull();
const id = () => text().primaryKey();

export const bins = sqliteTable(
  "bin_files",
  {
    id: id(),
    userId: owner(),
    roleId: text("role_id").references(() => roles.id, {
      onDelete: "set null",
    }),
    filename: text().notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text().notNull(),
    uploadedAt: text("uploaded_at").notNull(),
    encrypted: blob({ mode: "buffer" }).notNull(),
    fileServerId: integer("file_server_id"),
    declaredRoleId: text("declared_role_id"),
    fileAccount: text("file_account"),
    scanGameRoleId: text("scan_game_role_id"),
  },
  (t) => [index("bin_owner").on(t.userId, t.uploadedAt)],
);
export const templates = sqliteTable(
  "task_templates",
  {
    id: id(),
    userId: owner(),
    name: text().notNull(),
    values: text("settings", { mode: "json" })
      .$type<CreateTaskTemplate["values"]>()
      .notNull(),
    schedule: text({ mode: "json" }).$type<
      NonNullable<CreateTaskTemplate["schedule"]>
    >(),
    updatedAt: updated(),
  },
  (t) => [index("template_owner").on(t.userId, t.updatedAt)],
);
export const configs = sqliteTable("task_configs", {
  roleId: text("role_id")
    .primaryKey()
    .references(() => roles.id, { onDelete: "cascade" }),
  enabled: integer({ mode: "boolean" }).notNull(),
  cronExpression: text("cron_expression").notNull(),
  enabledModules: text("enabled_modules", { mode: "json" })
    .$type<GameModuleKey[]>()
    .notNull(),
  updatedAt: updated(),
});
export const runs = sqliteTable(
  "task_runs",
  {
    id: id(),
    userId: owner(),
    roleId: text("role_id").notNull(),
    roleName: text("role_name").notNull(),
    trigger: text({ enum: ["manual", "schedule"] }).notNull(),
    status: text({ enum: TASK_RUN_STATUSES }).notNull(),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
    summary: text().notNull(),
    activeRole: text("active_role").unique(),
    hasPush: integer("has_push", { mode: "boolean" }).notNull().default(false),
    pushLevel: integer("push_level"),
  },
  (t) => [
    index("run_owner").on(t.userId, t.startedAt),
    index("run_owner_role_time").on(t.userId, t.roleId, t.startedAt, t.id),
  ],
);
export const logs = sqliteTable(
  "task_logs",
  {
    id: id(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    level: text({ enum: ["info", "warn", "error"] }).notNull(),
    message: text().notNull(),
    createdAt: created(),
    position: integer().notNull(),
    pushCategory: text("push_category").$type<PushLogCategory>(),
    pushStage: integer("push_stage"),
  },
  (t) => [
    index("log_run").on(t.runId, t.position),
    index("log_created").on(t.createdAt),
  ],
);
export const codes = sqliteTable("access_codes", {
  id: id(),
  type: text({ enum: ["invite", "activation"] }).notNull(),
  digest: text().notNull().unique(),
  code: text().notNull(),
  planDays: integer("plan_days"),
  status: text({ enum: ["unused", "used", "revoked"] })
    .notNull()
    .default("unused"),
  usedBy: text("used_by").references(() => users.id),
  createdAt: created(),
  expiresAt: text("expires_at"),
});
export const feedback = sqliteTable(
  "feedbacks",
  {
    id: id(),
    userId: owner(),
    category: text({ enum: ["bug", "feature", "account", "other"] }).notNull(),
    title: text().notNull(),
    content: text().notNull(),
    status: text({ enum: ["open", "in_progress", "resolved"] })
      .notNull()
      .default("open"),
    adminReply: text("admin_reply"),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [index("ticket_owner").on(t.userId, t.updatedAt)],
);
export const maintenance = sqliteTable("maintenance", {
  id: id(),
  enabled: integer({ mode: "boolean" }).notNull(),
  title: text().notNull(),
  message: text().notNull(),
  estimatedEndAt: text("estimated_end_at"),
  updatedAt: updated(),
});
export const systemSchedules = sqliteTable("system_schedules", {
  moduleKey: text("module_key").primaryKey().$type<GameModuleKey>(),
  enabled: integer({ mode: "boolean" }).notNull(),
  cronExpression: text("cron_expression").notNull(),
  updatedAt: updated(),
});
export const systemTaskSchedules = sqliteTable("system_task_schedules", {
  taskKey: text("task_key").primaryKey(),
  enabled: integer({ mode: "boolean" }).notNull(),
  cronExpression: text("cron_expression").notNull(),
  updatedAt: updated(),
});
export const systemAccessSettings = sqliteTable("system_access_settings", {
  id: id(),
  inviteCodeRequired: integer("invite_code_required", { mode: "boolean" })
    .notNull()
    .default(true),
  activationRequired: integer("activation_required", { mode: "boolean" })
    .notNull()
    .default(true),
  updatedAt: updated(),
});
