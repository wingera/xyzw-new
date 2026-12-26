import { z } from "zod";
import { RoleSettingsMetaSchema, UpdateTaskScheduleRequestSchema } from "./workbench.js";

// Stable wire keys shared with the role settings editor.
export const RoleSettingValuesSchema = z.strictObject({
  "login.noKickSaturdaySalt": z.boolean().default(false),
  "login.noKickSundayPeach": z.boolean().default(false),
  "login.noKickSundayMonthly": z.boolean().default(false),
  "login.noKickArenaWindow": z.boolean().default(false),
  "login.kickReconnectDelay": z
    .enum(["1", "3", "5", "10", "15", "20", "30", "60"])
    .default("5"),
  "lineup.defaultFormation": z
    .enum(["none", "1", "2", "3", "4", "5", "6"])
    .default("none"),
  "club.campSignup": z.boolean().default(false),
  "club.campAutoChallenge": z.boolean().default(false),
  "club.campFormation": z.enum(["1", "2", "3", "4", "5", "6"]).default("1"),
  "club.campClaimTasks": z.boolean().default(false),
  "club.campUpgradeReputation": z.boolean().default(false),
  "club.campClaimReputationReward": z.boolean().default(false),
  "club.campBonfireDraw": z.boolean().default(false),
  "club.bossEnable": z.boolean().default(false),
  "club.bossFormation": z.enum(["1", "2", "3", "4", "5", "6"]).default("4"),
  "club.bossTimes": z.enum(["0", "1", "2", "3", "4"]).default("4"),
  "club.shop.ingot.skinCoin": z.boolean().default(false),
  "club.shop.ingot.legionCoin": z.boolean().default(false),
  "club.shop.ingot.advanceStone": z.boolean().default(false),
  "club.shop.ingot.iron": z.boolean().default(false),
  "club.shop.ingot.whiteJade": z.boolean().default(false),
  "club.shop.ingot.fourSaintsShard": z.boolean().default(false),
  "club.shop.crystal.blueJade": z.boolean().default(false),
  "club.shop.crystal.redJade": z.boolean().default(false),
  "club.shop.crystal.cookie": z.boolean().default(false),
  "club.shop.crystal.fruit": z.boolean().default(false),
  "club.shop.crystal.egg": z.boolean().default(false),
  "club.shop.goldSalt.spiritShell": z.boolean().default(false),
  "club.shop.goldSalt.pearl": z.boolean().default(false),
  "club.shop.goldSalt.whiteJade": z.boolean().default(false),
  "club.shop.goldSalt.legionCoin": z.boolean().default(false),
  "club.shop.cheer.redShard": z.boolean().default(false),
  "club.shop.cheer.whiteJade": z.boolean().default(false),
  "club.shop.cheer.legionCoin": z.boolean().default(false),
  "club.shop.cheer.advanceStone": z.boolean().default(false),
  "club.shop.cheer.iron": z.boolean().default(false),
  "club.shop.cheer.starMirror": z.boolean().default(false),
  "club.sign": z.boolean().default(false),
  "club.bigEventGift": z.boolean().default(false),
  "club.monthlyCheer": z.boolean().default(false),
  "club.saltWarSignup": z.boolean().default(false),
  "club.peachSignup": z.boolean().default(false),
  "daily.loginOnce": z.boolean().default(false),
  "daily.shareOnce": z.boolean().default(false),
  "daily.friendGold": z.boolean().default(false),
  "daily.recruitEnable": z.boolean().default(false),
  "daily.recruitTimes": z.enum(["1", "2", "3", "5", "10"]).default("2"),
  "daily.recruitBuyIfShort": z.boolean().default(false),
  "daily.claimHangup": z.boolean().default(false),
  "daily.claimHangup5": z.boolean().default(false),
  "daily.hangupDuration": z
    .enum(["3h5m", "4h5m", "6h5m", "8h5m", "12h"])
    .default("8h5m"),
  "daily.goldTouch": z.boolean().default(false),
  "daily.openBoxes3": z.boolean().default(false),
  "daily.openBoxType": z
    .enum(["wood", "bronze", "gold", "platinum", "diamond"])
    .default("diamond"),
  "daily.arena": z.boolean().default(false),
  "daily.arenaFormation": z.enum(["1", "2", "3", "4", "5", "6"]).default("1"),
  "daily.blackMarket": z.boolean().default(false),
  "daily.blackMarketFridayNoon": z.boolean().default(false),
  "daily.blackMarketFallbackBuy": z.boolean().default(false),
  "daily.blackMarketFallbackItem": z
    .enum(["bronze", "wood", "iron", "stone"])
    .default("bronze"),
  "daily.collectAnyJar": z.boolean().default(false),
  "daily.jarSaveMode": z.boolean().default(false),
  "daily.claimGongfa": z.boolean().default(false),
  "daily.gongfaRaiseCap": z.boolean().default(false),
  "daily.loginReward": z.boolean().default(false),
  "daily.dailyDeal": z.boolean().default(false),
  "daily.welfareCard": z.boolean().default(false),
  "event.bm.welcome": z.boolean().default(false),
  "event.bm.surprise": z.boolean().default(false),
  "event.bm.junior": z.boolean().default(false),
  "event.bm.mid": z.boolean().default(false),
  "event.bm.senior": z.boolean().default(false),
  "event.bm.rods": z.boolean().default(false),
  "event.bm.whiteJade": z.boolean().default(false),
  "event.bm.shell": z.boolean().default(false),
  "event.bm.supply": z.boolean().default(false),
  "event.skinEnable": z.boolean().default(false),
  "event.skinFormation": z.enum(["1", "2", "3", "4", "5", "6"]).default("1"),
  "event.skinUseItems": z.boolean().default(false),
  "event.skinKeepTimes": z
    .enum(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"])
    .default("0"),
  "event.apexEnable": z.boolean().default(false),
  "event.apexClaimTask": z.boolean().default(false),
  "event.apexClaimBet": z.boolean().default(false),
  "event.apexAutoBet": z.boolean().default(false),
  "event.apexAutoCheer": z.boolean().default(false),
  "event.apexShopEnable": z.boolean().default(false),
  "event.apexShopCookie": z.boolean().default(false),
  "event.apexShopFruit": z.boolean().default(false),
  "event.apexShopMirror": z.boolean().default(false),
  "event.reserveMatchGold": z.boolean().default(false),
  "event.tenPalacePack": z.boolean().default(false),
  "event.gachaWorkshop": z.boolean().default(false),
  "event.gachaClaimTotal": z.boolean().default(false),
  "event.colorJadeVein": z.boolean().default(false),
  "event.recruitWelfare": z.boolean().default(false),
  "living.refillJarClock": z.boolean().default(false),
  "living.normalFish": z.boolean().default(false),
  "living.fishPointExchange": z.boolean().default(false),
  "living.normalFishMonthly": z.boolean().default(false),
  "living.weeklyQuiz": z.boolean().default(false),
  "dungeon.weirdTowerEnable": z.boolean().default(false),
  "dungeon.weirdTowerClimb": z.boolean().default(false),
  "dungeon.weirdTowerFormation": z
    .enum(["1", "2", "3", "4", "5", "6"])
    .default("2"),
  "dungeon.weirdTowerBox": z.boolean().default(false),
  "dungeon.weirdTowerKey": z.boolean().default(false),
  "dungeon.weirdTowerClubReward": z.boolean().default(false),
  "dungeon.weirdTowerMergeReward": z.boolean().default(false),
  "dungeon.weirdTowerAutoMerge": z.boolean().default(false),
  "dungeon.weirdTowerPass": z.boolean().default(false),
  "dungeon.climbTower": z.boolean().default(false),
  "dungeon.climbTowerFormation": z
    .enum(["1", "2", "3", "4", "5", "6"])
    .default("1"),
  "dungeon.dailyBossTrial": z.boolean().default(false),
  "dungeon.dailyBossFridayNoon": z.boolean().default(false),
  "dungeon.dreamEnable": z.boolean().default(false),
  "dungeon.dreamAutoClear": z.boolean().default(false),
  "dungeon.dreamBuyGoldItems": z.boolean().default(false),
  "dungeon.dream.j.stone": z.boolean().default(false),
  "dungeon.dream.j.iron": z.boolean().default(false),
  "dungeon.dream.j.woodBox": z.boolean().default(false),
  "dungeon.dream.j.bronzeBox": z.boolean().default(false),
  "dungeon.dream.j.rod": z.boolean().default(false),
  "dungeon.dream.m.nightmare": z.boolean().default(false),
  "dungeon.dream.m.stone": z.boolean().default(false),
  "dungeon.dream.m.iron": z.boolean().default(false),
  "dungeon.dream.m.goldBox": z.boolean().default(false),
  "dungeon.dream.m.goldRod": z.boolean().default(false),
  "dungeon.dream.m.recruit": z.boolean().default(false),
  "dungeon.dream.s.nightmare": z.boolean().default(false),
  "dungeon.dream.s.platBox": z.boolean().default(false),
  "dungeon.dream.s.goldRod": z.boolean().default(false),
  "dungeon.dream.s.recruit": z.boolean().default(false),
  "dungeon.dream.s.redShard": z.boolean().default(false),
  "dungeon.lampEnable": z.boolean().default(false),
  "dungeon.lampAuto": z.boolean().default(false),
  "dungeon.lampFaction": z.enum(["wei", "shu", "wu", "qun"]).default("wei"),
  "dungeon.lampSlot": z.enum(["1", "2", "3", "4"]).default("1"),
  "dungeon.deepSeaAuto": z.boolean().default(false),
  "dungeon.deepSeaSlot": z.enum(["1", "2", "3", "4"]).default("1"),
  "dungeon.lampSweepFree": z.boolean().default(false),
  "dungeon.lampSweepPaid": z.boolean().default(false),
  "dungeon.lampClaimCarpet": z.boolean().default(false),
  "dungeon.deepSeaSweep": z.boolean().default(false),
  "treasure.claimWelfare": z.boolean().default(false),
  "treasure.buyPack1": z.boolean().default(false),
  "treasure.buyPack6": z.boolean().default(false),
  "treasure.buyPack18": z.boolean().default(false),
  "other.claimMail": z.boolean().default(false),
  "other.deleteMail": z.boolean().default(false),
  "other.sevenDaySign": z.boolean().default(false),
  "other.claimAchievements": z.boolean().default(false),
  "other.heroStarUp": z.boolean().default(false),
  "other.claimCodex": z.boolean().default(false),
  "other.claimHangupMilestone": z.boolean().default(false),
  "other.upgradeHangupReward": z.boolean().default(false),
  "other.unlockSkinAdventure": z.boolean().default(false),
});
export type RoleSettingValues = z.output<typeof RoleSettingValuesSchema>;
const fields = RoleSettingValuesSchema.shape;
// Zod 4 applies defaults even to optional properties. A patch must preserve omitted keys.
const changeFields = Object.fromEntries(
  Object.entries(fields).map(([key, field]) => [key, field.removeDefault()]),
) as {
  [K in keyof typeof fields]: ReturnType<(typeof fields)[K]["removeDefault"]>;
};
const changes = z
  .strictObject(changeFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0);
export const TASK_TEMPLATE_LIMIT = 50;
const schedule = UpdateTaskScheduleRequestSchema.omit({ enabled: true })
  .strict()
  .extend({
    enabledModules: UpdateTaskScheduleRequestSchema.shape.enabledModules
      .max(7)
      .refine((modules) => new Set(modules).size === modules.length),
  });
export const CreateTaskTemplateSchema = z.strictObject({
  name: z.string().trim().min(1).max(48),
  values: changes,
  schedule: schedule.optional(),
});
export const TaskTemplateParamsSchema = z.strictObject({ id: z.uuid() });
export const RoleTaskTemplateSchema = CreateTaskTemplateSchema.extend({
  ...TaskTemplateParamsSchema.shape,
  updatedAt: z.iso.datetime(),
});
export const UpdateTaskTemplateSchema = CreateTaskTemplateSchema.partial()
  .extend({
    schedule: schedule.nullish(),
    expectedUpdatedAt: z.iso.datetime().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.values !== undefined ||
      v.schedule !== undefined,
  );
export const TaskTemplateListSchema = z.strictObject({
  items: z.array(RoleTaskTemplateSchema).max(TASK_TEMPLATE_LIMIT),
});
export const TaskTemplateDeleteSchema = z.strictObject({
  deleted: z.literal(true),
});
export type RoleTaskTemplate = z.infer<typeof RoleTaskTemplateSchema>;
export type CreateTaskTemplate = z.infer<typeof CreateTaskTemplateSchema>;
export type UpdateTaskTemplate = z.infer<typeof UpdateTaskTemplateSchema>;

export const RoleSettingsSchema = RoleSettingsMetaSchema.extend({
  values: RoleSettingValuesSchema,
});
export type RoleSettings = z.infer<typeof RoleSettingsSchema>;
const patch = {
  values: changes.optional(),
  pausedUntil: z.iso.datetime({ offset: true }).nullable().optional(),
  groupLabel: RoleSettingsSchema.shape.groupLabel.optional(),
};
export const UpdateRoleSettingsRequestSchema = z
  .strictObject({ ...patch, expectedUpdatedAt: z.iso.datetime() })
  .refine(
    (v) =>
      v.values !== undefined ||
      v.pausedUntil !== undefined ||
      v.groupLabel !== undefined,
  );
export type UpdateRoleSettingsRequest = z.infer<
  typeof UpdateRoleSettingsRequestSchema
>;
export const BatchRoleSettingsRequestSchema = z
  .strictObject({
    roleIds: z
      .array(z.uuid())
      .min(1)
      .max(100)
      .refine((ids) => new Set(ids).size === ids.length),
    ...patch,
    expectedUpdatedAt: z.record(z.uuid(), z.iso.datetime()),
  })
  .refine(
    (v) =>
      v.values !== undefined ||
      v.pausedUntil !== undefined ||
      v.groupLabel !== undefined,
  )
  .refine(
    ({ roleIds, expectedUpdatedAt: versions }) =>
      Object.keys(versions).length === roleIds.length &&
      roleIds.every((id) => Object.hasOwn(versions, id)),
  );
export const SettingsConflictSchema = z.strictObject({
  roleId: z.uuid(),
  latest: RoleSettingsSchema,
  conflictKeys: z.array(z.string()),
});
export const SettingsPreviewRequestSchema = z.strictObject({
  roleIds: BatchRoleSettingsRequestSchema.shape.roleIds,
  patch: changes,
});
export const SettingsPreviewSchema = z.strictObject({
  totalRoles: z.int().positive(),
  affectedRoles: z.int().nonnegative(),
  versions: z.record(z.uuid(), z.iso.datetime()),
  keyDiffs: z.record(
    z.string(),
    z.strictObject({
      sameCount: z.int().nonnegative(),
      changedCount: z.int().nonnegative(),
      currentValues: z.array(z.union([z.string(), z.boolean(), z.number()])),
    }),
  ),
});
export const BatchRoleSettingsResponseSchema = z.object({
  items: z.array(RoleSettingsSchema.extend({ roleId: z.uuid() })),
});
export const RestoreRolesResponseSchema = z.object({
  updatedCount: z.int().nonnegative(),
  skippedCount: z.int().nonnegative(),
});

// A share is an immutable selected patch, independent of a role or schedule.
export const TASK_SHARE_LIMIT = 20;
export const TaskShareCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-HJ-NP-Z2-9]{10}$/);
export const CreateTaskShareSchema = z.strictObject({
  values: changes,
  expiresInHours: z.literal([1, 24, 168]).default(24),
});
export const TaskShareRecordSchema = z.strictObject({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  keyCount: z.int().min(1).max(155),
});
export const CreatedTaskShareSchema = TaskShareRecordSchema.extend({
  code: TaskShareCodeSchema,
});
export const TaskShareListSchema = z.strictObject({
  items: z.array(TaskShareRecordSchema).max(TASK_SHARE_LIMIT),
});
export const TaskSharePreviewRequestSchema = z.strictObject({
  code: TaskShareCodeSchema,
});
export const TaskSharePreviewSchema = z.strictObject({
  expiresAt: z.iso.datetime(),
  values: changes,
});
export const TaskShareRevokeSchema = z.strictObject({
  revoked: z.literal(true),
});
export type CreateTaskShare = z.infer<typeof CreateTaskShareSchema>;
