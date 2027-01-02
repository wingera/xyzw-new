import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { bon, unpack } from "@xyzw/protocol";
import { openDatabase } from "../../db/client.js";
import { users } from "../../db/schema/auth.js";
import { roles } from "../../db/schema/roles.js";
import { bins } from "../../db/schema/workbench.js";
import { iso } from "../../plugins/auth.js";
import { seal, sealBytes, unsealBytes } from "../../infrastructure/crypto.js";
import { env, key as randomKey } from "../../test/client.js";
import { saveRoleProfile } from "../roles/profile.js";
import { accountBin, checkLoginServer, checkProfileServer } from "./direct.js";
import {
  binMetadata,
  recordScanIdentity,
  refreshScannedBin,
  saveScannedBin,
} from "./roleFiles.js";

test("refreshScannedBin updates scan BINs despite server rename, null accountDigest, or multiple scan BINs while preserving manual BINs", () => {
  const db = openDatabase(":memory:");
  const encryptionKey = env().TOKEN_ENCRYPTION_KEY;
  const userId = randomUUID();
  const roleId = randomUUID();
  const gameRoleId = "440462810";
  const serverId = 1_018_248;

  db.insert(users)
    .values({
      id: userId,
      username: "rescan_tester",
      usernameKey: "rescan_tester",
      email: "rescan@example.org",
      passwordHash: "hash",
      role: "user",
      createdAt: iso(),
    })
    .run();

  db.insert(roles)
    .values({
      id: roleId,
      userId,
      name: "18221服-坤2",
      server: "9999服", // Edited / merged display server label
      encrypted: seal(encryptionKey, "role:" + userId + ":" + roleId, randomKey()),
      gameRoleId: null, // Stale null in memory before rescan refresh
      createdAt: iso(),
    })
    .run();

  const role = db.select().from(roles).where(eq(roles.id, roleId)).get()!;
  const selected = { id: gameRoleId, name: "坤2", server: "18221服", serverId };

  // Record scan identity with null accountDigest (e.g. non-unique serverId)
  recordScanIdentity(db, role, selected, null);

  // Two auto-saved scan BINs (revision 1, one with legacy null fileServerId) + one manual BIN (revision 9)
  const v1 = accountBin({ uid: "u-1", revision: 1 }, serverId);
  saveScannedBin(db, encryptionKey, role, gameRoleId, v1);
  saveScannedBin(db, encryptionKey, role, gameRoleId, v1);
  const firstScan = db.select({ id: bins.id }).from(bins).where(eq(bins.roleId, roleId)).get()!;
  db.update(bins).set({ fileServerId: null, fileAccount: null }).where(eq(bins.id, firstScan.id)).run();

  const manualBytes = accountBin({ uid: "u-1", revision: 9 }, serverId);
  const manualId = randomUUID();
  db.insert(bins)
    .values({
      id: manualId,
      userId,
      roleId,
      filename: "manual.bin",
      sizeBytes: manualBytes.length,
      sha256: createHash("sha256").update(manualBytes).digest("hex"),
      uploadedAt: iso(),
      encrypted: sealBytes(encryptionKey, "bin:" + userId + ":" + manualId, manualBytes),
      scanGameRoleId: null,
      ...binMetadata(encryptionKey, userId, manualBytes),
    })
    .run();

  // Explicit rescan produces revision 2
  const v2 = accountBin({ uid: "u-1", revision: 2 }, serverId);
  refreshScannedBin(db, encryptionKey, role, selected, v2);

  const allBins = db.select().from(bins).where(eq(bins.roleId, roleId)).all();
  assert.equal(allBins.length, 3);

  const readRev = (row: (typeof allBins)[number]) => {
    const raw = unsealBytes(encryptionKey, "bin:" + userId + ":" + row.id, row.encrypted);
    const decoded = bon.decode(unpack(raw, 4096)) as { info: { revision: number } };
    return decoded.info.revision;
  };

  for (const row of allBins) {
    if (row.id === manualId) {
      assert.equal(readRev(row), 9, "manual BIN must remain untouched");
    } else {
      assert.equal(readRev(row), 2, "every matching scan BIN must refresh to revision 2");
      assert.equal(row.fileServerId, serverId, "legacy scan BIN fileServerId must be backfilled");
    }
  }
  db.$client.close();
});

test("explicit slot fields must agree even if the server number is missing or merged", () => {
  const expected = 1_018_248;
  for (const profile of [
    { serverId: 18287, roleIndex: 0 },
    { role: { serverId: 18287, index: "0" } },
    { roleInfo: { serverId: 18287, roleIndex: 1, index: 0 } },
    { role_info: { roleIndex: 2 } },
    { serverId: expected, role: { index: 0 } },
    { roleIndex: "invalid" },
  ]) {
    assert.throws(() => checkProfileServer(profile, expected, true));
    assert.throws(() => checkLoginServer(profile, expected));
  }
  checkProfileServer({ role: { serverId: 18287, roleIndex: "1" } }, expected, true);
  checkProfileServer({ role: { serverId: 18287, roleIndex: 0 } }, 18248, true);
  checkLoginServer({ serverId: 18248, roleIndex: "1" }, expected);
  assert.throws(() => checkLoginServer({ serverId: 18287 }, expected));
});

test("checkProfileServer and saveRoleProfile allow merged base server in the same slot with verified roleId while rejecting slot conflicts", () => {
  // Same slot (slot 0) with merged host serverId 18232 for login serverId 18248
  assert.doesNotThrow(() =>
    checkProfileServer({ role: { roleId: "337016382", serverId: 18232 } }, 18248, true),
  );
  // Same slot (slot 1) with merged host serverId 1_018_232 for login serverId 1_018_248
  assert.doesNotThrow(() =>
    checkProfileServer({ role: { roleId: "440462810", serverId: 1_018_232 } }, 1_018_248, true),
  );
  // Slotted login serverId 1_018_248 with bare merged host serverId 18287 (no slot prefix) + verified roleId
  assert.doesNotThrow(() =>
    checkProfileServer({ role: { roleId: "440462810", serverId: 18287 } }, 1_018_248, true),
  );
  // Conflicting slot (slot 1 vs slot 0) MUST reject even with verified roleId
  assert.throws(() =>
    checkProfileServer({ role: { roleId: "337016382", serverId: 1_018_232 } }, 18248, true),
  );
  // Conflicting slot (slot 2 vs slot 1) MUST reject
  assert.throws(() =>
    checkProfileServer({ role: { roleId: "440462810", serverId: 2_018_248 } }, 1_018_248, true),
  );
  // Different base server without verified roleId MUST reject
  assert.throws(() =>
    checkProfileServer({ role: { serverId: 18232 } }, 18248, false),
  );

  // End-to-end saveRoleProfile check on merged server role
  const db = openDatabase(":memory:");
  const encryptionKey = env().TOKEN_ENCRYPTION_KEY;
  const userId = randomUUID();
  const roleId = randomUUID();
  db.insert(users)
    .values({
      id: userId,
      username: "merged_tester",
      usernameKey: "merged_tester",
      email: "merged@example.org",
      passwordHash: "hash",
      role: "user",
      createdAt: iso(),
    })
    .run();
  db.insert(roles)
    .values({
      id: roleId,
      userId,
      name: "18221服-基础号",
      server: "18221服",
      encrypted: seal(encryptionKey, "role:" + userId + ":" + roleId, randomKey()),
      gameRoleId: "337016382",
      createdAt: iso(),
    })
    .run();
  const role = db.select().from(roles).where(eq(roles.id, roleId)).get()!;
  recordScanIdentity(
    db,
    role,
    { id: "337016382", name: "基础号", server: "18221服", serverId: 18248 },
    null,
  );
  assert.doesNotThrow(() =>
    saveRoleProfile(
      db,
      role,
      { role: { roleId: "337016382", serverId: 18232, power: 12345 } },
      { skipDailySnapshot: true },
    ),
  );
  assert.throws(() =>
    saveRoleProfile(
      db,
      role,
      { role: { roleId: "337016382", serverId: 1_018_232, power: 12345 } },
      { skipDailySnapshot: true },
    ),
  );
  assert.throws(() =>
    saveRoleProfile(
      db,
      role,
      { role: { roleId: "999999999", serverId: 18232, power: 12345 } },
      { skipDailySnapshot: true },
    ),
  );
  db.$client.close();
});
