import { z } from "zod";
import { gameCount } from "./queryFields.js";

const locked = z
  .union([z.boolean(), z.literal([0, 1])])
  .transform((v) => v === true || v === 1);
const value = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^-?\d{1,13}(?:\.\d{1,12})?$/)
      .transform(Number),
  ])
  .pipe(z.number().finite().min(-1e12).max(1e12));
const position = gameCount.pipe(z.int().min(0).max(12));
const line = z
  .object({
    slotId: position.optional(),
    colorId: gameCount.pipe(z.int().max(7)),
    attrId: gameCount.pipe(z.int().max(1_000_000)).optional(),
    attrNum: value.optional(),
    isLocked: locked.optional(),
    locked: locked.optional(),
  })
  .refine(
    (row) =>
      row.isLocked === undefined ||
      row.locked === undefined ||
      row.isLocked === row.locked,
  );
const input = z
  .union([
    z.record(z.string().regex(/^(?:\d|1[0-2])$/), line.nullish()),
    z.array(line.nullish()).max(12),
  ])
  .refine((v) => Object.keys(v).length <= 12);
const face = input.transform((rows, ctx) => {
  const lines = [];
  const used = new Set<number>();
  for (const [key, row] of Object.entries(rows)) {
    if (row == null) continue;
    const slot = row.slotId ?? Number(key);
    if ((!Array.isArray(rows) && slot !== Number(key)) || used.has(slot)) {
      ctx.addIssue({ code: "custom", message: "Conflicting quench slot" });
      return z.NEVER;
    }
    used.add(slot);
    const isLocked = row.isLocked ?? row.locked;
    lines.push({
      slot,
      colorId: row.colorId,
      ...(row.attrId !== undefined && { attrId: row.attrId }),
      ...(row.attrNum !== undefined && { attrNum: row.attrNum }),
      ...(isLocked !== undefined && { isLocked }),
    });
  }
  return lines.sort((a, b) => a.slot - b.slot);
});
const equipment = z.record(
  z.string().regex(/^[1-4]$/),
  z.object({
    quenches: face.nullish(),
    quenches2: face.nullish(),
    quenchTimes2: gameCount.nullish(),
  }),
);

// Position, face and part are independent. Keep inactive sides and sparse
// positions intact. Never recover a malformed side by picking the other one.
export function parseLineupQuenches(data: unknown) {
  const parts = equipment.safeParse(data);
  if (!parts.success) return;
  const result: Record<
    string,
    {
      primary?: z.output<typeof face>;
      secondary?: z.output<typeof face>;
      secondaryTimes?: number;
    }
  > = {};
  for (const [key, part] of Object.entries(parts.data)) {
    if (!part.quenches?.length && !part.quenches2?.length) continue;
    result[key] = {
      ...(part.quenches && { primary: part.quenches }),
      ...(part.quenches2 && { secondary: part.quenches2 }),
      ...(part.quenchTimes2 != null && { secondaryTimes: part.quenchTimes2 }),
    };
  }
  return Object.keys(result).length ? result : undefined;
}
