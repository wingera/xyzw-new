import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import * as c from "@xyzw/contracts";
import { identity } from "../../plugins/auth.js";
import { accountRateLimit } from "../../plugins/security.js";
import { ApiError, missing } from "../../plugins/errorHandler.js";
import type { GameFileCache } from "../game-assets/fileCache.js";
import type { Scheduler } from "../../scheduler/tasks.js";
import { H5_TTL_SECONDS } from "./h5Runtime.js";

export function h5RequestConfig(max = 12) {
  return { ...accountRateLimit(max), recheckAfterBody: true, auditRead: true };
}
export function h5Cookie(secure: boolean) {
  return { httpOnly: true, sameSite: "lax" as const, secure, path: "/api/h5" };
}

// The reference H5 shell expects a { success, data } body and reads the
// session cookie whose name it sends in X-H5-Cookie. Responses are therefore
// not wrapped in the workbench API envelope.
const envelope = <T extends z.ZodTypeAny>(schema: T) => ({
  200: schema,
  "4xx": c.ApiErrorBodySchema,
  "5xx": c.ApiErrorBodySchema,
});

function secretOf(cookies: Record<string, string | undefined>, name: string) {
  const secret = cookies[name];
  if (!secret) throw new ApiError(401, "UNAUTHORIZED", "请重新打开游戏");
  return secret;
}

export function h5AuthRoutes(
  instance: FastifyInstance,
  tasks: Scheduler,
  secure: boolean,
  cache?: GameFileCache,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  app.get(
    "/api/h5/sessions/context",
    {
      exposeHeadRoute: false,
      config: h5RequestConfig(),
      schema: {
        headers: c.H5RuntimeHeadersSchema,
        response: envelope(c.H5AuthContextSchema),
      },
    },
    async (req) => {
      const name = req.headers["x-h5-cookie"];
      return {
        success: true as const,
        data: tasks.h5AuthContext(
          identity(req).session.family,
          name,
          secretOf(req.cookies, name),
          req.headers["x-h5-device"],
          req.headers["x-h5-client-build"],
          () => cache?.runtimeIndex(),
        ),
      };
    },
  );
  app.get(
    "/api/h5/file-cache/:name",
    {
      exposeHeadRoute: false,
      config: h5RequestConfig(60),
      schema: {
        headers: c.H5RuntimeHeadersSchema,
        params: c.GameFileCacheParamsSchema,
        querystring: c.H5CachedFileQuerySchema,
        response: {
          200: {
            description: "已授权的 H5 版本缓存",
            content: {
              "application/octet-stream": {
                schema: c.GameFileCacheBinarySchema,
              },
            },
          },
          304: z
            .unknown()
            .meta({
              type: "null",
              description: "已核验浏览器中的同版缓存，无响应正文",
            }),
          "4xx": c.ApiErrorBodySchema,
          "5xx": c.ApiErrorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const cookie = req.headers["x-h5-cookie"];
      tasks.checkH5CachedFile(
        identity(req).session.family,
        cookie,
        secretOf(req.cookies, cookie),
        req.headers["x-h5-device"],
        req.params.name,
        req.query,
      );
      const file = cache?.runtimeFile(
        req.params.name,
        req.query,
        req.headers["if-none-match"],
      );
      if (!file) throw missing();
      // Keep only opaque bytes in a private browser cache. Each reuse must
      // pass the same session, device, version and integrity checks as a 200.
      reply
        .header("Cache-Control", "private, no-cache, must-revalidate")
        .header("ETag", file.etag)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Disposition", "attachment");
      if (!file.bytes) return reply.code(304).send(undefined);
      return reply.type("application/octet-stream").send(file.bytes);
    },
  );
  app.put(
    "/api/h5/sessions/preferences",
    {
      config: h5RequestConfig(60),
      bodyLimit: 1024,
      schema: {
        headers: c.H5RuntimeHeadersSchema.extend(c.CsrfHeaderSchema.shape),
        body: c.H5GamePreferencesSchema,
        response: envelope(c.H5PreferencesSavedSchema),
      },
    },
    async (req) => {
      const name = req.headers["x-h5-cookie"];
      tasks.saveH5Preferences(
        identity(req).session.family,
        name,
        secretOf(req.cookies, name),
        req.headers["x-h5-device"],
        req.body,
      );
      return { success: true as const, data: { saved: true as const } };
    },
  );
  app.post(
    "/api/h5/sessions/heartbeat",
    {
      config: h5RequestConfig(30),
      schema: {
        headers: c.H5RuntimeHeadersSchema,
        body: c.H5HeartbeatRequestSchema,
        response: envelope(c.H5AuthHeartbeatSchema),
      },
    },
    async (req, reply) => {
      const name = req.headers["x-h5-cookie"];
      const secret = secretOf(req.cookies, name);
      const data = tasks.h5Heartbeat(
        identity(req).session.family,
        name,
        secret,
        req.headers["x-h5-device"],
      );
      reply.setCookie(name, secret, {
        ...h5Cookie(secure),
        maxAge: H5_TTL_SECONDS,
      });
      return { success: true as const, data };
    },
  );
  app.get(
    "/api/h5/features/:name/bundle",
    {
      exposeHeadRoute: false,
      config: h5RequestConfig(108),
      // A disabled feature stays unavailable even without a runtime header.
      preValidation: async (req) => {
        const { name } = c.H5BundleParamsSchema.parse(req.params);
        if (!tasks.publishedBundle(name))
          throw new ApiError(404, "RESOURCE_NOT_FOUND", "H5 功能脚本未启用");
      },
      schema: {
        params: c.H5BundleParamsSchema,
        headers: c.H5RuntimeHeadersSchema,
        produces: ["text/javascript"],
        response: {
          200: {
            description: "已审核脚本",
            content: { "text/javascript": { schema: c.H5BundleSchema } },
          },
          "4xx": c.ApiErrorBodySchema,
          "5xx": c.ApiErrorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const cookieName = req.headers["x-h5-cookie"];
      const body = tasks.h5Bundle(
        req.params.name,
        identity(req).session.family,
        cookieName,
        secretOf(req.cookies, cookieName),
        req.headers["x-h5-device"],
      );
      return reply
        .header("Cache-Control", "private, no-store")
        .type("text/javascript; charset=utf-8")
        .send(body);
    },
  );
}
