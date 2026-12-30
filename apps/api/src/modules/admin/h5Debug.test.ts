import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import * as c from "@xyzw/contracts";
import { account, env, fixture, key } from "../../test/client.js";
import { openDatabase } from "../../db/client.js";
import { users } from "../../db/schema/auth.js";

test("h5 debug capture endpoints require admin with MFA, redact secrets, persist JSONL, and clear cleanly", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-h5debug-"));
  const dbPath = join(dir, "test.sqlite");
  const jsonlPath = join(dir, "h5-debug-captures.jsonl");
  const client = fixture(t, undefined, { env: { ...env(), DB_PATH: dbPath } });
  const admin = await client();
  const normalUser = await client();
  const db = openDatabase(dbPath);
  t.after(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const { user: adminUser } = c.RegisterResponseSchema.parse(
    await admin.call("register", 200, account()),
  );
  await normalUser.call("register", 200, {
    ...account(),
    username: "regular_u",
    email: "regular_u@example.org",
  });

  // Promote admin without MFA yet -> still blocked with 403
  db.update(users)
    .set({ role: "admin" })
    .where(eq(users.id, adminUser.id))
    .run();
  await admin.call("/admin/h5-debug/captures", 403, undefined, "GET");

  // Confirm MFA for admin
  const { secret } = c.MfaSetupResponseSchema.parse(
    await admin.call("mfa/setup"),
  );
  await admin.call("mfa/confirm", 200, {
    totpCode: new TOTP({ secret }).generate(),
  });

  const marker = key();
  const largeBody: Record<string, unknown> = {
    club: { legionId: 1001 },
    accessToken: marker,
    nested: { openId: "wx_secret_id", safeField: 42 },
    members: Array.from({ length: 60 }, (_, idx) => ({
      uid: 10_000 + idx,
      note: "m".repeat(1200),
    })),
  };
  for (let i = 0; i < 120; i++) {
    largeBody[`attr_${i}`] = i;
  }
  const samplePayload = {
    roleId: "role-123",
    entries: [
      {
        capturedAt: "2026-12-26T00:35:00.123Z",
        dir: "in" as const,
        format: "pl" as const,
        cmd: "Club_GetInfoResp",
        seq: 54,
        resp: 51,
        ack: 12,
        packetTime: 1742068792116,
        code: 0,
        compressed: true,
        byteLength: 85_000,
        url: "wss://xxz-xyzw.hortorgames.com/agent?p=SECRET_TOKEN",
        envelope: {
          cmd: "Club_GetInfoResp",
          seq: 54,
          resp: 51,
          ack: 12,
          time: 1742068792116,
          roleToken: marker,
          body: { legionId: 1001, uniqueSearchNeedle: "findme_xyzw_needle" },
        },
        structure: { club: { siege: "object", accessToken: "string" } },
        body: largeBody,
      },
    ],
  };
  assert.ok(
    Buffer.byteLength(JSON.stringify(samplePayload), "utf8") > 70_000,
    "payload should exceed default 64 KiB Fastify bodyLimit",
  );

  // Regular user cannot read, post, or delete
  await normalUser.call("/admin/h5-debug/captures", 403, undefined, "GET");
  await normalUser.call("/admin/h5-debug/captures", 403, samplePayload, "POST");
  await normalUser.call("/admin/h5-debug/captures", 403, undefined, "DELETE");

  // Admin can append captures (>64 KiB) with full envelope metadata
  const posted = c.AppendH5DebugCapturesResponseSchema.parse(
    await admin.call("/admin/h5-debug/captures", 200, samplePayload, "POST"),
  );
  assert.deepEqual(posted, { accepted: 1, total: 1 });

  // Admin can query captures by cmd/dir/q and secrets are redacted + URL query stripped
  const list = c.H5DebugCaptureListResponseSchema.parse(
    await admin.call(
      "/admin/h5-debug/captures?cmd=club&dir=in&q=findme_xyzw_needle",
      200,
      undefined,
      "GET",
    ),
  );
  assert.equal(list.total, 1);
  assert.equal(list.items.length, 1);
  const item = list.items[0]!;
  assert.equal(item.cmd, "Club_GetInfoResp");
  assert.equal(item.format, "pl");
  assert.equal(item.ack, 12);
  assert.equal(item.packetTime, 1742068792116);
  assert.equal(item.url, "wss://xxz-xyzw.hortorgames.com/agent");
  const savedBody = item.body as Record<string, unknown>;
  assert.deepEqual(savedBody.club, { legionId: 1001 });
  assert.equal(savedBody.accessToken, "[REDACTED]");
  assert.deepEqual(savedBody.nested, { openId: "[REDACTED]", safeField: 42 });
  assert.equal(savedBody.attr_119, 119);
  assert.equal((savedBody.members as unknown[]).length, 60);
  assert.equal(savedBody.__truncatedKeys, undefined);
  assert.equal(item.envelope?.roleToken, "[REDACTED]");
  assert.equal(item.envelope?.ack, 12);

  // Persisted JSONL file contains sanitized data and zero secrets
  assert.equal(existsSync(jsonlPath), true);
  const rawFile = readFileSync(jsonlPath, "utf8");
  assert.ok(rawFile.includes("Club_GetInfoResp"));
  assert.ok(!rawFile.includes("SECRET_TOKEN"));
  assert.ok(!rawFile.includes(marker));
  assert.ok(!rawFile.includes("wx_secret_id"));

  // Admin can clear captures and remove file
  const cleared = c.ClearH5DebugCapturesResponseSchema.parse(
    await admin.call("/admin/h5-debug/captures", 200, undefined, "DELETE"),
  );
  assert.deepEqual(cleared, { cleared: 1 });
  assert.equal(existsSync(jsonlPath), false);
});
