import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { lineupRestores as table, lineups } from "../../../db/schema/game.js";
import { identity } from "../../../http/identity.js";
import type { Sessions } from "../../../plugins/auth.js";
import { iso } from "../../../core/time.js";
import { accountRateLimit } from "../../../http/rateLimit.js";
import { ApiError, conflict, missing } from "../../../core/errors.js";
import { success, response } from "../../../http/response.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import type { Send } from "../../../core/gameCommand.js";
import type { PaceWait } from "../battles.js";
import { paceLineup } from "./pace.js";
import { checkRestoreIdentity, fullLineupPreview, runFullLineup } from "./fullLineup.js";
import { lineupAssetIdentity, readLineupAssets } from "./lineupAssets.js";
import { reserveGrowth } from "./growthBudget.js";
import { checkExchange, checkExchangeUnload } from "./exchanges.js";
import { stale } from "./lineupReview.js";
import { fingerprint } from "../operations/inspection.js";
import type { OperationRulesLoader } from "../operations/rules.js";
import type { createOperationService } from "../operations/service.js";

export function fullLineupRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: GameSessions,
  auth: Sessions,
  operations: ReturnType<typeof createOperationService>,
  load: OperationRulesLoader,
  wait?: PaceWait,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const root = "/api/v1/game/roles/:roleId/lineups";
  const headers = c.CsrfHeaderSchema.loose();
  const config = { ...accountRateLimit(12), recheckAfterBody: true };
  const running = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  const previews = new Map<
    string,
    { hash: string; family: string; expires: number }
  >();
  const where = (roleId: string, id: string) =>
    and(eq(table.roleId, roleId), eq(table.requestId, id));
  function save(r: c.FullLineupReceipt) {
    r.updatedAt = iso();
    db.update(table)
      .set({
        receipt: c.FullLineupReceiptSchema.parse(r),
        active: r.status === "running",
      })
      .where(where(r.roleId, r.requestId))
      .run();
  }
  for (const { receipt } of db
    .select()
    .from(table)
    .where(eq(table.active, true))
    .all())
    save({
      ...receipt,
      status: "interrupted",
      message: "服务重启，已保留中断位置，请先核对实时阵容",
    });
  function context(
    req: FastifyRequest & { params: { roleId: string; id: string } },
    version: string,
  ) {
    const caller = identity(req);
    const role = tasks.role(caller.user.id, req.params.roleId);
    const filter = and(
      eq(lineups.roleId, role.id),
      eq(lineups.id, req.params.id),
    );
    const get = () => db.select().from(lineups).where(filter).get()?.preset;
    const preset = get();
    if (!preset) throw missing();
    if (!preset.snapshot?.heroes.length || preset.updatedAt !== version)
      throw stale("需要重新读取已采集的阵容");
    const target = {
      roleId: role.id,
      id: preset.id,
      updatedAt: version,
      snapshot: preset.snapshot,
    };
    function recheck() {
      const active = auth.current(req);
      if (
        active.user.id !== role.userId ||
        active.session.family !== caller.session.family ||
        get()?.updatedAt !== version
      )
        throw conflict();
    }
    return {
      role,
      target,
      actor: { role, family: caller.session.family, recheck },
    };
  }
  app.post(
    root + "/:id/restore/preview",
    {
      config,
      schema: {
        params: c.LineupParamsSchema,
        headers,
        body: c.LineupPreviewRequestSchema,
        response: response(c.FullLineupPreviewSchema),
      },
    },
    async (req, reply) => {
      const { role, target, actor } = context(req, req.body.expectedUpdatedAt);
      const controller = new AbortController();
      const cancel = () => {
        if (!reply.raw.writableFinished) controller.abort();
      };
      reply.raw.once("close", cancel);
      try {
        const result = await tasks.withGame(
          role,
          async (send) => {
            const observation = await readLineupAssets(send);
            const { preview } = await fullLineupPreview(target, observation, send, load);
            actor.recheck();
            return preview;
          },
          controller.signal,
        );
        for (const [id, preview] of previews)
          if (preview.expires <= Date.now()) previews.delete(id);
        if (previews.size >= 2000 && !previews.has(role.id))
          throw new ApiError(429, "RATE_LIMITED", "待确认预览过多，请稍后再试");
        previews.set(role.id, {
          hash: result.previewHash,
          family: actor.family,
          expires: Date.now() + 120_000,
        });
        return success(req, result);
      } finally {
        reply.raw.off("close", cancel);
      }
    },
  );
  app.post(
    root + "/:id/restore",
    {
      config,
      schema: {
        params: c.LineupParamsSchema,
        headers,
        body: c.ConfirmFullLineupSchema,
        response: response(c.FullLineupReceiptSchema),
      },
    },
    async (req) => {
      const { roleId, id } = req.params;
      tasks.role(identity(req).user.id, roleId);
      const input = req.body;
      const signature = fingerprint([id, input.updatedAt, input.previewHash]);
      const old = db
        .select()
        .from(table)
        .where(where(roleId, input.requestId))
        .get();
      if (old) {
        if (old.signature !== signature) throw conflict();
        return success(req, old.receipt);
      }
      const { target, actor, role } = context(req, input.updatedAt);
      const prepared = previews.get(roleId);
      if (
        !prepared ||
        prepared.hash !== input.previewHash ||
        prepared.family !== actor.family ||
        prepared.expires <= Date.now()
      )
        throw stale("整套阵容预览已过期，请重新核对");
      const controller = new AbortController();
      const r: c.FullLineupReceipt = {
        roleId,
        lineupId: id,
        requestId: input.requestId,
        updatedAt: iso(),
        status: "running",
        stages: [],
        pending: null,
        message: null,
      };
      const accepted = await new Promise<c.FullLineupReceipt>(
        (resolve, reject) => {
          let reserved = false;
          const done = tasks
            .withGame(
              role,
              async (raw) => {
                const send = paceLineup(async (name, body) => {
                  actor.recheck();
                  const result = await raw(name, body);
                  // Nested operations and placement have their own reads.
                  // Keep those bound to the host captured by this snapshot.
                  if (name === "role_getroleinfo")
                    checkRestoreIdentity(target, lineupAssetIdentity(result));
                  return result;
                }, controller.signal, wait, "restore");
                const obs = await readLineupAssets(send);
                const { preview, budget, pairs } = await fullLineupPreview(target, obs, send, load);
                if (
                  preview.previewHash !== input.previewHash ||
                  prepared.expires <= Date.now()
                )
                  throw stale("卡槽或资产已变化，请重新预览");
                r.stages = preview.stages.map((s) => ({
                  stage: s.stage,
                  status: "waiting",
                  writes: 0,
                }));
                save(r);
                await runFullLineup(
                  target,
                  send,
                  obs,
                  preview.stages.map((s) => s.stage),
                  pairs,
                  load,
                  async (operation, markPending, pair) => {
                    let reserved = false;
                    const connect = <T>(work: (s: Send) => Promise<T>) =>
                      work(async (name, body) => {
                        const result = await send(name, body);
                        if (pair && !reserved && name === "role_getroleinfo") {
                          const preset = pair.basic ? await send("presetteam_getinfo") : undefined;
                          checkExchange(pair, result, preset);
                        }
                        return result;
                      });
                    const quote = await operations.preview(
                      actor,
                      operation,
                      connect,
                    );
                    if (quote.status !== "ready") throw stale(quote.message);
                    if (!pairs.length && operation.kind === "artifact.unload") {
                      // A fresh preview after a partial application can have
                      // only an unload left. Do not remove a different fish.
                      const approved = obs.role?.heroes?.[operation.heroId]?.artifactId;
                      const current = quote.changes.find(c => c.key === "hero.artifact")?.before;
                      if (!approved || approved < 1 || current !== String(approved))
                        throw stale("鱼灵与本次预览不一致，已停止卸载，请重新核对");
                    }
                    checkExchangeUnload(pairs, quote);
                    reserveGrowth(budget, quote);
                    const receipt = await operations.execute(
                      actor,
                      c.confirmGameOperation(quote, true),
                      connect,
                      () => {
                        markPending();
                        reserved = true;
                      },
                    );
                    if (receipt.status !== "confirmed")
                      throw stale("该阶段的游戏回执需要核对");
                  },
                  (stage, pending, verified) => {
                    const row = r.stages.find((s) => s.stage === stage)!;
                    if (r.pending && pending === null) row.writes++;
                    r.pending = pending;
                    row.status = verified ? "verified" : "running";
                    save(r);
                  },
                );
                r.status = "applied";
                save(r);
              },
              controller.signal,
              {
                onCancel: () => controller.abort(),
                onReserved() {
                  db.insert(table)
                    .values({
                      roleId,
                      requestId: r.requestId,
                      signature,
                      active: true,
                      receipt: r,
                    })
                    .run();
                  previews.delete(roleId);
                  reserved = true;
                  resolve(c.FullLineupReceiptSchema.parse(r));
                },
              },
            )
            .catch((error: unknown) => {
              if (!reserved) {
                reject(error);
                return;
              }
              r.status =
                r.pending || r.stages.some((s) => s.writes)
                  ? "interrupted"
                  : "rejected";
              r.message =
                error instanceof ApiError
                  ? error.message
                  : "无法核实恢复条件或游戏回执";
              save(r);
            })
            .finally(() => {
              if (reserved) running.delete(roleId);
            });
          if (reserved) running.set(roleId, { controller, done });
        },
      );
      return success(req, accepted);
    },
  );
  app.get(
    root + "/restores/:requestId",
    {
      schema: {
        params: c.RoleRequestParamsSchema,
        response: response(c.FullLineupReceiptSchema),
      },
    },
    async (req) => {
      const role = tasks.role(identity(req).user.id, req.params.roleId);
      const row = db
        .select()
        .from(table)
        .where(where(role.id, req.params.requestId))
        .get();
      if (!row) throw missing();
      return success(req, row.receipt);
    },
  );
  app.addHook("onClose", async () => {
    previews.clear();
    const jobs = [...running.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.allSettled(jobs.map((j) => j.done));
  });
}
