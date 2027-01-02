import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Db } from "../../../db/client.js";
import { success, response } from "../../../http/response.js";
import { accountRateLimit } from "../../../http/rateLimit.js";
import type { GameAccess } from "../sessions/interactive.http.js";
import { arenaOverview } from "./overview.js";
import {
  readArenaRecords,
  readPreferences,
  savePreferences,
  syncArenaRecords,
} from "./store.js";

export function arenaRoutes(
  instance: FastifyInstance,
  db: Db,
  { own, interactive }: GameAccess,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const base = "/api/v1/game/roles/:roleId/arena";
  const headers = c.CsrfHeaderSchema.loose();
  const route = {
    params: c.RoleParamsSchema,
    querystring: c.ArenaWorkspaceQuerySchema,
  };
  const local = accountRateLimit(60);
  const live = { ...accountRateLimit(12), recheckAfterBody: true };
  const preferences = response(c.ArenaPreferencesSchema);
  app.get(
    base + "/preferences",
    {
      config: local,
      schema: { ...route, response: preferences },
    },
    async (req) => success(req, readPreferences(db, own(req).id)),
  );
  app.put(
    base + "/preferences",
    {
      bodyLimit: 256 * 1024,
      config: { ...local, recheckAfterBody: true },
      schema: {
        ...route,
        headers,
        body: c.UpdateArenaPreferencesRequestSchema,
        response: preferences,
      },
    },
    async (req) => success(req, savePreferences(db, own(req).id, req.body)),
  );
  app.get(
    base + "/records",
    {
      config: local,
      schema: { ...route, response: response(c.ArenaRecordsResponseSchema) },
    },
    async (req) => success(req, readArenaRecords(db, own(req).id)),
  );
  app.post(
    base + "/records/sync",
    {
      config: live,
      schema: {
        ...route,
        headers,
        body: c.ArenaRecordsSyncRequestSchema,
        response: response(c.ArenaRecordsSyncResponseSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, async (send) =>
          syncArenaRecords(
            db,
            role.id,
            role.gameRoleId,
            await send("arena_getbattlerecord"),
          ),
        ),
      );
    },
  );
  app.post(
    base + "/overview",
    {
      config: live,
      schema: {
        ...route,
        headers,
        body: c.ArenaOverviewRequestSchema,
        response: response(c.ArenaOverviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, (send) =>
          arenaOverview(db, role, send, req.body),
        ),
      );
    },
  );
}
