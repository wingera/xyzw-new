import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { eq } from "drizzle-orm";
import { WsEventSchema } from "@xyzw/contracts";
import { createStubProtocolAdapter } from "@xyzw/shared";
import { ApiError } from "../../core/errors.js";
import { GameFailure } from "../../core/gameCommand.js";
import { configs, logs, runs } from "../../db/schema/workbench.js";
import { automationFixture } from "../../test/automation.js";
import { createRolePlans } from "../schedules/rolePlans.js";
import { createGameConnection } from "./gameConnection.js";
import { createRunJournal } from "./runJournal.js";
import type { EmitTaskEvent } from "./events.js";

test("run events follow committed rows and late push callbacks cannot affect the next run", (t) => {
  const { db, role } = automationFixture(t);
  const events: string[] = [];
  const journal = createRunJournal(db, (owner, event) => {
    assert.equal(owner, role.userId);
    WsEventSchema.parse(event);
    assert.equal(db.$client.inTransaction, false);
    if (event.type === "task.log.appended") {
      const row = db.select().from(logs).where(eq(logs.id, event.payload.id)).get();
      assert.equal(row?.position, event.payload.position);
      events.push("log " + event.payload.position);
    } else if (event.type === "task.run.updated") {
      const row = db.select().from(runs).where(eq(runs.id, event.payload.runId)).get();
      assert.equal(row?.status, event.payload.status);
      events.push(event.payload.status);
    }
  });
  const job = journal.enqueue(role, "manual", ["pushing-levels"]);
  journal.transition(job, "queued", job.run.summary);
  journal.transition(job, "running", "start");
  journal.recordLevel(job, 42);
  journal.log(job, "step", "info", "detail");
  assert.equal(journal.pushSnapshot(role).level, 42);
  assert.throws(() => journal.enqueue(role, "schedule", ["daily-tasks"]), ApiError);
  journal.transition(job, "cancelled", "stop");
  assert.deepEqual(events, ["log 0", "queued", "log 1", "running", "log 2", "log 3", "cancelled"]);
  const published = [...events];
  const next = journal.enqueue(role, "manual", ["pushing-levels"]);
  journal.log(job, "late");
  journal.transition(job, "succeeded", "late");
  assert.throws(() => journal.recordLevel(job, 43), ApiError);
  assert.equal(journal.jobs.get(role.id), next);
  assert.deepEqual(journal.pushSnapshot(role).logs, []);
  assert.deepEqual(events, published);
});

test("recovery closes abandoned runs once before plans are restored", (t) => {
  const { db, role } = automationFixture(t);
  const before = createRunJournal(db, () => {});
  const job = before.enqueue(role, "schedule", ["pushing-levels"]);
  before.transition(job, "running", "start");
  const changes: string[] = [];
  const after = createRunJournal(db, (_, event) => changes.push(event.type));
  after.recover();
  after.recover();
  const result = after.pushSnapshot(role);
  assert.equal(result.run?.activeRole, null);
  assert.equal(result.run?.status, "cancelled");
  assert.deepEqual(result.logs.map((line) => line.position), [0, 1]);
  assert.deepEqual(changes, ["task.log.appended", "task.run.updated"]);
  assert.doesNotThrow(() => after.enqueue(role, "manual", ["daily-tasks"]));
});

test("role configuration repair rolls back with its caller and never starts timers before commit", (t) => {
  const { db, role } = automationFixture(t);
  const events: string[] = [];
  const plans = createRolePlans({
    db,
    schedule: (id, config) => {
      assert.equal(db.$client.inTransaction, false);
      assert.equal(id, role.id);
      assert.equal(db.select().from(configs).get()?.enabled, config.enabled);
      events.push(config.enabled ? "enabled" : "disabled");
    },
    stopScheduled: () => events.push("stop scheduled"),
    connection: () => events.push("connection"),
  });
  const active = { ...role, autoTaskEnabled: true };
  assert.throws(() => db.transaction(() => {
    plans.syncConfig(active);
    throw new Error("abort");
  }), /abort/);
  assert.equal(db.select().from(configs).get(), undefined);
  assert.deepEqual(events, []);
  db.transaction(() => plans.syncConfig(active));
  assert.deepEqual(events, []);
  plans.roleChanged(active);
  plans.save(role, { enabled: false, enabledModules: [], cronExpression: "0 8 * * *" });
  assert.deepEqual(events, ["enabled", "connection", "disabled", "stop scheduled"]);
});

test("a command session renews the first approved read only and never retries a write", async (t) => {
  const { db, role } = automationFixture(t);
  const calls: string[] = [];
  const emit: EmitTaskEvent = (owner, event) => {
    assert.equal(owner, role.userId);
    calls.push(event.type);
  };
  let expired = true;
  const { commandSession } = createGameConnection({
    db, emit, key: randomBytes(32).toString("hex"),
    adapter: {
      ...createStubProtocolAdapter(),
      async sendCommand(_id, { command }) {
        calls.push(command);
        return expired
          ? { ok: false, command, errorMessage: "游戏角色凭证已过期" }
          : { ok: true, command, data: "verified" };
      },
    },
    renew: async (current) => {
      calls.push("renew");
      expired = false;
      return { role: current, profile: {} };
    },
  });
  const first = commandSession(role, () => {});
  assert.equal(await first.send("presetteam_getinfo"), "verified");
  assert.deepEqual(calls, ["presetteam_getinfo", "renew", "role.connection.changed", "presetteam_getinfo"]);
  calls.length = 0;
  expired = true;
  await assert.rejects(first.send("presetteam_getinfo"), GameFailure);
  await assert.rejects(first.send("item_openbox"), GameFailure);
  assert.deepEqual(calls, ["presetteam_getinfo"]);
  calls.length = 0;
  const next = commandSession(role, () => {});
  await assert.rejects(next.send("item_openbox"), GameFailure);
  await assert.rejects(next.send("presetteam_getinfo"), GameFailure);
  assert.deepEqual(calls, ["item_openbox"]);
});
