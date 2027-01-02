import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { and, desc, eq } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { duelSeries as table, reports } from "../../../db/schema/game.js";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../core/time.js";
import { ApiError, conflict, missing } from "../../../core/errors.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import { readProfileRoleId } from "../../wechat/direct.js";
import type { Send } from "../../../core/gameCommand.js";
import { readBattleVersion } from "../battles.js";
import { peachLive } from "../gameQueries.js";
import { saveDuelReport } from "../reports.js";

async function checkPeach(
  db: Db,
  role: Role,
  selection: Extract<c.DuelSeries["selection"], { source: "peach" }>,
  send: Send,
) {
  let opponent;
  if (selection.reportId) {
    const row = db
      .select()
      .from(reports)
      .where(
        and(eq(reports.roleId, role.id), eq(reports.id, selection.reportId)),
      )
      .get();
    if (!row) throw missing();
    const report = c.WarReportSchema.parse(row.report);
    if (report.mode !== "peach" || report.date !== selection.date)
      throw conflict();
    opponent = report.opponent;
  } else {
    const current = await peachLive(role.id, send);
    if (current.status !== "available" || current.date !== selection.date)
      throw conflict();
    opponent = current.opponent;
  }
  const ids = new Set(opponent?.members.map((m) => m.id));
  if (
    !opponent ||
    opponent.id !== selection.opponentClubId ||
    selection.targetIds.some((id) => !ids.has(String(id)))
  )
    throw new ApiError(409, "CONFLICT", "蟠桃对手名单已变化，请重新读取");
}

export function createDuelSeries(db: Db, tasks: Pick<GameSessions, "withGame">) {
  const running = new Map<
    string,
    { series: c.DuelSeries; controller: AbortController; done: Promise<void> }
  >();
  const matches = (id: string, requestId: string) =>
    and(eq(table.roleId, id), eq(table.requestId, requestId));
  function read(id: string, requestId: string) {
    return db.select().from(table).where(matches(id, requestId)).get()
      ?.snapshot;
  }
  function save(s: c.DuelSeries) {
    s.updatedAt = iso();
    const snapshot = c.DuelSeriesSchema.parse(s);
    db.update(table)
      .set({ snapshot, active: ["running", "stopping"].includes(s.status) })
      .where(matches(s.roleId, s.requestId))
      .run();
  }
  for (const { snapshot } of db
    .select()
    .from(table)
    .where(eq(table.active, true))
    .all()) {
    save({
      ...snapshot,
      status: "interrupted",
      message: "服务已重启，已保留战报与最后在途目标",
    });
  }
  function start(
    role: Role,
    input: c.StartDuelSeries,
    checkSession: () => void,
  ) {
    const existing = read(role.id, input.requestId);
    if (existing) {
      if (!isDeepStrictEqual(existing.selection, input.selection))
        throw conflict();
      return existing;
    }
    const { selection } = input;
    const targets =
      selection.source === "player"
        ? Array<number>(selection.count).fill(selection.targetId)
        : selection.targetIds;
    const s: c.DuelSeries = {
      roleId: role.id,
      requestId: input.requestId,
      selection,
      status: "running",
      createdAt: iso(),
      updatedAt: iso(),
      rounds: [],
      inFlight: null,
      message: null,
    };
    const controller = new AbortController();
    return new Promise<c.DuelSeries>((resolve, reject) => {
      let reserved = false;
      const done = tasks
        .withGame(
          role,
          async (send) => {
            const selfId = readProfileRoleId(await send("role_getroleinfo"));
            if (
              !selfId ||
              (role.gameRoleId && selfId !== role.gameRoleId) ||
              targets.some((t) => String(t) === selfId)
            )
              throw new ApiError(
                409,
                "CONFLICT",
                "切磋目标或当前角色身份不一致",
              );
            if (selection.source === "peach")
              await checkPeach(db, role, selection, send);
            const version = await readBattleVersion(send);
            for (const targetId of targets) {
              if (s.status === "stopping") break;
              checkSession();
              s.inFlight = targetId;
              save(s);
              const result = await send("fight_startpvp", {
                targetId,
                battleVersion: version,
              });
              const committed = db.transaction(() => {
                const report = saveDuelReport(
                  db,
                  role.id,
                  selfId,
                  targetId,
                  result,
                );
                const next: c.DuelSeries = {
                  ...s,
                  inFlight: null,
                  rounds: [
                    ...s.rounds,
                    {
                      targetId,
                      reportId: report.id,
                      outcome: report.result ?? "unknown",
                      selfDefeated: report.duel?.selfDefeated,
                      opponentDefeated: report.duel?.opponentDefeated,
                    },
                  ],
                };
                save(next);
                return next;
              });
              Object.assign(s, committed);
              if (s.rounds.length < targets.length && s.status === "running")
                await delay(500, undefined, { signal: controller.signal });
            }
            s.status =
              s.rounds.length === targets.length ? "completed" : "stopped";
            save(s);
          },
          controller.signal,
          {
            onReserved() {
              const snapshot = c.DuelSeriesSchema.parse(s);
              db.insert(table)
                .values({
                  roleId: role.id,
                  requestId: s.requestId,
                  snapshot,
                  active: true,
                })
                .run();
              reserved = true;
              resolve(snapshot);
            },
          },
        )
        .catch((error: unknown) => {
          if (!reserved) {
            reject(error);
            return;
          }
          s.status = "interrupted";
          s.message = s.inFlight
            ? "当前场次结果待核对，已停止后续切磋"
            : error instanceof ApiError && error.statusCode === 409
              ? "角色、名单或运行条件已变化，已停止"
              : "连接或战报核对中断，已保留完成的场次";
          save(s);
        })
        .finally(() => {
          if (reserved) running.delete(role.id);
        });
      if (reserved) running.set(role.id, { series: s, controller, done });
    });
  }

  async function close() {
    const jobs = [...running.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map((j) => j.done));
  }

  function latest(roleId: string) {
    return db
      .select()
      .from(table)
      .where(eq(table.roleId, roleId))
      .orderBy(desc(table.id))
      .limit(1)
      .get()?.snapshot ?? null;
  }

  function get(roleId: string, requestId: string) {
    const snapshot = read(roleId, requestId);
    if (!snapshot) throw missing();
    return snapshot;
  }

  function stop(roleId: string, requestId: string) {
    const s = running.get(roleId)?.series;
    if (s?.requestId === requestId && s.status === "running") {
      s.status = "stopping";
      save(s);
    }
    return get(roleId, requestId);
  }
  return { start, latest, get, stop, close };
}
