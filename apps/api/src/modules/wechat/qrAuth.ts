import { z } from "zod";
import { ApiError } from "../../plugins/errorHandler.js";
import { upstreamError } from "../../infrastructure/remote.js";
import { encodeLoginPayload } from "./cipher.js";
import {
  secureTransport,
  TransportTimeoutError,
  type HttpTransport,
} from "../../infrastructure/transport.js";

const WX_ORIGIN = "https://open.weixin.qq.com";
const WX_HOSTS = ["open.weixin.qq.com"] as const;
const HORTOR_HOSTS = ["comb-platform.hortorgames.com"] as const;

const APP_ID = "wxfb0d5667e5cb1c44";
const BUNDLE_ID = "com.hortor.games.xyzw";
const QR_SCOPE = "snsapi_base,snsapi_userinfo,snsapi_friend,snsapi_message";

const WX_UA =
  "Mozilla/5.0 (Linux; Android 7.0; Mi-4c Build/NRD90M; wv) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Version/4.0 Chrome/53.0.2785.49 Mobile MQQBrowser/6.2 TBS/043632 " +
  "Safari/537.36 MicroMessenger/6.6.1.1220(0x26060135) NetType/WIFI Language/zh_CN";
const HORTOR_UA =
  "Mozilla/5.0 (Linux; Android 12; 23117RK66C Build/V417IR; wv) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Version/4.0 Chrome/95.0.4638.74 Mobile Safari/537.36";

const LOGIN_DISTINCT_ID = "DID-a38175b7-14ce-4b36-aa89-3e092ea03ea6";
const LOGIN_DEVICE_ID = "DID-0e782e88-2f3b-4f5b-9020-47f5e5a5a026";
const LOGIN_SYS_INFO =
  '{"system":"Android","hortorSDKVersion":"4.0.6-cn","model":"22081212C","brand":"Redmi"}';
const LOGIN_SIGN_PRINT =
  "E6:F7:FE:A9:EC:8E:24:D0:4F:2A:32:50:28:78:E1:C5:5E:70:81:13";

const MAX_PAGE = 256 * 1024;
const MAX_STATUS = 64 * 1024;
const MAX_LOGIN_JSON = 256 * 1024;
const MAX_COMB_USER = 64 * 1024;

export type QrPoll =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "approved"; code: string; nickname: string };

const fields = z.record(z.string(), z.unknown());
const loginStatus = z.object({
  meta: z.object({
    errCode: z.union([
      z.int32(),
      z
        .string()
        .regex(/^(?:0|-?[1-9]\d{0,9})$/)
        .transform(Number)
        .pipe(z.int32()),
    ]),
  }),
});
const loginResult = z.object({
  data: z.object({ combUser: fields }),
});

function text(body: Buffer) {
  return body.toString("utf8");
}

/** Ask WeChat for a new login QR code and extract its polling UUID. */
export async function createQrCode(
  transport: HttpTransport = secureTransport,
): Promise<{ uuid: string; qrUrl: string }> {
  const url = new URL(WX_ORIGIN + "/connect/app/qrconnect");
  url.searchParams.set("appid", APP_ID);
  url.searchParams.set("bundleid", BUNDLE_ID);
  url.searchParams.set("scope", QR_SCOPE);
  url.searchParams.set("state", "weixin");
  const response = await transport({
    url,
    allowHosts: WX_HOSTS,
    headers: {
      "user-agent": WX_UA,
      accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
      referer: WX_ORIGIN + "/",
    },
    maxBytes: MAX_PAGE,
    timeoutMs: 8000,
    redirects: 2,
  }).catch(() => {
    throw upstreamError();
  });
  if (response.status !== 200) throw upstreamError();
  const html = text(response.body);
  let raw: string | undefined;
  for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
    if (!/class\s*=\s*["'][^"']*auth_qrcode/i.test(tag)) continue;
    raw = /src\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (raw) break;
  }
  raw ??= html.match(
    /https:\/\/open\.weixin\.qq\.com\/connect\/qrcode\/[A-Za-z0-9_-]+/i,
  )?.[0];
  if (!raw) throw upstreamError();
  const qrUrl = new URL(raw, WX_ORIGIN);
  const uuid = qrUrl.pathname.split("/").filter(Boolean).pop() ?? "";
  if (
    qrUrl.protocol !== "https:" ||
    qrUrl.hostname !== "open.weixin.qq.com" ||
    qrUrl.port ||
    qrUrl.username ||
    qrUrl.password ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(uuid)
  )
    throw upstreamError();
  return { uuid, qrUrl: WX_ORIGIN + "/connect/qrcode/" + uuid };
}

/** One poll of WeChat's long-poll status endpoint. */
export async function pollQrCode(
  transport: HttpTransport,
  uuid: string,
): Promise<QrPoll> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(uuid)) throw upstreamError();
  const url = new URL(WX_ORIGIN + "/connect/l/qrconnect");
  url.searchParams.set("uuid", uuid);
  url.searchParams.set("f", "url");
  url.searchParams.set("_", String(Date.now()));
  let response: Awaited<ReturnType<HttpTransport>>;
  try {
    response = await transport({
      url,
      allowHosts: WX_HOSTS,
      headers: {
        "user-agent": WX_UA,
        accept: "*/*",
        referer: WX_ORIGIN + "/",
      },
      maxBytes: MAX_STATUS,
      timeoutMs: 6000,
      redirects: 0,
    });
  } catch (error) {
    if (error instanceof TransportTimeoutError) return { status: "pending" };
    throw upstreamError();
  }
  if (response.status !== 200) throw upstreamError();
  const body = text(response.body);
  const status = /\bwx_errcode\s*=\s*(\d+)\b/.exec(body)?.[1];
  if (status === "408") return { status: "expired" };
  if (status === "404") return { status: "pending" };
  if (status !== "405") throw upstreamError();
  const redirect = /wx_redirecturl\s*=\s*['"]([^'"]+)['"]/i.exec(body)?.[1];
  const code = redirect && /[?&]code=([A-Za-z0-9]+)/.exec(redirect)?.[1];
  if (!code || !/^[A-Za-z0-9]{8,128}$/.test(code)) throw upstreamError();
  const nickname = /wx_nickname\s*=\s*['"]([^'"]*)['"]/.exec(body)?.[1] ?? "";
  return { status: "approved", code, nickname: nickname.slice(0, 64) };
}

export class AccountExchangeError extends ApiError {
  constructor(
    reason:
      | "timeout"
      | "connection"
      | "http"
      | "format"
      | "rejected"
      | "account",
    code?: number,
  ) {
    const messages = {
      timeout: "游戏账号服务在 15 秒内未响应，请稍后重新扫码。",
      connection: "无法连接游戏账号服务，请稍后重新扫码。",
      http: `游戏账号服务返回 HTTP ${code}，请稍后重新扫码。`,
      format: "游戏账号服务返回的数据格式异常，请重新扫码。",
      rejected: `游戏账号服务拒绝了本次微信授权（错误码 ${code}），请重新扫码。`,
      account: "微信授权已确认，游戏账号服务返回的账号资料不完整，请重新扫码。",
    };
    super(502, "PROTOCOL_ERROR", messages[reason]);
  }
}

/** Exchange a scanned WeChat code for the Hortor account object. */
export async function exchangeLogin(
  transport: HttpTransport,
  code: string,
): Promise<Record<string, unknown>> {
  if (!/^[A-Za-z0-9]{8,128}$/.test(code)) throw upstreamError();
  const payload = {
    gameId: "xyzwapp",
    code,
    gameTp: "app",
    sysInfo: LOGIN_SYS_INFO,
    channel: "android",
    appFrom: "com.tencent.mm",
    noLogin: "2",
    distinctId: LOGIN_DISTINCT_ID,
    state: "hortor",
    packageName: "com.hortor.games.xyzw",
    tp: "app-we",
    signPrint: LOGIN_SIGN_PRINT,
  };
  const body = encodeLoginPayload(JSON.stringify(payload));
  const url = new URL(
    "https://comb-platform.hortorgames.com/comb-login-server/api/v1/login",
  );
  url.searchParams.set("gameId", "xyzwapp");
  url.searchParams.set("timestamp", String(Date.now()));
  url.searchParams.set("version", "android-4.2.1-cn-release");
  url.searchParams.set("cryptVersion", "1.1.0");
  url.searchParams.set("gameTp", "app");
  url.searchParams.set("system", "android");
  url.searchParams.set("deviceUniqueId", LOGIN_DEVICE_ID);
  url.searchParams.set("packageName", "com.hortor.games.xyzw");
  const response = await transport({
    url,
    method: "POST",
    allowHosts: HORTOR_HOSTS,
    headers: {
      "user-agent": HORTOR_UA,
      accept: "*/*",
      "content-type": "text/plain; charset=utf-8",
      origin: WX_ORIGIN,
      referer: WX_ORIGIN + "/",
    },
    body,
    maxBytes: MAX_LOGIN_JSON,
    timeoutMs: 15000,
    redirects: 0,
  }).catch((error: unknown) => {
    throw new AccountExchangeError(
      error instanceof TransportTimeoutError ? "timeout" : "connection",
    );
  });
  if (response.status !== 200)
    throw new AccountExchangeError("http", response.status);
  let json: unknown;
  try {
    json = JSON.parse(text(response.body).replace(/^\uFEFF/, ""));
  } catch {
    throw new AccountExchangeError("format");
  }
  const status = loginStatus.safeParse(json);
  if (!status.success) throw new AccountExchangeError("format");
  if (status.data.meta.errCode !== 0)
    throw new AccountExchangeError("rejected", status.data.meta.errCode);
  const result = loginResult.safeParse(json);
  if (!result.success) throw new AccountExchangeError("account");
  const { combUser } = result.data.data;
  if (
    !Object.keys(combUser).length ||
    Buffer.byteLength(JSON.stringify(combUser)) > MAX_COMB_USER
  )
    throw new AccountExchangeError("account");
  return combUser;
}
