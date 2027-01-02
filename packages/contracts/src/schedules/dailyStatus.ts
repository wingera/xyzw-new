import { z } from "zod";
import { onShanghaiDate } from "../resources.js";

export const DailyClaimStateSchema = z.enum([
  "claimed",
  "claimable",
  "reached",
  "incomplete",
  "unknown",
]);
export type DailyClaimState = z.infer<typeof DailyClaimStateSchema>;
export const DailyStatusQuerySchema = z.strictObject({
  verifyRewards: z.enum(["true", "false"]).optional(),
  date: z.iso.date().optional(),
  refresh: z.enum(["true", "false"]).optional(),
});
export const DailyStatusSnapshotQuerySchema = DailyStatusQuerySchema.pick({
  date: true,
});
export const DailyStatusRefreshRequestSchema =
  DailyStatusSnapshotQuerySchema.extend({ verifyRewards: z.boolean().optional() });
export const DailyStatusSchema = z
  .strictObject({
    roleId: z.uuid(),
    sampledAt: z.iso.datetime().nullable(),
    configVersion: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,96}$/)
      .nullable(),
    date: z.iso.date(),
    items: z.array(
      z.strictObject({
        key: z.string().min(1).max(80),
        condition: z.int().positive(),
        progress: z.int().nonnegative().nullable(),
        target: z.int().positive(),
        rewardId: z.int().positive().nullable(),
        claimState: DailyClaimStateSchema,
        status: z.enum(["pending", "done", "failed", "skipped"]),
        updatedAt: z.iso.datetime(),
        detail: z.string().max(128).optional(),
      }),
    ),
  })
  .refine(({ date, sampledAt, configVersion, items }) => {
    if (!sampledAt) return items.length === 0 && configVersion === null;
    if (!onShanghaiDate(sampledAt, date) || !items.length || items.length > 10)
      return false;
    const rewards = items.flatMap((row) =>
      row.rewardId === null ? [] : [row.rewardId],
    );
    if (
      new Set(items.map((x) => x.key)).size !== items.length ||
      new Set(items.map((x) => x.condition)).size !== items.length ||
      new Set(rewards).size !== rewards.length ||
      (!configVersion && rewards.length)
    )
      return false;
    return items.every((row) => {
      if (!onShanghaiDate(row.updatedAt, date)) return false;
      const { claimState, progress, target, status, rewardId } = row;
      switch (claimState) {
        case "claimed":
          return status === "done" && progress === null;
        case "claimable":
          return (
            status === "done" &&
            rewardId !== null &&
            progress !== null &&
            progress >= target
          );
        case "reached":
          return (
            status === "done" &&
            rewardId === null &&
            progress !== null &&
            progress >= target
          );
        case "incomplete":
          return status !== "done" && progress !== null && progress < target;
        case "unknown":
          return status !== "done" && progress === null;
      }
    });
  });
