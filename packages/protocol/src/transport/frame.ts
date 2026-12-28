import { z } from "zod";
import { bon, DataReader } from "../bon/codec.js";
import { pack, unpack } from "../bon/envelope.js";

const packet = z.object({
  cmd: z.string().max(128).optional(),
  seq: z.int().nonnegative().optional(),
  resp: z.int().nonnegative().optional(),
  code: z.int().optional(),
  error: z.string().max(4096).nullish(),
  body: z.instanceof(Uint8Array).optional(),
});
const loginPacket = packet.extend({
  body: z.unknown().optional(),
});
const serverFields = new Set(["roles"]);
const serverEnvelope = new Set([...Object.keys(loginPacket.shape), "roles"]);
const serverCatalogKeys = new Set([
  "roles",
  "serverList",
  "areaList",
  "deletedRoles",
  "roleCount",
]);
const otherLogin = (message?: string | null) =>
  /\b(?:kick(?:ed)?|other login|redirect)\b|重复登录|其他设备登录|异地登录|顶号/i.test(
    message ?? "",
  );

export function encodeFrame(value: unknown) {
  return pack(bon.encode(value), false);
}
export function decodeFrame(input: Uint8Array, limit: number) {
  return decodeMessage(unpack(input, limit));
}

// HTTP login endpoints can send a BON map directly. WS still requires PX/PL.
export function decodeLoginFrame(
  input: Uint8Array,
  limit: number,
  kind: "login" | "serverList" = "login",
) {
  const bytes = input[0] === 8 ? input : unpack(input, limit);
  if (input[0] === 8 && (!Number.isSafeInteger(limit) || input.length > limit))
    throw new RangeError("Oversized login packet");
  let sawRawCatalog = false;
  const raw =
    kind === "serverList"
      ? new DataReader(bytes).decodeServerList(serverEnvelope, (key) => {
          if (serverCatalogKeys.has(key)) sawRawCatalog = true;
        })
      : bon.decode(bytes);
  const parsed = loginPacket.parse(raw);
  const { error, body, ...message } = parsed;
  const fatal = message.cmd === "_sys/fatal" || (message.code ?? 0) < 0;
  if ((message.code ?? 0) !== 0 || fatal || message.cmd === "_sys/error") {
    const loginConflict = fatal && otherLogin(error);
    return { ...message, terminal: true, loginConflict, body: {} };
  }
  let sawCatalog = body == null ? sawRawCatalog : false;
  let decodedBody = body ?? raw;
  if (body instanceof Uint8Array) {
    decodedBody =
      kind === "serverList"
        ? new DataReader(body).decodeServerList(serverFields, (key) => {
            if (serverCatalogKeys.has(key)) sawCatalog = true;
          })
        : bon.decode(body);
  } else if (
    kind === "serverList" &&
    body !== undefined &&
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    !(body instanceof Date)
  ) {
    sawCatalog = Object.keys(body as Record<string, unknown>).some((key) =>
      serverCatalogKeys.has(key),
    );
  }
  if (
    kind === "serverList" &&
    sawCatalog &&
    decodedBody !== null &&
    typeof decodedBody === "object" &&
    !Array.isArray(decodedBody) &&
    !(decodedBody instanceof Date) &&
    !(decodedBody instanceof Uint8Array) &&
    (decodedBody as Record<string, unknown>).roles == null
  ) {
    decodedBody = { ...(decodedBody as Record<string, unknown>), roles: {} };
  }
  return {
    ...message,
    terminal: false,
    loginConflict: false,
    body: decodedBody,
  };
}

function decodeMessage(bytes: Uint8Array) {
  const { error, ...message } = packet.parse(bon.decode(bytes));
  const fatal = message.cmd === "_sys/fatal" || (message.code ?? 0) < 0;
  if (fatal || message.cmd === "_sys/error") {
    const loginConflict = otherLogin(error);
    // Only expose a category. The server's error text may contain credentials.
    const tokenExpired =
      !loginConflict &&
      /(?:token|令牌|凭证)[\s:_-]*(?:is\s+|has\s+)?(?:expired?\b|已?过期)|\bexpired[\s:_-]+(?:role[\s:_-]*)?token\b/i.test(
        error ?? "",
      );
    return {
      ...message,
      terminal: true,
      loginConflict,
      tokenExpired,
      body: {},
    };
  }
  return {
    ...message,
    terminal: false,
    loginConflict: false,
    tokenExpired: false,
    body: message.body?.length ? bon.decode(message.body) : {},
  };
}
