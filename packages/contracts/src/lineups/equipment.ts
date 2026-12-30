import { z } from "zod";

export const HeroEquipmentSchema = z.record(
  z.string().regex(/^\d{1,2}$/),
  z.object({
    level: z.int().nonnegative().optional(),
    quenchTimes: z.int().nonnegative().optional(),
    curQuenchId: z.int().nonnegative().optional(),
    quenchAttackExt: z.int().optional(),
    quenchDefenseExt: z.int().optional(),
    quenchHpExt: z.int().optional(),
  }),
);
export const HeroCrystalSnapshotSchema = z
  .strictObject({
    activeId: z.int().positive(),
    reserveId: z.int().positive(),
    face: z.literal([1, 2]),
  })
  .refine(({ activeId, reserveId }) => activeId !== reserveId);

// Preserve original part, face and slot indices. Only observed facts are
// serialized. A missing side is distinct from an observed empty side.
export const QuenchLineSchema = z.strictObject({
  slot: z.int().min(0).max(12),
  colorId: z.int().min(0).max(7),
  attrId: z.int().min(0).max(1_000_000).optional(),
  attrNum: z.number().finite().min(-1e12).max(1e12).optional(),
  isLocked: z.boolean().optional(),
});
export type QuenchLine = z.infer<typeof QuenchLineSchema>;
const face = z
  .array(QuenchLineSchema)
  .max(12)
  .refine((lines) =>
    lines.every((line, i) => !i || line.slot > lines[i - 1]!.slot),
  );
const part = z
  .strictObject({
    primary: face.optional(),
    secondary: face.optional(),
    secondaryTimes: z.int().nonnegative().optional(),
  })
  .refine((p) => Boolean(p.primary?.length || p.secondary?.length));
export const EquipmentAnchorsSchema = z
  .record(z.string().regex(/^[1-4]$/), part)
  .refine((parts) => Object.keys(parts).length > 0);
export type EquipmentAnchors = z.infer<typeof EquipmentAnchorsSchema>;

export function quenchPalette(anchors: EquipmentAnchors) {
  const colors = Object.values(anchors).flatMap((p) =>
    [...(p.primary ?? []), ...(p.secondary ?? [])].map((line) => line.colorId),
  );
  const red = colors.includes(7) && !colors.includes(5) ? 7 : 6;
  return { red, orange: red - 1 };
}
