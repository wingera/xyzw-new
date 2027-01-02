import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { and, eq, isNull, type SQL } from "drizzle-orm";
import type { DailyDefinitions } from "./dailyDefinitions.js";
import { DailyStatusSchema } from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { roles, type Role } from "../../db/schema/roles.js";
import { dailySnapshots, dailyOutcomes } from "../../db/schema/game.js";
import { ApiError, conflict } from "../../core/errors.js";
import { iso } from "../../core/time.js";
import { shanghaiDay } from "../../core/gameCalendar.js";

const snapshot = z.object({
  role: z.object({
    dailyTask: z.object({
      dailyTime: z.int().positive().max(253402300799),
      complete: z
        .record(z.string().regex(/^[1-9]\d{0,4}$/), z.int().min(-1))
        .refine((v) => Object.keys(v).length <= 256),
    }),
  }),
});
// Completion condition numbers are independent of reward IDs. Never infer success from a reservation.
const conditions = [
  [1, "daily.loginOnce", 1],
  [2, "daily.shareOnce", 1],
  [3, "daily.friendGold", 3],
  [4, "daily.recruitEnable", 2],
  [5, "daily.claimHangup5", 5],
  [6, "daily.goldTouch", 3],
  [7, "daily.openBoxes3", 3],
  [12, "daily.blackMarket", 1],
  [13, "daily.arena", 1],
  [14, "daily.collectAnyJar", 1],
] as const;
export function progressToday(data: unknown, now = Date.now()) {
  const state = snapshot.safeParse(data).data?.role.dailyTask;
  if (!state || shanghaiDay(state.dailyTime * 1000) !== shanghaiDay(now))
    return;
  return state.complete;
}
export function saveDailySnapshot(
  db: Db,
  roleId: string,
  data: unknown,
  filter: SQL | undefined,
) {
  const now = Date.now(),
    progress = progressToday(data, now);
  if (
    !progress ||
    !filter ||
    !db.select({ id: roles.id }).from(roles).where(filter).get()
  )
    return;
  const day = shanghaiDay(now);
  const saved = db
    .select()
    .from(dailySnapshots)
    .where(and(eq(dailySnapshots.roleId, roleId), eq(dailySnapshots.day, day)))
    .get();
  const verification =
    saved && isDeepStrictEqual(saved.progress, progress) ? saved.verification : null;
  writeDailySnapshot(db, roleId, day, progress, now, verification);
}
function writeDailySnapshot(
  db: Db,
  roleId: string,
  day: string,
  progress: Record<string, number>,
  now: number,
  verification: (typeof dailySnapshots.$inferSelect)["verification"],
) {
  const update = { progress, updatedAt: iso(now), verification };
  db.insert(dailySnapshots)
    .values({ roleId, day, ...update })
    .onConflictDoUpdate({
      target: [dailySnapshots.roleId, dailySnapshots.day],
      set: update,
    })
    .run();
}
export function refreshDailySnapshot(
  db: Db,
  role: Role,
  day: string,
  data: unknown,
  definitions: DailyDefinitions,
) {
  const now = Date.now();
  if (day !== shanghaiDay(now))
    throw new ApiError(409, "CONFLICT", "上海日期已变更，请刷新当天进度");
  const progress = progressToday(data, now);
  if (!progress)
    throw new ApiError(502, "PROTOCOL_ERROR", "未取得当天任务进度");
  const current = db
    .select({ id: roles.id })
    .from(roles)
    .where(
      and(
        eq(roles.id, role.id),
        eq(roles.userId, role.userId),
        eq(roles.encrypted, role.encrypted),
        eq(roles.server, role.server),
        isNull(roles.deletedAt),
      ),
    )
    .get();
  if (!current) throw conflict();
  const rewards: Record<string, number> = {};
  if (definitions)
    for (const [condition, , target] of conditions) {
      const row = definitions.rows.get(condition);
      if (row?.completeValue === target) rewards[condition] = row.id;
    }
  writeDailySnapshot(
    db,
    role.id,
    day,
    progress,
    now,
    definitions ? { version: definitions.version, rewards } : null,
  );
}
export function recordDailyOutcome(
  db: Db,
  roleId: string,
  day: string,
  key: string,
  status: (typeof dailyOutcomes.$inferInsert)["status"],
  detail: string,
) {
  if (!conditions.some(([, k]) => k === key) || day !== shanghaiDay()) return;
  if (
    !db
      .select({ id: dailySnapshots.roleId })
      .from(dailySnapshots)
      .where(
        and(eq(dailySnapshots.roleId, roleId), eq(dailySnapshots.day, day)),
      )
      .get()
  )
    return;
  const update = { status, detail, updatedAt: iso() };
  db.insert(dailyOutcomes)
    .values({ roleId, day, key, ...update })
    .onConflictDoUpdate({
      target: [dailyOutcomes.roleId, dailyOutcomes.day, dailyOutcomes.key],
      set: update,
    })
    .run();
}
export function dailyStatus(db: Db, id: string, date: string) {
  const outcomes = new Map(
    db
      .select()
      .from(dailyOutcomes)
      .where(and(eq(dailyOutcomes.roleId, id), eq(dailyOutcomes.day, date)))
      .all()
      .map((r) => [r.key, r]),
  );
  const row = db
    .select()
    .from(dailySnapshots)
    .where(and(eq(dailySnapshots.roleId, id), eq(dailySnapshots.day, date)))
    .get();
  const items = row
    ? conditions.map(([condition, key, target]) => {
        const value = row.progress[condition];
        const rewardId = row.verification?.rewards[condition] ?? null;
        const claimed = value === -1;
        const done = claimed || (value !== undefined && value >= target);
        const outcome = outcomes.get(key);
        const hasOutcome = !done && outcome && outcome.status !== "pending";
        const progress = claimed ? null : (value ?? null);
        const claimState = claimed
          ? "claimed"
          : value === undefined
            ? "unknown"
            : !done
              ? "incomplete"
              : rewardId === null
                ? "reached"
                : "claimable";
        const detail = claimed
          ? "已领奖"
          : value === undefined
            ? "进度未知"
            : `${value}/${target}`;
        return {
          key,
          condition,
          rewardId,
          progress,
          target,
          claimState,
          status: done ? "done" : hasOutcome ? outcome.status : "pending",
          updatedAt: hasOutcome ? outcome.updatedAt : row.updatedAt,
          detail: hasOutcome ? `${detail} · ${outcome.detail}` : detail,
        };
      })
    : [];
  return DailyStatusSchema.parse({
    roleId: id,
    date,
    sampledAt: row?.updatedAt ?? null,
    configVersion: row?.verification?.version ?? null,
    items,
  });
}
