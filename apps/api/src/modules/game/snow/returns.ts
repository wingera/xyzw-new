import { isDeepStrictEqual } from "node:util";
import {
  boxSeed,
  returnedKeys,
  SNOW_CHESTS,
  type ChestStep,
  type SnowOverview,
  type SnowPlan,
  type SnowLog,
} from "@xyzw/contracts";
import { parseReceipt } from "@xyzw/protocol";

type Claim = Extract<ChestStep, { key: "box-points" }>;
const keys = {
  2002: "bronze-chest",
  2003: "golden-chest",
  2004: "platinum-chest",
  2005: "diamond-chest",
} as const;

export function matchesSeed(data: SnowOverview, plan: Extract<SnowPlan, { task: "chest" }>) {
  if (!plan.exchange) return false;
  const { spend: _, ...seed } = plan.exchange;
  return isDeepStrictEqual(boxSeed(data), seed);
}

export function claimGains(step: Claim): SnowLog["rewards"] {
  return returnedKeys
    .filter((id) => step.claim.rewards[id] > 0)
    .map((id) => ({
      type: 3,
      itemId: id,
      key: keys[id],
      quantity: String(step.claim.rewards[id]),
    }));
}

export function matchesClaim(
  step: Claim,
  before: SnowOverview,
  after: SnowOverview,
  response: unknown,
) {
  if (
    !isDeepStrictEqual(before.box, step.before) ||
    !isDeepStrictEqual(after.box, step.claim.after) ||
    before.progress.chest !== after.progress.chest ||
    before.stock["wooden-chest"] !== after.stock["wooden-chest"]
  )
    return false;
  if (
    !returnedKeys.every(
      (id) => after.stock[keys[id]] - before.stock[keys[id]] === step.claim.rewards[id],
    )
  )
    return false;
  const receipt = parseReceipt(response, true).rewards;
  if (!receipt?.length) return true; // Balance, stage and all five inventory deltas were independently read.
  const expected = claimGains(step)!;
  return (
    receipt.length === expected.length &&
    expected.every((r) =>
      receipt.some((v) => v.type === r.type && v.itemId === r.itemId && v.quantity === r.quantity),
    )
  );
}

export function matchesOpen(
  step: Exclude<ChestStep, Claim>,
  before: SnowOverview,
  after: SnowOverview,
) {
  return (
    !!before.box &&
    !!after.box &&
    before.box.lastReward === after.box.lastReward &&
    after.box.balance - before.box.balance === step.credit &&
    SNOW_CHESTS.every((r) => r.key === step.key || before.stock[r.key] === after.stock[r.key])
  );
}
