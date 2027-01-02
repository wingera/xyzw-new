import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { identity, sessionGuard } from "../../../http/identity.js";
import type { Sessions } from "../../../plugins/auth.js";
import { success, response } from "../../../http/response.js";
import { accountRateLimit } from "../../../http/rateLimit.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import { createDuelSeries } from "./series.js";

export function duelSeriesRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: GameSessions,
  auth: Sessions,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const base = "/api/v1/game/roles/:roleId/duel-series";
  const series = createDuelSeries(db, tasks);
  app.addHook("onClose", series.close);
  const headers = c.CsrfHeaderSchema.loose();
  app.post(
    base,
    {
      config: { ...accountRateLimit(12), recheckAfterBody: true },
      schema: {
        params: c.RoleParamsSchema,
        headers,
        body: c.StartDuelSeriesSchema,
        response: response(c.DuelSeriesSchema),
      },
    },
    async (req) => {
      const caller = identity(req);
      const role = tasks.role(caller.user.id, req.params.roleId);
      return success(
        req,
        await series.start(role, req.body, sessionGuard(req, auth.current, role.userId)),
      );
    },
  );
  app.get(
    base,
    {
      schema: {
        params: c.RoleParamsSchema,
        response: response(c.DuelSeriesLookupSchema),
      },
    },
    async (req) => {
      const role = tasks.role(identity(req).user.id, req.params.roleId);
      return success(req, { series: series.latest(role.id) });
    },
  );
  app.get(
    base + "/:requestId",
    {
      schema: {
        params: c.RoleRequestParamsSchema,
        response: response(c.DuelSeriesSchema),
      },
    },
    async (req) => {
      const role = tasks.role(identity(req).user.id, req.params.roleId);
      return success(req, series.get(role.id, req.params.requestId));
    },
  );
  app.post(
    base + "/:requestId/stop",
    {
      config: accountRateLimit(20),
      schema: {
        params: c.RoleRequestParamsSchema,
        headers,
        response: response(c.DuelSeriesSchema),
      },
    },
    async (req) => {
      const role = tasks.role(identity(req).user.id, req.params.roleId);
      return success(req, series.stop(role.id, req.params.requestId));
    },
  );
}
