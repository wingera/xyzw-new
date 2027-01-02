import { encodeCsv } from "./csv.js";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import {
  PushLogEntrySchema,
  PUSH_LOG_CATEGORY_LABELS as labels,
  type PushLogEntry,
  type PushLogsQuery,
  type PushLogs,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import type { Role } from "../../db/schema/roles.js";
import { runs, logs } from "../../db/schema/workbench.js";
import { missing } from "../../core/errors.js";
const shanghaiTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
export function pushCsv(items: PushLogEntry[]) {
  const rows = [
    ["序号", "时间（UTC）", "类别", "级别", "日志内容", "关卡"],
    ...items.map((r, i) => [
      i + 1,
      r.createdAt,
      labels[r.category],
      r.level,
      r.message,
      r.stage,
    ]),
  ];
  return encodeCsv(rows);
}
export function readPushLogs(
  db: Db,
  role: Pick<Role, "id" | "userId">,
  query: PushLogsQuery,
): PushLogs {
  const run = db
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.hasPush, true),
        eq(runs.userId, role.userId),
        eq(runs.roleId, role.id),
        query.runId ? eq(runs.id, query.runId) : undefined,
      ),
    )
    .orderBy(desc(runs.startedAt), desc(runs.id))
    .get();
  if (!run && query.runId) throw missing();
  const rows = run
    ? db
        .select({
          id: logs.id,
          runId: logs.runId,
          level: logs.level,
          createdAt: logs.createdAt,
          message: logs.message,
          category: logs.pushCategory,
          stage: logs.pushStage,
        })
        .from(logs)
        .where(and(eq(logs.runId, run.id), isNotNull(logs.pushCategory)))
        .orderBy(desc(logs.position))
        .limit(101)
        .all()
    : [];
  const keyword = query.keyword?.toLowerCase();
  const items = rows
    .slice(0, 100)
    .map((row) => PushLogEntrySchema.parse(row))
    .filter((row) => {
      if (
        query.category &&
        query.category !== "all" &&
        query.category !== row.category
      )
        return false;
      if (
        row.category === "detail" &&
        query.detail !== "true" &&
        query.category !== "detail"
      )
        return false;
      return (
        !keyword ||
        [
          row.message,
          labels[row.category],
          row.category,
          row.category === "detail" ? "详细日志" : "",
          row.createdAt,
          shanghaiTime.format(new Date(row.createdAt)),
          row.stage ?? "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(keyword)
      );
    });
  if (query.order === "asc") items.reverse();
  return {
    roleId: role.id,
    runId: run?.id ?? null,
    items,
    csv: query.includeCsv === "true" ? pushCsv(items) : null,
    truncated: rows.length > 100,
  };
}
