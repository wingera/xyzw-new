import { randomUUID } from "node:crypto";
import { AuthorizedRoleSchema } from "@xyzw/contracts";
import type { GameProtocolAdapter } from "@xyzw/shared";
import { bon, decodeLoginFrame, pack } from "@xyzw/protocol";
import { z } from "zod";
import { ApiError } from "../../plugins/errorHandler.js";
import { upstreamError } from "../roles/remote.js";
import { readAvatarUrl } from "../roles/avatar.js";
import { encodeLoginPayload } from "./cipher.js";
import {
  secureTransport,
  WechatTimeoutError,
  type WechatTransport,
} from "./transport.js";

const WX_ORIGIN = "https://open.weixin.qq.com";
const WX_HOSTS = ["open.weixin.qq.com"] as const;
const HORTOR_HOSTS = ["comb-platform.hortorgames.com"] as const;
const GAME_HOSTS = ["xxz-xyzw.hortorgames.com"] as const;

const APP_ID = "wxfb0d5667e5cb1c44";
const BUNDLE_ID = "com.hortor.games.xyzw";
const QR_SCOPE = "snsapi_base,snsapi_userinfo,snsapi_friend,snsapi_message";

// The reference web client impersonates the in-app Android WebView for both
// WeChat and the Hortor login gateway.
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
const MAX_GAME_BIN = 8 * 1024 * 1024;
const MAX_COMB_USER = 64 * 1024;

export type DirectRole = {
  id: string;
  name: string;
  server: string;
  serverId: number;
  power?: number;
};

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
const serverList = z.object({ roles: z.union([fields, z.array(z.unknown())]) });
export const directIdentifier = z.union([
  AuthorizedRoleSchema.shape.id
    .trim()
    .min(1)
    .regex(/^(?!0+$)[^\p{Cc}]+$/u),
  z.int().positive().transform(String),
  z.bigint().positive().transform(String),
]);
export const gameRoleId = directIdentifier.transform((id) =>
  /^\d+$/.test(id) ? id.replace(/^0+(?=\d)/, "") : id,
);
export const rolePower = z
  .union([
    z.number(),
    z
      .bigint()
      .nonnegative()
      .max(BigInt(Number.MAX_SAFE_INTEGER))
      .transform(Number),
    z
      .string()
      .trim()
      .regex(/^\d{1,16}(?:\.\d+)?$/)
      .transform(Number),
  ])
  .pipe(z.int().nonnegative())
  .optional()
  .catch(undefined);
const slot = z.union([
  z.int().min(0).max(2),
  z
    .string()
    .regex(/^[012]$/)
    .transform(Number),
]);
const gameRole = z.object({
  roleId: gameRoleId.optional(),
  id: gameRoleId.optional(),
  name: z.unknown().optional(),
  roleName: z.unknown().optional(),
  serverId: z.unknown().optional(),
  power: z.unknown().optional(),
  combat: z.unknown().optional(),
  roleIndex: z.unknown().optional(),
  index: z.unknown().optional(),
  role: z.object({ index: z.unknown().optional() }).nullish().catch(undefined),
});
const loginServer = z
  .union([
    z.int(),
    z
      .string()
      .regex(/^\d{1,10}$/)
      .transform(Number),
  ])
  .pipe(z.int().positive().max(1e9));

const serverFields = gameRole.pick({
  serverId: true,
  roleIndex: true,
  index: true,
  role: true,
});

function rosterServer(
  key: string | undefined,
  entry: z.infer<typeof serverFields>,
) {
  // A numeric map key is the complete login server. Array positions carry no
  // identity, and an array entry may split the base server and role slot.
  const keyed = key !== undefined && /^\d+$/.test(key);
  const parsed = loginServer.safeParse(keyed ? key : entry.serverId);
  if (!parsed.success || parsed.data >= 3_000_000) return;
  const full = parsed.data;
  const base = full % 1_000_000;
  if (base < 27) return;
  if (keyed) return full;
  const index = entry.roleIndex ?? entry.index ?? entry.role?.index;
  if (index == null) return full;
  const position = slot.safeParse(index);
  if (!position.success) return;
  const selected = base + position.data * 1_000_000;
  if (full !== base && full !== selected) return;
  return selected;
}

// An absent server is different from an explicitly conflicting server/slot.
// Use exactly the same slot arithmetic as the direct-login roster.
export function readLoginServer(data: unknown) {
  const fields = serverFields.safeParse(data);
  if (!fields.success || fields.data.serverId == null) return;
  return rosterServer(undefined, fields.data) ?? null;
}

function checkExplicitSlot(source: unknown, expectedSlot: number) {
  const row = serverFields.parse(source);
  for (const value of [row.roleIndex, row.index, row.role?.index]) {
    if (value == null) continue;
    const parsed = slot.safeParse(value);
    if (!parsed.success || parsed.data !== expectedSlot)
      throw new GameResponseError("fields");
  }
}

// A displayed server number cannot disambiguate different slots of an account.
export function checkLoginServer(data: unknown, expected: number) {
  const body = fields.parse(data);
  for (const source of [body, body.role, body.roleInfo, body.role_info]) {
    if (source == null) continue;
    checkExplicitSlot(source, Math.floor(expected / 1_000_000));
    const actual = readLoginServer(source);
    if (actual !== undefined && actual !== expected)
      throw new GameResponseError("fields");
  }
}

// Merged servers can report their host/origin base serverId in role_getroleinfo
// while the login entry uses the original serverId. Preserve strict slot isolation
// and allow a different base server only when the profile carries a verified roleId.
export function checkProfileServer(
  data: unknown,
  expected: number,
  hasVerifiedRoleId: boolean,
) {
  const body = fields.parse(data);
  const expectedSlot = Math.floor(expected / 1_000_000);
  for (const source of [body, body.role, body.roleInfo, body.role_info]) {
    if (source == null) continue;
    // Only a missing slot can mean an unprefixed merged host. Zero is explicit.
    checkExplicitSlot(source, expectedSlot);
    const actual = readLoginServer(source);
    if (actual === undefined || actual === expected) continue;
    if (
      hasVerifiedRoleId &&
      actual !== null &&
      (Math.floor(actual / 1_000_000) === expectedSlot ||
        (expectedSlot > 0 && Math.floor(actual / 1_000_000) === 0))
    )
      continue;
    throw new GameResponseError("fields");
  }
}

const identityFields = z.object({
  roleId: z.unknown().optional(),
  role_id: z.unknown().optional(),
  roleid: z.unknown().optional(),
});
const loginIdentity = identityFields.extend({
  role: identityFields.nullish(),
  roleInfo: identityFields.nullish(),
  role_info: identityFields.nullish(),
});

export function readLoginRoleId(data: unknown) {
  const parsed = loginIdentity.safeParse(data);
  if (!parsed.success) throw new GameResponseError("fields");
  const root = parsed.data;
  const identifiers = new Set<string>();
  for (const record of [root, root.role, root.roleInfo, root.role_info]) {
    if (!record) continue;
    for (const value of [record.roleId, record.role_id, record.roleid]) {
      if (
        value == null ||
        value === 0 ||
        value === 0n ||
        (typeof value === "string" && /^0*$/.test(value.trim()))
      )
        continue;
      const id = gameRoleId.safeParse(value);
      if (!id.success) throw new GameResponseError("fields");
      identifiers.add(id.data);
    }
  }
  if (identifiers.size > 1)
    throw new ApiError(
      502,
      "PROTOCOL_ERROR",
      "游戏服返回了互相冲突的角色 ID，已取消导入。",
    );
  return identifiers.values().next().value;
}

export function readProfileRoleId(data: unknown) {
  const primary = readLoginRoleId(data);
  const nested = z
    .object({
      role: z.object({ id: gameRoleId.nullish() }).nullish(),
    })
    .parse(data).role?.id;
  if (primary && nested && primary !== nested)
    throw new GameResponseError("fields");
  return primary ?? nested ?? undefined;
}

const SAFE_COMMAND_ERRORS = new Set([
  "游戏角色凭证已过期",
  "游戏回包解析失败",
  "游戏服务拒绝请求",
  "指令超时",
  "连接已断开",
  "连接不可用或队列已满",
  "战场与当前连接不匹配",
]);

export type ProfileVerifyDiagnostic = {
  stage:
    | "unconfigured"
    | "connect"
    | "command"
    | "server_check"
    | "role_id_parse"
    | "role_id_conflict"
    | "role_id_missing";
  expectedServerId: number;
  actualServerId?: number | null;
  commandError?: string;
  label: string;
};

function describeServerMismatch(data: unknown, expected: number) {
  const body = fields.safeParse(data);
  if (!body.success) return { actual: null as number | null };
  for (const source of [
    body.data,
    body.data.role,
    body.data.roleInfo,
    body.data.role_info,
  ]) {
    if (source == null) continue;
    const actual = readLoginServer(source);
    if (actual !== undefined && actual !== expected) return { actual };
  }
  return { actual: null as number | null };
}

// Query only the current identity granted by this scan. The selected ID is
// never sent as a parameter to the identity query or substituted in the login.
export async function currentGameProfile(
  adapter: GameProtocolAdapter,
  login: string,
  serverId: number,
  onDiagnostic?: (diag: ProfileVerifyDiagnostic) => void,
) {
  const connection = randomUUID();
  if (adapter.getStatus(connection) === "unconfigured") {
    onDiagnostic?.({
      stage: "unconfigured",
      expectedServerId: serverId,
      label: "协议适配器未配置",
    });
    return;
  }
  try {
    try {
      await adapter.connect(connection, login);
    } catch {
      onDiagnostic?.({
        stage: "connect",
        expectedServerId: serverId,
        label: "WS建连失败",
      });
      return;
    }
    const result = await adapter.sendCommand(connection, {
      command: "role_getroleinfo",
      timeoutMs: 5000,
    });
    if (!result.ok || result.command !== "role_getroleinfo") {
      const commandError =
        result.errorMessage && SAFE_COMMAND_ERRORS.has(result.errorMessage)
          ? result.errorMessage
          : "指令返回异常";
      onDiagnostic?.({
        stage: "command",
        expectedServerId: serverId,
        commandError,
        label: commandError,
      });
      return;
    }
    let gameRoleId: string | undefined;
    try {
      gameRoleId = readProfileRoleId(result.data);
    } catch (error) {
      const conflict = error instanceof GameResponseError;
      onDiagnostic?.({
        stage: conflict ? "role_id_conflict" : "role_id_parse",
        expectedServerId: serverId,
        label: conflict ? "角色ID字段冲突" : "角色ID字段解析失败",
      });
      return;
    }
    if (!gameRoleId) {
      onDiagnostic?.({
        stage: "role_id_missing",
        expectedServerId: serverId,
        label: "返回数据缺少角色ID",
      });
    }
    try {
      checkProfileServer(result.data, serverId, Boolean(gameRoleId));
    } catch {
      const { actual } = describeServerMismatch(result.data, serverId);
      onDiagnostic?.({
        stage: "server_check",
        expectedServerId: serverId,
        actualServerId: actual,
        label: `区服校验不一致（期望 ${serverId}，实际 ${actual ?? "异常"}）`,
      });
      return;
    }
    return {
      gameRoleId,
      avatarUrl: readAvatarUrl(result.data),
    };
  } catch {
    // Keep the upstream error and any returned profile out of the API response.
    return;
  } finally {
    await adapter.disconnect(connection);
  }
}

function text(body: Buffer) {
  return body.toString("utf8");
}

/** Ask WeChat for a new login QR code and extract its polling UUID. */
export async function createQrCode(
  transport: WechatTransport = secureTransport,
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
  transport: WechatTransport,
  uuid: string,
): Promise<QrPoll> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(uuid)) throw upstreamError();
  const url = new URL(WX_ORIGIN + "/connect/l/qrconnect");
  url.searchParams.set("uuid", uuid);
  url.searchParams.set("f", "url");
  url.searchParams.set("_", String(Date.now()));
  let response: Awaited<ReturnType<WechatTransport>>;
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
    if (error instanceof WechatTimeoutError) return { status: "pending" };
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
  transport: WechatTransport,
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
  url.searchParams.set("packageName", "com.hortorgames.xyzw");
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
      error instanceof WechatTimeoutError ? "timeout" : "connection",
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

export function accountBin(
  combUser: Record<string, unknown>,
  serverId: number | null,
) {
  return pack(
    bon.encode({
      platform: "hortor",
      platformExt: "mix",
      info: combUser,
      scene: 0,
      referrerInfo: "",
      serverId,
    }),
    true,
  );
}

export class GameResponseError extends ApiError {
  constructor(reason: "format" | "rejected" | "fields") {
    const messages = {
      format: "无法解析游戏服响应，请稍后重试。",
      rejected: "游戏服拒绝了本次请求，请重新扫码。",
      fields: "游戏服返回的数据不完整，请稍后重试。",
    };
    super(502, "PROTOCOL_ERROR", messages[reason]);
  }
}

function decodeGameBin<S extends z.ZodType>(
  body: Buffer,
  schema: S,
  kind: "login" | "serverList",
): z.output<S> {
  let frame: ReturnType<typeof decodeLoginFrame>;
  try {
    frame = decodeLoginFrame(body, MAX_GAME_BIN, kind);
  } catch {
    throw new GameResponseError("format");
  }
  if (frame.terminal || (frame.code ?? 0) !== 0)
    throw new GameResponseError("rejected");
  const result = schema.safeParse(frame.body);
  if (!result.success) throw new GameResponseError("fields");
  return result.data;
}

/** Read the account's role list from the game login service. */
export async function listGameRoles(
  transport: WechatTransport,
  combUser: Record<string, unknown>,
): Promise<DirectRole[]> {
  const url = new URL(
    "https://xxz-xyzw.hortorgames.com/login/serverlist?_seq=3",
  );
  const response = await transport({
    url,
    method: "POST",
    allowHosts: GAME_HOSTS,
    headers: {
      "user-agent": HORTOR_UA,
      accept: "application/octet-stream",
      "content-type": "application/octet-stream",
    },
    body: accountBin(combUser, null),
    maxBytes: MAX_GAME_BIN,
    timeoutMs: 8000,
    redirects: 0,
  }).catch(() => {
    throw upstreamError();
  });
  if (response.status !== 200) throw upstreamError();
  const { roles: entries } = decodeGameBin(
    response.body,
    serverList,
    "serverList",
  );
  const roles = new Map<string, DirectRole>();
  for (const [key, entry] of Object.entries(entries)) {
    const parsed = gameRole.safeParse(entry);
    if (!parsed.success) continue;
    const id = parsed.data.roleId ?? parsed.data.id;
    if (!id) continue;
    if (
      parsed.data.roleId &&
      parsed.data.id &&
      parsed.data.roleId !== parsed.data.id
    )
      throw new GameResponseError("fields");
    const primary = parsed.data.name;
    const label =
      primary == null || (typeof primary === "string" && !primary.trim())
        ? parsed.data.roleName
        : primary;
    const name =
      AuthorizedRoleSchema.shape.name.safeParse(label).data ??
      `角色_${id.slice(0, 32)}`;
    const serverId = rosterServer(
      Array.isArray(entries) ? undefined : key,
      parsed.data,
    );
    if (serverId === undefined) continue;
    const server = `${(serverId % 1_000_000) - 27}服`;
    const previous = roles.get(id);
    if (previous && previous.serverId !== serverId)
      throw new GameResponseError("fields");
    if (!previous) {
      const role: DirectRole = { id, name, server, serverId };
      const power = rolePower.parse(parsed.data.power ?? parsed.data.combat);
      if (power !== undefined) role.power = power;
      roles.set(id, role);
    }
    // Truncation can hide the second candidate of an otherwise unique slot.
    if (roles.size > 100) throw new GameResponseError("fields");
  }
  return [...roles.values()];
}

/** Exchange one role's BIN for the WebSocket login token JSON. */
export async function roleLoginToken(
  transport: WechatTransport,
  bin: Buffer,
  serverId: number,
  expectedRoleId?: string,
  verify?: (
    login: string,
    returnedId?: string,
  ) => Promise<string | { roleId?: string; reason?: string } | undefined>,
): Promise<string> {
  if (!Number.isInteger(serverId) || serverId <= 0 || serverId > 1e9)
    throw upstreamError();
  const url = new URL("https://xxz-xyzw.hortorgames.com/login/authuser?_seq=1");
  const response = await transport({
    url,
    method: "POST",
    allowHosts: GAME_HOSTS,
    headers: {
      "user-agent": HORTOR_UA,
      accept: "application/octet-stream",
      "content-type": "application/octet-stream",
    },
    body: bin,
    maxBytes: MAX_GAME_BIN,
    timeoutMs: 8000,
    redirects: 0,
  }).catch(() => {
    throw upstreamError();
  });
  if (response.status !== 200) throw upstreamError();
  const decoded = decodeGameBin(response.body, fields, "login");
  checkLoginServer(decoded, serverId);
  if (
    ![
      decoded.roleToken,
      decoded.role_token,
      decoded.token,
      decoded.gameToken,
    ].some((value) => typeof value === "string" && value.trim())
  )
    throw new GameResponseError("fields");
  const now = Date.now();
  const token = JSON.stringify(
    {
      ...decoded,
      sessId: now * 100 + Math.floor(Math.random() * 100),
      connId: now + Math.floor(Math.random() * 10),
      isRestore: 0,
    },
    (_, value: unknown) => (typeof value === "bigint" ? String(value) : value),
  );
  if (token.length < 8 || token.length > 4096) throw upstreamError();
  if (expectedRoleId !== undefined) {
    let actual = readLoginRoleId(decoded);
    let verifyReason: string | undefined;
    if (actual !== expectedRoleId && verify) {
      const checked = await verify(token, actual);
      if (typeof checked === "string" || checked === undefined) {
        actual = checked;
      } else {
        actual = checked.roleId;
        verifyReason = checked.reason;
      }
    }
    if (actual !== expectedRoleId) {
      const slotName = ["基础位", "分号 1", "分号 2"][
        Math.floor(serverId / 1_000_000)
      ];
      const label = /^\d+$/.test(expectedRoleId)
        ? `角色 ${expectedRoleId}`
        : "所选角色";
      const reason = actual
        ? "游戏服返回了其他角色"
        : verifyReason
          ? `无法从游戏服核实当前角色（${verifyReason}）`
          : "无法从游戏服核实当前角色";
      throw new ApiError(
        502,
        "PROTOCOL_ERROR",
        `${label}（${slotName}）导入失败，${reason}，已取消本批导入。`,
      );
    }
  }
  return token;
}
