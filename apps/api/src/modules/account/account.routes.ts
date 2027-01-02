import { and, count, desc, eq, like } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { users, auditLogs, type User } from "../../db/schema/auth.js";
import { profiles, contacts, referrals } from "../../db/schema/account.js";
import { logs, runs } from "../../db/schema/workbench.js";
import type { ScheduleMetrics } from "../../ports/taskControl.js";
import type { Hub } from "../../realtime/hub.js";
import { identity } from "../../http/identity.js";
import { success, response } from "../../http/response.js";
import { missing } from "../../core/errors.js";

export function accountRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: ScheduleMetrics,
  hub: Hub,
  maintenance: () => boolean,
  integrations: c.IntegrationStatus,
  gameCapabilities: c.GameCapabilities,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const headers = c.CsrfHeaderSchema.loose(),
    rateLimit = { max: 20, timeWindow: "1 minute" };
  const admin = { admin: true, rateLimit };
  const profile = (user: User) => {
    const row = db
      .select()
      .from(profiles)
      .where(eq(profiles.userId, user.id))
      .get();
    return c.ProfileSchema.parse({
      ...user,
      displayName: row?.displayName ?? user.username,
      bio: row?.bio ?? "",
    });
  };
  app.get(
    "/api/v1/account/profile",
    { schema: { response: response(c.ProfileSchema) } },
    async (req) => success(req, profile(identity(req).user)),
  );
  app.patch(
    "/api/v1/account/profile",
    {
      config: { rateLimit },
      schema: {
        headers,
        body: c.UpdateProfileSchema,
        response: response(c.ProfileSchema),
      },
    },
    async (req) => {
      const { user } = identity(req);
      const { displayName, bio } = { ...profile(user), ...req.body };
      db.insert(profiles)
        .values({ userId: user.id, displayName, bio })
        .onConflictDoUpdate({
          target: profiles.userId,
          set: { displayName, bio },
        })
        .run();
      return success(req, profile(user));
    },
  );
  app.get(
    "/api/v1/account/security-events",
    { schema: { response: response(c.SecurityEventsSchema) } },
    async (req) => {
      const items = db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.userId, identity(req).user.id),
            like(auditLogs.action, "POST /api/v1/auth/%"),
          ),
        )
        .orderBy(desc(auditLogs.createdAt))
        .limit(100)
        .all();
      return success(req, c.SecurityEventsSchema.parse({ items }));
    },
  );
  app.get(
    "/api/v1/public/referrals/:code",
    {
      config: { public: true, rateLimit },
      schema: {
        params: c.ReferralParamsSchema,
        response: response(c.ReferralStatusSchema),
      },
    },
    async (req) => {
      const match = db
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.usernameKey, req.params.code.toLowerCase()),
            eq(users.status, "active"),
          ),
        )
        .get();
      return success(req, { valid: !!match });
    },
  );
  app.get(
    "/api/v1/referrals/summary",
    { schema: { response: response(c.ReferralSummarySchema) } },
    async (req) => {
      const { user } = identity(req),
        filter = eq(referrals.referrer, user.id);
      const invitedCount =
        db.select({ n: count() }).from(referrals).where(filter).get()?.n ?? 0;
      const items = db
        .select()
        .from(referrals)
        .where(filter)
        .orderBy(desc(referrals.registeredAt))
        .limit(100)
        .all()
        .map(({ convertedAt, registeredAt }) => ({
          convertedAt,
          registeredAt,
          converted: !!convertedAt,
        }));
      return success(req, { referralCode: user.username, invitedCount, items });
    },
  );
  const path = "/api/v1/admin/wechat-contacts";
  app.get(
    "/api/v1/public/wechat-contacts/:slug",
    {
      config: { public: true },
      schema: {
        params: c.ContactParamsSchema,
        response: response(c.ContactSchema),
      },
    },
    async (req) => {
      const row = db
        .select()
        .from(contacts)
        .where(
          and(eq(contacts.slug, req.params.slug), eq(contacts.enabled, true)),
        )
        .get();
      if (!row) throw missing();
      return success(req, row);
    },
  );
  app.get(
    path,
    { config: admin, schema: { response: response(c.ContactsSchema) } },
    async (req) => success(req, { items: db.select().from(contacts).all() }),
  );
  app.put(
    path,
    {
      config: admin,
      schema: {
        headers,
        body: c.ContactsSchema,
        response: response(c.ContactsSchema),
      },
    },
    async (req) => {
      db.transaction(() => {
        db.delete(contacts).run();
        if (req.body.items.length)
          db.insert(contacts).values(req.body.items).run();
      });
      return success(req, req.body);
    },
  );
  app.get(
    "/api/v1/admin/task-logs",
    {
      config: admin,
      schema: {
        querystring: c.TaskRunsQuerySchema,
        response: response(c.AdminTaskLogsSchema),
      },
    },
    async (req) => {
      const rows = db
        .select({ log: logs, roleId: runs.roleId, userId: runs.userId })
        .from(logs)
        .innerJoin(runs, eq(runs.id, logs.runId))
        .where(req.query.roleId ? eq(runs.roleId, req.query.roleId) : undefined)
        .orderBy(desc(logs.createdAt))
        .limit(100)
        .all();
      return success(
        req,
        c.AdminTaskLogsSchema.parse({
          items: rows.map(({ log, ...ids }) => ({ ...log, ...ids })),
        }),
      );
    },
  );
  app.get(
    "/api/v1/admin/system-status",
    {
      config: admin,
      schema: { response: response(c.AdminSystemStatusSchema) },
    },
    async (req) => {
      const total = (status: "queued" | "running") =>
        db
          .select({ n: count() })
          .from(runs)
          .where(eq(runs.status, status))
          .get()?.n ?? 0;
      return success(req, {
        integrations,
        gameCapabilities,
        gameConnections: tasks.gameConnections(),
        database: {
          driver: "sqlite" as const,
          connections: Number(db.$client.open),
        },
        scheduler: {
          ...tasks.stats(),
          queued: total("queued"),
          running: total("running"),
        },
        websocketClients: hub.online(),
        uptimeSeconds: Math.floor(process.uptime()),
        maintenance: maintenance(),
      });
    },
  );
}
