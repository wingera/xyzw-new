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

export const SnowChestBatchesSchema = z.strictObject({
  2001: z.literal([30, 100]),
  2002: z.literal(30),
  2003: z.literal(30),
  2004: z.literal(30),
});
export type SnowChestBatches = z.infer<typeof SnowChestBatchesSchema>;
export const DEFAULT_CHEST_BATCHES: SnowChestBatches = { 2001: 100, 2002: 30, 2003: 30, 2004: 30 };

export function recruitSendSize(left: number, size: 1 | 30) {
  return size === 30 && left >= 30 ? 30 : 1;
}

// The protected wood stays in the game bag. It is never an eligible tail.
// Try the largest possible number of 100s before filling with 30s.
function hundreds(count: number, size: 30 | 100) {
  const max = size === 100 ? Math.floor(count / 100) : 0;
  for (let n = max; n >= Math.max(0, max - 2); n--) if ((count - n * 100) % 30 === 0) return n;
  return -1;
}
export function woodCapacity(owned: number, size: 30 | 100 = 100) {
  const free = spendableBoxes(2001, owned);
  const max = Math.floor(free / 10) * 10;
  for (let n = max; n >= Math.max(0, max - 20); n -= 10) if (hundreds(n, size) >= 0) return n;
  return 0;
}
export function chestQuantityValid(
  id: number,
  owned: number,
  count: number,
  woodSize: 30 | 100 = 100,
) {
  if (!Number.isSafeInteger(count) || count < 0 || count > spendableBoxes(id, owned)) return false;
  if (id === 2001) return hundreds(count, woodSize) >= 0;
  return count % 30 === 0 || count === owned;
}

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

// A regular tail means the entire remaining physical stack, never just
// the remaining target. Old snapshots retain their original exchange order.
export function chestRoute(
  counts: SnowChestCounts,
  seed?: BoxSeed,
  replay = false,
  batches?: SnowChestBatches,
) {
  const sizes = batches ?? DEFAULT_CHEST_BATCHES;
  if (!replay && seed && counts[2001] > spendableBoxes(2001, seed.inventory[2001])) return null;
  let woodGroups = hundreds(counts[2001], sizes[2001]);
  if (woodGroups < 0) return null;
  const legacy = !batches && SNOW_CHESTS.every((r) => counts[r.itemId] % r.batch === 0);
  const left = { ...counts },
    owned = { ...(seed?.inventory ?? counts) };
  const steps: ChestStep[] = [];
  let spend = 0;
  let wallet: BoxWallet = { balance: seed?.balance ?? 0, lastReward: seed?.lastReward ?? 0 };
  while (SNOW_CHESTS.some((r) => left[r.itemId] > 0)) {
    if (steps.length >= 1000) return null;
    const next = SNOW_CHESTS.find(({ itemId: id }) => {
      if (left[id] <= 0 || owned[id] <= 0) return false;
      if (id === 2001) return owned[id] >= (woodGroups > 0 ? 100 : 30);
      if (owned[id] >= 30) return left[id] >= 30;
      return !legacy && left[id] >= owned[id];
    });
    if (!next) {
      if (!seed) return null;
      // A partial stack cannot be made smaller by claiming more boxes.
      if (
        !legacy &&
        SNOW_CHESTS.some(({ itemId: id }) => left[id] > 0 && left[id] < 30 && left[id] < owned[id])
      )
        return null;
      const claim = boxReturns(wallet);
      if (!claim.spent) return null;
      steps.push({
        key: "box-points",
        itemId: null,
        credit: 0,
        count: claim.spent,
        before: { ...wallet },
        claim,
      });
      spend += claim.spent;
      addRewards(owned, claim.rewards);
      wallet = { ...claim.after };
      continue;
    }
    const { itemId, key, unitPoints } = next;
    const count = itemId === 2001 ? (woodGroups > 0 ? 100 : 30) : Math.min(30, owned[itemId]);
    if (count === 100) woodGroups--;
    if (count > left[itemId]) return null;
    const credit = count * unitPoints;
    steps.push({ key, itemId, count, credit });
    owned[itemId] -= count;
    left[itemId] -= count;
    wallet.balance += credit;
  }
  return { steps, spend, wallet };
}

export function usableBoxPoints(stock: SnowChestCounts, woodSize: 30 | 100 = 100) {
  return SNOW_CHESTS.reduce(
    (sum, r) =>
      sum +
      (r.itemId === 2001 ? woodCapacity(stock[2001], woodSize) : stock[r.itemId]) * r.unitPoints,
    0,
  );
}
export function returnCapacity(seed: BoxSeed, woodSize: 30 | 100 = 100) {
  let total = usableBoxPoints(seed.inventory, woodSize);
  for (let i = 0; i < 64; i++) {
    const stock = { ...seed.inventory };
    addRewards(stock, boxReturns(seed, total).rewards);
    const next = usableBoxPoints(stock, woodSize);
    if (next === total) return total;
    total = next;
  }
  throw new RangeError("Unstable return calculation");
}

function chooseFromStock(stock: SnowChestCounts, goal: number, woodSize: 30 | 100) {
  // All executable scores are multiples of ten. A full group is at most
  // 1,500 points. Keep one best (fewest high tier boxes) choice per score.
  const target = Math.ceil(goal / 10),
    limit = target + 149;
  const base = limit + 1;
  const ranks = { 2002: 1, 2003: base, 2004: base * base };
  const best = new Float64Array(limit + 1).fill(Infinity);
  const wood = Math.min(limit, Math.floor(spendableBoxes(2001, stock[2001]) / 10));
  for (let i = 0; i <= wood; i++) if (hundreds(i * 10, woodSize) >= 0) best[i] = 0;
  for (const rule of SNOW_CHESTS) {
    const id = rule.itemId;
    if (id === 2001) continue;
    const value = rule.unitPoints / 10,
      have = stock[id],
      rank = ranks[id];
    // The last 1..29 boxes are not independently selectable. The alternative
    // to taking whole groups is to spend this entire stack.
    const prior = have % 30 !== 0 && have * value <= limit ? best.slice() : null;
    let left = Math.min(Math.floor(have / 30), Math.floor(limit / (30 * value)));
    for (let size = 1; left > 0; size *= 2) {
      const take = Math.min(size, left);
      left -= take;
      const cost = take * 30 * value;
      for (let s = limit; s >= cost; s--)
        best[s] = Math.min(best[s]!, best[s - cost]! + rank * 30 * take);
    }
    if (prior)
      for (let s = have * value; s <= limit; s++)
        best[s] = Math.min(best[s]!, prior[s - have * value]! + rank * have);
  }
  const i = best.findIndex((cost, i) => i >= target && Number.isFinite(cost));
  if (i < 0) return null;
  const cost = best[i]!,
    bronze = cost % base,
    gold = Math.floor(cost / base) % base,
    platinum = Math.floor(cost / (base * base));
  return {
    2001: i * 10 - bronze * 10 - gold * 20 - platinum * 50,
    2002: bronze,
    2003: gold,
    2004: platinum,
  };
}

// Refill only after using available stock. Each return round is simulated
// with its own physical remainder. Confirmation replays exactly this order.
export function planWithReturns(
  seed: BoxSeed,
  goal: number,
  allowReturns = true,
  batches: SnowChestBatches = DEFAULT_CHEST_BATCHES,
) {
  if (!Number.isSafeInteger(goal) || goal < 1 || goal > 100000) return null;
  const counts: SnowChestCounts = { 2001: 0, 2002: 0, 2003: 0, 2004: 0 };
  let stock = { ...seed.inventory };
  let wallet: BoxWallet = { balance: seed.balance, lastReward: seed.lastReward };
  let points = 0;
  for (let i = 0; i < 64; i++) {
    const available = usableBoxPoints(stock, batches[2001]);
    if (points + available >= goal) {
      const pick = chooseFromStock(stock, goal - points, batches[2001]);
      if (!pick) return null;
      for (const r of SNOW_CHESTS) {
        counts[r.itemId] += pick[r.itemId];
        points += pick[r.itemId] * r.unitPoints;
      }
      const route = chestRoute(counts, seed, false, batches);
      if (!route || route.steps.reduce((sum, s) => sum + s.credit, 0) !== points) return null;
      return { counts, points, spend: route.spend };
    }
    if (!allowReturns) return null;
    for (const r of SNOW_CHESTS)
      counts[r.itemId] +=
        r.itemId === 2001 ? woodCapacity(stock[2001], batches[2001]) : stock[r.itemId];
    points += available;
    const claim = boxReturns(wallet, available);
    if (!claim.spent) return null;
    wallet = claim.after;
    stock = { 2001: 0, 2002: 0, 2003: 0, 2004: 0 };
    addRewards(stock, claim.rewards);
  }
  return null;
}
