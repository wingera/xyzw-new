import { z } from "zod";
import { getHeroName } from "@xyzw/shared";
import { ReceiptItemSchema } from "../operations.js";

export const SNOW_PACKS = {
  globe: { itemId: 5304, goldId: 5305, packId: 113, name: "雪景球", goldName: "金雪景球" },
  bottle: { itemId: 5311, goldId: 5310, packId: 116, name: "许愿瓶", goldName: "金许愿瓶" },
} as const;
export const SnowPackKeySchema = z.enum(["globe", "bottle"]);
export type SnowPackKey = z.infer<typeof SnowPackKeySchema>;
export const SNOW_PACK_PRESETS = [4, 8, 12] as const;
export const SNOW_PACK_DEFAULT = SNOW_PACK_PRESETS[0];
export const SNOW_PACK_LIMIT = 999;
const legacyPackSize = 30;
const uint = z.int().nonnegative();
export const SnowPackPlanSchema = z.strictObject({
  task: z.literal("pack"),
  kind: SnowPackKeySchema,
  count: uint.positive().max(SNOW_PACK_LIMIT),
  mode: z.literal("single").optional(),
});
export type SnowPackPlan = z.infer<typeof SnowPackPlanSchema>;

export function packEstimate(n: number) {
  const count = Number.isSafeInteger(n) && n > 0 ? n : 0;
  return { guaranteed: Math.floor(count / 5), expected: count / 4 };
}

// Preserve the original wire quantities of saved receipts and older open tabs.
export function snowPackSize(plan: SnowPackPlan) {
  return plan.mode === "single" ? plan.count : Math.min(plan.count, legacyPackSize);
}

export function snowPackSteps(plan: SnowPackPlan) {
  if (!SnowPackPlanSchema.safeParse(plan).success) return [];
  const size = snowPackSize(plan);
  return Array.from({ length: Math.ceil(plan.count / size) }, (_, i) => ({
    key: plan.kind,
    count: Math.min(size, plan.count - i * size),
    credit: 0,
    itemId: null,
  }));
}

export const SnowObservedSchema = z.strictObject({ last: uint, acquired: uint });
export type SnowObserved = z.infer<typeof SnowObservedSchema>;
export function observeSnowItem(prev: SnowObserved | undefined, current: number): SnowObserved {
  return SnowObservedSchema.parse({
    last: current,
    acquired: (prev?.acquired ?? 0) + Math.max(0, current - (prev?.last ?? 0)),
  });
}
const packTotals = z.strictObject({
  acquired: uint,
  opened: uint,
  gold: uint,
  goldAcquired: uint,
});
export const SnowDebitKeySchema = z.enum([
  "globe",
  "bottle",
  "box-points",
  "wooden-chest",
  "bronze-chest",
  "golden-chest",
  "platinum-chest",
  "recruit-token",
  "gold-fishing-rod",
  "jar",
]);
export const SnowTotalsSchema = z.strictObject({
  packs: z.record(SnowPackKeySchema, packTotals),
  spent: z.array(z.strictObject({ key: SnowDebitKeySchema, count: uint })).max(16),
  gains: z.array(ReceiptItemSchema).max(500),
  missingReceipts: uint,
});
export type SnowTotals = z.infer<typeof SnowTotalsSchema>;

const heroPacks = new Set([
  3005, 3006, 3007, 3100, 3200, 3201, 3300, 3301, 3302, 3304, 3305, 3306, 3400,
]);
export function isSnowHeroFragment(item: { type: number; itemId: number }) {
  return item.type === 3 && (getHeroName(item.itemId) !== null || heroPacks.has(item.itemId));
}
