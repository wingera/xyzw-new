import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { TeamSnapshot } from "@xyzw/contracts";
import {
  activeHeroes,
  artifactOf,
  growthOf,
  operationHero,
  type OperationActor,
  type parseCurrentLineups,
} from "@xyzw/protocol";
import { formatHeroLabel } from "@xyzw/shared";
import { stale } from "../lineupReview.js";

type Hero = TeamSnapshot["heroes"][number];
type Slots = Pick<ReturnType<typeof parseCurrentLineups>, "state" | "slotInfo">;
const zero = z.literal(0);
const base = z.object({
  level: z.literal(1),
  curQuenchId: zero,
  quenchTimes: zero,
  quenchAttackExt: zero,
  quenchDefenseExt: zero,
  quenchHpExt: zero,
});
const emptyFace = z.union([
  z.array(z.null()).max(12),
  z
    .record(z.string().regex(/^(?:\d|1[0-2])$/), z.null())
    .refine((rows) => Object.keys(rows).length <= 12),
]);
const piece = base.extend({
  quenchTimes2: zero.optional(),
  quenches: emptyFace.nullish(),
  quenches2: emptyFace.nullish(),
  curEnchantUId: z.literal([0, 0n, "0"]).nullish(),
});
const basicSet = z.strictObject({ 1: piece, 2: piece, 3: piece, 4: piece });

export function isBasicLoadout(h: Hero) {
  return (
    h.loadout?.fish === (h.fish ?? null) &&
    h.loadout.pearlId === null &&
    !h.pearls &&
    !h.gearFingerprint &&
    !h.equipmentAnchors &&
    !h.quench &&
    !h.enchant &&
    !h.blessings?.length &&
    basicSet.safeParse(h.equip).success
  );
}

export type BasicMatch = {
  teamId: number;
  wanted: Hero;
  excluded: number[];
};

// Use the deployed team only. A bench full of identical starter gear is
// never a source. Position is a guard for the selected pair, not a tie-break.
export function uniqueBasicSource(
  match: BasicMatch,
  actor: OperationActor,
  slots: Slots,
) {
  const { teamId, wanted, excluded } = match;
  const label = formatHeroLabel(wanted.heroId);
  const slot = slots.state.items.find((s) => s.teamId === teamId);
  if (slots.state.active !== teamId || !slot)
    throw stale(`请先切到 ${teamId} 号卡槽并同步实际出战阵容，再核对${label}`);
  if (!actor.battleTeam)
    throw stale(`未读到实际出战阵容，无法确认${label}的替换对象`);
  const active = activeHeroes(actor);
  const candidates: Array<{ heroId: number; position: number }> = [];
  for (const { position, heroId } of slot.heroes) {
    if (excluded.includes(heroId)) continue;
    if (active[position] !== heroId || heroId < 101 || heroId > 599)
      throw stale("出战武将与卡槽不一致，请重新同步");
    const hero = operationHero(actor, heroId);
    if (!isDeepStrictEqual(growthOf(hero), wanted.growth)) continue;
    const equipment = hero.equipment ?? hero.equips;
    if (
      (hero.equipment && hero.equips) ||
      !basicSet.safeParse(equipment).success
    )
      continue;
    const pearl = slots.slotInfo[teamId]?.teamInfo[position]?.pearlId;
    if (hero.artifactId == null || pearl == null)
      throw stale(
        `${label}的候选武将缺少鱼灵或鱼珠记录，无法确认装配，请重新同步`,
      );
    const loadout = artifactOf(hero);
    // The fish is removable. A different fish cannot disqualify the
    // only matching set or resolve a tie between two identical sets.
    if (pearl > 0 || (loadout.pearlId ?? 0) > 0)
      throw stale(`${label}的候选武将带有鱼珠，请先核对装配`);
    candidates.push({ heroId, position });
  }
  if (candidates.length !== 1)
    throw stale(
      candidates.length
        ? `${label}有多名等级、阶数和四件基础装备相同的在阵候选，无法唯一决定替换对象`
        : `${label}在当前阵容中没有等级、阶数和四件基础装备均相符的可替换武将`,
    );
  return candidates[0]!;
}
