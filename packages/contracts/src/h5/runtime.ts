import { z } from "zod";
import { H5PreferenceContextSchema } from "./preferences.js";
import { H5CachedFilesSchema } from "./gameAssets.js";
import { BinParamsSchema, RoleSummarySchema } from "../workbench.js";

export const H5FeatureIdSchema = z
  .string()
  .regex(/^(d([1-9]|1[0-3])|f[1-5]|e[1-9])$/);
export const H5BundleParamsSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}\.js$/),
});
export const H5BundleSchema = z
  .string()
  .min(1)
  .max(512 * 1024)
  .describe("当前游戏壳成功取得运行时 context 后可读取的已发布预设脚本");
export const H5PresetSchema = z.strictObject({
  enabled: z
    .array(H5FeatureIdSchema)
    .max(27)
    .refine((a) => a.length === new Set(a).size),
});
export const H5StatusSchema = z.strictObject({
  state: z.enum(["ready", "paused", "busy"]),
});
export const H5IdentityQuerySchema = z
  .strictObject({
    binId: BinParamsSchema.shape.binId.optional(),
    candidateId: BinParamsSchema.shape.binId.optional(),
  })
  .refine((query) => !(query.binId && query.candidateId));
export type H5IdentityQuery = z.infer<typeof H5IdentityQuerySchema>;
export const H5IdentitySchema = z.strictObject({
  state: z.enum(["matched", "mismatch", "unverified", "missing"]),
  binId: BinParamsSchema.shape.binId.optional(),
  gameRoleId: z.string().min(1).max(128).optional(),
  serverId: z.int().positive().optional(),
  fileRoleId: z.string().min(1).max(128).optional(),
  fileServerId: z.int().positive().optional(),
});
export type H5Identity = z.infer<typeof H5IdentitySchema>;
export const H5LeaseSchema = z.strictObject({ leaseId: z.uuid() });
export type H5Lease = z.infer<typeof H5LeaseSchema>;
export const H5LaunchRequestSchema = H5PresetSchema.partial()
  .extend({ binId: BinParamsSchema.shape.binId.optional() })
  .refine((input) => input.enabled !== undefined || input.binId !== undefined)
  .nullish();
export const H5LaunchSchema = H5LeaseSchema.extend({
  expiresAt: z.iso.datetime(),
  role: RoleSummarySchema.pick({ id: true, name: true, server: true }).strict(),
  binId: BinParamsSchema.shape.binId,
});
export const H5ContextSchema = H5LaunchSchema.omit({ leaseId: true }).extend({
  preset: H5PresetSchema,
});
export type H5Context = z.infer<typeof H5ContextSchema>;
export const H5FrameEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    channel: z.literal("multi-game"),
    version: z.literal(1),
    scope: z.literal(""),
    type: z.literal("ready"),
  }),
  z.strictObject({
    channel: z.literal("multi-game"),
    version: z.literal(1),
    scope: z.literal(""),
    type: z.literal("fatal"),
    code: z.enum([
      "sdk-unavailable",
      "load-failed",
      "startup-timeout",
      "bridge-install-failed",
      "login-unavailable",
    ]),
  }),
]);
export type H5FrameEvent = z.infer<typeof H5FrameEventSchema>;
// The game shell in the reference client calls /api/h5/* directly. It stores
// expiresAt as epoch milliseconds and only accepts a { success, data } body.
export const H5RuntimeScriptSchema = H5BundleParamsSchema.shape.name.refine(
  (name) => H5FeatureIdSchema.safeParse(name.slice(0, -3)).success,
);
const runtimeScripts = z
  .array(H5RuntimeScriptSchema)
  .max(27)
  .refine((names) => new Set(names).size === names.length);
export const H5RuntimeSessionSchema = z.strictObject({
  cookieName: z.string().regex(/^XYFB_H5_[A-Za-z0-9_-]{16,128}$/),
  expiresAt: z.int().positive(),
  heartbeatIntervalSeconds: z.int().min(15).max(600),
  serverId: z.string().regex(/^(?:[1-9]\d{0,8}|1000000000)$/),
  scripts: runtimeScripts,
});
export type H5RuntimeSession = z.infer<typeof H5RuntimeSessionSchema>;
export const H5SessionBootstrapSchema = z.strictObject({
  type: z.literal("xyfb-h5-session-bootstrap"),
  session: H5RuntimeSessionSchema,
});
export type H5SessionBootstrap = z.infer<typeof H5SessionBootstrapSchema>;
export const H5FeatureFailureReasonSchema = z.enum([
  "not-found",
  "unauthorized",
  "conflict",
  "http-error",
  "network-error",
  "invalid-bundle",
  "runtime-error",
  "incompatible-build",
  "dependency-failed",
  "aborted",
]);
export type H5FeatureFailureReason = z.infer<
  typeof H5FeatureFailureReasonSchema
>;
export const H5FeatureFailureSchema = z.strictObject({
  name: H5RuntimeScriptSchema,
  reason: H5FeatureFailureReasonSchema,
});
export const H5ClientBuildSchema = z.string().regex(/^[0-9a-f]{64}$/);
const h5FeaturePlan = z.strictObject({
  requires: z.record(H5RuntimeScriptSchema, runtimeScripts),
  blocked: z.array(z.strictObject({
    name: H5RuntimeScriptSchema,
    reason: z.enum(["incompatible-build", "dependency-failed"]),
  })).max(27),
});
export type H5FeatureFailure = z.infer<typeof H5FeatureFailureSchema>;
export const H5FeaturesStatusEventSchema = z.strictObject({
  type: z.literal("xyfb-h5-features-status"),
  phase: z.enum(["idle", "loading", "settled"]),
  available: runtimeScripts,
  loaded: runtimeScripts,
  failed: z.array(H5FeatureFailureSchema).max(27),
});
export type H5FeaturesStatusEvent = z.infer<typeof H5FeaturesStatusEventSchema>;
export const H5RuntimeHeadersSchema = z.looseObject({
  "x-h5-cookie": z.string().regex(/^XYFB_H5_[A-Za-z0-9_-]{16,128}$/),
  "x-h5-device": z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
  "x-h5-client-build": H5ClientBuildSchema.optional(),
});
export const H5HeartbeatRequestSchema = z.strictObject({});
// The binary envelope is bounded at 8 MiB + 64 KiB. Repeating a capture
// for every quartet can overflow the RegExp stack on a valid large BIN.
const h5Base64 = z
  .string()
  .min(4)
  .max(4 * Math.ceil((8 * 1024 * 1024 + 65536) / 3))
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine((text) => text.length % 4 === 0);
export const H5AuthContextSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({
    accountBase64: h5Base64,
    filename: z.string().regex(/^[^/\\]+\.bin$/i).max(256),
    scripts: runtimeScripts,
    featurePlan: h5FeaturePlan.optional(),
    fileCache: H5CachedFilesSchema.optional(),
    preferences: H5PreferenceContextSchema.optional(),
    expiresAt: z.int().positive(),
  }),
});
export type H5AuthContext = z.infer<typeof H5AuthContextSchema>;
export const H5AuthHeartbeatSchema = z.strictObject({
  success: z.literal(true),
  data: z.strictObject({ expiresAt: z.int().positive() }),
});
export type H5AuthHeartbeat = z.infer<typeof H5AuthHeartbeatSchema>;
export const H5BinSchema = z
  .unknown()
  .refine(
    (value): value is Uint8Array =>
      value instanceof Uint8Array && value.byteLength > 4,
  )
  .meta({
    type: "string",
    format: "binary",
    description: "LX BIN 文件，按 application/octet-stream 读取",
  });
export const H5ClosedSchema = z.strictObject({ closed: z.literal(true) });

export const H5FeatureConflictsSchema = z
  .array(H5FeatureIdSchema)
  .max(26)
  .refine((ids) => new Set(ids).size === ids.length);
export const H5FeatureClientBuildsSchema = z
  .array(H5ClientBuildSchema)
  .min(1)
  .max(16)
  .refine((ids) => new Set(ids).size === ids.length);
export const H5FeaturesSchema = z
  .strictObject({
    items: z
      .array(
        z.strictObject({
          id: H5FeatureIdSchema,
          name: z.string().min(1).max(64),
          category: z.string().min(1).max(32),
          description: z.string().min(1).max(200).optional(),
          published: z.boolean(),
          version: z.string().min(1).max(64).optional(),
          conflictsWith: H5FeatureConflictsSchema.optional(),
          requires: H5FeatureConflictsSchema.optional(),
          clientBuilds: H5FeatureClientBuildsSchema.optional(),
        }),
      )
      .max(27),
  })
  .refine(({ items }) => {
    const ids = new Set(items.map((item) => item.id));
    const byId = new Map(items.map((item) => [item.id, item]));
    if (ids.size !== items.length || items.some((item) =>
      [...(item.conflictsWith ?? []), ...(item.requires ?? [])]
        .some((id) => id === item.id || !ids.has(id)),
    )) return false;
    for (const { id } of items) {
      const visited = new Set<string>();
      const pending = new Set<string>();
      function visit(dependency: string): boolean {
        if (pending.has(dependency)) return false;
        if (visited.has(dependency)) return true;
        pending.add(dependency);
        for (const next of byId.get(dependency)?.requires ?? []) {
          if (!visit(next)) return false;
        }
        pending.delete(dependency);
        visited.add(dependency);
        return true;
      }
      if (!visit(id) || [...visited].some((dependency) =>
        byId.get(dependency)?.conflictsWith?.some((other) => visited.has(other)),
      )) return false;
    }
    return true;
  });
