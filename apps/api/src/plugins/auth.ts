import { and, eq, gt, isNull, placeholder } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Env } from "../config/env.js";
import type { Db } from "../db/client.js";
import {
  users,
  sessions,
  challenges,
  type Session,
  type User,
} from "../db/schema/auth.js";
import { digest, randomToken } from "../infrastructure/crypto.js";
import { unauthorized, ApiError } from "./errorHandler.js";
import { currentPlan } from "../modules/admin/accessCodes.js";

declare module "fastify" {
  interface FastifyRequest {
    identity: { user: User; session: Session } | null;
    actorId: string | null;
  }
  interface FastifyContextConfig {
    public?: boolean;
    admin?: boolean;
    recheckAfterBody?: boolean;
    auditRead?: boolean;
  }
}

export const iso = (ms = Date.now()) => new Date(ms).toISOString();
export function identity(req: FastifyRequest) {
  if (!req.identity) throw unauthorized();
  return req.identity;
}

export function createSessions(db: Db, env: Env) {
  const secure = env.NODE_ENV === "production";
  const prefix = secure ? "__Host-xyzw_" : "xyzw_";
  const options = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
  };
  const accessName = prefix + "access";
  const refreshName = prefix + "refresh";
  const accessHash = (raw: string) =>
    digest(env.JWT_ACCESS_SECRET, "access:" + raw);
  const refreshHash = (raw: string) =>
    digest(env.JWT_REFRESH_SECRET, "refresh:" + raw);
  // Reuse the query plan only. Revocation, suspension and expiry are read
  // from the current transaction on every guard, including the body recheck.
  const activeSession = db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.accessHash, placeholder("hash")),
        eq(users.status, "active"),
        isNull(sessions.revokedAt),
        gt(sessions.accessUntil, placeholder("now")),
        gt(sessions.expiresAt, placeholder("now")),
      ),
    )
    .prepare();
  function current(req: FastifyRequest) {
    const raw = req.cookies[accessName];
    if (!raw) throw unauthorized();
    const row = activeSession.get({ hash: accessHash(raw), now: iso() });
    if (!row) throw unauthorized();
    req.actorId = row.user.id;
    return { ...row, user: currentPlan(db, row.user) };
  }
  function issue(userId: string, previous?: Session) {
    const access = randomToken(),
      refresh = randomToken();
    const now = Date.now();
    const expiresAt = previous?.expiresAt ?? iso(now + 30 * 86400000);
    const maxAge = Math.ceil((Date.parse(expiresAt) - now) / 1000);
    const ttl = Math.min(900, maxAge);
    db.insert(sessions)
      .values({
        id: randomUUID(),
        userId,
        family: previous?.family ?? randomUUID(),
        accessHash: accessHash(access),
        refreshHash: refreshHash(refresh),
        accessUntil: iso(now + ttl * 1000),
        expiresAt,
      })
      .run();
    return (reply: FastifyReply) => {
      reply.setCookie(accessName, access, { ...options, maxAge: ttl });
      reply.setCookie(refreshName, refresh, { ...options, maxAge });
    };
  }
  function revokeAll(userId: string) {
    db.update(sessions)
      .set({ revokedAt: iso() })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .run();
    db.delete(challenges).where(eq(challenges.userId, userId)).run();
  }
  function revokeFamily(family: string) {
    db.update(sessions)
      .set({ revokedAt: iso() })
      .where(and(eq(sessions.family, family), isNull(sessions.revokedAt)))
      .run();
  }
  function findRefresh(req: FastifyRequest) {
    const raw = req.cookies[refreshName];
    if (!raw) return;
    return db
      .select()
      .from(sessions)
      .where(eq(sessions.refreshHash, refreshHash(raw)))
      .get();
  }
  function rotate(req: FastifyRequest, reply: FastifyReply) {
    const result = db.transaction(
      () => {
        const old = findRefresh(req);
        if (!old || old.expiresAt <= iso()) return;
        req.actorId = old.userId;
        if (old.revokedAt) {
          // Complete the transaction before reporting rejection to preserve revocation.
          revokeFamily(old.family);
          return;
        }
        const user = db
          .select()
          .from(users)
          .where(eq(users.id, old.userId))
          .get();
        if (!user || user.status !== "active") return;
        db.update(sessions)
          .set({ revokedAt: iso() })
          .where(eq(sessions.id, old.id))
          .run();
        return { user: currentPlan(db, user), write: issue(old.userId, old) };
      },
      { behavior: "immediate" },
    );
    if (!result) throw unauthorized();
    result.write(reply);
    return result.user;
  }
  function logout(req: FastifyRequest, reply: FastifyReply, all: boolean) {
    db.transaction(
      () => {
        if (all) revokeAll(current(req).user.id);
        else {
          const session = findRefresh(req) ?? current(req).session;
          req.actorId = session.userId;
          revokeFamily(session.family);
        }
      },
      { behavior: "immediate" },
    );
    reply.clearCookie(accessName, options).clearCookie(refreshName, options);
  }
  function guard(req: FastifyRequest) {
    req.identity = current(req);
    if (
      req.routeOptions.config.admin ||
      req.routeOptions.url?.startsWith("/api/v1/admin/")
    ) {
      if (req.identity.user.role !== "admin")
        throw new ApiError(403, "FORBIDDEN", "权限不足");
      if (!req.identity.user.mfaEnabled)
        throw new ApiError(403, "AUTH_MFA_REQUIRED", "请启用多因素认证");
    }
  }
  return { options, prefix, guard, current, issue, revokeAll, rotate, logout };
}
export type Sessions = ReturnType<typeof createSessions>;
