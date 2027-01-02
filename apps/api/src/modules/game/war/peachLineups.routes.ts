import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../core/time.js";
import { conflict, missing } from "../../../core/errors.js";
import { success, response } from "../../../http/response.js";
import type { GameAccess, gameRouteOptions } from "../../../http/gameAccess.js";
import { queryPeachOpponentTeam, queryPeachOpponentLineups } from "./peachLineups.js";

const MAX_BATCH_MEMBERS = 50;

export function registerPeachLineupRoutes(
  app: FastifyInstance,
  deps: GameAccess & ReturnType<typeof gameRouteOptions> & {
    findPeachReport: (userId: string, roleId: string, reportId: string) => unknown;
  },
) {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { base, config, params, headers, own, findPeachReport, interactive } =
    deps;

  function loadVerifiedPeachReport(
    role: Role,
    reportId: string,
    expectedUpdatedAt: string,
  ) {
    const raw = findPeachReport(role.userId, role.id, reportId);
    const report = c.WarReportSchema.safeParse(raw).data;
    if (
      !report ||
      report.mode !== "peach" ||
      report.roleId !== role.id ||
      report.id !== reportId
    )
      throw missing();
    if (report.updatedAt !== expectedUpdatedAt) throw conflict();
    return report;
  }

  typed.post(
    base + "/peach/lineup",
    {
      config,
      schema: {
        params,
        headers,
        body: c.PeachLineupRequestSchema,
        response: response(c.PeachLineupSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const { reportId, memberId, expectedUpdatedAt } = req.body;
      const report = loadVerifiedPeachReport(role, reportId, expectedUpdatedAt);
      if (!report.opponent?.members.some((m) => m.id === memberId))
        throw missing();
      const targetId = Number(memberId);
      const team = await interactive(reply, role, (send) =>
        queryPeachOpponentTeam(send, targetId),
      );
      return success(req, {
        roleId: role.id,
        reportId,
        memberId,
        source: "current" as const,
        checkedAt: iso(),
        team,
      });
    },
  );

  typed.post(
    base + "/peach/lineups",
    {
      config,
      schema: {
        params,
        headers,
        body: c.PeachLineupsRequestSchema,
        response: response(c.PeachLineupsSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const { reportId, expectedUpdatedAt, memberIds } = req.body;
      const report = loadVerifiedPeachReport(role, reportId, expectedUpdatedAt);
      const opponentIds = new Set(
        (report.opponent?.members ?? [])
          .map((m) => m.id)
          .filter(
            (id): id is string =>
              typeof id === "string" &&
              c.PeachLineupRequestSchema.shape.memberId.safeParse(id).success,
          ),
      );
      let targetMemberIds: string[];
      if (memberIds !== undefined) {
        if (memberIds.some((id) => !opponentIds.has(id))) throw missing();
        targetMemberIds = memberIds;
      } else {
        targetMemberIds = [...opponentIds].slice(0, MAX_BATCH_MEMBERS);
      }
      const items =
        targetMemberIds.length === 0
          ? []
          : await interactive(reply, role, (send) =>
              queryPeachOpponentLineups(send, targetMemberIds),
            );
      return success(req, {
        roleId: role.id,
        reportId,
        source: "current" as const,
        checkedAt: iso(),
        items,
      });
    },
  );
}
