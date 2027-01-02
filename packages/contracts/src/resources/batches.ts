import { z } from "zod";
import {
  ActionResponseSchema,
  MONTHLY_TARGETS,
  MONTHLY_DAILY_FREE,
  MonthlyFillActionSchema,
  MonthlySchema,
  ResourceActionSchema,
  type ResourceAction,
} from "../gameplay.js";
import { RoleParamsSchema } from "../workbench.js";
import { onShanghaiDate } from "../resources.js";

export const ResourceBatchStartSchema = z.strictObject({
  requestId: z.uuid(),
  action: ResourceActionSchema.refine(
    (a) => a.actionId !== "monthly.fill" || a.fish + a.arena > 0,
  ),
});
export type ResourceBatchStart = z.infer<typeof ResourceBatchStartSchema>;
export const ResourceBatchParamsSchema = RoleParamsSchema.extend({
  batchId: z.uuid(),
});
export const ResourceBatchQuerySchema = z.strictObject({
  requestId: z.uuid().optional(),
});
export const ResourceBatchControlSchema = z.strictObject({}).nullish();
const chests = [
  "wooden-chest",
  "bronze-chest",
  "golden-chest",
  "platinum-chest",
  "diamond-chest",
] as const;
const keySchema = z.enum([
  ...chests,
  "recruit-token",
  "normal-fishing-rod",
  "gold-fishing-rod",
  "arena-ticket",
]);
export type BatchResource = z.infer<typeof keySchema>;
export function resourceBatchPlan(
  action: ResourceAction,
  initial: z.infer<typeof MonthlySchema> | null,
) {
  const line = (key: BatchResource, planned: number | null) => ({
    key,
    planned,
  });
  switch (action.actionId) {
    case "chest":
      return [line(chests[action.itemId - 2001]!, action.count)];
    case "fish":
      return [
        line(
          action.type === 1 ? "normal-fishing-rod" : "gold-fishing-rod",
          action.count,
        ),
      ];
    case "recruit":
      return [line("recruit-token", action.count)];
    case "arena":
      return [line("arena-ticket", action.count)];
    case "monthly.fill": {
      const date = action.monthEnd?.date;
      const end =
        date && z.iso.date().safeParse(date).success
          ? monthlyPeriodAt(Date.parse(date + "T00:00:00+08:00"))
          : null;
      const cap = (kind: MonthlyKind) =>
        initial
          ? Math.min(
              action[kind],
              end
                ? monthlyNeed(kind, initial[kind], end).today
                : Math.max(0, MONTHLY_TARGETS[kind] - initial[kind]),
            )
          : null;
      return [
        ...(action.fish ? [line("normal-fishing-rod", cap("fish"))] : []),
        ...(action.arena ? [line("arena-ticket", cap("arena"))] : []),
      ];
    }
  }
}
const amount = z.int().nonnegative();
const freeCount = amount.max(3);
const fishingCheck = z.strictObject({
  date: z.iso.date(),
  freeRemaining: freeCount.nullable(),
  progress: amount,
});
export const FishingEvidenceSchema = fishingCheck.extend({
  freeBefore: freeCount.positive(),
  freeCompleted: freeCount,
  rodsUsed: amount,
  progressBefore: amount,
});
export const ArenaEvidenceSchema = z.strictObject({
  date: z.iso.date(),
  freeBefore: freeCount.positive(),
  freeCompleted: freeCount,
  freeRemaining: freeCount.nullable(),
  ticketsUsed: amount,
});
const lineSchema = z.strictObject({
  key: keySchema,
  planned: amount.nullable(),
  completed: amount,
  unconfirmed: amount.max(10),
  remaining: amount.nullable(),
  before: amount.nullable(),
  balance: amount.nullable(),
  fishing: FishingEvidenceSchema.optional(),
  rodsReturned: amount.positive().optional(),
  reconciledAt: z.iso.datetime().optional(),
  arena: ArenaEvidenceSchema.optional(),
});
const reason = z.enum([
  "user_stop",
  "insufficient_balance",
  "balance_mismatch",
  "progress_mismatch",
  "period_changed",
  "arena_closed",
  "no_eligible_target",
  "upstream_error",
  "interrupted",
  "lineup_unconfirmed",
]);
export type ResourceBatchReason = z.infer<typeof reason>;
export const ResourceBatchSchema = ResourceBatchStartSchema.extend({
  roleId: z.uuid(),
  batchId: z.uuid(),
  version: amount.positive(),
  status: z.enum(["running", "stopping", "completed", "stopped", "failed"]),
  reason: reason.nullable(),
  startedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  initial: MonthlySchema.strict().nullable(),
  progress: MonthlySchema.strict().nullable(),
  lines: z.array(lineSchema).min(1).max(2),
  logs: z.array(z.string().max(240)).max(120).optional(),
}).refine((b) => {
  const plan = resourceBatchPlan(b.action, b.initial);
  const monthly = b.action.actionId === "monthly.fill";
  if (
    plan.length !== b.lines.length ||
    (b.action.actionId === "monthly.fill" &&
      b.action.monthEnd &&
      !onShanghaiDate(b.startedAt, b.action.monthEnd.date)) ||
    (!monthly && b.initial) ||
    !!b.initial !== !!b.progress ||
    Date.parse(b.updatedAt) < Date.parse(b.startedAt) ||
    b.lines.filter((l) => l.unconfirmed).length > 1
  )
    return false;
  if (
    b.status === "stopped"
      ? b.reason !== "user_stop"
      : b.status === "failed"
        ? !b.reason || b.reason === "user_stop"
        : b.reason !== null
  )
    return false;
  return b.lines.every((l, i) => {
    const expected = plan[i]!;
    if (
      l.key !== expected.key ||
      l.planned !== expected.planned ||
      (l.before === null) !== (l.balance === null)
    )
      return false;
    if (
      i > 0 &&
      l.before !== null &&
      b.lines[i - 1]!.completed !== b.lines[i - 1]!.planned
    )
      return false;
    const fish = l.fishing;
    const arena = l.arena;
    const returns = l.rodsReturned ?? 0;
    if (
      returns &&
      (l.key !== "normal-fishing-rod" || !l.completed || l.before === null)
    )
      return false;
    if (
      l.reconciledAt &&
      (!returns ||
        b.reason !== "balance_mismatch" ||
        l.unconfirmed ||
        !monthly ||
        Date.parse(l.reconciledAt) < Date.parse(b.startedAt) ||
        Date.parse(l.reconciledAt) > Date.parse(b.updatedAt))
    )
      return false;
    if (
      arena &&
      (l.key !== "arena-ticket" ||
        !l.planned ||
        l.before === null ||
        !onShanghaiDate(b.startedAt, arena.date) ||
        arena.freeCompleted !== Math.min(arena.freeBefore, l.completed) ||
        arena.ticketsUsed !== l.completed - arena.freeCompleted ||
        (!l.unconfirmed &&
          arena.freeBefore - arena.freeCompleted !== arena.freeRemaining))
    )
      return false;
    if (
      fish &&
      (l.key !== "normal-fishing-rod" ||
        !l.planned ||
        l.before === null ||
        !onShanghaiDate(b.startedAt, fish.date) ||
        fish.freeCompleted !== Math.min(fish.freeBefore, l.completed) ||
        fish.rodsUsed !== l.completed - fish.freeCompleted ||
        (fish.freeCompleted < fish.freeBefore && l.unconfirmed > 1) ||
        (monthly &&
          (fish.progressBefore !== b.initial?.fish ||
            (fish.progress !== b.progress?.fish &&
              !b.lines.some(
                (v) => v.key === "arena-ticket" && v.unconfirmed,
              )))) ||
        (!l.unconfirmed &&
          (fish.freeBefore - fish.freeCompleted !== fish.freeRemaining ||
            fish.progressBefore + l.completed !== fish.progress)))
    )
      return false;
    if (l.planned === null)
      return (
        l.before === null &&
        l.remaining === null &&
        !l.completed &&
        !l.unconfirmed &&
        b.status !== "completed"
      );
    if (
      l.remaining !== l.planned - l.completed - l.unconfirmed ||
      (l.key === "arena-ticket" && l.unconfirmed > 1)
    )
      return false;
    if (
      (l.completed || l.unconfirmed) &&
      (l.before === null ||
        l.completed +
          l.unconfirmed -
          (fish?.freeBefore ?? arena?.freeBefore ?? 0) >
          l.before + returns)
    )
      return false;
    if (b.status === "completed" && (l.remaining || l.unconfirmed))
      return false;
    if (b.status === "stopped" && l.unconfirmed) return false;
    if (
      !l.unconfirmed &&
      l.before !== null &&
      l.before -
        (fish?.rodsUsed ?? arena?.ticketsUsed ?? l.completed) +
        returns !==
        l.balance
    )
      return false;
    const field = l.key === "arena-ticket" ? "arena" : "fish";
    return (
      !monthly ||
      (b.status === "failed" && b.lines.some((row) => row.unconfirmed > 0)) ||
      b.progress![field] === b.initial![field] + l.completed
    );
  });
});
export type ResourceBatch = z.infer<typeof ResourceBatchSchema>;
export const ResourceBatchLookupSchema = z
  .strictObject({
    roleId: z.uuid(),
    batch: ResourceBatchSchema.nullable(),
  })
  .refine((v) => !v.batch || v.roleId === v.batch.roleId);
export const ResourceBatchVerificationSchema = z
  .strictObject({
    roleId: z.uuid(),
    batchId: z.uuid(),
    checkedAt: z.iso.datetime(),
    balances: z
      .array(z.strictObject({ key: keySchema, value: amount }))
      .min(1)
      .max(2)
      .refine(
        (rows) => new Set(rows.map((row) => row.key)).size === rows.length,
      ),
    progress: MonthlySchema.strict().nullable(),
    fishing: fishingCheck.optional(),
  })
  .refine(
    (value) =>
      !value.fishing ||
      (value.balances.some((row) => row.key === "normal-fishing-rod") &&
        onShanghaiDate(value.checkedAt, value.fishing.date) &&
        (!value.progress || value.progress.fish === value.fishing.progress)),
  );
export type ResourceBatchVerification = z.infer<
  typeof ResourceBatchVerificationSchema
>;

// Both actions are projected by the same strict schema before comparison.
// Key insertion order in an incoming JSON object must not change the result.
export function matchesResourceBatchAction(left: unknown, right: unknown) {
  const schema = ResourceBatchStartSchema.shape.action;
  const a = schema.safeParse(left),
    b = schema.safeParse(right);
  return (
    a.success && b.success && JSON.stringify(a.data) === JSON.stringify(b.data)
  );
}

export function monthlyPeriodAt(now: number) {
  const time = new Date(now + 8 * 3600000);
  const hour = time.getUTCHours();
  return {
    date: time.toISOString().slice(0, 10),
    day: time.getUTCDate(),
    days: new Date(
      Date.UTC(time.getUTCFullYear(), time.getUTCMonth() + 1, 0),
    ).getUTCDate(),
    arenaOpen: hour >= 6 && hour < 22,
  };
}

export type MonthlyKind = keyof typeof MONTHLY_TARGETS;
export function monthlyNeed(
  kind: MonthlyKind,
  progress: number,
  period: Pick<ReturnType<typeof monthlyPeriodAt>, "day" | "days">,
  freeToday: number | null = null,
) {
  const remaining = Math.max(0, MONTHLY_TARGETS[kind] - progress);
  const futureDays = Math.max(0, period.days - period.day);
  const futureFree = futureDays * MONTHLY_DAILY_FREE;
  // Today's confirmed freebies are part of the actions to execute today.
  // They reduce the paid cost, never the number of actions twice.
  const today = Math.max(0, remaining - futureFree);
  const paid =
    freeToday === null && today ? null : Math.max(0, today - (freeToday ?? 0));
  return { remaining, futureDays, futureFree, today, freeToday, paid };
}

type MonthlyFullPlan =
  | { status: "ready"; action: z.infer<typeof MonthlyFillActionSchema> }
  | {
      status: "refresh_required" | "arena_closed" | "at_goal" | "covered";
      action: null;
    };

// Validate the Shanghai date again when the user requests confirmation.
export function planMonthlyCompletion(
  kind: "fish" | "arena",
  snapshot: unknown,
  teamId?: number | null,
  now = Date.now(),
): MonthlyFullPlan {
  const target = z.enum(["fish", "arena"]).parse(kind);
  const status = ActionResponseSchema.safeParse(snapshot).data;
  const current = monthlyPeriodAt(now);
  if (
    !status ||
    status.actionId !== "monthly" ||
    !status.progress ||
    !status.period ||
    !onShanghaiDate(status.executedAt, current.date) ||
    status.period.date !== current.date ||
    status.period.day !== current.day ||
    status.period.days !== current.days
  )
    return { status: "refresh_required", action: null };
  const need = monthlyNeed(
    target,
    status.progress[target],
    current,
    status.monthlyFree?.[target],
  );
  if (!need.remaining) return { status: "at_goal", action: null };
  if (!need.today) return { status: "covered", action: null };
  if (target === "arena") {
    if (!current.arenaOpen) return { status: "arena_closed", action: null };
    if (!status.period.arenaOpen)
      return { status: "refresh_required", action: null };
  }
  return {
    status: "ready",
    action: MonthlyFillActionSchema.parse({
      actionId: "monthly.fill",
      fish: target === "fish" ? need.today : 0,
      arena: target === "arena" ? need.today : 0,
      monthEnd: {
        date: current.date,
        fish: status.monthlyFree?.fish ?? null,
        arena: status.monthlyFree?.arena ?? null,
      },
      ...(target === "arena" && teamId != null && { teamId }),
    }),
  };
}
