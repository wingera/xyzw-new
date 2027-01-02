import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { isNull, and, desc, eq, count, getTableColumns, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { accountRateLimit } from "../../http/rateLimit.js";
import * as c from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { users } from "../../db/schema/auth.js";
import { roles } from "../../db/schema/roles.js";
import { codes, feedback, maintenance } from "../../db/schema/workbench.js";
import { identity } from "../../http/identity.js";
import type { Sessions } from "../../plugins/auth.js";
import { iso } from "../../core/time.js";
import { success, response } from "../../http/response.js";
import { missing, conflict, ApiError } from "../../core/errors.js";
import { hashPassword } from "../../infrastructure/crypto.js";
import {
  activate,
  activateRole,
  generate,
  generateTemporaryPassword,
  publicCode,
  readAccessPolicy,
  updateAccessPolicy,
} from "./accessCodes.js";
import type { ScheduleAdmin } from "../../ports/taskControl.js";
import type { Hub } from "../../realtime/hub.js";

export function adminRoutes(
  instance: FastifyInstance,
  db: Db,
  key: string,
  auth: Sessions,
  tasks: ScheduleAdmin,
  hub: Hub,
  read: () => c.MaintenanceConfig,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const path = "/api/v1/admin",
    headers = c.CsrfHeaderSchema.loose();
  const limited = { rateLimit: { max: 15, timeWindow: "1 minute" } };
  const config = { ...limited, admin: true };
  const bad = () => new ApiError(400, "VALIDATION_ERROR", "请检查提交的数据");
  const listUsers = (filter?: SQL) =>
    db
      .select({
        id: users.id,
        username: users.username,
        email: users.email,
        role: users.role,
        status: users.status,
        mfaEnabled: users.mfaEnabled,
        roleCount: count(roles.id),
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .leftJoin(roles, and(eq(roles.userId, users.id), isNull(roles.deletedAt)))
      .where(filter)
      .groupBy(users.id)
      .orderBy(desc(users.createdAt), desc(users.id))
      .all();
  app.get(
    path + "/users",
    { config, schema: { response: response(c.AdminUserListSchema) } },
    async (req) => success(req, { items: listUsers() }),
  );
  app.post(
    path + "/users/search",
    {
      config: { admin: true, recheckAfterBody: true, ...accountRateLimit(60) },
      schema: {
        headers,
        body: c.AdminUserSearchSchema,
        response: response(c.AdminUserPageSchema),
      },
    },
    async (req) => {
      const { q, before } = req.body;
      const pattern = "%" + q.toLowerCase().replace(/[!%_]/g, "!$&") + "%";
      const where = and(
        q ? or(
          sql`${users.usernameKey} LIKE ${pattern} ESCAPE '!'`,
          sql`${users.email} LIKE ${pattern} ESCAPE '!'`,
        ) : undefined,
        before ? or(
          lt(users.createdAt, before.createdAt),
          and(eq(users.createdAt, before.createdAt), lt(users.id, before.id)),
        ) : undefined,
      );
      const result = db.transaction(() => {
        // Bound the user set before counting active roles for each account.
        const ids = db.select({ id: users.id }).from(users).where(where)
          .orderBy(desc(users.createdAt), desc(users.id))
          .limit(c.ADMIN_USER_PAGE_SIZE + 1);
        const rows = listUsers(inArray(users.id, ids));
        return {
          totalUsers: db.select({ n: count() }).from(users).get()!.n,
          items: rows.slice(0, c.ADMIN_USER_PAGE_SIZE),
          hasMore: rows.length > c.ADMIN_USER_PAGE_SIZE,
        };
      });
      return success(req, result);
    },
  );
  app.patch(
    path + "/users/:userId",
    {
      config,
      schema: {
        headers,
        params: c.AdminUserParamsSchema,
        body: c.UpdateAdminUserRequestSchema,
        response: response(c.AdminUserSummarySchema),
      },
    },
    async (req) => {
      const id = req.params.userId;
      if (identity(req).user.id === id) throw conflict();
      const { role, status } = req.body;
      if (!role && !status) throw bad();
      const row = db.transaction(
        () => {
          const changed = db
            .update(users)
            .set({
              status,
              role,
              ...(role
                ? { vipUntil: null, gameAccessEnabled: role !== "user" }
                : {}),
            })
            .where(eq(users.id, id))
            .run();
          if (!changed.changes) throw missing();
          auth.revokeAll(id);
          return listUsers(eq(users.id, id))[0];
        },
        { behavior: "immediate" },
      );
      if (!row) throw missing();
      tasks.stopAll(id);
      hub.revalidate();
      return success(req, row);
    },
  );
  for (const type of ["invite", "activation"] as const) {
    const url = path + (type === "invite" ? "/invites" : "/activation-codes");
    app.get(
      url,
      { config, schema: { response: response(c.AccessCodeListSchema) } },
      async (req) => {
        const items = db
          .select()
          .from(codes)
          .where(eq(codes.type, type))
          .orderBy(desc(codes.createdAt))
          .all();
        return success(req, { items: items.map(publicCode) });
      },
    );
    app.post(
      url,
      {
        config,
        schema: {
          headers,
          body: c.GenerateAccessCodesRequestSchema,
          response: response(c.AccessCodeListSchema),
        },
      },
      async (req) => {
        if (req.body.type !== type || (type === "invite" && req.body.planDays))
          throw bad();
        return success(req, { items: generate(db, key, req.body) });
      },
    );
    app.post(
      url + "/:codeId/revoke",
      {
        config,
        schema: {
          headers,
          params: c.AccessCodeParamsSchema,
          response: response(c.AccessCodeItemSchema),
        },
      },
      async (req) => {
        const item = db
          .update(codes)
          .set({ status: "revoked" })
          .where(
            and(
              eq(codes.id, req.params.codeId),
              eq(codes.type, type),
              eq(codes.status, "unused"),
            ),
          )
          .returning()
          .get();
        if (!item) throw conflict();
        return success(req, publicCode(item));
      },
    );
  }
  app.post(
    path + "/users/:userId/reset-password",
    {
      config,
      schema: {
        headers,
        params: c.AdminUserParamsSchema,
        response: response(c.AdminResetPasswordResponseSchema),
      },
    },
    async (req) => {
      const id = req.params.userId;
      if (identity(req).user.id === id) throw conflict();
      const temporaryPassword = generateTemporaryPassword();
      const passwordHash = await hashPassword(temporaryPassword);
      db.transaction(
        () => {
          const changed = db
            .update(users)
            .set({ passwordHash })
            .where(eq(users.id, id))
            .run();
          if (!changed.changes) throw missing();
          auth.revokeAll(id);
        },
        { behavior: "immediate" },
      );
      tasks.stopAll(id);
      hub.revalidate();
      return success(req, {
        userId: id,
        temporaryPassword,
        sessionsRevoked: true as const,
      });
    },
  );
  app.get(
    "/api/v1/system/access-policy",
    {
      config: { public: true },
      schema: { response: response(c.AccessPolicySchema) },
    },
    async (req) => success(req, readAccessPolicy(db)),
  );
  app.get(
    path + "/access-policy",
    { config, schema: { response: response(c.AccessPolicySchema) } },
    async (req) => success(req, readAccessPolicy(db)),
  );
  app.put(
    path + "/access-policy",
    {
      config,
      schema: {
        headers,
        body: c.UpdateAccessPolicyRequestSchema,
        response: response(c.AccessPolicySchema),
      },
    },
    async (req) => success(req, updateAccessPolicy(db, req.body)),
  );
  app.post(
    "/api/v1/roles/:roleId/activate",
    {
      config: limited,
      schema: {
        headers,
        params: c.RoleParamsSchema,
        body: c.RedeemActivationRequestSchema,
        response: response(c.RedeemRoleActivationResponseSchema),
      },
    },
    async (req) =>
      success(
        req,
        activateRole(
          db,
          key,
          req.body.code,
          identity(req).user.id,
          req.params.roleId,
        ),
      ),
  );
  app.post(
    "/api/v1/account/activate",
    {
      config: limited,
      schema: {
        headers,
        body: c.RedeemActivationRequestSchema,
        response: response(c.RedeemActivationResponseSchema),
      },
    },
    async (req) =>
      success(req, activate(db, key, req.body.code, identity(req).user.id)),
  );

  const tickets = (owner?: string) =>
    db
      .select({ ...getTableColumns(feedback), username: users.username })
      .from(feedback)
      .innerJoin(users, eq(users.id, feedback.userId))
      .where(owner ? eq(feedback.userId, owner) : undefined)
      .orderBy(desc(feedback.updatedAt))
      .all();
  app.get(
    "/api/v1/feedback",
    { schema: { response: response(c.FeedbackListSchema) } },
    async (req) => success(req, { items: tickets(identity(req).user.id) }),
  );
  app.post(
    "/api/v1/feedback",
    {
      config: limited,
      schema: {
        headers,
        body: c.CreateFeedbackRequestSchema,
        response: response(c.FeedbackTicketSchema),
      },
    },
    async (req) => {
      const { id, username } = identity(req).user;
      const ticket = db
        .insert(feedback)
        .values({
          ...req.body,
          id: randomUUID(),
          userId: id,
          createdAt: iso(),
          updatedAt: iso(),
        })
        .returning()
        .get();
      return success(req, { ...ticket, username });
    },
  );
  app.get(
    path + "/feedback",
    { config, schema: { response: response(c.FeedbackListSchema) } },
    async (req) => success(req, { items: tickets() }),
  );
  app.patch(
    path + "/feedback/:ticketId",
    {
      config,
      schema: {
        headers,
        params: c.FeedbackParamsSchema,
        body: c.ReplyFeedbackRequestSchema,
        response: response(c.FeedbackTicketSchema),
      },
    },
    async (req) => {
      const ticket = db
        .update(feedback)
        .set({ ...req.body, updatedAt: iso() })
        .where(eq(feedback.id, req.params.ticketId))
        .returning()
        .get();
      if (!ticket) throw missing();
      const owner = db
        .select({ username: users.username })
        .from(users)
        .where(eq(users.id, ticket.userId))
        .get();
      if (!owner) throw missing();
      return success(req, { ...ticket, ...owner });
    },
  );
  app.get(
    path + "/maintenance",
    { config, schema: { response: response(c.MaintenanceConfigSchema) } },
    async (req) => success(req, read()),
  );
  app.put(
    path + "/maintenance",
    {
      config,
      schema: {
        headers,
        body: c.UpdateMaintenanceRequestSchema,
        response: response(c.MaintenanceConfigSchema),
      },
    },
    async (req) => {
      const state = { ...req.body, updatedAt: iso() };
      db.update(maintenance)
        .set(state)
        .where(eq(maintenance.id, "global"))
        .run();
      if (state.enabled) tasks.stopAll();
      hub.maintenance(state.enabled, state.message);
      return success(req, state);
    },
  );
  app.get(
    "/api/v1/system/task-schedules",
    {
      config: { public: true },
      schema: { response: response(c.SystemSchedulesSchema) },
    },
    async (req) => success(req, tasks.readSystemSchedules()),
  );
  app.get(
    path + "/system-schedules",
    { config, schema: { response: response(c.SystemSchedulesSchema) } },
    async (req) => success(req, tasks.readSystemSchedules()),
  );
  app.put(
    path + "/system-schedules",
    {
      config,
      schema: {
        headers,
        body: c.UpdateSystemSchedulesRequestSchema,
        response: response(c.SystemSchedulesSchema),
      },
    },
    async (req) =>
      success(
        req,
        tasks.saveSystemSchedules(req.body.items, req.body.switches),
      ),
  );
}
