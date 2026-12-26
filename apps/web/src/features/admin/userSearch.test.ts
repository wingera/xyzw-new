import test from "node:test";
import assert from "node:assert/strict";
import { ADMIN_USER_PAGE_SIZE, type AdminUserSummary } from "@xyzw/contracts";
import { fetchAdminUserPage, nextUserCursor } from "./useAdminUsersQuery";
import { clearCsrfTokenCache } from "@/lib/api-client";

test("admin search keeps the filter out of URLs and advances from the last row", async (t) => {
  const initialFetch = globalThis.fetch;
  clearCsrfTokenCache();
  t.after(() => {
    globalThis.fetch = initialFetch;
    clearCsrfTokenCache();
  });
  const items: AdminUserSummary[] = Array.from({ length: ADMIN_USER_PAGE_SIZE }, (_, i) => ({
    id: crypto.randomUUID(),
    username: "Example" + i,
    email: null,
    role: "user",
    status: "active",
    mfaEnabled: false,
    roleCount: 0,
    lastLoginAt: null,
    createdAt: "2026-12-26T00:00:00.000Z",
  }));
  const q = "demo@example.org";
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (url === "/api/v1/auth/csrf")
      return Response.json({ ok: true, data: { csrfToken: "test" } });
    assert.equal(url, "/api/v1/admin/users/search");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).has("X-CSRF-Token"), true);
    assert.equal(JSON.parse(String(init?.body)).q, q);
    calls++;
    return Response.json({ ok: true, data: { items, totalUsers: 101, hasMore: true } });
  };
  const page = await fetchAdminUserPage({ q });
  const { id, createdAt } = items.at(-1)!;
  assert.deepEqual(nextUserCursor(page), { id, createdAt });
  assert.equal(nextUserCursor({ ...page, hasMore: false }), undefined);
  await assert.rejects(fetchAdminUserPage({ q, before: { id: "bad", createdAt } }));
  assert.equal(calls, 1);
});
