import { arenaWorkspaces } from "../../db/schema/arena.js";
import { automationApprovals } from "../../db/schema/game.js";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { GameProtocolAdapter } from "@xyzw/shared";
import { unpack } from "@xyzw/protocol";
import * as c from "@xyzw/contracts";
import { randomUUID } from "node:crypto";
import {
  and,
  eq,
  ne,
  isNull,
  isNotNull,
  desc,
  asc,
  count,
  inArray,
  or,
  placeholder,
  type Placeholder,
} from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { roles, type Role } from "../../db/schema/roles.js";
import { settings as roleSettings } from "../../db/schema/persistence.js";
import { identity } from "../../http/identity.js";
import type { Sessions } from "../../plugins/auth.js";
import { iso } from "../../core/time.js";
import { ApiError, conflict, missing } from "../../core/errors.js";
import { success, response } from "../../http/response.js";
import { seal } from "../../infrastructure/crypto.js";
import type { RoleLifecycle, ImportAccess } from "../../ports/taskControl.js";
import {
  bindings,
  samples,
  scannedRoles,
  dailySnapshots,
  dailyOutcomes,
} from "../../db/schema/game.js";
import { lastResources } from "../task-control/resourceSnapshot.js";
import { safeAvatarUrl } from "../../core/avatar.js";
import { displayGameRoleId } from "./profile.js";
import { settingsMeta } from "./settings.js";
import { invalidateAutomation } from "./automationApproval.js";
import type { Env } from "../../config/env.js";
import { importRoutes } from "./import.routes.js";
import type { Exchange } from "../../infrastructure/remote.js";
import type { HttpTransport } from "../../infrastructure/transport.js";

// The BIN tab and the text importer share the same JSON route. A binary
// prefix is neither a complete file upload nor a usable role token.
function isBinPreview(value: string) {
  const previewSize = 2048;
  if (
    value.length > 4 * Math.ceil(previewSize / 3) ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    return false;
  const file = Buffer.from(value, "base64");
  try {
    if (file[0] !== 0x70 || (file[1] !== 0x78 && file[1] !== 0x6c))
      return false;
    // The import form discards everything after this boundary. Shorter
    // values must also have a valid frame with a BON map at its root.
    if (file.length === previewSize) return true;
    if (file.length > previewSize) return false;
    const body = unpack(file, 65536);
    try {
      return body[0] === 8;
    } finally {
      body.fill(0);
    }
  } catch {
    return false;
  } finally {
    file.fill(0);
  }
}

export function roleRoutes(
  instance: FastifyInstance,
  db: Db,
  env: Env,
  adapter: GameProtocolAdapter,
  tasks: RoleLifecycle & ImportAccess,
  auth: Sessions,
  exchange: Exchange,
  wechatTransport: HttpTransport,
) {
  const key = env.TOKEN_ENCRYPTION_KEY;
  importRoutes(
    instance,
    db,
    env,
    adapter,
    tasks,
    auth,
    exchange,
    wechatTransport,
    insert,
    summary,
  );
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const headers = c.CsrfHeaderSchema.loose(),
    params = c.RoleParamsSchema;
  const config = { rateLimit: { max: 30, timeWindow: "1 minute" } };
  const path = "/api/v1/roles",
    single = path + "/:roleId";
  const filter = (userId: string, id: string) =>
    and(eq(roles.userId, userId), eq(roles.id, id), isNull(roles.deletedAt));
  function find(userId: string, id: string) {
    const role = db.select().from(roles).where(filter(userId, id)).get();
    if (!role) throw missing();
    return role;
  }
  const ordered = [
    asc(isNull(roles.sortOrder)),
    asc(roles.sortOrder),
    asc(roles.createdAt),
    asc(roles.id),
  ];
  function summaryQuery(
    userId: string | Placeholder,
    id?: string,
    trash = false,
    ids?: string[],
  ) {
    return db
      .select({
        role: roles,
        scannedId: scannedRoles.gameRoleId,
        scannedServerId: scannedRoles.serverId,
        sample: samples,
        meta: {
          updatedAt: roleSettings.updatedAt,
          groupLabel: roleSettings.groupLabel,
          pausedUntil: roleSettings.pausedUntil,
          reconnectAfter: roleSettings.reconnectAfter,
        },
      })
      .from(roles)
      .leftJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
      .leftJoin(samples, eq(samples.roleId, roles.id))
      .leftJoin(roleSettings, eq(roleSettings.roleId, roles.id))
      .where(
        and(
          eq(roles.userId, userId),
          id ? eq(roles.id, id) : undefined,
          trash ? isNotNull(roles.deletedAt) : isNull(roles.deletedAt),
          ids ? inArray(roles.id, ids) : undefined,
        ),
      )
      .orderBy(...(trash ? [desc(roles.deletedAt)] : ordered));
  }
  const activeList = summaryQuery(placeholder("owner")).prepare();
  const activePage = summaryQuery(placeholder("owner"))
    .limit(placeholder("limit")).offset(placeholder("offset")).prepare();
  const activeCount = db.select({ total: count() }).from(roles)
    .where(and(eq(roles.userId, placeholder("owner")), isNull(roles.deletedAt)))
    .prepare();
  function searchRoleIds(userId: string, keyword: string) {
    const candidates = db
      .select({
        role: roles,
        scannedId: scannedRoles.gameRoleId,
        groupLabel: roleSettings.groupLabel,
      })
      .from(roles)
      .leftJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
      .leftJoin(roleSettings, eq(roleSettings.roleId, roles.id))
      .where(and(eq(roles.userId, userId), isNull(roles.deletedAt)))
      .orderBy(...ordered)
      .all();
    return candidates.flatMap(({ role, scannedId, groupLabel }) => {
      if (
        [role.name, role.id, role.server, groupLabel].some((value) =>
          value?.toLowerCase().includes(keyword),
        )
      )
        return [role.id];
      // Some legacy imports expose the game ID only in their saved credential.
      const gameRoleId = displayGameRoleId(key, role, scannedId);
      return gameRoleId?.toLowerCase().includes(keyword) ? [role.id] : [];
    });
  }
  type SummaryRow = ReturnType<typeof activeList.all>[number];
  const summaryFields = c.RoleSummarySchema.omit({ lastResources: true });
  function toListItem(row: SummaryRow) {
    return {
      ...toSummary(row),
      settingsMeta: settingsMeta(row.role.createdAt, row.meta),
    };
  }
  function toSummary({ role, scannedId, scannedServerId, sample }: Omit<SummaryRow, "meta">) {
    const fields = summaryFields.parse({
      ...role,
      gameRoleId: displayGameRoleId(key, role, scannedId),
      serverId: scannedServerId ?? undefined,
      avatarUrl: safeAvatarUrl(role.avatarUrl),
      tokenMasked: "********",
      connectionState: adapter.getStatus(role.id),
      lastActiveAt: null,
    });
    // lastResources validates the 23-item snapshot and handles invalid legacy
    // samples. The enclosing response schema checks the complete wire object.
    return { ...fields, lastResources: lastResources(sample) };
  }
  function summary({ userId, id }: Pick<Role, "userId" | "id">) {
    const row = summaryQuery(userId, id).get();
    if (!row) throw missing();
    return toSummary(row);
  }
  function insert(userId: string, body: c.CreateRoleRequest) {
    const id = randomUUID();
    const encrypted = seal(key, "role:" + userId + ":" + id, body.rawToken);
    return db.transaction(() => {
      const row = db
        .insert(roles)
        .values({
          id,
          userId,
          encrypted,
          name: body.name,
          server: body.server,
          autoTaskEnabled: body.autoTaskEnabled,
          createdAt: iso(),
        })
        .onConflictDoNothing()
        .returning()
        .get();
      if (row) tasks.syncConfig(row);
      return row;
    });
  }
  app.get(
    path,
    {
      schema: {
        querystring: c.RoleListQuerySchema,
        response: response(c.RoleListSchema),
      },
    },
    async (req) => {
      const owner = identity(req).user.id;
      if (!Object.keys(req.query).length)
        return success(req, { items: activeList.all({ owner }).map(toListItem) });
      const keyword = req.query.q?.toLowerCase();
      const page = Number(req.query.page ?? 1);
      const pageSize = Number(req.query.pageSize ?? 50);
      const offset = (page - 1) * pageSize;
      const result = db.transaction(() => {
        const matches = keyword ? searchRoleIds(owner, keyword) : undefined;
        const total = matches?.length ?? activeCount.get({ owner })!.total;
        const rows = offset >= total ? [] : matches
          ? summaryQuery(owner, undefined, false, matches.slice(offset, offset + pageSize)).all()
          : activePage.all({ owner, limit: pageSize, offset });
        return {
          items: rows.map(toListItem),
          pagination: {
            page,
            pageSize,
            total,
            totalPages: Math.ceil(total / pageSize),
          },
        };
      });
      return success(req, result);
    },
  );
  app.post(
    path,
    {
      config,
      schema: {
        headers,
        body: c.CreateRoleRequestSchema,
        response: response(c.RoleSummarySchema),
      },
    },
    async (req) => {
      const row = insert(identity(req).user.id, req.body);
      if (!row) throw conflict();
      tasks.roleChanged(row);
      return success(req, summary(row));
    },
  );
  app.post(
    path + "/import",
    {
      bodyLimit: 2 * 1024 * 1024,
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: {
        headers,
        body: c.BatchImportRolesRequestSchema,
        response: response(c.BatchImportRolesResponseSchema),
      },
    },
    async (req) => {
      const userId = identity(req).user.id;
      if (req.body.entries.some((entry) => isBinPreview(entry.rawToken)))
        throw new ApiError(
          400,
          "VALIDATION_ERROR",
          "收到了 BIN 文件预览。请到「BIN 仓库」选择关联角色，上传完整的 .bin 原件。",
        );
      const inserted = db.transaction(
        () =>
          req.body.entries.flatMap((entry) => {
            const row = insert(userId, entry);
            return row ? [row] : [];
          }),
        { behavior: "immediate" },
      );
      inserted.forEach(tasks.roleChanged);
      const items = inserted.map((role) =>
        toSummary({ role, scannedId: null, scannedServerId: null, sample: null }),
      );
      return success(req, {
        items,
        importedCount: items.length,
        skippedCount: req.body.entries.length - items.length,
      });
    },
  );
  app.get(
    single,
    { schema: { params, response: response(c.RoleSummarySchema) } },
    async (req) =>
      success(
        req,
        summary({ userId: identity(req).user.id, id: req.params.roleId }),
      ),
  );
  app.patch(
    single,
    {
      config,
      schema: {
        headers,
        params,
        body: c.UpdateRoleRequestSchema,
        response: response(c.RoleSummarySchema),
      },
    },
    async (req) => {
      const userId = identity(req).user.id,
        id = req.params.roleId;
      const { name, server, autoTaskEnabled, rawToken } = req.body;
      const row = db.transaction(
        () => {
          const current = find(userId, id);
          const reset =
            !!rawToken || (server !== undefined && server !== current.server);
          const next = {
            ...(reset && { gameRoleId: null, avatarUrl: null, power: null }),
            name: name ?? current.name,
            server: server ?? current.server,
            autoTaskEnabled: autoTaskEnabled ?? current.autoTaskEnabled,
            encrypted: rawToken
              ? seal(key, "role:" + userId + ":" + id, rawToken)
              : current.encrypted,
          };
          const duplicate = db
            .select({ id: roles.id })
            .from(roles)
            .where(
              and(
                eq(roles.userId, userId),
                ne(roles.id, id),
                isNull(roles.deletedAt),
                eq(roles.name, next.name),
                eq(roles.server, next.server),
              ),
            )
            .get();
          if (duplicate) throw conflict();
          db.update(roles).set(next).where(filter(userId, id)).run();
          tasks.syncConfig({
            id,
            userId,
            autoTaskEnabled: next.autoTaskEnabled,
          });
          if (reset) {
            db.delete(bindings).where(eq(bindings.roleId, id)).run();
            db.delete(scannedRoles).where(eq(scannedRoles.roleId, id)).run();
            invalidateAutomation(db, current);
            db.delete(dailyOutcomes).where(eq(dailyOutcomes.roleId, id)).run();
            db.delete(dailySnapshots)
              .where(eq(dailySnapshots.roleId, id))
              .run();
            db.delete(samples).where(eq(samples.roleId, id)).run();
            db.delete(arenaWorkspaces).where(eq(arenaWorkspaces.roleId, id)).run();
          }
          return { ...current, ...next };
        },
        { behavior: "immediate" },
      );
      if (rawToken || server) {
        tasks.forgetPlayer(id);
        tasks.stop(id);
        await adapter.disconnect(id);
      }
      tasks.roleChanged(row);
      return success(req, summary(row));
    },
  );
  function readOrder(owner: string) {
    const rows = db
      .select({ id: roles.id, updatedAt: roles.orderUpdatedAt })
      .from(roles)
      .where(and(eq(roles.userId, owner), isNull(roles.deletedAt)))
      .orderBy(...ordered)
      .all();
    return {
      order: rows.map((r) => r.id),
      updatedAt: rows[0]?.updatedAt ?? null,
    };
  }
  app.get(
    path + "/order",
    { schema: { response: response(c.RoleOrderSchema) } },
    async (req) => success(req, readOrder(identity(req).user.id)),
  );
  app.put(
    path + "/order",
    {
      config,
      schema: {
        headers,
        body: c.RoleOrderRequestSchema,
        response: response(c.RoleOrderSchema),
      },
    },
    async (req) => {
      const owner = identity(req).user.id,
        ids = req.body.roleIds;
      const result = db.transaction(
        () => {
          const rows = db
            .select({ owner: roles.userId })
            .from(roles)
            .where(and(inArray(roles.id, ids), isNull(roles.deletedAt)))
            .all();
          if (rows.some((r) => r.owner !== owner))
            throw new ApiError(403, "FORBIDDEN", "只能排序自己的角色");
          if (rows.length !== ids.length) throw missing();
          if (readOrder(owner).order.length !== ids.length) throw conflict();
          const updatedAt = iso();
          ids.forEach((id, sortOrder) =>
            db
              .update(roles)
              .set({ sortOrder, orderUpdatedAt: updatedAt })
              .where(filter(owner, id))
              .run(),
          );
          return { order: ids, updatedAt };
        },
        { behavior: "immediate" },
      );
      return success(req, result);
    },
  );
  app.get(
    path + "/trash",
    { schema: { response: response(c.RoleTrashSchema) } },
    async (req) =>
      success(req, {
        items: summaryQuery(identity(req).user.id, undefined, true).all().map((row) => ({
          ...toSummary(row),
          deletedAt: row.role.deletedAt!,
          remainingDays: null,
        })),
      }),
  );
  const trashed = (owner: string, id: string) =>
    and(eq(roles.userId, owner), eq(roles.id, id), isNotNull(roles.deletedAt));
  app.post(
    single + "/restore",
    {
      config,
      schema: { headers, params, response: response(c.RoleSummarySchema) },
    },
    async (req) => {
      const owner = identity(req).user.id,
        id = req.params.roleId;
      const restored = db.transaction(
        () => {
          const row = summaryQuery(owner, id, true).get();
          if (!row) throw missing();
          const gameId = row.scannedId ?? row.role.gameRoleId;
          const duplicate = db
            .select({ id: roles.id })
            .from(roles)
            .leftJoin(scannedRoles, eq(roles.id, scannedRoles.roleId))
            .where(
              and(
                eq(roles.userId, owner),
                isNull(roles.deletedAt),
                or(
                  and(
                    eq(roles.server, row.role.server),
                    eq(roles.name, row.role.name),
                  ),
                  gameId
                    ? or(
                        eq(roles.gameRoleId, gameId),
                        eq(scannedRoles.gameRoleId, gameId),
                      )
                    : undefined,
                ),
              ),
            )
            .get();
          if (duplicate) throw conflict();
          const role = db
            .update(roles)
            .set({
              deletedAt: null,
              sortOrder: null,
              orderUpdatedAt: null,
              autoTaskEnabled: false,
            })
            .where(trashed(owner, id))
            .returning()
            .get();
          if (!role) throw missing();
          tasks.syncConfig(role);
          return role;
        },
        { behavior: "immediate" },
      );
      tasks.roleChanged(restored);
      return success(req, summary(restored));
    },
  );
  app.delete(
    single + "/permanent",
    {
      config,
      schema: { headers, params, response: response(c.RoleDeleteSchema) },
    },
    async (req) => {
      if (
        !db
          .delete(roles)
          .where(trashed(identity(req).user.id, req.params.roleId))
          .run().changes
      )
        throw missing();
      return success(req, { deleted: true as const });
    },
  );
  app.delete(
    single,
    {
      config,
      schema: { headers, params, response: response(c.RoleDeleteSchema) },
    },
    async (req) => {
      const id = req.params.roleId;
      db.transaction(
        () => {
          const row = db
            .update(roles)
            .set({ deletedAt: iso(), autoTaskEnabled: false })
            .where(filter(identity(req).user.id, id))
            .returning()
            .get();
          if (!row) throw missing();
          db.delete(automationApprovals)
            .where(eq(automationApprovals.roleId, id))
            .run();
          tasks.syncConfig(row);
        },
        { behavior: "immediate" },
      );
      tasks.unschedule(id);
      tasks.forgetPlayer(id);
      tasks.stop(id);
      await adapter.disconnect(id);
      return success(req, { deleted: true as const });
    },
  );
}
