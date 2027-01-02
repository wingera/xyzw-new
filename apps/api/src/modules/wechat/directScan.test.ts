import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as c from "@xyzw/contracts";
import { bon, pack, unpack } from "@xyzw/protocol";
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
import type { HttpTransport } from "../../infrastructure/transport.js";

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
} = {}): HttpTransport {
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
  transport: HttpTransport,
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

test("standalone single BIN imports multiple roles of the same account without QR scan and binds matched H5 files", async (t) => {
  const client = await setup(t, async (input) => {
    if (input.url.pathname === "/login/serverlist") {
      return gameReply({
        roles: {
          "1018248": { roleId: "440462810", name: "坤2", serverId: 18248, power: 5000 },
          "18248": { roleId: "337016382", name: "基础号", serverId: 18248, power: 8000 },
        },
      });
    }
    if (input.url.pathname === "/login/authuser" && input.body instanceof Uint8Array) {
      const req = bon.decode(unpack(input.body, 8192)) as { serverId: number };
      return gameReply({
        roleId: req.serverId === 1_018_248 ? "440462810" : "337016382",
        serverId: req.serverId === 1_018_248 ? 18287 : 18232,
        roleToken: "ws-secret",
      });
    }
    throw new Error("unexpected " + input.url.href);
  })();
  await client.call("register", 200, account());
  const original = accountBin(combUser, 1_018_248);
  const previewRes = await client.app.inject({
    method: "POST",
    url: "/api/v1/roles/import-bin/preview",
    cookies: client.cookies,
    headers: {
      "x-csrf-token": client.token,
      "content-type": "multipart/form-data; boundary=single",
    },
    payload: Buffer.concat([
      Buffer.from('--single\r\nContent-Disposition: form-data; name="file"; filename="kun2.bin"\r\n\r\n'),
      original,
      Buffer.from("\r\n--single--\r\n"),
    ]),
  });
  assert.equal(previewRes.statusCode, 200);
  assert.doesNotMatch(previewRes.body, /raw-scan-secret|combUser|encrypted/);
  const preview = c.BinImportPreviewSchema.parse(previewRes.json().data);
  assert.equal(preview.matchedRoleId, "440462810");
  assert.deepEqual(
    preview.items.map((item) => item.id),
    ["337016382", "440462810"],
  );

  // Import BOTH roles from the single BIN preview (including the non-matched role on same account)
  const imported = c.BatchImportRolesResponseSchema.parse(
    await client.call("/roles/import-bin", 200, {
      uploadToken: preview.uploadToken,
      ids: ["440462810", "337016382"],
      template: "{server}-{name}",
    }),
  );
  assert.equal(imported.importedCount, 2);
  for (const role of imported.items) {
    const h5 = c.H5IdentitySchema.parse(
      await client.call(`/game/roles/${role.id}/h5/identity`, 200, undefined, "GET"),
    );
    assert.equal(h5.state, "matched");
  }
  const bins = c.BinListSchema.parse(await client.call("/bins", 200, undefined, "GET")).items;
  assert.equal(bins.length, 2);
  const kunBin = bins.find((b) => b.fileServerId === 1_018_248)!;
  assert.equal(kunBin.source, "manual_upload");
  const dl = await client.app.inject({
    url: `/api/v1/bins/${kunBin.id}/download`,
    cookies: client.cookies,
  });
  assert.ok(dl.rawPayload.equals(original));

  // Account-level BIN with serverId: null also previews all roles cleanly
  const accountOnly = accountBin(combUser, null);
  const nullServerRes = await client.app.inject({
    method: "POST",
    url: "/api/v1/roles/import-bin/preview",
    cookies: client.cookies,
    headers: {
      "x-csrf-token": client.token,
      "content-type": "multipart/form-data; boundary=acct",
    },
    payload: Buffer.concat([
      Buffer.from('--acct\r\nContent-Disposition: form-data; name="file"; filename="acct.bin"\r\n\r\n'),
      accountOnly,
      Buffer.from("\r\n--acct--\r\n"),
    ]),
  });
  assert.equal(nullServerRes.statusCode, 200);
  const nullPreview = c.BinImportPreviewSchema.parse(nullServerRes.json().data);
  assert.equal(nullPreview.matchedRoleId, null);
  assert.equal(nullPreview.items.length, 2);
});

test("standalone batch BIN preview supports multiple accounts in one batch and caps distinct accounts at 10", async (t) => {
  const client = await setup(t, async (input) => {
    assert.ok(input.body instanceof Uint8Array);
    const req = bon.decode(unpack(input.body, 8192)) as {
      info: { uid: number };
      serverId: number | null;
    };
    if (input.url.pathname === "/login/serverlist") {
      if (req.info.uid === 1) {
        return gameReply({
          roles: { "1028": { roleId: "a1", name: "甲", serverId: 1028, power: 100 } },
        });
      }
      if (req.info.uid === 2) {
        return gameReply({
          roles: { "2028": { roleId: "b1", name: "乙", serverId: 2028, power: 200 } },
        });
      }
      return gameReply({ roles: {} });
    }
    if (input.url.pathname === "/login/authuser") {
      return gameReply({
        roleId: req.info.uid === 1 ? "a1" : "b1",
        serverId: req.serverId,
        roleToken: "ws-secret",
      });
    }
    throw new Error("unexpected " + input.url.href);
  })();
  await client.call("register", 200, account());

  async function batchUpload(files: Buffer[], expectedStatus = 200) {
    const payload = Buffer.concat([
      ...files.flatMap((file, i) => [
        Buffer.from(
          `--multi\r\nContent-Disposition: form-data; name="file"; filename="acct-${i}.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        ),
        file,
        Buffer.from("\r\n"),
      ]),
      Buffer.from("--multi--\r\n"),
    ]);
    const res = await client.app.inject({
      method: "POST",
      url: "/api/v1/roles/import-bin/batch/preview",
      cookies: client.cookies,
      headers: {
        "x-csrf-token": client.token,
        "content-type": "multipart/form-data; boundary=multi",
      },
      payload,
    });
    assert.equal(res.statusCode, expectedStatus);
    return res.json().data as unknown;
  }

  const binA = accountBin({ uid: 1, token: "tok-a" }, 1028);
  const binB = accountBin({ uid: 2, token: "tok-b" }, 2028);
  const preview = c.BinBatchPreviewSchema.parse(await batchUpload([binA, binB], 200));
  assert.deepEqual(
    preview.items.map((i) => i.id),
    ["a1", "b1"],
  );
  const imported = c.BatchImportRolesResponseSchema.parse(
    await client.call("/roles/import-bin", 200, {
      uploadToken: preview.uploadToken,
      ids: ["a1", "b1"],
    }),
  );
  assert.equal(imported.importedCount, 2);
  for (const role of imported.items) {
    const h5 = c.H5IdentitySchema.parse(
      await client.call(`/game/roles/${role.id}/h5/identity`, 200, undefined, "GET"),
    );
    assert.equal(h5.state, "matched");
  }

  // > 10 distinct accounts in one batch rejected with 400
  const elevenAccounts = Array.from({ length: 11 }, (_, i) =>
    accountBin({ uid: 100 + i, token: "t" }, 1028),
  );
  await batchUpload(elevenAccounts, 400);
});

test("standalone BIN import accepts heterogeneous .bin fields and verifies H5 identity cleanly", async (t) => {
  const client = await setup(t, async (input) => {
    if (input.url.pathname === "/login/serverlist") {
      return gameReply({
        roles: {
          "1018248": { roleId: "440462810", name: "坤2", serverId: 18248, power: 5000 },
        },
      });
    }
    if (input.url.pathname === "/login/authuser") {
      return gameReply({ roleId: "440462810", serverId: 18287, roleToken: "ws-secret" });
    }
    throw new Error("unexpected " + input.url.href);
  })();
  await client.call("register", 200, account());

  const uploadSingle = async (bytes: Buffer, name: string) => {
    const res = await client.app.inject({
      method: "POST",
      url: "/api/v1/roles/import-bin/preview",
      cookies: client.cookies,
      headers: {
        "x-csrf-token": client.token,
        "content-type": "multipart/form-data; boundary=het",
      },
      payload: Buffer.concat([
        Buffer.from(`--het\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\n`),
        bytes,
        Buffer.from("\r\n--het--\r\n"),
      ]),
    });
    assert.equal(res.statusCode, 200);
    return c.BinImportPreviewSchema.parse(res.json().data);
  };

  // String serverId, zero roleId, JSON-string info
  const rawStr = pack(
    bon.encode({
      platform: "hortor",
      serverId: "1018248",
      roleId: 0,
      info: JSON.stringify(combUser),
    }),
    true,
  );
  const preview = await uploadSingle(rawStr, "slot1-str.bin");
  assert.equal(preview.matchedRoleId, "440462810");
  const imported = c.BatchImportRolesResponseSchema.parse(
    await client.call("/roles/import-bin", 200, {
      uploadToken: preview.uploadToken,
      ids: ["440462810"],
    }),
  );
  assert.equal(imported.importedCount, 1);
  const h5 = c.H5IdentitySchema.parse(
    await client.call(`/game/roles/${imported.items[0]!.id}/h5/identity`, 200, undefined, "GET"),
  );
  assert.equal(h5.state, "matched");

  // Reusing consumed preview token returns an actionable 409 message
  const stale = c.ApiErrorBodySchema.shape.error.parse(
    await client.call("/roles/import-bin", 409, {
      uploadToken: preview.uploadToken,
      ids: ["440462810"],
    }),
  );
  assert.match(stale.message, /预览已过期或失效/);

  // Empty-uid info with empty string roleId also succeeds for a new account
  const client2 = await setup(t, async (input) => {
    if (input.url.pathname === "/login/serverlist") {
      return gameReply({
        roles: {
          "1018248": { roleId: "440462810", name: "坤2", serverId: 18248, power: 5000 },
        },
      });
    }
    if (input.url.pathname === "/login/authuser") {
      return gameReply({ roleId: "440462810", serverId: 18287, roleToken: "ws-secret" });
    }
    throw new Error("unexpected " + input.url.href);
  })();
  await client2.call("register", 200, account());
  const rawNoUid = pack(
    bon.encode({
      platform: "hortor",
      serverId: 1_018_248n,
      roleId: "",
      info: { uid: "", token: "tok" },
    }),
    true,
  );
  const res2 = await client2.app.inject({
    method: "POST",
    url: "/api/v1/roles/import-bin/preview",
    cookies: client2.cookies,
    headers: {
      "x-csrf-token": client2.token,
      "content-type": "multipart/form-data; boundary=nouid",
    },
    payload: Buffer.concat([
      Buffer.from('--nouid\r\nContent-Disposition: form-data; name="file"; filename="nouid.bin"\r\n\r\n'),
      rawNoUid,
      Buffer.from("\r\n--nouid--\r\n"),
    ]),
  });
  assert.equal(res2.statusCode, 200);
  const preview2 = c.BinImportPreviewSchema.parse(res2.json().data);
  const imp2 = c.BatchImportRolesResponseSchema.parse(
    await client2.call("/roles/import-bin", 200, {
      uploadToken: preview2.uploadToken,
      ids: ["440462810"],
    }),
  );
  const h5Two = c.H5IdentitySchema.parse(
    await client2.call(`/game/roles/${imp2.items[0]!.id}/h5/identity`, 200, undefined, "GET"),
  );
  assert.equal(h5Two.state, "matched");
});

test("subslot BIN import reconciles existing manual unprefixed/merged/alias roles while enforcing slot isolation and paused diagnostics", async (t) => {
  const makeClient = async () => {
    const adapter: GameProtocolAdapter = {
      ...createStubProtocolAdapter(),
      getStatus: () => "disconnected",
      async connect() {},
      async sendCommand(_, { command }) {
        if (command === "role_getroleinfo") {
          return {
            command,
            ok: true,
            data: { role: { roleId: "440462810", serverId: 18287, name: "坤2", diamond: 1, gold: 1, items: {} } },
          };
        }
        return { command, ok: true, data: {} };
      },
    };
    const client = await setup(
      t,
      async (input) => {
        if (input.url.pathname === "/login/serverlist") {
          return gameReply({
            roles: {
              "1018248": { roleId: "440462810", name: "坤2", serverId: 18248, power: 5000 },
            },
          });
        }
        if (input.url.pathname === "/login/authuser") {
          return gameReply({ roleId: "440462810", serverId: 18287, roleToken: "ws-secret" });
        }
        throw new Error("unexpected " + input.url.href);
      },
      adapter,
    )();
    await client.call("register", 200, account());
    return client;
  };

  const previewSlot1 = async (client: Awaited<ReturnType<typeof makeClient>>) => {
    const bin = accountBin(combUser, 1_018_248);
    const res = await client.app.inject({
      method: "POST",
      url: "/api/v1/roles/import-bin/preview",
      cookies: client.cookies,
      headers: {
        "x-csrf-token": client.token,
        "content-type": "multipart/form-data; boundary=s1",
      },
      payload: Buffer.concat([
        Buffer.from('--s1\r\nContent-Disposition: form-data; name="file"; filename="s1.bin"\r\n\r\n'),
        bin,
        Buffer.from("\r\n--s1--\r\n"),
      ]),
    });
    assert.equal(res.statusCode, 200);
    return c.BinImportPreviewSchema.parse(res.json().data);
  };

  // 1) Manual role with unprefixed base serverId + merged display server label succeeds on subslot 1 BIN import
  const c1 = await makeClient();
  const manual = c.RoleSummarySchema.parse(
    await c1.call("/roles", 200, {
      name: "坤2",
      server: "18260服",
      rawToken: JSON.stringify({ roleId: "440462810", serverId: 18248, roleToken: "old" }),
    }),
  );
  await c1.call(`/game/roles/${manual.id}/resources/refresh`, 200, {});
  const p1 = await previewSlot1(c1);
  const res1 = c.BatchImportRolesResponseSchema.parse(
    await c1.call("/roles/import-bin", 200, { uploadToken: p1.uploadToken, ids: ["440462810"] }),
  );
  assert.equal(res1.outcomes?.[0]?.roleId, manual.id);
  const h5 = c.H5IdentitySchema.parse(
    await c1.call(`/game/roles/${manual.id}/h5/identity`, 200, undefined, "GET"),
  );
  assert.equal(h5.state, "matched");

  // Pausing the now-scanned role yields an actionable 409 message instead of generic conflict
  await c1.saveSettings(`/roles/${manual.id}/settings`, {
    pausedUntil: new Date(Date.now() + 120_000).toISOString(),
  });
  const p1Paused = await previewSlot1(c1);
  const pausedErr = c.ApiErrorBodySchema.shape.error.parse(
    await c1.call("/roles/import-bin", 409, { uploadToken: p1Paused.uploadToken, ids: ["440462810"] }),
  );
  assert.match(pausedErr.message, /暂停|冷却/);

  // 2) Manual role with Hortor alias roleId whose WS profile verified gameRoleId = 440462810 succeeds
  const c2 = await makeClient();
  const aliasRole = c.RoleSummarySchema.parse(
    await c2.call("/roles", 200, {
      name: "坤2",
      server: "18221服",
      rawToken: JSON.stringify({ roleId: "alias-999", serverId: 18287, roleToken: "old" }),
    }),
  );
  await c2.call(`/game/roles/${aliasRole.id}/resources/refresh`, 200, {});
  const p2 = await previewSlot1(c2);
  const res2 = c.BatchImportRolesResponseSchema.parse(
    await c2.call("/roles/import-bin", 200, { uploadToken: p2.uploadToken, ids: ["440462810"] }),
  );
  assert.equal(res2.outcomes?.[0]?.roleId, aliasRole.id);

  // 3) Explicit cross-slot conflict (roleIndex: 0 or slot 2 serverId) MUST still reject with 409
  for (const conflictingToken of [
    { roleId: "440462810", serverId: 18248, roleIndex: 0, roleToken: "old" },
    { roleId: "440462810", serverId: 2_018_248, roleToken: "old" },
  ]) {
    const cx = await makeClient();
    await cx.call("/roles", 200, {
      name: "18221服-坤2",
      server: "18221服",
      rawToken: JSON.stringify(conflictingToken),
    });
    const px = await previewSlot1(cx);
    const err = c.ApiErrorBodySchema.shape.error.parse(
      await cx.call("/roles/import-bin", 409, { uploadToken: px.uploadToken, ids: ["440462810"] }),
    );
    assert.match(err.message, /区服槽位/);
  }
});
