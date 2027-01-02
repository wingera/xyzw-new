import type { z } from "zod";
import type {
  ActionResponseSchema,
  AdminSystemStatusSchema,
  H5StatusSchema,
  PushStatusSchema,
  SystemScheduleItem,
  SystemSchedules,
  SystemSwitchSchedule,
  TaskRunSummary,
  TaskScheduleConfig,
  UpdateTaskScheduleRequest,
} from "@xyzw/contracts";
import type { GameModuleKey } from "@xyzw/shared";
import type { Role } from "../db/schema/roles.js";
import type { GameSessions, VerifiedH5Identity } from "./gameSession.js";

export interface TaskControl extends GameSessions {
  save(current: Role, config: UpdateTaskScheduleRequest): TaskScheduleConfig;
  start(current: Role, trigger: "manual", requested?: GameModuleKey[]): TaskRunSummary;
  stop(id: string): boolean;
}

export type ScheduleOwner = Pick<Role, "id" | "userId" | "autoTaskEnabled">;

export interface RoleLifecycle extends Pick<TaskControl, "role" | "stop"> {
  // syncConfig participates in the caller's transaction. The other hooks
  // change live timers and reservations only after a successful commit.
  syncConfig(current: ScheduleOwner): void;
  roleChanged(current: ScheduleOwner): void;
  forgetPlayer(id: string): void;
  unschedule(id: string): void;
}

export interface ImportAccess extends Pick<RoleLifecycle, "role" | "roleChanged"> {
  h5State(role: Role): z.infer<typeof H5StatusSchema>["state"];
  reserveDirectScan(owner: string, identities: VerifiedH5Identity[]): () => void;
}

export interface ScheduleAdmin {
  stopAll(owner?: string): void;
  readSystemSchedules(): SystemSchedules;
  saveSystemSchedules(items: SystemScheduleItem[], switches?: SystemSwitchSchedule[]): SystemSchedules;
}

type SystemStatus = z.infer<typeof AdminSystemStatusSchema>;
export interface ScheduleMetrics {
  stats(): Omit<SystemStatus["scheduler"], "queued" | "running">;
  gameConnections(): SystemStatus["gameConnections"];
}

export interface PushControl {
  pushStatus(
    current: Role,
    command: "push.start" | "push.stop" | "push.logs" | "level",
  ): Pick<z.infer<typeof ActionResponseSchema>, "running" | "runId" | "level" | "logs">;
  pushSnapshot(current: Role): z.infer<typeof PushStatusSchema>;
}
