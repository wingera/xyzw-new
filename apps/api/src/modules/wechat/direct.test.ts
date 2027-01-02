import test from "node:test";
import assert from "node:assert/strict";
import * as c from "@xyzw/contracts";
import { bon, pack, unpack } from "@xyzw/protocol";
import { createStubProtocolAdapter, type GameProtocolAdapter } from "@xyzw/shared";
import { account, key } from "../../test/client.js";
import { encodeLoginPayload, decodeLoginPayload } from "./cipher.js";
import { accountBin, listGameRoles, readLoginRoleId, roleLoginToken } from "./direct.js";
import {
  TransportTimeoutError,
  type HttpTransportRequest,
} from "../../infrastructure/transport.js";
import {
  combUser,
  roles,
  type Mode,
  reply,
  gameReply,
  plainReply,
  directGameReply,
  fakeTransport,
  setup,
  scanId,
  uploadFile,
  scanFirstRole,
  startScan,
} from "../../test/wechat.js";

test("an explicit rescan renews the verified role in place without retrying an expired read", async (t) => {
  let issued = 0;
  let current = 0;
  let reads = 0;
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect(_, login) {
      current = JSON.parse(login).token === "test-renewed" ? 2 : 1;
    },
    async sendCommand(_, { command }) {
      reads++;
      if (current === 1 && reads > 1)
        return { command, ok: false, errorMessage: "游戏角色凭证已过期" };
      const role = { diamond: current, gold: 1, items: {} };
      return { command, ok: true, data: { role } };
    },
  };
  const a = await setup(
    t,
    fakeTransport({
      authUser: () =>
        gameReply({
          roleId: "r1",
          token: ++issued === 1 ? "test-original" : "test-renewed",
        }),
    }),
    adapter,
  )();
  await a.call("register", 200, account());
  const { id } = (await scanFirstRole(a)).items[0]!;
  await a.call("/roles/" + id, 200, { name: "Renamed" }, "PATCH");
  const base = "/game/roles/" + id;
  const read = (status: number) =>
    a.call(base + "/resources/refresh", status, {}, "POST");
  const first = c.ResourcesSchema.parse(await read(200));
  const error = c.ApiErrorBodySchema.shape.error.parse(await read(502));
  assert.match(error.message, /凭证已过期/);
  assert.equal(reads, 2);
  const launch = c.H5LaunchSchema.parse(await a.call(base + "/h5/launch"));
  const path = (await startScan(a)) + "/import";
  await a.call(path, 409, { ids: ["r1"] });
  assert.equal(issued, 1);
  await a.call(base + "/h5/close", 200, { leaseId: launch.leaseId });
  assert.deepEqual(await a.call(path, 200, { ids: ["r1"] }), {
    importedCount: 0,
    skippedCount: 1,
    items: [],
    outcomes: [{ candidateId: "r1", roleId: id, status: "renewed" }],
  });
  assert.equal(issued, 2);
  assert.equal(reads, 2);
  const list = c.RoleListSchema.parse(
    await a.call("/roles", 200, undefined, "GET"),
  );
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0]?.id, id);
  assert.equal(list.items[0]?.name, "Renamed");
  assert.deepEqual(list.items[0]?.lastResources, first);
  const next = c.ResourcesSchema.parse(await read(200));
  assert.equal(next.items.find((item) => item.key === "diamond")?.delta, 1);
  assert.equal(reads, 3);
});

test("an in-flight rescan cannot overwrite a newer role credential", async (t) => {
  let duringLogin: (() => Promise<void>) | undefined;
  const transport = fakeTransport();
  const a = await setup(t, async (input) => {
    if (input.url.pathname === "/login/authuser") await duringLogin?.();
    return transport(input);
  })();
  await a.call("register", 200, account());
  const { id } = (await scanFirstRole(a)).items[0]!;
  duringLogin = async () => {
    await a.call("/roles/" + id, 200, { rawToken: key() }, "PATCH");
  };
  const path = (await startScan(a)) + "/import";
  await a.call(path, 409, { ids: ["r1"] });
  const list = c.RoleListSchema.parse(
    await a.call("/roles", 200, undefined, "GET"),
  );
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0]?.gameRoleId, null);
});

test("scan saves the original role BIN for its owner, H5 and rescan recovery", async (t) => {
  let loginBin: Buffer | undefined;
  const create = setup(
    t,
    fakeTransport({
      capture(input) {
        if (
          input.url.pathname === "/login/authuser" &&
          input.body instanceof Uint8Array
        )
          loginBin = Buffer.from(input.body);
      },
    }),
  );
  const a = await create();
  const b = await create();
  const guest = await create();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const importPath = (await startScan(a)) + "/import";
  const selection = { ids: ["r1"] };
  await guest.call(importPath, 401, selection);
  await b.call(importPath, 404, selection);
  const missingCsrf = await a.app.inject({
    method: "POST",
    url: "/api/v1" + importPath,
    cookies: a.cookies,
    payload: selection,
  });
  assert.equal(missingCsrf.statusCode, 403);
  await a.call(importPath, 400, { ids: [] });
  const role = c.BatchImportRolesResponseSchema.parse(
    await a.call(importPath, 200, selection),
  ).items[0]!;
  const list = async () =>
    c.BinListSchema.parse(await a.call("/bins", 200, undefined, "GET"));
  const expected = {
    roleId: role.id,
    roleName: role.name,
    server: "1001服",
    gameRoleId: "r1",
    slot: 1,
  };
  const stored = await list();
  assert.equal(stored.items.length, 1);
  assert.deepEqual(stored.scannedRolesWithoutBin, []);
  const auto = stored.items[0]!;
  assert.equal(auto.roleId, role.id);
  const path = "/api/v1/bins/" + auto.id;
  const download = await a.app.inject({
    url: path + "/download",
    cookies: a.cookies,
  });
  assert.equal(download.statusCode, 200);
  assert.equal(download.headers["cache-control"], "no-store");
  assert.ok(loginBin && download.rawPayload.equals(loginBin));
  assert.equal(
    (await guest.app.inject({ url: path + "/download" })).statusCode,
    401,
  );
  assert.equal(
    (await b.app.inject({ url: path + "/download", cookies: b.cookies }))
      .statusCode,
    404,
  );
  const h5 = "/game/roles/" + role.id + "/h5/";
  const launch = c.H5LaunchSchema.parse(await a.call(h5 + "launch"));
  assert.equal(launch.binId, auto.id);
  const lease = { leaseId: launch.leaseId };
  const collected = await a.app.inject({
    method: "POST",
    url: "/api/v1" + h5 + "bin",
    cookies: a.cookies,
    headers: { "x-csrf-token": a.token },
    payload: lease,
  });
  assert.equal(collected.statusCode, 200);
  assert.ok(collected.rawPayload.equals(download.rawPayload));
  await a.call(h5 + "bin", 409, lease);
  await a.call(h5 + "close", 200, lease);
  assert.equal((await scanFirstRole(a)).skippedCount, 1);
  assert.deepEqual(await list(), stored);
  await a.call("/bins/" + auto.id, 200, undefined, "DELETE");
  assert.deepEqual(await list(), {
    items: [],
    scannedRolesWithoutBin: [expected],
  });
  assert.deepEqual(await b.call("/bins", 200, undefined, "GET"), {
    items: [],
    scannedRolesWithoutBin: [],
  });
  const correct = { roleId: "r1", serverId: 1_001_028 };
  await uploadFile(b, correct, role.id, 404);
  await uploadFile(a, { ...correct, serverId: 1028 }, role.id, 409);
  await uploadFile(a, { ...correct, roleId: "r2" }, role.id, 409);
  await uploadFile(a, { serverId: correct.serverId }, role.id, 409);
  assert.deepEqual(await list(), {
    items: [],
    scannedRolesWithoutBin: [expected],
  });
  const id = await uploadFile(a, correct, role.id);
  const linked = await list();
  assert.deepEqual(linked.scannedRolesWithoutBin, []);
  assert.equal(linked.items[0]?.id, id);
  assert.equal(linked.items[0]?.roleId, role.id);
  await a.call("/bins/" + id, 200, { roleId: null }, "PATCH");
  assert.deepEqual((await list()).scannedRolesWithoutBin, [expected]);
  await a.call(
    "/bins/" + id,
    200,
    { roleId: role.id, requireH5Match: true },
    "PATCH",
  );
  assert.deepEqual((await list()).scannedRolesWithoutBin, []);
  await a.call("/bins/" + id, 200, undefined, "DELETE");
  assert.deepEqual((await list()).scannedRolesWithoutBin, [expected]);
  assert.equal((await scanFirstRole(a)).skippedCount, 1);
  const restored = await list();
  assert.deepEqual(restored.scannedRolesWithoutBin, []);
  assert.equal(restored.items.length, 1);
  assert.equal(restored.items[0]?.roleId, role.id);
  assert.notEqual(restored.items[0]?.id, auto.id);
});

test("scan matches an existing owned file by role and full server before H5 launch", async (t) => {
  const create = setup(t, fakeTransport());
  const a = await create();
  const b = await create();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const identity = { serverId: 1_001_028, roleId: "r1" };
  await uploadFile(b, identity);
  await uploadFile(a, { ...identity, serverId: 1028 });
  await uploadFile(a, { ...identity, roleId: "other" });
  await uploadFile(a, { serverId: identity.serverId });
  const file = await uploadFile(a, identity);
  const imported = await scanFirstRole(a);
  const id = imported.items[0]!.id;
  const check = "/game/roles/" + id + "/h5/identity";
  await b.call(check, 404, undefined, "GET");
  await a.call(check + "?binId=invalid", 400, undefined, "GET");
  assert.deepEqual(await a.call(check, 200, undefined, "GET"), {
    state: "matched",
    gameRoleId: "r1",
    serverId: 1_001_028,
    fileRoleId: "r1",
    fileServerId: 1_001_028,
    binId: file,
  });
  const launch = c.H5LaunchSchema.parse(
    await a.call("/game/roles/" + id + "/h5/launch"),
  );
  assert.equal(launch.binId, file);
  const others = c.BinListSchema.parse(
    await b.call("/bins", 200, undefined, "GET"),
  );
  assert.equal(others.items[0]?.roleId, null);
});

test("three same-server roles keep their slots and reject a different or unidentified file", async (t) => {
  const roster = {
    "1028": { roleId: "r0", name: "Same", serverId: 1028 },
    "1001028": { roleId: "r1", name: "Same", serverId: 1028 },
    "2001028": { roleId: "r2", name: "Same", serverId: 1028 },
  };
  const ids = ["r0", "r1", "r2"];
  let index = 0;
  const a = await setup(
    t,
    fakeTransport({
      serverList: () => gameReply({ roles: roster }),
      authUser: () => gameReply({ roleId: ids[index++], token: "test-only" }),
    }),
  )();
  await a.call("register", 200, account());
  const path = scanId(
    c.ScanStartSchema.parse(await a.call("/wechat-proxy/qrconnect")),
  );
  await a.call(path + "/status", 200, undefined, "GET");
  const list = c.AuthorizedRolesSchema.parse(
    await a.call(path + "/roles", 200, undefined, "GET"),
  );
  assert.deepEqual(
    list.items.map((r) => r.slot),
    [0, 1, 2],
  );
  const imported = c.BatchImportRolesResponseSchema.parse(
    await a.call(path + "/import", 200, { ids }),
  );
  assert.equal(imported.importedCount, 3);
  const files = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  ).items;
  assert.equal(files.length, 3);
  for (const [index, role] of imported.items.entries()) {
    const file = files.find((item) => item.roleId === role.id);
    assert.ok(file);
    const identity = c.H5IdentitySchema.parse(
      await a.call(`/game/roles/${role.id}/h5/identity`, 200, undefined, "GET"),
    );
    assert.equal(identity.state, "matched");
    assert.equal(identity.fileRoleId, ids[index]);
    assert.equal(identity.fileServerId, index * 1_000_000 + 1028);
    assert.equal(identity.binId, file.id);
  }
  const roleId = imported.items[1]!.id;
  const other = files.find((item) => item.roleId === imported.items[0]?.id)!;
  await a.call("/bins/" + other.id, 409, { roleId }, "PATCH");
  await a.call("/bins/" + other.id, 200, { roleId: null }, "PATCH");
  await a.call("/bins/" + other.id, 409, { roleId }, "PATCH");
  const base = "/game/roles/" + roleId + "/h5/";
  for (const [metadata, state] of [
    [{ serverId: 1028, roleId: "r1" }, "mismatch"],
    [{ serverId: 2_001_028, info: { uid: combUser.uid } }, "mismatch"],
    [{ serverId: 1_001_028, roleId: "r0" }, "mismatch"],
    [{ serverId: 1_001_028 }, "unverified"],
    [{ serverId: 1_001_028, info: { uid: combUser.uid } }, "matched"],
  ] as const) {
    const binId = await uploadFile(a, metadata);
    await a.call("/bins/" + binId, 200, { roleId }, "PATCH");
    const result = c.H5IdentitySchema.parse(
      await a.call(base + "identity?binId=" + binId, 200, undefined, "GET"),
    );
    assert.equal(result.state, state);
    assert.equal(result.gameRoleId, "r1");
    assert.equal(result.serverId, 1_001_028);
    await a.call(base + "launch", state === "matched" ? 200 : 409, { binId });
  }
});

test("H5 checks an unlinked file without binding it and rechecks before linking", async (t) => {
  const create = setup(t, fakeTransport());
  const a = await create();
  const b = await create();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const roleId = (await scanFirstRole(a)).items[0]!.id;
  const original = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  ).items[0]!;
  await a.call("/bins/" + original.id, 200, undefined, "DELETE");
  const base = "/game/roles/" + roleId + "/h5/";
  const check = base + "identity?candidateId=";
  const link = { roleId, requireH5Match: true };
  const metadata = { roleId: "r1", serverId: 1_001_028 };
  const otherFile = await uploadFile(b, metadata);
  const wrong = await uploadFile(a, { ...metadata, serverId: 1028 });
  const unknown = await uploadFile(a, { serverId: metadata.serverId });
  const correct = await uploadFile(a, metadata);
  await a.call(check + otherFile, 404, undefined, "GET");
  await a.call(check + correct + "&binId=" + wrong, 400, undefined, "GET");
  await a.call(base + "identity?binId=" + correct, 404, undefined, "GET");
  for (const [id, expected] of [
    [wrong, "mismatch"],
    [unknown, "unverified"],
    [correct, "matched"],
  ] as const) {
    const result = c.H5IdentitySchema.parse(
      await a.call(check + id, 200, undefined, "GET"),
    );
    assert.equal(result.state, expected);
    if (id !== correct) await a.call("/bins/" + id, 409, link, "PATCH");
  }
  const files = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  );
  assert.ok(files.items.every((f) => f.roleId === null));
  await a.call(base + "launch", 404, { binId: correct });
  await a.call("/bins/" + correct, 400, { ...link, roleId: null }, "PATCH");
  await a.call("/bins/" + correct, 200, link, "PATCH");
  await a.call(check + correct, 404, undefined, "GET");
  await a.call("/bins/" + correct, 200, link, "PATCH");
  const launch = c.H5LaunchSchema.parse(await a.call(base + "launch"));
  assert.equal(launch.binId, correct);
});

test("a login response for another role cancels the scan import", async (t) => {
  const a = await setup(
    t,
    fakeTransport({
      authUser: () => gameReply({ roleId: "r2", token: "test-only" }),
    }),
  )();
  await a.call("register", 200, account());
  const path = scanId(
    c.ScanStartSchema.parse(await a.call("/wechat-proxy/qrconnect")),
  );
  await a.call(path + "/status", 200, undefined, "GET");
  await a.call(path + "/import", 502, { ids: ["r1"] });
  assert.deepEqual(await a.call("/roles", 200, undefined, "GET"), {
    items: [],
  });
});

test("an ambiguous login requires independent confirmation of the selected slot", async (t) => {
  const roster = {
    1028: { roleId: 11, name: "Same", serverId: 1028 },
    1001028: { roleId: "00012", name: "Same", serverId: 1028, roleIndex: 0 },
  };
  let loginId = 99;
  let profile: unknown = { role_info: { role_id: "00012" } };
  const connections: string[] = [];
  const closed: string[] = [];
  const queries: string[] = [];
  const seen: number[] = [];
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect(id, login) {
      connections.push(id);
      seen.push(JSON.parse(login).roleId);
    },
    async sendCommand(_id, { command }) {
      queries.push(command);
      if (!profile) throw new Error("fixture timeout");
      return { ok: true, command, data: profile };
    },
    async disconnect(id) {
      closed.push(id);
    },
  };
  const a = await setup(
    t,
    fakeTransport({
      serverList: () => gameReply({ roles: roster }),
      authUser: () => gameReply({ roleId: loginId, token: "test-only" }),
    }),
    adapter,
  )();
  await a.call("register", 200, account());
  const scan = async () => {
    const path = scanId(
      c.ScanStartSchema.parse(await a.call("/wechat-proxy/qrconnect")),
    );
    await a.call(path + "/status", 200, undefined, "GET");
    return path + "/import";
  };
  const path = await scan();
  const body = { ids: ["12"] };
  loginId = 11;
  await a.call(path, 502, body);
  assert.equal(connections.length, 0);
  loginId = 99;
  assert.throws(
    () => readLoginRoleId({ roleId: 12, role_info: { role_id: 11 } }),
    /冲突/,
  );
  for (profile of [{ role: { roleId: 11 } }, null]) {
    await a.call(path, 502, body);
    assert.deepEqual(await a.call("/roles", 200, undefined, "GET"), {
      items: [],
    });
  }
  profile = {
    role_info: { role_id: "00012" },
    headImg: "https://cdn.example.com/12.png",
  };
  const result = c.BatchImportRolesResponseSchema.parse(
    await a.call(path, 200, body),
  );
  assert.equal(result.importedCount, 1);
  const id = result.items[0]!.id;
  assert.equal(result.items[0]?.gameRoleId, "12");
  assert.equal(result.items[0]?.avatarUrl, "https://cdn.example.com/12.png");
  const detail = c.RoleSummarySchema.parse(
    await a.call(`/roles/${id}`, 200, undefined, "GET"),
  );
  assert.equal(detail.gameRoleId, "12");
  assert.equal(detail.avatarUrl, result.items[0]?.avatarUrl);
  const identity = c.H5IdentitySchema.parse(
    await a.call(`/game/roles/${id}/h5/identity`, 200, undefined, "GET"),
  );
  assert.equal(identity.gameRoleId, "12");
  assert.equal(identity.serverId, 1_001_028);
  assert.equal(identity.state, "matched");
  assert.equal(identity.fileRoleId, "12");
  await a.call("/bins/" + identity.binId, 200, undefined, "DELETE");
  loginId = 0;
  const fileId = await uploadFile(a, { roleId: "0012", serverId: 1_001_028 });
  const repeat = c.BatchImportRolesResponseSchema.parse(
    await a.call(await scan(), 200, body),
  );
  assert.equal(repeat.skippedCount, 1);
  const files = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  );
  assert.equal(files.items.find((f) => f.id === fileId)?.roleId, id);
  assert.deepEqual(seen, [99, 99, 99, 0]);
  assert.deepEqual(queries, Array(4).fill("role_getroleinfo"));
  assert.deepEqual(connections, closed);
  assert.equal(new Set(connections).size, 4);
});

test("array slots keep duplicate names distinct and carry power through the scan API", async (t) => {
  const entries = [
    { serverId: 1028, roleId: 11, name: "Base", roleIndex: 0, power: 0 },
    {
      serverId: 1028,
      roleId: "012",
      name: "Same",
      index: "1",
      power: "85600000",
    },
    {
      serverId: 1028,
      roleId: 13,
      name: "Same",
      role: { index: 2 },
      power: 128000000n,
    },
  ];
  const captured: number[] = [];
  const replies = [
    { roleId: 0, role: { roleId: 13 } },
    { roleid: 12 },
    { role_id: "0011" },
  ];
  const a = await setup(
    t,
    fakeTransport({
      serverList: () => gameReply({ roles: entries }),
      capture: (input) => {
        if (input.url.pathname !== "/login/authuser") return;
        assert.ok(input.body instanceof Uint8Array);
        const data = bon.decode(unpack(input.body, 1024 * 1024)) as {
          serverId: number;
        };
        captured.push(data.serverId);
      },
      authUser: () => gameReply({ ...replies.shift(), token: "test-only" }),
    }),
  )();
  await a.call("register", 200, account());
  const path = scanId(
    c.ScanStartSchema.parse(await a.call("/wechat-proxy/qrconnect")),
  );
  await a.call(path + "/status", 200, undefined, "GET");
  const { items } = c.AuthorizedRolesSchema.parse(
    await a.call(path + "/roles", 200, undefined, "GET"),
  );
  assert.deepEqual(
    items.map(({ id, slot, server, power }) => [id, slot, server, power]),
    [
      ["13", 2, "1001服", 128000000],
      ["12", 1, "1001服", 85600000],
      ["11", 0, "1001服", 0],
    ],
  );
  const imported = c.BatchImportRolesResponseSchema.parse(
    await a.call(path + "/import", 200, {
      ids: items.map((r) => r.id),
      template: "{server}",
    }),
  );
  assert.equal(imported.importedCount, 3);
  assert.equal(new Set(imported.items.map((r) => r.name)).size, 3);
  assert.deepEqual(
    imported.items.map((r) => r.power),
    [128000000, 85600000, 0],
  );
  assert.deepEqual(captured, [2_001_028, 1_001_028, 1028]);
});

test("invalid optional power does not discard a role or become zero", async () => {
  const values = [null, "", -1, "n/a", true, 9007199254740993n];
  const result = await listGameRoles(
    fakeTransport({
      serverList: () =>
        gameReply({
          roles: values.map((power, index) => ({
            serverId: 1028 + index,
            roleId: index + 1,
            power,
          })),
        }),
    }),
    combUser,
  );
  assert.equal(result.length, values.length);
  assert.ok(result.every((role) => role.power === undefined));
});

test("missing or inconsistent role IDs abort a batch after an earlier successful selection", async (t) => {
  for (const second of [
    {},
    { roleId: "r2", role_id: "r1" },
    { roleId: "r1" },
  ]) {
    const replies = [{ roleId: "r1" }, second];
    const a = await setup(
      t,
      fakeTransport({
        authUser: () => gameReply({ ...replies.shift(), token: "test-only" }),
      }),
    )();
    await a.call("register", 200, account());
    const path = scanId(
      c.ScanStartSchema.parse(await a.call("/wechat-proxy/qrconnect")),
    );
    await a.call(path + "/status", 200, undefined, "GET");
    await a.call(path + "/import", 502, { ids: ["r1", "r2"] });
    assert.deepEqual(await a.call("/roles", 200, undefined, "GET"), {
      items: [],
    });
    assert.deepEqual(await a.call("/bins", 200, undefined, "GET"), {
      items: [],
      scannedRolesWithoutBin: [],
    });
  }
});

test("a repeat scan links an unambiguous account file without changing the existing role", async (t) => {
  const a = await setup(t, fakeTransport())();
  await a.call("register", 200, account());
  const first = await scanFirstRole(a);
  const id = first.items[0]!.id;
  const automatic = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  ).items[0]!;
  await a.call("/bins/" + automatic.id, 200, undefined, "DELETE");
  await a.call("/roles/" + id, 200, { name: "Renamed" }, "PATCH");
  const serverId = 1_001_028;
  const matching = { serverId, info: { uid: combUser.uid } };
  const file = await uploadFile(a, matching);
  const duplicate = await uploadFile(a, matching);
  await uploadFile(a, { serverId, info: { uid: 999 } });
  const list = async () =>
    c.BinListSchema.parse(await a.call("/bins", 200, undefined, "GET")).items;
  assert.equal((await scanFirstRole(a)).skippedCount, 1);
  const linked = (await list()).filter((f) => f.roleId === id);
  assert.equal(linked.length, 1);
  assert.notEqual(linked[0]?.id, file);
  assert.notEqual(linked[0]?.id, duplicate);
  assert.equal(linked[0]?.roleName, "Renamed");
  await a.call("/bins/" + linked[0]!.id, 200, undefined, "DELETE");
  await a.call("/bins/" + duplicate, 200, undefined, "DELETE");
  assert.equal((await scanFirstRole(a)).importedCount, 0);
  assert.equal((await list()).find((f) => f.id === file)?.roleId, id);
  assert.deepEqual(
    c.BinListSchema.parse(await a.call("/bins", 200, undefined, "GET"))
      .scannedRolesWithoutBin,
    [],
  );
  await uploadFile(a, matching);
  await scanFirstRole(a);
  assert.deepEqual(
    (await list()).filter((f) => f.roleId).map((f) => f.id),
    [file],
  );
});

test("direct WeChat scan supports unwrapped HTTP messages for list and import", async (t) => {
  const captured: HttpTransportRequest[] = [];
  const a = await setup(
    t,
    fakeTransport({
      capture: (i) =>
        captured.push({
          ...i,
          body: i.body instanceof Uint8Array ? Buffer.from(i.body) : i.body,
        }),
      serverList: () => plainReply({ roles }, 3),
      authUser: () => plainReply({ roleId: "r1", token: "ws-token" }, 1),
    }),
  )();
  await a.call("register", 200, account());
  assert.deepEqual(
    c.WechatAvailabilitySchema.parse(
      await a.call("/wechat-proxy/availability", 200, undefined, "GET"),
    ),
    {
      configured: true,
      mode: "direct",
      supportsBinImport: true,
      supportsRescanRenewal: true,
    },
  );
  const started = c.ScanStartSchema.parse(
    await a.call("/wechat-proxy/qrconnect"),
  );
  assert.equal(
    started.qrUrl,
    "https://open.weixin.qq.com/connect/qrcode/ABCDEFGH12345678",
  );
  assert.ok(Date.parse(started.expiresAt) > Date.now());
  assert.equal(
    c.ScanStatusSchema.parse(
      await a.call(scanId(started) + "/status", 200, undefined, "GET"),
    ).status,
    "approved",
  );
  const list = c.AuthorizedRolesSchema.parse(
    await a.call(scanId(started) + "/roles", 200, undefined, "GET"),
  );
  assert.deepEqual(
    list.items.toSorted((a, b) => a.id.localeCompare(b.id)),
    [
      {
        id: "r1",
        name: "Role One",
        server: "1001服",
        serverId: 1_001_028,
        slot: 1,
        power: 1200,
      },
      { id: "r2", name: "Role Two", server: "2001服", serverId: 2028, power: 900 },
    ],
  );
  const imported = c.BatchImportRolesResponseSchema.parse(
    await a.call(scanId(started) + "/import", 200, {
      ids: ["r1"],
      template: "{server}-{name}",
    }),
  );
  assert.equal(imported.importedCount, 1);
  assert.equal(imported.items[0]?.name, "1001服-Role One");
  assert.equal(imported.items[0]?.server, "1001服");
  assert.equal(imported.items[0]?.serverId, 1_001_028);
  assert.deepEqual(imported.outcomes, [
    { candidateId: "r1", roleId: imported.items[0]?.id, status: "imported" },
  ]);
  const rows = c.RoleListSchema.parse(
    await a.call("/roles", 200, undefined, "GET"),
  );
  assert.equal(rows.items.length, 1);

  // The authuser call reuses the scanned account BIN with the role's serverId.
  const auth = captured.find(
    (input) => input.url.pathname === "/login/authuser",
  );
  assert.ok(auth?.body instanceof Uint8Array);
  const payload = bon.decode(unpack(auth.body, 1024 * 1024)) as {
    serverId: number;
    platform: string;
  };
  assert.equal(payload.platform, "hortor");
  assert.equal(payload.serverId, 1_001_028);

  await a.call(scanId(started) + "/status", 404, undefined, "GET");
});

test("direct WeChat scan supports HTTP responses with role fields at the top level", async (t) => {
  const a = await setup(
    t,
    fakeTransport({
      serverList: () => directGameReply({ code: 0, roles }),
      authUser: () =>
        directGameReply({ code: 0, roleId: "r1", token: "ws-token" }),
    }),
  )();
  await a.call("register", 200, account());
  const started = c.ScanStartSchema.parse(
    await a.call("/wechat-proxy/qrconnect"),
  );
  const status = c.ScanStatusSchema.parse(
    await a.call(scanId(started) + "/status", 200, undefined, "GET"),
  );
  assert.equal(status.status, "approved");
  const imported = c.BatchImportRolesResponseSchema.parse(
    await a.call(scanId(started) + "/import", 200, { ids: ["r1"] }),
  );
  assert.equal(imported.importedCount, 1);
});

test("legacy server list retains created roles with no nickname and skips empty slots", async () => {
  // Fixed output from the old BON encoder for synthetic server-list data.
  // Do not encode the fixture with the decoder's own package.
  const bytes = Buffer.from(
    "08020504636f646501000000000504626f6479076408030505726f6c6573080205023331" +
      "08020506726f6c654964010000000005087365727665724964011f000000050731303030" +
      "303330080263020140e201006303011e000000050a7365727665724c6973740900050c" +
      "64656c65746564526f6c65730800",
    "hex",
  );
  const result = await listGameRoles(async () => reply(bytes), combUser);
  assert.deepEqual(result, [
    { id: "123456", name: "角色_123456", server: "3服", serverId: 1_000_030 },
  ]);
});

test("array roles require a server and preserve large BON identifiers", async () => {
  const roleId = 9007199254740993n;
  const transport = fakeTransport({
    serverList: () =>
      gameReply({
        roles: [
          { roleId, name: "One", serverId: "2028" },
          { roleId: 0, name: "Empty", serverId: 2029 },
          { roleId: 1, name: "Missing" },
        ],
      }),
    authUser: () => gameReply({ roleId, token: "ws-token" }),
  });
  assert.deepEqual(await listGameRoles(transport, combUser), [
    { id: String(roleId), name: "One", server: "2001服", serverId: 2028 },
  ]);
  const data = JSON.parse(
    await roleLoginToken(transport, accountBin(combUser, 2028), 2028),
  );
  assert.equal(data.roleId, String(roleId));
  assert.equal("body" in data || "code" in data, false);
});

test("login metadata alone cannot be imported as a game credential", async () => {
  for (const authUser of [
    () => directGameReply({ code: 0, seq: 1 }),
    () => gameReply({ roleId: "r1", roleToken: "  " }),
  ]) {
    await assert.rejects(
      roleLoginToken(
        fakeTransport({ authUser }),
        accountBin(combUser, 1028),
        1028,
      ),
      { statusCode: 502, code: "PROTOCOL_ERROR" },
    );
  }
});

test("game errors and invalid bodies cannot approve a scan or save a role", async (t) => {
  let list = gameReply({ roles }, 403);
  const a = await setup(
    t,
    fakeTransport({
      serverList: () => list,
      authUser: () => gameReply({ roleId: "r1" }, 401),
    }),
  )();
  await a.call("register", 200, account());
  const start = async () =>
    scanId(c.ScanStartSchema.parse(await a.call("/wechat-proxy/qrconnect")));
  for (const [bad, reason] of [
    [list, "游戏服拒绝了本次请求，请重新扫码。"],
    [
      reply(Buffer.from(bon.encode({ code: -10001, error: "private" }))),
      "游戏服拒绝了本次请求，请重新扫码。",
    ],
    [
      reply(pack(bon.encode({ body: new Uint8Array([8]) }), false)),
      "无法解析游戏服响应，请稍后重试。",
    ],
  ] as const) {
    list = bad;
    const id = await start();
    const failure = await a.call(id + "/status", 502, undefined, "GET");
    assert.deepEqual(failure, {
      code: "PROTOCOL_ERROR",
      message: "读取角色列表失败。" + reason,
    });
    await a.call(id + "/roles", 409, undefined, "GET");
  }
  list = gameReply({ roles });
  const id = await start();
  await a.call(id + "/status", 200, undefined, "GET");
  await a.call(id + "/import", 502, { ids: ["r1"] });
  const saved = c.RoleListSchema.parse(
    await a.call("/roles", 200, undefined, "GET"),
  );
  assert.equal(saved.items.length, 0);
});

test("direct scan is session-bound, expires and reports upstream failures", async (t) => {
  let mode: Mode = "timeout";
  let login = true;
  const boot = setup(
    t,
    fakeTransport({ mode: () => mode, login: () => login }),
  );
  const a = await boot();
  await a.call("register", 200, account());
  const first = c.ScanStartSchema.parse(
    await a.call("/wechat-proxy/qrconnect"),
  );
  assert.equal(
    c.ScanStatusSchema.parse(
      await a.call(scanId(first) + "/status", 200, undefined, "GET"),
    ).status,
    "pending",
  );
  const b = await boot();
  const other = account();
  await b.call("register", 200, {
    ...other,
    username: "Other",
    email: "other@example.org",
  });
  await b.call(scanId(first) + "/status", 404, undefined, "GET");

  mode = "expired";
  assert.equal(
    c.ScanStatusSchema.parse(
      await a.call(scanId(first) + "/status", 200, undefined, "GET"),
    ).status,
    "expired",
  );
  await a.call(scanId(first) + "/roles", 404, undefined, "GET");

  const second = c.ScanStartSchema.parse(
    await a.call("/wechat-proxy/qrconnect"),
  );
  mode = "approved";
  login = false;
  const failed = await a.call(
    scanId(second) + "/status",
    502,
    undefined,
    "GET",
  );
  assert.deepEqual(failed, {
    code: "PROTOCOL_ERROR",
    message: "游戏账号服务拒绝了本次微信授权（错误码 1），请重新扫码。",
  });
  assert.deepEqual(
    await a.call(scanId(second) + "/status", 502, undefined, "GET"),
    failed,
  );
});

test("account exchange reports safe failures once and a new scan can recover", async (t) => {
  const failures = [
    [new TransportTimeoutError(), /15 秒/],
    [new Error("private network information"), /无法连接/],
    [reply("private", "text/html", 503), /HTTP 503/],
    [reply("private"), /格式异常/],
    [reply('{"meta":{"errCode":"-123","message":"private"}}'), /错误码 -123/],
    [reply('{"meta":{"errCode":0},"data":{"combUser":{}}}'), /资料不完整/],
  ] as const;
  for (const [failure, reason] of failures) {
    let exchanges = 0;
    let lists = 0;
    const fallback = fakeTransport();
    const a = await setup(t, async (input) => {
      if (input.url.pathname === "/login/serverlist") lists++;
      if (input.url.hostname !== "comb-platform.hortorgames.com")
        return fallback(input);
      assert.equal(input.timeoutMs, 15000);
      exchanges++;
      if (exchanges === 1) {
        if (failure instanceof Error) throw failure;
        return failure;
      }
      return reply(
        "\uFEFF" +
          JSON.stringify({ meta: { errCode: "0" }, data: { combUser } }),
        "application/json",
      );
    })();
    await a.call("register", 200, account());
    const start = async () =>
      scanId(c.ScanStartSchema.parse(await a.call("/wechat-proxy/qrconnect")));
    const first = await start();
    const error = c.ApiErrorBodySchema.shape.error.parse(
      await a.call(first + "/status", 502, undefined, "GET"),
    );
    assert.match(error.message, reason);
    assert.doesNotMatch(error.message, /private/);
    assert.deepEqual(
      await a.call(first + "/status", 502, undefined, "GET"),
      error,
    );
    await a.call(first + "/roles", 409, undefined, "GET");
    assert.equal(exchanges, 1);
    assert.equal(lists, 0);
    const second = await start();
    await a.call(first + "/status", 404, undefined, "GET");
    assert.deepEqual(await a.call(second + "/status", 200, undefined, "GET"), {
      status: "approved",
    });
    assert.equal(exchanges, 2);
    assert.equal(lists, 1);
  }
});

test("only real QR waits stay pending after a polling failure", async (t) => {
  const transport = fakeTransport();
  const failures = [
    () => {
      throw new Error("upstream connection detail");
    },
    () => reply("upstream HTTP detail", "text/html", 503),
    () => reply("<script>window.wx_errcode=405;</script>"),
    () => reply("unexpected response"),
  ];
  const a = await setup(t, (input) => {
    const failure =
      input.url.pathname === "/connect/l/qrconnect" && failures.shift();
    return failure ? Promise.resolve().then(failure) : transport(input);
  })();
  await a.call("register", 200, account());
  const started = c.ScanStartSchema.parse(
    await a.call("/wechat-proxy/qrconnect"),
  );
  const status = scanId(started) + "/status";
  for (let i = 0; i < 4; i++) {
    const error = c.ApiErrorBodySchema.shape.error.parse(
      await a.call(status, 502, undefined, "GET"),
    );
    assert.equal(error.code, "PROTOCOL_ERROR");
    assert.equal(error.message, "无法获取有效的授权数据");
  }
  assert.deepEqual(await a.call(status, 200, undefined, "GET"), {
    status: "approved",
  });
});

test("direct scan rejects an unparsable QR page and disambiguates an unrelated name collision", async (t) => {
  const broken = await setup(
    t,
    fakeTransport({ qr: () => "<html>no qr</html>" }),
  )();
  await broken.call("register", 200, account());
  await broken.call("/wechat-proxy/qrconnect", 502);

  const a = await setup(t, fakeTransport())();
  await a.call("register", 200, account());
  await a.call("/roles", 200, {
    name: "1001服-Role One",
    server: "1001服",
    rawToken: key(),
  });
  const started = c.ScanStartSchema.parse(
    await a.call("/wechat-proxy/qrconnect"),
  );
  await a.call(scanId(started) + "/status", 200, undefined, "GET");
  const imported = c.BatchImportRolesResponseSchema.parse(
    await a.call(scanId(started) + "/import", 200, {
      ids: ["r1"],
      template: "{server}-{name}",
    }),
  );
  assert.equal(imported.importedCount, 1);
  assert.equal(imported.skippedCount, 0);
  assert.equal(imported.items[0]?.name, "1001服-Role One · r1");
  assert.equal((await scanFirstRole(a)).skippedCount, 1);
});

test("Hortor login payload cipher round trips", () => {
  const text = JSON.stringify({
    gameId: "xyzwapp",
    code: "SECURECODE123456",
    nested: { zh: "中文", ok: true },
  });
  const encoded = encodeLoginPayload(text);
  assert.match(encoded, /^[A-Za-z0-9+/=]+$/);
  assert.equal(decodeLoginPayload(encoded), text);
});
