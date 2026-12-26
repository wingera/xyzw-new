import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { z } from "zod";
import { GameOperationReceiptSchema } from "@xyzw/contracts";
import { openDatabase } from "./client.js";
import { users } from "./schema/auth.js";
import { roles } from "./schema/roles.js";
import { gameOperations, automationApprovals } from "./schema/game.js";
import { createOperationService } from "../modules/game/operations/service.js";
import { operationRules } from "../modules/game/operations/rules.js";

test("0023 upgrade preserves existing settings and permanently reserves interrupted confirmations across restarts", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-op-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const migrationsFolder = join(dir, "migrations"),
    path = join(dir, "offline.sqlite");
  cpSync(
    fileURLToPath(new URL("./migrations", import.meta.url)),
    migrationsFolder,
    { recursive: true },
  );
  const journal = join(migrationsFolder, "meta/_journal.json");
  const input = z
    .looseObject({ entries: z.array(z.looseObject({ idx: z.int() })) })
    .parse(JSON.parse(readFileSync(journal, "utf8")));
  writeFileSync(
    journal,
    JSON.stringify({
      ...input,
      entries: input.entries.filter((e) => e.idx <= 23),
    }),
  );
  const old = new Database(path),
    roleId = randomUUID(),
    userId = randomUUID(),
    requestId = randomUUID();
  const createdAt = "2026-12-20T01:00:00.000Z";
  try {
    const db = drizzle(old);
    migrate(db, { migrationsFolder });
    db.insert(users)
      .values({
        id: userId,
        email: "fixture@example.org",
        username: "Fixture",
        usernameKey: "fixture",
        passwordHash: "fixture",
        createdAt,
      })
      .run();
    // Seed the historical schema before opening it with the current ORM.
    old
      .prepare(
        "INSERT INTO roles(id,user_id,game_role_id,name,server,encrypted,created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(roleId, userId, "542", "Fixture", "1服", "fixture", createdAt);
    db.insert(automationApprovals)
      .values({
        roleId,
        scope: "fixture",
        settingsUpdatedAt: createdAt,
        grants: [],
        options: { "daily.hangupExtend": { maxPerDay: 2 } },
        updatedAt: createdAt,
      })
      .run();
    assert.equal(
      old
        .prepare(
          "SELECT count(*) FROM sqlite_master WHERE name='game_operations'",
        )
        .pluck()
        .get(),
      0,
    );
  } finally {
    old.close();
  }
  const receipt = GameOperationReceiptSchema.parse({
    preview: {
      roleId,
      requestId,
      gameRoleId: "542",
      operation: { kind: "hero.rebirth", heroId: 103 },
      checkedAt: createdAt,
      title: "武将重生",
      risk: "reset",
      notice: "恢复初始状态",
      status: "ready",
      expiresAt: "2026-12-20T01:02:00.000Z",
      configVersion: null,
      changes: [
        {
          key: "hero.103.level",
          label: "武将等级",
          before: "100",
          expected: "1",
        },
      ],
      costs: [],
    },
    submittedAt: createdAt,
    status: "pending",
    reason: null,
    finishedAt: null,
    evidence: null,
  });
  const entry = {
    roleId,
    requestId,
    pending: true,
    receipt,
    binding: "fixture",
    scope: "fixture",
  };
  const migrated = openDatabase(path);
  try {
    assert.equal(migrated.select().from(gameOperations).all().length, 0);
    migrated.insert(gameOperations).values(entry).run();
  } finally {
    migrated.$client.close();
  }
  for (let i = 0; i < 2; i++) {
    const db = openDatabase(path);
    try {
      const service = createOperationService(
        db,
        operationRules(async () => assert.fail("No network during restart")),
      );
      const role = db.select().from(roles).where(eq(roles.id, roleId)).get()!;
      const item = service.get(role, requestId);
      assert.equal(item.receipt.reason, "interrupted");
      assert.equal(item.receipt.status, "unconfirmed");
      assert.equal(item.pending, false);
      assert.deepEqual(service.recent(role).items, [item.receipt]);
      assert.equal(
        db.insert(gameOperations).values(entry).onConflictDoNothing().run()
          .changes,
        0,
      );
      assert.deepEqual(db.select().from(automationApprovals).get()?.options, {
        "daily.hangupExtend": { maxPerDay: 2 },
      });
      assert.equal(
        db.$client.pragma("integrity_check", { simple: true }),
        "ok",
      );
      assert.deepEqual(db.$client.pragma("foreign_key_check"), []);
      if (i === 1) {
        db.delete(roles).where(eq(roles.id, roleId)).run();
        assert.equal(db.select().from(gameOperations).all().length, 0);
      }
    } finally {
      db.$client.close();
    }
  }
});
