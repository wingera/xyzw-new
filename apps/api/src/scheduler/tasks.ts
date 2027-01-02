import { commandFailure, GameFailure } from "./gameFailure.js";
import { taskFailure } from "./schedules/report.js";
import { taskCommands } from "./schedules/commands.js";
import { runExtras } from "./automation/extras.js";
import { reserveOnce } from "./automation/reservation.js";
import { torchSession } from "./automation/torch.js";
import { readAutomation } from "../modules/roles/automationApproval.js";
import {
  automationDefinitions,
  type Definitions,
} from "./automation/definitions.js";
import { runAutomation } from "./automation/runner.js";
import { randomUUID } from "node:crypto";
import { scheduledMessage, scheduledSettings, type ScheduleScope } from "./schedules/plan.js";
import { isNull, and, eq, isNotNull, count, desc, placeholder } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type {
  GameModuleKey,
  GameProtocolAdapter,
  BattlefieldTarget,
  EnterBattlefield,
  TaskRunStatus,
} from "@xyzw/shared";
import type {
  PushLogCategory,
  UpdateTaskScheduleRequest,
} from "@xyzw/contracts";
import type { Db } from "../db/client.js";
import { configs, runs, logs } from "../db/schema/workbench.js";
import {
  createSystemSchedulesController,
  invalidSchedule,
  validateCron,
} from "./systemSchedules.js";
import { roles, type Role } from "../db/schema/roles.js";
import { scannedRoles } from "../db/schema/game.js";
import { users } from "../db/schema/auth.js";
import { iso } from "../plugins/auth.js";
import { ApiError, missing, conflict } from "../plugins/errorHandler.js";
import type { Hub } from "../realtime/hub.js";
import { unseal } from "../infrastructure/crypto.js";
import { saveRoleProfile } from "../modules/roles/profile.js";
import {
  paused,
  readSettings,
  recordLoginConflict,
} from "../modules/roles/settings.js";
import {
  action,
  apexProgress,
  push,
  type Send,
} from "../modules/game/actions.js";
import { defaultPaceWait, type PaceWait } from "../modules/game/battles.js";
import { daily } from "./daily.js";
import { operationBatch } from "../modules/task-control/operationLogs.js";
import type { gameData } from "../config/gameData.js";
import { readPushLineups, PushStopped } from "../modules/game/pushLineups.js";
import { readCampStrategy } from "../modules/game/campStrategy.js";
import { runCamp } from "./camp.js";
import { runApex } from "./apex.js";
import { syncCamp } from "../modules/game/reports.js";
import { createH5Runtime } from "../modules/game/h5Runtime.js";
import type { VerifiedH5Identity } from "../modules/game/h5Bin.js";
import {
  renewableReads,
  type DirectRenewal,
} from "../modules/wechat/renewal.js";

type Run = typeof runs.$inferSelect;
type Job = {
  run: Run;
  done?: Promise<void>;
  position: number;
  abort: AbortController;
  pushing?: boolean;
};
export { validateCron };
export function createScheduler(
  app: FastifyInstance,
  db: Db,
  hub: Hub,
  adapter: GameProtocolAdapter,
  key: string,
  isMaintenance: () => boolean,
  cronEnabled: boolean,
  assets: ReturnType<typeof gameData>,
  battlefieldEnabled: boolean,
  definitions: Definitions = automationDefinitions(),
  renew?: DirectRenewal,
  wait?: PaceWait,
) {
  const jobs = new Map<string, Job>();
  async function connectGame(current: Role, battlefield?: BattlefieldTarget) {
    const { id, userId } = current;
    const token = unseal(key, "role:" + userId + ":" + id, current.encrypted);
    try {
      await adapter.connect(id, token, battlefield);
    } catch {
      throw new GameFailure("游戏 WSS 连接建立失败");
    }
  }
  type OnCancel = (reconnectAfter?: string) => void;
  const interactive = new Map<string, { owner: string; cancelled: boolean; onCancel?: OnCancel }>();
  let closing = false;
  const occupied = (id: string) => jobs.has(id) || interactive.has(id);
  const scanning = new Set<string>();
  const scanKey = (owner: string, identity: VerifiedH5Identity) =>
    JSON.stringify([owner, identity.serverId, identity.gameRoleId]);
  function identityOccupied(owner: string, identity: VerifiedH5Identity) {
    if (scanning.has(scanKey(owner, identity))) return true;
    if (!jobs.size && !interactive.size) return false;
    return db
      .select({ id: roles.id })
      .from(roles)
      .innerJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
      .where(
        and(
          eq(roles.userId, owner),
          isNull(roles.deletedAt),
          eq(scannedRoles.gameRoleId, identity.gameRoleId),
          eq(scannedRoles.serverId, identity.serverId),
        ),
      )
      .all()
      .some(({ id }) => occupied(id));
  }
  function reserveDirectScan(owner: string, identities: VerifiedH5Identity[]) {
    if (
      closing ||
      isMaintenance() ||
      identities.some(
        (i) => identityOccupied(owner, i) || h5.busyIdentity(owner, i),
      )
    )
      throw conflict();
    const keys = identities.map((i) => scanKey(owner, i));
    for (const k of keys) scanning.add(k);
    return () => {
      for (const k of keys) scanning.delete(k);
    };
  }
  const h5 = createH5Runtime({
    db,
    key,
    bundles: assets.bundles,
    features: assets.features,
    role,
    occupied,
    identityOccupied,
    unavailable: () => closing || isMaintenance(),
  });
  function gameBusy(id: string) {
    if (occupied(id) || h5.busy(id)) return true;
    if (!scanning.size && !h5.api.hasH5Players()) return false;
    const row = db
      .select({ owner: roles.userId, identity: scannedRoles })
      .from(roles)
      .innerJoin(scannedRoles, eq(scannedRoles.roleId, roles.id))
      .where(eq(roles.id, id))
      .get();
    return (
      !!row &&
      (scanning.has(scanKey(row.owner, row.identity)) ||
        h5.busyIdentity(row.owner, row.identity))
    );
  }
  // A push can be asleep for several minutes, with no outgoing commands to check.
  let windowTimer: NodeJS.Timeout | undefined;
  function watchWindows() {
    if (closing || windowTimer || (!jobs.size && !interactive.size)) return;
    windowTimer = setTimeout(
      () => {
        windowTimer = undefined;
        for (const id of [...jobs.keys(), ...interactive.keys()]) {
          const owner = jobs.get(id)?.run.userId ?? interactive.get(id)?.owner;
          if (!owner) continue;
          try {
            if (paused(readSettings(db, role(owner, id)))) stop(id);
          } catch {
            stop(id);
          }
        }
        watchWindows();
      },
      60000 - (Date.now() % 60000),
    );
    windowTimer.unref();
  }
  const activeRole = db
    .select({ role: roles })
    .from(roles)
    .innerJoin(users, eq(users.id, roles.userId))
    .where(and(
      eq(roles.userId, placeholder("userId")),
      eq(roles.id, placeholder("id")),
      isNull(roles.deletedAt),
      eq(users.status, "active"),
    ))
    .prepare();
  function role(userId: string, id: string) {
    const row = activeRole.get({ userId, id });
    if (!row) throw missing();
    return row.role;
  }
  function connection(owner: string, id: string, reconnectAfter?: string) {
    hub.emit(owner, {
      type: "role.connection.changed",
      ts: iso(),
      payload: {
        roleId: id,
        state: adapter.getStatus(id),
        ...(reconnectAfter ? { reconnectAfter } : {}),
      },
    });
  }
  // One command session per reservation, including all modules of a task.
  // After the first command no reconnect can replay work or stale readbacks.
  function commandSession(
    initial: Role,
    check: () => void,
    skipDailySnapshot = false,
  ) {
    let current = initial,
      first = true,
      blocked = false;
    const send: Send = async (command, payload) => {
      check();
      if (blocked) throw commandFailure("游戏角色凭证已过期");
      const mayRefresh = first && renewableReads.has(command);
      first = false;
      const issue = () => adapter.sendCommand(current.id, { command, payload });
      let result = await issue();
      check();
      if (!result.ok && result.errorMessage === "游戏角色凭证已过期") {
        // A caller may intentionally catch a failed optional read. Never
        // let it continue on a disconnected or unverified replacement socket.
        blocked = true;
        const fresh =
          renew && mayRefresh && result.command === command
            ? await renew(current, check)
            : undefined;
        check();
        if (fresh) {
          current = fresh.role;
          connection(current.userId, current.id);
          result =
            command === "role_getroleinfo"
              ? { command, ok: true, data: fresh.profile }
              : await issue();
          check();
          blocked = !result.ok || result.command !== command;
        }
      }
      if (result.command !== command) throw commandFailure();
      if (!result.ok) throw commandFailure(result.errorMessage);
      if (command === "role_getroleinfo")
        saveRoleProfile(db, current, result.data, { skipDailySnapshot });
      return result.data;
    };
    return { send, current: () => current };
  }
  function append(
    job: Pick<Job, "run" | "position">,
    message: string,
    level: "info" | "warn" | "error" = "info",
    category?: PushLogCategory,
  ) {
    const entry = {
      id: randomUUID(),
      runId: job.run.id,
      position: job.position++,
      message,
      level,
      createdAt: iso(),
    };
    db.insert(logs)
      .values({
        ...entry,
        pushCategory: category ?? null,
        pushStage: category ? job.run.pushLevel : null,
      })
      .run();
    return () =>
      hub.emit(job.run.userId, {
        type: "task.log.appended",
        ts: entry.createdAt,
        payload: { ...entry, roleId: job.run.roleId },
      });
  }
  function log(
    job: Job,
    message: string,
    level: "info" | "warn" | "error" = "info",
    category?: PushLogCategory,
  ) {
    if (jobs.get(job.run.roleId) === job)
      append(job, message, level, category)();
  }
  function transition(
    job: Pick<Job, "run" | "position">,
    status: TaskRunStatus,
    message: string,
    category: PushLogCategory = "progress",
  ) {
    const { id, roleId, userId } = job.run;
    const terminal = status !== "running" && status !== "queued";
    const publish = db.transaction(() => {
      if (status !== "queued")
        db.update(runs)
          .set({
            status,
            summary: message,
            finishedAt: terminal ? iso() : null,
            activeRole: terminal ? null : roleId,
          })
          .where(and(eq(runs.id, id), eq(runs.activeRole, roleId)))
          .run();
      return append(
        job,
        message,
        status === "failed"
          ? "error"
          : status === "cancelled"
            ? "warn"
            : "info",
        job.run.hasPush ? category : undefined,
      );
    });
    publish();
    if (terminal) jobs.delete(roleId);
    hub.emit(userId, {
      type: "task.run.updated",
      ts: iso(),
      payload: { runId: id, roleId, status, message },
    });
  }
  async function execute(
    job: Job,
    modules: GameModuleKey[],
    scope?: ScheduleScope,
  ) {
    const { roleId: id, userId } = job.run;
    const active = () => jobs.get(id) === job;
    if (!active()) return;
    transition(job, "running", "任务执行中");
    const commands = taskCommands(
      (message, level) =>
        log(job, message, level, job.pushing ? "detail" : undefined),
      job.abort.signal,
      wait,
    );
    let failure: string | undefined, partialFailure: string | undefined;
    let failureCategory: PushLogCategory = "connection";
    try {
      const current = role(userId, id);
      if (
        paused(readSettings(db, current)) ||
        (job.run.trigger === "schedule" && !current.autoTaskEnabled)
      ) {
        transition(job, "cancelled", "角色已暂停或关闭计划");
        return;
      }
      if (adapter.getStatus(id) === "unconfigured") {
        connection(userId, id);
        failure = "游戏协议未配置";
        return;
      }
      const message = scope && scheduledMessage(scope);
      if (message) log(job, message);
      const connected = connectGame(current);
      connection(userId, id);
      await connected;
      if (!active()) return;
      connection(userId, id);
      if (job.run.hasPush) log(job, "推图任务已连接游戏", "info", "connection");
      failureCategory = "progress";
      const batch = operationBatch(db, id, job.run);
      const session = commandSession(current, () => {
        if (
          !active() ||
          closing ||
          isMaintenance() ||
          paused(readSettings(db, current))
        )
          throw conflict();
      });
      for (const module of modules) {
        if (paused(readSettings(db, current))) {
          stop(id);
          return;
        }
        const send = batch.wrap(commands.forModule(module, session.send), module);
        const settings = () =>
          scheduledSettings(readSettings(db, current).values, scope);
        const v = settings();
        const readOptions = () => readAutomation(db, current).approval.options;
        if (
          module === "daily-tasks" ||
          module === "camp-challenge" ||
          module === "apex-challenge"
        ) {
          await runAutomation(
            db,
            current,
            module,
            send,
            definitions,
            (text, level) => log(job, text, level),
            scope?.keys,
          );
        }
        switch (module) {
          case "daily-tasks": {
            const extras = !scope || scope.extras;
            const runPhase = (phase: "hangup" | "arena" | "all") =>
              runExtras(db, current, send, definitions,
                (message, level) => log(job, message, level), phase);
            if (!scope || scope.daily)
              partialFailure = await daily(
                db, id, settings, send,
                (message, level) => log(job, message, level),
                assets.answers,
                definitions,
                readOptions,
                (ms, signal) => (wait ?? defaultPaceWait)(ms, signal ?? job.abort.signal),
                () => runPhase("hangup"),
              );
            if (extras)
              await runPhase(
                readSettings(db, current).values["daily.claimHangup"]
                  ? "arena"
                  : "all",
              );
            break;
          }
          case "lineup-assistant":
            await send("presetteam_getinfo");
            if (v["lineup.defaultFormation"] !== "none")
              await send("presetteam_saveteam", {
                teamId: Number(v["lineup.defaultFormation"]),
              });
            break;
          case "battle-reports":
            await action(db, id, { actionId: "arena.records" }, send);
            break;
          case "legion-war":
            await action(db, id, { actionId: "salt" }, send);
            break;
          case "camp-challenge":
            if (
              scope &&
              !v["club.campAutoChallenge"] &&
              !v["club.campClaimTasks"]
            )
              break;
            await syncCamp(
              db,
              id,
              send,
              await runCamp(
                send,
                settings,
                () => readCampStrategy(db, current),
                (message) => log(job, message),
                definitions,
                readOptions,
                (gameId, day) =>
                  readAutomation(db, current).approval.gameRoleId === gameId &&
                  reserveOnce(db, id, "club.campPetFallback", day),
              ),
            );
            break;
          case "apex-challenge": {
            await runApex(db, id, send, settings, (message) =>
              log(job, message),
            );
            const { rounds } = await apexProgress(send);
            log(
              job,
              "逐鹿盐山已选队伍 " +
                rounds.reduce((n, r) => n + r.picks, 0) +
                " 支，涉及 " +
                rounds.length +
                " 个阶段",
            );
            break;
          }
          case "pushing-levels":
            job.pushing = true;
            log(job, "推图开始", "info", "progress");
            failure = await push(
              send,
              (message, category) => log(job, message, "info", category),
              job.abort.signal,
              (level) => {
                if (!active()) throw conflict();
                job.run.pushLevel = level;
                db.update(runs)
                  .set({ pushLevel: level })
                  .where(eq(runs.id, job.run.id))
                  .run();
              },
              () => readPushLineups(db, current),
              torchSession(db, current, send, definitions, (message) =>
                log(job, message, "info", "progress"),
              ),
            );
            job.pushing = false;
            if (failure) {
              failureCategory = "result";
              return;
            }
            break;
        }
      }
    } catch (error) {
      if (error instanceof PushStopped) failureCategory = "lineup";
      else if (error instanceof GameFailure) failureCategory = "connection";
      failure =
        error instanceof PushStopped
          ? error.message
          : taskFailure(error, commands.failedAt(error));
    } finally {
      failure ??= partialFailure;
      if (active()) {
        try {
          await adapter.disconnect(id);
        } catch {
          failure = "连接清理失败";
          failureCategory = "connection";
        }
        if (active()) {
          connection(userId, id);
          transition(
            job,
            failure ? "failed" : "succeeded",
            failure ??
              (job.run.trigger === "schedule" && commands.readsOnly
                ? "已完成检查，未下发操作"
                : "任务已完成"),
            failure ? failureCategory : "progress",
          );
        }
      }
    }
  }
  function start(
    current: Role,
    trigger: Run["trigger"],
    requested?: GameModuleKey[],
    scope?: ScheduleScope,
  ) {
    const id = current.id;
    if (closing || isMaintenance())
      throw new ApiError(503, "MAINTENANCE_MODE", "系统维护中");
    if (gameBusy(id) || paused(readSettings(db, current))) throw conflict();
    const selected = requested ??
      db.select().from(configs).where(eq(configs.roleId, id)).get()
        ?.enabledModules ?? ["daily-tasks"];
    const modules = [...new Set(selected)];
    if (!modules.length) throw invalidSchedule();
    const run: Run = {
      id: randomUUID(),
      roleId: id,
      roleName: current.name,
      userId: current.userId,
      trigger,
      status: "queued",
      startedAt: iso(),
      finishedAt: null,
      summary: "任务已排队",
      activeRole: id,
      hasPush: modules.includes("pushing-levels"),
      pushLevel: null,
    };
    const job: Job = {
      run,
      position: 0,
      abort: new AbortController(),
      pushing: modules[0] === "pushing-levels",
    };
    if (!db.insert(runs).values(run).onConflictDoNothing().run().changes)
      throw conflict();
    jobs.set(id, job);
    watchWindows();
    transition(job, "queued", run.summary);
    job.done = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => execute(job, modules, scope))
      .catch(() => {
        app.log.error("任务状态写入失败");
      });
    return run;
  }
  const unsubscribe = adapter.onLoginConflict?.((id) => {
    const operation = interactive.get(id);
    const owner = jobs.get(id)?.run.userId ?? operation?.owner;
    if (!owner || closing || operation?.cancelled) return;
    try {
      const until = recordLoginConflict(db, role(owner, id));
      stop(id, until);
    } catch {
      stop(id);
      app.log.error("顶号冷却写入失败");
    }
  });
  function stop(id: string, reconnectAfter?: string) {
    const operation = interactive.get(id);
    if (operation) {
      if (operation.cancelled) return true;
      operation.cancelled = true;
      operation.onCancel?.(reconnectAfter);
      void adapter.disconnect(id).catch(() => app.log.error("工作台断开失败"));
      if (reconnectAfter) connection(operation.owner, id, reconnectAfter);
      return true;
    }
    const job = jobs.get(id);
    if (!job) return false;
    job.abort.abort();
    transition(
      job,
      "cancelled",
      reconnectAfter ? "检测到重复登录，已暂停上号" : "任务已停止",
    );
    void adapter.disconnect(id).catch(() => app.log.error("任务连接清理失败"));
    connection(job.run.userId, id, reconnectAfter);
    return true;
  }
  function stopAll(owner?: string) {
    h5.stopPlayers(owner);
    for (const [id, op] of interactive)
      if (!owner || op.owner === owner) stop(id);
    for (const [id, job] of jobs)
      if (!owner || job.run.userId === owner) stop(id);
  }
  const sysSchedules = createSystemSchedulesController({
    app,
    db,
    cronEnabled,
    isClosing: () => closing,
    isMaintenance,
    gameBusy,
    start: (target, modules, scope) =>
      start(target, "schedule", modules, scope),
  });
  const { schedule, unschedule } = sysSchedules;
  function save(current: Role, config: UpdateTaskScheduleRequest) {
    const roleId = current.id;
    const values = {
      ...config,
      cronExpression: validateCron(config.cronExpression),
      updatedAt: iso(),
    };
    if (config.enabled && !config.enabledModules.length)
      throw invalidSchedule();
    db.transaction(() => {
      db.insert(configs)
        .values({ roleId, ...values })
        .onConflictDoUpdate({ target: configs.roleId, set: values })
        .run();
      db.update(roles)
        .set({ autoTaskEnabled: config.enabled })
        .where(and(eq(roles.id, roleId), eq(roles.userId, current.userId)))
        .run();
    });
    schedule(roleId, values);
    if (!values.enabled && jobs.get(roleId)?.run.trigger === "schedule")
      stop(roleId);
    return { ...values, roleId, roleName: current.name };
  }
  type ScheduleOwner = Pick<Role, "id" | "userId" | "autoTaskEnabled">;
  type ScheduleConfig = typeof configs.$inferSelect;
  const configByRole = db.select().from(configs)
    .where(eq(configs.roleId, placeholder("roleId"))).prepare();
  function inSync(role: ScheduleOwner, config: ScheduleConfig | null | undefined) {
    return config?.enabled === role.autoTaskEnabled &&
      (!config.enabled || config.enabledModules.length > 0);
  }
  // Run in the role writer's transaction. Cron timers may only change after commit.
  function syncConfig(current: ScheduleOwner) {
    const config = configByRole.get({ roleId: current.id });
    if (inSync(current, config)) return;
    const next: typeof configs.$inferInsert = {
      roleId: current.id,
      enabled: current.autoTaskEnabled,
      cronExpression: validateCron(config?.cronExpression ?? "0 8 * * *"),
      enabledModules: config?.enabledModules.length
        ? config.enabledModules
        : ["daily-tasks"],
      updatedAt: iso(),
    };
    db.insert(configs)
      .values(next)
      .onConflictDoUpdate({
        target: configs.roleId,
        set: {
          enabled: next.enabled,
          enabledModules: next.enabledModules,
          updatedAt: next.updatedAt,
        },
      })
      .run();
  }
  function roleChanged(current: ScheduleOwner) {
    const config = configByRole.get({ roleId: current.id });
    if (config) applyConfig(current, config);
  }
  function applyConfig(current: ScheduleOwner, config: ScheduleConfig) {
    schedule(current.id, config);
    if (!config.enabled && jobs.get(current.id)?.run.trigger === "schedule")
      stop(current.id);
    connection(current.userId, current.id);
  }
  // A single scheduler owns this SQLite database. Recover interrupted runs before loading timers.
  for (const run of db
    .select()
    .from(runs)
    .where(isNotNull(runs.activeRole))
    .all()) {
    transition(
      {
        run,
        position:
          db
            .select({ n: count() })
            .from(logs)
            .where(eq(logs.runId, run.id))
            .get()?.n ?? 0,
      },
      "cancelled",
      "服务重启，任务已中止",
    );
  }
  // Most roles already have a usable plan. Only repairs need a second read.
  for (const { role, config } of db
    .select({
      role: { id: roles.id, userId: roles.userId, autoTaskEnabled: roles.autoTaskEnabled },
      config: configs,
    })
    .from(roles)
    .leftJoin(configs, eq(configs.roleId, roles.id))
    .where(isNull(roles.deletedAt))
    .all()) {
    if (config && inSync(role, config)) applyConfig(role, config);
    else {
      syncConfig(role);
      roleChanged(role);
    }
  }
  sysSchedules.apply();
  app.addHook("onClose", async () => {
    closing = true;
    unsubscribe?.();
    clearTimeout(windowTimer);
    sysSchedules.clear();
    const pending = [...jobs.values()].map((job) => job.done);
    stopAll();
    await Promise.allSettled(pending);
  });
  async function withGame<T>(
    current: Role,
    work: (
      send: Send,
      enter: EnterBattlefield,
      connectedRole: () => Role,
    ) => Promise<T>,
    signal: AbortSignal,
    options: { onReserved?: () => void; skipDailySnapshot?: boolean; onCancel?: OnCancel } = {},
  ) {
    const { id, userId } = current;
    const op = { owner: userId, cancelled: false, onCancel: options.onCancel };
    function check() {
      if (
        closing ||
        isMaintenance() ||
        op.cancelled ||
        signal.aborted ||
        jobs.has(id) ||
        paused(readSettings(db, role(userId, id)))
      )
        throw conflict();
    }
    if (gameBusy(id)) throw conflict();
    check();
    if (adapter.getStatus(id) === "unconfigured")
      throw new ApiError(503, "PROTOCOL_UNCONFIGURED", "游戏协议未配置");
    interactive.set(id, op);
    const cancel = () => {
      if (interactive.get(id) === op && !op.cancelled) stop(id);
    };
    signal.addEventListener("abort", cancel, { once: true });
    watchWindows();
    try {
      options.onReserved?.();
      await connectGame(current);
      connection(userId, id);
      const session = commandSession(current, check, options.skipDailySnapshot);
      const { send } = session;
      return await work(
        send,
        async (target) => {
          if (!battlefieldEnabled)
            throw new ApiError(
              503,
              "PROTOCOL_UNCONFIGURED",
              "尚未配置战场服务",
            );
          check();
          await connectGame(session.current(), target);
          await send("war_enterbattlefield", {
            battlefieldId: target.battlefieldId,
            useGzip: true,
          });
        },
        session.current,
      );
    } catch (error) {
      if (op.cancelled) throw conflict();
      if (error instanceof ApiError) throw error;
      if (error instanceof GameFailure)
        throw new ApiError(502, "PROTOCOL_ERROR", error.message);
      throw new ApiError(502, "PROTOCOL_ERROR", "游戏服务未返回有效结果");
    } finally {
      signal.removeEventListener("abort", cancel);
      await adapter.disconnect(id).catch(() => app.log.error("工作台断开失败"));
      interactive.delete(id);
      connection(userId, id);
    }
  }
  const stats = () => ({
    enabled: cronEnabled,
    enabledPlans:
      db
        .select({ n: count() })
        .from(configs)
        .where(eq(configs.enabled, true))
        .get()?.n ?? 0,
    timers: sysSchedules.size(),
    interactive: interactive.size,
    jobs: jobs.size,
  });
  function pushStatus(
    current: Role,
    command: "push.start" | "push.stop" | "push.logs" | "level",
  ) {
    const id = current.id;
    if (command === "push.start") {
      const run = start(current, "manual", ["pushing-levels"]);
      return { running: true, runId: run.id };
    }
    if (command === "push.stop" && jobs.get(id)?.pushing) stop(id);
    const running = !!jobs.get(id)?.pushing;
    if (command === "level" && running)
      return {
        running,
        level: jobs.get(id)?.run.pushLevel ?? undefined,
        runId: jobs.get(id)?.run.id,
      };
    if (command !== "push.logs") return { running };
    const state = pushSnapshot(current);
    return {
      running,
      runId: state.run?.id,
      logs: state.logs.map((l) => l.message),
    };
  }
  function pushSnapshot(current: Role) {
    const job = jobs.get(current.id);
    const match = db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.userId, current.userId),
          eq(runs.roleId, current.id),
          eq(runs.hasPush, true),
          job?.pushing ? eq(runs.id, job.run.id) : undefined,
        ),
      )
      .orderBy(desc(runs.startedAt), desc(runs.id))
      .get();
    const lines = match
      ? db
          .select()
          .from(logs)
          .where(eq(logs.runId, match.id))
          .orderBy(desc(logs.position))
          .limit(100)
          .all()
          .reverse()
      : [];
    return {
      running: !!job?.pushing,
      level: match?.pushLevel ?? null,
      run: match ?? null,
      logs: lines,
    };
  }
  return {
    readSystemSchedules: sysSchedules.read,
    saveSystemSchedules: sysSchedules.save,
    applySystemSchedules: sysSchedules.apply,
    role,
    save,
    start,
    stop,
    stopAll,
    roleChanged,
    syncConfig,
    unschedule,
    withGame,
    reserveDirectScan,
    ...h5.api,
    stats,
    gameConnections: () => adapter.connectionStats?.() ?? null,
    pushStatus,
    pushSnapshot,
  };
}
export type Scheduler = ReturnType<typeof createScheduler>;
