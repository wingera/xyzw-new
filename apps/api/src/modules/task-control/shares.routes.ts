import { randomBytes, randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, lte } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { users } from "../../db/schema/auth.js";
import { taskShares } from "../../db/schema/persistence.js";
import { identity } from "../../http/identity.js";
import { iso } from "../../core/time.js";
import { accountRateLimit } from "../../http/rateLimit.js";
import { ApiError, missing } from "../../core/errors.js";
import { success, response } from "../../http/response.js";
import { digest } from "../../infrastructure/crypto.js";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generateCode() {
  return Array.from(randomBytes(10), (v) => alphabet[v & 31]).join("");
}
function summary(row: typeof taskShares.$inferSelect) {
  return {
    id: row.id,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    keyCount: Object.keys(row.values).length,
  };
}
export function shareRoutes(instance: FastifyInstance, db: Db, secret: string) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const path = "/api/v1/tasks/shares",
    headers = c.CsrfHeaderSchema.loose();
  const byCode = (code: string) => digest(secret, "task-share:" + code);
  const config = { ...accountRateLimit(10), recheckAfterBody: true };
  app.get(
    path,
    {
      config: accountRateLimit(30),
      schema: { response: response(c.TaskShareListSchema) },
    },
    async (req) => {
      const items = db
        .select()
        .from(taskShares)
        .where(
          and(
            eq(taskShares.userId, identity(req).user.id),
            gt(taskShares.expiresAt, iso()),
          ),
        )
        .orderBy(desc(taskShares.createdAt), desc(taskShares.id))
        .limit(c.TASK_SHARE_LIMIT)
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
        body: c.CreateTaskShareSchema,
        response: response(c.CreatedTaskShareSchema),
      },
    },
    async (req) => {
      const userId = identity(req).user.id;
      const item = db.transaction(
        () => {
          const now = Date.now(),
            createdAt = iso(now);
          db.delete(taskShares)
            .where(
              and(
                eq(taskShares.userId, userId),
                lte(taskShares.expiresAt, createdAt),
              ),
            )
            .run();
          const total = db
            .select({ n: count() })
            .from(taskShares)
            .where(eq(taskShares.userId, userId))
            .get()!.n;
          if (total >= c.TASK_SHARE_LIMIT)
            throw new ApiError(
              409,
              "CONFLICT",
              "有效分享已达上限，请先撤销不再使用的分享",
            );
          for (let i = 0; i < 3; i++) {
            const code = generateCode();
            const row = db
              .insert(taskShares)
              .values({
                id: randomUUID(),
                userId,
                codeDigest: byCode(code),
                values: req.body.values,
                createdAt,
                expiresAt: iso(now + req.body.expiresInHours * 3600000),
              })
              .onConflictDoNothing({ target: taskShares.codeDigest })
              .returning()
              .get();
            if (row) return { ...summary(row), code };
          }
          throw new ApiError(503, "INTERNAL_ERROR", "暂时无法生成分享码");
        },
        { behavior: "immediate" },
      );
      return success(req, item);
    },
  );
  app.post(
    path + "/preview",
    {
      config: { ...accountRateLimit(12), recheckAfterBody: true },
      schema: {
        headers,
        body: c.TaskSharePreviewRequestSchema,
        response: response(c.TaskSharePreviewSchema),
      },
    },
    async (req) => {
      const now = iso();
      const item = db
        .select({ values: taskShares.values, expiresAt: taskShares.expiresAt })
        .from(taskShares)
        .innerJoin(users, eq(users.id, taskShares.userId))
        .where(
          and(
            eq(users.status, "active"),
            eq(taskShares.codeDigest, byCode(req.body.code)),
            gt(taskShares.expiresAt, now),
            lte(taskShares.createdAt, now),
          ),
        )
        .get();
      if (!item) throw missing();
      return success(req, c.TaskSharePreviewSchema.parse(item));
    },
  );
  app.delete(
    path + "/:id",
    {
      config: accountRateLimit(30),
      schema: {
        headers,
        params: c.TaskTemplateParamsSchema,
        response: response(c.TaskShareRevokeSchema),
      },
    },
    async (req) => {
      const removed = db
        .delete(taskShares)
        .where(
          and(
            eq(taskShares.userId, identity(req).user.id),
            eq(taskShares.id, req.params.id),
            gt(taskShares.expiresAt, iso()),
          ),
        )
        .run().changes;
      if (!removed) throw missing();
      return success(req, { revoked: true as const });
    },
  );
}
