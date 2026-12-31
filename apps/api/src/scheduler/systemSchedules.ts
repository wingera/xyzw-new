import cron, { type ScheduledTask } from "node-cron";
import { and, eq, isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { GameModuleKey } from "@xyzw/shared";
import {
  SYSTEM_SCHEDULE_DEFAULTS,
  type SystemScheduleItem,
  type SystemSchedules,
  type SystemSwitchSchedule,
  type UpdateTaskScheduleRequest,
} from "@xyzw/contracts";
import type { Db } from "../db/client.js";
import {
  configs,
  systemSchedules,
  systemTaskSchedules,
} from "../db/schema/workbench.js";
import { roles, type Role } from "../db/schema/roles.js";
import { paused, readSettings } from "../modules/roles/settings.js";
import { iso } from "../plugins/auth.js";
import { ApiError } from "../plugins/errorHandler.js";
import { users } from "../db/schema/auth.js";
import { readAutomation } from "../modules/roles/automationApproval.js";
import { scheduledPlan, type ScheduleScope } from "./schedules/plan.js";
import { gachaCheckTime, gachaKey, missedGachaRoles } from "./schedules/gacha.js";

export const invalidSchedule = () =>
  new ApiError(400, "VALIDATION_ERROR", "请检查五段 Cron 表达式与任务模块");
export function validateCron(value: string) {
  const expression = value.split(/\s+/).join(" ");
  const fields = expression.split(" ");
  if (
    fields.length !== 5 ||
    !fields.every((field) =>
      field
        .split(",")
        .every((part) =>
          /^(?:\*|\d{1,2}(?:-\d{1,2})?)(?:\/[1-9]\d?)?$/.test(part),
        ),
    ) ||
    !cron.validate(expression)
  )
    throw invalidSchedule();
  return expression;
}

type Timer = {
  task: ScheduledTask;
  roles: Set<string>;
  switches: Set<string>;
  checkGacha: boolean;
};

function describeDispatchError(err: unknown) {
  if (err instanceof z.ZodError) {
    const detail = err.issues
      .slice(0, 5)
      .map((issue) => {
        const path = issue.path.length ? issue.path.join(".") : "root";
        return `${issue.code}(${path})`;
      })
      .join(", ");
    return { errorName: "ZodError", reason: detail || "validation_failed" };
  }
  if (err instanceof Error) {
    return {
      errorName: err.name || "Error",
      reason: err.message.slice(0, 200),
    };
  }
  return { errorName: "UnknownError", reason: "non_error_thrown" };
}

export function createSystemSchedulesController(opts: {
  app: FastifyInstance;
  db: Db;
  cronEnabled: boolean;
  isClosing: () => boolean;
  isMaintenance: () => boolean;
  gameBusy: (roleId: string) => boolean;
  start: (role: Role, modules: GameModuleKey[], scope?: ScheduleScope) => void;
}) {
  const { app, db, cronEnabled, isClosing, isMaintenance, gameBusy, start } =
    opts;
  const timers = new Map<string, Timer>();
  const rolePatterns = new Map<string, string>();
  const managed = new Set<string>();
  const lastRun = new Map<string, number>();
  let lastTick = -1;

  function read(): SystemSchedules {
    const rows = db.select().from(systemSchedules).all();
    const byModule = new Map(rows.map((row) => [row.moduleKey, row]));
    let latestUpdatedAt = "2026-12-26T00:00:00.000Z";
    const items: SystemScheduleItem[] = SYSTEM_SCHEDULE_DEFAULTS.map((meta) => {
      const stored = byModule.get(meta.moduleKey);
      if (stored && stored.updatedAt > latestUpdatedAt) {
        latestUpdatedAt = stored.updatedAt;
      }
      return {
        moduleKey: meta.moduleKey,
        enabled: stored ? stored.enabled : meta.defaultEnabled,
        cronExpression: stored ? stored.cronExpression : meta.defaultCron,
      };
    });
    const switchRows = db.select().from(systemTaskSchedules).all();
    const switches: SystemSwitchSchedule[] = switchRows.map((row) => {
      if (row.updatedAt > latestUpdatedAt) {
        latestUpdatedAt = row.updatedAt;
      }
      return {
        taskKey: row.taskKey,
        enabled: row.enabled,
        cronExpression: row.cronExpression,
      };
    });
    return { items, switches, updatedAt: latestUpdatedAt };
  }

  // Whichever callback fires first sees all matching expressions, including
  // the role plan. A fast job may finish before the next callback arrives.
  function dispatch(source: Timer, date: Date, scheduled: boolean) {
    if (isClosing() || isMaintenance()) return;
    const minute = Math.floor(date.getTime() / 60000);
    if (scheduled && minute <= lastTick) return;
    if (scheduled) lastTick = minute;
    const at = new Date(minute * 60000);
    const due = new Set<string>();
    const dueRoles = new Set<string>();
    let missed: ReadonlySet<string> | undefined;
    for (const timer of timers.values()) {
      if (timer !== source && !timer.task.match(at)) continue;
      for (const key of timer.switches) due.add(key);
      for (const id of timer.roles) dueRoles.add(id);
      if (timer.checkGacha && timer.task.match(at)) missed = missedGachaRoles(db, at);
    }
    if (!dueRoles.size && !due.size && !missed?.size) return;
    const targets = db
      .select({ role: roles, modules: configs.enabledModules })
      .from(roles)
      .innerJoin(users, eq(users.id, roles.userId))
      .innerJoin(configs, eq(configs.roleId, roles.id))
      .where(
        and(
          isNull(roles.deletedAt),
          eq(users.status, "active"),
          eq(roles.autoTaskEnabled, true),
          eq(configs.enabled, true),
        ),
      )
      .all();
    for (const { role, modules } of targets) {
      const id = role.id;
      const checkGacha = missed?.has(id);
      if ((!dueRoles.has(id) && !due.size && !checkGacha) || lastRun.get(id) === minute)
        continue;
      try {
        if (gameBusy(id)) continue;
        const settings = readSettings(db, role);
        if (paused(settings)) continue;
        if (!managed.size) {
          start(role, modules);
        } else {
          const plan = scheduledPlan(
            settings.values,
            dueRoles.has(id) ? modules : [],
            managed,
            checkGacha ? new Set([...due, gachaKey]) : due,
            () => readAutomation(db, role).approval.options,
          );
          if (!plan.modules.length) continue;
          start(role, plan.modules, plan.scope);
        }
        lastRun.set(id, minute);
      } catch (err) {
        if (!(err instanceof ApiError)) {
          const { errorName, reason } = describeDispatchError(err);
          app.log.error(
            { roleId: id, errorName, reason },
            `调度失败（${errorName}: ${reason}）`,
          );
        }
      }
    }
  }

  function timerFor(expression: string) {
    const existing = timers.get(expression);
    if (existing) return existing;
    const task = cron.schedule(
      expression,
      ({ date, execution }) => {
        const current = timers.get(expression);
        if (current?.task === task)
          dispatch(current, date, execution?.reason === "scheduled");
      },
      { timezone: "Asia/Shanghai", noOverlap: true, unref: true },
    );
    const timer = {
      task,
      roles: new Set<string>(),
      switches: new Set<string>(),
      checkGacha: false,
    };
    timers.set(expression, timer);
    return timer;
  }

  function removeUnused(pattern: string, timer: Timer) {
    if (timer.roles.size || timer.switches.size || timer.checkGacha) return;
    timers.delete(pattern);
    void timer.task.destroy();
  }

  function unschedule(id: string) {
    const pattern = rolePatterns.get(id);
    if (!pattern) return;
    rolePatterns.delete(id);
    lastRun.delete(id);
    const timer = timers.get(pattern);
    if (timer) {
      timer.roles.delete(id);
      removeUnused(pattern, timer);
    }
  }

  function schedule(id: string, config: UpdateTaskScheduleRequest) {
    if (!cronEnabled || !config.enabled) return unschedule(id);
    const pattern = config.cronExpression;
    if (rolePatterns.get(id) === pattern) return;
    unschedule(id);
    timerFor(pattern).roles.add(id);
    rolePatterns.set(id, pattern);
  }

  function clear() {
    for (const { task } of timers.values()) void task.destroy();
    timers.clear();
    managed.clear();
    rolePatterns.clear();
    lastRun.clear();
  }

  function apply() {
    if (!cronEnabled) return;
    managed.clear();
    for (const timer of timers.values()) {
      timer.switches.clear();
      timer.checkGacha = false;
    }
    for (const sw of read().switches) {
      // A disabled or invalid override must not fall through to a role timer.
      managed.add(sw.taskKey);
      if (!sw.enabled) continue;
      try {
        const pattern = validateCron(sw.cronExpression);
        if (sw.taskKey === gachaKey && pattern === "0 8 * * *")
          timerFor(gachaCheckTime).checkGacha = true;
        // The daily 08:00 default precedes Friday's 12:00 festival opening.
        // Move only the two tower switches, leaving role timers, unrelated
        // 08:00 actions, disabled switches and custom schedules untouched.
        if (pattern === "0 8 * * *" &&
            (sw.taskKey === "event.skinEnable" || sw.taskKey === "event.skinUseItems")) {
          timerFor("0 8 * * 0-4,6").switches.add(sw.taskKey);
          timerFor("0 12 * * 5").switches.add(sw.taskKey);
        } else timerFor(pattern).switches.add(sw.taskKey);
      } catch {
        app.log.warn("无效的开关调度计划，已跳过");
      }
    }
    for (const [pattern, timer] of timers) removeUnused(pattern, timer);
  }

  function save(
    items: SystemScheduleItem[],
    switches?: SystemSwitchSchedule[],
  ): SystemSchedules {
    const now = iso();
    db.transaction(() => {
      for (const item of items) {
        const cronExpression = validateCron(item.cronExpression);
        db.insert(systemSchedules)
          .values({
            moduleKey: item.moduleKey,
            enabled: item.enabled,
            cronExpression,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: systemSchedules.moduleKey,
            set: {
              enabled: item.enabled,
              cronExpression,
              updatedAt: now,
            },
          })
          .run();
      }
      if (switches !== undefined) {
        db.delete(systemTaskSchedules).run();
        for (const sw of switches) {
          const cronExpression = validateCron(sw.cronExpression);
          db.insert(systemTaskSchedules)
            .values({
              taskKey: sw.taskKey,
              enabled: sw.enabled,
              cronExpression,
              updatedAt: now,
            })
            .run();
        }
      }
    });
    apply();
    return read();
  }

  return {
    read,
    apply,
    save,
    clear,
    schedule,
    unschedule,
    size: () => timers.size,
  };
}
