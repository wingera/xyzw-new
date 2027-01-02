import {
  SnowDebitKeySchema,
  SnowPackPlanSchema,
  SnowTotalsSchema,
  SNOW_PACKS,
  snowPackSteps,
} from "./snowPacks.js";
import { z } from "zod";
import { ReceiptItemSchema } from "../operations.js";
import {
  BoxExchangeSchema,
  BoxWalletSchema,
  chestRoute,
  SnowChestBatchesSchema,
  DEFAULT_CHEST_BATCHES,
  recruitSendSize,
  usableBoxPoints,
  type SnowChestBatches,
  planWithReturns,
  returnCapacity,
  type BoxSeed,
} from "./chestReturns.js";

// 雪场假日 · ActFestivalConf / MissionConf. Other festivals may overlap.
export const SNOW_EVENT = {
  id: 2701011,
  wishId: 2701016,
  opens: 1798776000000,
  closes: 1799337600000,
  minimumMs: 1_000,
  cooldownMarginMs: 500,
} as const;
export const SNOW_TASKS = ["recruit", "chest", "catch", "jar", "gold"] as const;
export type SnowTask = (typeof SNOW_TASKS)[number];
export const SNOW_ITEMS = [5304, 5305, 5303, 5311, 5310, 5307, 5309] as const;
const catchGoals = [
  25, 50, 75, 125, 175, 225, 300, 375, 450, 525, 625, 725, 825, 925, 1050, 1175, 1300, 1450, 1600,
  1750,
];
const catchRewards = [4, 4, 4, 8, 8, 8, 12, 12, 12, 12, 16, 16, 16, 16, 20, 20, 20, 24, 24, 24];
const scales = { recruit: [80, 8], chest: [2000, 4], gold: [10000, 3] } as const;
const finalWish = { recruit: 40, chest: 20, catch: 28, jar: 1, gold: 16 };
export function snowTiers(task: SnowTask) {
  return Array.from({ length: 20 }, (_, i) => {
    const block = Math.floor(i / 5) + 1;
    const multiplier = (block * (block - 1) * 5) / 2 + block * ((i % 5) + 1);
    const target =
      task === "jar"
        ? (i + 1) * 3
        : task === "catch"
          ? catchGoals[i]!
          : scales[task][0] * multiplier;
    const globe =
      task === "jar" ? 1 : task === "catch" ? catchRewards[i]! : scales[task][1] * block;
    return { target, globe, remote: globe * 2, wish: i === 19 ? finalWish[task] : globe };
  });
}

export function snowProgress(task: SnowTask, current: number, increase = 0) {
  const tiers = snowTiers(task);
  const left = tiers.filter((tier) => tier.target > current);
  const next = left[0];
  const reached = left.filter((tier) => tier.target <= current + increase);
  return {
    next,
    tiers,
    completed: tiers.length - left.length,
    remaining: left.length,
    gap: next ? next.target - current : 0,
    remainingGlobes: left.reduce((n, t) => n + t.globe, 0),
    remainingWishes: left.reduce((n, t) => n + t.wish, 0),
    newTiers: reached.length,
    globes: reached.reduce((n, t) => n + t.globe, 0),
    wishes: reached.reduce((n, t) => n + t.wish, 0),
  };
}

const track = z.enum(["snow", "wish"]);
export type SnowTrack = z.infer<typeof track>;
export const snowTaskNames: Record<SnowTask, string> = {
  recruit: "招募",
  chest: "宝箱",
  catch: "高级捕获",
  jar: "盐罐",
  gold: "金砖",
};
export const snowMissionId = (track: SnowTrack, task: SnowTask, tier: number) =>
  (track === "snow" ? 100 : 400) + SNOW_TASKS.indexOf(task) * 20 + tier;
export const SnowClaimSchema = z
  .strictObject({
    track,
    task: z.enum(SNOW_TASKS),
    tier: z.int().min(1).max(20),
    sequence: z.int().min(1).max(1200),
    confirmed: z.boolean(),
    readbackAt: z.iso.datetime().optional(),
    timedOut: z.literal(true).optional(),
  })
  .refine((claim) => !claim.readbackAt || claim.confirmed);
export type SnowClaim = z.infer<typeof SnowClaimSchema>;
const claimPlan = z.strictObject({
  task: z.literal("claim"),
  track,
  category: z.enum(SNOW_TASKS),
  from: z.int().min(1).max(20),
  through: z.int().min(1).max(20),
});
const claimed = z.record(z.enum(SNOW_TASKS), z.int().min(0).max(20).nullable());

const amount = z.int().nonnegative();
const chestCounts = z.strictObject({
  2001: amount.max(100000),
  2002: amount.max(10020),
  2003: amount.max(5010),
  2004: amount.max(2010),
});
export type SnowChestCounts = z.infer<typeof chestCounts>;
export const SnowPlanSchema = z.discriminatedUnion("task", [
  SnowPackPlanSchema,
  claimPlan,
  z.strictObject({
    task: z.literal("recruit"),
    count: amount.positive().max(4020),
    batchSize: z.literal([1, 30]).optional(),
  }),
  z.strictObject({
    task: z.literal("catch"),
    count: amount.positive().max(1770),
    batchSize: z.int().min(1).max(30).optional(),
  }),
  z.strictObject({ task: z.literal("jar"), count: amount.positive().max(100) }),
  z.strictObject({
    task: z.literal("chest"),
    counts: chestCounts,
    batchSizes: SnowChestBatchesSchema.optional(),
    exchange: BoxExchangeSchema.optional(),
  }),
]);
export type SnowPlan = z.infer<typeof SnowPlanSchema>;
const stock = z.strictObject({
  "recruit-token": amount,
  "gold-fishing-rod": amount,
  diamond: amount,
  "wooden-chest": amount,
  "bronze-chest": amount,
  "golden-chest": amount,
  "platinum-chest": amount,
  "diamond-chest": amount,
});
const progress = z.record(z.enum(SNOW_TASKS), amount);
export const SnowOverviewSchema = z.strictObject({
  roleId: z.uuid(),
  sampledAt: z.iso.datetime(),
  activityId: z.literal(SNOW_EVENT.id),
  progress,
  wishProgress: progress.nullable(),
  claimed: z.strictObject({ snow: claimed, wish: claimed }).optional(),
  stock,
  jars: amount.nullable(),
  box: BoxWalletSchema.nullable().optional(),
  packMaterials: z.strictObject({ iron: amount.nullable(), pearl: amount.nullable() }).optional(),
  items: z.record(z.enum(SNOW_ITEMS.map(String)), amount),
});
export type SnowOverview = z.infer<typeof SnowOverviewSchema>;
export function snowPending(data: SnowOverview, track: SnowTrack, task: SnowTask) {
  const n = (track === "snow" ? data.progress : data.wishProgress)?.[task];
  const done = data.claimed?.[track][task];
  if (n === undefined || done == null) return null;
  const reached = snowProgress(task, n).completed;
  if (done > reached) return null;
  return { from: done + 1, through: reached, count: reached - done };
}
export function snowSteps(plan: SnowPlan) {
  // Zod refinements also run after a non-fatal numeric bounds issue.
  if (!SnowPlanSchema.safeParse(plan).success) return [];
  if (plan.task === "claim") return [];
  if (plan.task === "pack") return snowPackSteps(plan);
  if (plan.task === "chest") {
    // Historical receipts keep their original sequence, including pre-reserve plans.
    const route = chestRoute(plan.counts, plan.exchange, true, plan.batchSizes);
    if (!route || route.spend !== (plan.exchange?.spend ?? 0)) return [];
    return route.steps;
  }
  const key =
    plan.task === "recruit"
      ? ("recruit-token" as const)
      : plan.task === "catch"
        ? ("gold-fishing-rod" as const)
        : ("jar" as const);
  const steps = [];
  for (let left = plan.count; left > 0; ) {
    if (steps.length >= 1000) return [];
    const count =
      plan.task === "jar"
        ? left
        : plan.task === "catch"
          ? Math.min(left, plan.batchSize ?? 30)
          : recruitSendSize(left, plan.batchSize ?? 30);
    steps.push({ key, count, credit: count, itemId: null });
    left -= count;
  }
  return steps;
}

export function snowStartValue(data: SnowOverview, plan: SnowPlan) {
  if (plan.task === "claim")
    return (plan.track === "snow" ? data.progress : data.wishProgress)?.[plan.category] ?? -1;
  return plan.task === "pack"
    ? data.items[SNOW_PACKS[plan.kind].itemId]!
    : data.progress[plan.task];
}

export function snowPlanFits(plan: SnowPlan, expectedProgress: number) {
  if (plan.task === "claim")
    return (
      plan.from <= plan.through &&
      plan.through === snowProgress(plan.category, expectedProgress).completed
    );
  if (plan.task === "pack")
    return SnowPackPlanSchema.safeParse(plan).success && plan.count <= expectedProgress;
  const steps = snowSteps(plan);
  const limit = snowTiers(plan.task).at(-1)!.target;
  // A final full group may cross a threshold. Never send a group beyond it.
  return (
    steps.length > 0 &&
    steps.length <= 1000 &&
    steps.slice(0, -1).reduce((n, step) => n + step.credit, expectedProgress) < limit
  );
}
export const StartSnowBatchSchema = z
  .strictObject({
    requestId: z.uuid(),
    activityId: z.literal(SNOW_EVENT.id),
    expectedProgress: amount,
    plan: SnowPlanSchema,
  })
  .refine(({ plan, expectedProgress }) => snowPlanFits(plan, expectedProgress));
export type StartSnowBatch = z.infer<typeof StartSnowBatchSchema>;
const step = z.strictObject({
  // A points claim is a separate step and grants no activity progress.
  key: SnowDebitKeySchema,
  count: amount.positive().max(10_200_000),
});
export const SnowCooldownSchema = z.strictObject({
  task: z.enum(["recruit", "chest"]),
  seconds: z.number().min(0).max(3600).nullable(),
  receivedAt: z.iso.datetime(),
});
export type SnowCooldown = z.infer<typeof SnowCooldownSchema>;
export function snowIntervalMs(seconds: number | null) {
  return Math.max(
    SNOW_EVENT.minimumMs,
    Math.ceil((seconds ?? 0) * 1000) + SNOW_EVENT.cooldownMarginMs,
  );
}
const denied = z.literal([400312, 200400, 400122]);
export const PackReadbackSchema = z.strictObject({
  sequence: z.int().min(1).max(34),
  sampledAt: z.iso.datetime(),
  partial: z.boolean(),
  gains: z.array(ReceiptItemSchema).max(6),
});
export type PackReadback = z.infer<typeof PackReadbackSchema>;

export const SnowBatchSchema = z
  .strictObject({
    roleId: z.uuid(),
    input: StartSnowBatchSchema,
    status: z.enum(["running", "stopping", "stopped", "completed", "interrupted"]),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    completed: amount.max(1000),
    inFlight: step.nullable(),
    packCheck: z.enum(["timeout", "missing-rewards"]).optional(),
    packReadback: PackReadbackSchema.optional(),
    claims: z.array(SnowClaimSchema).max(40).optional(),
    lastSentAt: z.iso.datetime().nullable(),
    cooldown: SnowCooldownSchema.optional(),
    rejectedCode: denied.optional(),
    overview: SnowOverviewSchema.nullable(),
    message: z.string().max(160).nullable(),
  })
  .refine((b) => {
    const steps = snowSteps(b.input.plan);
    const next = steps[b.completed];
    return (
      (!b.overview || b.overview.roleId === b.roleId) &&
      b.completed <= steps.length &&
      (!b.packCheck || b.input.plan.task === "pack") &&
      (!b.packReadback ||
        (b.input.plan.task === "pack" && !b.inFlight && b.packReadback.sequence === b.completed)) &&
      (b.claims ?? []).every(
        (entry, i) =>
          entry.sequence <= b.completed + i + 1 &&
          (!i || b.claims![i - 1]!.sequence < entry.sequence) &&
          (entry.confirmed ||
            (i === b.claims!.length - 1 && !b.inFlight && b.status !== "completed")),
      ) &&
      (b.input.plan.task !== "claim" ||
        b.status !== "completed" ||
        b.claims?.length === b.input.plan.through - b.input.plan.from + 1) &&
      (!b.rejectedCode || (b.status === "interrupted" && !b.inFlight && !!next)) &&
      (!b.inFlight || (next?.key === b.inFlight.key && next.count === b.inFlight.count)) &&
      (b.status !== "completed" || b.completed === steps.length)
    );
  });
export type SnowBatch = z.infer<typeof SnowBatchSchema>;
export const snowRunning = (batch?: SnowBatch | null) =>
  batch?.status === "running" || batch?.status === "stopping";
export const SnowLogSchema = step.extend({
  id: amount.positive(),
  createdAt: z.iso.datetime(),
  confirmed: z.boolean(),
  rejectedCode: denied.optional(),
  hiddenFragments: z.boolean().optional(),
  packReadback: PackReadbackSchema.optional(),
  claim: SnowClaimSchema.optional(),
  rewards: z.array(ReceiptItemSchema).max(100).nullable(),
});
export type SnowLog = z.infer<typeof SnowLogSchema>;
export const SnowStateSchema = z
  .strictObject({
    roleId: z.uuid(),
    batch: SnowBatchSchema.nullable(),
    logs: z.array(SnowLogSchema).max(50),
    totals: SnowTotalsSchema,
  })
  .refine((v) => !v.batch || v.batch.roleId === v.roleId);
export type SnowState = z.infer<typeof SnowStateSchema>;
export const SnowEmptySchema = z.strictObject({});

// Minimise excess, prefer existing stock, then preserve higher-tier boxes.
export function planSnowChests(
  stock: SnowOverview["stock"],
  goal: number,
  seed?: BoxSeed | null,
  batchSizes: SnowChestBatches = DEFAULT_CHEST_BATCHES,
) {
  const inventory = {
    2001: stock["wooden-chest"],
    2002: stock["bronze-chest"],
    2003: stock["golden-chest"],
    2004: stock["platinum-chest"],
  };
  const available = usableBoxPoints(inventory, batchSizes[2001]);
  const availableWithReturns = seed ? returnCapacity(seed, batchSizes[2001]) : available;
  const direct = planWithReturns({ balance: 0, lastReward: 0, inventory }, goal, false, batchSizes);
  const base = {
    available,
    availableWithReturns,
    counts: { 2001: 0, 2002: 0, 2003: 0, 2004: 0 },
    points: 0,
    spend: 0,
  };
  const plain = { ...base, ...direct };
  if (!seed || goal > availableWithReturns || plain.points || goal <= available) return plain;
  const extra = planWithReturns(seed, goal, true, batchSizes);
  if (!extra) return plain;
  return { ...base, ...extra };
}
