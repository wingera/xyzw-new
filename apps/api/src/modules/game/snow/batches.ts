import { isDeepStrictEqual } from "node:util";
import { and, desc, eq, max } from "drizzle-orm";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { snowBatches as table } from "../../../db/schema/game.js";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../core/time.js";
import { ApiError, conflict, missing } from "../../../core/errors.js";
import type { Definitions } from "../../../config/gameRules.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import { operationBatch } from "../../task-control/operationLogs.js";
import { defaultPaceWait, type PaceWait } from "../battles.js";
import { sample } from "../resources.js";
import { cacheSnowItems, snowAction as action, snowHistory } from "./statistics.js";
import { executeSnow, SnowHalt } from "./execute.js";
import { reconcilePack } from "./packReadback.js";
import { reconcileSnowClaim, observedClaim } from "./reconcile.js";
import { ensureSnowOpen, readSnow } from "./overview.js";
import type { Send } from "../../../core/gameCommand.js";

const match = (id: string, requestId: string) =>
  and(eq(table.roleId, id), eq(table.requestId, requestId));

export function createSnowBatches(
  db: Db,
  tasks: Pick<GameSessions, "withGame">,
  definitions: Definitions,
  reportFailure: () => void,
  wait: PaceWait = defaultPaceWait,
) {
  const running = new Map<
    string,
    {
      batch: c.SnowBatch;
      controller: AbortController;
      wake: AbortController;
      done: Promise<void>;
    }
  >();
  const read = (id: string, requestId?: string) =>
    db
      .select()
      .from(table)
      .where(requestId ? match(id, requestId) : eq(table.roleId, id))
      .orderBy(desc(table.id))
      .limit(1)
      .get()?.snapshot;
  function save(batch: c.SnowBatch) {
    batch.updatedAt = iso();
    const changed = db
      .update(table)
      .set({
        snapshot: c.SnowBatchSchema.parse(batch),
        active: c.snowRunning(batch),
        lastSentAt: batch.lastSentAt,
      })
      .where(match(batch.roleId, batch.input.requestId))
      .run();
    if (!changed.changes) throw missing();
  }
  for (const { snapshot } of db.select().from(table).where(eq(table.active, true)).all())
    save({
      ...snapshot,
      status: "interrupted",
      message: "服务重启，已中断。请核对最后一笔消耗或领取，不会自动重发",
    });

  function start(role: Role, input: c.StartSnowBatch, checkSession: () => void) {
    const prior = read(role.id, input.requestId);
    if (prior) {
      if (!isDeepStrictEqual(prior.input, input)) throw conflict();
      return prior;
    }
    ensureSnowOpen();
    const latest = db
      .select({ at: max(table.lastSentAt) })
      .from(table)
      .where(eq(table.roleId, role.id))
      .get()?.at;
    const batch: c.SnowBatch = {
      roleId: role.id,
      input,
      status: "running",
      completed: 0,
      inFlight: null,
      lastSentAt: null,
      cooldown: read(role.id)?.cooldown,
      createdAt: iso(),
      updatedAt: iso(),
      overview: null,
      message: null,
    };
    const controller = new AbortController();
    const wake = new AbortController();
    const signal = AbortSignal.any([controller.signal, wake.signal]);
    const receipts = operationBatch(db, role.id, undefined, input.requestId);
    return new Promise<c.SnowBatch>((resolve, reject) => {
      let reserved = false;
      const done = tasks
        .withGame(
          role,
          (send) =>
            executeSnow({
              batch,
              definitions,
              checkSession,
              send: receipts.wrap(send, action),
              save: () => save(batch),
              observe: (data) => cacheSnowItems(db, data),
              lastSent: latest ? Date.parse(latest) : 0,
              sample: (data) => {
                sample(db, role.id, data);
              },
              wait: async (ms) => {
                try {
                  await wait(ms, signal);
                } catch (error) {
                  if (!wake.signal.aborted) throw error;
                }
              },
            }).catch((error: unknown) => {
              if (error instanceof SnowHalt) batch.message = error.message;
              throw error;
            }),
          controller.signal,
          {
            onReserved() {
              const snapshot = c.SnowBatchSchema.parse(batch);
              db.insert(table)
                .values({
                  roleId: role.id,
                  requestId: input.requestId,
                  active: true,
                  snapshot,
                })
                .run();
              reserved = true;
              resolve(snapshot);
            },
            onCancel: () => controller.abort(),
          },
        )
        .then(
          () => {
            if (!c.snowRunning(batch)) return;
            batch.status =
              batch.status === "stopping"
                ? "stopped"
                : batch.completed === c.snowSteps(input.plan).length
                  ? "completed"
                  : "stopped";
            save(batch);
          },
          (error: unknown) => {
            if (!reserved) return reject(error);
            batch.status = "interrupted";
            batch.message ??= batch.inFlight
              ? "本组结果待核对，已停止且不会重发。请刷新进度或查看游戏背包"
              : error instanceof ApiError && error.statusCode === 502
                ? error.message
                : "角色连接或登录状态变化，已停止";
            save(batch);
          },
        )
        .catch(() => {
          reportFailure();
          const saved = read(role.id, input.requestId);
          if (saved && c.snowRunning(saved))
            save({ ...saved, status: "interrupted", message: "保存中断，请核对最后一组" });
        })
        .finally(() => {
          if (running.get(role.id)?.batch === batch) running.delete(role.id);
        });
      if (reserved) running.set(role.id, { batch, controller, wake, done });
    });
  }

  async function close() {
    const jobs = [...running.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map((job) => job.done));
  }

  function state(roleId: string) {
    return { roleId, batch: read(roleId) ?? null, ...snowHistory(db, roleId) };
  }

  async function overviewFor(roleId: string, send: Send) {
    const { overview } = await readSnow(roleId, send, definitions);
    const latest = read(roleId);
    if (latest?.packCheck && latest.inFlight) reconcilePack(db, overview);
    const pending = latest?.claims?.at(-1);
    if (pending && !pending.confirmed)
      reconcileSnowClaim(db, observedClaim(overview, pending));
    cacheSnowItems(db, overview);
    return overview;
  }

  function stop(id: string, requestId: string) {
    const job = running.get(id);
    if (job?.batch.input.requestId === requestId && job.batch.status === "running") {
      job.batch.status = "stopping";
      save(job.batch);
      job.wake.abort();
    }
    const batch = read(id, requestId);
    if (!batch) throw missing();
    return batch;
  }
  return { start, state, overviewFor, stop, close };
}
