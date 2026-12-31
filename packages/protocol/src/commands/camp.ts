import { z } from "zod";
import { extractHeroSkinId } from "./heroAppearance.js";

const uint = z.int().nonnegative();
const defender = z.object({
  nodeId: uint.optional(),
  roleId: z.int().positive().optional(),
  defeated: z.boolean().optional(),
  mirror: z.boolean().optional(),
  challengeCnt: uint.optional(),
  failCnt: uint.optional(),
});
const roster = z.union([
  z.array(defender).max(100),
  z
    .record(z.string().regex(/^(0|[1-9]\d{0,15})$/), defender)
    .refine((rows) => Object.keys(rows).length <= 100),
]);
const reply = z.object({
  siege: z
    .object({
      attackMap: z
        .record(
          z.string().regex(/^\d{6}$/),
          z.object({
            attackCnt: uint.optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  club: z
    .object({
      phase: z.union([z.string().regex(/^\d{6}$/), z.literal("")]).nullish(),
      oppoMap: z.record(z.string().max(32), z.unknown()).optional(),
    })
    .optional(),
});
const opponent = z.object({ defenders: roster.optional() });
const memberKey = z
  .union([
    z.int().positive(),
    z.bigint().positive(),
    z.string().regex(/^[1-9]\d{0,30}$/),
  ])
  .transform(String);
const membership = z.object({
  legionId: memberKey,
  phase: z.string().regex(/^\d{6}$/),
  members: z
    .record(z.string(), z.object({ roleId: memberKey }))
    .refine((m) => Object.keys(m).length <= 100),
});
const opening = z.object({
  success: z.literal(true).optional(),
  club: membership,
  siege: z.object({
    roleId: memberKey,
    taskResetTime: uint.positive().max(253402300799),
    signUpMap: z.record(z.string(), z.unknown()),
  }),
});

// The server creates today's entry on the first attack. Old records alone
// cannot establish a fresh zero. Require a current reset and signed-up member.
function openingDay(
  data: unknown,
  day: string,
  weekday: number,
  phase: string,
  history: string[],
) {
  const parsed = opening.safeParse(data);
  if (!parsed.success) return;
  const { siege, club } = parsed.data;
  const reset = siege.taskResetTime * 1000;
  const date = new Date(reset + 28800000);
  const stamp = (d: Date) => d.toISOString().slice(2, 10).replaceAll("-", "");
  if (
    reset > Date.now() ||
    stamp(date) !== day ||
    date.getUTCDay() !== weekday ||
    ![2, 3, 4].includes(weekday) ||
    stamp(new Date(date.getTime() - (weekday - 1) * 86400000)) !== phase ||
    club.phase !== phase ||
    memberKey.safeParse(siege.signUpMap[phase]).data !== club.legionId ||
    Object.values(club.members).filter((m) => m.roleId === siege.roleId)
      .length !== 1 ||
    history.some(
      (key) =>
        key >= day ||
        !z.iso
          .date()
          .safeParse(
            "20" + key.slice(0, 2) + "-" + key.slice(2, 4) + "-" + key.slice(4),
          ).success,
    )
  )
    return;
  return { roleId: siege.roleId, legionId: club.legionId, reset };
}

// Only today's roster is relevant. Array indices do not identify camp nodes.
function readCamp(
  data: unknown,
  day: string,
  weekday: number,
  expectedPhase?: string,
) {
  const { siege, club } = reply.parse(data);
  const map = siege?.attackMap;
  const raw = club?.oppoMap?.[weekday];
  const first =
    expectedPhase && map && !Object.hasOwn(map, day) && raw !== undefined
      ? openingDay(data, day, weekday, expectedPhase, Object.keys(map))
      : undefined;
  const used = map?.[day]?.attackCnt ?? (first ? 0 : null);
  const stale =
    (!!expectedPhase && !!club?.phase && club.phase !== expectedPhase) ||
    (!first &&
      !!map &&
      !Object.hasOwn(map, day) &&
      Object.keys(map).length > 0);
  if (stale) return { used, stale, targets: null };
  const defenders =
    raw === undefined ? undefined : opponent.parse(raw).defenders;
  if (!defenders || used === null) return { used, stale, targets: null };

  const nodes = new Set<number>();
  const targets = [];
  for (const [key, row] of Object.entries(defenders)) {
    const nodeId = Array.isArray(defenders)
      ? row.nodeId
      : uint.parse(Number(key));
    if (
      row.roleId === undefined ||
      nodeId === undefined ||
      (row.nodeId !== undefined && row.nodeId !== nodeId) ||
      nodes.has(nodeId)
    )
      return { used, stale, targets: null };
    nodes.add(nodeId);
    const wins = (row.challengeCnt ?? 0) - (row.failCnt ?? 0);
    if (wins < 0) return { used, stale, targets: null };
    targets.push({
      nodeId,
      roleId: row.roleId,
      challengeCnt: row.challengeCnt ?? null,
      failCnt: row.failCnt ?? null,
      defeated: row.defeated === true || wins >= 5,
      ...(row.mirror === undefined ? {} : { mirror: row.mirror }),
    });
  }
  return { used, stale, targets, first };
}

export function parseCampPreview(
  data: unknown,
  day: string,
  weekday: number,
  expectedPhase?: string,
) {
  const { used, stale, targets } = readCamp(data, day, weekday, expectedPhase);
  return {
    used,
    stale,
    targets:
      targets?.map(({ nodeId, roleId, defeated }) => ({
        nodeId,
        roleId,
        defeated,
      })) ?? null,
  };
}
const tier = z.object({
  club: z.object({ dan: z.int().min(1).max(7).catch(0) }).optional(),
});
export function parseCampRoster(
  data: unknown,
  day: string,
  weekday: number,
  expectedPhase?: string,
) {
  const { club } = tier.parse(data);
  return {
    ...readCamp(data, day, weekday, expectedPhase),
    dan: club?.dan || null,
  };
}

const id = z.int().positive();
const ownerId = z
  .union([
    z.int().positive().transform(String),
    z
      .bigint()
      .positive()
      .max(10n ** 32n - 1n)
      .transform(String),
    z.string().regex(/^[1-9]\d{0,31}$/),
  ]);
const power = z.union([
  uint,
  z
    .bigint()
    .nonnegative()
    .max(10n ** 40n - 1n),
  z.string().regex(/^\d{1,40}$/),
]);
const hero = z.union([
  id,
  z.object({
    id: id.optional(),
    heroId: id.optional(),
    hid: id.optional(),
    power: power.optional(),
    skin: z.unknown().optional(),
    skinId: z.unknown().optional(),
    useSkin: z.unknown().optional(),
  }),
]);
const lineup = z.union([
  z.array(hero).min(1).max(5),
  z.record(z.string().regex(/^[0-4]$/), hero),
]);
const identity = z.object({ roleId: ownerId.optional(), id: ownerId.optional() });
const team = z.object({
  roleId: ownerId.optional(),
  role: identity.optional(),
  power: power.optional(),
  battleTeam: lineup.optional(),
  heroes: lineup.optional(),
  team: lineup.optional(),
});
const targetTeam = z.object({
  targetId: ownerId.optional(),
  roleId: ownerId.optional(),
  role: identity.optional(),
  roleBattleTeam: team.optional(),
  teamInfo: team.optional(),
  team: team.optional(),
  battleTeam: team.optional(),
});
function parseTargetTeamCore(data: unknown, targetId: number) {
  const reply = targetTeam.parse(data);
  const sources = [
    reply.roleBattleTeam,
    reply.teamInfo,
    reply.team,
    reply.battleTeam,
  ].filter((x) => x !== undefined);
  if (sources.length !== 1) return null;
  const t = sources[0];
  if (!t) return null;
  const containers = [t.battleTeam, t.heroes, t.team].filter(
    (x) => x !== undefined,
  );
  if (containers.length !== 1) return null;
  const owners = [
    reply.targetId,
    reply.roleId,
    reply.role?.roleId,
    reply.role?.id,
    t.roleId,
    t.role?.roleId,
    t.role?.id,
  ].filter((x) => x !== undefined);
  const expectedOwner = String(targetId);
  if (!owners.length || owners.some((x) => x !== expectedOwner)) return null;
  const container = containers[0];
  const rawRows: Array<[string | null, z.infer<typeof hero>]> = Array.isArray(
    container,
  )
    ? container.map((row) => [null, row])
    : Object.entries(container ?? {});
  if (!rawRows.length) return null;
  const entries: Array<{ heroId: number; slot?: number; skinId?: number }> = [];
  const seen = new Set<number>();
  let total: bigint | null = 0n;
  for (const [slotKey, row] of rawRows) {
    const ids =
      typeof row === "number"
        ? [row]
        : [row.id, row.heroId, row.hid].filter((x) => x !== undefined);
    const heroId = ids[0];
    if (!heroId || ids.some((x) => x !== heroId) || seen.has(heroId))
      return null;
    seen.add(heroId);
    const slot =
      slotKey !== null && /^[0-4]$/.test(slotKey)
        ? Number(slotKey) + 1
        : undefined;
    const skinId =
      typeof row === "number" ? undefined : extractHeroSkinId(row, heroId);
    entries.push({
      heroId,
      ...(slot !== undefined ? { slot } : {}),
      ...(skinId !== undefined ? { skinId } : {}),
    });
    if (typeof row === "number" || row.power === undefined) total = null;
    else if (total !== null) total += BigInt(row.power);
  }
  entries.sort((a, b) => a.heroId - b.heroId);
  const resolvedPower =
    total !== null && (total > 0n || t.power === undefined)
      ? total.toString()
      : t.power !== undefined
        ? BigInt(t.power).toString()
        : null;
  return { entries, teamPower: resolvedPower };
}
export function parseCampTeam(data: unknown, targetId: number) {
  const parsed = parseTargetTeamCore(data, targetId);
  if (!parsed) return null;
  return {
    heroes: parsed.entries.map((entry) => entry.heroId),
    teamPower: parsed.teamPower,
  };
}
export function parsePeachTeam(data: unknown, targetId: number) {
  const parsed = parseTargetTeamCore(data, targetId);
  if (!parsed) return null;
  const slots = parsed.entries.flatMap((entry) =>
    entry.slot !== undefined ? [{ heroId: entry.heroId, slot: entry.slot }] : [],
  );
  const skins = parsed.entries.flatMap((entry) =>
    entry.skinId !== undefined
      ? [{ heroId: entry.heroId, skinId: entry.skinId }]
      : [],
  );
  return {
    heroes: parsed.entries.map((entry) => entry.heroId),
    teamPower: parsed.teamPower,
    ...(slots.length > 0 ? { slots } : {}),
    ...(skins.length > 0 ? { skins } : {}),
  };
}

const participant = z.object({
  club: membership,
  siege: z.object({
    roleId: memberKey,
    attackMap: z.record(
      z.string().regex(/^\d{6}$/),
      z.object({ attackCnt: uint, aSuccessCnt: uint, buyCnt: uint }),
    ),
  }),
});
export function parseCampParticipant(
  data: unknown,
  day: string,
  phase: string,
) {
  const parsed = participant.safeParse(data);
  if (!parsed.success) return;
  const { club, siege } = parsed.data,
    record = siege.attackMap[day];
  if (
    !record ||
    record.aSuccessCnt > record.attackCnt ||
    record.buyCnt > record.attackCnt ||
    club.phase !== phase ||
    Object.values(club.members).filter((m) => m.roleId === siege.roleId)
      .length !== 1
  )
    return;
  return { roleId: siege.roleId, legionId: club.legionId, ...record };
}
