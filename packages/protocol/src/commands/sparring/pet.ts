import { z } from "zod";
import { boundedRows, gameCount, gameText } from "../queryFields.js";

const count = z.union([
  gameCount,
  z.bigint().nonnegative().max(BigInt(Number.MAX_SAFE_INTEGER)).transform(Number),
]);
const metric = count.optional().catch(undefined);
const uid = z.union([z.string().trim().max(128), count.transform(String)])
  .transform((value) => value === "0" ? "" : value);
const raw = z.unknown().optional();

// Battle teams carry flat pet fields alongside the player's own name and stats.
export const petFields = {
  pet: raw,
  showPet: raw,
  petData: raw,
  petId: raw,
  petUId: raw,
  petName: raw,
  petLevel: raw,
  petStarId: raw,
  petStar: raw,
  petShowStar: raw,
  petEvo: raw,
  petEvolution: raw,
  petRedQuench: raw,
  petRedQuenchSlot: raw,
  petQuenches: raw,
};
const source = z.object(petFields);
const profile = z.object({ role: source, ...petFields });
const petData = z.object({ petUId: uid.nullish(), pets: raw });
const pet = z.object({
  petId: count.optional(),
  petUId: uid.nullish(),
  uId: uid.nullish(),
  name: gameText.catch(null),
  petName: gameText.catch(null),
  level: metric,
  starId: metric,
  star: metric,
  showStar: metric,
  evolution: metric,
  petEvo: metric,
  redQuench: metric,
  redQuenchSlot: metric,
  quenchHoles: metric,
  quenches: raw,
});
type Pet = z.infer<typeof pet>;
const slots = boundedRows(
  z.object({ color: metric, colorId: metric })
    .transform((q) => q.color ?? q.colorId)
    .pipe(z.int().nonnegative()),
  32,
);

function attributes(row: Pet) {
  const name = row.name ?? row.petName;
  const evolution = row.evolution ?? row.petEvo;
  const colors = row.quenches == null ? undefined : slots.safeParse(row.quenches).data;
  const redQuench = colors?.length
    ? colors.filter((color) => color === 6).length
    : row.redQuench ?? row.redQuenchSlot ?? colors?.length;
  const quenchHoles = colors?.length || row.quenchHoles;
  return {
    ...(name ? { name } : {}),
    ...(row.level !== undefined ? { level: row.level } : {}),
    ...(row.starId ? { starId: row.starId } : {}),
    ...(row.star !== undefined && row.star <= 105 ? { star: row.star } : {}),
    ...(row.showStar !== undefined && row.showStar <= 20
      ? { showStar: row.showStar } : {}),
    ...(evolution !== undefined && evolution <= 2 ? { evolution } : {}),
    ...(redQuench !== undefined ? { redQuench } : {}),
    ...(quenchHoles !== undefined ? { quenchHoles } : {}),
  };
}

const instance = (row?: Pet) => row?.petUId || row?.uId || undefined;

// A petId identifies a species. Never select the first pet in the bag or
// substitute another copy when the active instance is known.
function inventoryPet(pets: unknown, petId?: number, petUId?: string) {
  if (!pets || typeof pets !== "object" || (!petId && !petUId)) return;
  const slots = Object.keys(pets);
  if (slots.length > 256) return;
  let match: Pet | undefined;
  for (const slot of slots) {
    if (!petUId && slot !== "-1") continue;
    const row = pet.safeParse((pets as Record<string, unknown>)[slot]).data;
    if (!row?.petId || (petId && row.petId !== petId)) continue;
    if (petUId && instance(row) !== petUId) continue;
    if (match) return;
    match = row;
  }
  return match;
}

type PetSummary = { petId: number } & ReturnType<typeof attributes>;
export interface PetSelection {
  pet?: PetSummary | null;
  petUId?: string;
}

function selection(side: z.infer<typeof source>): PetSelection | undefined {
  if (side.pet === null || side.petId === null) return { pet: null };
  if (side.pet === undefined && side.petId === undefined && side.petUId === undefined &&
      side.showPet === undefined && side.petData === undefined) return;
  const direct = side.pet === undefined ? undefined : pet.safeParse(side.pet).data;
  const flat = pet.safeParse({
    petId: side.petId,
    petUId: side.petUId,
    name: side.petName,
    level: side.petLevel,
    starId: side.petStarId,
    star: side.petStar,
    showStar: side.petShowStar,
    evolution: side.petEvolution,
    petEvo: side.petEvo,
    redQuench: side.petRedQuench,
    redQuenchSlot: side.petRedQuenchSlot,
    quenches: side.petQuenches,
  }).data;
  const show = side.showPet == null ? undefined : pet.safeParse(side.showPet).data;
  const data = side.petData == null ? undefined : petData.safeParse(side.petData).data;
  const id = direct?.petId ?? flat?.petId ?? show?.petId;
  const petUId = instance(direct) ?? instance(flat) ?? data?.petUId ?? instance(show);
  const equipped = inventoryPet(data?.pets, id, petUId);
  const petId = id ?? equipped?.petId;
  if (!petId) {
    if (petUId) return;
    if (id === 0 || side.showPet === null ||
        flat?.petUId === "" || direct?.petUId === "" || data?.petUId === "")
      return { pet: null };
    return;
  }
  const result: PetSummary = { petId };
  for (const row of [show, flat, direct, equipped]) {
    if (!row || (row.petId !== undefined && row.petId !== petId)) continue;
    if (petUId && instance(row) && instance(row) !== petUId) continue;
    Object.assign(result, attributes(row));
  }
  return { pet: result, ...(petUId ? { petUId } : {}) };
}

// Keep instance IDs inside the protocol/query boundary. An explicit empty
// formation or a different instance cannot be overridden by a profile read.
function mergePet(current?: PetSelection, extra?: PetSelection): PetSelection | undefined {
  if (current?.pet === undefined) return extra;
  if (!current.pet || !extra?.pet || current.pet.petId !== extra.pet.petId ||
      (current.petUId && extra.petUId && current.petUId !== extra.petUId))
    return current;
  return {
    pet: { ...extra.pet, ...current.pet },
    petUId: current.petUId ?? extra.petUId,
  };
}

export function readPet(...sides: (z.infer<typeof source> | undefined)[]) {
  let result: PetSelection | undefined;
  for (const side of sides) {
    if (side) result = mergePet(result, selection(side));
  }
  return result;
}

export function parseSelfPet(data: unknown) {
  const body = profile.safeParse(data).data;
  return readPet(body?.role, body)?.pet;
}

export function resolveOpponentPet(team: PetSelection, detail: PetSelection) {
  return mergePet(team, detail)?.pet;
}
