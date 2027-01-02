import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import * as c from "@xyzw/contracts";
import { bon, pack } from "@xyzw/protocol";
import type { GameProtocolAdapter } from "@xyzw/shared";
import { fixture, env } from "./client.js";
import {
  TransportTimeoutError,
  type HttpTransport,
  type HttpTransportRequest,
} from "../infrastructure/transport.js";

export const combUser = { uid: 10001, nickname: "Tester", token: "raw-login" };
export const roles = {
  "1001028": { roleId: "r1", name: "Role One", serverId: 1028, power: 1200 },
  "2028": { roleId: "r2", name: "Role Two", serverId: 2028, power: 900 },
};
const qrHtml =
  '<html><body><img class="auth_qrcode" src="https://open.weixin.qq.com/connect/qrcode/ABCDEFGH12345678" /></body></html>';
const approvedJs =
  "<script>window.wx_errcode=405;window.wx_redirecturl='https://open.weixin.qq.com/connect/confirm?uuid=x&code=SECURECODE123456&state=weixin';window.wx_nickname='Tester';</script>";
const expiredJs = "<script>window.wx_errcode=408;</script>";

export type Mode = "approved" | "expired" | "pending" | "timeout";

export function reply(body: string | Buffer, contentType = "text/html", status = 200) {
  return {
    status,
    headers: { "content-type": contentType },
    body: Buffer.from(body),
  };
}

export function gameReply(data: unknown, code = 0) {
  const body = bon.encode(data);
  return reply(
    pack(bon.encode({ code, body }), true),
    "application/octet-stream",
  );
}

export function plainReply(data: unknown, seq: number) {
  return reply(
    Buffer.from(bon.encode({ seq, resp: seq, body: bon.encode(data) })),
    "application/octet-stream",
  );
}

export function directGameReply(data: Record<string, unknown>) {
  return reply(Buffer.from(bon.encode(data)), "application/octet-stream");
}

export function fakeTransport(
  options: {
    mode?: () => Mode;
    login?: () => boolean;
    serverList?: () => ReturnType<typeof reply>;
    authUser?: () => ReturnType<typeof reply>;
    qr?: () => string;
    capture?: (input: HttpTransportRequest) => void;
  } = {},
): HttpTransport {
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
      if (mode === "timeout") throw new TransportTimeoutError();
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

export function setup(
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

export function scanId(started: { scanId: string }) {
  return "/wechat-proxy/" + started.scanId;
}

export type Client = Awaited<ReturnType<ReturnType<typeof setup>>>;

export async function uploadFile(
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

export async function scanFirstRole(client: Client) {
  const path = await startScan(client);
  return c.BatchImportRolesResponseSchema.parse(
    await client.call(path + "/import", 200, { ids: ["r1"] }),
  );
}

export async function startScan(client: Client) {
  const started = c.ScanStartSchema.parse(
    await client.call("/wechat-proxy/qrconnect"),
  );
  const path = scanId(started);
  await client.call(path + "/status", 200, undefined, "GET");
  return path;
}
