import { z } from "zod";
import { CHEST_POINT_RULES, type ChestPointRule } from "./chestPoints.js";
import type { SnowChestCounts, SnowOverview } from "./snowHoliday.js";

export const SNOW_WOOD_RESERVE = 100;
export function spendableBoxes(id: number, owned: number) {
  return Math.max(0, owned - (id === 2001 ? SNOW_WOOD_RESERVE : 0));
}

export const SNOW_CHESTS = CHEST_POINT_RULES.map((rule) => ({
  ...rule,
  batch: rule.itemId === 2001 ? 100 : 30,
}));

// BoxStageConf is a ring. The game stores the last claimed id, not the next one.
export const BOX_STAGES = [
  [10, 2002],
  [20, 2002],
  [30, 2003],
  [40, 2004],
  [80, 2004],
  [100, 2004],
  [70, 2003],
  [50, 2004],
  [100, 2005],
] as const;
const cycle = BOX_STAGES.reduce((n, [cost]) => n + cost, 0);
export const BoxWalletSchema = z.strictObject({
  balance: z.int().min(0).max(10_000_000),
  lastReward: z.int().min(0).max(9),
});
export type BoxWallet = z.infer<typeof BoxWalletSchema>;
const quantity = z.int().min(0).max(10_000_000);
export const BoxSeedSchema = BoxWalletSchema.extend({
  inventory: z.strictObject({ 2001: quantity, 2002: quantity, 2003: quantity, 2004: quantity }),
});
export type BoxSeed = z.infer<typeof BoxSeedSchema>;
export const BoxExchangeSchema = BoxSeedSchema.extend({
  spend: z.int().positive().max(10_200_000),
});
export const returnedKeys = [2002, 2003, 2004, 2005] as const;
export type ReturnCounts = Record<(typeof returnedKeys)[number], number>;
export function boxSeed(data: Pick<SnowOverview, "stock" | "box">): BoxSeed | null {
  if (!data.box) return null;
  const s = data.stock;
  return (
    BoxSeedSchema.safeParse({
      ...data.box,
      inventory: {
        2001: s["wooden-chest"],
        2002: s["bronze-chest"],
        2003: s["golden-chest"],
        2004: s["platinum-chest"],
      },
    }).data ?? null
  );
}

export function boxReturns(wallet: BoxWallet, earned = 0) {
  const balance = wallet.balance + earned;
  if (!Number.isSafeInteger(balance) || balance < 0) throw new RangeError("Invalid box balance");
  const rounds = Math.floor(balance / cycle);
  const rewards: ReturnCounts = { 2002: 0, 2003: 0, 2004: 0, 2005: 0 };
  for (const [, id] of BOX_STAGES) rewards[id] += rounds;
  let remaining = balance % cycle;
  let cursor = wallet.lastReward % BOX_STAGES.length;
  for (let i = 0; i < BOX_STAGES.length; i++) {
    const [price, id] = BOX_STAGES[cursor]!;
    if (remaining < price) break;
    rewards[id]++;
    remaining -= price;
    cursor = (cursor + 1) % BOX_STAGES.length;
  }
  return {
    spent: balance - remaining,
    rewards,
    after: { balance: remaining, lastReward: cursor },
    next: BOX_STAGES[cursor]!,
  };
}

type BoxRule = (typeof SNOW_CHESTS)[number];
type OpenStep = {
  key: ChestPointRule["key"];
  itemId: BoxRule["itemId"];
  credit: number;
  count: number;
};
type ClaimStep = {
  key: "box-points";
  itemId: null;
  credit: 0;
  count: number;
  before: BoxWallet;
  claim: ReturnType<typeof boxReturns>;
};
export type ChestStep = OpenStep | ClaimStep;
const addRewards = (boxes: SnowChestCounts, rewards: ReturnCounts) => {
  for (const id of [2002, 2003, 2004] as const) boxes[id] += rewards[id];
};

// Always use already-owned groups first. A claim is inserted only when no
// requested group is available. No final sweep and no borrowing future boxes.
export function chestRoute(counts: SnowChestCounts, seed?: BoxSeed, replay = false) {
  if (!replay && seed && counts[2001] > spendableBoxes(2001, seed.inventory[2001])) return null;
  const left = { ...counts };
  const owned = { ...(seed?.inventory ?? counts) };
  const steps: ChestStep[] = [];
  let spend = 0;
  let wallet: BoxWallet = { balance: seed?.balance ?? 0, lastReward: seed?.lastReward ?? 0 };
  while (SNOW_CHESTS.some((r) => left[r.itemId] > 0)) {
    if (steps.length >= 1000) return null;
    const item = SNOW_CHESTS.find((r) => left[r.itemId] >= r.batch && owned[r.itemId] >= r.batch);
    if (!item) {
      if (!seed) return null;
      const claim = boxReturns(wallet);
      if (!claim.spent) return null;
      steps.push({
        key: "box-points",
        count: claim.spent,
        credit: 0,
        itemId: null,
        before: { ...wallet },
        claim,
      });
      spend += claim.spent;
      addRewards(owned, claim.rewards);
      wallet = { ...claim.after };
      continue;
    }
    const { itemId, key, batch, unitPoints } = item;
    const credit = batch * unitPoints;
    steps.push({ key, itemId, count: batch, credit });
    left[itemId] -= batch;
    owned[itemId] -= batch;
    wallet.balance += credit;
  }
  return { steps, spend, wallet };
}

function groupValue(stock: SnowChestCounts) {
  return SNOW_CHESTS.reduce(
    (n, r) =>
      n + Math.floor(spendableBoxes(r.itemId, stock[r.itemId]) / r.batch) * r.batch * r.unitPoints,
    0,
  );
}

export function returnCapacity(seed: BoxSeed) {
  // Re-derive totals from the original snapshot each pass so the previous
  // exchange and the wallet's opening balance are never counted twice.
  let total = groupValue(seed.inventory);
  for (let i = 0; i < 64; i++) {
    const boxes = { ...seed.inventory };
    addRewards(boxes, boxReturns(seed, total).rewards);
    const next = groupValue(boxes);
    if (next === total) return total;
    total = next;
  }
  throw new RangeError("Unstable return calculation");
}

function pointsForBox(seed: BoxSeed, id: ReturnCountsKey, quantity: number) {
  const perCycle = BOX_STAGES.filter(([, item]) => item === id).length;
  const rounds = Math.floor((quantity - 1) / perCycle);
  let needed = quantity - rounds * perCycle;
  let cost = rounds * cycle;
  for (let i = 0; i < BOX_STAGES.length; i++) {
    const [price, item] = BOX_STAGES[(seed.lastReward + i) % BOX_STAGES.length]!;
    cost += price;
    if (item === id && --needed === 0) return Math.max(0, cost - seed.balance);
  }
  throw new RangeError("Unreachable reward");
}
type ReturnCountsKey = keyof ReturnCounts;

// Each additional full group has an earliest attainable score. Processing
// groups in that order keeps combinations causal, even across multiple claims.
export function planWithReturns(seed: BoxSeed, goal: number, allowReturns = true) {
  const target = Math.ceil(goal / 100);
  if (!Number.isSafeInteger(goal) || goal < 1 || goal > 100000) return null;
  const limit = target + 14;
  const groups: Array<{ rule: BoxRule; quantity: number; unlock: number }> = [];
  for (const rule of SNOW_CHESTS) {
    const id = rule.itemId;
    const have = spendableBoxes(id, seed.inventory[id]);
    const value = (rule.batch * rule.unitPoints) / 100;
    const available = Math.floor(have / rule.batch);
    let left = Math.min(available, Math.floor(limit / value));
    for (let n = 1; left > 0; n *= 2) {
      const quantity = Math.min(n, left);
      left -= quantity;
      groups.push({ rule, quantity, unlock: 0 });
    }
    if (!allowReturns || id === 2001) continue;
    for (let n = available + 1; n * value <= limit; n++) {
      const unlock = Math.ceil(pointsForBox(seed, id, n * rule.batch - have) / 100);
      if (unlock + value > limit) break;
      groups.push({ rule, quantity: 1, unlock });
    }
  }
  // Among solutions at the same score preserve platinum first, then gold,
  // then bronze. The route already opens the lowest available tier first.
  function prefer(a: SnowChestCounts, b: SnowChestCounts) {
    for (const id of [2004, 2003, 2002] as const) if (a[id] !== b[id]) return a[id] < b[id];
    return false;
  }
  type Choice = { counts: SnowChestCounts };
  const best: (Choice | undefined)[] = Array(limit + 1);
  best[0] = { counts: { 2001: 0, 2002: 0, 2003: 0, 2004: 0 } };
  for (const { rule, quantity, unlock } of groups.sort((a, b) => a.unlock - b.unlock)) {
    const credit = (rule.batch * rule.unitPoints * quantity) / 100;
    for (let s = limit; s >= unlock + credit; s--) {
      const prev = best[s - credit];
      if (!prev) continue;
      const counts = { ...prev.counts };
      counts[rule.itemId] += quantity * rule.batch;
      const prior = best[s];
      if (!prior || prefer(counts, prior.counts)) best[s] = { counts };
    }
  }
  const score = best.findIndex((choice, i) => i >= target && choice);
  const result = best[score];
  if (!result) return null;
  const route = chestRoute(result.counts, seed);
  return route ? { points: score * 100, counts: result.counts, spend: route.spend } : null;
}
