import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import {
  parseOpponentProfile,
  parsePeachTeam,
  type ParsedOpponentProfile,
} from "@xyzw/protocol";
import { reports } from "../../../db/schema/game.js";
import type { Role } from "../../../db/schema/roles.js";
import { iso } from "../../../plugins/auth.js";
import { conflict, missing, success } from "../../../plugins/errorHandler.js";
import { GameFailure } from "../../../scheduler/gameFailure.js";
import { response } from "../../auth/auth.routes.js";
import type { Send } from "../actions.js";

const BATCH_CONCURRENCY = 3;
const MAX_BATCH_MEMBERS = 50;

function mergePeachTeamWithProfile(
  parsed: NonNullable<ReturnType<typeof parsePeachTeam>>,
  detail: ParsedOpponentProfile | null,
): c.PeachTeam {
  if (!detail) {
    return {
      heroes: parsed.heroes,
      teamPower: parsed.teamPower,
    };
  }

  const slotByHero = new Map<number, number>(
    (parsed.slots ?? []).map((item) => [item.heroId, item.slot]),
  );
  const skinByHero = new Map<number, number>(
    (parsed.skins ?? []).map((item) => [item.heroId, item.skinId]),
  );

  const heroDetails: c.PeachHeroDetail[] = parsed.heroes
    .map((heroId) => {
      const extra = detail.heroesById.get(heroId);
      const slot = extra?.slot ?? slotByHero.get(heroId);
      const skinId = extra?.skinId ?? skinByHero.get(heroId);
      return {
        heroId,
        ...(slot !== undefined ? { slot } : {}),
        ...(extra?.level !== undefined ? { level: extra.level } : {}),
        ...(extra?.star !== undefined ? { star: extra.star } : {}),
        ...(extra?.power !== undefined ? { power: extra.power } : {}),
        ...(skinId !== undefined ? { skinId } : {}),
        ...(extra?.redQuench !== undefined ? { redQuench: extra.redQuench } : {}),
        ...(extra?.quenchHoles !== undefined
          ? { quenchHoles: extra.quenchHoles }
          : {}),
        ...(extra?.holyBeastActive !== undefined
          ? { holyBeastActive: extra.holyBeastActive }
          : {}),
        ...(extra?.holyBeastLevel !== undefined
          ? { holyBeastLevel: extra.holyBeastLevel }
          : {}),
        ...(extra?.holyBeastStars !== undefined
          ? { holyBeastStars: extra.holyBeastStars }
          : {}),
        ...(extra?.artifactId !== undefined
          ? { artifactId: extra.artifactId }
          : {}),
        ...(extra?.pearlId !== undefined ? { pearlId: extra.pearlId } : {}),
        ...(extra?.pearlSkillId !== undefined
          ? { pearlSkillId: extra.pearlSkillId }
          : {}),
        ...(extra?.pearlSlotColors !== undefined
          ? { pearlSlotColors: extra.pearlSlotColors }
          : {}),
      };
    })
    .sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99) || a.heroId - b.heroId);

  const hasAllRedQuench = parsed.heroes.every(
    (heroId) => detail.heroesById.get(heroId)?.redQuench !== undefined,
  );
  const heroRedQuenches = hasAllRedQuench
    ? parsed.heroes.map((heroId) => detail.heroesById.get(heroId)!.redQuench!)
    : undefined;

  const withRed = heroDetails.filter((h) => h.redQuench !== undefined);
  const redQuenchTotal =
    withRed.length > 0
      ? withRed.reduce((sum, h) => sum + (h.redQuench ?? 0), 0)
      : detail.fallbackRedQuench !== null
        ? detail.fallbackRedQuench
        : undefined;

  const withHb = heroDetails.filter((h) => h.holyBeastActive !== undefined);
  const holyBeastCount =
    withHb.length > 0
      ? withHb.filter((h) => h.holyBeastActive === true).length
      : undefined;

  const resolvedPower =
    parsed.teamPower && parsed.teamPower !== "0"
      ? parsed.teamPower
      : detail.power ?? parsed.teamPower;

  return {
    heroes: parsed.heroes,
    teamPower: resolvedPower,
    heroDetails,
    ...(heroRedQuenches !== undefined ? { heroRedQuenches } : {}),
    ...(redQuenchTotal !== undefined ? { redQuenchTotal } : {}),
    ...(holyBeastCount !== undefined ? { holyBeastCount } : {}),
  };
}

export async function queryPeachOpponentTeam(
  send: Send,
  targetId: number,
): Promise<c.PeachTeam | null> {
  const parsed = parsePeachTeam(
    await send("role_gettargetteam", { targetId }),
    targetId,
  );
  if (!parsed) return null;

  let detail: ParsedOpponentProfile | null = null;
  try {
    detail = parseOpponentProfile(
      await send("rank_getroleinfo", {
        roleId: targetId,
        includeBottleTeam: false,
        isSearch: false,
        bottleType: 0,
        includeHero: true,
        includeHeroDetail: true,
        includePearl: true,
      }),
      targetId,
    );
  } catch (error) {
    if (error instanceof GameFailure && !error.rejected) {
      throw error;
    }
    detail = null;
  }

  return mergePeachTeamWithProfile(parsed, detail);
}

export async function queryPeachOpponentLineups(
  send: Send,
  memberIds: readonly string[],
): Promise<Array<{ memberId: string; team: c.PeachTeam | null }>> {
  const results = new Map<string, c.PeachTeam | null>();
  const queue = [...memberIds];

  async function worker() {
    for (let memberId = queue.shift(); memberId; memberId = queue.shift()) {
      const targetId = Number(memberId);
      if (!Number.isSafeInteger(targetId) || targetId <= 0) {
        results.set(memberId, null);
        continue;
      }
      try {
        results.set(memberId, await queryPeachOpponentTeam(send, targetId));
      } catch (error) {
        if (error instanceof GameFailure && error.rejected) {
          results.set(memberId, null);
          continue;
        }
        if (error instanceof GameFailure && !error.rejected) {
          queue.length = 0;
          throw error;
        }
        results.set(memberId, null);
      }
    }
  }

  const workers = await Promise.allSettled(
    Array.from(
      { length: Math.min(BATCH_CONCURRENCY, queue.length) },
      worker,
    ),
  );
  for (const workerResult of workers) {
    if (workerResult.status === "rejected") throw workerResult.reason;
  }

  return memberIds.map((memberId) => ({
    memberId,
    team: results.get(memberId) ?? null,
  }));
}

export function registerPeachLineupRoutes(
  app: FastifyInstance,
  deps: {
    base: string;
    config: Record<string, unknown>;
    params: typeof c.RoleParamsSchema;
    headers: unknown;
    own: (req: FastifyRequest & { params: { roleId: string } }) => Role;
    findPeachReport: (userId: string, roleId: string, reportId: string) => unknown;
    interactive: <T>(
      reply: FastifyReply,
      role: Role,
      work: (send: Send) => Promise<T>,
    ) => Promise<T>;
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

export function peachReportFilter(roleId: string, reportId: string) {
  return and(
    eq(reports.id, reportId),
    eq(reports.roleId, roleId),
    eq(reports.mode, "peach"),
  );
}
