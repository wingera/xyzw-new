import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, count, desc } from "drizzle-orm";
import type { GameModuleKey, TaskRunStatus } from "@xyzw/shared";
import type { PushLogCategory } from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { runs, logs } from "../../db/schema/workbench.js";
import type { Role } from "../../db/schema/roles.js";
import { iso } from "../../core/time.js";
import { conflict } from "../../core/errors.js";
import type { EmitTaskEvent } from "./events.js";

export type Run = typeof runs.$inferSelect;
export type Job = {
  run: Run;
  done?: Promise<void>;
  position: number;
  abort: AbortController;
  pushing?: boolean;
};

export function createRunJournal(db: Db, emit: EmitTaskEvent) {
  const jobs = new Map<string, Job>();

  function enqueue(current: Role, trigger: Run["trigger"], modules: GameModuleKey[]) {
    const id = current.id;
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
    return job;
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
      emit(job.run.userId, {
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
    job: Job,
    status: TaskRunStatus,
    message: string,
    category?: PushLogCategory,
  ) {
    if (jobs.get(job.run.roleId) !== job) return;
    persistTransition(job, status, message, category);
  }

  function persistTransition(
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
    if (terminal && jobs.get(roleId) === job) jobs.delete(roleId);
    emit(userId, {
      type: "task.run.updated",
      ts: iso(),
      payload: { runId: id, roleId, status, message },
    });
  }

  function recordLevel(job: Job, level: number) {
    if (jobs.get(job.run.roleId) !== job) throw conflict();
    job.run.pushLevel = level;
    db.update(runs)
      .set({ pushLevel: level })
      .where(eq(runs.id, job.run.id))
      .run();
  }

  function recover() {
    // A single scheduler owns this SQLite database. Recover interrupted runs before loading timers.
    for (const run of db
      .select()
      .from(runs)
      .where(isNotNull(runs.activeRole))
      .all()) {
      if (jobs.has(run.roleId)) continue;
      persistTransition(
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

  const activeJobs: ReadonlyMap<string, Job> = jobs;
  return { jobs: activeJobs, enqueue, log, transition, recordLevel, recover, pushSnapshot };
}
export type RunJournal = ReturnType<typeof createRunJournal>;
