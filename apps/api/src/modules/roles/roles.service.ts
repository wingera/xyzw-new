import { arenaWorkspaces } from "../../db/schema/arena.js";
import { automationApprovals } from "../../db/schema/game.js";
import type { GameProtocolAdapter } from "@xyzw/shared";
import { unpack } from "@xyzw/protocol";
import type * as c from "@xyzw/contracts";
import { randomUUID } from "node:crypto";
import { and, eq, ne, isNull, isNotNull, inArray, or } from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { roles } from "../../db/schema/roles.js";
import { iso } from "../../core/time.js";
import { ApiError, conflict, missing } from "../../core/errors.js";
import { seal } from "../../infrastructure/crypto.js";
import type { RoleLifecycle } from "../../ports/taskControl.js";
import {
  bindings,
  samples,
  scannedRoles,
  dailySnapshots,
  dailyOutcomes,
} from "../../db/schema/game.js";
import { invalidateAutomation } from "./automationApproval.js";
import { createRoleReader } from "./roleReader.js";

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

export function createRoleService(
  db: Db,
  key: string,
  adapter: Pick<GameProtocolAdapter, "getStatus" | "disconnect">,
  tasks: RoleLifecycle,
) {
  const { filter, find, list, readOrder, summary, toSummary, trash, trashedSummary } =
    createRoleReader(db, key, adapter);
  const trashed = (owner: string, id: string) =>
    and(eq(roles.userId, owner), eq(roles.id, id), isNotNull(roles.deletedAt));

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

  function create(owner: string, body: c.CreateRoleRequest) {
    const row = insert(owner, body);
    if (!row) throw conflict();
    tasks.roleChanged(row);
    return summary(row);
  }

  function importBatch(userId: string, body: c.BatchImportRolesRequest) {
    if (body.entries.some((entry) => isBinPreview(entry.rawToken)))
      throw new ApiError(
        400,
        "VALIDATION_ERROR",
        "收到了 BIN 文件预览。请到「BIN 仓库」选择关联角色，上传完整的 .bin 原件。",
      );
    const inserted = db.transaction(
      () =>
        body.entries.flatMap((entry) => {
          const row = insert(userId, entry);
          return row ? [row] : [];
        }),
      { behavior: "immediate" },
    );
    inserted.forEach(tasks.roleChanged);
    const items = inserted.map((role) =>
      toSummary({ role, scannedId: null, scannedServerId: null, sample: null }),
    );
    return {
      items,
      importedCount: items.length,
      skippedCount: body.entries.length - items.length,
    };
  }

  async function update(userId: string, id: string, body: c.UpdateRoleRequest) {
    const { name, server, autoTaskEnabled, rawToken } = body;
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
    return summary(row);
  }

  function reorder(owner: string, ids: string[]) {
    return db.transaction(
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
  }

  function restore(owner: string, id: string) {
    const restored = db.transaction(
      () => {
        const row = trashedSummary(owner, id);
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
    return summary(restored);
  }

  function removePermanently(owner: string, id: string) {
    if (
      !db
        .delete(roles)
        .where(trashed(owner, id))
        .run().changes
    )
      throw missing();
  }

  async function remove(owner: string, id: string) {
    db.transaction(
      () => {
        const row = db
          .update(roles)
          .set({ deletedAt: iso(), autoTaskEnabled: false })
          .where(filter(owner, id))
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
  }

  return {
    list, summary, create, insert, importBatch, update,
    readOrder, reorder, trash, restore, removePermanently, remove,
  };
}

export type RoleImportStore = Pick<ReturnType<typeof createRoleService>, "insert" | "summary">;
