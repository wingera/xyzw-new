import type { GameProtocolAdapter } from "@xyzw/shared";
import * as c from "@xyzw/contracts";
import {
  and,
  eq,
  isNull,
  isNotNull,
  desc,
  asc,
  count,
  inArray,
  placeholder,
  type Placeholder,
} from "drizzle-orm";
import type { Db } from "../../db/client.js";
import { roles, type Role } from "../../db/schema/roles.js";
import { settings as roleSettings } from "../../db/schema/persistence.js";
import { missing } from "../../core/errors.js";
import { samples, scannedRoles } from "../../db/schema/game.js";
import { lastResources } from "../task-control/resourceSnapshot.js";
import { safeAvatarUrl } from "../../core/avatar.js";
import { displayGameRoleId } from "./profile.js";
import { settingsMeta } from "./settings.js";
import type { z } from "zod";

export function createRoleReader(
  db: Db,
  key: string,
  adapter: Pick<GameProtocolAdapter, "getStatus">,
) {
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

  function list(owner: string, query: z.infer<typeof c.RoleListQuerySchema>): c.RoleList {
    if (!Object.keys(query).length)
      return { items: activeList.all({ owner }).map(toListItem) };
    const keyword = query.q?.toLowerCase();
    const page = Number(query.page ?? 1);
    const pageSize = Number(query.pageSize ?? 50);
    const offset = (page - 1) * pageSize;
    return db.transaction(() => {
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
  }

  function trash(owner: string) {
    return summaryQuery(owner, undefined, true).all().map((row) => ({
      ...toSummary(row),
      deletedAt: row.role.deletedAt!,
      remainingDays: null,
    }));
  }

  function trashedSummary(owner: string, id: string) {
    return summaryQuery(owner, id, true).get();
  }

  return { filter, find, list, readOrder, summary, toSummary, trash, trashedSummary };
}
