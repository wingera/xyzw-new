import { z } from "zod";

const amount = z.int().nonnegative();
export const chestCounts = z.strictObject({
  2001: amount.max(100000),
  2002: amount.max(10020),
  2003: amount.max(5010),
  2004: amount.max(2010),
});
export type SnowChestCounts = z.infer<typeof chestCounts>;

export const BoxWalletSchema = z.strictObject({
  balance: z.int().min(0).max(10_000_000),
  lastReward: z.int().min(0).max(9),
});
export type BoxWallet = z.infer<typeof BoxWalletSchema>;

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

export const snowInventory = z.strictObject({
  stock,
  box: BoxWalletSchema.nullable().optional(),
});
export type SnowInventory = z.infer<typeof snowInventory>;
