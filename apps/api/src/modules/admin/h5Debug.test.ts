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
  const samplePayload = {
    roleId: "role-123",
    entries: [
      {
        capturedAt: "2026-12-26T00:35:00.123Z",
        dir: "in" as const,
        cmd: "Club_GetInfoResp",
        seq: 54,
        resp: 51,
        code: 0,
        compressed: false,
        byteLength: 512,
        url: "wss://xxz-xyzw.hortorgames.com/agent?p=SECRET_TOKEN",
        structure: { club: { siege: "object", accessToken: "string" } },
        body: {
          club: { legionId: 1001 },
          accessToken: marker,
          nested: { openId: "wx_secret_id", safeField: 42 },
        },
      },
    ],
  };

  // Regular user cannot read, post, or delete
  await normalUser.call("/admin/h5-debug/captures", 403, undefined, "GET");
  await normalUser.call("/admin/h5-debug/captures", 403, samplePayload, "POST");
  await normalUser.call("/admin/h5-debug/captures", 403, undefined, "DELETE");

  // Admin can append captures
  const posted = c.AppendH5DebugCapturesResponseSchema.parse(
    await admin.call("/admin/h5-debug/captures", 200, samplePayload, "POST"),
  );
  assert.deepEqual(posted, { accepted: 1, total: 1 });

  // Admin can query captures and secrets are redacted + URL query stripped
  const list = c.H5DebugCaptureListResponseSchema.parse(
    await admin.call(
      "/admin/h5-debug/captures?cmd=club&dir=in",
      200,
      undefined,
      "GET",
    ),
  );
  assert.equal(list.total, 1);
  assert.equal(list.items.length, 1);
  const item = list.items[0]!;
  assert.equal(item.cmd, "Club_GetInfoResp");
  assert.equal(item.url, "wss://xxz-xyzw.hortorgames.com/agent");
  assert.deepEqual(item.body, {
    club: { legionId: 1001 },
    accessToken: "[REDACTED]",
    nested: { openId: "[REDACTED]", safeField: 42 },
  });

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
