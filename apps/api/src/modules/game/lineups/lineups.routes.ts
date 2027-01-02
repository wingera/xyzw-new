import { randomUUID } from "node:crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import { lineups } from "../../../db/schema/game.js";
import type { Db } from "../../../db/client.js";
import { iso } from "../../../core/time.js";
import { accountRateLimit } from "../../../http/rateLimit.js";
import { success, response } from "../../../http/response.js";
import { missing, conflict } from "../../../core/errors.js";
import type { PaceWait } from "../battles.js";
import { currentLineups, readLineupAssets } from "./lineupAssets.js";
import { previewLineup, stale } from "./lineupReview.js";
import { applyReviewedLineup } from "./lineupApply.js";
import { paceLineup } from "./pace.js";
import { createLineupApplications } from "./lineupApplications.js";
import { gameRouteOptions, type GameAccess } from "../sessions/interactive.http.js";

export function lineupRoutes(
  instance: FastifyInstance,
  db: Db,
  { own, interactive }: GameAccess,
  wait?: PaceWait,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const { base, headers, params, config } = gameRouteOptions();
  const applications = createLineupApplications(db);
  const path = base + "/lineups", one = path + "/:id";
  app.get(
    path + "/current",
    {
      config,
      exposeHeadRoute: false,
      schema: { params, response: response(c.TeamsSchema) },
    },
    async (req, reply) =>
      success(
        req,
        await interactive(reply, own(req), async (send) =>
          currentLineups(send),
        ),
      ),
  );
  app.get(
    path,
    { schema: { params, response: response(c.LineupsSchema) } },
    async (req) =>
      success(req, {
        items: db
          .select()
          .from(lineups)
          .where(eq(lineups.roleId, own(req).id))
          .all()
          .map((r) => r.preset),
      }),
  );
  app.post(
    path,
    {
      config,
      schema: {
        headers,
        params,
        body: c.CreateLineupSchema,
        response: response(c.CloudLineupSchema),
      },
    },
    async (req, reply) => {
      const role = own(req),
        body = req.body;
      let snapshot: c.CloudLineup["snapshot"] = null;
      if ("teamId" in body) {
        const state = await interactive(reply, role, async (send) =>
          currentLineups(send),
        );
        snapshot = state.items.find((s) => s.teamId === body.teamId) ?? null;
        if (!snapshot?.heroes.length) throw conflict();
      }
      const preset = c.CloudLineupSchema.parse({
        ...body,
        id: randomUUID(),
        updatedAt: iso(),
        snapshot,
        slots:
          "slots" in body
            ? body.slots
            : snapshot?.heroes.map((h, i) => ({
                slot:
                  h.position +
                  (snapshot.heroes.some((hero) => hero.position === 0) ? 1 : 0),
                heroName: String(h.heroId),
                roleTag: i === 0 ? "主C" : "辅助",
              })),
      });
      db.insert(lineups)
        .values({ roleId: role.id, id: preset.id, preset })
        .run();
      return success(req, preset);
    },
  );
  function lookup(
    req: FastifyRequest & { params: z.infer<typeof c.LineupParamsSchema> },
  ) {
    const role = own(req);
    const filter = and(
      eq(lineups.roleId, role.id),
      eq(lineups.id, req.params.id),
    );
    const row = db.select().from(lineups).where(filter).get();
    if (!row) throw missing();
    return { role, filter, preset: row.preset };
  }
  app.patch(
    one,
    {
      config,
      schema: {
        headers,
        params: c.LineupParamsSchema,
        body: c.RenameLineupSchema,
        response: response(c.CloudLineupSchema),
      },
    },
    async (req) => {
      const { filter, preset } = lookup(req);
      const next = {
        ...preset,
        ...req.body,
        updatedAt: iso(Math.max(Date.now(), Date.parse(preset.updatedAt) + 1)),
      };
      db.update(lineups).set({ preset: next }).where(filter).run();
      return success(req, next);
    },
  );
  app.delete(
    one,
    {
      config,
      schema: {
        headers,
        params: c.LineupParamsSchema,
        response: response(c.RoleDeleteSchema),
      },
    },
    async (req) => {
      db.delete(lineups).where(lookup(req).filter).run();
      return success(req, { deleted: true as const });
    },
  );
  function lineupTarget(
    req: Parameters<typeof lookup>[0],
    expectedUpdatedAt?: string,
  ) {
    const { role, preset, filter } = lookup(req);
    const snapshot = preset.snapshot;
    if (!snapshot?.heroes.length)
      throw stale("手工草稿或空快照不能应用，请先从游戏采集阵容");
    if (
      expectedUpdatedAt !== undefined &&
      expectedUpdatedAt !== preset.updatedAt
    )
      throw stale("云端阵容已更新，请刷新后再预览");
    function checkVersion() {
      const current = db.select().from(lineups).where(filter).get()?.preset;
      if (current?.updatedAt !== preset.updatedAt)
        throw stale("云端阵容已变更或删除，已停止操作");
    }
    return {
      role,
      target: {
        roleId: role.id,
        id: preset.id,
        updatedAt: preset.updatedAt,
        snapshot,
      },
      checkVersion,
    };
  }
  app.post(
    one + "/preview",
    {
      config,
      schema: {
        headers,
        params: c.LineupParamsSchema,
        body: c.LineupPreviewRequestSchema,
        response: response(c.LineupPreviewSchema),
      },
    },
    async (req, reply) => {
      const { role, target, checkVersion } = lineupTarget(
        req,
        req.body.expectedUpdatedAt,
      );
      const preview = await interactive(reply, role, async (send) => {
        const state = await readLineupAssets(send);
        checkVersion();
        return previewLineup(target, state);
      });
      return success(req, preview);
    },
  );
  async function runReviewedLineup(
    req: Parameters<typeof lookup>[0],
    reply: FastifyReply,
    input: c.ApplyLineupRequest,
    reportProgress?: (progress: c.LineupExecutionProgress) => void,
  ) {
    const { role, target, checkVersion } = lineupTarget(req, input.preview.expectedUpdatedAt);
    return interactive(reply, role, async (send, _enter, signal) => {
      const guarded = paceLineup(async (command, payload) => {
        checkVersion();
        const result = await send(command, payload);
        checkVersion();
        return result;
      }, signal, wait);
      return applyReviewedLineup(guarded, target, input, reportProgress);
    });
  }
  app.post(
    one + "/apply",
    {
      config,
      schema: {
        headers,
        params: c.LineupParamsSchema,
        body: c.ApplyLineupRequestSchema,
        response: response(c.TeamsSchema),
      },
    },
    async (req, reply) => success(req, await runReviewedLineup(req, reply, req.body)),
  );
  app.post(
    one + "/applications",
    {
      config: { ...accountRateLimit(12), recheckAfterBody: true },
      schema: {
        headers,
        params: c.LineupParamsSchema,
        body: c.ConfirmLineupApplicationSchema,
        response: response(c.LineupApplicationReceiptSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(req, await applications.submit(role.id, req.params.id, req.body,
        (report) => runReviewedLineup(req, reply, req.body, report),
      ));
    },
  );
  app.get(
    path + "/applications/:requestId",
    {
      config: accountRateLimit(60),
      schema: {
        params: c.LineupApplicationParamsSchema,
        response: response(c.LineupApplicationReceiptSchema),
      },
    },
    async (req) => success(req, applications.get(own(req).id, req.params.requestId)),
  );
}
