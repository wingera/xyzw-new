import { and, desc, eq } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  SNOW_EVENT,
  SnowBatchSchema,
  snowPending,
  type SnowOverview,
  type SnowClaim,
} from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { operations, snowBatches } from "../../../db/schema/game.js";
import { iso } from "../../../plugins/auth.js";
import { tierGains, finishAfterReadback } from "./claims.js";
import { cacheSnowItems, snowAction } from "./statistics.js";

const count = z.int().nonnegative();
const progress = z.strictObject({
  recruit: count,
  chest: count,
  catch: count,
  jar: count,
  gold: count,
});
const observation = z.strictObject({
  roleId: z.uuid(),
  activityId: z.literal(SNOW_EVENT.id),
  sampledAt: z.iso.datetime(),
  track: z.enum(["snow", "wish"]),
  progress,
  claimed: progress,
  items: z.record(z.string().regex(/^\d{4}$/), count),
});

export function observedClaim(data: SnowOverview, claim: SnowClaim) {
  return {
    roleId: data.roleId,
    activityId: data.activityId,
    sampledAt: data.sampledAt,
    track: claim.track,
    progress: claim.track === "snow" ? data.progress : data.wishProgress,
    claimed: data.claimed?.[claim.track],
    items: data.items,
  };
}

// This function has no game transport. It may only resolve the latest
// interrupted claim against a single, verified before/after pair. Never turn
// a rejected command, missing receipt or different tier into a successful one.
export function reconcileSnowClaim(db: Db, input: unknown) {
  const checked = observation.safeParse(input).data;
  if (!checked) return false;
  const { roleId, track, sampledAt } = checked;
  return db.transaction(
    () => {
      const row = db
        .select()
        .from(snowBatches)
        .where(eq(snowBatches.roleId, roleId))
        .orderBy(desc(snowBatches.id))
        .limit(1)
        .get();
      if (!row || row.active) return false;
      const batch = SnowBatchSchema.parse(row.snapshot);
      const claim = batch.claims?.at(-1);
      const before = batch.overview;
      if (
        !claim ||
        !before ||
        claim.confirmed ||
        claim.track !== track ||
        batch.status !== "interrupted" ||
        !claim.timedOut ||
        batch.inFlight ||
        !batch.lastSentAt ||
        !before.claimed ||
        sampledAt <= batch.lastSentAt ||
        before.sampledAt > batch.lastSentAt ||
        Date.parse(sampledAt) >= SNOW_EVENT.closes
      )
        return false;
      const pending = snowPending(before, track, claim.task);
      if (
        !pending?.count ||
        pending.from !== claim.tier ||
        !isDeepStrictEqual(
          track === "snow" ? before.progress : before.wishProgress,
          checked.progress,
        ) ||
        !isDeepStrictEqual({ ...before.claimed[track], [claim.task]: claim.tier }, checked.claimed)
      )
        return false;
      const expected = tierGains(claim);
      if (
        !expected.every(
          (r) => checked.items[r.itemId] === before.items[r.itemId]! + Number(r.quantity),
        )
      )
        return false;
      const entries = db
        .select({ receipt: operations.receipt, createdAt: operations.createdAt })
        .from(operations)
        .where(
          and(
            eq(operations.roleId, roleId),
            eq(operations.batchId, row.requestId),
            eq(operations.action, snowAction),
            eq(operations.sequence, claim.sequence),
          ),
        )
        .limit(2)
        .all();
      const entry = entries[0];
      if (
        entries.length !== 1 ||
        !entry ||
        entry.receipt.command !== "activity_claimtaskreward" ||
        entry.receipt.status !== "unconfirmed" ||
        entry.createdAt > sampledAt ||
        entry.createdAt < batch.lastSentAt
      )
        return false;
      // Only patch the verified counters. Keep the original snapshot timestamp
      // for unrelated inventory when reconciling from a partial observation.
      for (const r of expected) before.items[r.itemId] = checked.items[r.itemId]!;
      before.claimed[track] = checked.claimed;
      const sampled = { ...before, sampledAt };
      claim.confirmed = true;
      claim.timedOut = true;
      claim.readbackAt = sampledAt;
      finishAfterReadback(batch, claim);
      batch.updatedAt = iso();
      const changed = db
        .update(snowBatches)
        .set({ snapshot: SnowBatchSchema.parse(batch) })
        .where(and(eq(snowBatches.id, row.id), eq(snowBatches.active, false)))
        .run();
      if (changed.changes !== 1) throw Error("Claim changed");
      cacheSnowItems(db, sampled);
      return true;
    },
    { behavior: "immediate" },
  );
}
