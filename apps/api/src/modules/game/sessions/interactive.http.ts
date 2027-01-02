import type { FastifyRequest, FastifyReply } from "fastify";
import type { EnterBattlefield } from "@xyzw/shared";
import { CsrfHeaderSchema, RoleParamsSchema } from "@xyzw/contracts";
import type { z } from "zod";
import { identity } from "../../../plugins/auth.js";
import { conflict } from "../../../core/errors.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import type { Send } from "../../../core/gameCommand.js";

export function gameRouteOptions() {
  return {
    base: "/api/v1/game/roles/:roleId",
    params: RoleParamsSchema,
    headers: CsrfHeaderSchema.loose(),
    config: { rateLimit: { max: 12, timeWindow: "1 minute" } },
  };
}

export function gameAccess(tasks: GameSessions) {
  const own = (
    req: FastifyRequest & { params: z.infer<typeof RoleParamsSchema> },
  ) => tasks.role(identity(req).user.id, req.params.roleId);
  async function interactive<T>(
    reply: FastifyReply,
    role: ReturnType<typeof own>,
    work: (send: Send, enter: EnterBattlefield, signal: AbortSignal) => Promise<T>,
  ) {
    const controller = new AbortController();
    const cancel = () => {
      if (!reply.raw.writableFinished) controller.abort();
    };
    reply.raw.once("close", cancel);
    try {
      if (reply.raw.destroyed) throw conflict();
      return await tasks.withGame(
        role,
        (send, enter) => work(send, enter, controller.signal),
        controller.signal,
      );
    } finally {
      reply.raw.off("close", cancel);
    }
  }
  return { own, interactive };
}
export type GameAccess = ReturnType<typeof gameAccess>;
