import { z } from "zod";

export const AllianceNameSchema = z.enum([
  "龙盟",
  "曦盟",
  "大联盟",
  "正义联盟",
  "战盟",
  "梦盟",
  "金砖联盟",
]);
export type AllianceName = z.infer<typeof AllianceNameSchema>;
const hit = z.strictObject({
  name: AllianceNameSchema,
  keyword: z.string().min(1).max(16),
});
export const AllianceHintSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("unknown"),
    hits: z.array(hit).length(0),
  }),
  z.strictObject({
    status: z.literal("inferred"),
    hits: z.array(hit).length(1),
  }),
  z.strictObject({
    status: z.literal("ambiguous"),
    hits: z.array(hit).min(2).max(7),
  }),
]);
export type AllianceHint = z.infer<typeof AllianceHintSchema>;
const count = z.int().nonnegative();
export const SaltScorePartsSchema = z.strictObject({
  blessing: count,
  core: count,
  goldJar: count,
  silverJar: count,
  headquarters: count,
  smallPoint: count,
  other: count,
});
export const WarDateSchema = z.strictObject({
  date: z.iso.date(),
  status: z.enum(["synced", "missing", "upcoming"]),
  source: z.enum(["salt_reference", "peach_reference", "synced_only"]),
  season: count.positive().nullable(),
  type: z.literal([1, 2, 6]).nullable(),
  freeRevives: count.nullable(),
  reportId: z.uuid().nullable(),
  updatedAt: z.iso.datetime().nullable(),
  outcome: z.enum(["win", "loss"]).nullable(),
  ownClubId: z.string().max(32).nullable(),
  opponentClubId: z.string().max(32).nullable(),
  ownClubName: z.string().max(100).nullable(),
  opponentClubName: z.string().max(100).nullable(),
  ownRevives: count.nullable(),
  opponentRevives: count.nullable(),
  ownKills: count.nullable(),
  opponentKills: count.nullable(),
  ownBattleScore: count.nullable().optional(),
  opponentBattleScore: count.nullable().optional(),
  ownPills: count.nullable(),
  opponentPills: count.nullable(),
  ownAlliance: AllianceHintSchema.nullable(),
  opponentAlliance: AllianceHintSchema.nullable(),
});
export type WarDate = z.infer<typeof WarDateSchema>;
export const PeachHeroDetailSchema = z.strictObject({
  heroId: z.int().positive(),
  slot: z.int().min(1).max(5).optional(),
  level: count.optional(),
  star: count.optional(),
  power: z
    .string()
    .regex(/^\d{1,41}$/)
    .optional(),
  skinId: z.int().positive().optional(),
  redQuench: count.optional(),
  quenchHoles: count.optional(),
  holyBeastActive: z.boolean().optional(),
  holyBeastLevel: count.optional(),
  holyBeastStars: count.optional(),
  artifactId: z.int().positive().optional(),
  pearlId: z.int().positive().optional(),
  pearlSkillId: z.int().positive().optional(),
  pearlSlotColors: z.array(z.int().min(1).max(6)).max(12).optional(),
});
export type PeachHeroDetail = z.infer<typeof PeachHeroDetailSchema>;
export const PeachTeamSchema = z.strictObject({
  heroes: z
    .array(z.int().positive())
    .min(1)
    .max(5)
    .refine((ids) => new Set(ids).size === ids.length),
  teamPower: z
    .string()
    .regex(/^\d{1,41}$/)
    .nullable(),
  heroDetails: z.array(PeachHeroDetailSchema).min(1).max(5).optional(),
  heroRedQuenches: z.array(count).min(1).max(5).optional(),
  redQuenchTotal: count.nullable().optional(),
  holyBeastCount: count.nullable().optional(),
});
export type PeachTeam = z.infer<typeof PeachTeamSchema>;
export const PeachLineupRequestSchema = z.strictObject({
  reportId: z.uuid(),
  expectedUpdatedAt: z.iso.datetime(),
  memberId: z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .refine((id) => Number.isSafeInteger(Number(id))),
});
export type PeachLineupRequest = z.infer<typeof PeachLineupRequestSchema>;
export const PeachLineupSchema = z.strictObject({
  roleId: z.uuid(),
  reportId: z.uuid(),
  memberId: PeachLineupRequestSchema.shape.memberId,
  checkedAt: z.iso.datetime(),
  source: z.literal("current"),
  team: PeachTeamSchema.nullable(),
});
export type PeachLineup = z.infer<typeof PeachLineupSchema>;
export const PeachLineupsRequestSchema = z.strictObject({
  reportId: z.uuid(),
  expectedUpdatedAt: z.iso.datetime(),
  memberIds: z
    .array(PeachLineupRequestSchema.shape.memberId)
    .min(1)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length)
    .optional(),
});
export type PeachLineupsRequest = z.infer<typeof PeachLineupsRequestSchema>;
export const PeachLineupsSchema = z.strictObject({
  roleId: z.uuid(),
  reportId: z.uuid(),
  checkedAt: z.iso.datetime(),
  source: z.literal("current"),
  items: z
    .array(
      z.strictObject({
        memberId: PeachLineupRequestSchema.shape.memberId,
        team: PeachTeamSchema.nullable(),
      }),
    )
    .max(50),
});
export type PeachLineups = z.infer<typeof PeachLineupsSchema>;
const gameClubId = z.string().regex(/^[1-9]\d{0,31}$/);
export const SaltAlliancesRequestSchema = z.strictObject({
  clubIds: z
    .array(gameClubId)
    .min(1)
    .max(5)
    .refine((ids) => new Set(ids).size === ids.length),
});
export type SaltAlliancesRequest = z.infer<typeof SaltAlliancesRequestSchema>;
/** 已核实的空公告为 ""，未查询或无法核实为 null。 */
export const ClubAnnouncementSchema = z.string().max(2000).nullable();
export const SaltAlliancesSchema = z.strictObject({
  roleId: z.uuid(),
  date: z.iso.date(),
  checkedAt: z.iso.datetime(),
  items: z
    .array(
      z.strictObject({
        clubId: gameClubId,
        name: z.string().min(1).max(100),
        announcement: ClubAnnouncementSchema,
        alliance: AllianceHintSchema,
      }),
    )
    .min(1)
    .max(5),
});
export type SaltAlliances = z.infer<typeof SaltAlliancesSchema>;
