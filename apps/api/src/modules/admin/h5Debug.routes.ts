import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import * as c from "@xyzw/contracts";
import { iso } from "../../plugins/auth.js";
import { success } from "../../plugins/errorHandler.js";
import { response } from "../auth/auth.routes.js";

const MAX_RECORDS = 400;
const MAX_DEPTH = 20;
const MAX_ARRAY_ITEMS = 200;
const MAX_OBJECT_KEYS = 400;
const MAX_STRING_LEN = 4000;
const MAX_SANITIZE_NODES = 15_000;
const H5_DEBUG_POST_BODY_LIMIT = 1024 * 1024;

const SENSITIVE_KEY_RE =
  /token|secret|password|cookie|session|auth|grant|sign(?!up|in)|openid|unionid|combuser|credential|accesskey|private|jwt|csrf/i;

function sanitizeDebugUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const clean = raw.split(/[?#]/, 1)[0]?.trim();
  return clean ? clean.slice(0, 256) : undefined;
}

export function sanitizeDebugValue(
  value: unknown,
  depth = 0,
  budget: { nodes: number } = { nodes: 0 },
): unknown {
  if (value === null || value === undefined) return value;
  if (++budget.nodes > MAX_SANITIZE_NODES) return "[max-nodes]";
  if (typeof value === "boolean" || typeof value === "number") {
    return Number.isNaN(value) ? null : value;
  }
  if (typeof value === "string") {
    return value.length > MAX_STRING_LEN
      ? `${value.slice(0, MAX_STRING_LEN)}…(${value.length} chars)`
      : value;
  }
  if (depth >= MAX_DEPTH) return "[max-depth]";
  if (Array.isArray(value)) {
    const out = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeDebugValue(item, depth + 1, budget));
    if (value.length > MAX_ARRAY_ITEMS) {
      out.push(`(+${value.length - MAX_ARRAY_ITEMS} more)`);
    }
    return out;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value as Record<string, unknown>);
    for (const key of keys.slice(0, MAX_OBJECT_KEYS)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = sanitizeDebugValue(
          (value as Record<string, unknown>)[key],
          depth + 1,
          budget,
        );
      }
    }
    if (keys.length > MAX_OBJECT_KEYS) {
      out.__truncatedKeys = `(+${keys.length - MAX_OBJECT_KEYS} more keys)`;
    }
    return out;
  }
  return String(value);
}

function sanitizeDebugEnvelope(
  envelope: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!envelope) return undefined;
  const sanitized = sanitizeDebugValue(envelope);
  return sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : undefined;
}

function loadExistingCaptures(filePath: string | null): c.H5DebugCaptureRecord[] {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    const lines = readFileSync(filePath, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-MAX_RECORDS);
    const items: c.H5DebugCaptureRecord[] = [];
    for (const line of lines) {
      try {
        const parsed = c.H5DebugCaptureRecordSchema.safeParse(JSON.parse(line));
        if (parsed.success) items.push(parsed.data);
      } catch {
        // Ignore malformed lines
      }
    }
    return items;
  } catch {
    return [];
  }
}

function rewriteCaptureFile(
  filePath: string | null,
  records: c.H5DebugCaptureRecord[],
): void {
  if (!filePath) return;
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  const content =
    records.length > 0
      ? `${records.map((item) => JSON.stringify(item)).join("\n")}\n`
      : "";
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, filePath);
}

export function h5DebugRoutes(
  instance: FastifyInstance,
  dbPath: string,
) {
  const app = instance.withTypeProvider<ZodTypeProvider>();
  const basePath = "/api/v1/admin/h5-debug/captures";
  const headers = c.CsrfHeaderSchema.loose();
  const filePath =
    dbPath === ":memory:"
      ? null
      : join(dirname(resolve(dbPath)), "h5-debug-captures.jsonl");

  const buffer: c.H5DebugCaptureRecord[] = loadExistingCaptures(filePath);
  let fileLineCount = buffer.length;

  app.post(
    basePath,
    {
      bodyLimit: H5_DEBUG_POST_BODY_LIMIT,
      config: {
        admin: true,
        rateLimit: { max: 120, timeWindow: "1 minute" },
      },
      schema: {
        headers,
        body: c.AppendH5DebugCapturesRequestSchema,
        response: response(c.AppendH5DebugCapturesResponseSchema),
      },
    },
    async (req) => {
      const receivedAt = iso();
      const roleId = req.body.roleId ?? null;
      const appended: c.H5DebugCaptureRecord[] = [];

      for (const entry of req.body.entries) {
        const record: c.H5DebugCaptureRecord = {
          id: randomUUID(),
          receivedAt,
          roleId,
          capturedAt: entry.capturedAt,
          dir: entry.dir,
          ...(entry.format !== undefined ? { format: entry.format } : {}),
          cmd: entry.cmd ?? null,
          seq: entry.seq ?? null,
          resp: entry.resp ?? null,
          ...(entry.ack !== undefined ? { ack: entry.ack } : {}),
          ...(entry.packetTime !== undefined
            ? { packetTime: entry.packetTime }
            : {}),
          code: entry.code ?? null,
          error: entry.error ?? null,
          compressed: entry.compressed,
          byteLength: entry.byteLength,
          url: sanitizeDebugUrl(entry.url),
          decodeError: entry.decodeError ?? null,
          ...(entry.rawHexPreview !== undefined
            ? { rawHexPreview: entry.rawHexPreview }
            : {}),
          ...(entry.envelope !== undefined
            ? { envelope: sanitizeDebugEnvelope(entry.envelope) }
            : {}),
          structure:
            entry.structure !== undefined
              ? sanitizeDebugValue(entry.structure)
              : undefined,
          body:
            entry.body !== undefined
              ? sanitizeDebugValue(entry.body)
              : undefined,
        };
        buffer.push(record);
        appended.push(record);
      }

      if (buffer.length > MAX_RECORDS) {
        buffer.splice(0, buffer.length - MAX_RECORDS);
      }

      if (filePath && appended.length > 0) {
        mkdirSync(dirname(filePath), { recursive: true });
        fileLineCount += appended.length;
        if (fileLineCount > MAX_RECORDS + 50) {
          rewriteCaptureFile(filePath, buffer);
          fileLineCount = buffer.length;
        } else {
          appendFileSync(
            filePath,
            `${appended.map((item) => JSON.stringify(item)).join("\n")}\n`,
            { encoding: "utf8", mode: 0o600 },
          );
        }
      }

      return success(req, {
        accepted: appended.length,
        total: buffer.length,
      });
    },
  );

  app.get(
    basePath,
    {
      config: {
        admin: true,
        rateLimit: { max: 60, timeWindow: "1 minute" },
      },
      schema: {
        querystring: c.H5DebugCaptureListQuerySchema,
        response: response(c.H5DebugCaptureListResponseSchema),
      },
    },
    async (req) => {
      const limit = req.query.limit ?? 50;
      const cmdQuery = req.query.cmd?.toLowerCase();
      const dirFilter = req.query.dir;
      const textQuery = req.query.q?.toLowerCase();

      const matched: c.H5DebugCaptureRecord[] = [];
      for (let i = buffer.length - 1; i >= 0; i--) {
        const item = buffer[i]!;
        if (dirFilter && item.dir !== dirFilter) continue;
        if (cmdQuery && !(item.cmd ?? "").toLowerCase().includes(cmdQuery)) {
          continue;
        }
        if (textQuery) {
          const hay = [
            item.cmd ?? "",
            item.error ?? "",
            item.body !== undefined ? JSON.stringify(item.body) : "",
            item.envelope !== undefined ? JSON.stringify(item.envelope) : "",
          ]
            .join("\n")
            .toLowerCase();
          if (!hay.includes(textQuery)) continue;
        }
        matched.push(item);
        if (matched.length >= limit) break;
      }

      return success(req, {
        total: buffer.length,
        items: matched,
      });
    },
  );

  app.delete(
    basePath,
    {
      config: {
        admin: true,
        rateLimit: { max: 30, timeWindow: "1 minute" },
      },
      schema: {
        headers,
        response: response(c.ClearH5DebugCapturesResponseSchema),
      },
    },
    async (req) => {
      const cleared = buffer.length;
      buffer.length = 0;
      fileLineCount = 0;
      if (filePath) {
        rmSync(filePath, { force: true });
      }
      return success(req, { cleared });
    },
  );
}
