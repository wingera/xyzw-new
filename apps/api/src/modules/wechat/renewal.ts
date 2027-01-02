import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { GameProtocolAdapter } from "@xyzw/shared";
import { automationReadNames, type CommandName } from "@xyzw/protocol";
import type { Db } from "../../db/client.js";
import { auditLogs } from "../../db/schema/auth.js";
import { bindings } from "../../db/schema/game.js";
import { roles, type Role } from "../../db/schema/roles.js";
import { iso } from "../../plugins/auth.js";
import { conflict } from "../../plugins/errorHandler.js";
import { seal } from "../../infrastructure/crypto.js";
import {
  checkProfileServer,
  readLoginRoleId,
  readProfileRoleId,
  roleLoginToken,
  type LoginTokenDiagnostic,
} from "./direct.js";
import {
  hasDirectLogin,
  openScanSource,
  scanSource,
  storedGameIdentity,
  type ScanSourceDiagnostic,
} from "./roleFiles.js";
import type { HttpTransport } from "../../infrastructure/transport.js";

// No name matching or inference from an empty payload. A new command must be
// reviewed before it can be repeated on a freshly authenticated connection.
export const renewableReads = new Set<CommandName>([
  ...automationReadNames,
  "presetteam_getinfo",
  "role_gettargetteam",
  "friend_list",
  "arena_getbattlerecord",
  "arena_getarearank",
  "rank_getserverrank",
  "legion_getarearank",
  "legion_getbattlefieldid",
  "legion_getbattlefield",
  "legionwar_getdetails",
  "legion_getpayloadtask",
  "club_getattackrecord",
  "club_getgrouprank",
  "club_getrolerank",
  "club_getdrawrecord",
  "club_gettargetteam",
  "evotower_getinfo",
  "fight_startlevel",
  "bosstower_getinfo",
  "saltroad_getwartype",
  "legionwar_getgoldmonthwarrank",
]);

export function directRenewal(
  db: Db,
  key: string,
  adapter: GameProtocolAdapter,
  transport: HttpTransport,
  log?: Pick<FastifyBaseLogger, "warn">,
) {
  // The scheduler owns the single-flight reservation. Also throttle sequential
  // attempts when the platform grant itself has expired. Never cache secrets.
  const nextAttempt = new Map<string, number>();
  return async (role: Role, check: () => void) => {
    const { id, userId } = role;
    let diag: ScanSourceDiagnostic | undefined;
    const source = scanSource(db, role, key, (detail) => {
      diag = detail;
    });
    if (!source) {
      log?.warn({
        event: "wechat.renewal",
        outcome: "skipped",
        stage: "no_scan_source",
        ...diag,
      });
      return;
    }
    if (!hasDirectLogin(key, role, source)) {
      log?.warn({ event: "wechat.renewal", outcome: "skipped", stage: "stored_login_conflict" });
      return;
    }
    const now = Date.now();
    for (const [roleId, until] of nextAttempt) {
      if (until > now) break;
      nextAttempt.delete(roleId);
    }
    if (nextAttempt.has(id)) {
      log?.warn({ event: "wechat.renewal", outcome: "skipped", stage: "throttled" });
      return;
    }
    nextAttempt.set(id, now + 60_000);
    const filter = and(
      eq(roles.userId, userId),
      eq(roles.id, id),
      isNull(roles.deletedAt),
      role.gameRoleId
        ? eq(roles.gameRoleId, role.gameRoleId)
        : isNull(roles.gameRoleId),
      eq(roles.server, role.server),
      eq(roles.encrypted, role.encrypted),
    );
    function validate() {
      check();
      if (
        !db.select({ id: roles.id }).from(roles).where(filter).get() ||
        db
          .select({ id: bindings.roleId })
          .from(bindings)
          .where(eq(bindings.roleId, id))
          .get() ||
        !isDeepStrictEqual(source, scanSource(db, role, key))
      )
        throw conflict();
    }
    function audit(status: number) {
      db.insert(auditLogs)
        .values({
          id: randomUUID(),
          userId,
          action: "game.direct-login.renew",
          status,
          createdAt: iso(),
        })
        .run();
    }
    let stage = "validate_before_open";
    let authDetail: LoginTokenDiagnostic | undefined;
    const storedRoleId = storedGameIdentity(key, role)?.gameRoleId;
    try {
      validate();
      stage = "open_source";
      const bytes = openScanSource(db, key, role, source);
      let login: string;
      stage = "authuser";
      try {
        login = await roleLoginToken(
          transport,
          bytes,
          source.serverId,
          source.gameRoleId,
          undefined,
          {
            allowMergedServer: true,
            trustedStoredRoleId: storedRoleId,
            deferRoleVerify: true,
            onDiagnostic: (detail) => {
              authDetail = detail;
            },
          },
        );
      } finally {
        bytes.fill(0);
      }
      stage = "login_role_mismatch";
      validate();
      const returned = readLoginRoleId(JSON.parse(login));
      if (
        returned &&
        returned !== source.gameRoleId &&
        (!storedRoleId || returned !== storedRoleId)
      )
        throw conflict();
      // Use the reserved connection so a kick or pause stops this same job.
      stage = "ws_connect";
      await adapter.connect(id, login);
      stage = "validate_after_connect";
      validate();
      stage = "probe";
      const current = await adapter.sendCommand(id, {
        command: "role_getroleinfo",
        timeoutMs: 5000,
      });
      stage = "probe_role_mismatch";
      if (
        !current.ok ||
        current.command !== "role_getroleinfo" ||
        readProfileRoleId(current.data) !== source.gameRoleId
      )
        throw conflict();
      stage = "profile_server_mismatch";
      checkProfileServer(current.data, source.serverId, true);
      stage = "db_commit";
      const encrypted = seal(key, "role:" + userId + ":" + id, login);
      db.transaction(
        () => {
          validate();
          if (
            db.update(roles).set({ encrypted }).where(filter).run().changes !==
            1
          )
            throw conflict();
          audit(200);
        },
        { behavior: "immediate" },
      );
      return { role: { ...role, encrypted }, profile: current.data };
    } catch {
      // Upstream messages may include platform grants. Expose only the same
      // expired-credential category as a role without a renewable scan.
      log?.warn({
        event: "wechat.renewal",
        outcome: "failed",
        stage,
        ...(authDetail ? { authDetail } : {}),
      });
      audit(502);
      check();
      return;
    }
  };
}
export type DirectRenewal = ReturnType<typeof directRenewal>;
