import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import { isNull, and, eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { roles } from "../../db/schema/roles.js";
import { settings } from "../../db/schema/persistence.js";
import { identity } from "../../http/identity.js";
import { iso } from "../../core/time.js";
import { success, response } from "../../http/response.js";
import { ApiError, missing } from "../../core/errors.js";
import type { RoleLifecycle } from "../../ports/taskControl.js";
import {
  paused,
  readSettings,
  settingsRecord,
  writeSettings,
} from "./settings.js";

export function settingsRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: Omit<RoleLifecycle, "unschedule">,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const headers = c.CsrfHeaderSchema.loose(),
    params = c.RoleParamsSchema;
  const config = {
    rateLimit: { max: 30, timeWindow: "1 minute" },
    recheckAfterBody: true,
  };
  const base = "/api/v1/roles",
    path = base + "/:roleId/settings";
  app.get(
    path,
    { schema: { params, response: response(c.RoleSettingsSchema) } },
    async (req) =>
      success(
        req,
        readSettings(db, tasks.role(identity(req).user.id, req.params.roleId)),
      ),
  );
  function update(
    owner: string,
    ids: string[],
    patch: Omit<c.UpdateRoleSettingsRequest, "expectedUpdatedAt"> & {
      expectedUpdatedAt: string | Record<string, string>;
    },
  ) {
    const items = db.transaction(
      () => {
        const targets = ids.map((id) => tasks.role(owner, id));
        const { expectedUpdatedAt, ...values } = patch;
        const conflicts = targets.flatMap((role) => {
          const expected =
            typeof expectedUpdatedAt === "string"
              ? expectedUpdatedAt
              : expectedUpdatedAt[role.id];
          const latest = readSettings(db, role);
          if (latest.updatedAt === expected) return [];
          const conflictKeys = Object.entries(values.values ?? {})
            .filter(
              ([k, v]) => latest.values[k as keyof c.RoleSettingValues] !== v,
            )
            .map(([k]) => k);
          for (const k of ["pausedUntil", "groupLabel"] as const)
            if (values[k] !== undefined && latest[k] !== values[k])
              conflictKeys.push(k);
          return [
            c.SettingsConflictSchema.parse({ roleId: role.id, latest, conflictKeys }),
          ];
        });
        if (conflicts.length)
          throw new ApiError(
            409,
            "CONFLICT",
            "设置已更新，请刷新并合并更改",
            conflicts,
          );
        return targets.map((role) => ({
          roleId: role.id,
          ...writeSettings(db, role, values),
        }));
      },
      { behavior: "immediate" },
    );
    for (const item of items) {
      if (paused(item)) {
        tasks.forgetPlayer(item.roleId);
        tasks.stop(item.roleId);
      }
    }
    return items;
  }
  app.put(
    path,
    {
      config,
      schema: {
        headers,
        params,
        body: c.UpdateRoleSettingsRequestSchema,
        response: response(c.RoleSettingsSchema),
      },
    },
    async (req) => {
      const { roleId, ...record } = update(
        identity(req).user.id,
        [req.params.roleId],
        req.body,
      )[0]!;
      return success(req, record);
    },
  );
  app.put(
    base + "/settings/batch",
    {
      config,
      schema: {
        headers,
        body: c.BatchRoleSettingsRequestSchema,
        response: response(c.BatchRoleSettingsResponseSchema),
      },
    },
    async (req) => {
      const { roleIds, ...patch } = req.body;
      return success(req, {
        items: update(identity(req).user.id, roleIds, patch),
      });
    },
  );
  app.post(
    base + "/settings/batch/preview",
    {
      config,
      schema: {
        headers,
        body: c.SettingsPreviewRequestSchema,
        response: response(c.SettingsPreviewSchema),
      },
    },
    async (req) => {
      const { roleIds, patch } = req.body;
      const owner = identity(req).user.id;
      const records = db
        .select({ id: roles.id, createdAt: roles.createdAt, settings })
        .from(roles)
        .leftJoin(settings, eq(settings.roleId, roles.id))
        .where(
          and(
            eq(roles.userId, owner),
            isNull(roles.deletedAt),
            inArray(roles.id, roleIds),
          ),
        )
        .all();
      if (records.length !== roleIds.length) throw missing();
      const byId = new Map(
        records.map((row) => [
          row.id,
          settingsRecord(row.createdAt, row.settings),
        ]),
      );
      const rows = roleIds.map((id) => byId.get(id)!);
      const affected = new Set<number>();
      const keyDiffs = Object.fromEntries(
        Object.entries(patch).map(([key, next]) => {
          const currentValues = rows.map(
            (row) => row.values[key as keyof c.RoleSettingValues],
          );
          let changedCount = 0;
          currentValues.forEach((value, i) => {
            if (value !== next) {
              changedCount++;
              affected.add(i);
            }
          });
          return [
            key,
            {
              sameCount: rows.length - changedCount,
              changedCount,
              currentValues,
            },
          ];
        }),
      );
      const versions = Object.fromEntries(
        rows.map((row, i) => [roleIds[i]!, row.updatedAt]),
      );
      return success(req, {
        totalRoles: rows.length,
        affectedRoles: affected.size,
        versions,
        keyDiffs,
      });
    },
  );
  const backup = { rateLimit: { max: 5, timeWindow: "1 minute" } };
  app.post(
    base + "/backup/export",
    {
      config: backup,
      schema: { headers, response: response(c.RoleBackupSnapshotSchema) },
    },
    async (req) => {
      const rows = db
        .select({
          name: roles.name,
          server: roles.server,
          autoTaskEnabled: roles.autoTaskEnabled,
          groupLabel: settings.groupLabel,
        })
        .from(roles)
        .leftJoin(settings, eq(settings.roleId, roles.id))
        .where(
          and(eq(roles.userId, identity(req).user.id), isNull(roles.deletedAt)),
        )
        .all();
      return success(req, {
        version: "3.0" as const,
        exportedAt: iso(),
        roles: rows,
      });
    },
  );
  app.post(
    base + "/backup/restore",
    {
      bodyLimit: 16 * 1024 * 1024,
      config: backup,
      schema: {
        headers,
        body: c.RoleBackupSnapshotSchema,
        response: response(c.RestoreRolesResponseSchema),
      },
    },
    async (req) => {
      const owner = identity(req).user.id;
      const changed = db.transaction(
        () =>
          req.body.roles.flatMap(
            ({ name, server, autoTaskEnabled, groupLabel }) => {
              const row = db
                .update(roles)
                .set({ autoTaskEnabled })
                .where(
                  and(
                    eq(roles.userId, owner),
                    isNull(roles.deletedAt),
                    eq(roles.name, name),
                    eq(roles.server, server),
                  ),
                )
                .returning({
                  id: roles.id,
                  userId: roles.userId,
                  createdAt: roles.createdAt,
                  autoTaskEnabled: roles.autoTaskEnabled,
                })
                .get();
              if (!row) return [];
              tasks.syncConfig(row);
              if (groupLabel !== undefined)
                writeSettings(db, row, { groupLabel });
              return [row];
            },
          ),
        { behavior: "immediate" },
      );
      changed.forEach(tasks.roleChanged);
      return success(req, {
        updatedCount: changed.length,
        skippedCount: req.body.roles.length - changed.length,
      });
    },
  );
}
