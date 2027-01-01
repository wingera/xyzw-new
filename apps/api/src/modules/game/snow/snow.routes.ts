import { isDeepStrictEqual } from "node:util";
import { and, desc, eq, max } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { operations, snowBatches as table } from "../../../db/schema/game.js";
import type { Role } from "../../../db/schema/roles.js";
import { identity, iso, type Sessions } from "../../../plugins/auth.js";
import { ApiError, conflict, missing, success } from "../../../plugins/errorHandler.js";
import { accountRateLimit } from "../../../plugins/security.js";
import type { Definitions } from "../../../scheduler/automation/definitions.js";
import type { Scheduler } from "../../../scheduler/tasks.js";
import { response } from "../../auth/auth.routes.js";
import { operationBatch } from "../../task-control/operationLogs.js";
import { defaultPaceWait, type PaceWait } from "../battles.js";
import { sample } from "../resources.js";
import { gameAccess } from "../sessions/interactive.js";
import { claimGains } from "./returns.js";
import { executeSnow, SnowHalt } from "./execute.js";
import { ensureSnowOpen, readSnow } from "./overview.js";

const action = "snow." + c.SNOW_EVENT.id;
const match = (id: string, requestId: string) =>
  and(eq(table.roleId, id), eq(table.requestId, requestId));

function recentLogs(db: Db, roleId: string): c.SnowLog[] {
  const rows = db
    .select({
      id: operations.id,
      createdAt: operations.createdAt,
      sequence: operations.sequence,
      receipt: operations.receipt,
      batch: table.snapshot,
    })
    .from(operations)
    .innerJoin(
      table,
      and(eq(table.requestId, operations.batchId), eq(table.roleId, operations.roleId)),
    )
    .where(and(eq(operations.roleId, roleId), eq(operations.action, action)))
    .orderBy(desc(operations.id))
    .limit(50)
    .all();
  return rows.map(({ id, createdAt, receipt, sequence, batch }) => {
    const { plan } = batch.input;
    const step = c.snowSteps(plan)[sequence - 1]!;
    return c.SnowLogSchema.parse({
      id,
      createdAt,
      key: step.key,
      count: step.count,
      confirmed: sequence <= batch.completed,
      rejectedCode: sequence === batch.completed + 1 ? batch.rejectedCode : undefined,
      rewards:
        step.key === "box-points" && sequence <= batch.completed
          ? claimGains(step)
          : receipt.rewards,
    });
  });
}

export function snowRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: Scheduler,
  auth: Sessions,
  definitions: Definitions,
  wait: PaceWait = defaultPaceWait,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const { own, interactive } = gameAccess(tasks);
  const base = "/api/v1/game/roles/:roleId/snow";
  const headers = c.CsrfHeaderSchema.loose();
  const route = { params: c.RoleParamsSchema, querystring: c.SnowEmptySchema };
  const config = { ...accountRateLimit(12), recheckAfterBody: true };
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
      message: "服务重启，已中断。请核对最后一组，不会自动重发",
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
            batch.status =
              batch.completed === c.snowSteps(input.plan).length ? "completed" : "stopped";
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
          app.log.error("活动批次终态保存失败");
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

  app.addHook("onClose", async () => {
    const jobs = [...running.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map((job) => job.done));
  });
  app.get(
    base,
    {
      config: accountRateLimit(90),
      schema: { ...route, response: response(c.SnowStateSchema) },
    },
    async (req) => {
      const roleId = own(req).id;
      return success(req, { roleId, batch: read(roleId) ?? null, logs: recentLogs(db, roleId) });
    },
  );
  app.post(
    base + "/overview",
    {
      config,
      schema: {
        ...route,
        headers,
        body: c.SnowEmptySchema,
        response: response(c.SnowOverviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      ensureSnowOpen();
      return success(
        req,
        await interactive(
          reply,
          role,
          async (send) => (await readSnow(role.id, send, definitions)).overview,
        ),
      );
    },
  );
  app.post(
    base + "/batches",
    {
      config,
      schema: {
        ...route,
        headers,
        body: c.StartSnowBatchSchema,
        response: response(c.SnowBatchSchema),
      },
    },
    async (req) => {
      const role = own(req);
      const caller = identity(req);
      return success(
        req,
        await start(role, req.body, () => {
          const current = auth.current(req);
          if (current.user.id !== role.userId || current.session.family !== caller.session.family)
            throw conflict();
        }),
      );
    },
  );
  app.post(
    base + "/batches/:requestId/stop",
    {
      config: { ...accountRateLimit(20), recheckAfterBody: true },
      schema: {
        ...route,
        headers,
        params: c.RoleRequestParamsSchema,
        body: c.SnowEmptySchema,
        response: response(c.SnowBatchSchema),
      },
    },
    async (req) => {
      const id = own(req).id;
      const job = running.get(id);
      if (job?.batch.input.requestId === req.params.requestId && job.batch.status === "running") {
        job.batch.status = "stopping";
        save(job.batch);
        job.wake.abort();
      }
      const batch = read(id, req.params.requestId);
      if (!batch) throw missing();
      return success(req, batch);
    },
  );
}
