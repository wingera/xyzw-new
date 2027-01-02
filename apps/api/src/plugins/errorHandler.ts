import type { FastifyInstance } from "fastify";
import { ApiErrorBodySchema } from "@xyzw/contracts";
import { ZodError } from "zod";
import { ApiError, missing } from "../core/errors.js";
import { meta } from "../http/response.js";

function mapError(err: unknown) {
  if (err instanceof ApiError) return err;
  const status =
    err && typeof err === "object" && "statusCode" in err
      ? Number(err.statusCode)
      : 500;
  if (status === 429) return new ApiError(429, "RATE_LIMITED", "请求过于频繁");
  if (err instanceof ZodError || (status >= 400 && status < 500)) {
    return new ApiError(
      status === 413 ? 413 : 400,
      "VALIDATION_ERROR",
      "请求参数不符合要求",
    );
  }
  return new ApiError(500, "INTERNAL_ERROR", "服务暂时不可用");
}

export function installErrors(app: FastifyInstance) {
  app.setNotFoundHandler(async () => {
    throw missing();
  });
  app.setErrorHandler((err, req, reply) => {
    // Unknown routes run outside the registered API plugin and therefore do
    // not inherit its onRequest cache policy.
    reply.header("Cache-Control", "no-store");
    const error = mapError(err);
    if (error.statusCode >= 500)
      req.log.error(
        { requestId: req.id, route: req.routeOptions.url },
        "请求处理失败",
      );
    return reply.code(error.statusCode).send(
      ApiErrorBodySchema.parse({
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
        },
        meta: meta(req),
      }),
    );
  });
}
