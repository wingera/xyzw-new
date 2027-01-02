import { z } from "zod";
import { TeamIdSchema, LineupPresetSchema, SaveLineupPresetRequestSchema } from "../game.js";
import { HeroCrystalSnapshotSchema, HeroEquipmentSchema, EquipmentAnchorsSchema } from "./equipment.js";

const numericMap = z
  .record(z.string().regex(/^\d{1,10}$/), z.int().nonnegative())
  .refine((v) => Object.keys(v).length <= 256);
const lineupRoleIdentity = z.strictObject({
  gameRoleId: z.string().regex(/^[1-9]\d{0,31}$/),
  serverId: z.int().min(27).max(2_999_999),
});
const lineupEquipmentPart = z.literal([1, 2, 3, 4]);
export const HeroQuenchFaceSchema = z.strictObject({
  face: z.literal([0, 1]),
  pairFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});
const heroQuench = z
  .record(z.string().regex(/^[1-4]$/), HeroQuenchFaceSchema)
  .refine((v) => Object.keys(v).length > 0);
export const TeamSnapshotSchema = z.strictObject({
  teamId: TeamIdSchema,
  restorationIdentity: lineupRoleIdentity.optional(),
  toyId: z.int().positive().optional(),
  clubTech: numericMap.optional(),
  crystalIdentity: lineupRoleIdentity.optional(),
  quenchIdentity: lineupRoleIdentity.optional(),
  heroes: z
    .array(
      z.strictObject({
        position: z.int().min(0).max(5),
        heroId: z.int().positive(),
        skinId: z.int().positive().optional(),
        growth: z.strictObject({ level: z.int().min(1).max(6000), order: z.int().min(0).max(19) }).optional(),
        gearFingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
        loadout: z.strictObject({ fish: z.int().positive().nullable(), pearlId: z.int().positive().nullable() }).optional(),
        blessings: z.array(z.strictObject({
          part: lineupEquipmentPart, sourceHeroId: z.int().positive(), face: z.literal([0, 1]),
        })).max(4).optional(),
        equip: HeroEquipmentSchema.optional(),
        equipmentAnchors: EquipmentAnchorsSchema.optional(),
        fish: z.int().positive().optional(),
        pearls: z
          .object({
            id: z.int().positive(),
            skillId: z.int().nonnegative().optional(),
            slotMap: numericMap.optional(),
          })
          .optional(),
        enchant: numericMap.optional(),
        crystal: HeroCrystalSnapshotSchema.optional(),
        quench: heroQuench.optional(),
      }),
    )
    .max(5)
    .refine(
      (heroes) =>
        new Set(heroes.map((h) => h.position)).size === heroes.length &&
        new Set(heroes.map((h) => h.heroId)).size === heroes.length &&
        !(
          heroes.some((h) => h.position === 0) &&
          heroes.some((h) => h.position === 5)
        ),
    ),
});
export type TeamSnapshot = z.infer<typeof TeamSnapshotSchema>;
export const LineupPreviewRequestSchema = z.strictObject({
  expectedUpdatedAt: z.iso.datetime(),
});
export type LineupPreviewRequest = z.infer<typeof LineupPreviewRequestSchema>;
const previewHash = z.string().regex(/^[0-9a-f]{64}$/);
export const LineupPreviewRefSchema = LineupPreviewRequestSchema.extend({
  previewHash,
});
export const ApplyLineupRequestSchema = z.strictObject({
  expected: TeamSnapshotSchema,
  restoreAssets: z.boolean().optional(),
  preview: LineupPreviewRefSchema,
});
export type ApplyLineupRequest = z.infer<typeof ApplyLineupRequestSchema>;

const assetStatus = z.enum(["matched", "different", "unavailable"]);
const assetField = z.enum([
  "toyId",
  "clubTech",
  "equip",
  "fish",
  "pearls",
  "enchant",
  "crystal",
  "quench",
]);
export const LineupAssetReasonSchema = z.enum([
  "matched",
  "compare_only",
  "ready",
  "not_requested",
  "missing",
  "occupied",
  "target_occupied",
  "hero_missing",
  "unverified",
  "ambiguous",
  "pair_required",
  "pair_blocked",
  "readback_failed",
  "stopped",
  "not_previewed",
]);
const assetBase = {
  status: assetStatus,
  reason: LineupAssetReasonSchema,
  operation: z.enum([
    "none",
    "switch_toy",
    "load_fish",
    "load_pair",
    "switch_crystal",
    "switch_quench",
  ]),
  attempted: z.boolean(),
  holderHeroId: z.int().positive().optional(),
};
const heroAsset = { ...assetBase, heroId: z.int().positive() };
const pearl = TeamSnapshotSchema.shape.heroes.element.shape.pearls.unwrap();
const assetValues = <S extends z.ZodType>(schema: S) => ({
  saved: schema,
  current: schema.nullable(),
});
export const LineupAssetDiffSchema = z.discriminatedUnion("field", [
  z.strictObject({
    ...assetBase,
    field: z.literal("toyId"),
    ...assetValues(z.int().positive()),
  }),
  z.strictObject({
    ...assetBase,
    field: z.literal("clubTech"),
    ...assetValues(numericMap),
  }),
  z.strictObject({
    ...heroAsset,
    field: z.literal("equip"),
    ...assetValues(HeroEquipmentSchema),
  }),
  z.strictObject({
    ...heroAsset,
    field: z.literal("fish"),
    ...assetValues(z.int().positive()),
  }),
  z.strictObject({
    ...heroAsset,
    field: z.literal("pearls"),
    ...assetValues(pearl),
  }),
  z.strictObject({
    ...heroAsset,
    field: z.literal("enchant"),
    ...assetValues(numericMap),
  }),
  z.strictObject({
    ...heroAsset,
    field: z.literal("crystal"),
    ...assetValues(HeroCrystalSnapshotSchema),
  }),
  z.strictObject({
    ...heroAsset,
    field: z.literal("quench"),
    part: lineupEquipmentPart,
    ...assetValues(HeroQuenchFaceSchema),
  }),
]);
export type LineupAssetDiff = z.infer<typeof LineupAssetDiffSchema>;
export function lineupAssetResult(
  assets: readonly Pick<LineupAssetDiff, "status">[],
) {
  if (!assets.length) return "not_recorded";
  if (assets.every((row) => row.status === "matched")) return "matched";
  return assets.every((row) => row.status === "unavailable")
    ? "unavailable"
    : "partial";
}
// Compare validated snapshot values without relying on numeric-map insertion order.
function sameLineupValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameLineupValue(Reflect.get(a, key), Reflect.get(b, key)),
    )
  );
}
function consistentAsset(
  row: LineupAssetDiff,
  saved: TeamSnapshot,
  current: TeamSnapshot,
) {
  if ("heroId" in row) {
    const hero = saved.heroes.find((h) => h.heroId === row.heroId);
    const live = current.heroes.find((h) => h.heroId === row.heroId);
    if (!hero) return false;
    const savedValue =
      row.field === "quench" ? hero.quench?.[row.part] : hero[row.field];
    if (!sameLineupValue(row.saved, savedValue)) return false;
    // A hero outside the slot can still have readable inventory in the role profile.
    if (live) {
      const currentValue =
        row.field === "quench" ? live.quench?.[row.part] : live[row.field];
      if (!sameLineupValue(row.current, currentValue ?? null)) return false;
    }
  } else if (
    !sameLineupValue(row.saved, saved[row.field]) ||
    !sameLineupValue(row.current, current[row.field] ?? null)
  )
    return false;
  if (row.status !== "matched") return true;
  if (row.field === "pearls")
    return (
      row.current !== null &&
      row.current.id === row.saved.id &&
      (row.saved.skillId === undefined ||
        row.saved.skillId === row.current.skillId) &&
      (row.saved.slotMap === undefined ||
        sameLineupValue(row.saved.slotMap, row.current.slotMap))
    );
  return sameLineupValue(row.saved, row.current);
}
const maxLineupAssets = 47;
export const LineupReviewSchema = z
  .strictObject({
    roleId: z.uuid(),
    lineupId: z.uuid(),
    updatedAt: z.iso.datetime(),
    checkedAt: z.iso.datetime(),
    active: TeamIdSchema,
    saved: TeamSnapshotSchema,
    current: TeamSnapshotSchema,
    canApply: z.boolean(),
    positions: z
      .array(
        z.strictObject({
          position: z.int().min(0).max(5),
          saved: z.int().positive().nullable(),
          current: z.int().positive().nullable(),
          status: z.enum([
            "matched",
            "different",
            "hero_missing",
            "unverified",
          ]),
        }),
      )
      .max(6),
    assets: z.array(LineupAssetDiffSchema).max(maxLineupAssets),
    assetResult: z.enum(["not_recorded", "matched", "partial", "unavailable"]),
  })
  .refine(({ saved, current, positions, assets, assetResult, canApply }) => {
    if (
      !saved.heroes.length ||
      saved.teamId !== current.teamId ||
      assetResult !== lineupAssetResult(assets)
    )
      return false;
    const expectedPositions = new Set(
      [...saved.heroes, ...current.heroes].map((h) => h.position),
    );
    for (const row of positions) {
      if (
        !expectedPositions.delete(row.position) ||
        row.saved !==
          (saved.heroes.find((h) => h.position === row.position)?.heroId ??
            null) ||
        row.current !==
          (current.heroes.find((h) => h.position === row.position)?.heroId ??
            null) ||
        (row.status === "matched") !== (row.saved === row.current) ||
        (canApply &&
          (row.status === "hero_missing" || row.status === "unverified"))
      )
        return false;
    }
    const fields = new Set<string>();
    for (const key of ["toyId", "clubTech"] as const)
      if (saved[key] !== undefined) fields.add(key);
    for (const hero of saved.heroes) {
      for (const key of [
        "fish", "pearls", "equip", "enchant", "crystal",
      ] as const)
        if (hero[key] !== undefined) fields.add(hero.heroId + "." + key);
      for (const part of Object.keys(hero.quench ?? {}))
        fields.add(hero.heroId + ".quench." + part);
    }
    for (const row of assets) {
      if (!consistentAsset(row, saved, current)) return false;
      const field = row.field === "quench" ? "quench." + row.part : row.field;
      const key = "heroId" in row ? row.heroId + "." + field : field;
      if (!fields.delete(key)) return false;
      if (
        (row.status === "matched") !== (row.reason === "matched") ||
        (row.status === "matched" && row.current === null)
      )
        return false;
      if (
        row.field === "quench" &&
        row.operation !== "none" &&
        row.operation !== "switch_quench"
      )
        return false;
      if (
        row.operation === "switch_quench" &&
        (row.field !== "quench" ||
          !row.current ||
          !saved.quenchIdentity ||
          !sameLineupValue(saved.quenchIdentity, current.quenchIdentity) ||
          row.saved.face === row.current.face ||
          row.saved.pairFingerprint !== row.current.pairFingerprint)
      )
        return false;
      if ((row.reason === "ready") !== (row.operation !== "none")) return false;
      if (
        row.operation === "switch_crystal" &&
        (row.field !== "crystal" ||
          !row.current ||
          !saved.crystalIdentity ||
          !sameLineupValue(saved.crystalIdentity, current.crystalIdentity) ||
          row.saved.face === row.current.face ||
          row.saved.activeId !== row.current.reserveId ||
          row.saved.reserveId !== row.current.activeId)
      )
        return false;
    }
    return expectedPositions.size === 0 && fields.size === 0;
  });
export type LineupReview = z.infer<typeof LineupReviewSchema>;
export const LineupStepSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("switch_team"), teamId: TeamIdSchema }),
  z.strictObject({
    operation: z.enum(["deploy_hero", "remove_hero"]),
    heroId: z.int().positive(),
    position: z.int().min(0).max(5),
  }),
  z.strictObject({
    operation: z.literal("switch_toy"),
    toyId: z.int().positive(),
  }),
  z.strictObject({
    operation: z.enum(["load_fish", "load_pair"]),
    heroId: z.int().positive(),
  }),
  z.strictObject({
    operation: z.literal("switch_crystal"),
    heroId: z.int().positive(),
    crystalId: z.int().positive(),
    face: HeroCrystalSnapshotSchema.shape.face,
  }),
  z.strictObject({
    operation: z.literal("switch_quench"),
    heroId: z.int().positive(),
    part: lineupEquipmentPart,
    face: HeroQuenchFaceSchema.shape.face,
  }),
]);
export type LineupStep = z.infer<typeof LineupStepSchema>;
const maxLineupSteps = 42;
const lineupSteps = z.array(LineupStepSchema).max(maxLineupSteps);
export const LineupInterruptionSchema = z
  .strictObject({
    kind: z.literal("lineup_interrupted"),
    roleId: z.uuid(),
    lineupId: z.uuid(),
    updatedAt: z.iso.datetime(),
    teamId: TeamIdSchema,
    confirmed: lineupSteps,
    unconfirmed: LineupStepSchema.nullable(),
    remaining: lineupSteps,
  })
  .refine((v) => {
    const all = [
      ...v.confirmed,
      ...(v.unconfirmed ? [v.unconfirmed] : []),
      ...v.remaining,
    ];
    return (
      (v.confirmed.length > 0 || !!v.unconfirmed) &&
      all.length <= maxLineupSteps &&
      new Set(all.map((step) => JSON.stringify(step))).size === all.length &&
      all.every(
        (step, i) =>
          step.operation !== "switch_team" ||
          (i === 0 && step.teamId === v.teamId),
      )
    );
  });
export type LineupInterruption = z.infer<typeof LineupInterruptionSchema>;
export const LineupPreviewSchema = LineupReviewSchema.safeExtend({
  previewHash,
  steps: lineupSteps.optional(),
}).refine((v) => {
  if (v.assets.some((asset) => asset.attempted)) return false;
  if (!v.canApply) return !v.steps?.length;
  const expected = new Map(v.assets.flatMap((asset) =>
    asset.field === "crystal" && asset.operation === "switch_crystal"
      ? [[asset.heroId, asset.saved] as const]
      : [],
  ));
  const quenches = new Map(v.assets.flatMap((asset) =>
    asset.field === "quench" && asset.operation === "switch_quench"
      ? [[asset.heroId + "." + asset.part, asset.saved.face] as const]
      : [],
  ));
  for (const step of v.steps ?? []) {
    if (step.operation === "switch_quench") {
      const key = step.heroId + "." + step.part;
      if (quenches.get(key) !== step.face) return false;
      quenches.delete(key);
    }
    if (step.operation !== "switch_crystal") continue;
    const saved = expected.get(step.heroId);
    if (saved?.activeId !== step.crystalId || saved.face !== step.face)
      return false;
    expected.delete(step.heroId);
  }
  return expected.size === 0 && quenches.size === 0;
});
export type LineupPreview = z.infer<typeof LineupPreviewSchema>;
export const TeamsSchema = z
  .object({
    active: TeamIdSchema,
    items: z.array(TeamSnapshotSchema).max(6),
    review: LineupReviewSchema.optional(),
    assetChecks: z
      .array(
        z.strictObject({
          heroId: z.int().positive().optional(),
          field: assetField,
          part: lineupEquipmentPart.optional(),
          status: assetStatus,
        }),
      )
      .max(maxLineupAssets)
      .optional(),
  })
  .refine(({ items, active, review, assetChecks }) => {
    if (new Set(items.map((t) => t.teamId)).size !== items.length) return false;
    if (!review) return true;
    const current = items.find((t) => t.teamId === review.current.teamId);
    if (review.active !== active || !sameLineupValue(current, review.current))
      return false;
    if (!assetChecks) return true;
    return (
      assetChecks.length === review.assets.length &&
      review.assets.every((asset) =>
        assetChecks.some(
          (row) =>
            row.field === asset.field &&
            row.heroId === ("heroId" in asset ? asset.heroId : undefined) &&
            row.part === (asset.field === "quench" ? asset.part : undefined) &&
            row.status === asset.status,
        ),
      )
    );
  });
export const CloudLineupSchema = LineupPresetSchema.extend({
  snapshot: TeamSnapshotSchema.nullable(),
});
export type CloudLineup = z.infer<typeof CloudLineupSchema>;
export const LineupsSchema = z.object({ items: z.array(CloudLineupSchema) });
export const CreateLineupSchema = z.union([
  SaveLineupPresetRequestSchema.strict().refine(
    (v) => new Set(v.slots.map((s) => s.slot)).size === v.slots.length,
  ),
  SaveLineupPresetRequestSchema.omit({ slots: true })
    .extend({ teamId: TeamIdSchema })
    .strict(),
]);
export const RenameLineupSchema = SaveLineupPresetRequestSchema.pick({
  name: true,
}).strict();
export const ItemIdSchema = z.strictObject({ id: z.uuid() });
export const LineupParamsSchema = ItemIdSchema.extend({ roleId: z.uuid() });
