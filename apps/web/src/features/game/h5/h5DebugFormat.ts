import type { InspectedH5CommandFrame } from "./h5BonInspect";

const MAX_BON_DEPTH = 64;
const MAX_SKELETON_ARRAY_SAMPLES = 16;
const MAX_SKELETON_DEPTH = 12;
const MAX_SKELETON_KEYS = 120;
const EXCLUDED_CMDS_STORAGE_KEY = "xyzw:h5-debug-excluded-cmds";

export const SENSITIVE_KEY_RE =
  /token|secret|password|cookie|session|auth|grant|sign(?!up|in)|openid|unionid|combuser|credential|accesskey|private|jwt|csrf/i;

export interface CompactDebugOptions {
  maxDepth?: number;
  maxArrayItems?: number;
  maxObjectKeys?: number;
  maxStringLen?: number;
  maxNodes?: number;
}

export interface CapturedCommand {
  id: number;
  dir: "out" | "in";
  at: number;
  url: string;
  frame: InspectedH5CommandFrame;
}

export function formatHexPreview(bytes: Uint8Array, maxBytes = 16): string {
  const slice = bytes.subarray(0, Math.min(bytes.length, maxBytes));
  const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join(" ");
  return bytes.length > maxBytes ? `${hex} …` : hex;
}

export function toLocalBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !ArrayBuffer.isView(value)
  );
}

/**
 * Redacts all sensitive keys while keeping full structure and values intact
 * for local debugging in the browser.
 */
export function redactDebugValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_BON_DEPTH) return "[MAX_DEPTH]";
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (typeof value === "boolean" || typeof value === "string") return value;
  const rawBytes = toLocalBytes(value);
  if (rawBytes) {
    if (rawBytes.byteLength === 0) return "<Uint8Array(0 bytes)>";
    return `<Uint8Array(${rawBytes.byteLength} bytes, hex: ${formatHexPreview(rawBytes, 16)})>`;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactDebugValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      out[key] = SENSITIVE_KEY_RE.test(key)
        ? "[REDACTED]"
        : redactDebugValue(val, depth + 1);
    }
    return out;
  }
  return String(value);
}

/**
 * Bounded compaction for remote sync / persistence only (keeps all redaction intact).
 */
export function compactDebugValue(
  value: unknown,
  options?: CompactDebugOptions,
  depth = 0,
  budget: { nodes: number } = { nodes: 0 },
): unknown {
  const maxDepth = options?.maxDepth ?? 20;
  const maxArrayItems = options?.maxArrayItems ?? 200;
  const maxObjectKeys = options?.maxObjectKeys ?? 400;
  const maxStringLen = options?.maxStringLen ?? 4000;
  const maxNodes = options?.maxNodes ?? 14_000;

  if (value === null || value === undefined) return value ?? null;
  if (++budget.nodes > maxNodes) return "[max-nodes]";
  if (depth > maxDepth) return "[MAX_DEPTH]";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    return value.length > maxStringLen
      ? `${value.slice(0, maxStringLen)}…(${value.length} chars)`
      : value;
  }
  const rawBytes = toLocalBytes(value);
  if (rawBytes) {
    if (rawBytes.byteLength === 0) return "<Uint8Array(0 bytes)>";
    return `<Uint8Array(${rawBytes.byteLength} bytes, hex: ${formatHexPreview(rawBytes, 16)})>`;
  }
  if (Array.isArray(value)) {
    const head = value
      .slice(0, maxArrayItems)
      .map((item) => compactDebugValue(item, options, depth + 1, budget));
    if (value.length > maxArrayItems) {
      head.push(`…(+${value.length - maxArrayItems} more items)`);
    }
    return head;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, val] of entries.slice(0, maxObjectKeys)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      out[key] = SENSITIVE_KEY_RE.test(key)
        ? "[REDACTED]"
        : compactDebugValue(val, options, depth + 1, budget);
    }
    if (entries.length > maxObjectKeys) {
      out.__truncatedKeys = `(+${entries.length - maxObjectKeys} more keys)`;
    }
    return out;
  }
  return String(value);
}

/** Backward-compatible alias that redacts without truncating local debug payloads. */
export const sanitizeDebugValue = redactDebugValue;

function skeletonPrimitiveTag(skeleton: unknown): string {
  if (typeof skeleton !== "string") {
    return isPlainRecord(skeleton) && typeof skeleton.__type === "string"
      ? skeleton.__type
      : "object";
  }
  const idx = skeleton.indexOf("(");
  return idx > 0 ? skeleton.slice(0, idx) : skeleton;
}

function mergeSkeletonValues(samples: unknown[]): unknown {
  if (samples.length === 0) return "unknown";
  if (samples.length === 1) return samples[0];

  const allPlainObjects = samples.every(
    (s) => isPlainRecord(s) && typeof s.__type !== "string",
  );
  if (allPlainObjects) {
    const records = samples as Array<Record<string, unknown>>;
    const keyCounts = new Map<string, number>();
    const keyValues = new Map<string, unknown[]>();
    for (const rec of records) {
      for (const [k, v] of Object.entries(rec)) {
        if (k === "__more") continue;
        keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
        const list = keyValues.get(k) ?? [];
        list.push(v);
        keyValues.set(k, list);
      }
    }
    const merged: Record<string, unknown> = {};
    let added = 0;
    for (const [k, values] of keyValues) {
      if (added >= MAX_SKELETON_KEYS) {
        merged.__more = `+${keyValues.size - MAX_SKELETON_KEYS} keys`;
        break;
      }
      const optional = (keyCounts.get(k) ?? 0) < records.length;
      merged[optional ? `${k}?` : k] = mergeSkeletonValues(values);
      added++;
    }
    return merged;
  }

  const unique: string[] = [];
  for (const s of samples) {
    const label = typeof s === "string" ? s : skeletonPrimitiveTag(s);
    if (!unique.includes(label)) unique.push(label);
  }
  if (unique.length === 1) return samples[0];
  const tags: string[] = [];
  for (const s of samples) {
    const tag = skeletonPrimitiveTag(s);
    if (!tags.includes(tag)) tags.push(tag);
  }
  return tags.length === 1 ? samples[0] : tags.slice(0, 4).join(" | ");
}

export function buildTypeSkeleton(value: unknown, depth = 0): unknown {
  if (depth > MAX_SKELETON_DEPTH) return "…";
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "boolean") return `bool(${value})`;
  if (typeof value === "bigint") return `bigint(${value.toString()})`;
  if (typeof value === "number") {
    return Number.isInteger(value) ? `int(${value})` : `float(${value})`;
  }
  if (typeof value === "string") {
    return value.length > 48
      ? `string(len=${value.length})`
      : `string(${JSON.stringify(value)})`;
  }
  const rawBytes = toLocalBytes(value);
  if (rawBytes) {
    return `bytes(${rawBytes.byteLength})`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "array(0)";
    const sampled = value
      .slice(0, MAX_SKELETON_ARRAY_SAMPLES)
      .map((item) => buildTypeSkeleton(item, depth + 1));
    return {
      __type: `array(${value.length})`,
      sample: mergeSkeletonValues(sampled),
    };
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const out: Record<string, unknown> = {};
    for (const [key, val] of entries.slice(0, MAX_SKELETON_KEYS)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      out[key] = SENSITIVE_KEY_RE.test(key)
        ? "[REDACTED]"
        : buildTypeSkeleton(val, depth + 1);
    }
    if (entries.length > MAX_SKELETON_KEYS) {
      out.__more = `+${entries.length - MAX_SKELETON_KEYS} keys`;
    }
    return out;
  }
  return typeof value;
}

export function loadExcludedCommands(): string[] {
  try {
    const raw = window.localStorage.getItem(EXCLUDED_CMDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .slice(0, 100);
  } catch {
    return [];
  }
}

export function saveExcludedCommands(cmds: string[]): void {
  try {
    if (cmds.length === 0) {
      window.localStorage.removeItem(EXCLUDED_CMDS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(EXCLUDED_CMDS_STORAGE_KEY, JSON.stringify(cmds));
    }
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
}

export function formatClock(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function formatExportRecord(item: CapturedCommand) {
  if (!item.frame.ok) {
    return {
      time: formatClock(item.at),
      dir: item.dir,
      url: item.url,
      format: item.frame.format,
      byteLength: item.frame.byteLength,
      decodeError: item.frame.reason,
      rawHexPreview: item.frame.rawHexPreview,
    };
  }
  return {
    time: formatClock(item.at),
    dir: item.dir,
    format: item.frame.format,
    cmd: item.frame.cmd,
    seq: item.frame.seq,
    resp: item.frame.resp,
    ack: item.frame.ack,
    packetTime: item.frame.packetTime,
    code: item.frame.code,
    error: item.frame.error,
    compressed: item.frame.compressed,
    byteLength: item.frame.byteLength,
    envelope: item.frame.envelope,
    structure: item.frame.structure,
    body: item.frame.body,
  };
}

export function buildPairingMap(records: CapturedCommand[]): Map<number, number> {
  const pairs = new Map<number, number>();
  const outBySeq = new Map<number, CapturedCommand[]>();
  const inByResp = new Map<number, CapturedCommand[]>();

  for (const item of records) {
    if (!item.frame.ok) continue;
    if (item.dir === "out" && item.frame.seq !== null && item.frame.seq > 0) {
      const list = outBySeq.get(item.frame.seq) ?? [];
      list.push(item);
      outBySeq.set(item.frame.seq, list);
    } else if (
      item.dir === "in" &&
      item.frame.resp !== null &&
      item.frame.resp > 0
    ) {
      const list = inByResp.get(item.frame.resp) ?? [];
      list.push(item);
      inByResp.set(item.frame.resp, list);
    }
  }

  for (const [seq, outs] of outBySeq) {
    const ins = inByResp.get(seq);
    if (!ins || ins.length === 0) continue;
    for (const outItem of outs) {
      let best: CapturedCommand | null = null;
      let bestDelta = Infinity;
      for (const inItem of ins) {
        const delta = Math.abs(inItem.at - outItem.at);
        if (inItem.at >= outItem.at - 2000 && delta < bestDelta) {
          best = inItem;
          bestDelta = delta;
        }
      }
      if (best) {
        pairs.set(outItem.id, best.id);
        if (!pairs.has(best.id)) pairs.set(best.id, outItem.id);
      }
    }
  }
  return pairs;
}

export function downloadJsonFile(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
