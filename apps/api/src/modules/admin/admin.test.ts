import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { TOTP } from "otpauth";
import * as c from "@xyzw/contracts";
import { account, fixture, env, key } from "../../test/client.js";
import { openDatabase } from "../../db/client.js";
import { users } from "../../db/schema/auth.js";

async function setup(t: TestContext, options: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "xyzw-admin-"));
  const config = { ...env(), ...options, DB_PATH: join(dir, "test.sqlite") };
  const client = fixture(t, undefined, { env: config });
  const admin = await client(),
    other = await client();
  const db = openDatabase(config.DB_PATH);
  t.after(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { user } = c.RegisterResponseSchema.parse(
    await admin.call("register", 200, account()),
  );
  db.update(users).set({ role: "admin" }).where(eq(users.id, user.id)).run();
  await admin.call("/admin/users", 403, undefined, "GET");
  await admin.call("/admin/users/search", 403, { q: "" });
  await admin.call("/admin/changelog", 403, undefined, "GET");
  const { secret } = c.MfaSetupResponseSchema.parse(
    await admin.call("mfa/setup"),
  );
  await admin.call("mfa/confirm", 200, {
    totpCode: new TOTP({ secret }).generate(),
  });
  const input = {
    ...account(),
    username: "Second",
    email: "second@example.org",
  };
  const target = c.RegisterResponseSchema.parse(
    await other.call("register", 200, input),
  ).user;
  return { client, admin, other, target, input, user, db };
}

test("admin account search guards the query and pages timestamp ties without gaps", async (t) => {
  const { admin, other, client, db } = await setup(t);
  const path = "/admin/users/search";
  const guest = await client();
  await guest.call(path, 401, { q: "" });
  await other.call(path, 403, { q: "" });
  const csrf = await admin.app.inject({
    url: "/api/v1" + path, method: "POST", cookies: admin.cookies, payload: { q: "" },
  });
  assert.equal(csrf.statusCode, 403);
  await admin.call(path, 400, { q: "", before: { id: randomUUID() } });
  await admin.call(path, 400, { q: "", limit: 101 });
  const createdAt = "2026-12-20T12:00:00.000Z";
  const rows = Array.from({ length: 103 }, (_, i) => ({
    id: randomUUID(), username: "Page_" + i, usernameKey: "page_" + i,
    email: "paged" + i + "@example.org", passwordHash: "fixture", createdAt,
  }));
  db.insert(users).values(rows).run();
  const read = async (body: c.AdminUserSearch) =>
    c.AdminUserPageSchema.parse(await admin.call(path, 200, body));
  const first = await read({ q: "PAGE_" });
  assert.equal(first.totalUsers, 105);
  assert.equal(first.items.length, c.ADMIN_USER_PAGE_SIZE);
  assert.equal(first.hasMore, true);
  const tail = first.items.at(-1)!;
  const next = await read({ q: "page_", before: { id: tail.id, createdAt } });
  assert.equal(next.hasMore, false);
  assert.deepEqual([...first.items, ...next.items].map((r) => r.id),
    rows.map((r) => r.id).sort().reverse());
  assert.equal((await read({ q: "PAGED7@EXAMPLE.ORG" })).items.length, 1);
  assert.equal((await read({ q: "%" })).items.length, 0);
  assert.equal((await read({ q: "page!" })).items.length, 0);
});

test("admin inspection separates configured services, active sockets and saved plans", async (t) => {
  const { admin, other } = await setup(t, {
    TASK_CRON_ENABLED: "false",
    GAME_WS_ENDPOINT: "wss://game.example.org/ws",
    GAME_WS_ALLOWED_HOSTS: "game.example.org",
    IMPORT_ALLOWED_HOSTS: "import.example.org",
  });
  await other.call("/roles", 200, {
    name: "A",
    server: "1",
    rawToken: key(),
    autoTaskEnabled: true,
  });
  const state = c.AdminSystemStatusSchema.parse(
    await admin.call("/admin/system-status", 200, undefined, "GET"),
  );
  assert.deepEqual(state.integrations, {
    gameConfigured: true,
    smtpConfigured: false,
    authorizationConfigured: false,
    importConfigured: true,
  });
  assert.deepEqual(state.gameCapabilities, {
    publishedH5Scripts: 0,
    localQuizQuestions: 0,
    saltMapConfigured: false,
    assetRootConfigured: false,
  });
  assert.deepEqual(state.gameConnections, {
    connecting: 0,
    connected: 0,
    pendingCommands: 0,
    perConnectionLimit: 32,
  });
  assert.equal(state.scheduler.enabled, false);
  assert.equal(state.scheduler.timers, 0);
  assert.equal(state.scheduler.enabledPlans, 1);
  assert.ok(!JSON.stringify(state).includes("example.org"));
});

test("referral attribution, conversion, profiles and admin inspection", async (t) => {
  const { admin, other, client } = await setup(t);
  const guest = await client();
  const get = (path: string) => admin.call(path, 200, undefined, "GET");
  assert.deepEqual(
    await guest.call("/public/referrals/tester", 200, undefined, "GET"),
    { valid: true },
  );
  const body = { ...account(), username: "ABC", email: "new@example.org" };
  await guest.call("register", 409, { ...body, referralCode: "abc" });
  await guest.call("register", 409, { ...body, referralCode: "missing" });
  await guest.call("register", 200, { ...body, referralCode: "TESTER" });
  const summary = async () =>
    c.ReferralSummarySchema.parse(await get("/referrals/summary"));
  assert.equal((await summary()).invitedCount, 1);
  const [code] = c.AccessCodeListSchema.parse(
    await admin.call("/admin/activation-codes", 200, {
      type: "activation",
      count: 1,
    }),
  ).items;
  await guest.call("/account/activate", 200, { code: code!.code });
  assert.equal((await summary()).items[0]?.converted, true);
  const profile = "/account/profile";
  await other.call(profile, 400, { role: "admin" }, "PATCH");
  await other.call(profile, 200, { displayName: "名字" }, "PATCH");
  assert.equal(c.ProfileSchema.parse(await get(profile)).displayName, "Tester");
  assert.ok(
    c.SecurityEventsSchema.parse(await get("/account/security-events")).items
      .length,
  );
  const path = "/admin/wechat-contacts",
    item = {
      slug: "support",
      label: "客服",
      wechatId: "support",
      enabled: true,
    };
  await other.call(path, 403, { items: [] }, "PUT");
  await admin.call(path, 200, { items: [item] }, "PUT");
  const anon = await client();
  assert.deepEqual(
    await anon.call("/public/wechat-contacts/support", 200, undefined, "GET"),
    item,
  );
  await admin.call(path, 200, { items: [{ ...item, enabled: false }] }, "PUT");
  await anon.call("/public/wechat-contacts/support", 404, undefined, "GET");
  await other.call("/admin/system-status", 403, undefined, "GET");
  assert.equal(
    c.AdminSystemStatusSchema.parse(await get("/admin/system-status")).database
      .connections,
    1,
  );
  assert.deepEqual(await get("/admin/task-logs"), { items: [] });
});

test(
  "broadcast persists, WS signals, read state belongs to recipient",
  { timeout: 8000 },
  async (t) => {
    const { admin, other, client } = await setup(t);
    const guest = await client(),
      path = "/admin/changelog/broadcast";
    const body = {
      version: "3.1",
      title: "发布",
      summary: "内容",
      highlights: ["更新"],
    };
    await other.call(path, 403, body);
    await admin.call(path, 400, { ...body, title: "" });
    const socket = await other.connect(),
      sent = once(socket, "message");
    const entry = c.ChangelogEntrySchema.parse(
      await admin.call(path, 200, body),
    );
    assert.equal(
      c.WsEventSchema.parse(JSON.parse(String((await sent)[0]))).type,
      "notification.created",
    );
    const closed = once(socket, "close");
    socket.close();
    await closed;
    await admin.call(path, 200, { ...body, announce: false });
    for (const name of ["announcements", "changelogs"])
      assert.equal(
        c.ChangelogListSchema.parse(
          await guest.call("/system/" + name, 200, undefined, "GET"),
        ).items.length,
        name === "announcements" ? 1 : 2,
      );
    const read = "/account/notifications/" + entry.id + "/read";
    await guest.call(read, 401);
    const seen = c.NotificationSchema.parse(await other.call(read));
    assert.ok(seen.readAt);
    assert.deepEqual(await other.call(read), seen);
    assert.ok(
      c.NotificationListSchema.parse(
        await admin.call("/account/notifications", 200, undefined, "GET"),
      ).items.every((n) => n.readAt === null),
    );
    await guest.call("register", 200, {
      ...account(),
      username: "Later",
      email: "later@example.org",
    });
    await guest.call(read, 404);
  },
);

test("administrator MFA, ticket ownership and suspension lifecycle", async (t) => {
  const { client, admin, other, target, input, user } = await setup(t);
  const third = await client();
  await third.call("/admin/users", 401, undefined, "GET");
  await third.call("register", 200, {
    ...account(),
    username: "Third",
    email: "third@example.org",
  });
  await other.call("/admin/users", 403, undefined, "GET");
  await other.call("/admin/feedback", 403, undefined, "GET");
  const ticket = c.FeedbackTicketSchema.parse(
    await other.call("/feedback", 200, {
      title: "问题",
      category: "bug",
      content: "测试问题反馈",
    }),
  );
  assert.deepEqual(await third.call("/feedback", 200, undefined, "GET"), {
    items: [],
  });
  assert.equal(
    c.FeedbackListSchema.parse(
      await admin.call("/admin/feedback", 200, undefined, "GET"),
    ).items.length,
    1,
  );
  const path = "/admin/feedback/" + ticket.id,
    reply = { status: "resolved", adminReply: "已解决" };
  await other.call(path, 403, reply, "PATCH");
  await admin.call(path, 200, reply, "PATCH");
  assert.equal(
    c.FeedbackListSchema.parse(
      await other.call("/feedback", 200, undefined, "GET"),
    ).items[0]?.adminReply,
    "已解决",
  );
  const accountPath = "/admin/users/" + target.id;
  await admin.call(
    "/admin/users/" + user.id,
    409,
    { status: "suspended" },
    "PATCH",
  );
  assert.equal(
    c.AdminUserListSchema.parse(
      await admin.call("/admin/users", 200, undefined, "GET"),
    ).items.length,
    3,
  );
  const close = once(await other.connect(), "close");
  await admin.call(accountPath, 200, { status: "suspended" }, "PATCH");
  assert.equal((await close)[0], 1008);
  await other.call("me", 401, undefined, "GET");
  await other.call("refresh", 401);
  const login = { identifier: input.username, password: input.password };
  await other.call("login", 401, login);
  await admin.call(
    accountPath,
    200,
    { status: "active", role: "vip" },
    "PATCH",
  );
  await other.call("login", 200, login);
  assert.equal(
    c.AuthUserSchema.parse(await other.call("me", 200, undefined, "GET")).role,
    "vip",
  );
});

test("batch generation, masked lists, single-use registration, expiry and VIP redemption", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { client, admin, other } = await setup(t);
  const invites = "/admin/invites",
    activation = "/admin/activation-codes";
  await other.call(invites, 403, { type: "invite", count: 1 });
  await admin.call(invites, 400, { type: "invite", count: 101 });
  const batch = c.AccessCodeListSchema.parse(
    await admin.call(invites, 200, { type: "invite", count: 2 }),
  ).items;
  const [invite, revoked] = batch;
  assert.ok(invite && revoked);
  const masked = c.AccessCodeListSchema.parse(
    await admin.call(invites, 200, undefined, "GET"),
  ).items;
  assert.ok(masked.every((i) => i.code.includes("****")));
  await admin.call(invites + "/" + revoked.id + "/revoke");
  const next = await client();
  const input = { ...account(), username: "Third", email: "third@example.org" };
  await next.call("register", 409, { ...input, inviteCode: revoked.code });
  await next.call("register", 200, {
    ...input,
    inviteCode: ` ${invite.code} `,
  });
  await next.call("register", 409, {
    ...input,
    username: "Fourth",
    email: "fourth@example.org",
    inviteCode: invite.code,
  });
  const [item, expires] = c.AccessCodeListSchema.parse(
    await admin.call(activation, 200, {
      type: "activation",
      count: 2,
      planDays: 2,
      expiresInDays: 1,
    }),
  ).items;
  assert.ok(item && expires);
  await other.call("/account/activate", 409, { code: invite.code });
  const result = c.RedeemActivationResponseSchema.parse(
    await other.call("/account/activate", 200, { code: item.code }),
  );
  assert.equal(Date.parse(result.expiresAt) - Date.now(), 172800000);
  assert.equal(
    c.AuthUserSchema.parse(await other.call("me", 200, undefined, "GET"))
      .vipUntil,
    result.expiresAt,
  );
  assert.equal(
    c.ProfileSchema.parse(
      await other.call("/account/profile", 200, undefined, "GET"),
    ).vipUntil,
    result.expiresAt,
  );
  await next.call("/account/activate", 409, { code: item.code });
  assert.equal(
    c.AuthUserSchema.parse(await other.call("me", 200, undefined, "GET")).role,
    "vip",
  );
  t.mock.timers.tick(172800001);
  await other.call("refresh");
  await other.call("/account/activate", 409, { code: expires.code });
  assert.equal(
    c.AuthUserSchema.parse(await other.call("me", 200, undefined, "GET")).role,
    "user",
  );
});

test(
  "maintenance broadcast and global gate with administrator recovery",
  { timeout: 8000 },
  async (t) => {
    const { admin, other } = await setup(t);
    const path = "/admin/maintenance";
    const state = {
      enabled: true,
      title: "维护",
      message: "例行维护",
      estimatedEndAt: null,
    };
    await other.call(path, 403, state, "PUT");
    const ws = await other.connect(),
      event = once(ws, "message");
    await admin.call(path, 200, state, "PUT");
    const received = c.WsEventSchema.parse(
      JSON.parse(String((await event)[0])),
    );
    assert.equal(received.type, "system.maintenance.changed");
    await other.call("/tasks/configs", 503, undefined, "GET");
    await other.call("/feedback", 503, undefined, "GET");
    await other.call("/roles", 503, undefined, "GET");
    assert.equal(
      c.SystemHealthSchema.parse(
        await other.call("/system/health", 200, undefined, "GET"),
      ).maintenanceMode,
      true,
    );
    assert.equal(
      c.MaintenanceConfigSchema.parse(
        await other.call("/system/maintenance", 200, undefined, "GET"),
      ).enabled,
      true,
    );
    await admin.call(path, 200, { ...state, enabled: false }, "PUT");
    await other.call("/roles", 200, undefined, "GET");
    const closed = once(ws, "close");
    ws.close();
    await closed;
  },
);

test("announcement edits, pinning and withdrawal preserve independent read and explicit confirmation semantics", async (t) => {
  const { admin, other, target, client } = await setup(t);
  const base = "/admin/changelog",
    guest = await client();
  const body = {
    version: "v2",
    title: "Title",
    summary: "Message",
    highlights: ["Detail"],
    confirmationRequired: true,
  };
  const event = c.ChangelogEntrySchema.parse(
    await admin.call(base + "/broadcast", 200, body),
  );
  const second = c.ChangelogEntrySchema.parse(
    await admin.call(base + "/broadcast", 200, {
      ...body,
      title: "Later",
      confirmationRequired: false,
    }),
  );
  const path = base + "/" + event.id,
    recipient = "/account/notifications/" + event.id;
  const rev = { expectedUpdatedAt: event.updatedAt };
  await guest.call(base, 401, undefined, "GET");
  await other.call(base, 403, undefined, "GET");
  await other.call(path, 403, { ...rev, pinned: true }, "PATCH");
  await other.call(path + "/withdraw", 403, rev);
  await other.call(path + "/confirmations", 403, undefined, "GET");
  const csrf = await admin.app.inject({
    url: "/api/v1" + path,
    method: "PATCH",
    cookies: admin.cookies,
    payload: { ...rev, pinned: true },
  });
  assert.equal(csrf.statusCode, 403);
  await admin.call(path, 400, rev, "PATCH");
  const seen = c.NotificationSchema.parse(
    await other.call(recipient + "/read"),
  );
  assert.ok(seen.readAt);
  assert.equal(seen.confirmedAt, null);
  const confirmed = c.NotificationSchema.parse(
    await other.call(recipient + "/confirm", 200, rev),
  );
  assert.ok(confirmed.confirmedAt);
  assert.deepEqual(
    await other.call(recipient + "/confirm", 200, rev),
    confirmed,
  );
  await other.call("/account/notifications/" + second.id + "/confirm", 409, {
    expectedUpdatedAt: second.updatedAt,
  });
  const pinned = c.ManagedReleaseSchema.parse(
    await admin.call(path, 200, { ...rev, pinned: true }, "PATCH"),
  );
  assert.ok(pinned.pinned);
  assert.equal(pinned.confirmedCount, 1);
  assert.equal(pinned.readCount, 1);
  assert.equal(pinned.recipients, 2);
  const listed = c.ChangelogListSchema.parse(
    await guest.call("/system/announcements", 200, undefined, "GET"),
  );
  assert.equal(listed.items[0]?.id, event.id);
  assert.ok(!JSON.stringify(listed).includes(target.id));
  await admin.call(path, 409, { ...rev, summary: "stale" }, "PATCH");
  const edited = c.ManagedReleaseSchema.parse(
    await admin.call(
      path,
      200,
      { expectedUpdatedAt: pinned.updatedAt, summary: "Updated" },
      "PATCH",
    ),
  );
  assert.equal(edited.confirmedCount, 0);
  assert.equal(edited.readCount, 0);
  await other.call(recipient + "/confirm", 409, rev);
  const latest = { expectedUpdatedAt: edited.updatedAt };
  const current = c.NotificationSchema.parse(
    await other.call(recipient + "/confirm", 200, latest),
  );
  assert.ok(current.readAt && current.confirmedAt);
  const withdrawn = c.ManagedReleaseSchema.parse(
    await admin.call(path + "/withdraw", 200, latest),
  );
  assert.ok(withdrawn.withdrawnAt);
  const audit = c.NotificationConfirmationListSchema.parse(
    await admin.call(path + "/confirmations", 200, undefined, "GET"),
  );
  assert.equal(
    audit.items.find((r) => r.userId === target.id)?.confirmedAt,
    current.confirmedAt,
  );
  assert.equal(audit.nextCursor, null);
  for (const name of ["announcements", "changelogs"]) {
    const list = c.ChangelogListSchema.parse(
      await guest.call("/system/" + name, 200, undefined, "GET"),
    );
    assert.deepEqual(
      list.items.map((i) => i.id),
      [second.id],
    );
  }
  const roles = c.NotificationListSchema.parse(
    await other.call("/account/notifications", 200, undefined, "GET"),
  );
  assert.ok(!roles.items.some((r) => r.id === event.id));
  await other.call(recipient + "/read", 404);
  await other.call(recipient + "/confirm", 404, latest);
  await admin.call(path, 404, { ...latest, pinned: true }, "PATCH");
  assert.ok(
    c.ManagedReleaseListSchema.parse(
      await admin.call(base, 200, undefined, "GET"),
    ).items.some((i) => i.withdrawnAt),
  );
});

test("announcement confirmation pagination is stable and contains only the intended recipient fields", async (t) => {
  const { admin, db } = await setup(t);
  db.insert(users)
    .values(
      Array.from({ length: 101 }, (_, i) => ({
        id: randomUUID(),
        username: "Guest" + i,
        usernameKey: "guest" + i,
        email: "guest" + i + "@example.org",
        passwordHash: randomUUID(),
        createdAt: new Date().toISOString(),
      })),
    )
    .run();
  const release = c.ChangelogEntrySchema.parse(
    await admin.call("/admin/changelog/broadcast", 200, {
      title: "Announcement",
      version: "v1",
      summary: "Update",
      highlights: [],
      confirmationRequired: true,
    }),
  );
  const path = "/admin/changelog/" + release.id + "/confirmations";
  const a = c.NotificationConfirmationListSchema.parse(
    await admin.call(path, 200, undefined, "GET"),
  );
  assert.equal(a.items.length, 100);
  assert.ok(a.nextCursor);
  const b = c.NotificationConfirmationListSchema.parse(
    await admin.call(path + "?cursor=" + a.nextCursor, 200, undefined, "GET"),
  );
  assert.equal(b.nextCursor, null);
  assert.equal(b.items.length, 3);
  const all = [...a.items, ...b.items];
  assert.equal(new Set(all.map((r) => r.userId)).size, 103);
  assert.ok(all.every((r) => r.confirmedAt === null && r.readAt === null));
  await admin.call(path + "?cursor=bad", 400, undefined, "GET");
});
