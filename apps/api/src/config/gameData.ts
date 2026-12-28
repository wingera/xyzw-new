import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  H5FeatureIdSchema,
  H5FeatureConflictsSchema,
  H5FeatureClientBuildsSchema,
  H5BundleSchema,
  H5FeaturesSchema,
} from "@xyzw/contracts";
import { z } from "zod";
import type { Env } from "./env.js";

function read(path: string, limit: number) {
  const file = statSync(path);
  if (!file.isFile() || !file.size || file.size > limit)
    throw new Error("游戏配置文件大小无效");
  return readFileSync(path);
}
const H5_BUNDLE_MAX_BYTES = 512 * 1024;
const featureMetadata = H5FeaturesSchema.shape.items.element;
const manifest = z.record(
  H5FeatureIdSchema,
  z.union([
    z.string().regex(/^[0-9a-f]{64}$/),
    z.strictObject({
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      conflictsWith: H5FeatureConflictsSchema.optional(),
      requires: H5FeatureConflictsSchema.optional(),
      clientBuilds: H5FeatureClientBuildsSchema.optional(),
      name: z.string().trim().pipe(featureMetadata.shape.name),
      category: z.string().trim().pipe(featureMetadata.shape.category),
      description: z
        .string()
        .trim()
        .pipe(featureMetadata.shape.description.unwrap())
        .optional(),
      version: z
        .string()
        .trim()
        .pipe(featureMetadata.shape.version.unwrap())
        .optional(),
    }),
  ]),
);
const questions = z
  .array(
    z.object({ name: z.string().trim().max(512), value: z.literal([1, 2]) }),
  )
  .max(10000);
export const questionKey = (name: string) =>
  name
    .replace(/\s+/gu, "")
    .replace(/。$/u, "")
    .toLowerCase();
export function gameData(
  env: Pick<Env, "H5_FEATURE_MANIFEST" | "STUDY_ANSWERS_PATH">,
) {
  const features: z.infer<typeof H5FeaturesSchema>["items"] = [];
  const bundles = new Map<string, string>();
  const answers = new Map<string, number>();
  try {
    if (env.H5_FEATURE_MANIFEST) {
      const path = env.H5_FEATURE_MANIFEST;
      const approved = manifest.parse(
        JSON.parse(
          new TextDecoder("utf8", { fatal: true }).decode(
            read(path, 64 * 1024),
          ),
        ),
      );
      for (const [id, entry] of Object.entries(approved)) {
        const digest = typeof entry === "string" ? entry : entry.sha256;
        features.push({
          id,
          name: typeof entry === "string" ? id : entry.name,
          category: typeof entry === "string" ? id.charAt(0) : entry.category,
          ...(typeof entry !== "string" && entry.description !== undefined
            ? { description: entry.description }
            : {}),
          version: typeof entry === "string" ? undefined : entry.version,
          conflictsWith:
            typeof entry === "string" ? undefined : entry.conflictsWith,
          requires: typeof entry === "string" ? undefined : entry.requires,
          clientBuilds: typeof entry === "string" ? undefined : entry.clientBuilds,
          published: true,
        });
        const name = id + ".js";
        const bytes = read(join(dirname(path), name), H5_BUNDLE_MAX_BYTES);
        if (createHash("sha256").update(bytes).digest("hex") !== digest)
          throw new Error("Digest mismatch");
        // An approved filename alone does not make an Electron bytecode
        // cache or a native binary a browser script. Never execute at load time.
        const script = new TextDecoder("utf8", {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
        if (
          script.includes("\0") ||
          script.startsWith("EVBC0001") ||
          !script.trim()
        )
          throw new Error("Invalid H5 script");
        bundles.set(name, H5BundleSchema.parse(script));
      }
      H5FeaturesSchema.parse({ items: features });
      // Treat a one-sided publication rule as a symmetric conflict. Never
      // silently choose a winner based on manifest or preset order.
      for (const feature of features) {
        for (const id of feature.conflictsWith ?? []) {
          const other = features.find((f) => f.id === id)!;
          other.conflictsWith ??= [];
          if (!other.conflictsWith.includes(feature.id))
            other.conflictsWith.push(feature.id);
        }
      }
    }
    if (env.STUDY_ANSWERS_PATH) {
      const rows = questions.parse(
        JSON.parse(read(env.STUDY_ANSWERS_PATH, 2097152).toString("utf8")),
      );
      for (const { name, value } of rows) {
        if (!name) continue;
        const key = questionKey(name);
        answers.set(
          key,
          answers.has(key) && answers.get(key) !== value ? 0 : value,
        );
      }
    }
  } catch {
    throw new Error("请检查 H5 功能清单、脚本摘要和答题文件配置");
  }
  return { bundles, answers, features };
}
