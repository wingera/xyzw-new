import {
  index,
  uniqueIndex,
  integer,
  sqliteTable,
  text,
  primaryKey,
} from "drizzle-orm/sqlite-core";
import type {
  AutomationGrant,
  AutomationOptions,
  CampStrategy,
  PushLineups,
  CloudLineup,
  Report,
  ResourceKey,
  ResourceSources,
  CommandReceipt,
  ResourceBatch,
  SnowBatch,
  SnowObserved,
  GameOperationReceipt,
  LineupApplicationReceipt,
  DuelSeries,
  FullLineupReceipt,
  H5GamePreferences,
} from "@xyzw/contracts";
import { users } from "./auth.js";
import { roles } from "./roles.js";
const owner = () =>
  text("role_id")
    .notNull()
    .references(() => roles.id, { onDelete: "cascade" });
const amounts = () =>
  text({ mode: "json" }).$type<Record<ResourceKey, number | null>>().notNull();
export const dailyActions = sqliteTable(
  "daily_actions",
  {
    roleId: owner(),
    key: text().notNull(),
    day: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.key] })],
);
export const samples = sqliteTable("resource_samples", {
  roleId: owner().primaryKey(),
  day: text().notNull(),
  sampledAt: text("sampled_at"),
  baseline: amounts(),
  latest: amounts(),
  sampleId: text("sample_id"),
  sources: text({ mode: "json" }).$type<ResourceSources>(),
  unavailable: text({ mode: "json" }).$type<ResourceKey[]>(),
});
export const changes = sqliteTable(
  "resource_logs",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    roleId: owner(),
    sampleId: text("sample_id"),
    key: text().$type<ResourceKey>().notNull(),
    value: integer().notNull(),
    delta: integer().notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("resource_role_time").on(t.roleId, t.id)],
);
export const lineups = sqliteTable(
  "lineups",
  {
    roleId: owner(),
    id: text().primaryKey(),
    preset: text({ mode: "json" }).$type<CloudLineup>().notNull(),
  },
  (t) => [index("lineup_role").on(t.roleId)],
);
export const lineupApplications = sqliteTable(
  "lineup_applications",
  {
    roleId: owner(),
    requestId: text("request_id").notNull(),
    inputSignature: text("input_signature").notNull(),
    pending: integer({ mode: "boolean" }).notNull(),
    receipt: text({ mode: "json" }).$type<LineupApplicationReceipt>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.requestId] }),
    index("lineup_application_pending").on(t.pending),
  ],
);
export const duelSeries = sqliteTable("duel_series", {
  id: integer().primaryKey({ autoIncrement: true }),
  roleId: owner(),
  requestId: text("request_id").notNull(),
  active: integer({ mode: "boolean" }).notNull(),
  snapshot: text({ mode: "json" }).$type<DuelSeries>().notNull(),
}, t => [
  uniqueIndex("duel_series_request").on(t.roleId, t.requestId),
  index("duel_series_role").on(t.roleId, t.id),
]);
export const lineupRestores = sqliteTable("lineup_restores", {
  roleId: owner(),
  requestId: text("request_id").notNull(),
  signature: text().notNull(),
  active: integer({ mode: "boolean" }).notNull(),
  receipt: text({ mode: "json" }).$type<FullLineupReceipt>().notNull(),
}, t => [primaryKey({ columns: [t.roleId, t.requestId] })]);
export const reports = sqliteTable(
  "battle_reports",
  {
    roleId: owner(),
    id: text().primaryKey(),
    report: text({ mode: "json" }).$type<Report>().notNull(),
    mode: text().$type<Report["mode"]>(),
    foughtAt: text("fought_at").notNull(),
  },
  (t) => [index("battle_role_time").on(t.roleId, t.foughtAt)],
);
export const presets = sqliteTable("h5_presets", {
  roleId: owner().primaryKey(),
  enabled: text({ mode: "json" }).$type<string[]>().notNull(),
});
export const h5GamePreferences = sqliteTable(
  "h5_game_preferences",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    serverId: integer("server_id").notNull(),
    gameRoleId: text("game_role_id").notNull(),
    settings: text({ mode: "json" }).$type<H5GamePreferences>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.serverId, t.gameRoleId] })],
);
export const bindings = sqliteTable("game_bindings", {
  roleId: owner().primaryKey(),
  encrypted: text().notNull(),
});
export const scannedRoles = sqliteTable("scanned_roles", {
  roleId: owner().primaryKey(),
  gameRoleId: text("game_role_id").notNull(),
  serverId: integer("server_id").notNull(),
  accountDigest: text("account_digest"),
});

export const dailySnapshots = sqliteTable(
  "daily_snapshots",
  {
    roleId: owner(),
    day: text().notNull(),
    verification: text({ mode: "json" }).$type<{
      version: string;
      rewards: Record<string, number>;
    }>(),
    progress: text({ mode: "json" }).$type<Record<string, number>>().notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.day] })],
);
export const dailyOutcomes = sqliteTable(
  "daily_outcomes",
  {
    roleId: owner(),
    day: text().notNull(),
    key: text().notNull(),
    status: text({ enum: ["skipped", "failed", "pending"] }).notNull(),
    detail: text().notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.day, t.key] })],
);

export const campStrategies = sqliteTable("camp_strategies", {
  roleId: owner().primaryKey(),
  strategy: text({ mode: "json" }).$type<CampStrategy>().notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const pushLineups = sqliteTable("push_lineups", {
  roleId: owner().primaryKey(),
  lineups: text({ mode: "json" }).$type<PushLineups>().notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const operations = sqliteTable(
  "operation_logs",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    roleId: owner(),
    batchId: text("batch_id").notNull(),
    runId: text("run_id"),
    sequence: integer().notNull(),
    source: text({ enum: ["action", "manual", "schedule"] }).notNull(),
    action: text().notNull(),
    createdAt: text("created_at").notNull(),
    receipt: text({ mode: "json" }).$type<CommandReceipt>().notNull(),
  },
  (t) => [
    index("operation_role_id").on(t.roleId, t.id),
    index("operation_role_batch").on(t.roleId, t.batchId, t.id),
    index("operation_role_time").on(t.roleId, t.createdAt),
  ],
);

export const resourceBatches = sqliteTable(
  "resource_batches",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    roleId: owner(),
    batchId: text("batch_id").notNull().unique(),
    requestId: text("request_id").notNull(),
    active: integer({ mode: "boolean" }).notNull(),
    snapshot: text({ mode: "json" }).$type<ResourceBatch>().notNull(),
  },
  (t) => [
    uniqueIndex("resource_batch_request").on(t.roleId, t.requestId),
    index("resource_batch_latest").on(t.roleId, t.id),
    index("resource_batch_active").on(t.active),
  ],
);

export const snowInventory = sqliteTable("snow_inventory", {
  roleId: owner(),
  activityId: integer("activity_id").notNull(),
  items: text({ mode: "json" }).$type<Record<string, SnowObserved>>().notNull(),
  sampledAt: text("sampled_at").notNull(),
}, t => [primaryKey({ columns: [t.roleId,t.activityId] })]);

export const snowBatches = sqliteTable("snow_batches", {
  id: integer().primaryKey({ autoIncrement: true }),
  roleId: owner(),
  requestId: text("request_id").notNull(),
  active: integer({ mode: "boolean" }).notNull(),
  lastSentAt: text("last_sent_at"),
  snapshot: text({ mode: "json" }).$type<SnowBatch>().notNull(),
}, (t) => [
  uniqueIndex("snow_request").on(t.roleId, t.requestId),
  index("snow_latest").on(t.roleId, t.id),
  index("snow_pace").on(t.roleId, t.lastSentAt),
]);

export const automationApprovals = sqliteTable("automation_approvals", {
  roleId: owner().primaryKey(),
  scope: text().notNull(),
  settingsUpdatedAt: text("settings_updated_at").notNull(),
  grants: text({ mode: "json" }).$type<AutomationGrant[]>().notNull(),
  options: text({ mode: "json" })
    .$type<AutomationOptions>()
    .notNull()
    .default({}),
  updatedAt: text("updated_at").notNull(),
});

export const gameOperations = sqliteTable(
  "game_operations",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    roleId: owner(),
    requestId: text("request_id").notNull().unique(),
    pending: integer({ mode: "boolean" }).notNull(),
    binding: text().notNull(),
    scope: text().notNull(),
    receipt: text({ mode: "json" }).$type<GameOperationReceipt>().notNull(),
  },
  (t) => [
    index("game_operation_role").on(t.roleId, t.id),
    index("game_operation_pending").on(t.pending),
  ],
);
