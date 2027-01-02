import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { identity } from "../../../http/identity.js";
import type { Sessions } from "../../../plugins/auth.js";
import { accountRateLimit } from "../../../http/rateLimit.js";
import { conflict } from "../../../core/errors.js";
import { success, response } from "../../../http/response.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import type { HttpTransport } from "../../../infrastructure/transport.js";
import { gameAccess } from "../../../http/gameAccess.js";
import type { Send } from "../../../core/gameCommand.js";
import type { PaceWait } from "../battles.js";
import { operationRules } from "./rules.js";
import { createOperationService } from "./service.js";
import { operationOptions } from "./options.js";
import { fullLineupRoutes } from "../lineups/fullLineup.routes.js";

export function gameOperationRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: GameSessions,
  auth: Sessions,
  transport?: HttpTransport,
  wait?: PaceWait,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const base = "/api/v1/game/roles/:roleId/operations",
    single = base + "/:requestId";
  const headers = c.CsrfHeaderSchema.loose(),
    params = c.RoleParamsSchema;
  const load = operationRules(transport);
  const service = createOperationService(db, load);
  fullLineupRoutes(instance, db, tasks, auth, service, load, wait);
  app.addHook("onClose", async () => service.clear());
  const limit = (max: number) => ({
    ...accountRateLimit(max),
    recheckAfterBody: true,
  });
  const local = { ...accountRateLimit(60), auditRead: true };
  const { own, interactive } = gameAccess(tasks);
  function context(
    req: FastifyRequest & { params: { roleId: string } },
    reply: FastifyReply,
  ) {
    const role = own(req),
      family = identity(req).session.family;
    function recheck() {
      const active = auth.current(req);
      if (
        active.user.id !== role.userId ||
        active.session.family !== family ||
        reply.raw.destroyed
      )
        throw conflict();
    }
    async function connect<T>(work: (send: Send) => Promise<T>) {
      recheck();
      return interactive(reply, role, work);
    }
    return { actor: { role, family, recheck }, connect };
  }
  app.post(
    base + "/options",
    {
      config: limit(12),
      schema: {
        headers,
        params,
        body: c.GameOperationOptionsRequestSchema,
        response: response(c.GameOperationOptionsSchema),
      },
    },
    async (req, reply) => {
      const { actor, connect } = context(req, reply);
      const result = await connect((send) =>
        operationOptions(db, actor.role, req.body, send, load),
      );
      actor.recheck();
      return success(req, result);
    },
  );
  app.post(
    base + "/preview",
    {
      config: limit(12),
      schema: {
        headers,
        params,
        body: c.GameOperationPreviewRequestSchema,
        response: response(c.GameOperationPreviewSchema),
      },
    },
    async (req, reply) => {
      const { actor, connect } = context(req, reply);
      return success(
        req,
        await service.preview(actor, req.body.operation, connect),
      );
    },
  );
  app.post(
    base + "/execute",
    {
      config: limit(8),
      schema: {
        headers,
        params,
        body: c.GameOperationExecuteSchema,
        response: response(c.GameOperationReceiptSchema),
      },
    },
    async (req, reply) => {
      const { actor, connect } = context(req, reply);
      return success(req, await service.execute(actor, req.body, connect));
    },
  );
  app.get(
    base,
    {
      config: local,
      schema: { params, response: response(c.GameOperationListSchema) },
    },
    async (req) => success(req, service.recent(own(req))),
  );
  app.get(
    single,
    {
      config: local,
      schema: {
        params: c.GameOperationParamsSchema,
        response: response(c.GameOperationReceiptSchema),
      },
    },
    async (req) =>
      success(req, service.get(own(req), req.params.requestId).receipt),
  );
  app.post(
    single + "/verify",
    {
      config: limit(12),
      schema: {
        params: c.GameOperationParamsSchema,
        headers,
        body: c.GameOperationVerifyRequestSchema,
        response: response(c.GameOperationVerificationSchema),
      },
    },
    async (req, reply) => {
      const { actor, connect } = context(req, reply);
      return success(
        req,
        await service.verify(actor, req.params.requestId, connect),
      );
    },
  );
}
