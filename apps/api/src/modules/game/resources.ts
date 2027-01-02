import { randomUUID } from "node:crypto";
import { z } from "zod";
import { eq } from "drizzle-orm";
import {
  ResourceKeySchema,
  ResourceSourcesSchema,
  ResourcesSchema,
  type ResourceKey,
  type BatchResource,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { samples, changes } from "../../db/schema/game.js";
import { itemIds } from "../../core/itemIds.js";
import { iso } from "../../core/time.js";
import { shanghaiDay } from "../../core/gameCalendar.js";

const amount = z.union([
  z.int().nonnegative(),
  z
    .string()
    .regex(/^\d{1,16}$/)
    .transform(Number)
    .pipe(z.int().nonnegative()),
]);
const item = z.object({
  name: z.string().max(128).optional(),
  itemName: z.string().max(128).optional(),
  id: amount.optional(),
  itemId: amount.optional(),
  num: amount.optional(),
  count: amount.optional(),
  quantity: amount.optional(),
});
const fishing = z.object({
  normalRod: amount.optional(),
  rod: amount.optional(),
  goldRod: amount.optional(),
  vipRod: amount.optional(),
});
const bag = z.union([
  z.array(item).max(65536),
  z.record(z.string(), z.union([amount, item])),
]);
const inventory = z.object({
  diamond: amount,
  gold: amount,
  items: bag.optional(),
  itemList: bag.optional(),
  inventory: bag.optional(),
  bag: z.object({ items: bag }).optional(),
  fishing: fishing.optional(),
  fish: fishing.optional(),
  coin: amount.optional(),
  saltyFishCoin: amount.optional(),
  nightmareCrystal: amount.optional(),
  fishPearl: amount.optional(),
  spiritShell: amount.optional(),
});
const partialInventory = inventory.partial({ diamond: true, gold: true });
function inspectAssets(
  data: unknown,
  required: BatchResource[] = [],
  partial = false,
) {
  const role = z
    .object({ role: partial ? partialInventory : inventory })
    .parse(data).role;
  const sources = [
    role.items,
    role.itemList,
    role.inventory,
    role.bag?.items,
  ].filter((source) => source !== undefined);
  if (!sources.length) throw new Error("Missing bag");
  const primary = inspectInventory(role, sources[0]!, required);
  if (required.length) {
    for (const source of sources.slice(1)) {
      const observed = inspectInventory(role, source, required);
      if (required.some((key) => observed.latest[key] !== primary.latest[key]))
        throw new Error("Conflicting inventory sources");
    }
  }
  return primary;
}
function inspectInventory(
  role: z.infer<typeof partialInventory>,
  items: z.infer<typeof bag>,
  required: BatchResource[],
) {
  const strictIds = new Set(required.map((key) => itemIds[key]));
  const counts = new Map<number, number | null>();
  const named = new Map<string, number | null>();
  const ambiguous = new Set<string>();
  const expectedIds = new Map([
    ["灵贝", 1033],
    ["灵珠", 1034],
    ["咸鱼币", 100001],
  ]);
  const itemNames = new Map([
    [1033, "灵贝"],
    [1034, "灵珠"],
  ]);
  for (const [key, value] of Object.entries(items)) {
    const mapId =
      !Array.isArray(items) && /^\d+$/.test(key) ? Number(key) : undefined;
    const id =
      typeof value === "number" ? mapId : (value.itemId ?? value.id ?? mapId);
    const n =
      typeof value === "number"
        ? value
        : (value.num ?? value.count ?? value.quantity);
    if (
      mapId !== undefined &&
      id !== mapId &&
      (strictIds.has(mapId) || strictIds.has(id))
    )
      throw new Error("Conflicting batch item identity");
    if (id !== undefined && strictIds.has(id) && counts.has(id))
      throw new Error("Repeated batch item");
    if (typeof value !== "number" && id !== undefined && strictIds.has(id)) {
      const amounts = [value.num, value.count, value.quantity].filter(
        (n) => n !== undefined,
      );
      if (
        new Set(amounts).size !== 1 ||
        (value.id !== undefined && value.id !== id)
      )
        throw new Error("Ambiguous batch inventory");
    }
    if (id !== undefined) {
      if (counts.has(id) && counts.get(id) !== (n ?? null))
        throw new Error("Inconsistent inventory counts");
      counts.set(id, n ?? null);
    }
    if (typeof value !== "number") {
      const name = value.itemName ?? value.name;
      if (name) {
        const expected = expectedIds.get(name),
          official = id === undefined ? undefined : itemNames.get(id);
        if (
          named.has(name) ||
          (expected !== undefined && id !== undefined && id !== expected)
        )
          ambiguous.add(name);
        if (official && expected !== undefined && official !== name)
          ambiguous.add(official);
        named.set(name, n ?? null);
      }
    }
  }
  function resolve(
    label: string,
    candidates: ReadonlyArray<readonly [string, number | null | undefined]>,
  ) {
    const known = candidates.filter(([, value]) => value != null);
    if (new Set(known.map(([, n]) => n)).size > 1 || ambiguous.has(label))
      return { source: "conflict", value: null };
    return { source: known[0]?.[0] ?? "unknown", value: known[0]?.[1] ?? null };
  }
  const coin = resolve("咸鱼币", [
    ["coin", role.coin],
    ["field", role.saltyFishCoin],
    ["name", named.get("咸鱼币")],
  ]);
  const shell = resolve("灵贝", [
    ["item", counts.get(1033)],
    ["field", role.spiritShell],
    ["name", named.get("灵贝")],
  ]);
  const bead = resolve("灵珠", [
    ["item", counts.get(1034)],
    ["field", role.fishPearl],
    ["name", named.get("灵珠")],
  ]);
  const sources = ResourceSourcesSchema.parse({
    "salty-fish-coin": coin.source,
    "spirit-shell": shell.source,
    "fish-pearl": bead.source,
  });
  const result: Record<string, number | null> = {
    diamond: role.diamond ?? null,
    gold: role.gold ?? null,
    "salty-fish-coin": coin.value,
    "nightmare-crystal":
      counts.get(1016) ??
      role.nightmareCrystal ??
      named.get("梦魇水晶") ??
      named.get("梦魇晶石") ??
      null,
    "fish-pearl": bead.value,
    "spirit-shell": shell.value,
  };
  for (const [key, id] of Object.entries(itemIds))
    result[key] = counts.has(id) ? (counts.get(id) ?? null) : 0;
  const rods = role.fishing ?? role.fish;
  if (rods) {
    result["normal-fishing-rod"] =
      counts.get(1011) ??
      rods.normalRod ??
      rods.rod ??
      result["normal-fishing-rod"]!;
    result["gold-fishing-rod"] =
      counts.get(1012) ??
      rods.goldRod ??
      rods.vipRod ??
      result["gold-fishing-rod"]!;
  }
  for (const key of required) {
    const values = [counts.get(itemIds[key]!)];
    for (const source of [role.fishing, role.fish]) {
      if (key === "normal-fishing-rod")
        values.push(source?.normalRod, source?.rod);
      if (key === "gold-fishing-rod")
        values.push(source?.goldRod, source?.vipRod);
    }
    const known = new Set(values.filter((n) => n != null));
    if (known.size !== 1 || !known.has(result[key]!))
      throw new Error("Missing or inconsistent batch inventory");
  }
  const latest = z
    .record(ResourceKeySchema, z.int().nonnegative().nullable())
    .parse(result);
  return { latest, sources };
}
// An overview can show a partial role profile. A missing or conflicting
// ticket count is unknown, never inferred as zero or used to authorize play.
export function readArenaTickets(data: unknown) {
  try {
    return inspectAssets(data, ["arena-ticket"], true).latest["arena-ticket"];
  } catch {
    return null;
  }
}
export function readBatchBalances(data: unknown, keys: BatchResource[]) {
  const { latest } = inspectAssets(data, keys);
  return keys.map((key) => ({ key, value: latest[key]! }));
}
export function readAssets(data: unknown) {
  return inspectAssets(data).latest;
}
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

export function sample(
  db: Db,
  roleId: string,
  data: unknown,
  now = Date.now(),
) {
  const { latest, sources } = inspectAssets(data),
    sampleId = randomUUID(),
    sampledAt = iso(now),
    day = shanghaiDay(now);
  return db.transaction(() => {
    const last = db
      .select()
      .from(samples)
      .where(eq(samples.roleId, roleId))
      .get();
    const baseline = last?.baseline ?? { ...latest };
    const unavailable: ResourceKey[] = [];
    const items = ResourceKeySchema.options.map((key) => {
      const value = latest[key];
      if (value === null) {
        unavailable.push(key);
        latest[key] = last?.latest[key] ?? null;
        return { key, value, delta: null };
      }
      const start = baseline[key] ?? value;
      baseline[key] = start;
      const delta = value - (last?.latest[key] ?? value);
      if (delta)
        db.insert(changes)
          .values({ roleId, sampleId, key, value, delta, createdAt: sampledAt })
          .run();
      return { key, value, delta: value - start };
    });
    const snapshot = {
      day,
      sampledAt,
      baseline,
      latest,
      sampleId,
      sources,
      unavailable,
    };
    db.insert(samples)
      .values({ roleId, ...snapshot })
      .onConflictDoUpdate({
        target: samples.roleId,
        set: snapshot,
      })
      .run();
    return { sampledAt, items, sampleId, sources };
  });
}
