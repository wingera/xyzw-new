import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import { readResourceLogs, operationBatch } from "../task-control/operationLogs.js";
import { samples } from "../../db/schema/game.js";
import type { Db } from "../../db/client.js";
import { iso } from "../../core/time.js";
import { success, response } from "../../http/response.js";
import { conflict, ApiError } from "../../core/errors.js";
import { gameAccess, gameRouteOptions } from "./sessions/interactive.http.js";
import { shanghaiDay } from "../../core/gameCalendar.js";
import { saltMap } from "./reports.js";
import { arenaRoutes } from "./arena/arena.routes.js";
import type { Scheduler } from "../../scheduler/tasks.js";
import { readPushLineups, savePushLineups, previewPushLineups } from "./pushLineups.js";
import { readPushLogs } from "./pushLogs.js";
import { readCampStrategy, saveCampStrategy } from "./campStrategy.js";
import { previewStrategy } from "../../scheduler/campStrategy.js";
import { previewCamp } from "../../scheduler/camp.js";
import { resourceBatchService } from "./resources/resourceBatches.js";
import { verifyBatch } from "./resources/resourceBatchExecution.js";
import { lastResources, sample } from "./resources.js";
import { action } from "./actions.js";
import type { PaceWait } from "./battles.js";
import { monthlyPeriod, monthlyStatus } from "./monthly.js";
import type { GameSessions } from "../../ports/gameSession.js";
import { lineupRoutes } from "./lineups/lineups.routes.js";
import { playerRoutes, type PlayerAccess } from "./h5/player.routes.js";
import { queryRoutes } from "./war/queries.routes.js";

export function gameRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: GameSessions & PlayerAccess & Pick<Scheduler, "pushStatus" | "pushSnapshot">,
  options: { secureCookies?: boolean; wait?: PaceWait } = {},
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const { base, headers, params, config } = gameRouteOptions();
  const access = gameAccess(tasks);
  const { own, interactive } = access;
  arenaRoutes(instance, db, access);
  const batches = resourceBatchService(
    db, tasks, () => app.log.error("资源批次终态写入失败"), options.wait,
  );
  app.addHook("onClose", batches.close);
  const collection = base + "/resource-batches";
  const batchPath = collection + "/:batchId";
  const batchResponse = response(c.ResourceBatchSchema);
  const control = {
    params: c.ResourceBatchParamsSchema,
    headers,
    body: c.ResourceBatchControlSchema,
  };
  app.post(
    collection,
    {
      bodyLimit: 160 * 1024,
      config: { ...config, recheckAfterBody: true },
      schema: {
        params,
        headers,
        body: c.ResourceBatchStartSchema,
        response: batchResponse,
      },
    },
    async (req) => success(req, await batches.start(own(req), req.body)),
  );
  app.get(
    collection,
    {
      schema: {
        params,
        querystring: c.ResourceBatchQuerySchema,
        response: response(c.ResourceBatchLookupSchema),
      },
    },
    async (req) => {
      const roleId = own(req).id;
      return success(req, {
        roleId,
        batch: batches.lookup(roleId, req.query.requestId),
      });
    },
  );
  app.get(
    batchPath,
    {
      schema: { params: c.ResourceBatchParamsSchema, response: batchResponse },
    },
    async (req) => success(req, batches.read(own(req).id, req.params.batchId)),
  );
  app.post(
    batchPath + "/stop",
    {
      config,
      schema: { ...control, response: batchResponse },
    },
    async (req) => success(req, batches.stop(own(req).id, req.params.batchId)),
  );
  app.post(
    batchPath + "/verify",
    {
      config,
      schema: {
        ...control,
        response: response(c.ResourceBatchVerificationSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const batch = batches.read(role.id, req.params.batchId);
      if (batch.status === "running" || batch.status === "stopping")
        throw conflict();
      return success(
        req,
        await interactive(reply, role, (send) => verifyBatch(send, batch)),
      );
    },
  );
  app.get(
    base + "/resources",
    {
      config,
      schema: { params, response: response(c.ResourcesSchema.nullable()) },
    },
    async (req) => {
      const role = own(req);
      const row = db
        .select()
        .from(samples)
        .where(eq(samples.roleId, role.id))
        .get();
      return success(req, lastResources(row ?? null));
    },
  );
  app.post(
    base + "/resources/refresh",
    {
      config: { ...config, recheckAfterBody: true },
      schema: {
        params,
        headers,
        body: c.ResourcesRefreshRequestSchema.optional(),
        response: response(c.ResourcesSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, async (send) =>
          sample(db, role.id, await send("role_getroleinfo")),
        ),
      );
    },
  );
  app.get(
    base + "/resource-logs",
    {
      schema: {
        params,
        querystring: c.ResourceLogsQuerySchema,
        response: response(c.ResourceLogsSchema),
      },
    },
    async (req) => success(req, readResourceLogs(db, own(req).id, req.query)),
  );
  lineupRoutes(instance, db, access, options.wait);
  playerRoutes(instance, db, own, tasks, options.secureCookies);
  const strategyPath = base + "/camp/strategy";
  app.get(
    strategyPath,
    { schema: { params, response: response(c.CampStrategyRecordSchema) } },
    async (req) => success(req, readCampStrategy(db, own(req))),
  );
  app.put(
    strategyPath,
    {
      config,
      schema: {
        params,
        headers,
        body: c.UpdateCampStrategySchema,
        response: response(c.CampStrategyRecordSchema),
      },
    },
    async (req) => success(req, saveCampStrategy(db, own(req), req.body)),
  );
  app.post(
    strategyPath + "/preview",
    {
      config,
      schema: {
        params,
        headers,
        body: c.CampStrategyPreviewRequestSchema,
        response: response(c.CampStrategyPreviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const result = await previewStrategy(role.id, req.body.strategy, (work) =>
        interactive(reply, role, async (send) =>
          work(await send("club_getinfo"), (targetId) =>
            send("club_gettargetteam", { targetId }),
          ),
        ),
      );
      return success(req, result);
    },
  );
  app.post(
    base + "/camp/preview",
    {
      config,
      schema: {
        params,
        headers,
        body: c.CampPreviewRequestSchema,
        response: response(c.CampPreviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const result = await previewCamp(
        role.id,
        req.body.reserveCount ?? 0,
        () => interactive(reply, role, (send) => send("club_getinfo")),
      );
      return success(req, result);
    },
  );
  const pushPath = base + "/push/lineups";
  app.get(
    pushPath,
    { schema: { params, response: response(c.PushLineupRecordSchema) } },
    async (req) => success(req, readPushLineups(db, own(req))),
  );
  app.put(
    pushPath,
    {
      config,
      schema: {
        params,
        headers,
        body: c.UpdatePushLineupsSchema,
        response: response(c.PushLineupRecordSchema),
      },
    },
    async (req) => success(req, savePushLineups(db, own(req), req.body)),
  );
  app.post(
    pushPath + "/preview",
    {
      config,
      schema: {
        params,
        headers,
        body: c.PushLineupPreviewRequestSchema,
        response: response(c.PushLineupPreviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, (send) =>
          previewPushLineups(role.id, req.body.lineups, send),
        ),
      );
    },
  );
  app.get(
    base + "/push/logs",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        params,
        querystring: c.PushLogsQuerySchema,
        response: response(c.PushLogsSchema),
      },
    },
    async (req) => success(req, readPushLogs(db, own(req), req.query)),
  );
  app.get(
    base + "/push/status",
    { schema: { params, response: response(c.PushStatusSchema) } },
    async (req) =>
      success(req, c.PushStatusSchema.parse(tasks.pushSnapshot(own(req)))),
  );
  async function legacyResourceAction(
    reply: FastifyReply,
    role: ReturnType<typeof own>,
    input: c.ResourceAction,
  ) {
    if (input.actionId === "monthly.fill" && !input.fish && !input.arena)
      return {
        ...(await interactive(reply, role, monthlyStatus)),
        completed: { fish: 0, arena: 0 },
      };
    if (reply.raw.destroyed) throw conflict();
    const { batchId } = await batches.start(role, {
      requestId: randomUUID(),
      action: input,
    });
    const stopOnClose = () => {
      if (!reply.raw.writableFinished) batches.abort(role.id, batchId);
    };
    reply.raw.once("close", stopOnClose);
    let batch: c.ResourceBatch;
    try {
      if (reply.raw.destroyed) stopOnClose();
      batch = await batches.settled(role.id, batchId);
    } finally {
      reply.raw.off("close", stopOnClose);
    }
    const reason = batch.reason;
    const monthlyStop = c.MonthlyStopSchema.safeParse(reason);
    if (
      input.actionId === "monthly.fill" &&
      batch.progress &&
      (batch.status === "completed" || monthlyStop.success)
    ) {
      const initialPeriod = monthlyPeriod(Date.parse(batch.startedAt));
      const currentPeriod = monthlyPeriod();
      return {
        batchId,
        period: currentPeriod.date === initialPeriod.date
          ? currentPeriod
          : initialPeriod,
        progress: batch.progress,
        completed: {
          fish: batch.lines.find((line) => line.key === "normal-fishing-rod")
            ?.completed ?? 0,
          arena: batch.lines.find((line) => line.key === "arena-ticket")
            ?.completed ?? 0,
        },
        stoppedReason: monthlyStop.success ? monthlyStop.data : undefined,
      };
    }
    if (batch.status === "completed" || reason === "no_eligible_target")
      return {
        batchId,
        count: batch.lines[0]!.completed,
        ...(reason === "no_eligible_target" && { arenaStopped: reason }),
      };
    const stateConflict =
      reason === "arena_closed" ||
      reason === "insufficient_balance" ||
      reason === "period_changed";
    throw new ApiError(
      stateConflict ? 409 : 502,
      stateConflict ? "CONFLICT" : "PROTOCOL_ERROR",
      "资源批次已停止，请核对执行结果",
      [{ batchId, reason }],
    );
  }
  app.post(
    base + "/actions",
    {
      config,
      schema: {
        headers,
        params,
        body: c.RoleActionSchema,
        response: response(c.ActionResponseSchema),
      },
    },
    async (req, reply) => {
      const role = own(req),
        { actionId } = req.body;
      if ("date" in req.body && req.body.date && req.body.date > shanghaiDay())
        throw new ApiError(400, "VALIDATION_ERROR", "战报日期不能晚于今天");
      const input = req.body;
      if (
        input.actionId === "chest" ||
        input.actionId === "fish" ||
        input.actionId === "recruit" ||
        input.actionId === "arena" ||
        input.actionId === "monthly.fill"
      ) {
        const result = await legacyResourceAction(reply, role, input);
        return success(req, {
          actionId,
          executedAt: iso(),
          ...result,
        });
      }
      const state =
        actionId === "level" ? tasks.pushStatus(role, "level") : undefined;
      const batch = operationBatch(db, role.id);
      const result = state?.running
        ? state
        : actionId === "push.start" ||
            actionId === "push.logs" ||
            actionId === "push.stop"
          ? tasks.pushStatus(role, actionId)
          : await interactive(reply, role, async (send, enter) => {
              if (input.actionId === "salt.map") return saltMap(send, enter);
              return action(db, role.id, input, batch.wrap(send, actionId));
            });
      return success(req, {
        actionId,
        executedAt: iso(),
        ...(batch.id && { batchId: batch.id }),
        ...state,
        ...result,
      });
    },
  );
  queryRoutes(instance, db, access, tasks.role);
}
