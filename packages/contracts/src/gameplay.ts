import { z } from "zod";
import { ArenaActionSchema, ArenaBatchActionSchema } from "./arena/arenaWorkspace.js";
import { TeamIdSchema } from "./game.js";
import { OpponentHeroSchema, SparringSideSummarySchema, TowerProgressSchema } from "./rankings.js";
import { AllianceHintSchema, SaltScorePartsSchema } from "./war.js";
import { TaskLogEntrySchema, TaskRunSummarySchema } from "./workbench.js";

const target = z.int().positive();
const count = z.int().min(1).max(100);
const heroId = z.int().min(101).max(599);
export const MONTHLY_TARGETS = { fish: 320, arena: 240 } as const;
export const MONTHLY_DAILY_FREE = 3;
const freeToday = z.int().min(0).max(MONTHLY_DAILY_FREE).nullable();
export const MonthlyFreeSchema = z.strictObject({ fish: freeToday, arena: freeToday });
export const MonthlyFillActionSchema = z.strictObject({
  actionId: z.literal("monthly.fill"),
  fish: z.int().min(0).max(MONTHLY_TARGETS.fish),
  arena: z.int().min(0).max(MONTHLY_TARGETS.arena),
  monthEnd: MonthlyFreeSchema.extend({ date: z.iso.date() }).optional(),
  teamId: TeamIdSchema.optional(),
});
const otherResourceActions = [
  MonthlyFillActionSchema,
  z.strictObject({
    actionId: z.literal("chest"),
    itemId: z.int().min(2001).max(2005),
    count,
  }),
  z.strictObject({
    actionId: z.literal("fish"),
    type: z.literal([1, 2]),
    count,
  }),
  z.strictObject({ actionId: z.literal("recruit"), count }),
] as const;
export const ResourceActionSchema = z.discriminatedUnion("actionId", [
  ...otherResourceActions,
  ArenaBatchActionSchema,
]);
export type ResourceAction = z.infer<typeof ResourceActionSchema>;
export const RoleActionSchema = z.discriminatedUnion("actionId", [
  z.strictObject({
    actionId: z.enum([
      "level",
      "push.start",
      "push.stop",
      "push.logs",
      "monthly",
      "friends",
      "rank",
      "club",
      "tower",
      "camp",
      "arena.records",
      "salt.live",
      "salt.map",
      "rank.greatRoute",
      "hangup.status",
      "hangup.extend",
      "hangup.claim",
      "consumption",
      "chest.points",
      "chest.claim",
      "recruit.week",
      "jar.status",
      "jar.reset",
      "tower.challenge",
      "boss.challenge",
      "apex",
    ]),
  }),
  z.strictObject({
    actionId: z.enum(["salt", "peach"]),
    includeAnnouncements: z.boolean().optional(),
    date: z.iso.date().optional(),
  }),
  z.strictObject({ actionId: z.enum(["opponent", "duel"]), targetId: target }),
  ...otherResourceActions,
  ArenaActionSchema,
  z.strictObject({ actionId: z.literal("dream.challenge"), heroId }),
  z.strictObject({
    actionId: z.literal("recruit.claim"),
    activityId: target,
    selectRewardsMap: z
      .record(z.string().regex(/^(?:0|[1-9]\d?)$/), z.int().positive().max(100))
      .refine((values) => Object.keys(values).length > 0),
  }),
]);
export type RoleAction = z.infer<typeof RoleActionSchema>;
export const MonthlySchema = z.object({
  fish: z.int().nonnegative(),
  arena: z.int().nonnegative(),
});
export const MonthlyPeriodSchema = z.strictObject({
  date: z.iso.date(),
  day: z.int().min(1).max(31),
  days: z.int().min(28).max(31),
  arenaOpen: z.boolean(),
});
export const MonthlyStopSchema = z.enum([
  "arena_closed",
  "period_changed",
  "progress_mismatch",
  "insufficient_balance",
  "balance_mismatch",
]);
export const PushStatusSchema = z.strictObject({
  running: z.boolean(),
  level: z.int().nonnegative().nullable(),
  run: TaskRunSummarySchema.nullable(),
  logs: z.array(TaskLogEntrySchema).max(100),
});
export const CAMP_DAILY_LIMIT = 10;
export const CAMP_ROUND_LIMIT = 3;
const campCount = z.int().min(0).max(CAMP_DAILY_LIMIT);
export const CampPreviewRequestSchema = z.strictObject({
  reserveCount: campCount.optional(),
});
export type CampPreviewRequest = z.infer<typeof CampPreviewRequestSchema>;
export const CampPreviewSchema = z.strictObject({
  roleId: z.uuid(),
  date: z.iso.date(),
  checkedAt: z.iso.datetime(),
  windowSource: z.literal("estimated"),
  status: z.enum([
    "ready",
    "outside_window",
    "stale",
    "incomplete",
    "exhausted",
    "reserved",
    "no_target",
  ]),
  reserveCount: campCount,
  used: z.int().nonnegative().nullable(),
  remaining: campCount.nullable(),
  plannedCount: z.int().min(0).max(CAMP_ROUND_LIMIT),
  targets: z
    .array(
      z.strictObject({
        nodeId: z.int().nonnegative(),
        targetId: z.int().positive(),
        reason: z.enum([
          "candidate",
          "defeated",
          "duplicate",
          "limit",
          "reserved",
          "exhausted",
        ]),
      }),
    )
    .max(100),
});
export type CampPreview = z.infer<typeof CampPreviewSchema>;
const nonnegative = z.int().nonnegative();
const clubId = z.string().regex(/^[1-9]\d{0,31}$/);
export const SaltMapSchema = z.strictObject({
  buildings: z
    .array(
      z.strictObject({
        id: z.string().regex(/^-?\d{1,4}_-?\d{1,4}$/),
        type: nonnegative,
        clubId: clubId.nullable(),
        point: nonnegative,
        hp: nonnegative.optional(),
        maxHp: nonnegative.optional(),
      }),
    )
    .max(5000),
  clubs: z
    .array(
      z.strictObject({
        id: clubId,
        name: z.string().trim().min(1).max(100),
        kills: nonnegative,
        participants: nonnegative,
        scoreParts: SaltScorePartsSchema.optional(),
        alliance: AllianceHintSchema.optional(),
        online: nonnegative,
        revives: nonnegative,
        score: nonnegative,
      }),
    )
    .max(500),
});
export const ActionResponseSchema = z.strictObject({
  batchId: z.uuid().optional(),
  saltMap: SaltMapSchema.nullable().optional(),
  hangup: z
    .strictObject({
      lastTime: nonnegative,
      hangUpTime: nonnegative,
      elapsed: nonnegative,
      remaining: nonnegative,
    })
    .optional(),
  jar: z
    .strictObject({ helperStopTime: nonnegative, remaining: nonnegative })
    .optional(),
  consumption: z
    .array(
      z.strictObject({
        activityId: z.string().regex(/^\d{1,16}$/),
        recruit: nonnegative.nullable(),
        chest: nonnegative.nullable(),
        catch: nonnegative.nullable(),
        jar: nonnegative.nullable(),
        gold: nonnegative,
      }),
    )
    .max(100)
    .optional(),
  boxPoint: nonnegative.optional(),
  recruitWeek: z
    .strictObject({
      activityId: target,
      rounds: nonnegative,
      num: nonnegative,
      maxRounds: target,
      maxNum: target,
      completedRounds: nonnegative,
      unclaimedRounds: nonnegative,
    })
    .nullable()
    .optional(),
  isWin: z.boolean().optional(),
  arenaStopped: z.literal("no_eligible_target").optional(),
  greatRoute: z
    .strictObject({
      date: z.string().regex(/^\d{6}$/),
      warType: z.int().min(18).max(25),
      items: z
        .array(
          z.strictObject({
            id: z.string().regex(/^[1-9]\d{0,31}$/),
            name: z.string().trim().min(1).max(100),
            rank: z.int().positive(),
            score: nonnegative,
            serverId: z.string().max(32).optional(),
          }),
        )
        .max(1000),
    })
    .optional(),
  standings: z
    .array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        score: nonnegative,
        clubId: clubId.optional(),
        level: nonnegative.optional(),
        serverId: z.string().max(32).optional(),
      }),
    )
    .max(500)
    .optional(),
  apex: z
    .object({
      rounds: z
        .array(
          z.object({
            scheduleId: z.int().nonnegative(),
            picks: z.int().nonnegative(),
          }),
        )
        .max(128),
    })
    .optional(),
  actionId: z.string(),
  executedAt: z.iso.datetime(),
  level: z.int().nonnegative().optional(),
  tower: TowerProgressSchema.extend({
    energy: z.int().nonnegative().nullable().optional(),
    dailyTasks: z.array(z.object({ taskId: z.union([z.literal(1), z.literal(2), z.literal(3)]), progress: z.int().nonnegative(), target: z.int().positive(), claimed: z.boolean() })).max(3).optional(),
    mergeCost: z.object({ total: z.int().nonnegative(), claimed: z.int().nonnegative(), nextTarget: z.int().positive().nullable() }).optional(),
    privilegeLevel: z.int().nonnegative().nullable().optional(),
  }).optional(),
  heroes: z.array(OpponentHeroSchema).max(5).optional(),
  selfHeroes: z.array(OpponentHeroSchema).max(5).refine(rows =>
    new Set(rows.map(h => h.slot)).size === rows.length &&
    new Set(rows.map(h => h.heroId)).size === rows.length).optional(),
  opponentTarget: z
    .strictObject({
      roleId: z.uuid(),
      targetId: z.int().positive(),
      verified: z.boolean(),
    })
    .optional(),
  opponentProfile: SparringSideSummarySchema.optional(),
  selfProfile: SparringSideSummarySchema.optional(),
  running: z.boolean().optional(),
  runId: z.uuid().optional(),
  logs: z.array(z.string()).max(100).optional(),
  progress: MonthlySchema.optional(),
  completed: MonthlySchema.optional(),
  period: MonthlyPeriodSchema.optional(),
  monthlyFree: MonthlyFreeSchema.optional(),
  stoppedReason: MonthlyStopSchema.optional(),
  items: z
    .array(
      z.object({
        id: z.int().nonnegative(),
        name: z.string().max(100),
        power: z.string().max(40).optional(),
        server: z.string().max(64).optional(),
        avatarUrl: z.string().max(1024).optional(),
        rank: z.int().nonnegative().optional(),
        score: z.int().optional(),
      }),
    )
    .max(500)
    .optional(),
  count: z.int().nonnegative().optional(),
  reportId: z.uuid().optional(),
});
