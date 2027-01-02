import { parseFishingCounters, parseReceipt } from "@xyzw/protocol";
import { MONTHLY_DAILY_FREE } from "@xyzw/contracts";
import { remainingFreeAttempts } from "./resources/freeAttempts.js";
import { readBatchBalances } from "./resources.js";

export function freeFishingRemaining(data: unknown, now = Date.now()) {
  return remainingFreeAttempts(
    parseFishingCounters(data),
    MONTHLY_DAILY_FREE,
    now,
  );
}

// Never infer a reward from a balance difference or a nested inventory.
export function returnedNormalRods(reply: unknown) {
  const row = parseReceipt(reply).rewards?.find(
    (r) => r.type === 3 && r.itemId === 1011,
  );
  if (!row) return 0;
  const value = Number(row.quantity);
  if (!Number.isSafeInteger(value)) throw new Error("Invalid rod reward");
  return value;
}

export function fishingBalance(data: unknown) {
  return {
    rods: readBatchBalances(data, ["normal-fishing-rod"])[0]!.value,
    free: freeFishingRemaining(data),
  };
}
export function checkFishingBalance(
  before: ReturnType<typeof fishingBalance>,
  after: ReturnType<typeof fishingBalance>,
  n: number,
  returned = 0,
) {
  const free = (before.free ?? 0) > 0;
  if (after.rods - returned !== before.rods - (free ? 0 : n))
    return "balance_mismatch";
  if (free && (n !== 1 || after.free !== before.free! - 1))
    return "progress_mismatch";
  if (!free && (after.free ?? 0) > 0) return "progress_mismatch";
  return null;
}
