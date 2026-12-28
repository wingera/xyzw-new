import { z } from "zod";
import {
  arenaBody,
  arenaObject,
  arenaRows,
  parseArenaArea,
  parseArenaCandidates,
} from "./arena/players.js";

const positive = z.union([
  z.int().positive(),
  z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
    .pipe(z.int().positive()),
]);
const battleId = z
  .union([z.int().positive(), z.bigint().positive(), z.string()])
  .transform(String)
  .pipe(z.string().regex(/^[1-9]\d{0,39}$/));
const accepted = z.object({ success: z.literal(true).optional() });

function one<T extends string | number>(values: (T | undefined)[]) {
  const known = new Set(values.filter((v): v is T => v !== undefined));
  if (known.size !== 1) throw new Error("Missing or ambiguous battle identity");
  return [...known][0]!;
}

const version = accepted.extend({
  version: positive.optional(),
  battleVersion: positive.optional(),
  battleData: z.object({ version: positive.optional() }).optional(),
});
export function parseBattleVersion(data: unknown) {
  const result = version.parse(data);
  return one([
    result.battleData?.version,
    result.version,
    result.battleVersion,
  ]);
}

const right = z.object({ roleId: positive.optional() });
const receipt = accepted.extend({
  battleId: battleId.optional(),
  targetId: positive.optional(),
  oppositeId: positive.optional(),
  battleData: z
    .object({
      id: battleId.optional(),
      targetId: positive.optional(),
      accept: right.optional(),
      rightTeam: right.optional(),
      result: z.unknown().optional(),
    })
    .optional(),
});

// Battle IDs are opaque. Converting a BON int64 to Number can merge two fights.
export function parseBattleId(data: unknown, targetId?: number) {
  const result = receipt.parse(data);
  const battle = result.battleData;
  if (targetId !== undefined) {
    const raw = battle?.result;
    const details = z
      .object({ accept: right.optional(), defender: right.optional() })
      .nullish()
      .parse(
        typeof raw === "string"
          ? JSON.parse(z.string().max(262144).parse(raw))
          : raw,
      );
    one([
      targetId,
      result.targetId,
      result.oppositeId,
      battle?.targetId,
      battle?.accept?.roleId,
      battle?.rightTeam?.roleId,
      details?.accept?.roleId,
      details?.defender?.roleId,
    ]);
  }
  return one([battle?.id, result.battleId]);
}

function hasArenaPhaseEvidence(phaseInfo: unknown) {
  if (phaseInfo == null) return false;
  for (const row of arenaRows(phaseInfo, 100)) {
    const entry = arenaObject.safeParse(row).data;
    if (!entry) continue;
    if (
      positive.safeParse(entry.phase).success ||
      positive.safeParse(entry.areaId).success ||
      positive.safeParse(entry.groupId).success ||
      positive.safeParse(entry.id).success ||
      positive.safeParse(entry.weekRank).success ||
      positive.safeParse(entry.rank).success
    )
      return true;
  }
  return false;
}

export function checkArenaArea(data: unknown) {
  // Empty off-hours replies are displayable but cannot authorize a fight.
  const rawArea = arenaBody(data).areaArena;
  if (rawArea == null) throw new Error("Missing arena area evidence");
  const area = arenaObject.parse(rawArea);
  const { rank } = parseArenaArea(data);
  if (
    !rank &&
    !positive.safeParse(area.id).success &&
    !positive.safeParse(area.phase).success &&
    !positive.safeParse(area.areaId).success &&
    !positive.safeParse(area.groupId).success &&
    !hasArenaPhaseEvidence(area.phaseInfo)
  )
    throw new Error("Missing arena area evidence");
}

// Numeric target IDs are required by fight_startareaarena. Display-only IDs
// may exceed Number.MAX_SAFE_INTEGER and must never be rounded into a write.
export function parseArenaTargets(data: unknown) {
  return parseArenaCandidates(data).map((row) => ({
    targetId: positive.parse(row.roleId),
    lineupType: row.lineupType ?? undefined,
  }));
}

const arenaFreeUint = z.union([
  z.int().nonnegative(),
  z
    .bigint()
    .nonnegative()
    .max(BigInt(Number.MAX_SAFE_INTEGER))
    .transform(Number),
  z
    .string()
    .regex(/^\d{1,16}$/)
    .transform(Number)
    .pipe(z.int().nonnegative()),
]);
const arenaFreeTimestamp = z
  .union([
    arenaFreeUint.transform((v) => (v < 1_000_000_000_000 ? v * 1000 : v)),
    z.date().transform((v) => v.getTime()),
  ])
  .pipe(z.int().nonnegative());
const arenaFreeKey = "area:arena:last";
const arenaFreeState = z.object({
  role: z.object({
    statistics: z.record(z.string(), z.unknown()).optional(),
    stat: z.record(z.string(), z.unknown()).optional(),
    statisticsTime: z.record(z.string(), z.unknown()).optional(),
  }),
});

// Return only evidence present in the role response for daily free arena tries.
export function parseArenaFreeCounters(data: unknown) {
  const role = arenaFreeState.safeParse(data).data?.role;
  if (!role) return null;
  const rawTime = role.statisticsTime?.[arenaFreeKey];
  const rawCount = role.statistics?.[arenaFreeKey] ?? role.stat?.[arenaFreeKey];
  if (rawTime === undefined && rawCount === undefined) return null;
  const parsedTime = arenaFreeTimestamp.safeParse(rawTime);
  if (!parsedTime.success) return null;
  const parsedCount =
    rawCount === undefined
      ? { success: true as const, data: 0 }
      : arenaFreeUint.safeParse(rawCount);
  if (!parsedCount.success) return null;
  return { lastAt: parsedTime.data, used: parsedCount.data };
}
