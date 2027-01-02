import { GameFailure } from "../../core/gameCommand.js";
import { taskFailure } from "../schedules/report.js";
import { taskCommands } from "../schedules/commands.js";
import { runExtras } from "../automation/extras.js";
import { reserveOnce } from "../automation/reservation.js";
import { torchSession } from "../automation/torch.js";
import { readAutomation } from "../../modules/roles/automationApproval.js";
import type { Definitions } from "../../config/gameRules.js";
import { runAutomation } from "../automation/runner.js";
import {
  scheduledMessage,
  scheduledSettings,
  type ScheduleScope,
} from "../schedules/plan.js";
import type { GameModuleKey, GameProtocolAdapter } from "@xyzw/shared";
import type { PushLogCategory } from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import type { Role } from "../../db/schema/roles.js";
import { conflict } from "../../core/errors.js";
import { paused, readSettings } from "../../modules/roles/settings.js";
import { action, apexProgress, push } from "../../modules/game/actions.js";
import { defaultPaceWait, type PaceWait } from "../../modules/game/battles.js";
import { daily } from "../daily.js";
import { operationBatch } from "../../modules/task-control/operationLogs.js";
import type { gameData } from "../../config/gameData.js";
import { readPushLineups, PushStopped } from "../../modules/game/pushLineups.js";
import { readCampStrategy } from "../../modules/game/campStrategy.js";
import { runCamp } from "../camp.js";
import { runApex } from "../apex.js";
import { syncCamp } from "../../modules/game/reports.js";
import type { GameConnection } from "./gameConnection.js";
import type { Job, RunJournal } from "./runJournal.js";

type ExecutionDependencies = {
  db: Db;
  adapter: Pick<GameProtocolAdapter, "getStatus" | "disconnect">;
  game: GameConnection;
  journal: Pick<RunJournal, "jobs" | "transition" | "log" | "recordLevel">;
  role: (owner: string, id: string) => Role;
  stop: (id: string) => void;
  unavailable: () => boolean;
  answers: ReturnType<typeof gameData>["answers"];
  definitions: Definitions;
  wait?: PaceWait;
};

export function createTaskExecutor({
  db, adapter, game, journal, role, stop, unavailable, answers, definitions, wait,
}: ExecutionDependencies) {
  const { connection, connectGame, commandSession } = game;
  const { transition, log } = journal;
  return async function execute(
    job: Job,
    modules: GameModuleKey[],
    scope?: ScheduleScope,
  ) {
    const { roleId: id, userId } = job.run;
    const active = () => journal.jobs.get(id) === job;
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
          unavailable() ||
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
                answers,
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
              (level) => journal.recordLevel(job, level),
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
  };
}
