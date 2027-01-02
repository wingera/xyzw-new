import test from "node:test";
import assert from "node:assert/strict";
import * as c from "@xyzw/contracts";
import { bon, unpack } from "@xyzw/protocol";
import { createStubProtocolAdapter, type GameProtocolAdapter } from "@xyzw/shared";
import { fixture, account, env, key } from "../../test/client.js";
import { accountBin, listGameRoles } from "./direct.js";
import {
  combUser,
  reply,
  gameReply,
  fakeTransport,
  setup,
  scanId,
  type Client,
  uploadFile,
  scanFirstRole,
  startScan,
} from "../../test/wechat.js";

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
