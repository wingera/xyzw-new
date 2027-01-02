import { and, eq, isNull } from "drizzle-orm";
import type { H5Identity, H5IdentityQuery } from "@xyzw/contracts";
import { bon, H5_BIN_MAX_BYTES, prepareH5Bin, unpack } from "@xyzw/protocol";
import { scannedRoles } from "../../db/schema/game.js";
import {
  accountDigest,
  fileIdentity,
  storedGameIdentity,
} from "../wechat/roleFiles.js";
import type { Db } from "../../db/client.js";
import type { Role } from "../../db/schema/roles.js";
import { bins } from "../../db/schema/workbench.js";
import { ApiError, missing } from "../../plugins/errorHandler.js";
import { unsealBytes } from "../../infrastructure/crypto.js";

function linked(role: Role, id?: string) {
  return and(
    eq(bins.userId, role.userId),
    eq(bins.roleId, role.id),
    id === undefined ? undefined : eq(bins.id, id),
  );
}

export function selectH5Bin(db: Db, role: Role, id?: string) {
  const files = db
    .select({ id: bins.id })
    .from(bins)
    .where(linked(role, id))
    .limit(2)
    .all();
  if (id && !files.length) throw missing();
  return files.length === 1 ? files[0]?.id : undefined;
}

function openFile(
  db: Db,
  key: string,
  role: Role,
  id: string,
  includeUnlinked = false,
) {
  const filter = includeUnlinked
    ? and(eq(bins.userId, role.userId), eq(bins.id, id), isNull(bins.roleId))
    : linked(role, id);
  const file = db
    .select({ size: bins.sizeBytes })
    .from(bins)
    .where(filter)
    .get();
  if (!file) throw missing();
  if (file.size > H5_BIN_MAX_BYTES)
    throw new ApiError(413, "VALIDATION_ERROR", "启动文件超过协议上限");
  const row = db
    .select({ encrypted: bins.encrypted, scanGameRoleId: bins.scanGameRoleId })
    .from(bins)
    .where(filter)
    .get();
  if (!row) throw missing();
  return {
    bytes: unsealBytes(key, "bin:" + role.userId + ":" + id, row.encrypted),
    scanGameRoleId: row.scanGameRoleId,
  };
}

type TargetIdentity = Pick<H5Identity, "gameRoleId" | "serverId"> & {
  account?: string | null;
  conflicting?: boolean;
};
export type VerifiedH5Identity = Required<
  Pick<H5Identity, "gameRoleId" | "serverId">
>;

function expectedIdentity(db: Db, key: string, role: Role): TargetIdentity {
  const scan = db
    .select()
    .from(scannedRoles)
    .where(eq(scannedRoles.roleId, role.id))
    .get();
  const known = scan ?? storedGameIdentity(key, role);
  const knownId = known?.gameRoleId;
  return {
    gameRoleId: knownId ?? role.gameRoleId ?? undefined,
    conflicting:
      known?.serverId === null ||
      (!!knownId && !!role.gameRoleId && role.gameRoleId !== knownId),
    serverId: known?.serverId ?? undefined,
    account: scan?.accountDigest,
  };
}

export function compareMetadata(
  server: string,
  expected: TargetIdentity,
  fileServerId: number | null,
  declaredId: string | null,
  fileAccount: string | null,
  scanGameRoleId?: string | null,
): H5Identity["state"] {
  if (!fileServerId) return "unverified";
  const { gameRoleId, serverId, account } = expected;
  const fileRoleId = scanGameRoleId ?? declaredId;
  const displayServer = (fileServerId % 1_000_000) - 27 + "服";
  if (
    expected.conflicting ||
    (serverId !== undefined && serverId !== fileServerId) ||
    (serverId === undefined && /^\d+服$/.test(server) && server !== displayServer) ||
    (declaredId && scanGameRoleId && declaredId !== scanGameRoleId) ||
    (fileRoleId && gameRoleId && fileRoleId !== gameRoleId) ||
    (account && fileAccount && account !== fileAccount)
  ) {
    return "mismatch";
  } else if (
    gameRoleId &&
    (scanGameRoleId
      ? serverId === fileServerId && gameRoleId === scanGameRoleId
      : declaredId === gameRoleId ||
        (serverId === fileServerId && account && account === fileAccount))
  ) {
    return "matched";
  }
  return "unverified";
}

function compareIdentity(
  key: string,
  role: Role,
  expected: TargetIdentity,
  decoded: unknown,
  scanGameRoleId?: string | null,
): H5Identity {
  const { gameRoleId, serverId } = expected;
  const parsed = fileIdentity.safeParse(decoded);
  if (!parsed.success) return { state: "unverified", gameRoleId, serverId };
  const file = parsed.data;
  return {
    gameRoleId,
    serverId,
    fileRoleId: scanGameRoleId ?? file.roleId,
    fileServerId: file.serverId,
    state: compareMetadata(
      role.server,
      expected,
      file.serverId,
      file.roleId ?? null,
      accountDigest(key, role.userId, file.info?.uid),
      scanGameRoleId,
    ),
  };
}

function inspectFile(
  key: string,
  role: Role,
  expected: TargetIdentity,
  bytes: Uint8Array,
  scanGameRoleId?: string | null,
): H5Identity {
  let body: Uint8Array | undefined;
  try {
    body = unpack(bytes, 8 * 1024 * 1024);
    return compareIdentity(
      key,
      role,
      expected,
      bon.decode(body),
      scanGameRoleId,
    );
  } catch {
    return {
      state: "unverified",
      gameRoleId: expected.gameRoleId,
      serverId: expected.serverId,
    };
  } finally {
    body?.fill(0);
  }
}

export function h5Identity(
  db: Db,
  key: string,
  role: Role,
  query: H5IdentityQuery = {},
): H5Identity {
  const binId = query.candidateId ?? selectH5Bin(db, role, query.binId);
  const expected = expectedIdentity(db, key, role);
  if (!binId)
    return {
      state: "missing",
      gameRoleId: expected.gameRoleId,
      serverId: expected.serverId,
    };
  const { bytes, scanGameRoleId } = openFile(
    db,
    key,
    role,
    binId,
    !!query.candidateId,
  );
  try {
    return {
      ...inspectFile(key, role, expected, bytes, scanGameRoleId),
      binId,
    };
  } finally {
    bytes.fill(0);
  }
}

export function verifyH5File(
  db: Db,
  key: string,
  role: Role,
  source: string | Buffer,
) {
  const expected = expectedIdentity(db, key, role);
  if (typeof source !== "string") {
    return requireMatch(inspectFile(key, role, expected, source));
  }
  const { bytes, scanGameRoleId } = openFile(db, key, role, source);
  try {
    return requireMatch(
      inspectFile(key, role, expected, bytes, scanGameRoleId),
    );
  } finally {
    bytes.fill(0);
  }
}

function requireMatch(identity: H5Identity): VerifiedH5Identity {
  if (
    identity.state !== "matched" ||
    !identity.gameRoleId ||
    !identity.fileServerId
  )
    throw new ApiError(
      409,
      "CONFLICT",
      identity.state === "mismatch"
        ? "启动文件与所选游戏角色不一致。"
        : "无法确认启动文件对应的游戏角色，请核对角色 ID 和同区分号。",
    );
  return { gameRoleId: identity.gameRoleId, serverId: identity.fileServerId };
}

export function readH5Bin(
  db: Db,
  key: string,
  role: Role,
  id: string,
  pinned: VerifiedH5Identity,
) {
  const { bytes, scanGameRoleId } = openFile(db, key, role, id);
  try {
    const expected = expectedIdentity(db, key, role);
    return prepareH5Bin(bytes, (decoded) => {
      const current = requireMatch(
        compareIdentity(key, role, expected, decoded, scanGameRoleId),
      );
      if (
        current.gameRoleId !== pinned.gameRoleId ||
        current.serverId !== pinned.serverId
      )
        throw new ApiError(
          409,
          "CONFLICT",
          "角色身份或完整区服已变化，请重新启动。",
        );
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "VALIDATION_ERROR", "无法解析该角色的启动文件");
  } finally {
    bytes.fill(0);
  }
}
