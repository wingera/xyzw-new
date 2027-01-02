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
import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { z } from "zod";
import { openDatabase } from "./client.js";
import { users } from "./schema/auth.js";
import { resourceBatches } from "./schema/game.js";
import {
  readArenaRecords,
  readPreferences,
  savePreferences,
  syncArenaRecords,
} from "../modules/game/arena/store.js";
import { newResourceBatch } from "../modules/game/resources/resourceBatchExecution.js";
import { interruptAbandonedBatches } from "../modules/game/resources/resourceBatches.js";

test("0026 to 0027 preserves existing arena batches, preferences and records across restarts without replay", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-arena-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "offline.sqlite"),
    migrationsFolder = join(dir, "migrations");
  cpSync(
    fileURLToPath(new URL("./migrations", import.meta.url)),
    migrationsFolder,
    { recursive: true },
  );
  const file = join(migrationsFolder, "meta/_journal.json");
  const journal = z
    .looseObject({ entries: z.array(z.looseObject({ idx: z.int() })) })
    .parse(JSON.parse(readFileSync(file, "utf8")));
  writeFileSync(
    file,
    JSON.stringify({
      ...journal,
      entries: journal.entries.filter((e) => e.idx <= 26),
    }),
  );
  const client = new Database(path),
    userId = randomUUID(),
    roleId = randomUUID();
  const createdAt = new Date().toISOString();
  const batch = newResourceBatch(roleId, randomUUID(), {
    requestId: randomUUID(),
    action: { actionId: "arena", count: 3, avoid: { roleIds: [11] } },
  });
  Object.assign(batch.lines[0]!, {
    before: 4,
    balance: 4,
    remaining: 2,
    unconfirmed: 1,
  });
  try {
    const db = drizzle(client);
    migrate(db, { migrationsFolder });
    db.insert(users)
      .values({
        id: userId,
        username: "A",
        usernameKey: "a",
        email: "test@example.org",
        passwordHash: "fixture",
        createdAt,
      })
      .run();
    // Only columns present at 0026. The current ORM also writes later defaults.
    client
      .prepare(
        "INSERT INTO roles(id,user_id,name,server,encrypted,created_at) VALUES(?,?,?,?,?,?)",
      )
      .run(roleId, userId, "甲", "1", "fixture", createdAt);
    db.insert(resourceBatches)
      .values({
        roleId,
        batchId: batch.batchId,
        requestId: batch.requestId,
        snapshot: batch,
        active: true,
      })
      .run();
  } finally {
    client.close();
  }
  const db = openDatabase(path);
  try {
    assert.equal(readPreferences(db, roleId).updatedAt, null);
    assert.equal(readArenaRecords(db, roleId).updatedAt, null);
    savePreferences(db, roleId, {
      formationId: 4,
      preferredWinRate: 0,
      fightCount: 1,
      skipLineups: [],
      avoidRoleIds: [],
      avoidHeroIds: [],
      manualLineups: [],
      expectedUpdatedAt: null,
    });
    syncArenaRecords(db, roleId, "1", {
      list: [
        {
          id: "legacy",
          created: Date.now() - 5000,
          oppositeId: 22,
          isWin: true,
          score: 0,
        },
      ],
    });
  } finally {
    db.$client.close();
  }
  for (let i = 0; i < 2; i++) {
    const next = openDatabase(path);
    try {
      interruptAbandonedBatches(next);
      const saved = next.select().from(resourceBatches).get()!.snapshot;
      assert.equal(saved.reason, "interrupted");
      assert.deepEqual(saved.lines, batch.lines);
      assert.deepEqual(saved.action, batch.action);
      assert.equal(readPreferences(next, roleId).formationId, 4);
      assert.equal(readArenaRecords(next, roleId).items[0]?.scoreDelta, 0);
      assert.deepEqual(next.$client.pragma("foreign_key_check"), []);
    } finally {
      next.$client.close();
    }
  }
});
