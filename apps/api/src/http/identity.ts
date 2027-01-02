import type { FastifyRequest } from "fastify";
import type { User, Session } from "../db/schema/auth.js";
import { unauthorized, conflict } from "../core/errors.js";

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

// A background job may outlive its HTTP response. Re-check the original
// account and session family immediately before each guarded operation.
export function sessionGuard(
  req: FastifyRequest,
  current: (req: FastifyRequest) => NonNullable<FastifyRequest["identity"]>,
  userId: string,
) {
  const family = identity(req).session.family;
  return () => {
    const active = current(req);
    if (active.user.id !== userId || active.session.family !== family)
      throw conflict();
  };
}
