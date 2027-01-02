import { and, desc, eq } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import type { Role } from "../../../db/schema/roles.js";
import type { Db } from "../../../db/client.js";
import { resourceBatches as table } from "../../../db/schema/game.js";
import { iso } from "../../../core/time.js";
import { conflict, missing } from "../../../core/errors.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import { operationBatch } from "../../task-control/operationLogs.js";
import { readArenaRecords } from "../arena/store.js";
import { hasArenaOptions } from "../arena/targeting.js";
import { defaultPaceWait, type PaceWait } from "../battles.js";
import {
  appendBatchLog,
  executeResourceBatch,
  newResourceBatch,
} from "./resourceBatchExecution.js";

const active = (batch: c.ResourceBatch) =>
  batch.status === "running" || batch.status === "stopping";
function saveBatch(db: Db, batch: c.ResourceBatch) {
  batch.version++;
  batch.updatedAt = iso(Math.max(Date.now(), Date.parse(batch.updatedAt)));
  db.update(table)
    .set({
      active: active(batch),
      snapshot: c.ResourceBatchSchema.parse(batch),
    })
    .where(eq(table.batchId, batch.batchId))
    .run();
}
function finishBatch(
  db: Db,
  batch: c.ResourceBatch,
  reason: c.ResourceBatchReason | null,
) {
  batch.reason = reason;
  batch.status = !reason
    ? "completed"
    : reason === "user_stop"
      ? "stopped"
      : "failed";
  saveBatch(db, batch);
}
// Never manufacture a successful fight or return an unconfirmed write to
// the remaining count. Use the last validated, durable snapshot as-is.
function interruptSnapshot(db: Db, batch: c.ResourceBatch) {
  if (batch.action.actionId === "arena")
    appendBatchLog(
      batch,
      "批次已中断，已发送但未核实的场次请查战报，未发送场次不会自动续打。",
    );
  finishBatch(db, batch, "interrupted");
  return batch;
}
// A previous process may have stopped after sending but before recording the result.
export function interruptAbandonedBatches(db: Db) {
  for (const row of db.select().from(table).where(eq(table.active, true)).all())
    interruptSnapshot(db, c.ResourceBatchSchema.parse(row.snapshot));
}

export function resourceBatchService(
  db: Db,
  tasks: Pick<GameSessions, "withGame">,
  reportFailure: () => void,
  wait: PaceWait = defaultPaceWait,
) {
  const running = new Map<
    string,
    {
      batch: c.ResourceBatch;
      controller: AbortController;
      wake: AbortController;
      done: Promise<void>;
    }
  >();
  const save = (batch: c.ResourceBatch) => saveBatch(db, batch);
  function finish(
    batch: c.ResourceBatch,
    reason: c.ResourceBatchReason | null,
  ) {
    try {
      finishBatch(db, batch, reason);
    } catch {
      // The executor can fail while applying a readback. Retrying that same
      // invalid object would leave the last running snapshot locked forever.
      const saved = read(batch.roleId, batch.batchId);
      if (active(saved)) interruptSnapshot(db, saved);
      reportFailure();
    }
  }
  interruptAbandonedBatches(db);

  function lookup(roleId: string, requestId?: string) {
    const row = db
      .select()
      .from(table)
      .where(
        and(
          eq(table.roleId, roleId),
          requestId ? eq(table.requestId, requestId) : undefined,
        ),
      )
      .orderBy(desc(table.id))
      .limit(1)
      .get();
    return row ? c.ResourceBatchSchema.parse(row.snapshot) : null;
  }
  function read(roleId: string, batchId: string) {
    const row = db
      .select()
      .from(table)
      .where(and(eq(table.roleId, roleId), eq(table.batchId, batchId)))
      .get();
    if (!row) throw missing();
    return c.ResourceBatchSchema.parse(row.snapshot);
  }
  function start(role: Role, input: c.ResourceBatchStart) {
    const existing = lookup(role.id, input.requestId);
    if (existing) {
      if (!c.matchesResourceBatchAction(existing.action, input.action))
        throw conflict();
      return existing;
    }
    if (input.action.actionId === "monthly.fill" && input.action.monthEnd &&
      input.action.monthEnd.date !== c.monthlyPeriodAt(Date.now()).date)
      throw conflict();
    const receipts = operationBatch(db, role.id);
    const batch = newResourceBatch(role.id, receipts.batchId, input);
    const { batchId } = batch;
    const controller = new AbortController();
    const wake = new AbortController();
    const pacing = AbortSignal.any([controller.signal, wake.signal]);
    const pause: PaceWait = async (ms) => {
      try {
        await wait(ms, pacing);
      } catch (error) {
        if (!wake.signal.aborted) throw error;
      }
    };
    const action = input.action;
    const history = hasArenaOptions(action)
      ? readArenaRecords(db, role.id).items
      : [];
    // While a temporary team may be active, an orderly shutdown must let the
    // same authorized session finish restoration. No reconnect or fight retry.
    const restoring =
      (action.actionId === "monthly.fill" || action.actionId === "arena") &&
      action.teamId !== undefined;
    const transport = restoring ? new AbortController() : controller;
    let forceClose: NodeJS.Timeout | undefined;
    if (restoring)
      controller.signal.addEventListener(
        "abort",
        () => {
          // Bound draining one in-flight command plus the save and readback.
          forceClose = setTimeout(() => transport.abort(), 31000).unref();
        },
        { once: true },
      );
    return new Promise<c.ResourceBatch>((resolve, reject) => {
      let reserved = false;
      const done = tasks
        .withGame(
          role,
          (send) =>
            executeResourceBatch(
              receipts.wrap(send, input.action.actionId),
              batch,
              () => save(batch),
              controller.signal,
              pause,
              { selfId: role.gameRoleId, history },
            ),
          transport.signal,
          {
            onCancel: (until) => {
              if (until && action.actionId === "arena")
                appendBatchLog(
                  batch,
                  "检测到其他设备登录，本轮已中断。请等待防顶号冷却结束后手动开始。",
                );
              controller.abort();
            },
            onReserved: () => {
              const snapshot = c.ResourceBatchSchema.parse(batch);
              db.insert(table)
                .values({
                  roleId: role.id,
                  requestId: input.requestId,
                  batchId,
                  active: true,
                  snapshot,
                })
                .run();
              reserved = true;
              resolve(snapshot);
            },
          },
        )
        .then(
          (reason) =>
            finish(
              batch,
              controller.signal.aborted && reason !== "lineup_unconfirmed"
                ? "interrupted"
                : reason,
            ),
          (error) => {
            if (!reserved) reject(error);
            else
              finish(
                batch,
                controller.signal.aborted ? "interrupted" : "upstream_error",
              );
          },
        )
        .catch(reportFailure)
        .finally(() => {
          clearTimeout(forceClose);
          running.delete(batchId);
        });
      if (reserved) running.set(batchId, { batch, controller, wake, done });
    });
  }
  function stop(roleId: string, batchId: string) {
    const snapshot = read(roleId, batchId);
    if (!active(snapshot)) return snapshot;
    const job = running.get(batchId);
    // This service owns every running batch in the single API process.
    // An orphan can't drain; make stop idempotent even during cooldown.
    if (!job) return interruptSnapshot(db, snapshot);
    if (snapshot.status === "stopping") return snapshot;
    snapshot.status = "stopping";
    save(snapshot);
    job.batch.status = "stopping";
    job.batch.version = snapshot.version;
    job.batch.updatedAt = snapshot.updatedAt;
    // Interrupt only the gap between groups. Never abort a fight readback
    // or the same-session restoration of a temporary formation.
    job.wake.abort();
    return snapshot;
  }
  async function settled(roleId: string, batchId: string) {
    await running.get(batchId)?.done;
    return read(roleId, batchId);
  }
  function abort(roleId: string, batchId: string) {
    const job = running.get(batchId);
    if (job?.batch.roleId === roleId) job.controller.abort();
  }
  async function close() {
    const jobs = [...running.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map((job) => job.done));
  }
  return { lookup, read, start, stop, settled, abort, close };
}
