import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import { readOperationLogs, dayFilter, logPage } from "./operationLogs.js";
import { isNull, and, eq, desc, count } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { configs, runs, logs } from "../../db/schema/workbench.js";
import { roles } from "../../db/schema/roles.js";
import type { Scheduler } from "../../scheduler/tasks.js";
import { identity } from "../../plugins/auth.js";
import { dailyDefinitions } from "./dailyDefinitions.js";
import type { HttpTransport } from "../../infrastructure/transport.js";
import { dailyStatus, refreshDailySnapshot } from "./dailyStatus.js";
import { shanghaiDay } from "../game/reports.js";
import {
  success,
  missing,
  conflict,
  ApiError,
} from "../../plugins/errorHandler.js";
import { response } from "../auth/auth.routes.js";
import { templateRoutes } from "./templates.routes.js";

export function taskRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: Scheduler,
  transport?: HttpTransport,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  templateRoutes(instance, db);
  const definitions = dailyDefinitions(transport);
  const path = "/api/v1/tasks",
    params = c.RoleParamsSchema,
    headers = c.CsrfHeaderSchema.loose();
  const config = { rateLimit: { max: 30, timeWindow: "1 minute" } };
  const dailyPath = path + "/roles/:roleId/daily-status";
  app.get(
    dailyPath,
    {
      config,
      exposeHeadRoute: false,
      schema: {
        params,
        querystring: c.DailyStatusSnapshotQuerySchema,
        response: response(c.DailyStatusSchema),
      },
    },
    async (req) => {
      const role = tasks.role(identity(req).user.id, req.params.roleId);
      return success(
        req,
        dailyStatus(db, role.id, req.query.date ?? shanghaiDay()),
      );
    },
  );
  app.post(
    dailyPath + "/refresh",
    {
      config: { ...config, recheckAfterBody: true },
      schema: {
        params,
        headers,
        body: c.DailyStatusRefreshRequestSchema.optional(),
        response: response(c.DailyStatusSchema),
      },
    },
    async (req, reply) => {
      const role = tasks.role(identity(req).user.id, req.params.roleId);
      const today = shanghaiDay();
      const date = req.body?.date ?? today;
      if (date !== today)
        throw new ApiError(400, "VALIDATION_ERROR", "只能刷新当天进度");
      const controller = new AbortController();
      const cancel = () => {
        if (!reply.raw.writableFinished) controller.abort();
      };
      reply.raw.once("close", cancel);
      try {
        if (reply.raw.destroyed) throw conflict();
        await tasks.withGame(
          role,
          async (send, _enter, connectedRole) => {
            const config = req.body?.verifyRewards
              ? await definitions(send)
              : null;
            if (date !== shanghaiDay())
              throw new ApiError(
                409, "CONFLICT", "上海日期已变更，请刷新当天进度",
              );
            const data = await send("role_getroleinfo");
            refreshDailySnapshot(db, connectedRole(), date, data, config);
          },
          controller.signal,
          { skipDailySnapshot: true },
        );
      } finally {
        reply.raw.off("close", cancel);
      }
      return success(req, dailyStatus(db, role.id, date));
    },
  );
  app.get(
    path + "/configs",
    { schema: { response: response(c.TaskConfigListSchema) } },
    async (req) => {
      const rows = db
        .select({ config: configs, roleName: roles.name })
        .from(configs)
        .innerJoin(roles, eq(roles.id, configs.roleId))
        .where(
          and(eq(roles.userId, identity(req).user.id), isNull(roles.deletedAt)),
        )
        .all();
      return success(req, {
        items: rows.map(({ config, roleName }) => ({ ...config, roleName })),
      });
    },
  );
  app.put(
    path + "/configs/:roleId",
    {
      config,
      schema: {
        headers,
        params,
        body: c.UpdateTaskScheduleRequestSchema,
        response: response(c.TaskScheduleConfigSchema),
      },
    },
    async (req) =>
      success(
        req,
        tasks.save(
          tasks.role(identity(req).user.id, req.params.roleId),
          req.body,
        ),
      ),
  );
  app.post(
    path + "/:roleId/run",
    {
      config,
      schema: {
        headers,
        params,
        body: c.TriggerTaskRunRequestSchema.optional(),
        response: response(c.TaskRunSummarySchema),
      },
    },
    async (req) =>
      success(
        req,
        c.TaskRunSummarySchema.parse(
          tasks.start(
            tasks.role(identity(req).user.id, req.params.roleId),
            "manual",
            req.body?.modules,
          ),
        ),
      ),
  );
  app.post(
    path + "/:roleId/stop",
    {
      config,
      schema: { headers, params, response: response(c.StopTaskResponseSchema) },
    },
    async (req) =>
      success(req, {
        stopped: tasks.stop(
          tasks.role(identity(req).user.id, req.params.roleId).id,
        ),
      }),
  );
  app.get(
    path + "/roles/:roleId/operation-logs",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        params,
        querystring: c.OperationLogsQuerySchema,
        response: response(c.OperationLogsSchema),
      },
    },
    async (req) =>
      success(
        req,
        readOperationLogs(
          db,
          tasks.role(identity(req).user.id, req.params.roleId),
          req.query,
        ),
      ),
  );
  app.get(
    path + "/runs",
    {
      schema: {
        querystring: c.TaskRunsQuerySchema,
        response: response(c.TaskRunListSchema),
      },
    },
    async (req) => {
      const { roleId, date, page, pageSize, status } = req.query;
      const where = and(
        eq(runs.userId, identity(req).user.id),
        roleId ? eq(runs.roleId, roleId) : undefined,
        dayFilter(runs.startedAt, date),
        status ? eq(runs.status, status) : undefined,
      );
      const pageResult = db.transaction(() => {
        const pagination =
          page || pageSize || date || status
            ? logPage(
                req.query,
                db.select({ n: count() }).from(runs).where(where).get()!.n,
              )
            : undefined;
        const items = db
          .select()
          .from(runs)
          .where(where)
          .orderBy(desc(runs.startedAt), desc(runs.id))
          .limit(pagination?.pageSize ?? 100)
          .offset(pagination ? (pagination.page - 1) * pagination.pageSize : 0)
          .all();
        return {
          items,
          ...(pagination && {
            roleId: roleId ?? null,
            date: date ?? null,
            ...(status && { status }),
            pagination,
          }),
        };
      });
      return success(req, pageResult);
    },
  );
  app.get(
    path + "/runs/:runId/logs",
    {
      schema: {
        params: c.TaskRunParamsSchema,
        querystring: c.TaskLogsQuerySchema,
        response: response(c.TaskLogListSchema),
      },
    },
    async (req) => {
      const { runId } = req.params;
      const { roleId, date, page, pageSize } = req.query;
      const run = db
        .select({ roleId: runs.roleId })
        .from(runs)
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.userId, identity(req).user.id),
            roleId ? eq(runs.roleId, roleId) : undefined,
          ),
        )
        .get();
      if (!run) throw missing();
      const where = and(eq(logs.runId, runId), dayFilter(logs.createdAt, date));
      const total = db.select({ n: count() }).from(logs).where(where).get()!.n;
      const pagination =
        page || pageSize || date
          ? logPage(req.query, total)
          : total > 100 ? logPage(req.query, total, 100) : undefined;
      const query = db
        .select({
          id: logs.id,
          runId: logs.runId,
          level: logs.level,
          message: logs.message,
          createdAt: logs.createdAt,
        })
        .from(logs)
        .where(where)
        .orderBy(logs.position, logs.id);
      const items = query
        .limit(pagination?.pageSize ?? 100)
        .offset(pagination ? (pagination.page - 1) * pagination.pageSize : 0)
        .all();
      return success(req, {
        items,
        ...(pagination && {
          roleId: run.roleId,
          runId,
          date: date ?? null,
          pagination,
        }),
      });
    },
  );
}
