import { z } from "zod";
import { BattleReportSummarySchema } from "../game.js";
import { DuelSummarySchema } from "../rankings.js";
import {
  AllianceHintSchema,
  AllianceNameSchema,
  ClubAnnouncementSchema,
  WarDateSchema,
} from "../war.js";

export const ReportModeSchema = z.enum([
  ...BattleReportSummarySchema.shape.mode.options,
  "peach",
  "camp",
  "tower",
]);
export const ReportQuerySchema = z.strictObject({
  roleId: z.uuid().optional(),
  mode: ReportModeSchema.optional(),
});
export const MatchReportSchema = BattleReportSummarySchema.extend({
  duel: DuelSummarySchema.optional(),
  mode: ReportModeSchema,
  opponentName: z.string().max(100).nullable(),
  opponentServer: z.string().max(64).nullable(),
  result: z.enum(["win", "loss"]).nullable(),
  rounds: z.int().positive().nullable(),
  powerSelf: z.string().max(40).nullable(),
  powerOpponent: z.string().max(40).nullable(),
  notes: z.string().max(240).optional(),
  direction: z.enum(["attack", "defense"]).optional(),
});
const kills = z.int().nonnegative();
const killDeathRatio = z.number().nonnegative().nullable().optional();
const member = z.object({
  id: z.string().max(32).nullable(),
  name: z.string().max(100).nullable(),
  avatarUrl: z.string().max(1024).nullable().optional(),
  kills,
  deaths: kills.optional(),
  killDeathRatio,
  buildings: kills.optional(),
  revives: kills.optional(),
  streak: kills.optional(),
  pills: kills.optional(),
  pillEstimateYuan: kills.optional(),
});
const clubSummary = z.object({
  id: z.string().max(32).nullable(),
  name: z.string().max(100).nullable(),
  memberCount: kills,
  battleScore: kills.optional(),
  alliance: AllianceHintSchema.optional(),
  pills: kills.optional(),
  pillEstimateYuan: kills.optional(),
  kills,
  deaths: kills.optional(),
  killDeathRatio,
  buildings: kills.optional(),
  revives: kills.optional(),
});
const clubDetail = clubSummary.extend({
  members: z.array(member).max(500),
  announcement: ClubAnnouncementSchema.optional(),
});
const warSummary = z.object({
  id: z.uuid(),
  roleId: z.uuid(),
  kind: z.literal("standings"),
  mode: z.enum(["club_war", "peach"]),
  date: z.iso.date(),
  updatedAt: z.iso.datetime(),
  outcome: z.enum(["win", "loss"]).optional(),
  counterSource: z.literal("explicit").optional(),
  opponentStatus: z.enum(["available", "no_record", "unverified", "read_failed"]).optional(),
  own: clubSummary,
  opponent: clubSummary.nullable(),
});
export const WarReportSchema = warSummary.extend({
  own: clubDetail,
  opponent: clubDetail.nullable(),
});
export const ReportSchema = z.union([MatchReportSchema, WarReportSchema]);
export type Report = z.infer<typeof ReportSchema>;
export const ReportListItemSchema = z.union([MatchReportSchema, warSummary]);
export const ReportsSchema = z.object({ items: z.array(ReportListItemSchema) });

const monthSelector = z.strictObject({
  roleId: z.uuid(),
  mode: warSummary.shape.mode,
  month: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
});
export const MonthlyReportsQuerySchema = monthSelector.extend({
  includeCsv: z.enum(["true", "false"]).optional(),
});
export type MonthlyReportsQuery = z.infer<typeof MonthlyReportsQuerySchema>;
const monthlyCounts = z.strictObject({
  matches: kills.positive(),
  kills: kills.nullable(),
  deaths: kills.nullable(),
  killDeathRatio,
  buildings: kills.nullable(),
  revives: kills.nullable(),
  pills: kills.nullable(),
  pillEstimateYuan: kills.optional(),
});
const identity = member.pick({ id: true, name: true });
const monthlyClubCounts = monthlyCounts.extend({
  battleScore: kills.nullable().optional(),
});
export const MonthlyReportsSchema = monthSelector
  .extend({
    matchCount: kills.max(31),
    source: z.literal("synced"),
    asOf: z.iso.date(),
    scheduleVersion: z.string().max(40).nullable(),
    calendar: z.array(WarDateSchema).max(31),
    missingDates: z.array(z.iso.date()).max(31),
    legacyDates: z.array(z.iso.date()).max(31),
    clubTotals: z.array(monthlyClubCounts.extend(identity.shape)).max(62),
    memberRankings: z
      .array(
        monthlyCounts.extend({
          ...identity.shape,
          clubId: clubSummary.shape.id,
          streak: kills.nullable(),
        }),
      )
      .max(31000),
    alliances: z
      .array(
        monthlyClubCounts.extend({
          name: AllianceNameSchema,
          source: z.literal("announcement"),
          clubCount: kills.positive(),
        }),
      )
      .max(7),
    csv: z.string().nullable(),
  })
  .refine((r) => {
    const synced = r.calendar.filter((d) => d.status === "synced");
    const missing = r.calendar.filter((d) => d.status === "missing");
    return (
      synced.length === r.matchCount &&
      missing.length === r.missingDates.length &&
      missing.every((d, i) => d.date === r.missingDates[i]) &&
      r.legacyDates.every((date) => synced.some((d) => d.date === date)) &&
      r.calendar.every(
        (d, i) =>
          d.date.startsWith(r.month + "-") &&
          (!i || d.date > r.calendar[i - 1]!.date) &&
          (d.status === "synced"
            ? !!d.reportId && !!d.updatedAt
            : d.reportId === null &&
              d.updatedAt === null &&
              d.status === (d.date > r.asOf ? "upcoming" : "missing")),
      )
    );
  });
export type MonthlyReports = z.infer<typeof MonthlyReportsSchema>;
