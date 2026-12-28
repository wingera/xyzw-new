import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as c from "@xyzw/contracts";
import { bon, pack, unpack } from "@xyzw/protocol";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { fixture, account, env, key } from "../../test/client.js";
import { encodeLoginPayload, decodeLoginPayload } from "./cipher.js";
import {
  accountBin,
  listGameRoles,
  readLoginRoleId,
  roleLoginToken,
} from "./direct.js";
import {
  WechatTimeoutError,
  type WechatTransport,
  type WechatTransportRequest,
} from "./transport.js";

const combUser = { uid: 10001, nickname: "Tester", token: "raw-login" };
const roles = {
  "1001028": { roleId: "r1", name: "Role One", serverId: 1028, power: 1200 },
  "2028": { roleId: "r2", name: "Role Two", serverId: 2028, power: 900 },
};
const qrHtml =
  '<html><body><img class="auth_qrcode" src="https://open.weixin.qq.com/connect/qrcode/ABCDEFGH12345678" /></body></html>';
const approvedJs =
  "<script>window.wx_errcode=405;window.wx_redirecturl='https://open.weixin.qq.com/connect/confirm?uuid=x&code=SECURECODE123456&state=weixin';window.wx_nickname='Tester';</script>";
const expiredJs = "<script>window.wx_errcode=408;</script>";

type Mode = "approved" | "expired" | "pending" | "timeout";

function reply(body: string | Buffer, contentType = "text/html", status = 200) {
  return {
    status,
    headers: { "content-type": contentType },
    body: Buffer.from(body),
  };
}

function gameReply(data: unknown, code = 0) {
  const body = bon.encode(data);
  return reply(
    pack(bon.encode({ code, body }), true),
    "application/octet-stream",
  );
}

function plainReply(data: unknown, seq: number) {
  return reply(
    Buffer.from(bon.encode({ seq, resp: seq, body: bon.encode(data) })),
    "application/octet-stream",
  );
}

function directGameReply(data: Record<string, unknown>) {
  return reply(Buffer.from(bon.encode(data)), "application/octet-stream");
}

function fakeTransport(
  options: {
    mode?: () => Mode;
    login?: () => boolean;
    serverList?: () => ReturnType<typeof reply>;
    authUser?: () => ReturnType<typeof reply>;
    qr?: () => string;
    capture?: (input: WechatTransportRequest) => void;
  } = {},
): WechatTransport {
  return async (input) => {
    const url = input.url;
    options.capture?.(input);
    if (
      url.hostname === "open.weixin.qq.com" &&
      url.pathname === "/connect/app/qrconnect"
    )
      return reply(options.qr?.() ?? qrHtml);
    if (url.pathname === "/connect/l/qrconnect") {
      const mode = options.mode?.() ?? "approved";
      if (mode === "timeout") throw new WechatTimeoutError();
      if (mode === "expired") return reply(expiredJs);
      if (mode === "pending")
        return reply("<script>window.wx_errcode=404;</script>");
      return reply(approvedJs);
    }
    if (url.hostname === "comb-platform.hortorgames.com") {
      if (options.login?.() === false)
        return reply(
          JSON.stringify({ meta: { errCode: 1 }, data: {} }),
          "application/json",
        );
      return reply(
        JSON.stringify({ meta: { errCode: 0 }, data: { combUser } }),
        "application/json",
      );
    }
    if (url.pathname === "/login/serverlist")
      return options.serverList?.() ?? gameReply({ roles });
    if (url.pathname === "/login/authuser")
      return (
        options.authUser?.() ?? gameReply({ roleId: "r1", token: "ws-token" })
      );
    throw new Error("unexpected request " + url.href);
  };
}

function setup(
  t: TestContext,
  transport: WechatTransport,
  adapter?: GameProtocolAdapter,
) {
  return fixture(t, undefined, {
    env: { ...env(), WECHAT_DIRECT_SCAN: "true" },
    wechatTransport: transport,
    adapter,
  });
}

function scanId(started: { scanId: string }) {
  return "/wechat-proxy/" + started.scanId;
}

type Client = Awaited<ReturnType<ReturnType<typeof setup>>>;

async function uploadFile(
  client: Client,
  metadata: Record<string, unknown>,
  roleId?: string,
  expectedStatus = 200,
) {
  const result = await client.app.inject({
    method: "POST",
    url: "/api/v1/bins/upload",
    cookies: client.cookies,
    headers: {
      "content-type": "multipart/form-data; boundary=scan",
      "x-csrf-token": client.token,
    },
    payload: Buffer.concat([
      Buffer.from(
        '--scan\r\nContent-Disposition: form-data; name="file"; filename="test.bin"\r\n\r\n',
      ),
      pack(bon.encode({ platform: "hortor", ...metadata }), true),
      ...(roleId
        ? [
            Buffer.from(
              `\r\n--scan\r\nContent-Disposition: form-data; name="roleId"\r\n\r\n${roleId}`,
            ),
          ]
        : []),
      Buffer.from("\r\n--scan--\r\n"),
    ]),
  });
  assert.equal(result.statusCode, expectedStatus);
  if (expectedStatus !== 200) {
    c.ApiErrorBodySchema.parse(result.json());
    return;
  }
  return c.BinFileSummarySchema.parse(result.json().data).id;
}

async function scanFirstRole(client: Client) {
  const path = await startScan(client);
  return c.BatchImportRolesResponseSchema.parse(
    await client.call(path + "/import", 200, { ids: ["r1"] }),
  );
}

async function startScan(client: Client) {
  const started = c.ScanStartSchema.parse(
    await client.call("/wechat-proxy/qrconnect"),
  );
  const path = scanId(started);
  await client.call(path + "/status", 200, undefined, "GET");
  return path;
}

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
    async sendCommand(id, { command }) {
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
  const captured: WechatTransportRequest[] = [];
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
    [new WechatTimeoutError(), /15 秒/],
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

test("standalone single BIN preview lists account roles without QR scan, preserves original and expires after use", async (t) => {
  const clients = setup(t, fakeTransport()),
    a = await clients(),
    b = await clients();
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  const path = "/roles/import-bin";
  const bytes = accountBin(combUser, 1_001_028);
  async function preview(data: Buffer, status: number) {
    const response = await a.app.inject({
      url: "/api/v1" + path + "/preview",
      method: "POST",
      cookies: a.cookies,
      headers: {
        "x-csrf-token": a.token,
        "content-type": "multipart/form-data; boundary=owner",
      },
      payload: Buffer.concat([
        Buffer.from(
          '--owner\r\nContent-Disposition: form-data; name="file"; filename="role.bin"\r\n\r\n',
        ),
        data,
        Buffer.from("\r\n--owner--\r\n"),
      ]),
    });
    assert.equal(response.statusCode, status);
    return response.json().data as unknown;
  }
  await preview(Buffer.from("bad"), 400);
  const result = c.BinImportPreviewSchema.parse(await preview(bytes, 200));
  assert.deepEqual(
    result.items.map((r) => r.id),
    ["r1", "r2"],
  );
  assert.equal(result.matchedRoleId, "r1");
  assert.equal(result.items[0]?.serverId, 1_001_028);
  const request = { uploadToken: result.uploadToken, ids: ["r1"] };
  await b.call(path, 409, request);
  await a.call(path, 409, { ...request, ids: ["unknown"] });
  const imported = c.BatchImportRolesResponseSchema.parse(
    await a.call(path, 200, request),
  );
  await a.call(path, 409, request);
  const files = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  ).items;
  assert.equal(files.length, 1);
  const file = files[0]!;
  assert.equal(file.roleId, imported.items[0]?.id);
  assert.equal(file.source, "manual_upload");
  assert.equal(file.identityStatus, "matched");
  assert.equal(file.slot, 1);
  assert.equal(file.fileServerId, 1_001_028);
  const downloaded = await a.app.inject({
    url: "/api/v1/bins/" + file.id + "/download",
    cookies: a.cookies,
  });
  assert.ok(downloaded.rawPayload.equals(bytes));
});

test("direct server switch requires same account evidence and preserves the source role", async (t) => {
  let selected = "r1";
  const a = await setup(
    t,
    fakeTransport({
      authUser: () => gameReply({ roleId: selected, token: "test-only" }),
    }),
  )();
  await a.call("register", 200, account());
  const first = (await scanFirstRole(a)).items[0]!;
  const path = "/game/roles/" + first.id;
  await a.call(path + "/switch", 409, { id: "r2" });
  await startScan(a);
  const roster = c.AuthorizedRolesSchema.parse(
    await a.call(path + "/servers", 200, undefined, "GET"),
  );
  assert.equal(roster.items.length, 2);
  assert.deepEqual(roster.items.map(({ id, serverId }) => [id, serverId]), [
    ["r2", 2028],
    ["r1", 1_001_028],
  ]);
  await a.call(path + "/switch", 409, { id: "r2", serverId: 1_002_028 });
  selected = "r2";
  const second = c.RoleSummarySchema.parse(
    await a.call(path + "/switch", 200, { id: selected, serverId: 2028 }),
  );
  assert.equal(second.gameRoleId, "r2");
  assert.equal(second.serverId, 2028);
  const back = c.RoleSummarySchema.parse(
    await a.call("/game/roles/" + second.id + "/switch", 200, { id: "r1" }),
  );
  assert.equal(back.id, first.id);
  const stored = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  );
  assert.ok(
    stored.items.every(
      (file) =>
        file.identityStatus === "matched" &&
        file.source === "wechat_direct_scan",
    ),
  );
});

test("resource refresh rejects a conflicting full server before saving the profile or sample", async (t) => {
  let serverId = 1_001_028;
  let diamond = 100;
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async sendCommand(_id, { command }) {
      return {
        command,
        ok: true,
        data: {
          role: {
            roleId: "r1",
            serverId,
            diamond,
            gold: 1,
            power: diamond,
            items: {},
          },
        },
      };
    },
  };
  const a = await setup(t, fakeTransport(), adapter)();
  await a.call("register", 200, account());
  const { id } = (await scanFirstRole(a)).items[0]!;
  const refresh = `/game/roles/${id}/resources/refresh`;
  await a.call(refresh, 200, {}, "POST");
  const detail = () => a.call(`/roles/${id}`, 200, undefined, "GET");
  const before = await detail();

  serverId = 2_001_028;
  diamond = 25;
  await a.call(refresh, 502, {}, "POST");
  assert.deepEqual(await detail(), before);
});

test("direct aliases fill missing names and power without overriding zero or hiding malformed values", async (t) => {
  const a = await setup(
    t,
    fakeTransport({
      serverList: () =>
        gameReply({
          roles: [
            {
              roleId: "a",
              serverId: 100,
              roleName: " Alternate ",
              combat: "410",
            },
            {
              roleId: "b",
              serverId: 101,
              name: "Main",
              roleName: "Other",
              power: 0,
              combat: 891,
            },
            {
              roleId: "c",
              serverId: 102,
              roleName: "x".repeat(65),
              power: -1,
              combat: 999,
            },
            {
              roleId: "d",
              serverId: 103,
              name: "  ",
              roleName: "D",
              combat: "123a",
            },
            { roleId: "e", serverId: 104, name: "E", power: null, combat: 9n },
          ],
        }),
    }),
  )();
  await a.call("register", 200, account());
  const path = await startScan(a);
  const { items } = c.AuthorizedRolesSchema.parse(
    await a.call(path + "/roles", 200, undefined, "GET"),
  );
  assert.deepEqual(
    items.map((r) => [r.name, r.power]),
    [
      ["Alternate", 410],
      ["E", 9],
      ["Main", 0],
      ["角色_c", undefined],
      ["D", undefined],
    ],
  );
});

test("a changed platform authorization replaces only the matching auto-saved BIN in place", async (t) => {
  const transport = fakeTransport();
  let revision = 1;
  const a = await setup(t, async (input) =>
    input.url.hostname === "comb-platform.hortorgames.com"
      ? reply(
          JSON.stringify({
            meta: { errCode: 0 },
            data: { combUser: { ...combUser, revision } },
          }),
          "application/json",
        )
      : transport(input),
  )();
  await a.call("register", 200, account());
  const id = (await scanFirstRole(a)).items[0]!.id;
  const list = async () =>
    c.BinListSchema.parse(await a.call("/bins", 200, undefined, "GET")).items;
  const readRevision = async (binId: string) => {
    const r = await a.app.inject({
      url: "/api/v1/bins/" + binId + "/download",
      cookies: a.cookies,
    });
    assert.equal(r.statusCode, 200);
    const decoded = bon.decode(unpack(r.rawPayload, 4096)) as {
      info: { revision: number };
    };
    return decoded.info.revision;
  };
  const file = (await list())[0]!;
  assert.equal(await readRevision(file.id), 1);
  const manual = await uploadFile(
    a,
    { serverId: 1_001_028, info: { uid: combUser.uid, revision: 9 } },
    id,
  );
  revision++;
  assert.equal((await scanFirstRole(a)).skippedCount, 1);
  const after = await list();
  assert.equal(after.length, 2);
  assert.notEqual(after.find((r) => r.id === file.id)?.sha256, file.sha256);
  assert.equal(await readRevision(file.id), 2);
  assert.equal(await readRevision(manual!), 9);
});

test("direct import rejects a conflicting login slot even for an identical role ID", async (t) => {
  let serverId = 2_001_028;
  const a = await setup(
    t,
    fakeTransport({
      authUser: () =>
        gameReply({ roleId: "r1", serverId, token: "test-only" }),
    }),
  )();
  await a.call("register", 200, account());
  await a.call((await startScan(a)) + "/import", 502, { ids: ["r1"] });
  assert.deepEqual(await a.call("/roles", 200, undefined, "GET"), {
    items: [],
  });
  const previouslySaved = c.RoleSummarySchema.parse(
    await a.call("/roles", 200, {
      name: "1001服-Role One",
      server: "1001服",
      rawToken: JSON.stringify({ roleId: "r1", serverId }),
    }),
  );
  const before = c.RoleListSchema.parse(await a.call("/roles", 200, undefined, "GET"));
  assert.deepEqual(before.items.map((r) => c.RoleSummarySchema.parse(r)), [previouslySaved]);
  serverId = 1_001_028;
  await a.call((await startScan(a)) + "/import", 409, { ids: ["r1"] });
  assert.deepEqual(await a.call("/roles", 200, undefined, "GET"), before);
});

test("two approved scans cannot overlap the same exchange or let a role start H5 or a task mid-rescan", async (t) => {
  let issued = 0;
  let duringLogin: (() => Promise<void>) | undefined;
  const transport = fakeTransport();
  const create = setup(t, async (input) => {
    if (input.url.pathname === "/login/authuser") {
      issued++;
      await duringLogin?.();
    }
    return transport(input);
  });
  const user = account();
  const a = await create(),
    other = await create();
  await a.call("register", 200, user);
  await other.call("login", 200, {
    identifier: user.username,
    password: user.password,
  });
  const { id } = (await scanFirstRole(a)).items[0]!;
  const primary = await startScan(a),
    competing = await startScan(other);
  duringLogin = async () => {
    duringLogin = undefined;
    await other.call(competing + "/import", 409, { ids: ["r1"] });
    await other.call("/game/roles/" + id + "/h5/launch", 409);
    await other.call("/tasks/" + id + "/run", 409, {
      modules: ["daily-tasks"],
    });
  };
  await a.call(primary + "/import", 200, { ids: ["r1"] });
  assert.equal(issued, 2);
  await other.call(competing + "/import", 200, { ids: ["r1"] });
  assert.equal(issued, 3);
});

async function previewMany(
  client: Client,
  files: Buffer[],
  status = 200,
  csrf = true,
) {
  const payload = Buffer.concat([
    ...files.flatMap((file, i) => [
      Buffer.from(
        '--files\r\nContent-Disposition: form-data; name="file"; filename="role-' +
          i +
          '.bin"\r\nContent-Type: application/octet-stream\r\n\r\n',
      ),
      file,
      Buffer.from("\r\n"),
    ]),
    Buffer.from("--files--\r\n"),
  ]);
  const response = await client.app.inject({
    method: "POST",
    url: "/api/v1/roles/import-bin/batch/preview",
    cookies: client.cookies,
    headers: {
      "content-type": "multipart/form-data; boundary=files",
      ...(csrf && { "x-csrf-token": client.token }),
    },
    payload,
  });
  assert.equal(response.statusCode, status);
  assert.doesNotMatch(
    response.body,
    /raw-login|fileAccount|combUser|fingerprint|encrypted/,
  );
  if (status !== 200) {
    c.ApiErrorBodySchema.parse(response.json());
    return;
  }
  return c.BinBatchPreviewSchema.parse(response.json().data);
}

test("multi-BIN preview works standalone, deduplicates transport masks and preserves originals", async (t) => {
  const exchanged: number[] = [];
  const data = fakeTransport();
  const create = setup(t, async (req) => {
    if (req.url.pathname === "/login/serverlist" && req.body instanceof Uint8Array) {
      const { info } = bon.decode(unpack(req.body, 8192)) as { info: { uid?: number } };
      if (info.uid === 777) return gameReply({ roles: {} });
      return data(req);
    }
    if (req.url.pathname !== "/login/authuser") return data(req);
    assert.ok(req.body instanceof Uint8Array);
    const { serverId } = bon.decode(unpack(req.body, 8192)) as { serverId: number };
    exchanged.push(serverId);
    return gameReply({
      roleId: serverId === 2028 ? "r2" : "r1",
      token: "test-only",
    });
  });
  const a = await create(),
    b = await create(),
    guest = await create();
  const first = accountBin({ ...combUser, upload: 1 }, 1_001_028);
  const second = accountBin({ ...combUser, upload: 1 }, 2028);
  await a.call("register", 200, account());
  await b.call("register", 200, {
    ...account(),
    username: "Other",
    email: "other@example.org",
  });
  await previewMany(guest, [first], 401);
  await previewMany(a, [first], 403, false);
  const ready = await previewMany(a, [
    first,
    accountBin({ ...combUser, upload: 1 }, 1_001_028),
    second,
    accountBin({ uid: 777 }, 2028),
    Buffer.from("invalid"),
    accountBin(combUser, 1028),
  ]);
  assert.deepEqual(ready!.files, [
    { index: 0, status: "ready", roleId: "r1" },
    { index: 1, status: "duplicate", duplicateOf: 0 },
    { index: 2, status: "ready", roleId: "r2" },
    { index: 3, status: "unmatched" },
    { index: 4, status: "invalid" },
    { index: 5, status: "unmatched" },
  ]);
  assert.deepEqual(
    ready!.items.map((i) => i.slot),
    [1, 0],
  );
  assert.deepEqual(ready!.items.map((i) => i.serverId), [1_001_028, 2028]);
  const request = { uploadToken: ready!.uploadToken, ids: ["r2", "r1"] };
  await b.call("/roles/import-bin", 409, request);
  await a.call("/roles/import-bin", 409, { ...request, ids: ["other"] });
  await a.call("/roles/import-bin", 400, { ...request, ids: ["r1", "r1"] });
  assert.deepEqual(exchanged, []);
  const result = c.BatchImportRolesResponseSchema.parse(
    await a.call("/roles/import-bin", 200, request),
  );
  assert.equal(result.importedCount, 2);
  assert.deepEqual(exchanged, [2028, 1_001_028]);
  await a.call("/roles/import-bin", 409, request);
  const stored = c.BinListSchema.parse(
    await a.call("/bins", 200, undefined, "GET"),
  ).items;
  assert.equal(stored.length, 2);
  for (const file of stored) {
    assert.equal(file.source, "manual_upload");
    const download = await a.app.inject({
      url: "/api/v1/bins/" + file.id + "/download",
      cookies: a.cookies,
    });
    assert.ok(
      download.rawPayload.equals(file.fileServerId === 2028 ? second : first),
    );
  }
});

test("ambiguous originals invalidate the whole identity and stale previews cannot confirm", async (t) => {
  const a = await setup(t, fakeTransport())();
  await a.call("register", 200, account());
  await startScan(a);
  const file = accountBin(combUser, 1_001_028);
  const previous = await previewMany(a, [file]);
  const invalid = await previewMany(a, [
    file,
    accountBin({ ...combUser, revision: 2 }, 1_001_028),
    file,
  ]);
  assert.equal(invalid?.uploadToken, null);
  assert.ok(invalid?.files.every((f) => f.status === "ambiguous"));
  await a.call("/roles/import-bin", 409, {
    ids: ["r1"],
    uploadToken: previous!.uploadToken,
  });
  assert.deepEqual(await a.call("/roles", 200, undefined, "GET"), {
    items: [],
  });
  assert.deepEqual(
    c.BinListSchema.parse(await a.call("/bins", 200, undefined, "GET")).items,
    [],
  );
});

test("batch preview bounds input, verifies selection again and rolls back every role if any login fails", async (t) => {
  const a = await setup(t, fakeTransport())();
  await a.call("register", 200, account());
  await startScan(a);
  const first = accountBin(combUser, 1_001_028),
    second = accountBin(combUser, 2028);
  await previewMany(a, [Buffer.alloc(1024 * 1024 + 1)], 413);
  await previewMany(
    a,
    Array.from({ length: 51 }, () => first),
    413,
  );
  const ready = await previewMany(a, [first, second]);
  await a.call("/roles/import-bin", 502, {
    ids: ["r1", "r2"],
    uploadToken: ready!.uploadToken,
  });
  assert.deepEqual(await a.call("/roles", 200, undefined, "GET"), {
    items: [],
  });
  assert.deepEqual(
    c.BinListSchema.parse(await a.call("/bins", 200, undefined, "GET")).items,
    [],
  );
  const selected = c.BatchImportRolesResponseSchema.parse(
    await a.call("/roles/import-bin", 200, {
      ids: ["r1"],
      uploadToken: ready!.uploadToken,
    }),
  );
  assert.equal(selected.importedCount, 1);
});

test("a partial roster or disagreeing role identifiers cannot create false unique matches", async () => {
  const maxRoles = Array.from({ length: c.MAX_AUTHORIZED_ROLES }, (_, i) => ({
    roleId: i + 1,
    serverId: i + 100,
  }));
  const read = (rows: unknown[]) =>
    listGameRoles(
      fakeTransport({ serverList: () => gameReply({ roles: rows }) }),
      combUser,
    );
  assert.equal((await read(maxRoles)).length, c.MAX_AUTHORIZED_ROLES);
  await assert.rejects(read([...maxRoles, { roleId: c.MAX_AUTHORIZED_ROLES + 1, serverId: 100 }]));
  await assert.rejects(read([...maxRoles, { roleId: 1, serverId: 200 }]));
  await assert.rejects(read([{ roleId: 7, id: 9, serverId: 100 }]));
});

test("the original scan, explicit rescan, silent expiry and verified read form one continuous role history", async (t) => {
  const transport = fakeTransport();
  let revision = 1,
    exchanged = 0,
    reads = 0;
  const marker = key();
  let connected = "";
  const { call } = await fixture(t, undefined, {
    env: {
      ...env(),
      WECHAT_DIRECT_SCAN: "true",
      GAME_WS_ENDPOINT: "wss://xxz-xyzw.hortorgames.com/agent",
      GAME_WS_ALLOWED_HOSTS: "xxz-xyzw.hortorgames.com",
    },
    wechatTransport: async (req) => {
      if (req.url.hostname === "comb-platform.hortorgames.com")
        return reply(
          JSON.stringify({
            meta: { errCode: 0 },
            data: { combUser: { ...combUser, revision } },
          }),
          "application/json",
        );
      if (req.url.pathname === "/login/authuser") {
        assert.ok(req.body instanceof Uint8Array);
        const bin = bon.decode(unpack(req.body, 8192)) as {
          info: { revision: number };
          serverId: number;
        };
        assert.equal(bin.info.revision, revision);
        assert.equal(bin.serverId, 1_001_028);
        return gameReply({
          roleId: "r1",
          serverId: 1_001_028,
          roleToken: marker + String(++exchanged),
        });
      }
      return transport(req);
    },
    adapter: {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async connect(_, login) {
        connected = JSON.parse(login).roleToken;
      },
      async sendCommand(_, { command }) {
        assert.equal(command, "role_getroleinfo");
        reads++;
        if (connected === marker + "2")
          return { command, ok: false, errorMessage: "游戏角色凭证已过期" };
        return {
          command,
          ok: true,
          data: {
            role: {
              roleId: "r1",
              serverId: 1_001_028,
              diamond: reads === 1 ? 90 : 82,
              gold: 0,
              items: {},
            },
          },
        };
      },
    },
  })();
  await call("register", 200, account());
  const scan = async () => {
    const path = scanId(
      c.ScanStartSchema.parse(await call("/wechat-proxy/qrconnect")),
    );
    await call(path + "/status", 200, undefined, "GET");
    return c.BatchImportRolesResponseSchema.parse(
      await call(path + "/import", 200, { ids: ["r1"] }),
    );
  };
  const { id } = (await scan()).items[0]!;
  const url = "/game/roles/" + id + "/resources/refresh";
  await call(url, 200, {}, "POST");
  revision++;
  assert.equal((await scan()).skippedCount, 1);
  const refreshed = c.ResourcesSchema.parse(
    await call(url, 200, {}, "POST"),
  );
  assert.equal(refreshed.items.find((row) => row.key === "diamond")?.delta, -8);
  const again = await call(url, 200, {}, "POST");
  assert.ok(!JSON.stringify([refreshed, again]).includes(marker));
  assert.deepEqual([exchanged, reads], [3, 4]);
  assert.equal(
    c.RoleListSchema.parse(await call("/roles", 200, undefined, "GET")).items[0]
      ?.id,
    id,
  );
});
