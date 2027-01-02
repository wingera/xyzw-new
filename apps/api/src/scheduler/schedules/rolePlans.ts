import type { ScheduleOwner } from "../../ports/taskControl.js";
import { isNull, and, eq, placeholder } from "drizzle-orm";
import type { UpdateTaskScheduleRequest } from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { configs } from "../../db/schema/workbench.js";
import { invalidSchedule, validateCron } from "../../modules/task-control/cron.js";
import { roles, type Role } from "../../db/schema/roles.js";
import { iso } from "../../core/time.js";

export function createRolePlans({
  db, schedule, stopScheduled, connection,
}: {
  db: Db;
  schedule: (id: string, config: UpdateTaskScheduleRequest) => void;
  stopScheduled: (id: string) => void;
  connection: (owner: string, id: string) => void;
}) {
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
    if (!values.enabled) stopScheduled(roleId);
    return { ...values, roleId, roleName: current.name };
  }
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
    if (!config.enabled) stopScheduled(current.id);
    connection(current.userId, current.id);
  }

  function restore() {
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
  }

  return { save, syncConfig, roleChanged, restore };
}
