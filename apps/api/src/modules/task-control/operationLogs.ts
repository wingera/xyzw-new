import { randomUUID } from "node:crypto";
import {
  and,
  count,
  desc,
  eq,
  gte,
  lt,
  lte,
  max,
  type SQL,
  type Column,
} from "drizzle-orm";
import { z } from "zod";
import {
  CommandReceiptSchema,
  SNOW_PACK_LIMIT,
  OperationLogsSchema,
  ResourceLogsSchema,
  type ResourceKey,
  type OperationLogsQuery,
  type ResourceLogsQuery,
} from "@xyzw/contracts";
import {
  parseReceipt,
  isRoleOperation,
  type CommandName,
} from "@xyzw/protocol";
import type { Db } from "../../db/client.js";
import { changes, operations } from "../../db/schema/game.js";
import { runs } from "../../db/schema/workbench.js";
import { iso } from "../../plugins/auth.js";
import { missing } from "../../plugins/errorHandler.js";
import { itemIds } from "../game/resources.js";
import type { Send } from "../game/actions.js";

export function dayFilter(column: Column, day?: string): SQL | undefined {
  if (!day) return;
  const start = Date.parse(day + "T00:00:00+08:00");
  return and(gte(column, iso(start)), lt(column, iso(start + 86400000)));
}
export function logPage(
  query: { page?: string; pageSize?: string },
  total: number,
  defaultSize = 20,
) {
  const page = Number(query.page ?? 1),
    pageSize = Number(query.pageSize ?? defaultSize);
  return { page, pageSize, total, hasMore: page * pageSize < total };
}
export function readResourceLogs(db: Db, roleId: string, q: ResourceLogsQuery) {
  const where = and(
    eq(changes.roleId, roleId),
    dayFilter(changes.createdAt, q.date),
    q.key ? eq(changes.key, q.key) : undefined,
    q.anchor !== undefined ? lte(changes.id, Number(q.anchor)) : undefined,
  );
  return db.transaction(() => {
    const { total, latest } = db
      .select({ total: count(), latest: max(changes.id) })
      .from(changes)
      .where(where)
      .get()!;
    const pagination = logPage(q, total, 100);
    const items = db
      .select({
        id: changes.id,
        sampleId: changes.sampleId,
        key: changes.key,
        delta: changes.delta,
        value: changes.value,
        createdAt: changes.createdAt,
      })
      .from(changes)
      .where(where)
      .orderBy(desc(changes.id))
      .limit(pagination.pageSize)
      .offset((pagination.page - 1) * pagination.pageSize)
      .all();
    return ResourceLogsSchema.parse({
      roleId,
      date: q.date ?? null,
      key: q.key ?? null,
      anchor: Number(q.anchor ?? latest ?? 0),
      pagination,
      items,
    });
  });
}
export function readOperationLogs(
  db: Db,
  role: { id: string; userId: string },
  q: OperationLogsQuery,
) {
  if (q.runId && q.batchId && q.runId !== q.batchId) throw missing();
  if (
    q.runId &&
    !db
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          eq(runs.id, q.runId),
          eq(runs.roleId, role.id),
          eq(runs.userId, role.userId),
        ),
      )
      .get()
  )
    throw missing();
  const where = and(
    eq(operations.roleId, role.id),
    dayFilter(operations.createdAt, q.date),
    q.batchId ? eq(operations.batchId, q.batchId) : undefined,
    q.runId ? eq(operations.runId, q.runId) : undefined,
    q.anchor !== undefined ? lte(operations.id, Number(q.anchor)) : undefined,
  );
  return db.transaction(() => {
    const { total, latest } = db
      .select({ total: count(), latest: max(operations.id) })
      .from(operations)
      .where(where)
      .get()!;
    const pagination = logPage(q, total);
    const items = db
      .select()
      .from(operations)
      .where(where)
      .orderBy(desc(operations.id))
      .limit(pagination.pageSize)
      .offset((pagination.page - 1) * pagination.pageSize)
      .all()
      .map(({ roleId: _, ...entry }) => entry);
    return OperationLogsSchema.parse({
      roleId: role.id,
      date: q.date ?? null,
      runId: q.runId ?? null,
      batchId: q.batchId ?? null,
      anchor: Number(q.anchor ?? latest ?? 0),
      pagination,
      items,
    });
  });
}
const tracked = new Set<CommandName>([
  "item_openbox",
  "item_openpack",
  "hero_recruit",
  "artifact_lottery",
  "item_batchclaimboxpointreward",
  "club_taskclaim",
  "club_signup",
  "club_upgradelevel",
  "club_claimlevelreward",
  "club_draw",
  "legion_claimwarrankreward",
  "warguess_startguess",
  "system_buyitem",
  "activity_buystoregoods",
  "apex_taskclaim",
  "apex_guessclaim",
  "apex_buy",
  "activity_claimrolluppack",
  "activity_recyclewarorderrewardclaim",
  "system_mysharecallback",
  "gacha_claimstagereward",
  "activity_upgradequenchcarnivallevel",
  "study_unlockskin",
  "club_attack",
  "club_attackmonster",
  "item_consume",
  "task_claimachievement",
  "task_claimdailypoint",
  "task_claimdailyreward",
  "task_claimweekreward",
  "system_claimhangupreward",
  "legion_signin",
  "system_signinreward",
  "mail_claimallattachment",
  "discount_claimreward",
  "card_claimreward",
  "activity_claimweekactreward",
  "activity_claimtaskreward",
  "book_claimpointreward",
  "store_purchase",
  "store_buy",
  "legion_storebuygoods",
  "legacy_claimhangup",
  "legacy_claimgifttask",
  "evotower_fight",
  "evotower_claimlegiontask",
  "evotower_claimorderpassdailyreward",
  "evotower_claimreward",
  "study_claimreward",
  "fight_startareaarena",
  "dungeon_selecthero",
  "bottlehelper_claim",
  "bottlehelper_start",
  "pkroom_appointreward",
  "mergebox_claimmergeprogress",
  "mergebox_claimfreeenergy",
  "system_buygold",
  "gacha_drawreward",
  "collection_claimfreereward",
]);
const resourceIds = new Map<number, ResourceKey>();
for (const [key, value] of Object.entries(itemIds))
  resourceIds.set(value, key as ResourceKey);
resourceIds.set(1016, "nightmare-crystal");
resourceIds.set(1033, "spirit-shell");
resourceIds.set(1034, "fish-pearl");
function identify(rows: ReturnType<typeof parseReceipt>["rewards"]) {
  return (
    rows?.map((row) => ({
      ...row,
      key:
        row.type === 1
          ? "gold"
          : row.type === 2
            ? "diamond"
            : row.type === 52 && row.itemId === 100001
              ? "salty-fish-coin"
              : row.type === 3
                ? (resourceIds.get(row.itemId) ?? null)
                : null,
    })) ?? null
  );
}
const amount = z.int().min(1).max(100);
const packAmount = z.int().min(1).max(SNOW_PACK_LIMIT);
function requested(command: CommandName, payload?: Record<string, unknown>) {
  if (command === "item_openpack")
    return { requestedCount: packAmount.parse(payload?.number), requestedResource: null };
  if (command === "item_openbox")
    return {
      requestedCount: amount.parse(payload?.number),
      requestedResource: resourceIds.get(Number(payload?.itemId)) ?? null,
    };
  if (command === "hero_recruit")
    return {
      requestedCount: amount.parse(payload?.recruitNumber),
      requestedResource: payload?.recruitType === 1 ? "recruit-token" : null,
    };
  if (command === "artifact_lottery")
    return {
      requestedCount: amount.parse(payload?.lotteryNumber),
      requestedResource:
        payload?.type === 1 ? "normal-fishing-rod" : "gold-fishing-rod",
    };
  return { requestedCount: null, requestedResource: null };
}
export function operationBatch(
  db: Db,
  roleId: string,
  run?: { id: string; trigger: "manual" | "schedule" },
  requestId?: string,
) {
  const batchId = run?.id ?? requestId ?? randomUUID();
  let sequence = 0;
  function wrap(send: Send, action: string): Send {
    return async (command, payload) => {
      const arenaWrite = action === "arena" && (command === "presetteam_saveteam" ||
        (command === "arena_getareatarget" && payload?.refresh === true));
      if (!arenaWrite && !tracked.has(command) && !isRoleOperation(command))
        return send(command, payload);
      const seq = ++sequence;
      const request = requested(command, payload);
      const record = (status: "responded" | "unconfirmed", data?: unknown) => {
        const parsed = parseReceipt(data, (request.requestedCount ?? 0) > 10);
        const receipt = CommandReceiptSchema.parse({
          command,
          ...request,
          status,
          rewards: identify(parsed.rewards),
          costs: identify(parsed.costs),
        });
        db.insert(operations)
          .values({
            roleId,
            runId: run?.id ?? null,
            batchId,
            source: run?.trigger ?? "action",
            action,
            sequence: seq,
            createdAt: iso(),
            receipt,
          })
          .run();
      };
      let result: unknown;
      try {
        result = await send(command, payload);
      } catch (error) {
        record("unconfirmed");
        throw error;
      }
      record("responded", result);
      return result;
    };
  }
  return {
    batchId,
    wrap,
    get id() {
      return sequence ? batchId : undefined;
    },
  };
}
