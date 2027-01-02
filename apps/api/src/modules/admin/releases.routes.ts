import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, asc, count, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { users } from "../../db/schema/auth.js";
import { notifications, releases } from "../../db/schema/persistence.js";
import { identity } from "../../http/identity.js";
import { iso } from "../../core/time.js";
import { accountRateLimit } from "../../http/rateLimit.js";
import { conflict, missing } from "../../core/errors.js";
import { success, response } from "../../http/response.js";
import type { Hub } from "../../realtime/hub.js";

type Release = typeof releases.$inferSelect;
const revision = (row: Release) => row.updatedAt ?? row.publishedAt;
const published = (row: Release) =>
  c.ChangelogEntrySchema.parse({ ...row, updatedAt: revision(row) });
const publicOrder = [
  desc(releases.pinned),
  desc(releases.publishedAt),
  desc(releases.id),
];
function managed(db: Db, rows: Release[]) {
  if (!rows.length) return [];
  const counts = db
    .select({
      releaseId: notifications.releaseId,
      recipients: count(),
      readCount: count(notifications.readAt),
      confirmedCount: count(notifications.confirmedAt),
    })
    .from(notifications)
    .where(
      inArray(
        notifications.releaseId,
        rows.map((r) => r.id),
      ),
    )
    .groupBy(notifications.releaseId)
    .all();
  const totals = new Map(counts.map((row) => [row.releaseId, row]));
  return rows.map((r) => {
    const n = totals.get(r.id);
    return c.ManagedReleaseSchema.parse({
      ...r,
      updatedAt: revision(r),
      recipients: n?.recipients ?? 0,
      readCount: n?.readCount ?? 0,
      confirmedCount: n?.confirmedCount ?? 0,
    });
  });
}
export function releaseRoutes(instance: FastifyInstance, db: Db, hub: Hub) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const headers = c.CsrfHeaderSchema.loose();
  const params = c.NotificationParamsSchema.strict();
  const admin = "/api/v1/admin/changelog";
  const query = { admin: true, auditRead: true, ...accountRateLimit(30) };
  const mutation = {
    admin: true,
    recheckAfterBody: true,
    ...accountRateLimit(15),
  };
  function get(id: string, includeWithdrawn = false) {
    const row = db
      .select()
      .from(releases)
      .where(
        and(
          eq(releases.id, id),
          includeWithdrawn ? undefined : isNull(releases.withdrawnAt),
        ),
      )
      .get();
    if (!row) throw missing();
    return row;
  }
  for (const name of ["announcements", "changelogs"]) {
    app.get(
      "/api/v1/system/" + name,
      {
        config: { public: true },
        schema: { response: response(c.ChangelogListSchema) },
      },
      async (req) => {
        const items = db
          .select()
          .from(releases)
          .where(
            and(
              isNull(releases.withdrawnAt),
              name === "announcements"
                ? eq(releases.announce, true)
                : undefined,
            ),
          )
          .orderBy(...publicOrder)
          .limit(100)
          .all()
          .map(published);
        return success(req, { items });
      },
    );
  }
  app.post(
    admin + "/broadcast",
    {
      config: { ...mutation, ...accountRateLimit(5) },
      schema: {
        headers,
        body: c.BroadcastRequestSchema,
        response: response(c.ChangelogEntrySchema),
      },
    },
    async (req) => {
      const publishedAt = iso();
      const entry = db.transaction(
        () => {
          const row = db
            .insert(releases)
            .values({
              announce: true,
              ...req.body,
              id: randomUUID(),
              publishedAt,
              updatedAt: publishedAt,
            })
            .returning()
            .get();
          const recipients = db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.status, "active"))
            .all();
          for (let i = 0; i < recipients.length; i += 500)
            db.insert(notifications)
              .values(
                recipients
                  .slice(i, i + 500)
                  .map(({ id }) => ({ userId: id, releaseId: row.id })),
              )
              .run();
          return published(row);
        },
        { behavior: "immediate" },
      );
      hub.notify(entry.id, entry.title, entry.publishedAt);
      return success(req, entry);
    },
  );
  app.get(
    admin,
    {
      config: query,
      schema: { response: response(c.ManagedReleaseListSchema) },
    },
    async (req) => {
      const rows = db
        .select()
        .from(releases)
        .orderBy(desc(releases.publishedAt), desc(releases.id))
        .limit(100)
        .all();
      return success(req, { items: managed(db, rows) });
    },
  );
  function change(
    id: string,
    expected: string,
    patch: Partial<
      Pick<
        Release,
        | "version"
        | "title"
        | "summary"
        | "highlights"
        | "confirmationRequired"
        | "pinned"
        | "announce"
        | "withdrawnAt"
      >
    >,
  ) {
    return db.transaction(
      () => {
        const row = get(id);
        if (revision(row) !== expected) throw conflict();
        const updatedAt = iso(Math.max(Date.now(), Date.parse(expected) + 1));
        const contentChanged = (
          [
            "version",
            "title",
            "summary",
            "highlights",
            "confirmationRequired",
          ] as const
        ).some(
          (k) => patch[k] !== undefined && !isDeepStrictEqual(patch[k], row[k]),
        );
        const next = db
          .update(releases)
          .set({ ...patch, updatedAt })
          .where(eq(releases.id, id))
          .returning()
          .get();
        if (contentChanged)
          db.update(notifications)
            .set({ readAt: null, confirmedAt: null })
            .where(eq(notifications.releaseId, id))
            .run();
        return managed(db, [next])[0]!;
      },
      { behavior: "immediate" },
    );
  }
  app.patch(
    admin + "/:id",
    {
      config: mutation,
      schema: {
        headers,
        params,
        body: c.EditReleaseSchema,
        response: response(c.ManagedReleaseSchema),
      },
    },
    async (req) => {
      const { expectedUpdatedAt, ...patch } = req.body;
      return success(req, change(req.params.id, expectedUpdatedAt, patch));
    },
  );
  app.post(
    admin + "/:id/withdraw",
    {
      config: mutation,
      schema: {
        headers,
        params,
        body: c.ReleaseVersionSchema,
        response: response(c.ManagedReleaseSchema),
      },
    },
    async (req) =>
      success(
        req,
        change(req.params.id, req.body.expectedUpdatedAt, {
          withdrawnAt: iso(),
          pinned: false,
        }),
      ),
  );
  app.get(
    admin + "/:id/confirmations",
    {
      config: query,
      schema: {
        params,
        querystring: c.ConfirmationQuerySchema,
        response: response(c.NotificationConfirmationListSchema),
      },
    },
    async (req) => {
      const row = get(req.params.id, true);
      const rows = db
        .select({
          userId: notifications.userId,
          readAt: notifications.readAt,
          confirmedAt: notifications.confirmedAt,
        })
        .from(notifications)
        .where(
          and(
            eq(notifications.releaseId, row.id),
            req.query.cursor
              ? gt(notifications.userId, req.query.cursor)
              : undefined,
          ),
        )
        .orderBy(asc(notifications.userId))
        .limit(101)
        .all();
      const items = rows.slice(0, 100);
      return success(req, {
        id: row.id,
        updatedAt: revision(row),
        items,
        nextCursor: rows.length > 100 ? items[99]!.userId : null,
      });
    },
  );
  const path = "/api/v1/account/notifications";
  function list(owner: string, id?: string) {
    return db
      .select({
        release: releases,
        readAt: notifications.readAt,
        confirmedAt: notifications.confirmedAt,
      })
      .from(notifications)
      .innerJoin(releases, eq(releases.id, notifications.releaseId))
      .where(
        and(
          eq(notifications.userId, owner),
          isNull(releases.withdrawnAt),
          id ? eq(notifications.releaseId, id) : undefined,
        ),
      )
      .orderBy(...publicOrder)
      .limit(100)
      .all()
      .map(({ release, readAt, confirmedAt }) =>
        c.NotificationSchema.parse({
          ...published(release),
          readAt,
          confirmedAt,
        }),
      );
  }
  app.get(
    path,
    { schema: { response: response(c.NotificationListSchema) } },
    async (req) => success(req, { items: list(identity(req).user.id) }),
  );
  function receive(owner: string, id: string, expected?: string) {
    return db.transaction(
      () => {
        const [record] = list(owner, id);
        if (!record) throw missing();
        if (
          expected !== undefined &&
          (expected !== record.updatedAt || !record.confirmationRequired)
        )
          throw conflict();
        const now = iso();
        const readAt = record.readAt ?? now;
        const confirmedAt =
          expected === undefined
            ? record.confirmedAt
            : (record.confirmedAt ?? now);
        db.update(notifications)
          .set({ readAt, confirmedAt })
          .where(
            and(
              eq(notifications.userId, owner),
              eq(notifications.releaseId, id),
            ),
          )
          .run();
        return { ...record, readAt, confirmedAt };
      },
      { behavior: "immediate" },
    );
  }
  const config = { ...accountRateLimit(60), recheckAfterBody: true };
  app.post(
    path + "/:id/read",
    {
      config,
      schema: { headers, params, response: response(c.NotificationSchema) },
    },
    async (req) => success(req, receive(identity(req).user.id, req.params.id)),
  );
  app.post(
    path + "/:id/confirm",
    {
      config,
      schema: {
        headers,
        params,
        body: c.ReleaseVersionSchema,
        response: response(c.NotificationSchema),
      },
    },
    async (req) =>
      success(
        req,
        receive(
          identity(req).user.id,
          req.params.id,
          req.body.expectedUpdatedAt,
        ),
      ),
  );
}
