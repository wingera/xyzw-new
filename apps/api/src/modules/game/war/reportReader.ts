import { isNull, and, desc, eq, gte, lt } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import { reports } from "../../../db/schema/game.js";
import { roles } from "../../../db/schema/roles.js";
import type { Db } from "../../../db/client.js";
import { iso } from "../../../core/time.js";
import { missing } from "../../../core/errors.js";
import { withSaltKillDeathRatios } from "../reports.js";
import { monthlyReports } from "./warMonthly.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import type { z } from "zod";

// All report reads join the current owner and exclude soft-deleted roles.
// A UUID or a saved battle report alone is never proof of access.
export function createReportReader(db: Db, roleByOwner: GameSessions["role"]) {
  const visible = (owner: string) =>
    db
      .select({ report: reports.report })
      .from(reports)
      .innerJoin(
        roles,
        and(
          eq(roles.id, reports.roleId),
          eq(roles.userId, owner),
          isNull(roles.deletedAt),
        ),
      );

  function duel(owner: string, roleId: string, reportId: string) {
    const row = visible(owner)
      .where(
        and(
          eq(reports.id, reportId),
          eq(reports.roleId, roleId),
          eq(reports.mode, "duel"),
        ),
      )
      .get();
    const parsed = c.MatchReportSchema.safeParse(row?.report);
    if (
      !parsed.success ||
      parsed.data.id !== reportId ||
      parsed.data.roleId !== roleId ||
      parsed.data.mode !== "duel"
    )
      throw missing();
    return parsed.data;
  }

  function peach(owner: string, roleId: string, reportId: string) {
    return visible(owner)
      .where(and(eq(reports.id, reportId), eq(reports.roleId, roleId), eq(reports.mode, "peach")))
      .get()?.report;
  }

  function list(owner: string, query: z.infer<typeof c.ReportQuerySchema>) {
    const id = query.roleId;
    if (id) roleByOwner(owner, id);
    return {
      items: visible(owner)
        .where(
          and(
            id ? eq(reports.roleId, id) : undefined,
            query.mode ? eq(reports.mode, query.mode) : undefined,
          ),
        )
        .orderBy(desc(reports.foughtAt), desc(reports.id))
        .limit(100)
        .all()
        .map(({ report }) =>
          c.ReportListItemSchema.parse(withSaltKillDeathRatios(report, false)),
        ),
    };
  }

  function monthly(owner: string, query: c.MonthlyReportsQuery) {
    const { month, mode, roleId } = query;
    roleByOwner(owner, roleId);
    const start = Date.parse(month + "-01T00:00:00+08:00");
    const [year, num] = month.split("-").map(Number);
    const end = Date.UTC(year!, num!, 1) - 8 * 3600000;
    const rows = visible(owner)
      .where(
        and(
          eq(reports.roleId, roleId),
          eq(reports.mode, mode),
          gte(reports.foughtAt, iso(start)),
          lt(reports.foughtAt, iso(end)),
        ),
      )
      .orderBy(reports.foughtAt)
      .all();
    return monthlyReports(query, rows.map((r) => r.report));
  }

  function one(owner: string, id: string) {
    const row = visible(owner)
      .where(eq(reports.id, id))
      .get();
    if (!row) throw missing();
    return withSaltKillDeathRatios(row.report);
  }

  return { duel, peach, list, monthly, one };
}
