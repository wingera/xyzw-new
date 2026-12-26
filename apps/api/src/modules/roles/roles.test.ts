import test from "node:test";
import assert from "node:assert/strict";
import * as c from "@xyzw/contracts";
import { bon, pack } from "@xyzw/protocol";
import { fixture, account, key } from "../../test/client.js";
test("role ownership, masking, CRUD, import deduplication and protocol status", async (t) => {
  const client = fixture(t),
    a = await client(),
    b = await client();
  const input = { name: "Example", server: "S1", rawToken: key() };
  await a.call("/roles", 401, undefined, "GET");
  await a.call("/game/protocol/status", 401, undefined, "GET");
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Another",
    email: "other@example.org",
  });
  const status = c.ProtocolStatusSchema.parse(
    await a.call("/game/protocol/status", 200, undefined, "GET"),
  );
  assert.equal(status.status, "unconfigured");
  const bad = await a.app.inject({
    url: "/api/v1/roles",
    method: "POST",
    cookies: a.cookies,
    payload: input,
  });
  assert.equal(bad.statusCode, 403);
  await a.call("/roles", 400, { ...input, rawToken: "short" });
  const created = await a.call("/roles", 200, input);
  assert.ok(!JSON.stringify(created).includes(input.rawToken));
  const row = c.RoleSummarySchema.parse(created);
  const path = "/roles/" + row.id;
  await a.call("/roles", 409, input);
  await b.call(path, 404, undefined, "GET");
  await b.call(path, 404, { name: "other" }, "PATCH");
  await b.call(path, 404, undefined, "DELETE");
  assert.equal(
    c.RoleListSchema.parse(await b.call("/roles", 200, undefined, "GET")).items
      .length,
    0,
  );
  const result = c.BatchImportRolesResponseSchema.parse(
    await a.call("/roles/import", 200, {
      entries: [input, { ...input, server: "S2" }],
    }),
  );
  assert.equal(result.importedCount, 1);
  assert.equal(result.skippedCount, 1);
  await a.call(path, 200, { name: "changed", rawToken: key() }, "PATCH");
  assert.equal(
    c.RoleSummarySchema.parse(await a.call(path, 200, undefined, "GET")).name,
    "changed",
  );
  await a.call(path, 200, undefined, "DELETE");
  await a.call(path, 404, undefined, "GET");
});

test("batch import rejects BIN previews atomically and leaves ordinary opaque tokens alone", async (t) => {
  const { call } = await fixture(t)();
  await call("register", 200, account());
  const entry = { name: "A", server: "S1", rawToken: key() };
  for (const preview of [
    pack(bon.encode({ sample: true }), false),
    pack(bon.encode({ sample: true }), true),
    Buffer.concat([Buffer.from("px"), Buffer.alloc(2046)]),
    Buffer.concat([Buffer.from("pl"), Buffer.alloc(2046)]),
  ]) {
    const result = await call("/roles/import", 400, {
      entries: [
        entry,
        { ...entry, name: "B", rawToken: preview.toString("base64") },
      ],
    });
    assert.match(
      c.ApiErrorBodySchema.shape.error.parse(result).message,
      /BIN 仓库/,
    );
  }
  const before = c.RoleListSchema.parse(
    await call("/roles", 200, undefined, "GET"),
  );
  assert.equal(before.items.length, 0);
  const ok = c.BatchImportRolesResponseSchema.parse(
    await call("/roles/import", 200, {
      entries: [
        { ...entry, rawToken: Buffer.alloc(2048, 65).toString("base64") },
      ],
    }),
  );
  assert.equal(ok.importedCount, 1);
});

test("role search paginates the owner's active matches in the saved order", async (t) => {
  const client = fixture(t);
  const a = await client();
  const b = await client();
  await a.call("/roles?q=alpha", 401, undefined, "GET");
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "SecondOwner",
    email: "second@example.org",
  });
  const create = async (
    who: typeof a,
    name: string,
    server: string,
    rawToken = key(),
  ) =>
    c.RoleSummarySchema.parse(
      await who.call("/roles", 200, { name, server, rawToken }),
    ).id;
  const first = await create(
    a,
    "Alpha%",
    "West",
    JSON.stringify({ roleId: "0012345" }),
  );
  const second = await create(a, "Beta", "East");
  const deleted = await create(a, "AlphaDeleted", "East");
  await create(b, "AlphaOtherOwner", "West");

  const settings = `/roles/${second}/settings`;
  const { updatedAt } = c.RoleSettingsSchema.parse(
    await a.call(settings, 200, undefined, "GET"),
  );
  await a.call(
    settings,
    200,
    { groupLabel: "Alpha Group", expectedUpdatedAt: updatedAt },
    "PUT",
  );
  await a.call("/roles/order", 200, { roleIds: [second, first, deleted] }, "PUT");
  await a.call(`/roles/${deleted}`, 200, undefined, "DELETE");

  const list = async (query = "") =>
    c.RoleListSchema.parse(await a.call("/roles" + query, 200, undefined, "GET"));
  const previous = await list();
  assert.deepEqual(previous.items.map(({ id }) => id), [second, first]);
  const saved = c.RoleSettingsSchema.parse(
    await a.call(settings, 200, undefined, "GET"),
  );
  assert.deepEqual(previous.items[0]?.settingsMeta, {
    updatedAt: saved.updatedAt,
    pausedUntil: null,
    reconnectAfter: null,
    groupLabel: "Alpha Group",
  });
  assert.deepEqual(previous.items[1]?.settingsMeta, {
    updatedAt: previous.items[1]?.createdAt,
    pausedUntil: null,
    reconnectAfter: null,
    groupLabel: null,
  });
  assert.ok(!JSON.stringify(previous).includes("login.kickReconnectDelay"));
  assert.equal(previous.pagination, undefined);
  const firstPage = await list("?q=%20aLpHa%20&pageSize=1");
  assert.deepEqual(firstPage.items[0]?.settingsMeta, previous.items[0]?.settingsMeta);
  assert.deepEqual(firstPage.items.map(({ id }) => id), [second]);
  assert.deepEqual(firstPage.pagination, {
    page: 1,
    pageSize: 1,
    total: 2,
    totalPages: 2,
  });
  const nextPage = await list("?q=alpha&page=2&pageSize=1");
  assert.deepEqual(nextPage.items.map(({ id }) => id), [first]);
  const emptyPage = await list("?q=alpha&page=3&pageSize=1");
  assert.deepEqual(emptyPage.items, []);
  assert.deepEqual(emptyPage.pagination, {
    page: 3,
    pageSize: 1,
    total: 2,
    totalPages: 2,
  });

  for (const search of ["%25", "west", "12345", first.toUpperCase()]) {
    assert.deepEqual((await list("?q=" + search)).items.map(({ id }) => id), [
      first,
    ]);
  }
  assert.deepEqual(
    (await list("?page=2&pageSize=1")).items.map(({ id }) => id),
    [first],
  );
  assert.deepEqual((await list("?q=missing")).pagination, {
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 0,
  });
  for (const query of ["page=0", "pageSize=101", "q=" + "x".repeat(129)])
    await a.call("/roles?" + query, 400, undefined, "GET");
});
