import { z } from "zod";
import { parseLineupSlots } from "./push.js";
import { gameId, sameValue } from "./queryFields.js";

const equipmentId = z.int().min(-1);
const pearl = z.object({ pearlId: equipmentId.optional().catch(undefined) });
const slotAssets = z.object({
  weapon: z.object({ weaponId: equipmentId }).optional().catch(undefined),
  teamInfo: z.record(z.string().regex(/^[0-5]$/), pearl.catch({})),
});
const presetAssets = z.object({
  presetTeamInfo: z.object({
    roleId: gameId.optional(),
    presetTeamInfo: z.record(
      z.string(),
      slotAssets.optional().catch(undefined),
    ),
  }),
});
const position = z.int().min(0).max(4);
const heroId = z.int().positive();
const deployed = z.union([
  z
    .int()
    .nonnegative()
    .transform((heroId) => ({
      heroId,
      battleTeamSlot: undefined,
      pearlId: undefined,
    })),
  pearl
    .extend({
      heroId: z.int().nonnegative().optional(),
      id: z.int().nonnegative().optional(),
      battleTeamSlot: position.optional(),
    })
    .transform((v) => ({
      ...v,
      heroId: z.int().nonnegative().parse(sameValue(v.heroId, v.id)),
    })),
]);
const roster = z
  .record(
    z.string().regex(/^[1-9]\d{0,15}$/),
    pearl.extend({
      heroId: heroId.optional(),
      battleTeamSlot: z.int().min(-1).max(4).optional(),
    }),
  )
  .refine((rows) => Object.keys(rows).length <= 2048);
const profile = z.object({
  role: z.object({
    roleId: gameId.optional(),
    id: gameId.optional(),
    lordWeaponId: equipmentId.nullish(),
    heroes: roster.nullish(),
    battleTeam: z.record(z.string().regex(/^[0-4]$/), deployed).optional(),
  }),
});

function deployedHeroes(role: z.infer<typeof profile>["role"]) {
  const team = new Map<number, number>();
  const { battleTeam } = role;
  for (const [key, row] of Object.entries(battleTeam ?? {})) {
    const pos = Number(key);
    sameValue(pos, row.battleTeamSlot);
    if (row.heroId) team.set(pos, row.heroId);
  }
  const positions = new Map([...team].map(([pos, id]) => [id, pos]));
  if (positions.size !== team.size) throw new Error("Duplicate deployed hero");
  let hasSlots = false;
  for (const [key, hero] of Object.entries(role.heroes ?? {})) {
    const slot = hero.battleTeamSlot;
    if (slot === undefined) continue;
    hasSlots = true;
    const id = heroId.parse(Number(key));
    sameValue(id, hero.heroId);
    if (battleTeam) {
      if ((positions.get(id) ?? -1) !== slot)
        throw new Error("Conflicting deployed hero");
    } else if (slot >= 0) {
      if (team.has(slot)) throw new Error("Duplicate deployed position");
      team.set(slot, id);
    }
  }
  // Older replies may omit both fields. An explicit empty team must stay empty.
  if (!battleTeam && !hasSlots) return;
  return [...team]
    .sort(([a], [b]) => a - b)
    .map(([position, heroId]) => ({ position, heroId }));
}

// The active preset can lag behind in-game edits. Only its slot number is
// authoritative. Other slots remain presets and explicit locks stay excluded.
export function parseCurrentLineups(info: unknown, raw: unknown) {
  const state = parseLineupSlots(info);
  const { presetTeamInfo: preset } = presetAssets.parse(info);
  const slotInfo = preset.presetTeamInfo;
  const { role } = profile.parse(raw);
  sameValue(preset.roleId, role.roleId, role.id);
  const live = deployedHeroes(role);
  const active = state.items.find((item) => item.teamId === state.active);
  let presetDiffers = false;
  if (active) {
    const previous = active.heroes;
    const slot = slotInfo[state.active];
    const teamInfo: z.infer<typeof slotAssets>["teamInfo"] = {};
    active.heroes = live ?? previous;
    presetDiffers = active.heroes.length !== previous.length;
    for (const { position, heroId } of active.heroes) {
      const row = role.battleTeam?.[position];
      const hero = role.heroes?.[heroId];
      sameValue(heroId, hero?.heroId);
      const sameHero = previous.some(
        (h) => h.position === position && h.heroId === heroId,
      );
      if (!sameHero) presetDiffers = true;
      const pearlId =
        hero?.pearlId ??
        row?.pearlId ??
        (sameHero ? slot?.teamInfo[position]?.pearlId : undefined);
      teamInfo[position] = { pearlId };
    }
    slotInfo[state.active] = {
      weapon:
        role.lordWeaponId == null
          ? slot?.weapon
          : { weaponId: role.lordWeaponId },
      teamInfo,
    };
  }
  return { state, slotInfo, presetDiffers, hasDeployment: live !== undefined };
}
