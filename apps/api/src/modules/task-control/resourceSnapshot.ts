import { ResourceKeySchema, ResourcesSchema } from "@xyzw/contracts";
import type { samples } from "../../db/schema/game.js";

export function lastResources(row: typeof samples.$inferSelect | null) {
  if (!row?.sampledAt) return null;
  const items = ResourceKeySchema.options.map((key) => {
    const value = row.unavailable?.includes(key)
      ? null
      : (row.latest[key] ?? null);
    if (value === null) return { key, value, delta: null };
    const delta = value - (row.baseline[key] ?? value);
    return { key, value, delta };
  });
  const result = ResourcesSchema.safeParse({
    sampledAt: row.sampledAt,
    items,
    ...(row.sources && { sources: row.sources }),
    ...(row.sampleId && { sampleId: row.sampleId }),
  });
  return result.success ? result.data : null;
}
