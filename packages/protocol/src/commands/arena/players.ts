import { z } from "zod";

export const arenaId = z
  .union([z.int().positive(), z.bigint().positive(), z.string()])
  .transform(String)
  .pipe(z.string().regex(/^[1-9]\d{0,31}$/));
export const arenaUint = z
  .union([
    z.int(),
    z
      .bigint()
      .nonnegative()
      .max(BigInt(Number.MAX_SAFE_INTEGER))
      .transform(Number),
    z
      .string()
      .regex(/^\d{1,16}$/)
      .transform(Number),
  ])
  .pipe(z.int().nonnegative());
export const arenaScore = z
  .union([
    z
      .number()
      .finite()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .transform(Math.floor),
    z
      .bigint()
      .nonnegative()
      .max(BigInt(Number.MAX_SAFE_INTEGER))
      .transform(Number),
    z
      .string()
      .trim()
      .regex(/^\d{1,16}(?:\.\d+)?$/)
      .transform((v) => Math.floor(Number(v))),
  ])
  .pipe(z.int().nonnegative());
const power = z
  .union([
    z.int().nonnegative(),
    z.bigint().nonnegative(),
    z
      .number()
      .finite()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .transform(Math.floor),
    z.string(),
  ])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,40}$/));
export const arenaName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}]+$/u)
  .nullish()
  .catch(null);
export const arenaImage = z.string().max(1024).nullish().catch(null);
const label = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[^\p{Cc}]+$/u);
export const arenaObject = z.record(z.string(), z.unknown());
const success = z.object({ success: z.literal(true).optional() });

export function arenaBody(data: unknown) {
  const outer = arenaObject.parse(data);
  success.parse(outer);
  const body =
    outer.body === undefined || outer.body === null
      ? outer
      : arenaObject.parse(outer.body);
  success.parse(body);
  return body;
}

export function arenaRows(value: unknown, limit: number) {
  const rows = Array.isArray(value)
    ? value
    : Object.values(arenaObject.parse(value));
  return z.array(z.unknown()).max(limit).parse(rows);
}

export function arenaList(body: Record<string, unknown>, fields: string[]) {
  const matches = fields.filter((key) => body[key] != null);
  if (matches.length > 1) throw new Error("Ambiguous arena lists");
  return matches[0];
}

export function arenaIdentity(ids: (string | null | undefined)[]) {
  const known = new Set(ids.filter((id): id is string => id != null));
  if (known.size > 1) throw new Error("Conflicting arena identity");
  return known.values().next().value ?? null;
}

// Match the old project's exact LINEUP_RULES order and labels.
// Preserve an explicit game label. Unknown teams stay unclassified.
export function arenaLineup(heroIds: readonly number[]) {
  const has = (...ids: number[]) => ids.every((id) => heroIds.includes(id));
  if (has(106, 111)) return "吴国";
  if (has(114, 111)) return "姜维";
  if (has(108, 112, 120)) return "毒爆";
  if (has(107, 116, 118)) return "吕赵";
  if (has(104, 110, 118)) return "三蜀";
  if (has(117, 113)) return "典韦";
  if (has(101, 113)) return "司马懿";
  if (has(103)) return "关羽";
  if (has(107, 116) && !has(118)) return "吕布";
  if (has(120, 104, 110)) return "控制毒";
  if (has(105, 104, 110)) return "控制吴";
  if (has(107, 108)) return "吕布华佗";
  return null;
}

const heroId = arenaUint.pipe(z.int().min(101).max(599));
const hero = z.union([
  heroId,
  z
    .object({ heroId: heroId.optional(), id: heroId.optional() })
    .refine((h) => !h.heroId || !h.id || h.id === h.heroId)
    .transform((h) => h.heroId ?? h.id)
    .pipe(z.int().min(101).max(599)),
]);
const lineup = z
  .union([
    z.array(hero).max(5),
    z
      .record(z.string().max(32), hero)
      .transform(Object.values)
      .pipe(z.array(hero).max(5)),
  ])
  .refine((ids) => new Set(ids).size === ids.length);
const nestedTeam = z
  .object({
    roleId: arenaId.nullish(),
    targetId: arenaId.nullish(),
    team: z.unknown(),
    heroes: z.unknown(),
    battleTeam: z.unknown(),
  })
  .partial();
const roleInfoShape = z
  .object({
    name: arenaName,
    roleName: arenaName,
    headImg: arenaImage,
    headUrl: arenaImage,
    avatarUrl: arenaImage,
    avatar: arenaImage,
  })
  .nullish();
export const arenaSide = z.object({
  roleId: arenaId.nullish(),
  targetId: arenaId.nullish(),
  name: arenaName,
  roleName: arenaName,
  headImg: arenaImage,
  headUrl: arenaImage,
  avatarUrl: arenaImage,
  avatar: arenaImage,
  roleInfo: roleInfoShape,
  lineupType: z.unknown().optional(),
  lineup: z.unknown().optional(),
  teamType: z.unknown().optional(),
  heroes: z.unknown().optional(),
  heroIds: z.unknown().optional(),
  heroList: z.unknown().optional(),
  battleTeam: z.unknown().optional(),
  team: z.unknown().optional(),
  teamInfo: z.unknown().optional(),
  targetTeam: z.unknown().optional(),
  roleBattleTeam: z.unknown().optional(),
});

export function arenaFormation(
  side: z.infer<typeof arenaSide>,
  ownerId?: string | null,
) {
  const labels = [side.lineupType, side.lineup, side.teamType].filter(
    (v) => v != null,
  );
  const types = new Set(labels.map((v) => label.safeParse(v).data));
  const sources = [side.heroIds, side.heroList, side.heroes, side.battleTeam];
  for (const value of [
    side.teamInfo,
    side.team,
    side.targetTeam,
    side.roleBattleTeam,
  ]) {
    if (!value) continue;
    const nested = nestedTeam.safeParse(value).data;
    if (nested)
      arenaIdentity([
        ownerId,
        side.roleId,
        side.targetId,
        nested.roleId,
        nested.targetId,
      ]);
    sources.push(nested?.heroes, nested?.team, nested?.battleTeam, value);
  }
  let heroIds: number[] | undefined;
  for (const source of sources) {
    if (!source || typeof source !== "object" || Object.keys(source).length > 5)
      continue;
    const ids = lineup.safeParse(source).data;
    if (ids?.length) {
      heroIds = ids;
      break;
    }
  }
  const direct = types.size === 1 ? [...types][0] : undefined;
  return {
    lineupType: direct ?? (types.size ? null : arenaLineup(heroIds ?? [])),
    ...(heroIds ? { heroIds } : {}),
  };
}

const scoreFields = z.object({
  rank: arenaUint.nullish(),
  weekRank: arenaUint.nullish(),
  score: arenaScore.nullish(),
  point: arenaScore.nullish(),
});
const player = arenaSide.extend({
  ...scoreFields.shape,
  id: arenaId.nullish(),
  serverId: arenaId.nullish(),
  power: power.nullish(),
});
function parsePlayer(value: unknown) {
  const row = player.parse(value);
  const roleId = arenaIdentity([row.roleId, row.targetId, row.id]);
  if (!roleId) throw new Error("Missing arena player");
  return {
    roleId,
    name:
      row.name ??
      row.roleName ??
      row.roleInfo?.name ??
      row.roleInfo?.roleName ??
      null,
    serverId: row.serverId ?? null,
    rank: (row.rank ?? row.weekRank) || null,
    score: row.score ?? row.point ?? null,
    power: row.power ?? null,
    headImg:
      row.headImg ??
      row.headUrl ??
      row.avatarUrl ??
      row.avatar ??
      row.roleInfo?.headImg ??
      row.roleInfo?.headUrl ??
      row.roleInfo?.avatarUrl ??
      row.roleInfo?.avatar ??
      null,
    ...arenaFormation(row, roleId),
  };
}
function players(rows: unknown[]) {
  const values = rows.map(parsePlayer);
  if (new Set(values.map((v) => v.roleId)).size !== values.length)
    throw new Error("Duplicate arena player");
  return values;
}

const candidateFields = [
  "targets",
  "target",
  "targetList",
  "roleList",
  "rankList",
  "list",
];

export function parseArenaCandidates(data: unknown) {
  if (data == null) return [];
  const body = Array.isArray(data) ? { list: data } : arenaBody(data);
  const field = arenaList(body, candidateFields);
  if (!field) {
    const hasNullList = candidateFields.some(
      (key) => Object.hasOwn(body, key) && body[key] == null,
    );
    if (
      hasNullList ||
      Object.keys(body).every((key) => key === "success" || key === "body")
    )
      return [];
    return players([body]);
  }
  const source = body[field];
  if (field === "target" && !Array.isArray(source)) {
    const single = arenaObject.parse(source);
    if (["roleId", "targetId", "id"].some((key) => Object.hasOwn(single, key)))
      return players([single]);
  }
  return players(arenaRows(source, 500));
}

export function parseArenaRanking(data: unknown, expectedType: 0 | 1) {
  const body = arenaBody(data);
  if (Object.keys(body).length === 0) {
    return {
      list: [],
      self: { roleId: null, rank: null, score: null },
    };
  }
  z.literal(expectedType).optional().parse(body.rankType);
  const rankingFields = ["list", "rankList", "arenaRankList"];
  const key = arenaList(body, rankingFields);
  const hasNullRanking =
    !key &&
    rankingFields.some((name) => Object.hasOwn(body, name) && body[name] == null);
  const source = key
    ? body[key]
    : hasNullRanking
      ? []
      : z.object({ list: z.unknown() }).parse(body.data).list;
  const list = players(arenaRows(source, 1000)).sort(
    (a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity),
  );
  const raw =
    body.myRank ??
    body.myInfo ??
    body.selfInfo ??
    body.myRankInfo ??
    body.self ??
    body.mine;
  const self = raw == null ? undefined : player.parse(raw);
  return {
    list,
    self: {
      roleId: arenaIdentity([self?.roleId, self?.id]),
      rank: (self?.rank ?? self?.weekRank) || null,
      score: self?.score ?? self?.point ?? null,
    },
  };
}

const optionalAreaUint = arenaUint.nullish().catch(null);
const optionalAreaScore = arenaScore.nullish().catch(null);
const areaScoreFields = z.object({
  rank: optionalAreaUint,
  weekRank: optionalAreaUint,
  score: optionalAreaScore,
  point: optionalAreaScore,
});
const phase = areaScoreFields.extend({
  createTime: optionalAreaUint,
  phase: z.union([z.string().max(64), z.int()]).nullish().catch(null),
});
const assignedPhase = z.object({
  phase: z.string().regex(/^\d{6}$/),
  areaId: arenaUint.pipe(z.int().positive()),
  groupId: arenaUint.pipe(z.int().positive()),
  success: z.literal(true).optional(),
});

const weekKey = z
  .string()
  .regex(/^\d{6}$/)
  .refine((key) => {
    const date =
      "20" + key.slice(0, 2) + "-" + key.slice(2, 4) + "-" + key.slice(4);
    return (
      z.iso.date().safeParse(date).success && new Date(date).getUTCDay() === 1
    );
  });

// Accept a null as a historical deletion only alongside a verified current
// assignment. Never authorize the fight with an old ranking or the key alone.
function arenaPhases(value: unknown) {
  const rows = arenaRows(value, 100);
  if (Array.isArray(value) || !rows.includes(null)) return rows;
  const entries = arenaObject.parse(value);
  const monday = new Date(Date.now() + 8 * 3600000);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const week = monday.toISOString().slice(2, 10).replaceAll("-", "");
  const current = assignedPhase.parse(entries[week]);
  z.literal(week).parse(current.phase);
  const historical = weekKey.refine((key) => key < week);
  for (const [key, row] of Object.entries(entries))
    if (row === null) historical.parse(key);
  return rows.filter((row) => row !== null);
}

export function parseArenaArea(data: unknown) {
  const rawArea = arenaBody(data).areaArena;
  if (rawArea == null) return { rank: null, score: null };
  const area = arenaObject.parse(rawArea);
  success.parse(area);
  if (Object.keys(area).length === 0) return { rank: null, score: null };
  const direct = areaScoreFields.parse(area);
  const latest =
    area.phaseInfo == null
      ? undefined
      : arenaPhases(area.phaseInfo)
          .map((row) => phase.parse(arenaObject.parse(row)))
          .sort(
            (a, b) =>
              (b.createTime ?? 0) - (a.createTime ?? 0) ||
              String(b.phase ?? "").localeCompare(String(a.phase ?? ""), "en", {
                numeric: true,
              }),
          )[0];
  return {
    rank:
      (latest?.weekRank ?? latest?.rank ?? direct.weekRank ?? direct.rank) ||
      null,
    score:
      latest?.score ?? latest?.point ?? direct.score ?? direct.point ?? null,
  };
}

export function parseArenaStatistics(data: unknown) {
  const role = z
    .object({
      statistics: arenaObject.nullish(),
      statisticsTime: arenaObject.nullish(),
    })
    .parse(arenaBody(data).role);
  const pick = (keys: string[]) => {
    for (const stats of [role.statistics, role.statisticsTime]) {
      if (!stats) continue;
      for (const key of keys) {
        const n = arenaUint.safeParse(stats[key]);
        if (n.success) return n.data;
      }
    }
    return null;
  };
  return {
    rank:
      pick(["arena:rank", "last:arena:rank", "arenarank", "rank:arena"]) ||
      null,
    score: pick(["arena:score", "arena:point", "arenascore", "score:arena"]),
  };
}

const teamOwner = arenaSide.extend({
  role: z
    .object({
      id: arenaId.nullish(),
      roleId: arenaId.nullish(),
      name: arenaName,
      roleName: arenaName,
      headImg: arenaImage,
      headUrl: arenaImage,
      avatarUrl: arenaImage,
      avatar: arenaImage,
    })
    .nullish(),
});
export function parseArenaTeam(data: unknown, targetId: string) {
  const root = teamOwner.parse(arenaBody(data));
  const team = teamOwner.nullish().parse(root.roleBattleTeam ?? root.teamInfo);
  if (root.roleBattleTeam && root.teamInfo)
    throw new Error("Ambiguous arena team");
  arenaIdentity([
    arenaId.parse(targetId),
    ...[root, team].flatMap((s) => [
      s?.roleId,
      s?.targetId,
      s?.role?.id,
      s?.role?.roleId,
    ]),
  ]);
  const details = arenaFormation(team ?? root, targetId);
  return {
    name:
      team?.name ??
      team?.roleName ??
      team?.role?.name ??
      team?.role?.roleName ??
      team?.roleInfo?.name ??
      team?.roleInfo?.roleName ??
      root.name ??
      root.roleName ??
      root.role?.name ??
      root.role?.roleName ??
      root.roleInfo?.name ??
      root.roleInfo?.roleName ??
      null,
    headImg:
      team?.headImg ??
      team?.headUrl ??
      team?.avatarUrl ??
      team?.avatar ??
      team?.role?.headImg ??
      team?.role?.headUrl ??
      team?.role?.avatarUrl ??
      team?.role?.avatar ??
      team?.roleInfo?.headImg ??
      team?.roleInfo?.headUrl ??
      team?.roleInfo?.avatarUrl ??
      team?.roleInfo?.avatar ??
      root.headImg ??
      root.headUrl ??
      root.avatarUrl ??
      root.avatar ??
      root.role?.headImg ??
      root.role?.headUrl ??
      root.role?.avatarUrl ??
      root.role?.avatar ??
      root.roleInfo?.headImg ??
      root.roleInfo?.headUrl ??
      root.roleInfo?.avatarUrl ??
      root.roleInfo?.avatar ??
      null,
    ...details,
  };
}
