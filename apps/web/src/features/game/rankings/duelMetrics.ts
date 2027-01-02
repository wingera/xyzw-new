import type { DuelSeries, OpponentHero, SparringSideSummary } from "@xyzw/contracts";

export interface HeroCultivationFields {
  star?: number;
  redQuench?: number;
  quenchHoles?: number;
  holyBeastActive?: boolean;
  holyBeastLevel?: number;
  holyBeastStars?: number;
}

export interface SparringFormationHero extends HeroCultivationFields {
  slot: number;
  heroId: number;
  name?: string | null;
  level?: number;
  power?: string;
  skinId?: number;
}

export interface HolyBeastBadge {
  active: boolean;
  stars: number;
  starsText: string;
  level: number;
  levelText: string;
  label: string;
  title: string;
}

export function resolveHolyBeastStars(hero: HeroCultivationFields): number {
  const level = Math.max(0, Math.trunc(hero.holyBeastLevel ?? 0));
  const active = hero.holyBeastActive === true || level > 0;
  if (!active) return 0;
  if (typeof hero.holyBeastStars === "number" && hero.holyBeastStars > 0) {
    return Math.trunc(hero.holyBeastStars);
  }
  return Math.max(1, Math.floor(level / 10) + 1);
}

export function formatHolyBeastBadge(
  hero: HeroCultivationFields
): HolyBeastBadge | null {
  const hasInfo =
    hero.holyBeastActive !== undefined ||
    hero.holyBeastLevel !== undefined ||
    hero.holyBeastStars !== undefined;
  if (!hasInfo) return null;

  const level = Math.max(0, Math.trunc(hero.holyBeastLevel ?? 0));
  const stars = resolveHolyBeastStars(hero);
  const active = hero.holyBeastActive === true || level > 0 || stars > 0;
  if (!active) {
    return {
      active: false,
      stars: 0,
      starsText: "",
      level: 0,
      levelText: "未开四圣",
      label: "未开四圣",
      title: "四圣未激活",
    };
  }
  const starsText = "★".repeat(Math.min(stars, 10));
  const levelText = `${level}阶`;
  return {
    active: true,
    stars,
    starsText,
    level,
    levelText,
    label: `${starsText} ${levelText}`,
    title: `四圣已激活 · ${stars}星 ${level}阶`,
  };
}

export interface SideCultivationSummary {
  redQuench: number | null;
  quenchHoles: number | null;
  holyBeastCount: number | null;
  heroCount: number;
}

export function summarizeSideCultivation(
  heroes: readonly HeroCultivationFields[] | undefined,
  profile?: SparringSideSummary | null
): SideCultivationSummary {
  const list = heroes ?? [];
  const withRed = list.filter((h) => typeof h.redQuench === "number");
  const withHoles = list.filter((h) => typeof h.quenchHoles === "number");
  const withHb = list.filter(
    (h) =>
      h.holyBeastActive !== undefined ||
      h.holyBeastLevel !== undefined ||
      h.holyBeastStars !== undefined
  );

  const summedRed =
    withRed.length > 0
      ? withRed.reduce((sum, h) => sum + (h.redQuench ?? 0), 0)
      : null;
  const summedHoles =
    withHoles.length > 0
      ? withHoles.reduce((sum, h) => sum + (h.quenchHoles ?? 0), 0)
      : null;
  const summedHb =
    withHb.length > 0
      ? withHb.filter((h) => resolveHolyBeastStars(h) > 0).length
      : null;

  return {
    redQuench:
      profile?.redQuench !== undefined && profile.redQuench !== null
        ? profile.redQuench
        : summedRed,
    quenchHoles:
      profile?.quenchHoles !== undefined && profile.quenchHoles !== null
        ? profile.quenchHoles
        : summedHoles,
    holyBeastCount:
      profile?.holyBeastCount !== undefined && profile.holyBeastCount !== null
        ? profile.holyBeastCount
        : summedHb,
    heroCount: list.length,
  };
}

export interface DuelSeriesStats {
  total: number;
  completed: number;
  wins: number;
  losses: number;
  unknown: number;
  decided: number;
  winRate: number | null;
  winRateText: string;
  selfDropRate: number | null;
  selfDropRateText: string;
  opponentDropRate: number | null;
  opponentDropRateText: string;
}

export function computeDuelSeriesStats(series: DuelSeries): DuelSeriesStats {
  const rounds = series.rounds;
  const total =
    series.selection.source === "player"
      ? series.selection.count
      : series.selection.targetIds.length;
  const completed = rounds.length;
  const wins = rounds.filter((r) => r.outcome === "win").length;
  const losses = rounds.filter((r) => r.outcome === "loss").length;
  const decided = wins + losses;
  const unknown = Math.max(0, completed - decided);

  const winRate = decided > 0 ? (wins / decided) * 100 : null;

  const selfKnown = rounds.filter(
    (r) => typeof r.selfDefeated === "number" && Number.isFinite(r.selfDefeated)
  );
  const selfDropRate =
    selfKnown.length > 0
      ? Math.min(
          100,
          (selfKnown.reduce((sum, r) => sum + (r.selfDefeated ?? 0), 0) /
            (selfKnown.length * 5)) *
            100
        )
      : null;

  const oppKnown = rounds.filter(
    (r) =>
      typeof r.opponentDefeated === "number" &&
      Number.isFinite(r.opponentDefeated)
  );
  const opponentDropRate =
    oppKnown.length > 0
      ? Math.min(
          100,
          (oppKnown.reduce((sum, r) => sum + (r.opponentDefeated ?? 0), 0) /
            (oppKnown.length * 5)) *
            100
        )
      : null;

  return {
    total,
    completed,
    wins,
    losses,
    unknown,
    decided,
    winRate,
    winRateText: winRate !== null ? `${winRate.toFixed(2)}%` : "—",
    selfDropRate,
    selfDropRateText:
      selfDropRate !== null ? `${selfDropRate.toFixed(2)}%` : "—",
    opponentDropRate,
    opponentDropRateText:
      opponentDropRate !== null ? `${opponentDropRate.toFixed(2)}%` : "—",
  };
}

export type OpponentHeroWithCultivation = OpponentHero;
