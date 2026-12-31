import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { MaintenanceConfigSchema } from "@xyzw/contracts";
import { maintenance } from "../db/schema/workbench.js";
import type { Db } from "../db/client.js";
import { ApiError, success } from "./errorHandler.js";
import { iso } from "./auth.js";
import { response } from "../modules/auth/auth.routes.js";

export function installMaintenance(app: FastifyInstance, db: Db) {
  db.insert(maintenance)
    .values({
      id: "global",
      enabled: false,
      title: "系统维护",
      message: "系统维护中，请稍后再试",
      estimatedEndAt: null,
      updatedAt: iso(),
    })
    .onConflictDoNothing()
    .run();
  const state = db.select().from(maintenance).where(eq(maintenance.id, "global")).prepare();
  function read() {
    return MaintenanceConfigSchema.parse(state.get());
  }
  app.addHook("preHandler", async (req) => {
    const route = req.routeOptions.url;
    if (
      !route ||
      route === "/ws" ||
      req.method === "OPTIONS" ||
      route.startsWith("/api/v1/system/") ||
      route.startsWith("/api/v1/auth/") ||
      req.routeOptions.config.admin
    )
      return;
    const state = read();
    if (state.enabled)
      throw new ApiError(503, "MAINTENANCE_MODE", state.message);
  });
  app.get(
    "/api/v1/system/maintenance",
    {
      config: { public: true },
      schema: { response: response(MaintenanceConfigSchema) },
    },
    async (req) => success(req, read()),
  );
  return read;
}
