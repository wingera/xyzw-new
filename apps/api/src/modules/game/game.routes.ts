import { randomUUID } from "node:crypto";
import { z } from "zod";
import { isNull, and, desc, eq, gte, lt } from "drizzle-orm";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import {
  readResourceLogs,
  operationBatch,
} from "../task-control/operationLogs.js";
import { lineups, presets, reports, samples } from "../../db/schema/game.js";
import { roles } from "../../db/schema/roles.js";
import type { Db } from "../../db/client.js";
import { identity, iso } from "../../plugins/auth.js";
import { accountRateLimit } from "../../plugins/security.js";
import {
  success,
  missing,
  conflict,
  ApiError,
} from "../../plugins/errorHandler.js";
import { gameAccess } from "./sessions/interactive.js";
import {
  shanghaiDay,
  saltMap,
  liveAlliances,
  withSaltKillDeathRatios,
} from "./reports.js";
import { arenaRoutes } from "./arena/arena.routes.js";
import { readRanking } from "./rankings.js";
import {
  campRecords,
  saltGroups,
  peachWindow,
  peachLive,
  gameContacts,
} from "./gameQueries.js";
import { duelImage } from "./duelImage.js";
import { monthlyReports } from "./warMonthly.js";
import { parseCampTeam } from "@xyzw/protocol";
import { response } from "../auth/auth.routes.js";
import type { Scheduler } from "../../scheduler/tasks.js";
import {
  readPushLineups,
  savePushLineups,
  previewPushLineups,
} from "./pushLineups.js";
import { readPushLogs } from "./pushLogs.js";
import { readCampStrategy, saveCampStrategy } from "./campStrategy.js";
import { previewStrategy } from "../../scheduler/campStrategy.js";
import { previewCamp } from "../../scheduler/camp.js";
import { resourceBatchService } from "./resourceBatches.js";
import { verifyBatch } from "./resourceBatchExecution.js";
import { lastResources, sample } from "./resources.js";
import { action } from "./actions.js";
import type { PaceWait } from "./battles.js";
import { monthlyPeriod, monthlyStatus } from "./monthly.js";
import { h5RequestConfig, h5Cookie } from "./h5Auth.routes.js";
import { H5_TTL_SECONDS } from "./h5Runtime.js";
import { currentLineups, readLineupAssets } from "./lineupAssets.js";
import { previewLineup, stale } from "./lineupReview.js";
import { applyReviewedLineup } from "./lineupApply.js";
import { paceLineup } from "./lineups/pace.js";
import { createLineupApplications } from "./lineupApplications.js";
export function gameRoutes(
  instance: FastifyInstance,
  db: Db,
  tasks: Scheduler,
  options: { secureCookies?: boolean; wait?: PaceWait } = {},
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const headers = c.CsrfHeaderSchema.loose(),
    params = c.RoleParamsSchema;
  const config = { rateLimit: { max: 12, timeWindow: "1 minute" } };
  const base = "/api/v1/game/roles/:roleId",
    path = base + "/lineups",
    one = path + "/:id";
  const { own, interactive } = gameAccess(tasks);
  arenaRoutes(instance, db, { own, interactive });
  const batches = resourceBatchService(
    db, tasks, () => app.log.error("资源批次终态写入失败"), options.wait,
  );
  app.addHook("onClose", batches.close);
  const applications = createLineupApplications(db);
  const collection = base + "/resource-batches";
  const batchPath = collection + "/:batchId";
  const batchResponse = response(c.ResourceBatchSchema);
  const control = {
    params: c.ResourceBatchParamsSchema,
    headers,
    body: c.ResourceBatchControlSchema,
  };
  app.post(
    collection,
    {
      bodyLimit: 160 * 1024,
      config: { ...config, recheckAfterBody: true },
      schema: {
        params,
        headers,
        body: c.ResourceBatchStartSchema,
        response: batchResponse,
      },
    },
    async (req) => success(req, await batches.start(own(req), req.body)),
  );
  app.get(
    collection,
    {
      schema: {
        params,
        querystring: c.ResourceBatchQuerySchema,
        response: response(c.ResourceBatchLookupSchema),
      },
    },
    async (req) => {
      const roleId = own(req).id;
      return success(req, {
        roleId,
        batch: batches.lookup(roleId, req.query.requestId),
      });
    },
  );
  app.get(
    batchPath,
    {
      schema: { params: c.ResourceBatchParamsSchema, response: batchResponse },
    },
    async (req) => success(req, batches.read(own(req).id, req.params.batchId)),
  );
  app.post(
    batchPath + "/stop",
    {
      config,
      schema: { ...control, response: batchResponse },
    },
    async (req) => success(req, batches.stop(own(req).id, req.params.batchId)),
  );
  app.post(
    batchPath + "/verify",
    {
      config,
      schema: {
        ...control,
        response: response(c.ResourceBatchVerificationSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const batch = batches.read(role.id, req.params.batchId);
      if (batch.status === "running" || batch.status === "stopping")
        throw conflict();
      return success(
        req,
        await interactive(reply, role, (send) => verifyBatch(send, batch)),
      );
    },
  );
  app.get(
    base + "/resources",
    {
      config,
      schema: { params, response: response(c.ResourcesSchema.nullable()) },
    },
    async (req) => {
      const role = own(req);
      const row = db
        .select()
        .from(samples)
        .where(eq(samples.roleId, role.id))
        .get();
      return success(req, lastResources(row ?? null));
    },
  );
  app.post(
    base + "/resources/refresh",
    {
      config: { ...config, recheckAfterBody: true },
      schema: {
        params,
        headers,
        body: c.ResourcesRefreshRequestSchema.optional(),
        response: response(c.ResourcesSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, async (send) =>
          sample(db, role.id, await send("role_getroleinfo")),
        ),
      );
    },
  );
  app.get(
    base + "/resource-logs",
    {
      schema: {
        params,
        querystring: c.ResourceLogsQuerySchema,
        response: response(c.ResourceLogsSchema),
      },
    },
    async (req) => success(req, readResourceLogs(db, own(req).id, req.query)),
  );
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
      }, signal, options.wait);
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
  const player = base + "/h5";
  const cookieOptions = h5Cookie(options.secureCookies ?? false);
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
  const battles = "/api/v1/game/battle-reports";
  const strategyPath = base + "/camp/strategy";
  app.get(
    strategyPath,
    { schema: { params, response: response(c.CampStrategyRecordSchema) } },
    async (req) => success(req, readCampStrategy(db, own(req))),
  );
  app.put(
    strategyPath,
    {
      config,
      schema: {
        params,
        headers,
        body: c.UpdateCampStrategySchema,
        response: response(c.CampStrategyRecordSchema),
      },
    },
    async (req) => success(req, saveCampStrategy(db, own(req), req.body)),
  );
  app.post(
    strategyPath + "/preview",
    {
      config,
      schema: {
        params,
        headers,
        body: c.CampStrategyPreviewRequestSchema,
        response: response(c.CampStrategyPreviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const result = await previewStrategy(role.id, req.body.strategy, (work) =>
        interactive(reply, role, async (send) =>
          work(await send("club_getinfo"), (targetId) =>
            send("club_gettargetteam", { targetId }),
          ),
        ),
      );
      return success(req, result);
    },
  );
  app.post(
    base + "/camp/preview",
    {
      config,
      schema: {
        params,
        headers,
        body: c.CampPreviewRequestSchema,
        response: response(c.CampPreviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      const result = await previewCamp(
        role.id,
        req.body.reserveCount ?? 0,
        () => interactive(reply, role, (send) => send("club_getinfo")),
      );
      return success(req, result);
    },
  );
  const pushPath = base + "/push/lineups";
  app.get(
    pushPath,
    { schema: { params, response: response(c.PushLineupRecordSchema) } },
    async (req) => success(req, readPushLineups(db, own(req))),
  );
  app.put(
    pushPath,
    {
      config,
      schema: {
        params,
        headers,
        body: c.UpdatePushLineupsSchema,
        response: response(c.PushLineupRecordSchema),
      },
    },
    async (req) => success(req, savePushLineups(db, own(req), req.body)),
  );
  app.post(
    pushPath + "/preview",
    {
      config,
      schema: {
        params,
        headers,
        body: c.PushLineupPreviewRequestSchema,
        response: response(c.PushLineupPreviewSchema),
      },
    },
    async (req, reply) => {
      const role = own(req);
      return success(
        req,
        await interactive(reply, role, (send) =>
          previewPushLineups(role.id, req.body.lineups, send),
        ),
      );
    },
  );
  app.get(
    base + "/push/logs",
    {
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
      schema: {
        params,
        querystring: c.PushLogsQuerySchema,
        response: response(c.PushLogsSchema),
      },
    },
    async (req) => success(req, readPushLogs(db, own(req), req.query)),
  );
  app.get(
    base + "/push/status",
    { schema: { params, response: response(c.PushStatusSchema) } },
    async (req) =>
      success(req, c.PushStatusSchema.parse(tasks.pushSnapshot(own(req)))),
  );
  async function legacyResourceAction(
    reply: FastifyReply,
    role: ReturnType<typeof own>,
    input: c.ResourceAction,
  ) {
    if (input.actionId === "monthly.fill" && !input.fish && !input.arena)
      return {
        ...(await interactive(reply, role, monthlyStatus)),
        completed: { fish: 0, arena: 0 },
      };
    if (reply.raw.destroyed) throw conflict();
    const { batchId } = await batches.start(role, {
      requestId: randomUUID(),
      action: input,
    });
    const stopOnClose = () => {
      if (!reply.raw.writableFinished) batches.abort(role.id, batchId);
    };
    reply.raw.once("close", stopOnClose);
    let batch: c.ResourceBatch;
    try {
      if (reply.raw.destroyed) stopOnClose();
      batch = await batches.settled(role.id, batchId);
    } finally {
      reply.raw.off("close", stopOnClose);
    }
    const reason = batch.reason;
    const monthlyStop = c.MonthlyStopSchema.safeParse(reason);
    if (
      input.actionId === "monthly.fill" &&
      batch.progress &&
      (batch.status === "completed" || monthlyStop.success)
    ) {
      const initialPeriod = monthlyPeriod(Date.parse(batch.startedAt));
      const currentPeriod = monthlyPeriod();
      return {
        batchId,
        period: currentPeriod.date === initialPeriod.date
          ? currentPeriod
          : initialPeriod,
        progress: batch.progress,
        completed: {
          fish: batch.lines.find((line) => line.key === "normal-fishing-rod")
            ?.completed ?? 0,
          arena: batch.lines.find((line) => line.key === "arena-ticket")
            ?.completed ?? 0,
        },
        stoppedReason: monthlyStop.success ? monthlyStop.data : undefined,
      };
    }
    if (batch.status === "completed" || reason === "no_eligible_target")
      return {
        batchId,
        count: batch.lines[0]!.completed,
        ...(reason === "no_eligible_target" && { arenaStopped: reason }),
      };
    const stateConflict =
      reason === "arena_closed" ||
      reason === "insufficient_balance" ||
      reason === "period_changed";
    throw new ApiError(
      stateConflict ? 409 : 502,
      stateConflict ? "CONFLICT" : "PROTOCOL_ERROR",
      "资源批次已停止，请核对执行结果",
      [{ batchId, reason }],
    );
  }
  app.post(
    base + "/actions",
    {
      config,
      schema: {
        headers,
        params,
        body: c.RoleActionSchema,
        response: response(c.ActionResponseSchema),
      },
    },
    async (req, reply) => {
      const role = own(req),
        { actionId } = req.body;
      if ("date" in req.body && req.body.date && req.body.date > shanghaiDay())
        throw new ApiError(400, "VALIDATION_ERROR", "战报日期不能晚于今天");
      const input = req.body;
      if (
        input.actionId === "chest" ||
        input.actionId === "fish" ||
        input.actionId === "recruit" ||
        input.actionId === "arena" ||
        input.actionId === "monthly.fill"
      ) {
        const result = await legacyResourceAction(reply, role, input);
        return success(req, {
          actionId,
          executedAt: iso(),
          ...result,
        });
      }
      const state =
        actionId === "level" ? tasks.pushStatus(role, "level") : undefined;
      const batch = operationBatch(db, role.id);
      const result = state?.running
        ? state
        : actionId === "push.start" ||
            actionId === "push.logs" ||
            actionId === "push.stop"
          ? tasks.pushStatus(role, actionId)
          : await interactive(reply, role, async (send, enter) => {
              if (input.actionId === "salt.map") return saltMap(send, enter);
              return action(db, role.id, input, batch.wrap(send, actionId));
            });
      return success(req, {
        actionId,
        executedAt: iso(),
        ...(batch.id && { batchId: batch.id }),
        ...state,
        ...result,
      });
    },
  );
  const visible = (owner: string) =>
    db
      .select({ report: reports.report })
      .from(reports)
      .innerJoin(
        roles,
        and(
          eq(roles.id, reports.roleId),
          eq(roles.userId, owner),
          isNull(roles.deletedAt),
        ),
      );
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
      const row = visible(identity(req).user.id)
        .where(
          and(
            eq(reports.id, reportId),
            eq(reports.roleId, role.id),
            eq(reports.mode, "duel"),
          ),
        )
        .get();
      const parsed = c.MatchReportSchema.safeParse(row?.report);
      if (
        !parsed.success ||
        parsed.data.id !== reportId ||
        parsed.data.roleId !== role.id ||
        parsed.data.mode !== "duel"
      )
        throw missing();
      const svg = duelImage(parsed.data);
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
  app.post(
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
      const row = visible(role.userId)
        .where(
          and(
            eq(reports.id, reportId),
            eq(reports.roleId, role.id),
            eq(reports.mode, "peach"),
          ),
        )
        .get();
      const report = c.WarReportSchema.safeParse(row?.report).data;
      if (
        !report ||
        report.mode !== "peach" ||
        report.roleId !== role.id ||
        report.id !== reportId
      )
        throw missing();
      if (report.updatedAt !== expectedUpdatedAt) throw conflict();
      if (!report.opponent?.members.some((m) => m.id === memberId))
        throw missing();
      const targetId = Number(memberId);
      const team = await interactive(reply, role, async (send) =>
        parseCampTeam(await send("role_gettargetteam", { targetId }), targetId),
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
  app.get(
    battles,
    {
      schema: {
        querystring: c.ReportQuerySchema,
        response: response(c.ReportsSchema),
      },
    },
    async (req) => {
      const owner = identity(req).user.id,
        id = req.query.roleId;
      if (id) tasks.role(owner, id);
      return success(req, {
        items: visible(owner)
          .where(
            and(
              id ? eq(reports.roleId, id) : undefined,
              req.query.mode ? eq(reports.mode, req.query.mode) : undefined,
            ),
          )
          .orderBy(desc(reports.foughtAt), desc(reports.id))
          .limit(100)
          .all()
          .map(({ report }) =>
            c.ReportListItemSchema.parse(withSaltKillDeathRatios(report, false)),
          ),
      });
    },
  );
  app.get(
    battles + "/monthly",
    {
      schema: {
        querystring: c.MonthlyReportsQuerySchema,
        response: response(c.MonthlyReportsSchema),
      },
    },
    async (req) => {
      const owner = identity(req).user.id;
      const { month, mode, roleId } = req.query;
      tasks.role(owner, roleId);
      const start = Date.parse(month + "-01T00:00:00+08:00");
      const [year, num] = month.split("-").map(Number);
      const end = Date.UTC(year!, num!, 1) - 8 * 3600000;
      const rows = visible(owner)
        .where(
          and(
            eq(reports.roleId, roleId),
            eq(reports.mode, mode),
            gte(reports.foughtAt, iso(start)),
            lt(reports.foughtAt, iso(end)),
          ),
        )
        .orderBy(reports.foughtAt)
        .all();
      return success(
        req,
        monthlyReports(
          req.query,
          rows.map((r) => r.report),
        ),
      );
    },
  );
  app.get(
    battles + "/:id",
    { schema: { params: c.ItemIdSchema, response: response(c.ReportSchema) } },
    async (req) => {
      const row = visible(identity(req).user.id)
        .where(eq(reports.id, req.params.id))
        .get();
      if (!row) throw missing();
      return success(req, withSaltKillDeathRatios(row.report));
    },
  );
}
