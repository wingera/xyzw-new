import type { SparringSideSummary } from "@xyzw/contracts";
import {
  formatHeroLabel,
  getHeroSkinName,
  getLineupType,
  resolveHeroDisplayName,
} from "@xyzw/shared";
import { Badge } from "@/components/ui/Badge";
import {
  HeroSkinPortrait,
  formatCompactSkinTag,
} from "@/features/game/components/hero/HeroSkinPortrait";
import {
  formatPowerCompact,
  formatPowerDisplay,
} from "@/features/game/rankings";
import type { HeroCultivationFields } from "@/features/game/rankings/duelMetrics";
import {
  CorsAvatarImage,
  getFactionStyle,
  getHeroMonogram,
  HeroCultivationMeta,
  OpponentFormationBoard,
  SideCultivationBadges,
  type OpponentFormationBoardProps,
} from "@/features/game/rankings/OpponentFormationBoard";
import { SparringPetStrip } from "@/features/game/rankings/SparringPetCard";
import { resolveSafeAvatarUrl } from "@/features/tokens/roleResourceCache";

export {
  CorsAvatarImage,
  OpponentFormationBoard,
  SideCultivationBadges,
  SparringPetStrip,
  type OpponentFormationBoardProps,
};

export interface SparringFormationHero extends HeroCultivationFields {
  slot: number;
  heroId: number;
  name?: string | null;
  level?: number;
  power?: string;
  skinId?: number;
}

/**
 * 5v5 Sparring Formation Arena (Left Emerald Self vs Right Crimson Opponent,
 * with mirrored Back 3 / Front 2 lanes and centered vertical 对/阵 badge).
 */
export function SparringFormationArena({
  selfHeroes,
  opponentHeroes,
}: {
  selfHeroes: readonly SparringFormationHero[];
  opponentHeroes: readonly SparringFormationHero[];
}) {
  const splitLanes = (heroes: readonly SparringFormationHero[]) => {
    const front = heroes
      .filter((h) => h.slot === 1 || h.slot === 2)
      .sort((a, b) => a.slot - b.slot);
    const back = heroes
      .filter((h) => h.slot >= 3 && h.slot <= 5)
      .sort((a, b) => a.slot - b.slot);
    return { front, back };
  };

  const selfLanes = splitLanes(selfHeroes);
  const oppLanes = splitLanes(opponentHeroes);

  const renderCard = (
    hero: SparringFormationHero,
    side: "self" | "opponent"
  ) => {
    const style = getFactionStyle(hero.heroId);
    const shortName = resolveHeroDisplayName(hero.heroId, hero.name ?? undefined, {
      includeId: false,
    });
    const skinName = getHeroSkinName(hero.skinId, hero.heroId);
    const compactSkin = formatCompactSkinTag(skinName, shortName);
    const isSelf = side === "self";
    const metaSummary = [
      hero.level !== undefined ? `Lv.${hero.level}` : null,
      hero.redQuench !== undefined ? `${hero.redQuench}红` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    return (
      <div
        key={`${side}-${hero.slot}-${hero.heroId}`}
        title={skinName ? `${formatHeroLabel(hero.heroId)} · ${skinName}` : formatHeroLabel(hero.heroId)}
        className="flex min-w-0 flex-col items-center gap-0.5 text-center"
      >
        <span className="max-w-full truncate text-[10px] font-bold text-[var(--ink-secondary)] dark:text-[var(--ink-primary)]">
          {shortName}
        </span>
        <HeroSkinPortrait
          heroId={hero.heroId}
          heroName={shortName}
          skinId={hero.skinId}
          avatarTone={side}
          className={`h-11 w-11 rounded-[10px] ${
            isSelf
              ? "border-[var(--border-strong)] dark:border-[var(--accent-primary)]/40"
              : "border-[var(--status-danger)]/30 dark:border-[var(--status-danger)]/40"
          }`}
          fallbackClassName={`${style.surface} ${style.border}`}
          monogramClassName={`text-[12px] font-bold ${style.monogram}`}
          monogramText={getHeroMonogram(shortName)}
          metaSummary={metaSummary || undefined}
          slotBadge={
            <span
              className={`pointer-events-none absolute right-0.5 bottom-0.5 rounded-full px-1 py-0 font-mono text-[8px] font-bold leading-[12px] text-white tabular-nums ${
                isSelf ? "bg-[var(--accent-primary)]" : "bg-[var(--status-danger)]"
              }`}
            >
              {hero.slot}号
            </span>
          }
        />
        {compactSkin && (
          <span
            title={skinName ?? undefined}
            className="max-w-[58px] truncate rounded-full bg-[var(--accent-primary-soft)] px-1 py-[1px] text-[8.5px] font-medium leading-[11px] text-[var(--accent-primary)]"
          >
            {compactSkin}
          </span>
        )}
        {hero.level !== undefined && (
          <span className="font-mono text-[9px] leading-tight text-[var(--ink-secondary)] tabular-nums dark:text-[var(--ink-muted)]">
            Lv.{hero.level}
          </span>
        )}
        <HeroCultivationMeta hero={hero} />
      </div>
    );
  };

  return (
    <div className="relative grid grid-cols-1 items-stretch gap-2 sm:grid-cols-[minmax(0,1fr)_22px_minmax(0,1fr)]">
      {/* Left: Self Emerald Arena (Back 3 | Front 2) */}
      <div className="grid grid-cols-2 gap-2 rounded-[12px] bg-gradient-to-r from-[rgba(44,154,115,0.03)] to-[rgba(44,154,115,0.10)] p-2.5 dark:bg-[var(--accent-primary-soft)]/20">
        {selfHeroes.length === 0 ? (
          <div className="col-span-2 flex min-h-[120px] items-center justify-center text-[11px] text-[var(--ink-secondary)] dark:text-[var(--ink-muted)]">
            尚未取得己方实时阵容
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center justify-center gap-2">
              <span className="text-[10px] font-semibold text-[var(--ink-secondary)]">
                后排
              </span>
              <div className="flex flex-col items-center gap-2">
                {selfLanes.back.map((h) => renderCard(h, "self"))}
              </div>
            </div>
            <div className="flex flex-col items-center justify-center gap-2">
              <span className="text-[10px] font-semibold text-[var(--ink-secondary)]">
                前排
              </span>
              <div className="flex flex-col items-center gap-2">
                {selfLanes.front.map((h) => renderCard(h, "self"))}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Center vertical 对/阵 Pill */}
      <div className="hidden items-center justify-center sm:flex">
        <div className="flex flex-col items-center gap-0.5 rounded-full bg-[var(--ink-muted)] px-1 py-2 text-[10px] font-bold leading-none text-white shadow-xs">
          <span>对</span>
          <span>阵</span>
        </div>
      </div>

      {/* Right: Opponent Crimson Arena (Front 2 | Back 3) */}
      <div className="grid grid-cols-2 gap-2 rounded-[12px] bg-gradient-to-r from-[rgba(220,91,102,0.10)] to-[rgba(220,91,102,0.03)] p-2.5 dark:bg-[var(--status-danger-soft)]/20">
        {opponentHeroes.length === 0 ? (
          <div className="col-span-2 flex min-h-[120px] items-center justify-center text-[11px] text-[var(--ink-muted)]">
            点击「查询对手」查看敌方阵容
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center justify-center gap-2">
              <span className="text-[10px] font-semibold text-[var(--ink-muted)]">
                前排
              </span>
              <div className="flex flex-col items-center gap-2">
                {oppLanes.front.map((h) => renderCard(h, "opponent"))}
              </div>
            </div>
            <div className="flex flex-col items-center justify-center gap-2">
              <span className="text-[10px] font-semibold text-[var(--ink-muted)]">
                后排
              </span>
              <div className="flex flex-col items-center gap-2">
                {oppLanes.back.map((h) => renderCard(h, "opponent"))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Pre-duel Unified Sparring Card:
 * Top Self (Emerald) VS Opponent (Crimson) header with red quench & four saints summary + 5v5 Formation Arena.
 */
export function SparringPreviewArenaCard({
  selfRole,
  opponent,
  selfHeroes,
  opponentHeroes,
  opponentVerified,
  selfProfile,
  opponentProfile,
}: {
  selfRole: {
    name: string;
    server?: string | null;
    gameRoleId?: string | null;
    avatarUrl?: string | null;
    power?: string | number | null;
  };
  opponent: {
    targetId: number;
    name?: string | null;
    server?: string | null;
    avatarUrl?: string | null;
    power?: string | number | null;
  };
  selfHeroes: readonly SparringFormationHero[];
  opponentHeroes: readonly SparringFormationHero[];
  opponentVerified: boolean;
  selfProfile?: SparringSideSummary | null;
  opponentProfile?: SparringSideSummary | null;
}) {
  const selfSafeAvatar = resolveSafeAvatarUrl(selfRole.avatarUrl);
  const oppSafeAvatar = resolveSafeAvatarUrl(
    opponent.avatarUrl ?? opponentProfile?.avatarUrl ?? null
  );
  const oppLineupType =
    opponentHeroes.length > 0
      ? getLineupType(opponentHeroes.map((h) => h.heroId))
      : "其他";
  const selfLineupType =
    selfHeroes.length > 0
      ? getLineupType(selfHeroes.map((h) => h.heroId))
      : "其他";
  const oppName =
    opponent.name ?? opponentProfile?.name ?? `对手 ${opponent.targetId}`;
  const oppServer = opponent.server ?? opponentProfile?.server ?? null;
  const oppPower = opponent.power ?? opponentProfile?.power ?? null;
  const oppClub = opponentProfile?.clubName ?? null;

  return (
    <div className="min-w-0 max-w-full space-y-2.5 rounded-[14px] border border-[var(--border-strong)] bg-white p-3 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
      <div className="grid grid-cols-1 items-stretch gap-2 sm:grid-cols-[minmax(0,1fr)_34px_minmax(0,1fr)]">
        {/* Self Side */}
        <div className="min-w-0 space-y-2 rounded-[12px] border border-[var(--border-strong)] bg-gradient-to-b from-[var(--accent-primary-soft)] to-white p-3 dark:border-[var(--accent-primary)]/30 dark:bg-[var(--accent-primary-soft)]/30">
          <div className="flex items-center gap-2.5">
            <CorsAvatarImage
              src={selfSafeAvatar}
              alt={selfRole.name}
              tone="self"
              className="h-9 w-9 shrink-0 rounded-full border border-[var(--border-strong)] object-cover"
              fallbackClassName="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[13px] font-bold text-white"
            />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[10px] font-bold text-[var(--accent-primary)]">
                己方{selfLineupType !== "其他" ? ` · ${selfLineupType}` : ""}
              </div>
              <div className="truncate text-[14px] font-bold text-[var(--ink-primary)]">
                {selfRole.name}
              </div>
              <div className="truncate font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                {selfRole.server ?? "未知区服"}
                {selfRole.gameRoleId ? ` · ID ${selfRole.gameRoleId}` : ""}
              </div>
            </div>
          </div>
          <div className="space-y-1.5 border-t border-[var(--border-strong)] pt-1.5 dark:border-[var(--border-subtle)]">
            {selfRole.power !== undefined && selfRole.power !== null && (
              <div
                className="text-[11px]"
                title={formatPowerDisplay(String(selfRole.power))}
              >
                <span className="text-[var(--ink-secondary)]">战力 </span>
                <span className="font-mono font-bold text-[var(--accent-primary)] tabular-nums">
                  {formatPowerCompact(selfRole.power)}
                </span>
              </div>
            )}
            <SideCultivationBadges heroes={selfHeroes} profile={selfProfile} />
            <SparringPetStrip pet={selfProfile?.pet} side="self" align="left" />
          </div>
        </div>

        {/* Center VS */}
        <div className="flex items-center justify-center">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-[var(--status-warn)] to-[var(--status-danger)] font-mono text-[11px] font-black text-white shadow-[0_4px_10px_rgba(216,79,97,0.28)] ring-2 ring-white dark:ring-[var(--surface-panel)]">
            VS
          </span>
        </div>

        {/* Opponent Side */}
        <div className="min-w-0 space-y-2 rounded-[12px] border border-[var(--status-danger)]/30 bg-gradient-to-b from-[var(--status-danger-soft)] to-white p-3 dark:border-[var(--status-danger)]/30 dark:bg-[var(--status-danger-soft)]/30">
          <div className="flex items-center justify-end gap-2.5 text-right">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[10px] font-bold text-[var(--status-danger)]">
                敌方{oppLineupType !== "其他" ? ` · ${oppLineupType}` : ""}
              </div>
              <div className="truncate text-[14px] font-bold text-[var(--ink-primary)]">
                {oppName}
              </div>
              <div className="truncate font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
                {oppServer ? `${oppServer} · ` : ""}ID {opponent.targetId}
                {oppClub ? ` · ${oppClub}` : ""}
              </div>
            </div>
            <CorsAvatarImage
              src={oppSafeAvatar}
              alt={oppName}
              tone="opponent"
              className="h-9 w-9 shrink-0 rounded-full border border-[var(--status-danger)]/30 object-cover"
              fallbackClassName="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--status-danger)] text-[13px] font-bold text-white"
            />
          </div>
          <div className="space-y-1.5 border-t border-[var(--status-danger)]/30 pt-1.5 dark:border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              {oppPower !== undefined && oppPower !== null ? (
                <span title={formatPowerDisplay(String(oppPower))}>
                  <span className="text-[var(--ink-muted)]">战力 </span>
                  <span className="font-mono font-bold text-[var(--status-danger)] tabular-nums">
                    {formatPowerCompact(oppPower)}
                  </span>
                </span>
              ) : (
                <span />
              )}
              <Badge tone={opponentVerified ? "ok" : "warn"} className="text-[10px]">
                {opponentVerified ? "已核实" : "未核实目标身份"}
              </Badge>
            </div>
            <SideCultivationBadges
              heroes={opponentHeroes}
              profile={opponentProfile}
              align="right"
            />
            <SparringPetStrip pet={opponentProfile?.pet} side="opponent" align="right" />
          </div>
        </div>
      </div>

      <SparringFormationArena
        selfHeroes={selfHeroes}
        opponentHeroes={opponentHeroes}
      />
    </div>
  );
}
