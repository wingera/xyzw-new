import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { CsrfHeaderSchema } from "@xyzw/contracts";
import type { Env } from "../config/env.js";
import type { Db } from "../db/client.js";
import { auditLogs } from "../db/schema/auth.js";
import { digest, equal, randomToken } from "../infrastructure/crypto.js";
import { iso, type Sessions } from "./auth.js";
import { ApiError } from "./errorHandler.js";

// Use only the authenticated account for an account-scoped route. Many
// workbenches can arrive via one reverse proxy, sharing its remote address.
export function accountRateLimit(max: number) {
  return {
    rateLimit: {
      max,
      timeWindow: "1 minute",
      keyGenerator: (req: FastifyRequest) => req.identity?.user.id ?? req.ip,
    },
  };
}

export async function installSecurity(
  app: FastifyInstance,
  db: Db,
  env: Env,
  sessions: Sessions,
) {
  const name = sessions.prefix + "csrf";
  const allowed = new Set(env.CORS_ORIGINS);
  const sign = (nonce: string) => nonce + "." + digest(env.CSRF_SECRET, nonce);
  function valid(value?: string): value is string {
    return (
      !!value && value.length === 87 && equal(value, sign(value.slice(0, 43)))
    );
  }
  app.decorateRequest("identity", null);
  app.decorateRequest("actorId", null);
  await app.register(helmet);
  await app.register(cookie);
  await app.register(rateLimit, { max: 120, timeWindow: "1 minute" });
  app.addHook("onRequest", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (req.headers.origin !== undefined && !allowed.has(req.headers.origin))
      throw new ApiError(403, "FORBIDDEN", "请求来源不允许");
  });
  await app.register(cors, {
    origin: env.CORS_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "X-CSRF-Token"],
  });
  app.addHook("onRequest", async (req) => {
    if (!req.routeOptions.url || req.method === "OPTIONS") return;
    // Only the H5 runtime heartbeat has no CSRF token. It is bound to
    // the login session family and an HttpOnly cookie on Path=/api/h5, which
    // SameSite=Lax never attaches to a cross-site POST.
    const heartbeat =
      req.method === "POST" &&
      req.routeOptions.url === "/api/h5/sessions/heartbeat";
    if (!["GET", "HEAD"].includes(req.method) && !heartbeat) {
      const headers = CsrfHeaderSchema.safeParse(req.headers);
      const value = req.cookies[name];
      if (
        !headers.success ||
        !valid(value) ||
        !equal(value, headers.data["x-csrf-token"])
      )
        throw new ApiError(403, "CSRF_INVALID", "请刷新页面后重试");
    }
    if (!req.routeOptions.config.public) sessions.guard(req);
  });
  app.addHook("preHandler", async (req) => {
    // A slow request body can finish after logout. Check again before a
    // guarded write can change privileges, publish, or reserve a role.
    if (
      req.routeOptions.config.recheckAfterBody &&
      (req.method === "POST" || req.method === "PUT" || req.method === "PATCH")
    )
      sessions.guard(req);
  });
  app.addHook("onResponse", async (req, reply) => {
    const path = req.routeOptions.url;
    if (
      !path ||
      req.method === "HEAD" ||
      req.method === "OPTIONS" ||
      (req.method === "GET" && !req.routeOptions.config.auditRead)
    )
      return;
    db.insert(auditLogs)
      .values({
        id: req.id,
        userId: req.actorId,
        action: req.method + " " + path,
        status: reply.statusCode,
        createdAt: iso(),
      })
      .run();
  });
  return (req: FastifyRequest, reply: FastifyReply) => {
    const existing = req.cookies[name];
    const csrfToken = valid(existing) ? existing : sign(randomToken());
    reply.setCookie(name, csrfToken, sessions.options);
    return { csrfToken };
  };
}
