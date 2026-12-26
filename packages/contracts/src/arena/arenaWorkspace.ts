import { z } from "zod";
import { TeamIdSchema } from "../game.js";

/**
 * 竞技场流派预置清单（前后端唯一数据源）
 * 参考旧版 `arenaLineupPresets.js`，用于跳过过滤、手动分类与榜单展示。
 */
export const ARENA_LINEUP_PRESET_VALUES = [
  "吕赵",
  "吕布华佗",
  "吕布",
  "赵云",
  "典韦",
  "姜维",
  "三蜀",
  "关羽",
  "吴",
  "毒",
  "俱乐部",
  "未知",
] as const;

export const ARENA_DEFAULT_SKIP_LINEUPS = ["吕赵", "关羽"] as const;

export const ARENA_FIGHT_COUNT_PRESETS = [1, 3, 5, 10, 20] as const;

const gameId = z.string().regex(/^[1-9]\d{0,31}$/);
const safeName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}]+$/u);
const lineupLabel = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\p{Cc}]+$/u);
const powerText = z.string().regex(/^\d{1,40}$/);
// Only public, credential-free HTTPS domains. Never expose signed URLs.
export const ArenaAvatarUrlSchema = z
  .url({ protocol: /^https$/, hostname: z.regexes.domain })
  .max(1024)
  .refine((value) => {
    const url = URL.parse(value);
    return (
      !!url &&
      !url.username &&
      !url.password &&
      !url.port &&
      !/[?#@\\\s\p{Cc}]/u.test(value) &&
      !/\.(?:localhost|local|internal|lan|home|corp|intranet|home\.arpa)$/i.test(
        url.hostname,
      )
    );
  });
const nonnegative = z.int().nonnegative();
const positive = z.int().positive();
const heroId = z.int().min(101).max(599);

const distinct = <T>(items: readonly T[]) =>
  new Set(items).size === items.length;

const manualKey = z
  .string()
  .trim()
  .max(105)
  .refine(
    (key) =>
      gameId.safeParse(key).success ||
      (key.startsWith("name:") &&
        key.slice(5).trim() === key.slice(5) &&
        safeName.safeParse(key.slice(5)).success),
  );

export const ArenaAvoidSchema = z
  .strictObject({
    roleIds: z.array(positive).min(1).max(100).refine(distinct).optional(),
    heroIds: z.array(heroId).min(1).max(50).refine(distinct).optional(),
    lineupTypes: z
      .array(lineupLabel)
      .min(1)
      .max(32)
      .refine(distinct)
      .optional(),
  })
  .refine((v) => v.roleIds || v.heroIds || v.lineupTypes);
export type ArenaAvoid = z.infer<typeof ArenaAvoidSchema>;

/**
 * 手动对手流派分类条目
 * key 规范：角色 ID（纯数字字符串）或 `name:<昵称>`
 */
export const ArenaManualLineupEntrySchema = z
  .strictObject({
    key: manualKey,
    roleId: gameId.nullable(),
    name: safeName.nullable(),
    lineupType: lineupLabel,
    updatedAt: z.iso.datetime(),
  })
  .refine(
    (entry) =>
      (entry.roleId !== null && entry.key === entry.roleId) ||
      (entry.name !== null && entry.key === `name:${entry.name}`),
    "Manual lineup key must match roleId or name:<name>",
  );
export type ArenaManualLineupEntry = z.infer<
  typeof ArenaManualLineupEntrySchema
>;

/**
 * 角色级竞技场偏好配置（GET/PUT /api/v1/game/roles/:roleId/arena/preferences）
 */
export const ArenaPreferencesPayloadSchema = z.strictObject({
  formationId: TeamIdSchema.nullable(),
  fightCount: z.int().min(1).max(100),
  preferredWinRate: z.int().min(0).max(100).nullable(),
  skipLineups: z.array(lineupLabel).max(32).refine(distinct),
  avoidRoleIds: z.array(positive).max(100).refine(distinct),
  avoidHeroIds: z.array(heroId).max(50).refine(distinct),
  manualLineups: z
    .array(ArenaManualLineupEntrySchema)
    .max(200)
    .refine((items) => distinct(items.map((item) => item.key))),
});
export type ArenaPreferencesPayload = z.infer<
  typeof ArenaPreferencesPayloadSchema
>;

export const ArenaPreferencesSchema = ArenaPreferencesPayloadSchema.extend({
  roleId: z.uuid(),
  updatedAt: z.iso.datetime().nullable(),
});
export type ArenaPreferences = z.infer<typeof ArenaPreferencesSchema>;

export const UpdateArenaPreferencesRequestSchema =
  ArenaPreferencesPayloadSchema.extend({
    expectedUpdatedAt: z.iso.datetime().nullable(),
  });
export type UpdateArenaPreferencesRequest = z.infer<
  typeof UpdateArenaPreferencesRequestSchema
>;

/**
 * 竞技场榜单条目（Top 20+）
 */
export const ArenaRankItemSchema = z.strictObject({
  rank: positive.nullable(),
  roleId: gameId,
  name: safeName.nullable(),
  serverId: gameId.nullable(),
  score: nonnegative.nullable(),
  power: powerText.nullable(),
  avatarUrl: ArenaAvatarUrlSchema.nullable(),
  lineupType: lineupLabel.nullable(),
  heroIds: z.array(heroId).max(5).refine(distinct).optional(),
  isSelf: z.boolean(),
});
export type ArenaRankItem = z.infer<typeof ArenaRankItemSchema>;

/**
 * 竞技场候选目标池条目（基于 arena_getareatarget）
 */
export const ArenaTargetCandidateSchema = z.strictObject({
  roleId: gameId,
  name: safeName.nullable(),
  rank: positive.nullable(),
  score: nonnegative.nullable(),
  power: powerText.nullable(),
  avatarUrl: ArenaAvatarUrlSchema.nullable(),
  lineupType: lineupLabel.nullable(),
  heroIds: z.array(heroId).max(5).refine(distinct).optional(),
});
export type ArenaTargetCandidate = z.infer<typeof ArenaTargetCandidateSchema>;

/**
 * 竞技场概览刷新请求与响应（POST /api/v1/game/roles/:roleId/arena/overview）
 */
export const ArenaWorkspaceQuerySchema = z.strictObject({});
export const ArenaOverviewRequestSchema = z.strictObject({
  knownRecordsDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  enrichTopLineups: z.boolean().optional(),
  includeCandidates: z.boolean().optional(),
  syncRecords: z.boolean().optional(),
});
export type ArenaOverviewRequest = z.infer<typeof ArenaOverviewRequestSchema>;

export const ArenaSelfSummarySchema = z.strictObject({
  gameRoleId: gameId.nullable(),
  rank: positive.nullable(),
  score: nonnegative.nullable(),
  todayScoreDelta: z.int().nullable(),
  tickets: nonnegative.nullable(),
  activeTeamId: TeamIdSchema.nullable(),
});
export type ArenaSelfSummary = z.infer<typeof ArenaSelfSummarySchema>;

export const ArenaOverviewSchema = z
  .strictObject({
    roleId: z.uuid(),
    checkedAt: z.iso.datetime(),
    activityOpen: z.boolean(),
    openWindow: z.literal("06:00-22:00"),
    rankSource: z.enum(["area_rank", "peak_fallback"]),
    self: ArenaSelfSummarySchema,
    rankList: z.array(ArenaRankItemSchema).max(200),
    candidates: z
      .array(ArenaTargetCandidateSchema)
      .max(50)
      .refine((rows) => distinct(rows.map((item) => item.roleId))),
    recordsSyncedCount: nonnegative.nullable(),
    recordsUnchanged: z.literal(true).optional(),
  })
  .refine(
    (value) => distinct(value.rankList.map((item) => item.roleId)),
    "Duplicate roleId in arena rankList",
  );
export type ArenaOverview = z.infer<typeof ArenaOverviewSchema>;

/**
 * 竞技场结构化对战记录（GET /arena/records & POST /arena/records/sync）
 */
export const ArenaRecordItemSchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
  roleId: z.uuid(),
  foughtAt: z.iso.datetime(),
  direction: z.enum(["attack", "defense", "unknown"]),
  opponentRoleId: gameId.nullable(),
  opponentName: safeName.nullable(),
  opponentAvatarUrl: ArenaAvatarUrlSchema.nullable(),
  detectedLineupType: lineupLabel.nullable(),
  isWin: z.boolean().nullable(),
  scoreDelta: z.int().nullable(),
  source: z.enum(["game", "auto", "manual"]),
});
export type ArenaRecordItem = z.infer<typeof ArenaRecordItemSchema>;

export const ArenaRecordsResponseSchema = z
  .strictObject({
    roleId: z.uuid(),
    updatedAt: z.iso.datetime().nullable(),
    retentionDays: z.int().min(1).max(365),
    items: z
      .array(ArenaRecordItemSchema)
      .max(500)
      .refine((items) => distinct(items.map((item) => item.id))),
  })
  .refine((history) =>
    history.items.every((item) => item.roleId === history.roleId),
  );
export type ArenaRecordsResponse = z.infer<typeof ArenaRecordsResponseSchema>;

export const ArenaRecordsSyncRequestSchema = z.strictObject({});
export type ArenaRecordsSyncRequest = z.infer<
  typeof ArenaRecordsSyncRequestSchema
>;

export const ArenaRecordsSyncResponseSchema =
  ArenaRecordsResponseSchema.safeExtend({
    syncedCount: nonnegative,
  });
export type ArenaRecordsSyncResponse = z.infer<
  typeof ArenaRecordsSyncResponseSchema
>;

/**
 * 竞技场批次的显式策略快照。未提交的选项不会从角色偏好中静默补入。
 */
export const ArenaSmartBattleOptionsSchema = z.strictObject({
  teamId: TeamIdSchema.optional(),
  restoreTeamAfter: z.boolean().optional(),
  preferredWinRate: z.int().min(0).max(100).nullable().optional(),
  refreshOnAllSkipped: z.boolean().optional(),
  manualLineups: z
    .array(
      z.strictObject({
        key: manualKey,
        lineupType: lineupLabel,
      }),
    )
    .max(200)
    .refine((items) => distinct(items.map((item) => item.key)))
    .optional(),
});
export type ArenaSmartBattleOptions = z.infer<
  typeof ArenaSmartBattleOptionsSchema
>;

export const ArenaActionSchema = z.strictObject({
  actionId: z.literal("arena"),
  count: ArenaPreferencesPayloadSchema.shape.fightCount,
  avoid: ArenaAvoidSchema.optional(),
});
export const ArenaBatchActionSchema = ArenaActionSchema.extend(
  ArenaSmartBattleOptionsSchema.shape,
);
export type ArenaBatchAction = z.infer<typeof ArenaBatchActionSchema>;
