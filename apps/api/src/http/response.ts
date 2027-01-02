import type { FastifyRequest } from "fastify";
import type { z } from "zod";
import { ApiErrorBodySchema, createSuccessSchema } from "@xyzw/contracts";
import { iso } from "../core/time.js";

export const response = <T extends z.ZodType>(schema: T) => ({
  200: createSuccessSchema(schema),
  "4xx": ApiErrorBodySchema,
  "5xx": ApiErrorBodySchema,
});

export const meta = (req: FastifyRequest) => ({
  requestId: req.id,
  timestamp: iso(),
});
export const success = <T>(req: FastifyRequest, data: T) => ({
  ok: true as const,
  data,
  meta: meta(req),
});
