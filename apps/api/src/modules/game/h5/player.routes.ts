import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import { presets } from "../../../db/schema/game.js";
import type { Db } from "../../../db/client.js";
import { identity } from "../../../plugins/auth.js";
import { accountRateLimit } from "../../../http/rateLimit.js";
import { success, response } from "../../../http/response.js";
import { conflict } from "../../../core/errors.js";
import { h5RequestConfig, h5Cookie } from "../../../http/h5.js";
import { H5_TTL_SECONDS, type H5Api } from "./h5Runtime.js";
import { gameRouteOptions, type GameAccess } from "../sessions/interactive.http.js";

export type PlayerAccess = Pick<
  H5Api,
  | "h5State"
  | "h5Identity"
  | "reserveH5"
  | "closeH5"
  | "h5Context"
  | "issueH5Session"
  | "collectH5Bin"
  | "checkH5Preset"
>;

export function playerRoutes(
  instance: FastifyInstance,
  db: Db,
  own: GameAccess["own"],
  tasks: PlayerAccess,
  secureCookies = false,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const { base, headers, params } = gameRouteOptions();
  const player = base + "/h5";
  const cookieOptions = h5Cookie(secureCookies);
  const readPreset = (roleId: string) =>
    db.select().from(presets).where(eq(presets.roleId, roleId)).get()
      ?.enabled ?? [];
  app.get(
    player + "/status",
    {
      config: accountRateLimit(60),
      schema: { params, response: response(c.H5StatusSchema) },
    },
    async (req) => success(req, { state: tasks.h5State(own(req)) }),
  );
  app.get(
    player + "/identity",
    {
      config: h5RequestConfig(),
      schema: {
        params,
        querystring: c.H5IdentityQuerySchema,
        response: response(c.H5IdentitySchema),
      },
    },
    async (req) => success(req, tasks.h5Identity(own(req), req.query)),
  );
  app.post(
    player + "/launch",
    {
      config: h5RequestConfig(),
      schema: {
        params,
        headers,
        body: c.H5LaunchRequestSchema,
        response: response(c.H5LaunchSchema),
      },
    },
    async (req, reply) => {
      if (reply.raw.destroyed) throw conflict();
      const role = own(req);
      const saved = readPreset(role.id);
      const expected = req.body?.enabled;
      if (
        expected &&
        (expected.length !== saved.length ||
          expected.some((v, i) => saved[i] !== v))
      )
        throw conflict();
      const { family } = identity(req).session;
      const launch = tasks.reserveH5(role, family, {
        binId: req.body?.binId,
        preset: { enabled: saved },
      });
      // No browser can send a matching close if the response was abandoned
      // before it received the lease. Never release a later launch by role ID.
      const {
        leaseId,
        role: { id },
      } = launch;
      reply.raw.once("close", () => {
        if (!reply.raw.writableFinished || reply.raw.statusCode !== 200)
          tasks.closeH5(id, family, leaseId);
      });
      return success(req, launch);
    },
  );
  app.post(
    player + "/context",
    {
      config: h5RequestConfig(),
      schema: {
        params,
        headers,
        body: c.H5LeaseSchema,
        response: response(c.H5ContextSchema),
      },
    },
    async (req) =>
      success(
        req,
        tasks.h5Context(
          own(req),
          identity(req).session.family,
          req.body.leaseId,
        ),
      ),
  );
  app.post(
    player + "/session",
    {
      config: h5RequestConfig(),
      schema: {
        params,
        headers,
        body: c.H5LeaseSchema,
        response: response(c.H5SessionBootstrapSchema),
      },
    },
    async (req, reply) => {
      const issued = tasks.issueH5Session(
        own(req),
        identity(req).session.family,
        req.body.leaseId,
      );
      if (issued.previousCookie)
        reply.clearCookie(issued.previousCookie, cookieOptions);
      reply.setCookie(issued.session.cookieName, issued.secret, {
        ...cookieOptions,
        maxAge: H5_TTL_SECONDS,
      });
      return success(req, {
        type: "xyfb-h5-session-bootstrap" as const,
        session: issued.session,
      });
    },
  );
  app.post(
    player + "/bin",
    {
      config: h5RequestConfig(),
      schema: {
        params,
        headers,
        body: c.H5LeaseSchema,
        response: {
          200: {
            description: "H5 启动文件",
            content: {
              "application/octet-stream": { schema: c.H5BinSchema },
            },
          },
          "4xx": c.ApiErrorBodySchema,
          "5xx": c.ApiErrorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const bytes = tasks.collectH5Bin(
        own(req),
        identity(req).session.family,
        req.body.leaseId,
      );
      return reply
        .header("Content-Disposition", 'attachment; filename="launch.bin"')
        .type("application/octet-stream")
        .send(bytes);
    },
  );
  app.post(
    player + "/renew",
    {
      config: h5RequestConfig(30),
      schema: {
        params,
        headers,
        body: c.H5LeaseSchema,
        response: response(c.H5LaunchSchema),
      },
    },
    async (req) =>
      success(
        req,
        tasks.reserveH5(own(req), identity(req).session.family, req.body),
      ),
  );
  app.post(
    player + "/close",
    {
      config: h5RequestConfig(30),
      schema: {
        params,
        headers,
        body: c.H5LeaseSchema,
        response: response(c.H5ClosedSchema),
      },
    },
    async (req, reply) => {
      const cookie = tasks.closeH5(
        own(req).id,
        identity(req).session.family,
        req.body.leaseId,
      );
      if (cookie) reply.clearCookie(cookie, cookieOptions);
      return success(req, { closed: true as const });
    },
  );
  const h5 = player + "/preset";
  app.get(
    h5,
    {
      config: accountRateLimit(60),
      schema: { params, response: response(c.H5PresetSchema) },
    },
    async (req) => success(req, { enabled: readPreset(own(req).id) }),
  );
  app.put(
    h5,
    {
      config: h5RequestConfig(),
      schema: {
        params,
        headers,
        body: c.H5PresetSchema,
        response: response(c.H5PresetSchema),
      },
    },
    async (req) => {
      const role = own(req);
      tasks.checkH5Preset(req.body.enabled);
      db.insert(presets)
        .values({ roleId: role.id, ...req.body })
        .onConflictDoUpdate({ target: presets.roleId, set: req.body })
        .run();
      return success(req, req.body);
    },
  );
}
