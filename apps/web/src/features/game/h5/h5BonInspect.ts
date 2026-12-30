import type { H5DebugFrameFormat } from "@xyzw/contracts";
import {
  buildTypeSkeleton,
  compactDebugValue,
  formatHexPreview,
  isPlainRecord,
  redactDebugValue,
  sanitizeDebugValue,
  toLocalBytes,
  type CompactDebugOptions,
} from "./h5DebugFormat";

export {
  buildTypeSkeleton,
  compactDebugValue,
  redactDebugValue,
  sanitizeDebugValue,
  type CompactDebugOptions,
};

const MAX_DECODE_BYTES = 8 * 1024 * 1024;
const MAX_BON_NODES = 200_000;
const MAX_BON_DEPTH = 64;
const MAX_BON_ITEMS = 65_536;
const MAX_NESTED_DECODE_DEPTH = 4;
const PX_MAGIC = 0x7078;
const PL_MAGIC = 0x706c;
const LZ4_MAGIC = 0x184d2204;

const ENVELOPE_META_KEYS = new Set([
  "cmd",
  "seq",
  "resp",
  "ack",
  "time",
  "code",
  "error",
  "body",
]);

const utf8Lenient = new TextDecoder("utf-8", { fatal: false });
const utf8Strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface DecodedH5CommandFrame {
  ok: true;
  format: Exclude<H5DebugFrameFormat, "binary">;
  compressed: boolean;
  byteLength: number;
  cmd: string | null;
  seq: number | null;
  resp: number | null;
  ack: number | null;
  packetTime: number | string | null;
  code: number | null;
  error: string | null;
  envelope: Record<string, unknown>;
  body: unknown;
  structure: unknown;
}

export interface FailedH5CommandFrame {
  ok: false;
  format: "binary";
  byteLength: number;
  reason: string;
  rawHexPreview: string;
}

export type InspectedH5CommandFrame =
  | DecodedH5CommandFrame
  | FailedH5CommandFrame;

function decompressLz4Frame(src: Uint8Array, limit = MAX_DECODE_BYTES): Uint8Array {
  if (src.length < 11) throw new RangeError("LZ4 frame too short");
  const view = new DataView(src.buffer, src.byteOffset, src.byteLength);
  if (view.getUint32(0, true) !== LZ4_MAGIC) {
    throw new RangeError("Invalid LZ4 magic");
  }
  const flags = src[4]!;
  const bd = src[5]!;
  if ((flags & 0xc3) !== 0x40 || (bd & 0x8f) !== 0 || bd < 0x40) {
    throw new RangeError("Unsupported LZ4 flags");
  }
  const blockMaxSize = 1 << (8 + 2 * (bd >> 4));
  let pos = 6;
  let declaredSize: number | undefined;
  if (flags & 8) {
    if (pos + 8 > src.length) throw new RangeError("Truncated LZ4 size");
    const lo = view.getUint32(pos, true);
    const hi = view.getUint32(pos + 4, true);
    const size = hi * 0x1_0000_0000 + lo;
    if (!Number.isSafeInteger(size) || size > limit) {
      throw new RangeError("LZ4 declared size exceeds limit");
    }
    declaredSize = size;
    pos += 8;
  }
  pos += 1; // Header checksum byte

  let out = new Uint8Array(Math.min(declaredSize ?? 65_536, limit));
  let written = 0;

  const ensureCapacity = (extra: number) => {
    const needed = written + extra;
    if (needed > limit) throw new RangeError("LZ4 output exceeds limit");
    if (needed <= out.length) return;
    const next = new Uint8Array(Math.min(limit, Math.max(needed, out.length * 2)));
    next.set(out.subarray(0, written));
    out = next;
  };

  while (pos + 4 <= src.length) {
    const header = view.getUint32(pos, true);
    pos += 4;
    if (header === 0) break;
    const blockLen = header & 0x7fffffff;
    const blockEnd = pos + blockLen;
    if (blockLen <= 0 || blockLen > blockMaxSize || blockEnd > src.length) {
      throw new RangeError("Invalid LZ4 block length");
    }
    if (header >>> 31) {
      ensureCapacity(blockLen);
      out.set(src.subarray(pos, blockEnd), written);
      written += blockLen;
      pos = blockEnd;
    } else {
      const readExtLen = (initial: number): number => {
        let total = initial;
        if (total !== 15) return total;
        while (pos < blockEnd) {
          const byte = src[pos++]!;
          total += byte;
          if (byte !== 255) return total;
        }
        throw new RangeError("Truncated LZ4 length");
      };
      while (pos < blockEnd) {
        const token = src[pos++]!;
        const literalLen = readExtLen(token >> 4);
        if (pos + literalLen > blockEnd) throw new RangeError("Truncated LZ4 literal");
        ensureCapacity(literalLen);
        out.set(src.subarray(pos, pos + literalLen), written);
        written += literalLen;
        pos += literalLen;
        if (pos >= blockEnd) break;
        if (pos + 2 > blockEnd) throw new RangeError("Truncated LZ4 offset");
        const offset = src[pos]! | (src[pos + 1]! << 8);
        pos += 2;
        if (offset <= 0 || offset > written) throw new RangeError("Invalid LZ4 offset");
        const matchLen = readExtLen(token & 15) + 4;
        ensureCapacity(matchLen);
        for (let i = 0; i < matchLen; i++) {
          out[written] = out[written - offset]!;
          written += 1;
        }
      }
    }
    if (flags & 16) pos += 4; // Block checksum
  }

  return out.subarray(0, written);
}

function hasPxOrPlMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  const magic = (bytes[0]! << 8) | bytes[1]!;
  return magic === PX_MAGIC || magic === PL_MAGIC;
}

function unpackEnvelope(input: Uint8Array): {
  bytes: Uint8Array;
  compressed: boolean;
  format: "px" | "pl";
} {
  const local = new Uint8Array(input);
  if (local.length < 5 || local.length > MAX_DECODE_BYTES + 65_536) {
    throw new RangeError("Invalid packet size");
  }
  const magic = (local[0]! << 8) | local[1]!;
  if (magic !== PX_MAGIC && magic !== PL_MAGIC) {
    throw new RangeError("Not a PX/PL game packet");
  }
  const compressed = magic === PL_MAGIC;
  const buf = local;
  let mask = 0;
  for (let i = 0; i < 8; i++) {
    const pos = i < 4 ? 3 : 2;
    const shift = 2 * (i % 4);
    mask |= ((buf[pos]! >> shift) & 1) << i;
  }
  const start = compressed ? 0 : 4;
  const end = compressed ? Math.min(100, buf.length) : buf.length;
  for (let i = start; i < end; i++) {
    buf[i] = buf[i]! ^ mask;
  }
  if (!compressed) {
    return { bytes: buf.subarray(4), compressed: false, format: "px" };
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  view.setUint32(0, LZ4_MAGIC, true);
  return { bytes: decompressLz4Frame(buf), compressed: true, format: "pl" };
}

function decodeBon(bytes: Uint8Array, options?: { strict?: boolean }): unknown {
  const strict = options?.strict === true;
  const decoder = strict ? utf8Strict : utf8Lenient;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let nodes = 0;
  const strings: string[] = [];

  const take = (n: number): number => {
    if (offset + n > bytes.length) throw new RangeError("Unexpected BON EOF");
    const start = offset;
    offset += n;
    return start;
  };

  const readVarLen = (max = MAX_DECODE_BYTES): number => {
    let result = 0;
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = bytes[take(1)]!;
      if (shift === 28 && (b & 0xf0) !== 0) {
        throw new RangeError("BON varint overflow");
      }
      result += (b & 127) * 2 ** shift;
      if (result > max) throw new RangeError("BON length exceeds limit");
      if (b < 128) return result;
    }
    throw new RangeError("Invalid BON varint");
  };

  const readValue = (depth: number): unknown => {
    if (depth > MAX_BON_DEPTH) throw new RangeError("BON depth exceeded");
    if (++nodes > MAX_BON_NODES) throw new RangeError("BON nodes exceeded");
    const tag = bytes[take(1)]!;
    switch (tag) {
      case 0:
        return null;
      case 1:
        return view.getInt32(take(4), true);
      case 2: {
        const bi = view.getBigInt64(take(8), true);
        const asNum = Number(bi);
        return Number.isSafeInteger(asNum) ? asNum : bi;
      }
      case 3: {
        const n = view.getFloat32(take(4), true);
        if (strict && !Number.isFinite(n)) throw new RangeError("Non-finite BON float32");
        return n;
      }
      case 4: {
        const n = view.getFloat64(take(8), true);
        if (strict && !Number.isFinite(n)) throw new RangeError("Non-finite BON float64");
        return n;
      }
      case 5: {
        const len = readVarLen();
        const start = take(len);
        const str = decoder.decode(bytes.subarray(start, start + len));
        strings.push(str);
        return str;
      }
      case 6: {
        const b = bytes[take(1)]!;
        if (strict && b > 1) throw new RangeError("Invalid BON boolean");
        return b === 1;
      }
      case 7: {
        const len = readVarLen();
        const start = take(len);
        return new Uint8Array(bytes.subarray(start, start + len));
      }
      case 8: {
        const count = readVarLen(MAX_BON_ITEMS);
        const obj: Record<string, unknown> = {};
        for (let i = 0; i < count; i++) {
          const rawKey = readValue(depth + 1);
          if (
            strict &&
            typeof rawKey !== "string" &&
            typeof rawKey !== "number" &&
            typeof rawKey !== "bigint"
          ) {
            throw new RangeError("Invalid BON map key");
          }
          const key = String(rawKey);
          const val = readValue(depth + 1);
          if (key !== "__proto__" && key !== "constructor" && key !== "prototype") {
            obj[key] = val;
          }
        }
        return obj;
      }
      case 9: {
        const count = readVarLen(MAX_BON_ITEMS);
        const arr: unknown[] = [];
        for (let i = 0; i < count; i++) {
          arr.push(readValue(depth + 1));
        }
        return arr;
      }
      case 10: {
        const ms = Number(view.getBigInt64(take(8), true));
        if (!Number.isFinite(ms)) {
          if (strict) throw new RangeError("Invalid BON date");
          return null;
        }
        const date = new Date(ms);
        if (!Number.isFinite(date.getTime())) {
          if (strict) throw new RangeError("Invalid BON date");
          return null;
        }
        return date.toISOString();
      }
      case 99: {
        const idx = readVarLen(MAX_BON_NODES);
        const ref = strings[idx];
        if (ref === undefined) {
          if (strict) throw new RangeError("Invalid BON string ref");
          return `[invalid_str_ref:#${idx}]`;
        }
        return ref;
      }
      default:
        throw new RangeError(`Unknown BON tag ${tag}`);
    }
  };

  const result = readValue(0);
  if (strict && offset !== bytes.length) {
    throw new RangeError("Trailing BON bytes");
  }
  return result;
}

function tryDecodeJsonBytes(bytes: Uint8Array): { ok: true; value: unknown } | { ok: false } {
  if (bytes.length === 0) return { ok: false };
  const first = bytes[0]!;
  if (first !== 0x7b && first !== 0x5b) return { ok: false };
  try {
    const text = utf8Strict.decode(bytes);
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

function tryDecodeNestedBinary(
  bytes: Uint8Array,
  depth: number,
  allowPrimitiveBon: boolean,
): { decoded: true; value: unknown } | { decoded: false } {
  if (depth >= MAX_NESTED_DECODE_DEPTH || bytes.byteLength === 0) {
    return { decoded: false };
  }

  if (hasPxOrPlMagic(bytes)) {
    try {
      const { bytes: unpacked } = unpackEnvelope(bytes);
      try {
        const bonVal = decodeBon(unpacked, { strict: true });
        return { decoded: true, value: resolveNestedBinaries(bonVal, depth + 1) };
      } catch {
        const jsonVal = tryDecodeJsonBytes(unpacked);
        if (jsonVal.ok) {
          return { decoded: true, value: jsonVal.value };
        }
      }
    } catch {
      // Fall through to raw BON / JSON checks.
    }
  }

  const first = bytes[0]!;
  if (allowPrimitiveBon || first === 8 || first === 9) {
    try {
      const bonVal = decodeBon(bytes, { strict: true });
      return { decoded: true, value: resolveNestedBinaries(bonVal, depth + 1) };
    } catch {
      // Fall through to JSON check.
    }
  }

  const jsonVal = tryDecodeJsonBytes(bytes);
  if (jsonVal.ok) {
    return { decoded: true, value: jsonVal.value };
  }

  return { decoded: false };
}

function resolveNestedBinaries(value: unknown, depth: number): unknown {
  if (depth >= MAX_NESTED_DECODE_DEPTH || value === null || value === undefined) {
    return value;
  }
  const rawBytes = toLocalBytes(value);
  if (rawBytes) {
    const nested = tryDecodeNestedBinary(rawBytes, depth, false);
    return nested.decoded ? nested.value : rawBytes;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = resolveNestedBinaries(item, depth);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? out : value;
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      out[k] = resolveNestedBinaries(v, depth);
    }
    return out;
  }
  return value;
}

function normalizePacketTime(value: unknown): number | string | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" && value.length > 0 && value.length <= 64) {
    return value;
  }
  return null;
}

function toSafeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function buildDecodedFrame(
  outer: unknown,
  meta: {
    format: Exclude<H5DebugFrameFormat, "binary">;
    compressed: boolean;
    byteLength: number;
  },
): DecodedH5CommandFrame {
  if (!isPlainRecord(outer)) {
    const resolved = resolveNestedBinaries(outer, 0);
    const body = redactDebugValue(resolved);
    return {
      ok: true,
      format: meta.format,
      compressed: meta.compressed,
      byteLength: meta.byteLength,
      cmd: null,
      seq: null,
      resp: null,
      ack: null,
      packetTime: null,
      code: null,
      error: null,
      envelope: { value: body },
      body,
      structure: buildTypeSkeleton(resolved),
    };
  }

  const packet = outer;
  let decodedBody: unknown;
  const hasBodyField = Object.prototype.hasOwnProperty.call(packet, "body");
  if (hasBodyField) {
    const bodyBytes = toLocalBytes(packet.body);
    if (bodyBytes) {
      if (bodyBytes.byteLength === 0) {
        decodedBody = {};
      } else {
        const nested = tryDecodeNestedBinary(bodyBytes, 0, true);
        decodedBody = nested.decoded
          ? nested.value
          : `<raw body ${bodyBytes.byteLength} bytes, hex: ${formatHexPreview(bodyBytes, 16)}>`;
      }
    } else {
      decodedBody = resolveNestedBinaries(packet.body, 0);
    }
  } else {
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(packet)) {
      if (!ENVELOPE_META_KEYS.has(k)) {
        extra[k] = resolveNestedBinaries(v, 0);
      }
    }
    decodedBody = Object.keys(extra).length > 0 ? extra : {};
  }

  const mergedEnvelope: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(packet)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    mergedEnvelope[k] = k === "body" ? decodedBody : resolveNestedBinaries(v, 0);
  }

  const safeError =
    typeof packet.error === "string"
      ? packet.error.length > 200
        ? `${packet.error.slice(0, 200)}…`
        : packet.error
      : null;

  const redactedBody = redactDebugValue(decodedBody);
  const redactedEnvelope = redactDebugValue(mergedEnvelope) as Record<
    string,
    unknown
  >;

  return {
    ok: true,
    format: meta.format,
    compressed: meta.compressed,
    byteLength: meta.byteLength,
    cmd: typeof packet.cmd === "string" ? packet.cmd : null,
    seq: toSafeInt(packet.seq),
    resp: toSafeInt(packet.resp),
    ack: toSafeInt(packet.ack),
    packetTime: normalizePacketTime(packet.time),
    code: toSafeInt(packet.code),
    error: safeError,
    envelope: redactedEnvelope,
    body: redactedBody,
    structure: buildTypeSkeleton(decodedBody),
  };
}

export function inspectH5CommandBytes(
  bytes: Uint8Array,
  options?: { text?: string },
): InspectedH5CommandFrame {
  if (options?.text !== undefined) {
    const text = options.text;
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        return buildDecodedFrame(parsed, {
          format: "json",
          compressed: false,
          byteLength: bytes.byteLength,
        });
      } catch {
        // Fall through to plain text frame.
      }
    }
    return buildDecodedFrame(text, {
      format: "text",
      compressed: false,
      byteLength: bytes.byteLength,
    });
  }

  try {
    if (hasPxOrPlMagic(bytes)) {
      const { bytes: unpacked, compressed, format } = unpackEnvelope(bytes);
      const outer = decodeBon(unpacked, { strict: false });
      return buildDecodedFrame(outer, {
        format,
        compressed,
        byteLength: bytes.byteLength,
      });
    }

    if (bytes.byteLength >= 2 && bytes[0] === 8) {
      const outer = decodeBon(bytes, { strict: true });
      return buildDecodedFrame(outer, {
        format: "bon",
        compressed: false,
        byteLength: bytes.byteLength,
      });
    }

    const jsonFrame = tryDecodeJsonBytes(bytes);
    if (jsonFrame.ok) {
      return buildDecodedFrame(jsonFrame.value, {
        format: "json",
        compressed: false,
        byteLength: bytes.byteLength,
      });
    }

    throw new RangeError("Not a PX/PL/BON/JSON game packet");
  } catch (err) {
    return {
      ok: false,
      format: "binary",
      byteLength: bytes.byteLength,
      reason: err instanceof Error ? err.message : "解码失败",
      rawHexPreview: formatHexPreview(bytes, 32),
    };
  }
}
