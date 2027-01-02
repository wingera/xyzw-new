import { scannedRoles } from "../../db/schema/game.js";
import { ApiError } from "../../plugins/errorHandler.js";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import { saveDailySnapshot } from "../task-control/dailyStatus.js";
import { roles, type Role } from "../../db/schema/roles.js";
import {
  checkProfileServer,
  readProfileRoleId,
  rolePower,
} from "../wechat/direct.js";
import { storedGameRoleId } from "../wechat/roleFiles.js";
import { readAvatarUrl } from "../../core/avatar.js";

export function saveRoleProfile(
  db: Db,
  role: Role,
  data: unknown,
  options: { skipDailySnapshot?: boolean } = {},
) {
  const mismatch = (detail?: string) =>
    new ApiError(
      502,
      "PROTOCOL_ERROR",
      detail
        ? `游戏角色身份不一致（${detail}），已停止本次操作`
        : "游戏角色身份不一致，已停止本次操作",
    );
  let id: string | undefined;
  try {
    id = readProfileRoleId(data);
  } catch {
    throw mismatch("角色 ID 字段解析失败");
  }
  const avatarUrl = readAvatarUrl(data);
  const profile = z
    .object({
      role: z.object({ power: rolePower }).optional(),
      power: rolePower,
    })
    .safeParse(data).data;
  const power = profile?.role?.power ?? profile?.power;
  const filter = and(
    isNull(roles.deletedAt),
    eq(roles.userId, role.userId),
    eq(roles.id, role.id),
    eq(roles.encrypted, role.encrypted),
    eq(roles.server, role.server),
  );
  // A role without a known id can learn it on the first read. Re-query the
  // binding because the same connection can serve several reads in one run.
  const known = db
    .select({
      gameRoleId: roles.gameRoleId,
      scannedGameRoleId: scannedRoles.gameRoleId,
      scannedServerId: scannedRoles.serverId,
    })
    .from(roles)
    .leftJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
    .where(filter)
    .get();
  if (!known) throw mismatch("角色记录或凭据已变化");
  if (id && known.gameRoleId && known.gameRoleId !== id)
    throw mismatch(`角色 ID 不一致：本地 ${known.gameRoleId}，回包 ${id}`);
  if (id && known.scannedGameRoleId && known.scannedGameRoleId !== id)
    throw mismatch(`扫码角色 ID 不一致：本地 ${known.scannedGameRoleId}，回包 ${id}`);
  if (known.scannedServerId !== null) {
    try {
      const verifiedRoleId = Boolean(
        id && (!known.scannedGameRoleId || known.scannedGameRoleId === id),
      );
      checkProfileServer(data, known.scannedServerId, verifiedRoleId);
    } catch {
      const r = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const roleObj = r.role && typeof r.role === "object" ? (r.role as Record<string, unknown>) : {};
      const rawServer = roleObj.serverId ?? roleObj.server_id ?? roleObj.serverid ?? r.serverId ?? r.server_id;
      const shown = typeof rawServer === "number" || typeof rawServer === "string" || typeof rawServer === "bigint" ? String(rawServer) : "无";
      throw mismatch(`区服不一致：本地 ${known.scannedServerId}，回包 ${shown}`);
    }
  }
  if (id || avatarUrl || power !== undefined)
    db.update(roles)
      .set({ gameRoleId: id, avatarUrl: avatarUrl ?? undefined, power })
      .where(filter)
      .run();
  if (!options.skipDailySnapshot) saveDailySnapshot(db, role.id, data, filter);
}

export function displayGameRoleId(
  key: string,
  role: Role,
  scannedId: string | null,
) {
  if (scannedId) return scannedId;
  if (role.gameRoleId) return role.gameRoleId;
  try {
    return storedGameRoleId(key, role) ?? null;
  } catch {
    // An unreadable legacy credential must not block the owner's other roles.
    return null;
  }
}
