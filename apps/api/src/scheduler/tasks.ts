import { GameFailure } from "../core/gameCommand.js";
import type { Definitions } from "../config/gameRules.js";
import type { ScheduleScope } from "./schedules/plan.js";
import { isNull, and, eq, count, placeholder } from "drizzle-orm";
import type { GameModuleKey, GameProtocolAdapter } from "@xyzw/shared";
import type { Db } from "../db/client.js";
import { configs } from "../db/schema/workbench.js";
import { createSystemSchedulesController } from "./systemSchedules.js";
import { invalidSchedule } from "../modules/task-control/cron.js";
import { roles, type Role } from "../db/schema/roles.js";
import { scannedRoles } from "../db/schema/game.js";
import { users } from "../db/schema/auth.js";
import { ApiError, missing, conflict } from "../core/errors.js";
import { paused, readSettings, recordLoginConflict } from "../modules/roles/settings.js";
import type { PaceWait } from "../modules/game/battles.js";
import type { gameData } from "../config/gameData.js";
import { createH5Runtime } from "../modules/game/h5/h5Runtime.js";
import type { DirectRenewal } from "../modules/wechat/renewal.js";
import type { Logger } from "pino";
import type { GameSessions, GameSessionOptions, VerifiedH5Identity } from "../ports/gameSession.js";
import type { EmitTaskEvent } from "./runtime/events.js";
import { createGameConnection } from "./runtime/gameConnection.js";
import { createRunJournal, type Run } from "./runtime/runJournal.js";
import { createTaskExecutor } from "./runtime/executor.js";
import { createRolePlans } from "./schedules/rolePlans.js";

type SchedulerOptions = {
  db: Db;
  logger: Pick<Logger, "error" | "warn">;
  emit: EmitTaskEvent;
  adapter: GameProtocolAdapter;
  key: string;
  isMaintenance: () => boolean;
  cronEnabled: boolean;
  assets: ReturnType<typeof gameData>;
  battlefieldEnabled: boolean;
  definitions: Definitions;
  renew?: DirectRenewal;
  wait?: PaceWait;
};

export function createScheduler({
  db, logger, emit, adapter, key, isMaintenance, cronEnabled,
  assets, battlefieldEnabled, definitions, renew, wait,
}: SchedulerOptions) {
  const game = createGameConnection({ db, adapter, key, emit, renew });
  const { connectGame, commandSession, connection } = game;
  const journal = createRunJournal(db, emit);
  const { jobs, transition, pushSnapshot } = journal;
  const interactive = new Map<string, {
    owner: string;
    cancelled: boolean;
    onCancel?: GameSessionOptions["onCancel"];
  }>();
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
  const execute = createTaskExecutor({
    db, adapter, game, journal, role, stop, definitions, wait,
    answers: assets.answers,
    unavailable: () => closing || isMaintenance(),
  });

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
    const job = journal.enqueue(current, trigger, modules);
    watchWindows();
    transition(job, "queued", job.run.summary);
    job.done = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => execute(job, modules, scope))
      .catch(() => {
        logger.error("任务状态写入失败");
      });
    return job.run;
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
      logger.error("顶号冷却写入失败");
    }
  });
  function stop(id: string, reconnectAfter?: string) {
    const operation = interactive.get(id);
    if (operation) {
      if (operation.cancelled) return true;
      operation.cancelled = true;
      operation.onCancel?.(reconnectAfter);
      void adapter.disconnect(id).catch(() => logger.error("工作台断开失败"));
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
    void adapter.disconnect(id).catch(() => logger.error("任务连接清理失败"));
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
    logger,
    db,
    cronEnabled,
    isClosing: () => closing,
    isMaintenance,
    gameBusy,
    start: (target, modules, scope) =>
      start(target, "schedule", modules, scope),
  });
  const plans = createRolePlans({
    db, schedule: sysSchedules.schedule, connection,
    stopScheduled: (id) => {
      if (jobs.get(id)?.run.trigger === "schedule") stop(id);
    },
  });
  journal.recover();
  plans.restore();
  sysSchedules.apply();
  async function close() {
    closing = true;
    unsubscribe?.();
    clearTimeout(windowTimer);
    sysSchedules.clear();
    const pending = [...jobs.values()].map((job) => job.done);
    stopAll();
    await Promise.allSettled(pending);
  }
  const withGame: GameSessions["withGame"] = async (
    current, work, signal, options = {},
  ) => {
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
      await adapter.disconnect(id).catch(() => logger.error("工作台断开失败"));
      interactive.delete(id);
      connection(userId, id);
    }
  };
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
  return {
    close,
    readSystemSchedules: sysSchedules.read,
    saveSystemSchedules: sysSchedules.save,
    role,
    save: plans.save,
    start,
    stop,
    stopAll,
    roleChanged: plans.roleChanged,
    syncConfig: plans.syncConfig,
    unschedule: sysSchedules.unschedule,
    withGame,
    reserveDirectScan,
    ...h5.api,
    stats,
    gameConnections: () => adapter.connectionStats?.() ?? null,
    pushStatus,
    pushSnapshot,
  };
}
