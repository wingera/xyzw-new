import { createHash } from "node:crypto";
import { z } from "zod";
import {
  HeroCrystalSnapshotSchema,
  HeroEquipmentSchema,
  HeroQuenchFaceSchema,
  TeamSnapshotSchema,
  TeamsSchema,
  type TeamSnapshot,
} from "@xyzw/contracts";
import {
  crystalOf,
  equipmentOf,
  extractHeroSkinId,
  uniqueEquipmentInstances,
  parseOperationActor, operationHero, growthOf, enchantLinks,
  parseLineupQuenches,
  type OperationActor,
} from "@xyzw/protocol";
import {
  checkLoginServer,
  readLoginServer,
  readProfileRoleId,
} from "../../wechat/direct.js";
import type { Send } from "../../../core/gameCommand.js";
import { readLineupState } from "./lineups.js";

const id = z.int().positive();
const map = <S extends z.ZodType>(value: S) =>
  z
    .record(z.string().regex(/^(0|[1-9]\d{0,15})$/), value)
    .refine((r) => Object.keys(r).length <= 2048);
const item = z.object({
  heroId: id.optional(),
  level: id.max(6000).optional().catch(undefined),
  order: z.int().min(0).max(19).optional().catch(undefined),
  skin: z.unknown().optional(),
  skinId: z.unknown().optional(),
  useSkin: z.unknown().optional(),
  artifactId: z.int().optional(),
  equipment: z.unknown().optional(),
  equips: z.unknown().optional(),
  trumpId: z.unknown().optional(),
  trumpId2: z.unknown().optional(),
  curTrump: z.unknown().optional(),
  crystal: z.unknown().optional(),
});
const profile = z.object({
  role: z.object({
    heroes: map(item)
      .refine((rows) =>
        Object.entries(rows).every(
          ([key, h]) =>
            id.safeParse(Number(key)).success &&
            (h.heroId === undefined || String(h.heroId) === key),
        ),
      )
      .optional()
      .catch(undefined),
    lordWeapon: map(z.object({ weaponId: id }))
      .optional()
      .catch(undefined),
    artifactBooks: map(z.object({ artifactId: z.int().optional() }))
      .optional()
      .catch(undefined),
    pearlMap: map(
      z.object({
        skillId: z.int().nonnegative().optional(),
        slotMap: TeamSnapshotSchema.shape.clubTech.catch(undefined),
        artifactId: z.int().optional(),
      }),
    )
      .optional()
      .catch(undefined),
    legionResearch: TeamSnapshotSchema.shape.clubTech.catch(undefined),
  }),
});
const enchantments = map(
  z.object({ curEnchantUId: z.int().positive().optional().catch(undefined) }),
);

type Blessing = NonNullable<TeamSnapshot["heroes"][number]["blessings"]>[number];
export function lineupEquipment(actor: OperationActor) {
  const addresses = new Map<string, { heroId: number; part: Blessing["part"]; face: 0 | 1 }>();
  const fingerprints = new Map<number, string>();
  const parts = new Map<number, Map<number, string>>();
  const unique = uniqueEquipmentInstances(actor);
  for (const key of Object.keys(z.record(z.string(), z.unknown()).parse(actor.heroes))) {
    const heroId = Number(key);
    const h = operationHero(actor, heroId);
    const pairs: unknown[] = [];
    const current = new Map<number, string>();
    for (const part of [1, 2, 3, 4] as const) {
      let piece;
      try { piece = equipmentOf(h, part); } catch { continue; }
      for (const face of [0, 1] as const) {
        const uid = piece.ids[face];
        if (uid && unique.has(uid)) addresses.set(uid, { heroId, part, face });
      }
      const uid = piece.ids[piece.active];
      if (uid && unique.has(uid)) current.set(part, uid);
      if (piece.ids.some(id => id && unique.has(id))) pairs.push([part, ...piece.ids]);
    }
    if (pairs.length === 4) fingerprints.set(heroId, createHash("sha256").update(JSON.stringify(pairs)).digest("hex"));
    parts.set(heroId, current);
  }
  const blessings = new Map<number, Blessing[]>();
  if (actor.enchantMap != null) {
    const links = enchantLinks(actor);
    const incoming = new Map([...links].map(([from, to]) => [to, from]));
    for (const [heroId, current] of parts) {
      if (current.size !== 4) continue;
      const binding: Blessing[] = [];
      let complete = true;
      for (const [part, uid] of current) {
        const from = incoming.get(uid);
        if (!from) continue;
        const address = addresses.get(from);
        if (!address || address.part !== part) { complete = false; break; }
        binding.push({ part: address.part, sourceHeroId: address.heroId, face: address.face });
      }
      if (complete) blessings.set(heroId, binding);
    }
  }
  return { addresses, fingerprints, blessings };
}

export function lineupAssetIdentity(data: unknown) {
  try {
    const { role } = z.object({ role: z.unknown() }).parse(data);
    const gameRoleId = readProfileRoleId(data);
    const serverId = readLoginServer(role) ?? readLoginServer(data);
    if (!gameRoleId || serverId == null) return;
    checkLoginServer(data, serverId);
    return TeamSnapshotSchema.shape.crystalIdentity.safeParse({
      gameRoleId,
      serverId,
    }).data;
  } catch {
    // A profile missing complete identity is still useful for ordinary lineup comparison.
    return;
  }
}

function readCrystal(hero: z.infer<typeof item>) {
  try {
    const { trumpId, trumpId2, curTrump } = crystalOf(hero);
    if (hero.curTrump !== undefined && hero.curTrump !== curTrump) return;
    return HeroCrystalSnapshotSchema.safeParse({
      activeId: trumpId,
      reserveId: trumpId2,
      face: curTrump,
    }).data;
  } catch {
    return;
  }
}

export function lineupInventory(raw: unknown) {
  const role = profile.safeParse(raw).data?.role;
  const books = new Map<number, number | null>();
  for (const [key, book] of Object.entries(role?.artifactBooks ?? {})) {
    const fish = id.safeParse(Number(key)).data;
    if (fish && book.artifactId && book.artifactId > 0)
      books.set(book.artifactId, books.has(book.artifactId) ? null : fish);
  }
  const holders = new Map<number, number[]>();
  for (const [key, hero] of Object.entries(role?.heroes ?? {})) {
    if (!hero.artifactId || hero.artifactId < 1) continue;
    const owners = holders.get(hero.artifactId) ?? [];
    owners.push(Number(key));
    holders.set(hero.artifactId, owners);
  }
  return { role, books, holders };
}

export async function readLineupAssets(send: Send) {
  const { state, slotInfo, raw } = await readLineupState(send);
  const { role, books, holders } = lineupInventory(raw);
  const identity = lineupAssetIdentity(raw);
  const actor = identity ? (() => { try { return parseOperationActor(raw); } catch { return undefined; } })() : undefined;
  const gear = actor ? (() => { try { return lineupEquipment(actor); } catch { return undefined; } })() : undefined;
  let uniqueInstances: ReadonlySet<string> | undefined;
  if (identity && role?.heroes) {
    try {
      uniqueInstances = uniqueEquipmentInstances(role);
    } catch {
      // Incomplete inventory cannot prove that an instance belongs to one face.
    }
  }
  function heroAssets(heroId: number) {
    const hero = role?.heroes?.[heroId];
    const equipment = hero?.equipment ?? hero?.equips;
    const equipmentAnchors = parseLineupQuenches(equipment);
    const projected = HeroEquipmentSchema.safeParse(equipment).data;
    const equip = Object.fromEntries(
      Object.entries(projected ?? {}).filter(
        ([, part]) => Object.keys(part).length,
      ),
    );
    const parts = enchantments.safeParse(equipment).data;
    const active = Object.entries(parts ?? {}).flatMap(([part, e]) =>
      e.curEnchantUId ? [[part, e.curEnchantUId]] : [],
    );
    const fish = hero?.artifactId && books.get(hero.artifactId);
    const skinId = extractHeroSkinId(hero, heroId);
    const crystal = hero && identity ? readCrystal(hero) : undefined;
    const quench: NonNullable<TeamSnapshot["heroes"][number]["quench"]> = {};
    if (hero && identity && uniqueInstances && (hero.equipment || hero.equips)) {
      for (const part of [1, 2, 3, 4]) {
        try {
          const { active, ids: [first, second] } = equipmentOf(hero, part);
          if (
            !first || !second ||
            !uniqueInstances.has(first) || !uniqueInstances.has(second)
          )
            continue;
          quench[part] = HeroQuenchFaceSchema.parse({
            face: active,
            pairFingerprint: createHash("sha256")
              .update(JSON.stringify([identity, heroId, part, first, second]))
              .digest("hex"),
          });
        } catch {
          // Ignore an omitted or contradictory equipment part.
        }
      }
    }
    return {
      ...(skinId !== undefined && { skinId }),
      ...(equipmentAnchors && { equipmentAnchors }),
      ...(Object.keys(equip).length && { equip }),
      ...(active.length && { enchant: Object.fromEntries(active) }),
      ...(fish && { fish }),
      ...(crystal && { crystal }),
      ...(Object.keys(quench).length && { quench }),
    };
  }
  for (const team of state.items) {
    if (identity && actor) team.restorationIdentity = identity;
    if (identity) team.crystalIdentity = identity;
    if (identity && uniqueInstances?.size) team.quenchIdentity = identity;
    const slot = slotInfo?.[team.teamId];
    if (slot?.weapon && slot.weapon.weaponId > 0)
      team.toyId = slot.weapon.weaponId;
    if (role?.legionResearch) team.clubTech = role.legionResearch;
    for (const h of team.heroes) {
      Object.assign(h, heroAssets(h.heroId));
      const pearl = slot?.teamInfo[h.position]?.pearlId;
      if (actor) {
        try { h.growth = growthOf(operationHero(actor, h.heroId)); } catch { /* Legacy or incomplete growth data. */ }
        const fingerprint = gear?.fingerprints.get(h.heroId);
        if (fingerprint) h.gearFingerprint = fingerprint;
        const blessings = gear?.blessings.get(h.heroId);
        if (blessings) h.blessings = blessings;
        const itemId = role?.heroes?.[h.heroId]?.artifactId;
        if (itemId !== undefined && pearl !== undefined && (itemId <= 0 || h.fish))
          h.loadout = { fish: h.fish ?? null, pearlId: pearl > 0 ? pearl : null };
      }
      if (pearl && pearl > 0) {
        const metadata = role?.pearlMap?.[pearl];
        h.pearls = {
          id: pearl,
          ...(metadata?.skillId !== undefined && { skillId: metadata.skillId }),
          ...(metadata?.slotMap && { slotMap: metadata.slotMap }),
        };
      }
    }
  }
  return {
    state: TeamsSchema.parse(state),
    role,
    books,
    holders,
    heroAssets,
    slotInfo,
    actor, gear, identity,
  };
}
export type LineupObservation = Awaited<ReturnType<typeof readLineupAssets>>;
export async function currentLineups(send: Send) {
  return (await readLineupAssets(send)).state;
}
