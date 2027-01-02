import { randomUUID } from "node:crypto";
import { AuthorizedRoleSchema, MAX_AUTHORIZED_ROLES } from "@xyzw/contracts";
import type { GameProtocolAdapter } from "@xyzw/shared";
import { bon, decodeLoginFrame, pack } from "@xyzw/protocol";
import { z } from "zod";
import { ApiError } from "../../plugins/errorHandler.js";
import { upstreamError } from "../../infrastructure/remote.js";
import { readAvatarUrl } from "../../core/avatar.js";
import type { HttpTransport } from "../../infrastructure/transport.js";
export {
  AccountExchangeError,
  createQrCode,
  exchangeLogin,
  pollQrCode,
  type QrPoll,
} from "./qrAuth.js";

const GAME_HOSTS = ["xxz-xyzw.hortorgames.com"] as const;

const HORTOR_UA =
  "Mozilla/5.0 (Linux; Android 12; 23117RK66C Build/V417IR; wv) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Version/4.0 Chrome/95.0.4638.74 Mobile Safari/537.36";

const MAX_GAME_BIN = 8 * 1024 * 1024;

export type DirectRole = {
  id: string;
  name: string;
  server: string;
  serverId: number;
  power?: number;
};

const fields = z.record(z.string(), z.unknown());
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
function isEmptyZeroValue(value: unknown) {
  return (
    value == null ||
    value === 0 ||
    value === 0n ||
    (typeof value === "string" && /^0*$/.test(value.trim()))
  );
}

const gameRole = z.object({
  roleId: z.unknown().optional(),
  id: z.unknown().optional(),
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
      .bigint()
      .positive()
      .max(1_000_000_000n)
      .transform(Number),
    z
      .string()
      .trim()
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
  if (!fields.success || isEmptyZeroValue(fields.data.serverId)) return;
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
      if (isEmptyZeroValue(value)) continue;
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
  constructor(reason: "format" | "rejected" | "fields" | "tooManyRoles") {
    const messages = {
      format: "无法解析游戏服响应，请稍后重试。",
      rejected: "游戏服拒绝了本次请求，请重新扫码。",
      fields: "游戏服返回的数据不完整，请稍后重试。",
      tooManyRoles: `当前账号下角色数量超过上限（${MAX_AUTHORIZED_ROLES}），暂不支持直接拉取。`,
    };
    super(502, "PROTOCOL_ERROR", messages[reason]);
  }
}

export type ServerListDiagnostic = {
  reason:
    | "transport"
    | "http_status"
    | "format"
    | "rejected"
    | "invalid_schema"
    | "role_id_conflict"
    | "duplicate_role_id"
    | "too_many_roles";
  httpStatus?: number;
  frameCode?: number;
  entryCount?: number;
  roleCount?: number;
  hasRolesKey?: boolean;
  rolesType?: string;
};

function decodeGameBin<S extends z.ZodType>(
  body: Buffer,
  schema: S,
  kind: "login" | "serverList",
  onFailure?: (detail: {
    reason: "format" | "rejected" | "invalid_schema";
    frameCode?: number;
    hasRolesKey?: boolean;
    rolesType?: string;
  }) => void,
): z.output<S> {
  let frame: ReturnType<typeof decodeLoginFrame>;
  try {
    frame = decodeLoginFrame(body, MAX_GAME_BIN, kind);
  } catch {
    onFailure?.({ reason: "format" });
    throw new GameResponseError("format");
  }
  if (frame.terminal || (frame.code ?? 0) !== 0) {
    onFailure?.({ reason: "rejected", frameCode: frame.code });
    throw new GameResponseError("rejected");
  }
  const result = schema.safeParse(frame.body);
  if (!result.success) {
    const obj =
      frame.body && typeof frame.body === "object"
        ? (frame.body as Record<string, unknown>)
        : undefined;
    const rawRoles = obj?.roles;
    onFailure?.({
      reason: "invalid_schema",
      frameCode: frame.code,
      hasRolesKey: obj ? Object.hasOwn(obj, "roles") : false,
      rolesType:
        rawRoles === null
          ? "null"
          : Array.isArray(rawRoles)
            ? "array"
            : typeof rawRoles,
    });
    throw new GameResponseError("fields");
  }
  return result.data;
}

/** Read the account's role list from the game login service. */
export async function listGameRoles(
  transport: HttpTransport,
  combUser: Record<string, unknown>,
  onDiagnostic?: (diag: ServerListDiagnostic) => void,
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
    onDiagnostic?.({ reason: "transport" });
    throw upstreamError();
  });
  if (response.status !== 200) {
    onDiagnostic?.({ reason: "http_status", httpStatus: response.status });
    throw upstreamError();
  }
  const { roles: entries } = decodeGameBin(
    response.body,
    serverList,
    "serverList",
    (detail) => onDiagnostic?.({ httpStatus: response.status, ...detail }),
  );
  const pairs = Object.entries(entries);
  const roles = new Map<string, DirectRole>();
  for (const [key, entry] of pairs) {
    const parsed = gameRole.safeParse(entry);
    if (!parsed.success) continue;
    const rawRoleId = isEmptyZeroValue(parsed.data.roleId)
      ? undefined
      : gameRoleId.safeParse(parsed.data.roleId);
    const rawId = isEmptyZeroValue(parsed.data.id)
      ? undefined
      : gameRoleId.safeParse(parsed.data.id);
    if (
      (rawRoleId && !rawRoleId.success) ||
      (rawId && !rawId.success)
    )
      continue;
    const primaryId = rawRoleId?.data;
    const fallbackId = rawId?.data;
    const id = primaryId ?? fallbackId;
    if (!id) continue;
    if (primaryId && fallbackId && primaryId !== fallbackId) {
      onDiagnostic?.({
        reason: "role_id_conflict",
        httpStatus: response.status,
        entryCount: pairs.length,
        roleCount: roles.size,
      });
      throw new GameResponseError("fields");
    }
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
    if (previous && previous.serverId !== serverId) {
      onDiagnostic?.({
        reason: "duplicate_role_id",
        httpStatus: response.status,
        entryCount: pairs.length,
        roleCount: roles.size,
      });
      throw new GameResponseError("fields");
    }
    if (!previous) {
      const role: DirectRole = { id, name, server, serverId };
      const power = rolePower.parse(parsed.data.power ?? parsed.data.combat);
      if (power !== undefined) role.power = power;
      roles.set(id, role);
    }
    // Truncation can hide the second candidate of an otherwise unique slot.
    if (roles.size > MAX_AUTHORIZED_ROLES) {
      onDiagnostic?.({
        reason: "too_many_roles",
        httpStatus: response.status,
        entryCount: pairs.length,
        roleCount: roles.size,
      });
      throw new GameResponseError("tooManyRoles");
    }
  }
  return [...roles.values()];
}

export type LoginTokenDiagnostic = {
  step: string;
  httpStatus?: number;
  frameCode?: number;
  tokenLength?: number;
  expectedServerId?: number;
  actualServerId?: number | null;
};

/** Exchange one role's BIN for the WebSocket login token JSON. */
export async function roleLoginToken(
  transport: HttpTransport,
  bin: Buffer,
  serverId: number,
  expectedRoleId?: string,
  verify?: (
    login: string,
    returnedId?: string,
  ) => Promise<string | { roleId?: string; reason?: string } | undefined>,
  options?: {
    allowMergedServer?: boolean;
    trustedStoredRoleId?: string;
    deferRoleVerify?: boolean;
    onDiagnostic?: (diag: LoginTokenDiagnostic) => void;
  },
): Promise<string> {
  let step = "invalid_server";
  let httpStatus: number | undefined;
  let frameCode: number | undefined;
  let tokenLength: number | undefined;
  let actualServerId: number | null | undefined;
  try {
    if (!Number.isInteger(serverId) || serverId <= 0 || serverId > 1e9)
      throw upstreamError();
    const url = new URL("https://xxz-xyzw.hortorgames.com/login/authuser?_seq=1");
    const headers = { "user-agent": HORTOR_UA, accept: "application/octet-stream", "content-type": "application/octet-stream" };
    step = "transport";
    const response = await transport({
      url, method: "POST", allowHosts: GAME_HOSTS, headers, body: bin, maxBytes: MAX_GAME_BIN, timeoutMs: 8000, redirects: 0,
    }).catch(() => {
      throw upstreamError();
    });
    httpStatus = response.status;
    step = "http_status";
    if (response.status !== 200) throw upstreamError();
    step = "decode_login";
    try {
      frameCode = decodeLoginFrame(response.body, MAX_GAME_BIN, "login").code;
    } catch { /* captured below if malformed */ }
    const decoded = decodeGameBin(response.body, fields, "login");
    step = "server_check";
    const loginRoleId =
      options?.allowMergedServer || expectedRoleId !== undefined
        ? readLoginRoleId(decoded)
        : undefined;
    const matchesTrustedAlias =
      !!options?.trustedStoredRoleId &&
      !!loginRoleId &&
      loginRoleId === options.trustedStoredRoleId;
    try {
      if (options?.allowMergedServer) {
        if (
          !verify &&
          loginRoleId &&
          expectedRoleId &&
          loginRoleId !== expectedRoleId &&
          !matchesTrustedAlias
        ) {
          step = "login_role_mismatch";
          throw new GameResponseError("fields");
        }
        const verifiedOrDeferred =
          expectedRoleId !== undefined &&
          (loginRoleId === expectedRoleId ||
            Boolean(verify) ||
            Boolean(options.deferRoleVerify));
        checkProfileServer(decoded, serverId, verifiedOrDeferred);
      } else checkLoginServer(decoded, serverId);
    } catch (error) {
      if (step === "server_check")
        actualServerId = describeServerMismatch(decoded, serverId).actual;
      throw error;
    }
    step = "missing_token";
    const hasToken = [
      decoded.roleToken,
      decoded.role_token,
      decoded.token,
      decoded.gameToken,
    ].some((value) => typeof value === "string" && value.trim());
    if (!hasToken) throw new GameResponseError("fields");
    step = "token_length";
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
    tokenLength = token.length;
    if (token.length < 8 || token.length > 4096) throw upstreamError();
    step = "verify_callback";
    if (expectedRoleId !== undefined) {
      let actual = loginRoleId;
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
      if (
        actual !== expectedRoleId &&
        !(matchesTrustedAlias && options?.deferRoleVerify)
      ) {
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
  } catch (err) {
    options?.onDiagnostic?.({
      step,
      httpStatus,
      frameCode,
      tokenLength,
      expectedServerId: serverId,
      ...(actualServerId !== undefined ? { actualServerId } : {}),
    });
    throw err;
  }
}
