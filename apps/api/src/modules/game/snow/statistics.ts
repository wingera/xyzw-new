import { and, asc, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { operations, snowBatches, snowInventory } from "../../../db/schema/game.js";
import { tierGains } from "./claims.js";
import { claimGains } from "./returns.js";

export const snowAction = "snow." + c.SNOW_EVENT.id;
const stored = z.record(z.string(), c.SnowObservedSchema);
const byRole = (roleId: string) =>
  and(eq(snowInventory.roleId, roleId), eq(snowInventory.activityId, c.SNOW_EVENT.id));
function history(db: Db, roleId: string) {
  return db
    .select({ snapshot: snowBatches.snapshot })
    .from(snowBatches)
    .where(eq(snowBatches.roleId, roleId))
    .orderBy(asc(snowBatches.id))
    .all()
    .map((x) => x.snapshot)
    .filter((b) => b.input.activityId === c.SNOW_EVENT.id);
}

function observe(items: Record<string, c.SnowObserved>, sample: c.SnowOverview) {
  for (const id of c.SNOW_ITEMS) items[id] = c.observeSnowItem(items[id], sample.items[id]!);
}

// Login and polling never infer a reward from task progress. A decrease in
// stock (including an opening outside the workbench) cannot erase acquisitions.
export function cacheSnowItems(db: Db, sample: c.SnowOverview) {
  const { roleId, activityId, sampledAt } = sample;
  const last = db.select().from(snowInventory).where(byRole(roleId)).get();
  if (last && last.sampledAt > sampledAt) return;
  const items = stored.parse(last?.items ?? {});
  if (!last) {
    for (const b of history(db, roleId)) {
      if (b.overview && b.overview.sampledAt < sampledAt) observe(items, b.overview);
    }
  }
  observe(items, sample);
  db.insert(snowInventory)
    .values({ roleId, activityId, items, sampledAt })
    .onConflictDoUpdate({
      target: [snowInventory.roleId, snowInventory.activityId],
      set: { items, sampledAt },
    })
    .run();
}

export function snowHistory(db: Db, roleId: string) {
  const current = db.select().from(snowInventory).where(byRole(roleId)).get();
  const observed = stored.parse(current?.items ?? {});
  const batches = new Map<
    string,
    {
      completed: number;
      packReadback?: c.PackReadback;
      claims: c.SnowClaim[];
      rejectedCode: c.SnowBatch["rejectedCode"];
      steps: ReturnType<typeof c.snowSteps>;
    }
  >();
  for (const b of history(db, roleId)) {
    if (!current && b.overview) observe(observed, b.overview);
    batches.set(b.input.requestId, {
      completed: b.completed,
      packReadback: b.packReadback,
      claims: b.claims ?? [],
      rejectedCode: b.rejectedCode,
      steps: c.snowSteps(b.input.plan),
    });
  }
  const logs: c.SnowLog[] = [];
  const spent = new Map<c.SnowLog["key"], number>();
  const gains = new Map<string, NonNullable<c.SnowLog["rewards"]>[number]>();
  const packs = {
    globe: { acquired: 0, opened: 0, gold: 0, goldAcquired: 0 },
    bottle: { acquired: 0, opened: 0, gold: 0, goldAcquired: 0 },
  };
  let missingReceipts = 0;
  const rows = db
    .select({
      id: operations.id,
      createdAt: operations.createdAt,
      sequence: operations.sequence,
      batchId: operations.batchId,
      receipt: operations.receipt,
    })
    .from(operations)
    .where(
      and(
        eq(operations.roleId, roleId),
        eq(operations.action, snowAction),
        gte(operations.createdAt, new Date(c.SNOW_EVENT.opens).toISOString()),
      ),
    )
    .orderBy(desc(operations.id))
    .all();
  for (const { id, createdAt, sequence, batchId, receipt } of rows) {
    const batch = batches.get(batchId);
    if (!batch) continue;
    const claim = batch.claims.find((v) => v.sequence === sequence);
    if (!!claim !== (receipt.command === "activity_claimtaskreward")) continue;
    const index = sequence - batch.claims.filter((v) => v.sequence < sequence).length;
    const step = claim
      ? {
          key: claim.track === "snow" ? ("globe" as const) : ("bottle" as const),
          count: Number(tierGains(claim)[0]!.quantity),
        }
      : batch.steps[index - 1];
    if (!step) continue;
    const packReadback =
      receipt.command === "item_openpack" && batch.packReadback?.sequence === sequence
        ? batch.packReadback
        : undefined;
    const confirmed =
      (claim ? claim.confirmed : index <= batch.completed) &&
      (receipt.status === "responded" || !!claim?.readbackAt || !!packReadback);
    const raw =
      packReadback?.gains ??
      (claim && confirmed
        ? tierGains(claim)
        : step.key === "box-points" && confirmed
          ? claimGains(step)
          : receipt.rewards);
    const rewards = raw?.filter((r) => !c.isSnowHeroFragment(r)) ?? null;
    if (logs.length < 50)
      logs.push({
        id,
        createdAt,
        key: step.key,
        count: step.count,
        confirmed,
        packReadback,
        claim,
        rejectedCode: !claim && index === batch.completed + 1 ? batch.rejectedCode : undefined,
        hiddenFragments: !!raw && raw.length !== rewards?.length,
        rewards,
      });
    if (!confirmed) continue;
    if (!claim) spent.set(step.key, (spent.get(step.key) ?? 0) + step.count);
    if (!raw) missingReceipts++;
    if (!claim && (step.key === "globe" || step.key === "bottle")) {
      const pair = c.SNOW_PACKS[step.key];
      packs[step.key].opened += step.count;
      packs[step.key].gold += Number(
        rewards?.find((v) => v.type === 3 && v.itemId === pair.goldId)?.quantity ?? 0,
      );
    }
    for (const r of rewards ?? []) {
      const key = r.type + ":" + r.itemId;
      const quantity = (BigInt(gains.get(key)?.quantity ?? 0) + BigInt(r.quantity)).toString();
      gains.set(key, { ...r, quantity });
    }
  }
  for (const k of c.SnowPackKeySchema.options) {
    const p = c.SNOW_PACKS[k];
    packs[k].acquired = observed[p.itemId]?.acquired ?? 0;
    packs[k].goldAcquired = observed[p.goldId]?.acquired ?? 0;
  }
  const totals = c.SnowTotalsSchema.parse({
    packs,
    spent: [...spent].map(([key, count]) => ({ key, count })),
    gains: [...gains.values()],
    missingReceipts,
  });
  return { logs, totals };
}
