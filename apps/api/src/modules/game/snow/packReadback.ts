import { and, eq, desc } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import {
  SNOW_PACKS,
  SNOW_EVENT,
  SnowBatchSchema,
  PackReadbackSchema,
  snowSteps,
  type SnowBatch,
  type SnowOverview,
  type PackReadback,
} from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { operations, snowBatches } from "../../../db/schema/game.js";
import { iso } from "../../../plugins/auth.js";
import { cacheSnowItems, snowAction } from "./statistics.js";

// No raw responses are retained. List only positive, pool-specific balances
// checked on both sides, and never substitute a previous daily resource sample.
export function verifyPackReadback(batch: SnowBatch, after: SnowOverview) {
  const before = batch.overview;
  const step = batch.inFlight;
  const plan = batch.input.plan;
  if (
    !before ||
    !step ||
    plan.task !== "pack" ||
    plan.kind !== step.key ||
    batch.packReadback ||
    batch.roleId !== after.roleId ||
    batch.roleId !== before.roleId ||
    before.activityId !== after.activityId ||
    !isDeepStrictEqual(before.progress, after.progress) ||
    !isDeepStrictEqual(before.wishProgress, after.wishProgress)
  )
    return false;
  const pair = SNOW_PACKS[plan.kind];
  const gold = after.items[pair.goldId]! - before.items[pair.goldId]!;
  if (
    before.items[pair.itemId]! - after.items[pair.itemId]! !== step.count ||
    gold < 0 ||
    gold > step.count
  )
    return false;
  const gains: PackReadback["gains"] = [];
  let minimumDrops = gold;
  if (gold) gains.push({ key: null, type: 3, itemId: pair.goldId, quantity: String(gold) });
  for (const [key, id, minimum, maximum] of [
    ["diamond", 0, 488, 1888],
    ["recruit-token", 1001, 5, 10],
    ["platinum-chest", 2004, 2, 10],
    ["pearl", 1013, 2, 8],
    ["iron", 1006, 888, 1888],
  ] as const) {
    const values = [before, after].map((x) =>
      key === "iron" || key === "pearl" ? x.packMaterials?.[key] : x.stock[key],
    );
    const [old, now] = values;
    if (old == null || now == null) continue;
    const n = now - old;
    if (n < 0 || n > maximum * (step.count - gold) || (n > 0 && n < minimum)) return false;
    if (n > 0) {
      minimumDrops += Math.ceil(n / maximum);
      gains.push({ key, type: key === "diamond" ? 2 : 3, itemId: id, quantity: String(n) });
    }
  }
  if (minimumDrops > step.count) return false;
  const sequence = batch.completed + 1;
  batch.packReadback = PackReadbackSchema.parse({
    sequence,
    sampledAt: after.sampledAt,
    partial: true,
    gains,
  });
  batch.inFlight = null;
  batch.completed = sequence;
  batch.overview = after;
  batch.status = sequence === snowSteps(plan).length ? "completed" : "stopped";
  batch.message =
    "已核对开启 " +
    step.count +
    " 个" +
    pair.name +
    "，仅列出可核实的库存变化。" +
    (batch.status === "completed" ? "本次已完成。" : "后续批次已停止。");
  return true;
}

export function reconcilePack(db: Db, after: SnowOverview) {
  return db.transaction(
    () => {
      const row = db
        .select()
        .from(snowBatches)
        .where(eq(snowBatches.roleId, after.roleId))
        .orderBy(desc(snowBatches.id))
        .limit(1)
        .get();
      if (!row || row.active) return false;
      const b = SnowBatchSchema.parse(row.snapshot);
      if (
        !b.packCheck ||
        b.input.requestId !== row.requestId ||
        b.roleId !== row.roleId ||
        b.status !== "interrupted" ||
        !b.inFlight ||
        !b.lastSentAt ||
        after.sampledAt <= b.lastSentAt ||
        Date.parse(after.sampledAt) >= SNOW_EVENT.closes ||
        !b.overview ||
        b.overview.sampledAt > b.lastSentAt
      )
        return false;
      const receipts = db
        .select({ receipt: operations.receipt, createdAt: operations.createdAt })
        .from(operations)
        .where(
          and(
            eq(operations.roleId, b.roleId),
            eq(operations.action, snowAction),
            eq(operations.batchId, b.input.requestId),
            eq(operations.sequence, b.completed + 1),
          ),
        )
        .limit(2)
        .all();
      const r = receipts[0];
      if (
        receipts.length !== 1 ||
        !r ||
        r.receipt.command !== "item_openpack" ||
        r.receipt.status !== (b.packCheck === "timeout" ? "unconfirmed" : "responded") ||
        r.receipt.rewards?.length ||
        r.receipt.requestedCount !== b.inFlight.count ||
        r.createdAt < b.lastSentAt ||
        r.createdAt > after.sampledAt ||
        !verifyPackReadback(b, after)
      )
        return false;
      b.updatedAt = iso();
      const n = db
        .update(snowBatches)
        .set({ snapshot: SnowBatchSchema.parse(b) })
        .where(and(eq(snowBatches.id, row.id), eq(snowBatches.active, false)))
        .run();
      if (n.changes !== 1) throw Error("Batch changed");
      cacheSnowItems(db, after);
      return true;
    },
    { behavior: "immediate" },
  );
}
