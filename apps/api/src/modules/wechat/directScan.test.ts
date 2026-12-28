import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as c from "@xyzw/contracts";
import { bon, pack } from "@xyzw/protocol";
import {
  createStubProtocolAdapter,
  type GameProtocolAdapter,
} from "@xyzw/shared";
import { account, env, fixture } from "../../test/client.js";
import {
  accountBin,
  listGameRoles,
  readLoginServer,
  roleLoginToken,
  type LoginTokenDiagnostic,
  type ServerListDiagnostic,
} from "./direct.js";
import type { WechatTransport } from "./transport.js";

const combUser = { uid: 20001, nickname: "ScanTester", token: "raw-scan-secret" };
const qrHtml =
  '<html><body><img class="auth_qrcode" src="https://open.weixin.qq.com/connect/qrcode/SCANFIX123456789" /></body></html>';
const approvedJs =
  "<script>window.wx_errcode=405;window.wx_redirecturl='https://open.weixin.qq.com/connect/confirm?uuid=x&code=SCANFIXCODE12345&state=weixin';window.wx_nickname='ScanTester';</script>";

function reply(body: string | Buffer, contentType = "text/html", status = 200) {
  return {
    status,
    headers: { "content-type": contentType },
    body: Buffer.from(body),
  };
}

function gameReply(data: unknown, code = 0) {
  return reply(
    pack(bon.encode({ code, body: bon.encode(data) }), true),
    "application/octet-stream",
  );
}

function fakeTransport(options: {
  serverList?: () => ReturnType<typeof reply>;
  authUser?: () => ReturnType<typeof reply>;
} = {}): WechatTransport {
  return async (input) => {
    const { hostname, pathname } = input.url;
    if (hostname === "open.weixin.qq.com" && pathname === "/connect/app/qrconnect")
      return reply(qrHtml);
    if (pathname === "/connect/l/qrconnect") return reply(approvedJs);
    if (hostname === "comb-platform.hortorgames.com")
      return reply(
        JSON.stringify({ meta: { errCode: 0 }, data: { combUser } }),
        "application/json",
      );
    if (pathname === "/login/serverlist")
      return (
        options.serverList?.() ??
        gameReply({
          roles: {
            "1018248": { roleId: "440462810", name: "坤2", serverId: 18248, power: 5000 },
            "18248": { roleId: "337016382", name: "基础号", serverId: 18248, power: 8000 },
          },
        })
      );
    if (pathname === "/login/authuser")
      return (
        options.authUser?.() ??
        gameReply({ roleId: "440462810", serverId: 1_018_248, token: "ws-secret" })
      );
    throw new Error("unexpected request " + input.url.href);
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

async function startScan(client: Awaited<ReturnType<ReturnType<typeof setup>>>) {
  const started = c.ScanStartSchema.parse(
    await client.call("/wechat-proxy/qrconnect"),
  );
  const path = "/wechat-proxy/" + started.scanId;
  await client.call(path + "/status", 200, undefined, "GET");
  return path;
}

test("serverlist accepts omitted or null roles for empty accounts while rejecting unrelated packets", async (t) => {
  for (const response of [
    () => gameReply({ serverList: [], deletedRoles: {} }),
    () => gameReply({ roles: null, serverList: [] }),
    () => reply(Buffer.from(bon.encode({ code: 0, roles: null, serverList: [] }))),
  ]) {
    const a = await setup(t, fakeTransport({ serverList: response }))();
    await a.call("register", 200, account());
    const path = await startScan(a);
    const list = c.AuthorizedRolesSchema.parse(
      await a.call(path + "/roles", 200, undefined, "GET"),
    );
    assert.deepEqual(list.items, []);
  }

  const diags: ServerListDiagnostic[] = [];
  await assert.rejects(
    listGameRoles(
      fakeTransport({
        serverList: () => reply(Buffer.from(bon.encode({ code: 0, seq: 3 }))),
      }),
      combUser,
      (diag) => diags.push(diag),
    ),
    /游戏服返回的数据不完整/,
  );
  assert.equal(diags.length, 1);
  assert.equal(diags[0]?.reason, "invalid_schema");
  assert.equal(diags[0]?.hasRolesKey, false);
  assert.ok(!JSON.stringify(diags).includes("raw-scan-secret"));
});

test("serverlist keeps roles with zero/null fallback id, allows >100 up to max, and explains overflow", async (t) => {
  const zeroFallback = await listGameRoles(
    fakeTransport({
      serverList: () =>
        gameReply({
          roles: {
            "1028": { roleId: 123456, id: 0, name: "ZeroId", serverId: 1028 },
            "1029": { roleId: 123457, id: null, name: "NullId", serverId: 1029 },
            "1030": { roleId: 123458, id: "", name: "EmptyId", serverId: 1030 },
          },
        }),
    }),
    combUser,
  );
  assert.deepEqual(
    zeroFallback.map((r) => r.id),
    ["123456", "123457", "123458"],
  );

  const manyRoles = Object.fromEntries(
    Array.from({ length: 150 }, (_, i) => [
      String(100 + i),
      { roleId: String(i + 1), name: `角色${i + 1}`, serverId: 100 + i, power: i },
    ]),
  );
  const a = await setup(
    t,
    fakeTransport({ serverList: () => gameReply({ roles: manyRoles }) }),
  )();
  await a.call("register", 200, account());
  const path = await startScan(a);
  const list = c.AuthorizedRolesSchema.parse(
    await a.call(path + "/roles", 200, undefined, "GET"),
  );
  assert.equal(list.items.length, 150);

  const overflow = Array.from({ length: c.MAX_AUTHORIZED_ROLES + 1 }, (_, i) => ({
    roleId: i + 1,
    serverId: i + 100,
  }));
  const diags: ServerListDiagnostic[] = [];
  await assert.rejects(
    listGameRoles(
      fakeTransport({ serverList: () => gameReply({ roles: overflow }) }),
      combUser,
      (diag) => diags.push(diag),
    ),
    /角色数量超过上限（500）/,
  );
  assert.equal(diags[0]?.reason, "too_many_roles");
  assert.equal(diags[0]?.roleCount, c.MAX_AUTHORIZED_ROLES + 1);
});

test("readLoginServer treats zero placeholders as absent while preserving invalid-server rejection", () => {
  for (const sample of [{}, { serverId: null }, { serverId: 0 }, { serverId: "0" }, { serverId: "" }, { serverId: 0n }]) {
    assert.equal(readLoginServer(sample), undefined);
  }
  for (const invalid of [{ serverId: -1 }, { serverId: 26 }, { serverId: "abc" }, { serverId: 3_000_028 }]) {
    assert.equal(readLoginServer(invalid), null);
  }
  assert.equal(readLoginServer({ serverId: 18248 }), 18248);
  assert.equal(readLoginServer({ serverId: 18248, roleIndex: 1 }), 1_018_248);
});

test("QR scan import allows merged host, bare sub-role host, zero serverId, and WS-verified alias while rejecting slot conflicts", async (t) => {
  const cases = [
    { id: "337016382", auth: { roleId: "337016382", serverId: 18232 } },
    { id: "440462810", auth: { roleId: "440462810", serverId: 1_018_232 } },
    { id: "440462810", auth: { roleId: "440462810", serverId: 18287 } },
    { id: "337016382", auth: { roleId: "337016382", serverId: 0 } },
  ];
  for (const item of cases) {
    const a = await setup(
      t,
      fakeTransport({
        authUser: () => gameReply({ ...item.auth, roleToken: "ws-secret" }),
      }),
    )();
    await a.call("register", 200, account());
    const path = await startScan(a);
    const imported = c.BatchImportRolesResponseSchema.parse(
      await a.call(path + "/import", 200, { ids: [item.id] }),
    );
    assert.equal(imported.importedCount, 1);
    assert.equal(imported.items[0]?.gameRoleId, item.id);
  }

  // Alias roleId + merged host falls through to WS role_getroleinfo verification
  let probeRoleId = "440462810";
  let probeServerId = 18287;
  let wsConnects = 0;
  const adapter: GameProtocolAdapter = {
    ...createStubProtocolAdapter(),
    getStatus: () => "disconnected",
    async connect() {
      wsConnects++;
    },
    async sendCommand(_, { command }) {
      return {
        ok: true,
        command,
        data: { role: { roleId: probeRoleId, serverId: probeServerId } },
      };
    },
  };
  const b = await setup(
    t,
    fakeTransport({
      authUser: () =>
        gameReply({ roleId: "88001", serverId: 1_018_232, roleToken: "ws-secret" }),
    }),
    adapter,
  )();
  await b.call("register", 200, account());
  const okScan = await startScan(b);
  const verified = c.BatchImportRolesResponseSchema.parse(
    await b.call(okScan + "/import", 200, { ids: ["440462810"] }),
  );
  assert.equal(verified.importedCount, 1);
  assert.equal(wsConnects, 1);

  // Explicit slot mismatch or cross-slot conflict MUST reject before WS connect
  for (const bad of [
    { id: "440462810", auth: { roleId: "440462810", serverId: 18287, roleIndex: 0 } },
    { id: "440462810", auth: { roleId: "440462810", serverId: 2_018_248 } },
    { id: "337016382", auth: { roleId: "337016382", serverId: 1_018_232 } },
    { id: "440462810", auth: { roleId: "337016382", serverId: 1_018_232 } },
  ]) {
    wsConnects = 0;
    const cClient = await setup(
      t,
      fakeTransport({
        authUser: () => gameReply({ ...bad.auth, roleToken: "ws-secret" }),
      }),
      adapter,
    )();
    await cClient.call("register", 200, account());
    const scanPath = await startScan(cClient);
    await cClient.call(scanPath + "/import", 502, { ids: [bad.id] });
    assert.equal(wsConnects, 0);
  }

  // Diagnostic callback captures safe server mismatch integers without secrets
  const loginDiags: LoginTokenDiagnostic[] = [];
  await assert.rejects(
    roleLoginToken(
      fakeTransport({
        authUser: () =>
          gameReply({ roleId: "440462810", serverId: 2_018_248, roleToken: "secret-tok" }),
      }),
      accountBin(combUser, 1_018_248),
      1_018_248,
      "440462810",
      undefined,
      {
        allowMergedServer: true,
        onDiagnostic: (diag) => loginDiags.push(diag),
      },
    ),
    /游戏服返回的数据不完整/,
  );
  assert.equal(loginDiags[0]?.step, "server_check");
  assert.equal(loginDiags[0]?.expectedServerId, 1_018_248);
  assert.equal(loginDiags[0]?.actualServerId, 2_018_248);
  assert.ok(!JSON.stringify(loginDiags).includes("secret-tok"));

  // Wrong WS probe roleId on alias + merged host rejects import
  probeRoleId = "999999";
  probeServerId = 18287;
  const d = await setup(
    t,
    fakeTransport({
      authUser: () =>
        gameReply({ roleId: "88001", serverId: 1_018_232, roleToken: "ws-secret" }),
    }),
    adapter,
  )();
  await d.call("register", 200, account());
  const badProbeScan = await startScan(d);
  await d.call(badProbeScan + "/import", 502, { ids: ["440462810"] });
});
