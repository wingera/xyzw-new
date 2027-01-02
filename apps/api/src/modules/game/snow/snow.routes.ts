import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import type { Sessions } from "../../../plugins/auth.js";
import { success, response } from "../../../http/response.js";
import { accountRateLimit } from "../../../http/rateLimit.js";
import type { Definitions } from "../../../config/gameRules.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import type { PaceWait } from "../battles.js";
import { gameAccess } from "../../../http/gameAccess.js";
import { ensureSnowOpen } from "./overview.js";
import { sessionGuard } from "../../../http/identity.js";
import { createSnowBatches } from "./batches.js";

export function snowRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: GameSessions,
  auth: Sessions,
  definitions: Definitions,
  wait?: PaceWait,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const { own, interactive } = gameAccess(tasks);
  const batches = createSnowBatches(
    db, tasks, definitions, () => app.log.error("活动批次终态保存失败"), wait,
  );
  app.addHook("onClose", batches.close);
  const base = "/api/v1/game/roles/:roleId/snow";
  const headers = c.CsrfHeaderSchema.loose();
  const route = { params: c.RoleParamsSchema, querystring: c.SnowEmptySchema };
  const config = { ...accountRateLimit(12), recheckAfterBody: true };
  app.get(
    base,
    {
      config: accountRateLimit(90),
      schema: { ...route, response: response(c.SnowStateSchema) },
    },
    async (req) => {
      const roleId = own(req).id;
      return success(req, batches.state(roleId));
    },
  );
  app.post(
    base + "/overview",
    {
      config,
      schema: {
        ...route,
        headers,
        body: c.SnowEmptySchema,
        response: response(c.SnowOverviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      ensureSnowOpen();
      return success(
        req,
        await interactive(reply, role, (send) => batches.overviewFor(role.id, send)),
      );
    },
  );
  app.post(
    base + "/batches",
    {
      config,
      schema: {
        ...route,
        headers,
        body: c.StartSnowBatchSchema,
        response: response(c.SnowBatchSchema),
      },
    },
    async (req) => {
      const role = own(req);
      return success(
        req,
        await batches.start(role, req.body, sessionGuard(req, auth.current, role.userId)),
      );
    },
  );
  app.post(
    base + "/batches/:requestId/stop",
    {
      config: { ...accountRateLimit(20), recheckAfterBody: true },
      schema: {
        ...route,
        headers,
        params: c.RoleRequestParamsSchema,
        body: c.SnowEmptySchema,
        response: response(c.SnowBatchSchema),
      },
    },
    async (req) => {
      const id = own(req).id;
      return success(req, batches.stop(id, req.params.requestId));
    },
  );
}
