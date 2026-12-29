import { lstatSync } from "node:fs";
import { z } from "zod";
import {
  GameAssetBundleSchema,
  GameAssetDigestSchema,
  GameAssetIdSchema,
  GameAssetIndexSchema,
  GameAssetPathSchema,
  GameAssetTargetSchema,
  type GameAssetBundle,
  type GameAssetIndex,
  type GameAssetImage,
  type GameAssetVariant,
} from "@xyzw/contracts";
import { offlineSchema } from "./offline.js";
import {
  check,
  digest,
  filePath,
  maxBatch,
  maxManifest,
  parseJson,
  readFile,
  readJson,
} from "./files.js";

// Per-request envelope metadata changes. Only the selected public data and
// variant policy participate in the weak validator.
export function publicIndex(index: GameAssetIndex, digest: string, variants: boolean) {
  return { index, etag: 'W/"h5-1-' + digest + (variants ? '-ktx2"' : '-base"') };
}

const id = GameAssetIdSchema;
const sha = GameAssetDigestSchema;
const approval = z.strictObject({
  sourceId: id,
  manifestSha256: sha,
  reviewer: id,
  scope: z.literal("public"),
  expiresAt: z.iso.datetime(),
});
const approvals = z
  .array(approval)
  .max(256)
  .refine(
    (rows) => new Set(rows.map((row) => row.sourceId)).size === rows.length,
  );
export type Approval = z.infer<typeof approval>;

export function approvedSources(root: string) {
  if (
    !lstatSync(filePath(root, "state/approvals.json"), {
      throwIfNoEntry: false,
    })
  )
    return [];
  const entries = approvals.parse(
    readJson(root, "state/approvals.json", 128 * 1024),
  );
  return entries.filter((row) => Date.parse(row.expiresAt) > Date.now());
}
export function approvedManifest(root: string, sourceId: string) {
  const record = approvedSources(root).find((row) => row.sourceId === sourceId);
  check(record, "unapproved");
  const bytes = readFile(
    root,
    "sources/" + record.sourceId + "/manifest.json",
    maxManifest,
  );
  check(digest(bytes) === record.manifestSha256, "integrity");
  const manifest = manifestSchema.parse(parseJson(bytes));
  return { record, manifest };
}
const header = GameAssetTargetSchema.extend({
  schemaVersion: z.literal(1),
  releaseId: id,
  offline: offlineSchema.optional(),
});
const change = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), bundle: GameAssetBundleSchema }),
  z.strictObject({
    op: z.literal("replace"),
    from: id,
    bundle: GameAssetBundleSchema,
    removed: z.array(GameAssetPathSchema).max(20000),
  }),
  z.strictObject({ op: z.literal("remove"), name: id, from: id }),
]);
export const manifestSchema = z.discriminatedUnion("mode", [
  header.extend({
    mode: z.literal("full"),
    bundles: GameAssetIndexSchema.shape.bundles,
  }),
  header.extend({
    mode: z.literal("delta"),
    baseReleaseId: id,
    targetSha256: sha,
    changes: z.array(change).min(1).max(4096),
  }),
]);
export type Manifest = z.infer<typeof manifestSchema>;
const sorted = (left: string, right: string) =>
  left < right ? -1 : left > right ? 1 : 0;
export function canonicalIndex(input: GameAssetIndex) {
  const index = GameAssetIndexSchema.parse(input);
  index.bundles.sort((a, b) => sorted(a.name, b.name));
  let bytes = 0;
  for (const bundle of index.bundles) {
    bundle.files.sort((a, b) => sorted(a.path, b.path));
    for (const file of bundle.files) bytes += file.bytes;
  }
  check(bytes <= maxBatch, "capacity");
  check(Buffer.byteLength(JSON.stringify(index)) <= maxManifest, "capacity");
  return index;
}
export function indexHash(input: GameAssetIndex) {
  return digest(JSON.stringify(canonicalIndex(input)));
}
export function buildIndex(manifest: Manifest, base?: GameAssetIndex) {
  const { platform, build, manifestVersion, releaseId, schemaVersion } =
    manifest;
  const target = { platform, build, manifestVersion, releaseId, schemaVersion };
  if (manifest.mode === "full")
    return canonicalIndex({ ...target, bundles: manifest.bundles });
  check(
    base &&
      base.releaseId === manifest.baseReleaseId &&
      base.platform === platform &&
      base.build === build &&
      releaseId !== base.releaseId,
    "conflict",
  );
  const bundles = new Map(base.bundles.map((bundle) => [bundle.name, bundle]));
  const changed = new Set<string>();
  for (const item of manifest.changes) {
    const name = item.op === "remove" ? item.name : item.bundle.name;
    check(!changed.has(name));
    changed.add(name);
    const original = bundles.get(name);
    if (item.op === "add") check(!original);
    else {
      check(original && original.version === item.from, "conflict");
      if (item.op === "remove") {
        bundles.delete(name);
        continue;
      }
      check(item.bundle.version !== original.version);
      const kept = new Set(item.bundle.files.map((file) => file.path));
      const removed = original.files
        .map((file) => file.path)
        .filter((path) => !kept.has(path));
      check(
        JSON.stringify(removed.sort()) ===
          JSON.stringify([...item.removed].sort()),
      );
    }
    bundles.set(name, item.bundle);
  }
  const result = canonicalIndex({ ...target, bundles: [...bundles.values()] });
  check(digest(JSON.stringify(result)) === manifest.targetSha256, "integrity");
  return result;
}
export function hasAssetVariant(
  file: GameAssetImage | undefined,
  variant: GameAssetVariant,
) {
  return (
    file?.variants?.some(
      (v) =>
        v.format === variant.format &&
        v.sha256 === variant.sha256 &&
        v.encoding === variant.encoding &&
        v.bytes === variant.bytes,
    ) ?? false
  );
}

function sameImage(a: GameAssetImage, b: GameAssetImage) {
  return (
    a.format === b.format &&
    a.bytes === b.bytes &&
    a.sha256 === b.sha256 &&
    (a.variants?.length ?? 0) === (b.variants?.length ?? 0) &&
    (a.variants ?? []).every((v) => hasAssetVariant(b, v))
  );
}

export function diffBundles(
  current: GameAssetIndex | undefined,
  target: GameAssetIndex,
) {
  const before = new Map(current?.bundles.map((b) => [b.name, b]));
  const after = new Map(target.bundles.map((b) => [b.name, b]));
  const paths = (bundle?: GameAssetBundle) =>
    new Map(bundle?.files.map((file) => [file.path, file]));
  return [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .flatMap((name) => {
      const from = before.get(name)?.version ?? null;
      const to = after.get(name)?.version ?? null;
      const previous = paths(before.get(name)),
        next = paths(after.get(name));
      let changed = 0,
        added = 0,
        removed = 0;
      for (const [path, file] of next) {
        const original = previous.get(path);
        if (!original) added++;
        else if (!sameImage(original, file)) changed++;
      }
      for (const path of previous.keys()) if (!next.has(path)) removed++;
      return from !== to || added || removed || changed
        ? [{ name, from, to, added, changed, removed }]
        : [];
    });
}
