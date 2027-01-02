import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import { accountRateLimit } from "../../../http/rateLimit.js";
import type { Db } from "../../../db/client.js";
import { identity } from "../../../http/identity.js";
import { iso } from "../../../core/time.js";
import { success, response } from "../../../http/response.js";
import { ApiError } from "../../../core/errors.js";
import { shanghaiDay, shanghaiWeekday } from "../../../core/gameCalendar.js";
import { liveAlliances } from "../reports.js";
import { readRanking } from "../rankings.js";
import {
  campRecords,
  saltGroups,
  peachWindow,
  peachLive,
  gameContacts,
} from "../gameQueries.js";
import { duelImage } from "../duelImage.js";
import { registerPeachLineupRoutes } from "./peachLineups.routes.js";
import { gameRouteOptions, type GameAccess } from "../../../http/gameAccess.js";
import type { GameSessions } from "../../../ports/gameSession.js";
import { createReportReader } from "./reportReader.js";

export function queryRoutes(
  instance: FastifyInstance,
  db: Db,
  { own, interactive }: GameAccess,
  roleByOwner: GameSessions["role"],
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const { base, headers, params, config } = gameRouteOptions();
  const battles = "/api/v1/game/battle-reports";
  const reader = createReportReader(db, roleByOwner);
  const queryConfig = { ...accountRateLimit(12), recheckAfterBody: true };
  app.post(
    base + "/contacts",
    {
      config: queryConfig,
      schema: {
        params,
        headers,
        body: c.GameContactsRequestSchema,
        response: response(c.GameContactsSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, (send) =>
          gameContacts(role.id, req.body, send),
        ),
      );
    },
  );
  app.post(
    base + "/camp/records",
    {
      config: queryConfig,
      schema: {
        params,
        headers,
        body: c.CampRecordsRequestSchema,
        response: response(c.CampRecordsSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, (send) =>
          campRecords(role.id, req.body, send),
        ),
      );
    },
  );
  app.post(
    base + "/salt/groups",
    {
      config: queryConfig,
      schema: {
        params,
        headers,
        body: c.SaltGroupsRequestSchema,
        response: response(c.SaltGroupsSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      if (req.body.date > shanghaiDay())
        throw new ApiError(400, "VALIDATION_ERROR", "分组日期不能晚于今天");
      if (shanghaiWeekday(req.body.date) !== 6)
        throw new ApiError(400, "VALIDATION_ERROR", "盐场分组日期仅限周六");
      return success(
        req,
        await interactive(reply, role, (send) =>
          saltGroups(role.id, req.body.date, send),
        ),
      );
    },
  );
  app.post(
    base + "/peach/live",
    {
      config: queryConfig,
      schema: {
        params,
        headers,
        body: c.PeachLiveRequestSchema,
        response: response(c.PeachLiveSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      if (!peachWindow())
        return success(
          req,
          c.PeachLiveSchema.parse({
            roleId: role.id,
            date: shanghaiDay(),
            checkedAt: iso(),
            status: "outside_window",
          }),
        );
      return success(
        req,
        await interactive(reply, role, (send) => peachLive(role.id, send)),
      );
    },
  );
  app.post(
    base + "/rankings",
    {
      config,
      schema: {
        params,
        headers,
        body: c.RankingRequestSchema,
        response: response(c.RankingSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, (send) =>
          readRanking(role.id, req.body, send),
        ),
      );
    },
  );
  app.get(
    base + "/duels/:reportId/summary.svg",
    {
      config,
      exposeHeadRoute: false,
      schema: {
        params: c.DuelImageParamsSchema,
        response: {
          200: {
            description: "单场切磋摘要图",
            content: { "image/svg+xml": { schema: c.DuelImageSchema } },
          },
          "4xx": c.ApiErrorBodySchema,
          "5xx": c.ApiErrorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const role = own(req);
      const { reportId } = req.params;
      const svg = duelImage(reader.duel(identity(req).user.id, role.id, reportId));
      return reply
        .header(
          "Content-Disposition",
          `attachment; filename="duel-${reportId}.svg"`,
        )
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("X-Content-Type-Options", "nosniff")
        .type("image/svg+xml; charset=utf-8")
        .send(svg);
    },
  );
  app.post(
    base + "/salt/alliances",
    {
      config,
      schema: {
        params,
        headers,
        body: c.SaltAlliancesRequestSchema,
        response: response(c.SaltAlliancesSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, (send) =>
          liveAlliances(send, role.id, req.body),
        ),
      );
    },
  );
  registerPeachLineupRoutes(app, {
    base,
    config,
    params,
    headers,
    own,
    findPeachReport: reader.peach,
    interactive,
  });
  app.get(
    battles,
    {
      schema: {
        querystring: c.ReportQuerySchema,
        response: response(c.ReportsSchema),
      },
    },
    async (req) => success(req, reader.list(identity(req).user.id, req.query)),
  );
  app.get(
    battles + "/monthly",
    {
      schema: {
        querystring: c.MonthlyReportsQuerySchema,
        response: response(c.MonthlyReportsSchema),
      },
    },
    async (req) => success(req, reader.monthly(identity(req).user.id, req.query)),
  );
  app.get(
    battles + "/:id",
    { schema: { params: c.ItemIdSchema, response: response(c.ReportSchema) } },
    async (req) => success(req, reader.one(identity(req).user.id, req.params.id)),
  );
}
