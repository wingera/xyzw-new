import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { GameProtocolAdapter } from "@xyzw/shared";
import * as c from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { identity } from "../../http/identity.js";
import type { Sessions } from "../../plugins/auth.js";
import { success, response } from "../../http/response.js";
import type { RoleLifecycle, ImportAccess } from "../../ports/taskControl.js";
import type { Env } from "../../config/env.js";
import { importRoutes } from "./import.routes.js";
import type { Exchange } from "../../infrastructure/remote.js";
import type { HttpTransport } from "../../infrastructure/transport.js";
import { createRoleService } from "./roles.service.js";

export function roleRoutes(
  instance: FastifyInstance,
  db: Db,
  env: Env,
  adapter: GameProtocolAdapter,
  tasks: RoleLifecycle & ImportAccess,
  auth: Sessions,
  exchange: Exchange,
  wechatTransport: HttpTransport,
) {
  const service = createRoleService(db, env.TOKEN_ENCRYPTION_KEY, adapter, tasks);
  importRoutes(
    instance,
    db,
    env,
    adapter,
    tasks,
    auth,
    exchange,
    wechatTransport,
    service,
  );
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const headers = c.CsrfHeaderSchema.loose(),
    params = c.RoleParamsSchema;
  const config = { rateLimit: { max: 30, timeWindow: "1 minute" } };
  const path = "/api/v1/roles",
    single = path + "/:roleId";
  app.get(
    path,
    {
      schema: {
        querystring: c.RoleListQuerySchema,
        response: response(c.RoleListSchema),
      },
    },
    async (req) => {
      const owner = identity(req).user.id;
      return success(req, service.list(owner, req.query));
    },
  );
  app.post(
    path,
    {
      config,
      schema: {
        headers,
        body: c.CreateRoleRequestSchema,
        response: response(c.RoleSummarySchema),
      },
    },
    async (req) => {
      return success(req, service.create(identity(req).user.id, req.body));
    },
  );
  app.post(
    path + "/import",
    {
      bodyLimit: 2 * 1024 * 1024,
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: {
        headers,
        body: c.BatchImportRolesRequestSchema,
        response: response(c.BatchImportRolesResponseSchema),
      },
    },
    async (req) => {
      const userId = identity(req).user.id;
      return success(req, service.importBatch(userId, req.body));
    },
  );
  app.get(
    single,
    { schema: { params, response: response(c.RoleSummarySchema) } },
    async (req) =>
      success(
        req,
        service.summary({ userId: identity(req).user.id, id: req.params.roleId }),
      ),
  );
  app.patch(
    single,
    {
      config,
      schema: {
        headers,
        params,
        body: c.UpdateRoleRequestSchema,
        response: response(c.RoleSummarySchema),
      },
    },
    async (req) => {
      const userId = identity(req).user.id,
        id = req.params.roleId;
      return success(req, await service.update(userId, id, req.body));
    },
  );
  app.get(
    path + "/order",
    { schema: { response: response(c.RoleOrderSchema) } },
    async (req) => success(req, service.readOrder(identity(req).user.id)),
  );
  app.put(
    path + "/order",
    {
      config,
      schema: {
        headers,
        body: c.RoleOrderRequestSchema,
        response: response(c.RoleOrderSchema),
      },
    },
    async (req) => {
      const owner = identity(req).user.id,
        ids = req.body.roleIds;
      return success(req, service.reorder(owner, ids));
    },
  );
  app.get(
    path + "/trash",
    { schema: { response: response(c.RoleTrashSchema) } },
    async (req) =>
      success(req, {
        items: service.trash(identity(req).user.id),
      }),
  );
  app.post(
    single + "/restore",
    {
      config,
      schema: { headers, params, response: response(c.RoleSummarySchema) },
    },
    async (req) => {
      const owner = identity(req).user.id,
        id = req.params.roleId;
      return success(req, service.restore(owner, id));
    },
  );
  app.delete(
    single + "/permanent",
    {
      config,
      schema: { headers, params, response: response(c.RoleDeleteSchema) },
    },
    async (req) => {
      service.removePermanently(identity(req).user.id, req.params.roleId);
      return success(req, { deleted: true as const });
    },
  );
  app.delete(
    single,
    {
      config,
      schema: { headers, params, response: response(c.RoleDeleteSchema) },
    },
    async (req) => {
      const id = req.params.roleId;
      await service.remove(identity(req).user.id, id);
      return success(req, { deleted: true as const });
    },
  );
}
