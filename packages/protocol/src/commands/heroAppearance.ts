import { getPearlSkillInfo, normalizeHeroSkinId } from "@xyzw/shared";

function toNonNegInt(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === "bigint") {
    return value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : undefined;
  }
  if (typeof value === "string" && /^\d{1,16}$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

export function toPositiveInt(value: unknown): number | undefined {
  const parsed = toNonNegInt(value);
  return parsed !== undefined && parsed > 0 ? parsed : undefined;
}

/**
 * Extract equipped non-default skin ID from a game hero object (`useSkin` / `skinId` / `skin`).
 * Ignores object maps (e.g. `GDHero.skin = {}`), `0`, `-1`, and default `skinId === heroId`.
 */
export function extractHeroSkinId(
  raw: unknown,
  heroId?: number,
): number | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  for (const candidate of [node.useSkin, node.skinId, node.skin]) {
    if (candidate && typeof candidate === "object") continue;
    const resolved = normalizeHeroSkinId(candidate, heroId);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

export function parsePearlSlotColors(
  rawSlotMap: unknown,
  normalizeColorLevel: (slot: unknown) => number,
): number[] | undefined {
  if (!rawSlotMap || typeof rawSlotMap !== "object") return undefined;
  const slots = Array.isArray(rawSlotMap)
    ? rawSlotMap.slice(0, 12)
    : Object.entries(rawSlotMap as Record<string, unknown>)
        .sort(([a], [b]) => Number(a) - Number(b))
        .slice(0, 12)
        .map(([, val]) => val);
  const colors: number[] = [];
  for (const slot of slots) {
    if (slot && typeof slot === "object" && !Array.isArray(slot)) {
      const rawAttr = (slot as Record<string, unknown>).attrId;
      if (
        rawAttr !== undefined &&
        rawAttr !== null &&
        toPositiveInt(rawAttr) === undefined
      ) {
        continue;
      }
    }
    const level = normalizeColorLevel(slot);
    if (level >= 1 && level <= 6) colors.push(level);
  }
  return colors.length > 0 ? colors : undefined;
}

export interface ParsedPearlEntry {
  pearlId?: number;
  artifactId?: number;
  skillId?: number;
  hasSkillField: boolean;
  slotColors?: number[];
}

export function indexRolePearls(
  rawPearlMap: unknown,
  normalizeColorLevel: (slot: unknown) => number,
): {
  uniqueByArtifactId: Map<number, ParsedPearlEntry | null>;
  byPearlId: Map<number, ParsedPearlEntry>;
} {
  const uniqueByArtifactId = new Map<number, ParsedPearlEntry | null>();
  const byPearlId = new Map<number, ParsedPearlEntry>();
  if (!rawPearlMap || typeof rawPearlMap !== "object") {
    return { uniqueByArtifactId, byPearlId };
  }
  const entries: Array<[string | null, unknown]> = Array.isArray(rawPearlMap)
    ? rawPearlMap.slice(0, 200).map((item) => [null, item])
    : Object.entries(rawPearlMap as Record<string, unknown>).slice(0, 200);
  for (const [keyStr, raw] of entries) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const node = raw as Record<string, unknown>;
    const pearlId =
      toPositiveInt(keyStr) ??
      toPositiveInt(node.pearlId) ??
      toPositiveInt(node.id);
    const artifactId = toPositiveInt(node.artifactId);
    const hasSkillField = node.skillId !== undefined && node.skillId !== null;
    const skillId = toPositiveInt(node.skillId);
    const slotColors = parsePearlSlotColors(node.slotMap, normalizeColorLevel);
    const item: ParsedPearlEntry = {
      pearlId,
      artifactId,
      skillId,
      hasSkillField,
      slotColors,
    };
    if (artifactId !== undefined) {
      uniqueByArtifactId.set(
        artifactId,
        uniqueByArtifactId.has(artifactId) ? null : item,
      );
    }
    if (pearlId !== undefined) byPearlId.set(pearlId, item);
  }
  return { uniqueByArtifactId, byPearlId };
}

export function extractAppendPearlSkillId(
  rawAppendSkill: unknown,
): number | undefined {
  if (!rawAppendSkill || typeof rawAppendSkill !== "object") return undefined;
  const list = Array.isArray(rawAppendSkill)
    ? rawAppendSkill.slice(0, 32)
    : Object.values(rawAppendSkill as Record<string, unknown>).slice(0, 32);
  for (const item of list) {
    let candidate: number | undefined;
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const node = item as Record<string, unknown>;
      if (node.active === false) continue;
      candidate = toPositiveInt(node.skillId);
    } else {
      candidate = toPositiveInt(item);
    }
    if (
      candidate !== undefined &&
      (getPearlSkillInfo(candidate) !== null ||
        (candidate >= 1033007 && candidate <= 1033099))
    ) {
      return candidate;
    }
  }
  return undefined;
}

export interface ParsedDuelHero {
  slot: number;
  heroId: number;
  level?: number;
  star?: number;
  skinId?: number;
}

/**
 * Extract bounded 1..5 hero formation entries (including skinId) from a PVP battleData team map.
 */
export function parseDuelTeamHeroes(
  rawTeam: unknown,
): ParsedDuelHero[] | undefined {
  if (!rawTeam || typeof rawTeam !== "object") return undefined;
  const entries: Array<[string | null, unknown]> = Array.isArray(rawTeam)
    ? rawTeam.slice(0, 5).map((item, idx) => [String(idx), item])
    : Object.entries(rawTeam as Record<string, unknown>).slice(0, 12);
  const seenHeroIds = new Set<number>();
  const seenSlots = new Set<number>();
  const heroes: ParsedDuelHero[] = [];
  for (const [keyStr, raw] of entries) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const node = raw as Record<string, unknown>;
    const heroId = toPositiveInt(node.heroId) ?? toPositiveInt(node.id);
    if (heroId === undefined || seenHeroIds.has(heroId)) continue;
    const rawSlot =
      toNonNegInt(node.index) ??
      toNonNegInt(node.battleTeamSlot) ??
      (keyStr !== null ? toNonNegInt(keyStr) : undefined);
    if (rawSlot === undefined || rawSlot > 4) continue;
    const slot = rawSlot + 1;
    if (seenSlots.has(slot)) continue;
    seenHeroIds.add(heroId);
    seenSlots.add(slot);
    const level = toNonNegInt(node.level);
    const star = toNonNegInt(node.star);
    const skinId = extractHeroSkinId(node, heroId);
    heroes.push({
      slot,
      heroId,
      ...(level !== undefined && level > 0 ? { level } : {}),
      ...(star !== undefined && star > 0 ? { star } : {}),
      ...(skinId !== undefined ? { skinId } : {}),
    });
    if (heroes.length >= 5) break;
  }
  if (heroes.length === 0) return undefined;
  heroes.sort((a, b) => a.slot - b.slot);
  return heroes;
}
