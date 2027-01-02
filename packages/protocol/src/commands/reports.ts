import { z } from "zod";
import { parseDuelTeamHeroes } from "./heroAppearance.js";
import { petFields, readPet } from "./sparring/pet.js";

const uint = z.union([
  z.int().nonnegative(),
  z
    .string()
    .regex(/^\d{1,16}$/)
    .transform(Number)
    .pipe(z.int().nonnegative()),
]);
const id = z.union([
  z.string().regex(/^[1-9]\d{0,31}$/),
  z.int().positive().transform(String),
  z
    .bigint()
    .positive()
    .max(10n ** 32n - 1n)
    .transform(String),
]);
const name = z.string().trim().min(1).max(100);
const optionalRosterName = z
  .string()
  .trim()
  .max(100)
  .nullish()
  .transform((v) => (v ? v : undefined));
const roster = z.object({
  roleId: id.optional(),
  name: optionalRosterName,
  headImg: z.string().max(1024).nullish(),
  headUrl: z.string().max(1024).nullish(),
  avatar: z.string().max(1024).nullish(),
  avatarUrl: z.string().max(1024).nullish(),
});
const salt = roster
  .extend({
    winCnt: uint,
    loseCnt: uint.optional(),
    buildingCnt: uint.optional(),
    mCKCnt: uint.optional(),
  })
  .refine((row) => row.roleId || row.name);
const peach = roster
  .extend({
    roleInfo: roster.nullish(),
    killCnt: uint.nullish().transform((v) => v ?? 0),
    reviveCnt: uint.nullish().transform((v) => v ?? undefined),
    mCKCnt: uint.nullish().transform((v) => v ?? undefined),
  })
  .refine(
    (row) =>
      (row.roleId || row.roleInfo?.roleId || row.name || row.roleInfo?.name) &&
      (!row.roleId ||
        !row.roleInfo?.roleId ||
        row.roleId === row.roleInfo.roleId),
  );
type Member = {
  id: string | null;
  name: string | null;
  avatarUrl?: string | null;
  kills: number;
  deaths?: number;
  buildings?: number;
  revives?: number;
  streak?: number;
};
function totals(
  members: Member[],
  clubId: string | null,
  clubName: string | null,
) {
  const ids = members.flatMap((m) => (m.id ? [m.id] : []));
  if (new Set(ids).size !== ids.length) throw new Error("Repeated club member");
  function sum(key: "deaths" | "buildings" | "revives") {
    let result = 0;
    for (const m of members) {
      if (m[key] === undefined) return undefined;
      result += m[key];
    }
    return members.length ? uint.parse(result) : undefined;
  }
  return {
    id: clubId,
    name: clubName,
    memberCount: members.length,
    kills: uint.parse(members.reduce((total, m) => total + m.kills, 0)),
    members: members.sort((a, b) => b.kills - a.kills),
    sum,
  };
}
export function parseSalt(data: unknown) {
  const rows = z
    .object({ roleDetailsList: z.array(salt).max(500) })
    .parse(data).roleDetailsList;
  const { sum, ...own } = totals(
    rows.map((r) => ({
      id: r.roleId ?? null,
      name: r.name ?? null,
      avatarUrl: r.headImg ?? r.headUrl ?? r.avatarUrl ?? r.avatar ?? null,
      kills: r.winCnt,
      deaths: r.loseCnt,
      buildings: r.buildingCnt,
      streak: r.mCKCnt,
    })),
    null,
    null,
  );
  return { ...own, deaths: sum("deaths"), buildings: sum("buildings") };
}
export function parseClubAnnouncement(data: unknown, expectedId: string) {
  const club = z.object({
    id: id.optional(),
    legionId: id.optional(),
    name: name.optional(),
    announcement: z.string().trim().max(2000).nullish(),
  });
  const parsed = z
    .object({
      legionData: club.optional(),
      info: z.object({ legionData: club.optional() }).optional(),
    })
    .parse(data);
  const entry = parsed.legionData ?? parsed.info?.legionData;
  if (
    !entry ||
    (parsed.legionData && parsed.info?.legionData) ||
    (entry.id ?? entry.legionId) !== expectedId ||
    (entry.legionId && entry.legionId !== expectedId)
  )
    throw new Error("Club identity mismatch");
  return { name: entry.name, announcement: entry.announcement ?? null };
}
const saltRecord = z.object({
  roleInfo: z.object({ roleId: id, name: name.optional() }),
  killCnt: uint,
  dieCnt: uint.optional(),
  usedRI: uint.optional(),
  mCKCnt: uint.optional(),
});
export function parseSaltPair(
  data: unknown,
  own: ReturnType<typeof parseSalt>,
) {
  const { recordsMap } = z
    .object({ recordsMap: z.record(id, z.unknown()) })
    .parse(data);
  const entries = Object.entries(recordsMap);
  if (!entries.length || entries.length > 500) return null;
  let count = 0;
  for (const [, raw] of entries) {
    if (!Array.isArray(raw)) return null;
    count += raw.length;
    if (count > 10000) return null;
  }
  const ownIds = new Set(
    own.members.map((m) => m.id).filter((v) => v !== null),
  );
  if (!ownIds.size || ownIds.size !== own.members.length) return null;
  const seen = new Set<string>();
  const sides = entries.map(([clubId, raw]) => {
    const members = z
      .array(saltRecord)
      .max(500)
      .parse(raw)
      .map((r) => {
        const memberId = r.roleInfo.roleId;
        if (seen.has(memberId)) throw new Error("Repeated salt member");
        seen.add(memberId);
        return {
          id: memberId,
          name: r.roleInfo.name ?? null,
          kills: r.killCnt,
          deaths: r.dieCnt,
          revives: r.usedRI,
          streak: r.mCKCnt,
        };
      });
    return { clubId, members };
  });
  const ownSide = sides.find(
    (side) =>
      side.members.filter((m) => ownIds.has(m.id)).length === ownIds.size,
  );
  const other = sides.find((side) => side !== ownSide);
  if (!ownSide) return null;
  if (sides.length !== 2 || !other?.members.length)
    return { ownId: ownSide.clubId, ownMembers: ownSide.members, opponent: null };
  const { sum, ...team } = totals(other.members, other.clubId, null);
  return {
    ownId: ownSide.clubId,
    ownMembers: ownSide.members,
    opponent: { ...team, deaths: sum("deaths"), revives: sum("revives") },
  };
}
export function parseSaltOpponent(
  data: unknown,
  own: ReturnType<typeof parseSalt>,
) {
  return parseSaltPair(data, own)?.opponent ?? null;
}
export function hasPeachRecordForDay(record: unknown, day: string) {
  const { enemyLegionMap } = z
    .object({
      enemyLegionMap: z.record(z.string(), z.unknown()).nullish(),
    })
    .parse(record);
  if (!enemyLegionMap || !Object.hasOwn(enemyLegionMap, day)) return false;
  const rawEnemy = enemyLegionMap[day];
  if (rawEnemy == null) return false;
  const enemy = z
    .object({ id: z.union([id, z.literal(0), z.literal("0")]) })
    .parse(rawEnemy);
  return enemy.id !== 0 && enemy.id !== "0";
}
export function parsePeachPair(
  task: unknown,
  record: unknown,
  day: string,
  fallbackOwnClubId?: string | null,
) {
  const rawOwn = z
    .object({
      firstLegionId: z.union([id, z.int().nonpositive()]).nullish(),
    })
    .parse(task).firstLegionId;
  const { enemyLegionMap, result } = z
    .object({
      enemyLegionMap: z.record(z.string(), z.unknown()).nullish(),
      result: z.record(z.string(), z.unknown()).nullish(),
    })
    .parse(record);
  if (!enemyLegionMap || !Object.hasOwn(enemyLegionMap, day)) return null;
  const rawEnemy = enemyLegionMap[day];
  if (rawEnemy == null) return null;
  const enemy = z
    .object({
      id: z.union([id, z.literal(0), z.literal("0")]),
      name: optionalRosterName,
    })
    .parse(rawEnemy);
  if (enemy.id === 0 || enemy.id === "0") return null;
  const own =
    typeof rawOwn === "string"
      ? rawOwn
      : fallbackOwnClubId
        ? id.parse(fallbackOwnClubId)
        : null;
  if (!own) return null;
  if (enemy.id === own) throw new Error("Invalid club pair");
  const won = result?.[day];
  return {
    own,
    enemy: { id: enemy.id, ...(enemy.name ? { name: enemy.name } : {}) },
    outcome:
      typeof won === "boolean"
        ? won
          ? ("win" as const)
          : ("loss" as const)
        : undefined,
  };
}
export function parsePeach(
  data: unknown,
  pair: NonNullable<ReturnType<typeof parsePeachPair>>,
) {
  const { recordsMap } = z
    .object({ recordsMap: z.record(z.string(), z.unknown()) })
    .parse(data);
  function side(club: string, label: string | null, optional = false) {
    const entry = recordsMap[club];
    const rows =
      optional && (entry === undefined || entry === null)
        ? []
        : z.array(peach).max(500).parse(entry);
    const { sum, ...team } = totals(
      rows.map((r) => ({
        id: r.roleInfo?.roleId ?? r.roleId ?? null,
        name: r.roleInfo?.name ?? r.name ?? null,
        avatarUrl:
          r.roleInfo?.headImg ??
          r.roleInfo?.headUrl ??
          r.roleInfo?.avatarUrl ??
          r.roleInfo?.avatar ??
          r.headImg ??
          r.headUrl ??
          r.avatarUrl ??
          r.avatar ??
          null,
        kills: r.killCnt,
        revives: r.reviveCnt,
        streak: r.mCKCnt,
      })),
      club,
      label,
    );
    return { ...team, revives: sum("revives") };
  }
  const own = side(pair.own, null),
    opponent = side(pair.enemy.id, pair.enemy.name ?? null, true);
  const ownIds = new Set(own.members.map((m) => m.id));
  if (opponent.members.some((m) => m.id && ownIds.has(m.id)))
    throw new Error("Conflicting club member");
  return {
    own,
    opponent: opponent.memberCount ? opponent : null,
    outcome: pair.outcome,
  };
}
const optionalMemberName = z
  .string()
  .trim()
  .max(100)
  .nullish()
  .transform((v) => (v ? v : undefined));
const member = z.object({
  roleId: uint.nullish(),
  id: uint.nullish(),
  name: optionalMemberName,
  mirror: z
    .boolean()
    .nullish()
    .transform((v) => v === true),
});
const members = z.union([
  z
    .array(member)
    .max(100)
    .transform((rows) =>
      rows.map((row) => ({ key: undefined as string | undefined, row })),
    ),
  z
    .record(z.string(), member)
    .refine((map) => Object.keys(map).length <= 100)
    .transform((map) =>
      Object.entries(map).map(([key, row]) => ({ key, row })),
    ),
]);
export function campTargets(data: unknown) {
  const { club } = z
    .object({
      club: z.object({
        members: members.nullish(),
        oppoMap: z
          .record(
            z.string(),
            z.object({ defenders: members.nullish() }).nullish(),
          )
          .nullish(),
      }),
    })
    .parse(data);
  const oppoEntries = Object.entries(club.oppoMap ?? {})
    .sort(([a], [b]) => Number(b) - Number(a))
    .map(([, entry]) => entry)
    .filter((entry): entry is { defenders?: { key: string | undefined; row: z.infer<typeof member> }[] | null } => Boolean(entry));
  const enemy =
    oppoEntries.find((entry) => (entry.defenders?.length ?? 0) > 0) ??
    oppoEntries[0];
  const targets = (
    rows: Array<{ key: string | undefined; row: z.infer<typeof member> }>,
    attack: boolean,
  ) =>
    rows.flatMap(({ key, row }) => {
      const fallbackKey =
        key && /^[1-9]\d{0,15}$/.test(key) ? Number(key) : undefined;
      const rawId = row.roleId ?? row.id ?? fallbackKey;
      const parsedId = z.int().positive().safeParse(rawId);
      if (!parsedId.success) return [];
      return [
        {
          targetId: parsedId.data,
          targetIsMirror: row.mirror,
          attack,
          name: row.name,
        },
      ];
    });
  return [
    ...targets(enemy?.defenders ?? [], true),
    ...targets(club.members ?? [], false),
  ];
}

const power = z.union([
  uint.transform(String),
  z.bigint().nonnegative().transform(String),
  z.string().regex(/^\d{1,40}$/),
]);
const side = z.object({
  roleId: id.optional(),
  name: name.optional(),
  serverId: power.optional(),
  power: power.optional(),
});
const detail = z.object({
  sponsor: side.optional(),
  accept: side.optional(),
  attacker: side.optional(),
  defender: side.optional(),
  round: uint.optional(),
  isWin: z.boolean().optional(),
});
const battle = z.object({
  result: detail,
  sponsor: side.optional(),
  accept: side.optional(),
});
const wire = z.object({
  id: z.union([uint, z.string().max(128)]).optional(),
  recordName: z.string().max(128).optional(),
  created: uint.optional(),
  createTime: uint.optional(),
  isWin: z.boolean().optional(),
  isAttack: z.boolean().optional(),
  oppositeId: id.optional(),
  oppositeName: name.optional(),
  name: name.optional(),
  result: z.unknown().optional(),
  battleData: battle.optional(),
});
export function parseMatch(
  raw: unknown,
  observedAt: string,
  camp?: ReturnType<typeof campTargets>[number],
) {
  const row = wire.parse(raw);
  const value = row.battleData?.result ?? row.result;
  const details =
    value === undefined
      ? {}
      : detail.parse(
          typeof value === "string"
            ? JSON.parse(z.string().max(262144).parse(value))
            : value,
        );
  const sponsor =
    details.sponsor ?? details.attacker ?? row.battleData?.sponsor;
  const accept = details.accept ?? details.defender ?? row.battleData?.accept;
  const attack =
    camp?.attack ?? row.isAttack ?? (row.battleData ? true : undefined);
  const opponentIsSponsor =
    row.oppositeId && sponsor?.roleId === row.oppositeId
      ? true
      : row.oppositeId && accept?.roleId === row.oppositeId
        ? false
        : attack === undefined
          ? undefined
          : !attack;
  const opponent =
    opponentIsSponsor === undefined
      ? undefined
      : opponentIsSponsor
        ? sponsor
        : accept;
  const own =
    opponentIsSponsor === undefined
      ? undefined
      : opponentIsSponsor
        ? accept
        : sponsor;
  const isWin =
    camp && row.isWin !== undefined
      ? camp.attack
        ? !row.isWin
        : row.isWin
      : (row.isWin ??
        (details.isWin === undefined || attack === undefined
          ? undefined
          : attack
            ? details.isWin
            : !details.isWin));
  const opponentName =
    (camp?.attack ? camp.name : (row.oppositeName ?? row.name)) ??
    opponent?.name ??
    null;
  const timestamp = row.created ?? row.createTime;
  if (!timestamp && !row.battleData)
    throw new Error("Missing battle timestamp");
  if (!opponentName && isWin === undefined && !row.oppositeId)
    throw new Error("Missing battle data");
  const foughtAt = timestamp
    ? new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp).toISOString()
    : observedAt;
  const direction =
    attack === undefined ? undefined : attack ? "attack" : "defense";
  return {
    source: row.recordName ?? row.id ?? null,
    fields: {
      opponentName,
      opponentServer: opponent?.serverId ?? null,
      powerSelf: own?.power ?? null,
      powerOpponent: opponent?.power ?? null,
      result: isWin === undefined ? null : isWin ? "win" : "loss",
      rounds: details.round || null,
      direction,
      foughtAt,
    },
  };
}

const winFlag = z.union([
  z.boolean(),
  z.literal(0).transform(() => false),
  z.literal(1).transform(() => true),
]);
const hpValue = z.union([
  z.number().finite().transform((v) => (v <= 0 ? 0n : BigInt(Math.ceil(v)))),
  z.bigint().transform((v) => (v <= 0n ? 0n : v)),
  z
    .string()
    .trim()
    .regex(/^-?\d{1,40}(?:\.\d+)?$/)
    .transform((s) => {
      if (s.startsWith("-")) return 0n;
      const [intPart, fracPart] = s.split(".");
      const n = BigInt(intPart || "0");
      if (n > 0n) return n;
      return fracPart && /[1-9]/.test(fracPart) ? 1n : 0n;
    }),
]);
const rawDuelAvatar = z.string().max(1024).nullish();
function normalizeDuelAvatar(
  ...candidates: Array<string | null | undefined>
): string | undefined {
  for (const raw of candidates) {
    if (!raw) continue;
    let text = raw.trim();
    if (/^https%3a%2f%2f/i.test(text)) {
      try {
        text = decodeURIComponent(text).trim();
      } catch {
        continue;
      }
    }
    if (
      text.length <= 1024 &&
      /^https:\/\/[^/@\\?#\s]+(?:[/?#]|$)/i.test(text)
    ) {
      return text;
    }
  }
  return undefined;
}
const duelTeam = side.extend({
  ...petFields,
  headImg: rawDuelAvatar,
  headUrl: rawDuelAvatar,
  avatarUrl: rawDuelAvatar,
  team: z.unknown().optional(),
});
const duelSide = duelTeam.extend({
  teamInfo: z.unknown().optional(),
  ext: z.object({ curHP: hpValue.optional() }).optional(),
});
const duelResult = z.object({
  isWin: winFlag.optional(),
  win: winFlag.optional(),
  round: uint.optional(),
  totalFrame: uint.optional(),
  sponsor: duelSide.optional(),
  accept: duelSide.optional(),
  attacker: duelSide.optional(),
  defender: duelSide.optional(),
});
const duelResultPreprocess = z.preprocess(
  (value) =>
    typeof value === "string"
      ? JSON.parse(z.string().max(262144).parse(value))
      : value,
  duelResult,
);
const duelBattle = z.object({
  isWin: winFlag.optional(),
  leftTeam: duelTeam.optional(),
  rightTeam: duelTeam.optional(),
  sponsor: duelTeam.optional(),
  accept: duelTeam.optional(),
  result: duelResultPreprocess,
});
const duelWire = z.object({
  battleData: duelBattle,
  battleResult: duelResultPreprocess.optional(),
  created: uint.optional(),
  createTime: uint.optional(),
  isWin: winFlag.optional(),
  isAttack: z.literal(true).optional(),
  oppositeId: id.optional(),
  oppositeName: name.optional(),
});
const hpEntry = z.object({ hp: hpValue });
const hpList = z.union([
  z.array(hpEntry).min(1).max(5),
  z
    .record(z.string().regex(/^\d{1,2}$/), hpEntry)
    .refine((v) => Object.keys(v).length >= 1 && Object.keys(v).length <= 5)
    .transform(Object.values),
]);
function sideSurvival(s: z.infer<typeof duelSide> | undefined) {
  const parsed = hpList.safeParse(s?.teamInfo);
  if (parsed.success) {
    const aliveCount = parsed.data.filter(({ hp }) => hp > 0n).length;
    return {
      known: true,
      alive: aliveCount > 0,
      wiped: aliveCount === 0,
      defeated: parsed.data.length - aliveCount,
    };
  }
  if (s?.ext?.curHP !== undefined) {
    return {
      known: true,
      alive: s.ext.curHP > 0n,
      wiped: s.ext.curHP === 0n,
      defeated: null,
    };
  }
  return { known: false, alive: false, wiped: false, defeated: null };
}

// A duel is a single initiated fight. Never infer a loss from absent results.
export function parseDuel(
  data: unknown,
  selfId: string,
  targetId: number,
  observedAt: string,
) {
  const raw = z.record(z.string(), z.unknown()).parse(data);
  const rawBattle =
    raw.battleData &&
    typeof raw.battleData === "object" &&
    !Array.isArray(raw.battleData)
      ? (raw.battleData as Record<string, unknown>)
      : undefined;
  const normalized =
    raw.battleData === undefined
      ? {
          ...raw,
          battleData:
            raw.result === undefined && raw.battleResult !== undefined
              ? { ...raw, result: raw.battleResult }
              : raw,
        }
      : rawBattle && rawBattle.result === undefined && raw.battleResult !== undefined
        ? { ...raw, battleData: { ...rawBattle, result: raw.battleResult } }
        : raw;
  const row = duelWire.parse(normalized);
  const battle = row.battleData,
    result = battle.result,
    alt = row.battleResult;
  const own = result.sponsor ?? result.attacker ?? alt?.sponsor ?? alt?.attacker;
  const other = result.accept ?? result.defender ?? alt?.accept ?? alt?.defender;
  const self = id.parse(selfId);
  const target = String(z.int().positive().parse(targetId));
  const opponentIds = [
    row.oppositeId,
    battle.rightTeam?.roleId,
    battle.accept?.roleId,
    result.accept?.roleId,
    result.defender?.roleId,
    alt?.accept?.roleId,
    alt?.defender?.roleId,
  ].filter((x) => x !== undefined);
  const selfIds = [
    battle.leftTeam?.roleId,
    battle.sponsor?.roleId,
    result.sponsor?.roleId,
    result.attacker?.roleId,
    alt?.sponsor?.roleId,
    alt?.attacker?.roleId,
  ].filter((x) => x !== undefined);
  if (
    opponentIds.some((x) => x !== target) ||
    self === target ||
    selfIds.some((x) => x !== self)
  )
    throw new Error("Duel participant mismatch");
  const explicitWins = [
    result.isWin,
    result.win,
    alt?.isWin,
    alt?.win,
    battle.isWin,
    row.isWin,
  ].filter((v): v is boolean => v !== undefined);
  if (new Set(explicitWins).size > 1)
    throw new Error("Duel result mismatch");
  const rounds = result.round ?? alt?.round ?? 0;
  const totalFrame = result.totalFrame ?? alt?.totalFrame ?? 0;
  const ownSurv = sideSurvival(own);
  const otherSurv = sideSurvival(other);
  let won: boolean | undefined = explicitWins[0];
  if (won === undefined) {
    if (ownSurv.known && otherSurv.known) {
      if (ownSurv.wiped && otherSurv.alive) won = false;
      else if (otherSurv.wiped && ownSurv.alive) won = true;
      else if (ownSurv.wiped && otherSurv.wiped) won = false;
      else if (ownSurv.alive && otherSurv.alive && rounds > 0) won = false;
    } else if (ownSurv.known && ownSurv.wiped) {
      won = false;
    } else if (otherSurv.known && otherSurv.wiped) {
      won = true;
    } else if (rounds > 0 && totalFrame > 0) {
      won = false;
    }
  }
  const opponentName =
    battle.rightTeam?.name ??
    other?.name ??
    battle.accept?.name ??
    row.oppositeName ??
    null;
  if (won === undefined && !opponentName && !opponentIds.length)
    throw new Error("Missing duel result");
  const timestamp = row.created ?? row.createTime;
  const selfAvatarUrl = normalizeDuelAvatar(
    battle.leftTeam?.headImg,
    battle.leftTeam?.headUrl,
    battle.leftTeam?.avatarUrl,
    own?.headImg,
    own?.headUrl,
    own?.avatarUrl,
    battle.sponsor?.headImg,
    battle.sponsor?.headUrl,
    battle.sponsor?.avatarUrl,
  );
  const opponentAvatarUrl = normalizeDuelAvatar(
    battle.rightTeam?.headImg,
    battle.rightTeam?.headUrl,
    battle.rightTeam?.avatarUrl,
    other?.headImg,
    other?.headUrl,
    other?.avatarUrl,
    battle.accept?.headImg,
    battle.accept?.headUrl,
    battle.accept?.avatarUrl,
  );
  const selfHeroes = parseDuelTeamHeroes(
    battle.leftTeam?.team ?? battle.sponsor?.team,
  );
  const opponentHeroes = parseDuelTeamHeroes(
    battle.rightTeam?.team ?? battle.accept?.team,
  );
  const selfPet = readPet(
    battle.leftTeam, battle.sponsor, result.sponsor, result.attacker, alt?.sponsor, alt?.attacker,
  )?.pet;
  const opponentPet = readPet(
    battle.rightTeam, battle.accept, result.accept, result.defender, alt?.accept, alt?.defender,
  )?.pet;
  return {
    opponentName,
    opponentServer:
      battle.rightTeam?.serverId ??
      other?.serverId ??
      battle.accept?.serverId ??
      null,
    result: won === undefined ? null : won ? "win" : "loss",
    rounds: rounds || null,
    powerSelf:
      battle.leftTeam?.power ?? own?.power ?? battle.sponsor?.power ?? null,
    powerOpponent:
      battle.rightTeam?.power ?? other?.power ?? battle.accept?.power ?? null,
    direction: "attack",
    foughtAt: timestamp
      ? new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp).toISOString()
      : observedAt,
    duel: {
      targetId: target,
      targetVerified: opponentIds.length > 0,
      selfVerified: selfIds.length > 0,
      selfName:
        battle.leftTeam?.name ?? own?.name ?? battle.sponsor?.name ?? null,
      selfServer:
        battle.leftTeam?.serverId ??
        own?.serverId ??
        battle.sponsor?.serverId ??
        null,
      ...(selfAvatarUrl ? { selfAvatarUrl } : {}),
      ...(opponentAvatarUrl ? { opponentAvatarUrl } : {}),
      ...(selfHeroes ? { selfHeroes } : {}),
      ...(opponentHeroes ? { opponentHeroes } : {}),
      ...(selfPet !== undefined ? { selfPet } : {}),
      ...(opponentPet !== undefined ? { opponentPet } : {}),
      selfDefeated: ownSurv.defeated,
      opponentDefeated: otherSurv.defeated,
      timeSource: timestamp ? "game" : "observed",
    },
  } as const;
}
