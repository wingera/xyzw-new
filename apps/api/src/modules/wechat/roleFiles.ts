import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull, lte, ne } from "drizzle-orm";
import { z } from "zod";
import { bon, H5_BIN_MAX_BYTES, prepareH5Bin, unpack } from "@xyzw/protocol";
import type { Db } from "../../db/client.js";
import { bins } from "../../db/schema/workbench.js";
import { scannedRoles } from "../../db/schema/game.js";
import { roles, type Role } from "../../db/schema/roles.js";
import { conflict } from "../../plugins/errorHandler.js";
import { iso } from "../../plugins/auth.js";
import { digest, sealBytes, unsealBytes } from "../../infrastructure/crypto.js";
import {
  directIdentifier as identifier,
  gameRoleId,
  readLoginRoleId,
  readLoginServer,
  checkProfileServer,
  type DirectRole,
} from "./direct.js";

function parseBinObject(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const optionalEmptyZero = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (v) =>
      v == null ||
      v === 0 ||
      v === 0n ||
      (typeof v === "string" && /^0*$/.test(v.trim()))
        ? undefined
        : v,
    schema.optional(),
  );

const binServerId = z
  .union([
    z.int(),
    z
      .bigint()
      .positive()
      .max(1_000_000_000n)
      .transform(Number),
    z
      .string()
      .trim()
      .regex(/^\d{1,10}$/)
      .transform(Number),
  ])
  .pipe(z.int().positive().max(1e9));

export const fileIdentity = z.object({
  platform: z.literal("hortor"),
  serverId: binServerId,
  roleId: optionalEmptyZero(gameRoleId),
  info: z
    .preprocess(
      parseBinObject,
      z.object({ uid: optionalEmptyZero(identifier) }),
    )
    .optional(),
});

export function accountDigest(key: string, owner: string, uid: unknown) {
  const parsed = identifier.safeParse(uid);
  return parsed.success
    ? digest(key, "h5-account:" + owner + ":" + parsed.data)
    : null;
}

export function binMetadata(key: string, owner: string, bytes: Uint8Array) {
  let body: Uint8Array | undefined;
  try {
    body = unpack(bytes, 8 * 1024 * 1024);
    const parsed = fileIdentity.safeParse(bon.decode(body));
    if (parsed.success) {
      const { serverId, roleId, info } = parsed.data;
      return {
        fileServerId: serverId,
        declaredRoleId: roleId ?? null,
        fileAccount: accountDigest(key, owner, info?.uid),
      };
    }
  } catch {
    /* An opaque BIN may still be archived. */
  } finally {
    body?.fill(0);
  }
  return { fileServerId: null, declaredRoleId: null, fileAccount: null };
}

export function recordScanIdentity(
  db: Db,
  role: Role,
  selected: DirectRole,
  account: string | null,
) {
  const values = {
    gameRoleId: selected.id,
    serverId: selected.serverId,
    accountDigest: account,
  };
  db.insert(scannedRoles)
    .values({ roleId: role.id, ...values })
    .onConflictDoUpdate({ target: scannedRoles.roleId, set: values })
    .run();
}

// Only compare identity metadata from files the current user already owns.
// Neither the displayed server label nor the filename identifies a role.
export function matchingRoleFiles(
  db: Db,
  key: string,
  owner: string,
  account: {
    combUser: Record<string, unknown>;
    roles: Map<string, DirectRole>;
  },
) {
  const matches = new Map<string, string | null>();
  const unlinked = and(eq(bins.userId, owner), isNull(bins.roleId));
  const files = db
    .select({ id: bins.id, size: bins.sizeBytes })
    .from(bins)
    .where(and(unlinked, lte(bins.sizeBytes, H5_BIN_MAX_BYTES)))
    .limit(101)
    .all();
  // Never select from a partial set. Bound synchronous work per QR import.
  if (
    files.length > 100 ||
    files.reduce((n, f) => n + f.size, 0) > H5_BIN_MAX_BYTES
  )
    return matches;
  const uid = identifier.safeParse(account.combUser.uid);
  const candidates = [...account.roles.values()];
  let remaining = 8 * 1024 * 1024;
  for (const file of files) {
    const row = db
      .select({
        encrypted: bins.encrypted,
        scanGameRoleId: bins.scanGameRoleId,
      })
      .from(bins)
      .where(and(unlinked, eq(bins.id, file.id)))
      .get();
    if (!row) continue;
    let raw: Buffer | undefined;
    let body: Uint8Array | undefined;
    try {
      raw = unsealBytes(key, "bin:" + owner + ":" + file.id, row.encrypted);
      body = unpack(raw, 8 * 1024 * 1024);
      remaining -= body.length;
      if (remaining < 0) {
        matches.clear();
        return matches;
      }
      const parsed = fileIdentity.safeParse(bon.decode(body));
      if (!parsed.success) continue;
      const { roleId: declaredId, serverId, info } = parsed.data;
      if (declaredId && row.scanGameRoleId && declaredId !== row.scanGameRoleId)
        continue;
      const roleId = row.scanGameRoleId ?? declaredId;
      if (info?.uid && uid.success && info.uid !== uid.data) continue;
      if (!roleId && (!uid.success || uid.data !== info?.uid)) continue;
      const found = candidates.filter(
        (r) => r.serverId === serverId && (!roleId || r.id === roleId),
      );
      if (found.length !== 1) continue;
      const id = found[0]!.id;
      matches.set(id, matches.has(id) ? null : file.id);
    } catch {
      // Unrelated uploads may not be game files.
    } finally {
      body?.fill(0);
      raw?.fill(0);
    }
  }
  return matches;
}

export type SameRoleConflictReason =
  | "duplicate_scanned_role"
  | "account_mismatch"
  | "duplicate_profiled_role"
  | "stored_server_conflict";

function storedProfileServerOk(
  key: string,
  row: Role,
  expectedServerId: number,
) {
  const saved = unsealBytes(
    key,
    "role:" + row.userId + ":" + row.id,
    Buffer.from(row.encrypted, "base64"),
  );
  try {
    let data: unknown;
    try {
      data = JSON.parse(saved.toString("utf8"));
    } catch {
      return true;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return true;
    checkProfileServer(data, expectedServerId, true);
    return true;
  } catch {
    return false;
  } finally {
    saved.fill(0);
  }
}

export function sameImportedRole(
  db: Db,
  key: string,
  owner: string,
  input: Pick<Role, "name" | "server">,
  selected: DirectRole,
  account: string | null,
  onConflict?: (reason: SameRoleConflictReason) => never,
) {
  const fail = (reason: SameRoleConflictReason): never => {
    if (onConflict) onConflict(reason);
    throw conflict();
  };
  const known = db
    .select({ role: roles, account: scannedRoles.accountDigest })
    .from(roles)
    .innerJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
    .where(
      and(
        eq(roles.userId, owner),
        isNull(roles.deletedAt),
        eq(scannedRoles.gameRoleId, selected.id),
        eq(scannedRoles.serverId, selected.serverId),
      ),
    )
    .limit(2)
    .all();
  if (known.length > 1) fail("duplicate_scanned_role");
  const match = known[0];
  if (match) {
    if (match.account && match.account !== account) fail("account_mismatch");
    return match.role;
  }
  const profiled = db
    .select()
    .from(roles)
    .where(
      and(
        eq(roles.userId, owner),
        isNull(roles.deletedAt),
        eq(roles.gameRoleId, selected.id),
      ),
    )
    .limit(2)
    .all();
  if (profiled.length > 1) fail("duplicate_profiled_role");
  const row =
    profiled[0] ??
    db
      .select()
      .from(roles)
      .where(
        and(
          eq(roles.userId, owner),
          isNull(roles.deletedAt),
          eq(roles.name, input.name),
          eq(roles.server, input.server),
        ),
      )
      .get();
  if (!row) return;
  const scan = db
    .select()
    .from(scannedRoles)
    .where(eq(scannedRoles.roleId, row.id))
    .get();
  if (scan) return;
  const identity = storedGameIdentity(key, row);
  const stored = identity?.gameRoleId;
  if ((row.gameRoleId ?? stored) !== selected.id) return;
  if (!storedProfileServerOk(key, row, selected.serverId))
    fail("stored_server_conflict");
  return row;
}

export function storedGameRoleId(key: string, row: Role) {
  return storedGameIdentity(key, row)?.gameRoleId;
}

export function hasDirectLogin(key: string, row: Role, source: ScanSource) {
  if (source.hasScan) return true;
  const saved = unsealBytes(
    key,
    "role:" + row.userId + ":" + row.id,
    Buffer.from(row.encrypted, "base64"),
  );
  try {
    const raw = saved.toString("utf8");
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      // A manually pasted raw string token has no structured identity to conflict.
      return true;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const id = readLoginRoleId(data);
    if (id && id !== source.gameRoleId) return false;
    checkProfileServer(data, source.serverId, id === source.gameRoleId);
    return true;
  } catch {
    return false;
  } finally {
    saved.fill(0);
  }
}

export function storedGameIdentity(key: string, row: Role) {
  const saved = unsealBytes(
    key,
    "role:" + row.userId + ":" + row.id,
    Buffer.from(row.encrypted, "base64"),
  );
  try {
    const data: unknown = JSON.parse(saved.toString("utf8"));
    const serverId = readLoginServer(data);
    try {
      return { gameRoleId: readLoginRoleId(data), serverId };
    } catch {
      // Do not use a cached profile to resolve contradictory credentials.
      return { gameRoleId: undefined, serverId: null };
    }
  } catch {
    // A manually entered role may have no structured identity.
  } finally {
    saved.fill(0);
  }
}

export function linkRoleFile(
  db: Db,
  role: Role,
  fileId: string | null | undefined,
) {
  if (!fileId) return false;
  const result = db
    .update(bins)
    .set({ roleId: role.id })
    .where(
      and(
        eq(bins.id, fileId),
        eq(bins.userId, role.userId),
        isNull(bins.roleId),
      ),
    )
    .run();
  return result.changes === 1;
}

export function saveScannedBin(
  db: Db,
  key: string,
  role: Role,
  gameRoleId: string,
  bytes: Buffer,
) {
  const id = randomUUID();
  db.insert(bins)
    .values({
      id,
      userId: role.userId,
      roleId: role.id,
      filename: `微信扫码-${role.server}-${id}.bin`,
      sizeBytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      uploadedAt: iso(),
      encrypted: sealBytes(key, "bin:" + role.userId + ":" + id, bytes),
      scanGameRoleId: gameRoleId,
      ...binMetadata(key, role.userId, bytes),
    })
    .run();
}

export type ScanSourceDiagnostic = {
  reason:
    | "stored_server_null"
    | "scan_role_mismatch"
    | "scan_stored_role_mismatch"
    | "scan_stored_slot_mismatch"
    | "duplicate_scan_owner"
    | "missing_known_role_id"
    | "role_stored_mismatch"
    | "conflicting_scan_owner"
    | "no_bin_rows"
    | "bin_filter_mismatch"
    | "ambiguous_bins";
  hasScan: boolean;
  hasAccountDigest: boolean;
  rowCount: number;
  scanBackedCount: number;
};

// Allow unattended renewal from any linked BIN whose H5 identity cleanly
// resolves this role (verified direct scan, import-bin, or verified upload),
// provided identity metadata does not conflict; directRenewal still verifies
// the returned game profile identity and server slot before updating the role.
export function scanSource(
  db: Db,
  role: Role,
  key?: string,
  onDiagnostic?: (diag: ScanSourceDiagnostic) => void,
) {
  const scan = db
    .select()
    .from(scannedRoles)
    .where(eq(scannedRoles.roleId, role.id))
    .get();
  const report = (
    reason: ScanSourceDiagnostic["reason"],
    rowCount = 0,
    scanBackedCount = 0,
  ): undefined => {
    onDiagnostic?.({
      reason,
      hasScan: !!scan,
      hasAccountDigest: !!scan?.accountDigest,
      rowCount,
      scanBackedCount,
    });
    return undefined;
  };
  const stored = !scan && key ? storedGameIdentity(key, role) : undefined;
  if (!scan && stored?.serverId === null) return report("stored_server_null");

  let expectedRoleId: string;
  if (scan) {
    if (role.gameRoleId && scan.gameRoleId !== role.gameRoleId)
      return report("scan_role_mismatch");
    const owners = db
      .select({ id: roles.id })
      .from(roles)
      .innerJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
      .where(
        and(
          eq(roles.userId, role.userId),
          isNull(roles.deletedAt),
          eq(scannedRoles.gameRoleId, scan.gameRoleId),
          eq(scannedRoles.serverId, scan.serverId),
        ),
      )
      .limit(2)
      .all();
    if (owners.length !== 1 || owners[0]?.id !== role.id)
      return report("duplicate_scan_owner");
    expectedRoleId = scan.gameRoleId;
  } else {
    const knownRoleId = role.gameRoleId ?? stored?.gameRoleId;
    if (!knownRoleId) return report("missing_known_role_id");
    if (
      role.gameRoleId &&
      stored?.gameRoleId &&
      role.gameRoleId !== stored.gameRoleId
    )
      return report("role_stored_mismatch");
    const conflictingOwner = db
      .select({ id: roles.id })
      .from(roles)
      .innerJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
      .where(
        and(
          eq(roles.userId, role.userId),
          ne(roles.id, role.id),
          isNull(roles.deletedAt),
          eq(scannedRoles.gameRoleId, knownRoleId),
        ),
      )
      .limit(1)
      .get();
    if (conflictingOwner) return report("conflicting_scan_owner");
    expectedRoleId = knownRoleId;
  }

  const rawRows = db
    .select({
      id: bins.id,
      sha256: bins.sha256,
      size: bins.sizeBytes,
      account: bins.fileAccount,
      serverId: bins.fileServerId,
      gameRoleId: bins.scanGameRoleId,
      declared: bins.declaredRoleId,
      encrypted: bins.encrypted,
    })
    .from(bins)
    .where(
      and(
        eq(bins.userId, role.userId),
        eq(bins.roleId, role.id),
        lte(bins.sizeBytes, H5_BIN_MAX_BYTES),
      ),
    )
    .orderBy(asc(isNull(bins.scanGameRoleId)), desc(bins.uploadedAt), desc(bins.id))
    .limit(50)
    .all();
  if (!rawRows.length) return report("no_bin_rows", 0, 0);

  const rows = rawRows.map((file) => {
    if (file.serverId != null || !key) return file;
    let unsealed: Buffer | undefined;
    try {
      unsealed = unsealBytes(
        key,
        "bin:" + role.userId + ":" + file.id,
        file.encrypted,
      );
      const meta = binMetadata(key, role.userId, unsealed);
      return {
        ...file,
        account: file.account ?? meta.fileAccount,
        serverId: meta.fileServerId,
        declared: file.declared ?? meta.declaredRoleId,
      };
    } catch {
      return file;
    } finally {
      unsealed?.fill(0);
    }
  });

  const matching = rows.filter((file) => {
    if (!file.serverId || file.serverId <= 0) return false;
    if (file.gameRoleId && file.declared && file.gameRoleId !== file.declared)
      return false;
    if (scan) {
      if (file.serverId !== scan.serverId) return false;
      if (scan.accountDigest && file.account !== scan.accountDigest)
        return false;
      if (file.gameRoleId && file.gameRoleId !== scan.gameRoleId) return false;
      if (file.declared && file.declared !== scan.gameRoleId) return false;
      return (
        file.gameRoleId === scan.gameRoleId ||
        file.declared === scan.gameRoleId ||
        (!!scan.accountDigest && file.account === scan.accountDigest)
      );
    }
    if (stored?.serverId != null) {
      if (file.serverId !== stored.serverId) return false;
    } else if (/^\d+服$/.test(role.server)) {
      if (role.server !== (file.serverId % 1_000_000) - 27 + "服")
        return false;
    }
    return (file.gameRoleId ?? file.declared) === expectedRoleId;
  });

  const scanBacked = matching.filter((file) => file.gameRoleId !== null);
  if (!matching.length)
    return report(
      "bin_filter_mismatch",
      rows.length,
      rows.filter((file) => file.gameRoleId !== null).length,
    );
  const pool = scanBacked.length ? scanBacked : matching;
  const first = pool[0]!;
  const distinctServers = new Set(pool.map((file) => file.serverId));
  const distinctAccounts = new Set(
    pool.map((file) => file.account).filter((v): v is string => v !== null),
  );
  if (distinctServers.size > 1 || distinctAccounts.size > 1)
    return report("ambiguous_bins", rows.length, scanBacked.length);

  return {
    id: first.id,
    sha256: first.sha256,
    account: first.account,
    serverId: first.serverId!,
    gameRoleId: expectedRoleId,
    scanBacked: first.gameRoleId !== null,
    hasScan: !!scan,
  };
}

type ScanSource = NonNullable<ReturnType<typeof scanSource>>;
function linkedSource(role: Role, source: ScanSource) {
  return and(
    eq(bins.id, source.id),
    eq(bins.userId, role.userId),
    eq(bins.roleId, role.id),
    eq(bins.sha256, source.sha256),
    source.scanBacked
      ? eq(bins.scanGameRoleId, source.gameRoleId)
      : isNull(bins.scanGameRoleId),
    lte(bins.sizeBytes, H5_BIN_MAX_BYTES),
  );
}
export function openScanSource(
  db: Db,
  key: string,
  role: Role,
  source: ScanSource,
) {
  const file = db
    .select({ encrypted: bins.encrypted })
    .from(bins)
    .where(linkedSource(role, source))
    .get();
  if (!file) throw conflict();
  const raw = unsealBytes(
    key,
    "bin:" + role.userId + ":" + source.id,
    file.encrypted,
  );
  try {
    const meta = binMetadata(key, role.userId, raw);
    if (
      createHash("sha256").update(raw).digest("hex") !== source.sha256 ||
      meta.fileAccount !== source.account ||
      meta.fileServerId !== source.serverId ||
      (meta.declaredRoleId && meta.declaredRoleId !== source.gameRoleId)
    ) {
      throw conflict();
    }
    return prepareH5Bin(raw);
  } finally {
    raw.fill(0);
  }
}

export function refreshScannedBin(
  db: Db,
  key: string,
  role: Role,
  selected: Pick<DirectRole, "id" | "serverId">,
  bytes: Buffer,
) {
  const meta = binMetadata(key, role.userId, bytes);
  if (
    meta.fileServerId !== selected.serverId ||
    (meta.declaredRoleId && meta.declaredRoleId !== selected.id)
  )
    throw conflict();
  // Explicit user-confirmed scan/rescan must refresh matching auto-saved scan
  // BIN(s) even when displayed server labels changed, accountDigest is null,
  // legacy rows lack fileServerId, or multiple scan BINs exist, while never
  // modifying manually uploaded BINs (scanGameRoleId IS NULL).
  const files = db
    .select({
      id: bins.id,
      sha256: bins.sha256,
      encrypted: bins.encrypted,
      fileServerId: bins.fileServerId,
    })
    .from(bins)
    .where(
      and(
        eq(bins.userId, role.userId),
        eq(bins.roleId, role.id),
        eq(bins.scanGameRoleId, selected.id),
        lte(bins.sizeBytes, H5_BIN_MAX_BYTES),
      ),
    )
    .limit(100)
    .all();
  if (!files.length) return;
  let after: Uint8Array | undefined;
  try {
    after = unpack(bytes, 8 * 1024 * 1024);
    const nextSha = createHash("sha256").update(bytes).digest("hex");
    for (const file of files) {
      if (file.fileServerId !== null && file.fileServerId !== selected.serverId)
        continue;
      let saved: Buffer | undefined;
      let before: Uint8Array | undefined;
      try {
        saved = unsealBytes(
          key,
          "bin:" + role.userId + ":" + file.id,
          file.encrypted,
        );
        if (
          file.fileServerId === null &&
          binMetadata(key, role.userId, saved).fileServerId !== selected.serverId
        )
          continue;
        // The transport mask changes even when the underlying authorization didn't.
        before = unpack(saved, 8 * 1024 * 1024);
        if (Buffer.compare(before, after) === 0 && file.fileServerId !== null)
          continue;
        const updated = db
          .update(bins)
          .set({
            ...meta,
            sha256: nextSha,
            sizeBytes: bytes.length,
            uploadedAt: iso(),
            encrypted: sealBytes(
              key,
              "bin:" + role.userId + ":" + file.id,
              bytes,
            ),
          })
          .where(
            and(
              eq(bins.id, file.id),
              eq(bins.userId, role.userId),
              eq(bins.roleId, role.id),
              eq(bins.sha256, file.sha256),
              eq(bins.scanGameRoleId, selected.id),
              lte(bins.sizeBytes, H5_BIN_MAX_BYTES),
            ),
          )
          .run();
        if (updated.changes !== 1) throw conflict();
      } finally {
        before?.fill(0);
        saved?.fill(0);
      }
    }
  } finally {
    after?.fill(0);
  }
}
