import { randomUUID } from "node:crypto";
import { and, count, desc, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { templates } from "../../db/schema/workbench.js";
import { identity } from "../../plugins/auth.js";
import { iso } from "../../core/time.js";
import { ApiError, missing } from "../../core/errors.js";
import { success, response } from "../../http/response.js";
import { validateCron } from "../../scheduler/schedules/cron.js";

function summary(row: typeof templates.$inferSelect): c.RoleTaskTemplate {
  const { id, name, values, schedule, updatedAt } = row;
  return { id, name, values, schedule: schedule ?? undefined, updatedAt };
}

function snapshot(schedule: c.UpdateTaskTemplate["schedule"]) {
  if (!schedule) return null;
  return { ...schedule, cronExpression: validateCron(schedule.cronExpression) };
}

export function templateRoutes(instance: FastifyInstance, db: Db) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const path = "/api/v1/tasks/templates";
  const params = c.TaskTemplateParamsSchema;
  const headers = c.CsrfHeaderSchema.loose();
  const config = { rateLimit: { max: 60, timeWindow: "1 minute" } };
  const owned = (userId: string, id: string) =>
    and(eq(templates.userId, userId), eq(templates.id, id));
  app.get(
    path,
    { schema: { response: response(c.TaskTemplateListSchema) } },
    async (req) => {
      const items = db
        .select()
        .from(templates)
        .where(eq(templates.userId, identity(req).user.id))
        .orderBy(desc(templates.updatedAt), desc(templates.id))
        .all()
        .map(summary);
      return success(req, { items });
    },
  );
  app.post(
    path,
    {
      config,
      schema: {
        headers,
        body: c.CreateTaskTemplateSchema,
        response: response(c.RoleTaskTemplateSchema),
      },
    },
    async (req) => {
      const userId = identity(req).user.id;
      const { name, values, schedule } = req.body;
      const created = db.transaction(
        () => {
          const total = db
            .select({ total: count() })
            .from(templates)
            .where(eq(templates.userId, userId))
            .get();
          if (total && total.total >= c.TASK_TEMPLATE_LIMIT)
            throw new ApiError(409, "CONFLICT", "任务模板已达上限");
          return db
            .insert(templates)
            .values({
              id: randomUUID(),
              userId,
              name,
              values,
              schedule: snapshot(schedule),
              updatedAt: iso(),
            })
            .returning()
            .get();
        },
        { behavior: "immediate" },
      );
      return success(req, summary(created));
    },
  );
  app.patch(
    path + "/:id",
    {
      config,
      schema: {
        headers,
        params,
        body: c.UpdateTaskTemplateSchema,
        response: response(c.RoleTaskTemplateSchema),
      },
    },
    async (req) => {
      const filter = owned(identity(req).user.id, req.params.id);
      const { name, values, schedule, expectedUpdatedAt } = req.body;
      const updated = db.transaction(
        () => {
          const current = db.select().from(templates).where(filter).get();
          if (!current) throw missing();
          if (expectedUpdatedAt && expectedUpdatedAt !== current.updatedAt)
            throw new ApiError(409, "CONFLICT", "模板已更新，请刷新后再编辑");
          return db
            .update(templates)
            .set({
              name,
              values,
              schedule: schedule === undefined ? undefined : snapshot(schedule),
              updatedAt: iso(
                Math.max(Date.now(), Date.parse(current.updatedAt) + 1),
              ),
            })
            .where(filter)
            .returning()
            .get();
        },
        { behavior: "immediate" },
      );
      return success(req, summary(updated));
    },
  );
  app.delete(
    path + "/:id",
    {
      config,
      schema: {
        headers,
        params,
        response: response(c.TaskTemplateDeleteSchema),
      },
    },
    async (req) => {
      if (
        !db
          .delete(templates)
          .where(owned(identity(req).user.id, req.params.id))
          .run().changes
      )
        throw missing();
      return success(req, { deleted: true as const });
    },
  );
}
