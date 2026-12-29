import { and, eq, gte, lt, ne } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { dailyActions } from "../../db/schema/game.js";
import { gameDate } from "../../modules/game/actions.js";
import { shanghaiDay } from "../../modules/game/reports.js";
import { midnight } from "./definitions.js";
import { weekStart } from "./inspect.js";

type Period = "day" | "week";
const monday = (day: string) =>
  shanghaiDay(weekStart(midnight(day))).replaceAll("-", "/");

export function attempted(
  db: Db,
  roleId: string,
  key: string,
  day: string,
  period: Period = "day",
) {
  return !!db
    .select({ key: dailyActions.key })
    .from(dailyActions)
    .where(
      and(
        eq(dailyActions.roleId, roleId),
        eq(dailyActions.key, key),
        period === "week"
          ? gte(dailyActions.day, monday(day))
          : eq(dailyActions.day, day),
      ),
    )
    .get();
}
export function reserveOnce(
  db: Db,
  roleId: string,
  key: string,
  day: string,
  period: Period = "day",
) {
  if (day !== gameDate()) return false;
  return (
    db
      .insert(dailyActions)
      .values({ roleId, key, day })
      .onConflictDoUpdate({
        target: [dailyActions.roleId, dailyActions.key],
        set: { day },
        // Keep the actual attempt date. A weekly claim can replace only
        // a row from before this Shanghai Monday, even across processes.
        setWhere:
          period === "week"
            ? lt(dailyActions.day, monday(day))
            : ne(dailyActions.day, day),
      })
      .run().changes === 1
  );
}
