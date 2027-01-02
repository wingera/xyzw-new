import { z } from "zod";
import { petFields, readPet, type PetSelection } from "./sparring/pet.js";
import {
  extractAppendPearlSkillId,
  extractHeroSkinId,
  indexRolePearls,
  toPositiveInt,
} from "./heroAppearance.js";

const key = z.string().regex(/^[1-9]\d{0,31}$/);
const id = z
  .union([key, z.int().positive(), z.bigint().positive()])
  .transform(String)
  .pipe(key);
const name = z
  .string()
  .trim()
  .max(100)
  .nullish()
  .transform((v) => v || null);
const power = z
  .union([z.string(), z.int().nonnegative(), z.bigint().nonnegative()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,40}$/))
  .nullish()
  .transform((v) => v ?? null);
const uint = z.union([
  z.int().nonnegative(),
  z
    .string()
    .regex(/^\d{1,16}$/)
    .transform(Number)
    .pipe(z.int().nonnegative()),
]);
const identity = z.object({ name, serverId: id.nullish(), power });
const score = z
  .union([
    z
      .number()
      .finite()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .transform(Math.trunc),
    z
      .bigint()
      .min(BigInt(Number.MIN_SAFE_INTEGER))
      .max(BigInt(Number.MAX_SAFE_INTEGER))
      .transform(Number),
    z
      .string()
      .trim()
      .regex(/^-?\d{1,16}(?:\.\d+)?$/)
      .transform((v) => Math.trunc(Number(v))),
  ])
  .pipe(z.int())
  .nullish()
  .transform((v) => v ?? null);
const ranked = identity.extend({
  rank: uint.nullish().transform((v) => v || null),
  score,
});
const redCount = uint.nullish().catch(undefined);
const player = ranked.extend({
  roleId: id,
  red: redCount,
  headImg: z.string().max(1024).nullish(),
  headUrl: z.string().max(1024).nullish(),
  avatar: z.string().max(1024).nullish(),
  avatarUrl: z.string().max(1024).nullish(),
  roleInfo: z.object({ headImg: z.string().max(1024).nullish() }).nullish(),
});
const club = ranked.extend({
  id: id.optional(),
  legionId: id.optional(),
  announcement: z.string().trim().max(2000).nullish(),
  redQuench: redCount,
});
function rows<T extends z.ZodType>(item: T, limit: number) {
  return z.union([
    z.array(item).max(limit),
    z
      .record(z.string().regex(/^\d{1,32}$/), item)
      .refine((v) => Object.keys(v).length <= limit)
      .transform((v) => Object.values(v)),
  ]);
}
function sorted<T extends { rank: number | null }>(
  items: T[],
  getId: (row: T) => string,
) {
  if (new Set(items.map(getId)).size !== items.length)
    throw new Error("Duplicate ranking identity");
  return items.sort((a, b) =>
    a.rank === b.rank
      ? 0
      : a.rank === null
        ? 1
        : b.rank === null
          ? -1
          : a.rank - b.rank,
  );
}
export function parsePlayerRanking(data: unknown, board: "server" | "peak") {
  const body = z
    .object({ list: rows(player, 1000), rankType: z.int().optional() })
    .parse(data);
  if (board === "peak" && body.rankType !== undefined && body.rankType !== 1)
    throw new Error("Unexpected arena rank type");
  return sorted(
    body.list.map(({ roleId, name, serverId, power, rank, score, red, headImg, headUrl, avatar, avatarUrl, roleInfo }) => ({
      playerId: roleId,
      name,
      serverId: serverId ?? null,
      power,
      rank,
      score,
      redQuench: red ?? null,
      avatarUrl: headImg ?? headUrl ?? avatarUrl ?? avatar ?? roleInfo?.headImg ?? null,
    })),
    (r) => r.playerId,
  );
}
export function parseClubRanking(
  data: unknown,
  range?: { startRank: number; endRank: number },
) {
  const list = range
    ? z
        .object({
          legionList: rows(club, 100),
          startRank: z.literal(range.startRank).optional(),
          endRank: z.literal(range.endRank).optional(),
        })
        .parse(data).legionList
    : z.object({ list: rows(club, 1000) }).parse(data).list;
  return sorted(
    list.map(
      ({
        id, legionId, rank, name, serverId, power, score, announcement, redQuench,
      }) => {
        const clubId = id ?? legionId;
        if (!clubId || (legionId && legionId !== clubId))
          throw new Error("Invalid club rank identity");
        if (
          range &&
          rank !== null &&
          (rank < range.startRank || rank > range.endRank)
        )
          throw new Error("Rank outside requested group");
        return {
          clubId,
          rank,
          name,
          serverId: serverId ?? null,
          power,
          score,
          redQuench: redQuench ?? null,
          announcement,
        };
      },
    ),
    (r) => r.clubId,
  );
}

const member = identity.extend({
  roleId: id.optional(),
  id: id.optional(),
  roleName: name,
  realServerId: id.nullish(),
  areaId: id.nullish(),
  headImg: z.string().max(1024).nullish(),
  headUrl: z.string().max(1024).nullish(),
  avatar: z.string().max(1024).nullish(),
  avatarUrl: z.string().max(1024).nullish(),
  roleInfo: z
    .object({
      headImg: z.string().max(1024).nullish(),
      serverId: id.nullish(),
    })
    .nullish(),
  custom: z
    .object({
      name,
      power,
      headImg: z.string().max(1024).nullish(),
      serverId: id.nullish(),
    })
    .nullish(),
});
const roster = z.object({
  id: id.optional(),
  legionId: id.optional(),
  name,
  members: z.union([
    z.record(key, member).refine((v) => Object.keys(v).length <= 500),
    z.array(member).max(500),
  ]),
});
export function parseClubRoster(data: unknown) {
  const { info, legionData } = z
    .object({
      info: z
        .union([
          roster.extend({ legionData: z.never().optional() }),
          z.object({ legionData: roster, members: z.never().optional() }),
        ])
        .optional(),
      legionData: roster.optional(),
    })
    .parse(data);
  const group = info?.legionData ?? (info?.members ? info : legionData);
  if (!group || (info && legionData))
    throw new Error("Missing or ambiguous tower roster");
  const clubId = group.id ?? group.legionId;
  if (!clubId || (group.legionId && group.legionId !== clubId))
    throw new Error("Invalid tower club");
  const ids = new Set<string>();
  const items = Object.entries(group.members).map(([key, m]) => {
    const mapId = Array.isArray(group.members) ? undefined : key;
    const playerId = m.roleId ?? m.id ?? mapId;
    if (
      !playerId ||
      ids.has(playerId) ||
      (m.id && m.id !== playerId) ||
      (mapId && mapId !== playerId)
    )
      throw new Error("Invalid tower member identity");
    ids.add(playerId);
    return {
      playerId,
      name: m.name ?? m.roleName ?? m.custom?.name ?? null,
      power: m.power ?? m.custom?.power ?? null,
      serverId:
        m.serverId ??
        m.custom?.serverId ??
        m.roleInfo?.serverId ??
        m.realServerId ??
        m.areaId ??
        null,
      avatarUrl:
        m.headImg ??
        m.headUrl ??
        m.avatarUrl ??
        m.avatar ??
        m.roleInfo?.headImg ??
        m.custom?.headImg ??
        null,
    };
  });
  return { clubId, clubName: group.name, items };
}
export function parseTowerRanking(
  group: ReturnType<typeof parseClubRoster>,
  data: unknown,
) {
  const rawObj = z.record(z.string(), z.unknown()).parse(data);
  const empty = Object.keys(rawObj).length === 0;
  const { memberScores, legionId } = z
    .object({
      legionId: id.optional(),
      memberScores: z
        .record(key, uint)
        .refine((v) => Object.keys(v).length <= 500)
        .optional(),
    })
    .parse(rawObj);
  if (!empty && memberScores === undefined)
    throw new Error("Missing tower memberScores");
  if (legionId && legionId !== group.clubId)
    throw new Error("Tower scores for another club");
  const remaining = new Map(Object.entries(memberScores ?? {}));
  const items = group.items.map((m) => {
    const towerId = remaining.get(m.playerId);
    remaining.delete(m.playerId);
    return {
      ...m,
      progress:
        towerId === undefined
          ? null
          : {
              towerId,
              chapter: Math.floor(towerId / 10) + 1,
              floor: (towerId % 10) + 1,
            },
    };
  });
  items.sort((a, b) => {
    const diff = (b.progress?.towerId ?? -1) - (a.progress?.towerId ?? -1);
    if (diff) return diff;
    const x = BigInt(a.power ?? -1),
      y = BigInt(b.power ?? -1);
    return x === y
      ? a.playerId.length - b.playerId.length ||
          a.playerId.localeCompare(b.playerId)
      : x > y
        ? -1
        : 1;
  });
  return { ...group, items, unmatchedCount: remaining.size };
}

const owner = z.object({ roleId: id.optional(), id: id.optional() });
const opponentIdentity = z.object({
  ...petFields,
  roleId: id.optional(),
  targetId: id.optional(),
  role: owner.optional(),
});
const opponentHero = z.object({
  heroId: z.int().positive().optional(),
  id: z.int().positive().optional(),
  name: z.string().max(100).optional(),
  heroName: z.string().max(100).optional(),
  level: z.int().nonnegative().optional(),
  star: uint.optional(),
  power,
  fightPower: power,
  skin: z.unknown().optional(),
  skinId: z.unknown().optional(),
  useSkin: z.unknown().optional(),
  equipment: z.unknown().optional(),
  equips: z.unknown().optional(),
  hB: z.unknown().optional(),
  fourBasest: z.unknown().optional(),
  HolyBeast: z.unknown().optional(),
  HBlevel: z.unknown().optional(),
});
const lineup = z.record(z.string().regex(/^[0-4]$/), opponentHero);
const opponentReply = opponentIdentity.extend({
  roleBattleTeam: opponentIdentity.extend({ battleTeam: lineup }).optional(),
  teamInfo: opponentIdentity.extend({ team: lineup }).optional(),
});

function toNonNegInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "bigint" && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(value);
  }
  if (typeof value === "string" && /^\d{1,16}$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

function normalizeQuenchColorLevel(value: unknown, depth = 0): number {
  if (value == null || depth > 2) return 0;
  if (typeof value === "number" || typeof value === "bigint") {
    const n = toNonNegInt(value);
    return n !== undefined && n > 0 ? n : 0;
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    const numeric = toNonNegInt(text);
    if (numeric !== undefined && numeric > 0) return numeric;
    if (text === "red" || text === "红色" || text === "红") return 6;
    if (text === "orange" || text === "橙色" || text === "橙") return 5;
    if (text === "purple" || text === "紫色" || text === "紫") return 4;
    if (text === "blue" || text === "蓝色" || text === "蓝") return 3;
    if (text === "green" || text === "绿色" || text === "绿") return 2;
    if (text === "white" || text === "白色" || text === "白") return 1;
    return 0;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 8)) {
      const level = normalizeQuenchColorLevel(item, depth + 1);
      if (level > 0) return level;
    }
    return 0;
  }
  if (typeof value !== "object") return 0;
  const node = value as Record<string, unknown>;
  const attrNode =
    node.attr && typeof node.attr === "object" && !Array.isArray(node.attr)
      ? (node.attr as Record<string, unknown>)
      : undefined;
  for (const candidate of [
    node.colorId,
    node.color,
    node.attrColorId,
    node.slotColorId,
    node.quality,
    node.quenchColorId,
    attrNode?.colorId,
    attrNode?.color,
  ]) {
    const level = normalizeQuenchColorLevel(candidate, depth + 1);
    if (level > 0) return level;
  }
  return 0;
}

function parseQuenchSlots(raw: unknown): unknown[] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.slice(0, 16).filter((item) => item !== null && item !== undefined);
  }
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text || text.length > 4096 || (text[0] !== "{" && text[0] !== "[")) {
      return [];
    }
    try {
      return parseQuenchSlots(JSON.parse(text));
    } catch {
      return [];
    }
  }
  if (typeof raw === "object") {
    return Object.values(raw as Record<string, unknown>)
      .slice(0, 16)
      .filter((item) => item !== null && item !== undefined);
  }
  return [];
}

function selectActiveQuenchSlots(piece: Record<string, unknown>): unknown[] {
  const primary = parseQuenchSlots(piece.quenches);
  const secondary = parseQuenchSlots(piece.quenches2);
  const curQuenchId = toNonNegInt(piece.curQuenchId);
  if ((curQuenchId === 1 || curQuenchId === 2) && secondary.length > 0) {
    return secondary;
  }
  if (primary.length > 0) return primary;
  return secondary;
}

function countHeroEquipmentQuench(
  rawEquipment: unknown,
): { redQuench: number; quenchHoles: number } | null {
  if (!rawEquipment || typeof rawEquipment !== "object") return null;
  const pieces = (
    Array.isArray(rawEquipment)
      ? rawEquipment
      : Object.values(rawEquipment as Record<string, unknown>)
  )
    .slice(0, 12)
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item),
    );
  const slotLevels: number[] = [];
  let quenchHoles = 0;
  for (const piece of pieces) {
    const slots = selectActiveQuenchSlots(piece);
    for (const slot of slots) {
      quenchHoles += 1;
      slotLevels.push(normalizeQuenchColorLevel(slot));
    }
  }
  const hasLevel5 = slotLevels.includes(5);
  const hasLevel7Plus = slotLevels.some((lvl) => lvl >= 7);
  const redThreshold = !hasLevel5 && hasLevel7Plus ? 7 : 6;
  const redQuench = slotLevels.filter((lvl) => lvl >= redThreshold).length;
  return { redQuench, quenchHoles };
}

export interface HeroCultivationMetrics {
  star?: number;
  redQuench?: number;
  quenchHoles?: number;
  holyBeastActive?: boolean;
  holyBeastLevel?: number;
  holyBeastStars?: number;
}

export function parseHeroCultivation(
  rawHero: unknown,
  options?: { detailMode?: boolean },
): HeroCultivationMetrics {
  if (!rawHero || typeof rawHero !== "object" || Array.isArray(rawHero)) {
    return {};
  }
  const node = rawHero as Record<string, unknown>;
  const out: HeroCultivationMetrics = {};

  const star = toNonNegInt(node.star);
  if (star !== undefined) out.star = star;

  const equipRaw = node.equipment ?? node.equips;
  if (equipRaw && typeof equipRaw === "object") {
    const quench = countHeroEquipmentQuench(equipRaw);
    if (quench) {
      out.redQuench = quench.redQuench;
      out.quenchHoles = quench.quenchHoles;
    }
  }

  const hb =
    node.hB && typeof node.hB === "object" && !Array.isArray(node.hB)
      ? (node.hB as Record<string, unknown>)
      : undefined;
  const fourBasest =
    node.fourBasest &&
    typeof node.fourBasest === "object" &&
    !Array.isArray(node.fourBasest)
      ? (node.fourBasest as Record<string, unknown>)
      : undefined;
  const hasExplicitHb =
    hb !== undefined ||
    fourBasest !== undefined ||
    node.HolyBeast !== undefined ||
    node.HBlevel !== undefined;

  if (hasExplicitHb || options?.detailMode) {
    const parsedLevel =
      toNonNegInt(hb?.order) ??
      toNonNegInt(hb?.level) ??
      toNonNegInt(fourBasest?.level) ??
      toNonNegInt(fourBasest?.order) ??
      toNonNegInt(node.HBlevel);
    const active =
      hb?.active === true ||
      hb?.active === 1 ||
      fourBasest?.active === true ||
      node.HolyBeast === true ||
      (parsedLevel ?? 0) > 0;
    const level = active ? (parsedLevel ?? 0) : 0;
    const stars = active ? Math.max(1, Math.floor(level / 10) + 1) : 0;
    out.holyBeastActive = active;
    out.holyBeastLevel = level;
    out.holyBeastStars = stars;
  }

  return out;
}

export function parseOpponent(data: unknown, targetId: number) {
  const r = opponentReply.parse(data);
  const team = r.roleBattleTeam ?? r.teamInfo;
  if (!team || (r.roleBattleTeam && r.teamInfo))
    throw new Error("Missing or ambiguous opponent lineup");
  const owners = [r, team]
    .flatMap((x) => [x.targetId, x.roleId, x.role?.id, x.role?.roleId])
    .filter((x) => x !== undefined);
  if (owners.some((x) => x !== String(targetId)))
    throw new Error("Opponent identity mismatch");
  const seen = new Set<number>();
  const heroes = Object.entries(
    "battleTeam" in team ? team.battleTeam : team.team,
  ).map(([pos, h]) => {
    const heroId = h.heroId ?? h.id;
    if (!heroId || (h.id !== undefined && h.id !== heroId) || seen.has(heroId))
      throw new Error("Invalid opponent hero");
    seen.add(heroId);
    const cultivation = parseHeroCultivation(h, { detailMode: false });
    const skinId = extractHeroSkinId(h, heroId);
    return {
      slot: Number(pos) + 1,
      heroId,
      ...(h.name ?? h.heroName ? { name: h.name ?? h.heroName } : {}),
      ...(h.level !== undefined ? { level: h.level } : {}),
      ...(h.power ?? h.fightPower ? { power: h.power ?? h.fightPower ?? undefined } : {}),
      ...(skinId !== undefined ? { skinId } : {}),
      ...cultivation,
    };
  });
  return { heroes, verified: owners.length > 0, ...readPet(team, r) };
}

const serverText = z
  .union([z.string().trim().max(64), z.int().positive(), z.bigint().positive()])
  .transform(String)
  .nullish()
  .transform((v) => (v && v.trim() ? v.trim() : null));

const opponentDetailHero = z.object({
  heroId: z.int().positive().optional(),
  id: z.int().positive().optional(),
  battleTeamSlot: z.int().min(-1).max(10).nullish(),
  level: uint.optional(),
  star: uint.optional(),
  power,
  fightPower: power,
  skin: z.unknown().optional(),
  skinId: z.unknown().optional(),
  useSkin: z.unknown().optional(),
  artifactId: z.unknown().optional(),
  pearlId: z.unknown().optional(),
  appendSkill: z.unknown().optional(),
  equipment: z.unknown().optional(),
  equips: z.unknown().optional(),
  hB: z.unknown().optional(),
  fourBasest: z.unknown().optional(),
  HolyBeast: z.unknown().optional(),
  HBlevel: z.unknown().optional(),
});

const opponentDetailReply = z.object({
  ...petFields,
  roleId: id.optional(),
  roleInfo: z.object({
    ...petFields,
    roleId: id.optional(),
    name,
    power,
    serverName: serverText,
    server: serverText,
    serverId: id.nullish(),
    headImg: z.string().max(1024).nullish(),
    headUrl: z.string().max(1024).nullish(),
    avatar: z.string().max(1024).nullish(),
    avatarUrl: z.string().max(1024).nullish(),
    red: redCount,
    pearlMap: z.unknown().optional(),
    heroes: z
      .union([
        z.array(opponentDetailHero).max(200),
        z
          .record(z.string().regex(/^\d{1,16}$/), opponentDetailHero)
          .refine((v) => Object.keys(v).length <= 200),
      ])
      .nullish(),
  }),
  legionInfo: z
    .object({
      name,
      statistics: z.record(z.string(), z.unknown()).nullish(),
    })
    .nullish(),
});

export interface OpponentHeroDetail extends HeroCultivationMetrics {
  heroId: number;
  slot?: number;
  level?: number;
  power?: string;
  skinId?: number;
  artifactId?: number;
  pearlId?: number;
  pearlSkillId?: number;
  pearlSlotColors?: number[];
}

export interface ParsedOpponentProfile extends PetSelection {
  playerId: string;
  name: string | null;
  server: string | null;
  power: string | null;
  avatarUrl: string | null;
  clubName: string | null;
  fallbackRedQuench: number | null;
  heroesById: Map<number, OpponentHeroDetail>;
}

export function parseOpponentProfile(
  data: unknown,
  targetId: number,
): ParsedOpponentProfile {
  const body = opponentDetailReply.parse(data);
  const role = body.roleInfo;
  const owners = [body.roleId, role.roleId].filter(
    (x): x is string => x !== undefined,
  );
  if (owners.length === 0 || owners.some((x) => x !== String(targetId))) {
    throw new Error("Opponent profile identity mismatch");
  }
  const heroesById = new Map<number, OpponentHeroDetail>();
  const pearls = indexRolePearls(role.pearlMap, normalizeQuenchColorLevel);
  const rawHeroes = role.heroes;
  const buildHeroDetail = (
    heroId: number,
    h: z.infer<typeof opponentDetailHero>,
  ): OpponentHeroDetail => {
    const slot =
      typeof h.battleTeamSlot === "number" &&
      h.battleTeamSlot >= 0 &&
      h.battleTeamSlot <= 4
        ? h.battleTeamSlot + 1
        : undefined;
    const artifactId = toPositiveInt(h.artifactId);
    const skinId = extractHeroSkinId(h, heroId);
    const hasExplicitPearlId = h.pearlId !== undefined && h.pearlId !== null;
    const rawPearlId = toPositiveInt(h.pearlId);
    const matchedPearl =
      rawPearlId !== undefined
        ? pearls.byPearlId.get(rawPearlId)
        : !hasExplicitPearlId && artifactId !== undefined
          ? pearls.uniqueByArtifactId.get(artifactId) ?? undefined
          : undefined;
    const pearlId = rawPearlId ?? matchedPearl?.pearlId;
    const pearlSkillId = matchedPearl?.hasSkillField
      ? matchedPearl.skillId
      : matchedPearl?.skillId ?? extractAppendPearlSkillId(h.appendSkill);
    const pearlSlotColors = matchedPearl?.slotColors;
    return {
      heroId,
      ...(slot !== undefined ? { slot } : {}),
      ...(h.level !== undefined ? { level: h.level } : {}),
      ...(h.power ?? h.fightPower ? { power: h.power ?? h.fightPower ?? undefined } : {}),
      ...(skinId !== undefined ? { skinId } : {}),
      ...(artifactId !== undefined ? { artifactId } : {}),
      ...(pearlId !== undefined ? { pearlId } : {}),
      ...(pearlSkillId !== undefined ? { pearlSkillId } : {}),
      ...(pearlSlotColors !== undefined ? { pearlSlotColors } : {}),
      ...parseHeroCultivation(h, { detailMode: true }),
    };
  };
  if (Array.isArray(rawHeroes)) {
    for (const h of rawHeroes) {
      const heroId = h.heroId ?? h.id;
      if (!heroId || (h.id !== undefined && h.id !== heroId)) continue;
      heroesById.set(heroId, buildHeroDetail(heroId, h));
    }
  } else if (rawHeroes && typeof rawHeroes === "object") {
    for (const [keyStr, h] of Object.entries(rawHeroes)) {
      const heroId = h.heroId ?? h.id ?? toNonNegInt(keyStr);
      if (!heroId || heroId <= 0) continue;
      heroesById.set(heroId, buildHeroDetail(heroId, h));
    }
  }
  const legionBattleRed = toNonNegInt(
    body.legionInfo?.statistics?.["battle:red:quench"],
  );
  return {
    playerId: String(targetId),
    ...readPet(role, body),
    name: role.name,
    server: role.serverName ?? role.server ?? role.serverId ?? null,
    power: role.power ?? null,
    avatarUrl:
      role.headImg ?? role.headUrl ?? role.avatarUrl ?? role.avatar ?? null,
    clubName: body.legionInfo?.name ?? null,
    fallbackRedQuench: role.red ?? legionBattleRed ?? null,
    heroesById,
  };
}
