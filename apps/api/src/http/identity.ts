import type { FastifyRequest } from "fastify";
import type { User, Session } from "../db/schema/auth.js";
import { unauthorized } from "../core/errors.js";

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

export function identity(req: FastifyRequest) {
  if (!req.identity) throw unauthorized();
  return req.identity;
}
