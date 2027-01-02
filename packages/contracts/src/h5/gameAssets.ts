import { z } from "zod";

export const GameAssetIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/);
export const GameAssetDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const GameAssetPathSchema = z
  .string()
  .max(256)
  .regex(
    /^(?:[a-zA-Z0-9_-]+\/){0,12}[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.(?:png|webp|jpe?g)$/,
  )
  .refine(
    (path) =>
      !/(?:^|[/.])(?:api|auth|bin|token|cookie|login|session|sdk|js|jsc|html|svg|wasm)(?:[/.]|$)/i.test(
        path,
      ),
  );
const version = GameAssetIdSchema;
const count = z.int().nonnegative();
export const GameAssetTargetSchema = z.strictObject({
  platform: version,
  build: version,
  manifestVersion: version,
});
export const GameAssetIndexRequestSchema = GameAssetTargetSchema.extend({
  revalidate: z.literal("1").optional(),
});
export const GameAssetVariantSchema = z.strictObject({
  format: z.enum(["ktx2"]),
  encoding: z.enum(["etc1s", "uastc"]),
  sha256: GameAssetDigestSchema,
  bytes: z
    .int()
    .positive()
    .max(16 * 1024 * 1024),
});
export type GameAssetVariant = z.infer<typeof GameAssetVariantSchema>;

export const GameAssetImageSchema = z
  .strictObject({
    path: GameAssetPathSchema,
    format: z.enum(["png", "webp", "jpeg"]),
    sha256: GameAssetDigestSchema,
    bytes: z
      .int()
      .positive()
      .max(16 * 1024 * 1024),
    variants: z
      .array(GameAssetVariantSchema)
      .max(2)
      .refine(
        (list) => new Set(list.map((v) => v.format)).size === list.length,
      )
      .optional(),
  })
  .refine(
    ({ path, format }) =>
      path.endsWith("." + format) ||
      (format === "jpeg" && path.endsWith(".jpg")),
  );
export const GameAssetBundleSchema = z.strictObject({
  name: GameAssetIdSchema,
  version,
  files: z.array(GameAssetImageSchema).max(20000),
});
export const GameAssetIndexSchema = GameAssetTargetSchema.extend({
  schemaVersion: z.literal(1),
  releaseId: GameAssetIdSchema,
  bundles: z.array(GameAssetBundleSchema).min(1).max(4096),
}).refine(({ bundles }) => {
  let total = 0;
  const names = new Set<string>();
  const variants = new Map<string, GameAssetVariant>();
  for (const bundle of bundles) {
    total += bundle.files.length;
    if (
      total > 20000 ||
      names.has(bundle.name) ||
      new Set(bundle.files.map((file) => file.path)).size !==
        bundle.files.length
    )
      return false;
    names.add(bundle.name);
    for (const file of bundle.files) {
      for (const variant of file.variants ?? []) {
        const known = variants.get(variant.sha256);
        if (known && (known.encoding !== variant.encoding || known.bytes !== variant.bytes))
          return false;
        variants.set(variant.sha256, variant);
      }
    }
  }
  return true;
});
export type GameAssetTarget = z.infer<typeof GameAssetTargetSchema>;
export type GameAssetImage = z.infer<typeof GameAssetImageSchema>;
export type GameAssetBundle = z.infer<typeof GameAssetBundleSchema>;
export type GameAssetIndex = z.infer<typeof GameAssetIndexSchema>;

export const GameAssetObjectParamsSchema = z
  .strictObject({
    prefix: z.string().regex(/^[0-9a-f]{2}$/),
    file: z.string().regex(/^[0-9a-f]{64}\.(?:png|webp|jpeg|ktx2)$/),
  })
  .refine(({ file, prefix }) => file.startsWith(prefix));
export function gameAssetObjectPath(
  file: Pick<GameAssetImage | GameAssetVariant, "sha256" | "format">,
) {
  return (
    "/game-assets/objects/" +
    file.sha256.slice(0, 2) +
    "/" +
    file.sha256 +
    "." +
    file.format
  );
}

// Call once per game window after the original bundle versions are known.
// A miss keeps the caller's original request, including any signed URL, intact.
export function createGameAssetLookup(
  index: GameAssetIndex,
  target: GameAssetTarget,
) {
  const compatible =
    index.platform === target.platform &&
    index.build === target.build &&
    index.manifestVersion === target.manifestVersion;
  const bundles = new Map(
    index.bundles.map((b) => [
      b.name,
      {
        version: b.version,
        files: new Map(b.files.map((file) => [file.path, file])),
      },
    ]),
  );
  return (name: string, version: string, path: string) => {
    const bundle = compatible ? bundles.get(name) : undefined;
    const file =
      bundle && version === bundle.version ? bundle.files.get(path) : undefined;
    return (
      file && {
        ...file,
        url: gameAssetObjectPath(file),
        variantUrls: file.variants?.map((variant) => ({
          ...variant,
          url: gameAssetObjectPath(variant),
        })),
      }
    );
  };
}

export const GameAssetReleaseParamsSchema = z.strictObject({
  releaseId: GameAssetIdSchema,
});
export const GameAssetImportSchema = z.strictObject({
  sourceId: GameAssetIdSchema,
});
export const GameAssetJobParamsSchema = z.strictObject({ jobId: z.uuid() });
export const GameAssetRevisionSchema = z.strictObject({ revision: count });
export const GameAssetChangeSchema = GameAssetRevisionSchema.extend({
  releaseId: GameAssetIdSchema,
});
export const GameAssetMappingSchema = GameAssetRevisionSchema.extend({
  enabled: z.boolean().optional(),
  variantsEnabled: z.boolean().optional(),
}).refine(
  (v) => v.enabled !== undefined || v.variantsEnabled !== undefined,
  "at least one toggle must be specified",
);
export const GameAssetVerifySchema = GameAssetReleaseParamsSchema.extend({
  repair: z.boolean(),
});
export const GameAssetCleanupRequestSchema = z.strictObject({
  planId: GameAssetDigestSchema,
});

export const GameAssetJobSchema = GameAssetJobParamsSchema.extend({
  operation: z.enum(["import", "verify", "repair", "sync"]),
  target: GameAssetIdSchema,
  state: z.enum(["running", "cancelling", "cancelled", "failed", "completed"]),
  reason: z
    .enum([
      "invalid",
      "unapproved",
      "capacity",
      "integrity",
      "conflict",
      "interrupted",
      "storage",
    ])
    .nullable(),
  completed: count,
  total: count,
  updatedAt: z.iso.datetime(),
});
export type GameAssetJob = z.infer<typeof GameAssetJobSchema>;
export const GameAssetReleaseSchema = GameAssetTargetSchema.extend({
  releaseId: GameAssetIdSchema,
  baseReleaseId: GameAssetIdSchema.nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  status: z.enum(["candidate", "published", "revoked"]),
  bundles: count,
  images: count,
  bytes: count,
  variantImages: count.default(0),
  variantBytes: count.default(0),
  offline: z.strictObject({ groups: count, variants: count, chains: count }),
});
export const GameAssetStateSchema = GameAssetRevisionSchema.extend({
  configured: z.boolean(),
  enabled: z.boolean(),
  variantsEnabled: z.boolean(),
  remoteSyncEnabled: z.boolean().default(false),
  ktx2Encoder: z.enum(["toktx", "basisu"]).nullable().default(null),
  current: GameAssetIdSchema.nullable(),
  previous: GameAssetIdSchema.nullable(),
  releases: z.array(GameAssetReleaseSchema),
  sources: z.array(GameAssetIdSchema),
  objects: count,
  bytes: count,
  freeBytes: count,
  reserveBytes: count,
  jobs: z.array(GameAssetJobSchema),
  delivery: z.strictObject({
    allowed: count,
    missed: count,
    allowedBytes: count,
  }),
});
export type GameAssetState = z.infer<typeof GameAssetStateSchema>;
// changed counts logical image paths once, including changes to their optional
// KTX2 descriptors even when the original PNG/JPEG/WebP remains byte-identical.
export const GameAssetDiffSchema = GameAssetReleaseParamsSchema.extend({
  current: GameAssetIdSchema.nullable(),
  bundles: z.array(
    z.strictObject({
      name: GameAssetIdSchema,
      from: version.nullable(),
      to: version.nullable(),
      added: count,
      changed: count,
      removed: count,
    }),
  ),
});
export const GameAssetCleanupSchema = GameAssetCleanupRequestSchema.extend({
  releases: z.array(GameAssetIdSchema),
  objects: z.array(z.string().regex(/^[0-9a-f]{64}\.(?:png|webp|jpeg|ktx2)$/)),
  bytes: count,
  activeWindows: z.boolean(),
});
export type GameAssetCleanup = z.infer<typeof GameAssetCleanupSchema>;

export const GameAssetUpstreamBundleSchema = z.strictObject({
  name: GameAssetIdSchema,
  upstreamVersion: version,
  currentVersion: version.nullable(),
  status: z.enum(["added", "changed", "unchanged"]),
});
export const GameAssetUpstreamSchema = z.strictObject({
  codeVersion: version,
  manifestVersion: version,
  checkedAt: z.iso.datetime(),
  totalBundles: count,
  changedCount: count,
  bundles: z.array(GameAssetUpstreamBundleSchema).max(4096),
});
export type GameAssetUpstream = z.infer<typeof GameAssetUpstreamSchema>;

export const GameAssetRemoteSyncRequestSchema = z.strictObject({
  bundles: z.array(GameAssetIdSchema).min(1).max(4096),
  mode: z.enum(["full", "delta"]),
  ktx2Encoding: z.enum(["none", "etc1s", "uastc"]).default("none"),
  confirmLicense: z.literal(true),
  releaseId: GameAssetIdSchema.optional(),
});
export type GameAssetRemoteSyncRequest = z.infer<
  typeof GameAssetRemoteSyncRequestSchema
>;

// These opaque files are private admin downloads, never public image objects.
export const GameFileCacheNameSchema = z.enum([
  "game",
  "main",
  "TEST_REMOTE_MODULE",
]);
export type GameFileCacheName = z.infer<typeof GameFileCacheNameSchema>;
export const GAME_FILE_CACHE_BUNDLES = {
  game: "game",
  main: "launcher",
  TEST_REMOTE_MODULE: "TEST_REMOTE_MODULE",
} as const satisfies Record<GameFileCacheName, string>;
export const GAME_FILE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const GameFileCacheHashSchema = z.string().regex(/^[a-f0-9]{5,64}$/);
export const GameFileCacheEntrySchema = z.strictObject({
  version,
  hash: GameFileCacheHashSchema,
  sha256: GameAssetDigestSchema,
  bytes: z.int().positive().max(GAME_FILE_CACHE_MAX_BYTES),
  updatedAt: z.iso.datetime(),
});
export type GameFileCacheEntry = z.infer<typeof GameFileCacheEntrySchema>;
export const H5CachedFileSchema = GameFileCacheEntrySchema.omit({
  updatedAt: true,
}).extend({ name: GameFileCacheNameSchema });
export type H5CachedFile = z.infer<typeof H5CachedFileSchema>;
export const H5CachedFilesSchema = z
  .array(H5CachedFileSchema)
  .max(3)
  .refine((files) => new Set(files.map((file) => file.name)).size === files.length);
export const H5CachedFileQuerySchema = GameFileCacheEntrySchema.pick({
  version: true,
  hash: true,
  sha256: true,
});
export type H5CachedFileQuery = z.infer<typeof H5CachedFileQuerySchema>;
export const GameFileCacheStateSchema = z.strictObject({
  gameVersion: version.nullable(),
  runtime: z.strictObject({
    enabled: z.boolean(),
    delivered: count,
    revalidated: count,
    missed: count,
  }).optional(),
  files: z
    .array(
      z.strictObject({
        name: GameFileCacheNameSchema,
        upstreamHash: GameFileCacheHashSchema.nullable(),
        cached: GameFileCacheEntrySchema.nullable(),
        damaged: z.boolean(),
      }),
    )
    .length(3)
    .refine((files) => new Set(files.map((f) => f.name)).size === 3),
});
export type GameFileCacheState = z.infer<typeof GameFileCacheStateSchema>;
export const GameFileCacheRefreshSchema = z.strictObject({
  target: GameFileCacheNameSchema.or(z.literal("all")),
});
export type GameFileCacheRefresh = z.infer<typeof GameFileCacheRefreshSchema>;
export const GameFileCacheParamsSchema = z.strictObject({
  name: GameFileCacheNameSchema,
});
export const GameFileCacheDownloadSchema = z.strictObject({
  sha256: GameAssetDigestSchema,
});
export const GameFileCacheBinarySchema = z
  .unknown()
  .refine(
    (value) =>
      value instanceof Uint8Array &&
      value.byteLength > 0 &&
      value.byteLength <= GAME_FILE_CACHE_MAX_BYTES,
  )
  .meta({
    type: "string",
    format: "binary",
    description: "JSC 缓存文件原始字节",
  });
