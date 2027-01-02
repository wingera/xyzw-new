import { z } from "zod";
import { ErrorCodeSchema } from "../envelope.js";
import {
  ApplyLineupRequestSchema,
  LineupInterruptionSchema,
  TeamsSchema,
} from "./cloud.js";
import { RoleParamsSchema } from "../workbench.js";

export const ConfirmLineupApplicationSchema = ApplyLineupRequestSchema.extend({
  requestId: z.uuid(),
});
export type ConfirmLineupApplication = z.infer<typeof ConfirmLineupApplicationSchema>;

export const LineupApplicationParamsSchema = RoleParamsSchema.extend({
  requestId: z.uuid(),
});

const interruption = LineupInterruptionSchema.shape;
export const LineupExecutionProgressSchema = z.strictObject({
  confirmed: interruption.confirmed,
  unconfirmed: interruption.unconfirmed,
  remaining: interruption.remaining,
});
export type LineupExecutionProgress = z.infer<typeof LineupExecutionProgressSchema>;

export const LineupApplicationReceiptSchema = z.strictObject({
  ...LineupApplicationParamsSchema.shape,
  lineupId: interruption.lineupId,
  updatedAt: interruption.updatedAt,
  teamId: interruption.teamId,
  restoreAssets: z.boolean(),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  status: z.enum(["pending", "applied", "rejected", "unconfirmed"]),
  progress: LineupExecutionProgressSchema,
  result: TeamsSchema.nullable(),
  failure: z.strictObject({
    status: z.int().min(400).max(599),
    code: ErrorCodeSchema,
  }).nullable(),
}).refine((r) => {
  const { status, result, failure, progress, finishedAt } = r;
  if (status === "pending") return !result && !failure && finishedAt === null;
  if (!finishedAt || Date.parse(finishedAt) < Date.parse(r.createdAt)) return false;
  if (result && (result.active !== r.teamId || !result.review ||
    result.review.roleId !== r.roleId || result.review.lineupId !== r.lineupId ||
    result.review.updatedAt !== r.updatedAt || result.review.saved.teamId !== r.teamId))
    return false;
  if (status === "applied")
    return !!result && !failure && !progress.unconfirmed && !progress.remaining.length;
  if (status === "rejected")
    return !result && !!failure && !progress.unconfirmed && !progress.confirmed.length;
  return (!!result !== !!failure) &&
    (!!progress.unconfirmed || progress.confirmed.length > 0 ||
      (!!result && progress.remaining.length > 0));
});
export type LineupApplicationReceipt = z.infer<typeof LineupApplicationReceiptSchema>;
