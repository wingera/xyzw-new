import { parseFishingCounters } from "@xyzw/protocol";
import { remainingFreeAttempts } from "./resources/freeAttempts.js";
import { readBatchBalances } from "./resources.js";

export function freeFishingRemaining(data: unknown, now = Date.now()) {
  return remainingFreeAttempts(parseFishingCounters(data), 3, now);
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
) {
  const free = (before.free ?? 0) > 0;
  if (before.rods - after.rods !== (free ? 0 : n)) return "balance_mismatch";
  if (free && (n !== 1 || after.free !== before.free! - 1))
    return "progress_mismatch";
  if (!free && (after.free ?? 0) > 0) return "progress_mismatch";
  return null;
}
