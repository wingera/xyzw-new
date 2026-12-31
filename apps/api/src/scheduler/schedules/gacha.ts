import { and, eq, gte, isNull, like, lt } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { dailyActions } from "../../db/schema/game.js";
import { logs, runs } from "../../db/schema/workbench.js";
import { shanghaiDay } from "../../modules/game/reports.js";
import { iso } from "../../plugins/auth.js";
import { scheduleLogPrefix } from "./plan.js";

export const gachaKey = "event.gachaWorkshop";
export const gachaCheckTime = "15 12 * * *";

// A failed run alone cannot authorize a draw. Restrict the extra check to
// the exact scheduled scope and minute, including after a process restart.
// The live role settings and official free allowance are checked separately.
export function missedGachaRoles(db: Db, at: Date) {
  const day = shanghaiDay(at.getTime());
  const ids = new Set<string>();
  if (day !== shanghaiDay()) return ids;
  const start = Date.parse(day + "T08:00:00+08:00");
  const rows = db.select({ id: runs.roleId, message: logs.message })
    .from(runs)
    .innerJoin(logs, eq(logs.runId, runs.id))
    .leftJoin(dailyActions, and(
      eq(dailyActions.roleId, runs.roleId),
      eq(dailyActions.key, gachaKey),
      eq(dailyActions.day, day.replaceAll("-", "/")),
    ))
    .where(and(
      eq(runs.trigger, "schedule"), eq(runs.status, "failed"),
      gte(runs.startedAt, iso(start)), lt(runs.startedAt, iso(start + 60_000)),
      eq(logs.level, "info"), like(logs.message, scheduleLogPrefix + "%"),
      isNull(dailyActions.roleId),
    )).all();
  for (const { id, message } of rows)
    if (message.slice(scheduleLogPrefix.length).split("、").includes(gachaKey)) ids.add(id);
  return ids;
}
