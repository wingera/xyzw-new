import { useEffect, useState } from "react";
import type { SparringSideSummary } from "@xyzw/contracts";
import {
  getHeroInfo,
  getHeroSkinName,
  getLineupType,
  resolveHeroDisplayName,
  type HeroFaction,
} from "@xyzw/shared";
import { Badge } from "@/components/ui/Badge";
import {
  HeroSkinPortrait,
  formatCompactSkinTag,
} from "@/features/game/components/hero/HeroSkinPortrait";
import {
  formatPowerCompact,
  formatPowerDisplay,
  type OpponentHero,
} from "@/features/game/rankings";
import {
  formatHolyBeastBadge,
  summarizeSideCultivation,
  type HeroCultivationFields,
} from "@/features/game/rankings/duelMetrics";
import { SparringPetStrip } from "@/features/game/rankings/SparringPetCard";

export interface FactionVisualStyle {
  readonly surface: string;
  readonly border: string;
  readonly monogram: string;
}

const FACTION_STYLES: Readonly<Record<HeroFaction, FactionVisualStyle>> = {
  魏国: {
    surface: "bg-sky-500/[0.08] dark:bg-sky-400/[0.12]",
    border: "border-sky-500/25 dark:border-sky-400/30",
    monogram: "text-sky-700 dark:text-sky-300",
  },
  蜀国: {
    surface: "bg-emerald-500/[0.08] dark:bg-emerald-400/[0.12]",
    border: "border-emerald-500/25 dark:border-emerald-400/30",
    monogram: "text-emerald-700 dark:text-emerald-300",
  },
  吴国: {
    surface: "bg-rose-500/[0.08] dark:bg-rose-400/[0.12]",
    border: "border-rose-500/25 dark:border-rose-400/30",
    monogram: "text-rose-700 dark:text-rose-300",
  },
  群雄: {
    surface: "bg-amber-500/[0.09] dark:bg-amber-400/[0.13]",
    border: "border-amber-500/30 dark:border-amber-400/35",
    monogram: "text-amber-700 dark:text-amber-300",
  },
};

const NEUTRAL_HERO_STYLE: FactionVisualStyle = {
  surface: "bg-[var(--surface-fill)]/70",
  border: "border-[var(--border-subtle)]",
  monogram: "text-[var(--ink-secondary)]",
};

export function getHeroMonogram(name: string): string {
  const clean = name.replace(/\s+/g, "").trim();
  return clean ? clean.slice(0, 2) : "?";
}

/**
 * Renders a remote game avatar using anonymous CORS first so canvas-based
 * screenshot capture can inline the real image without tainting, while
 * falling back cleanly to a plain <img> and finally a monogram badge.
 */
export function CorsAvatarImage({
  src,
  alt,
  tone,
  className,
  fallbackClassName,
}: {
  src: string | null | undefined;
  alt: string;
  tone: "self" | "opponent";
  className: string;
  fallbackClassName: string;
}) {
  const [mode, setMode] = useState<"cors" | "plain" | "fallback">("cors");

  useEffect(() => {
    setMode("cors");
  }, [src]);

  if (!src || mode === "fallback") {
    return (
      <span className={fallbackClassName}>
        {alt.trim().slice(0, 1) || "?"}
      </span>
    );
  }

  return (
    <img
      key={`${src}:${mode}`}
      src={src}
      alt={alt}
      crossOrigin={mode === "cors" ? "anonymous" : undefined}
      referrerPolicy="no-referrer"
      data-avatar-tone={tone}
      onError={() => setMode((prev) => (prev === "cors" ? "plain" : "fallback"))}
      className={className}
    />
  );
}

export function getFactionStyle(heroId: number): FactionVisualStyle {
  const info = getHeroInfo(heroId);
  return info ? FACTION_STYLES[info.faction] : NEUTRAL_HERO_STYLE;
}

export function SideCultivationBadges({
  heroes,
  profile,
  align = "left",
}: {
  heroes?: readonly HeroCultivationFields[];
  profile?: SparringSideSummary | null;
  align?: "left" | "right";
}) {
  const summary = summarizeSideCultivation(heroes, profile);
  const hasRed = summary.redQuench !== null;
  const hasHb = summary.holyBeastCount !== null;
  if (!hasRed && !hasHb) return null;

  return (
    <div
      className={`flex flex-wrap items-center gap-1.5 text-[10px] font-semibold tabular-nums ${
        align === "right" ? "justify-end" : "justify-start"
      }`}
    >
      {hasRed && (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-[var(--status-danger)]/25 bg-[var(--status-danger-soft)] px-2 py-0.5 font-mono text-[var(--status-danger)]"
          title={`红淬 ${summary.redQuench}`}
        >
          <span>红淬 {summary.redQuench}</span>
        </span>
      )}
      {hasHb && (
        <span
          className="inline-flex items-center gap-1 rounded-full border border-[var(--status-warn)]/25 bg-[var(--status-warn-soft)] px-2 py-0.5 font-mono text-[var(--status-warn)]"
          title={`已激活四圣武将 ${summary.holyBeastCount} 名`}
        >
          四圣 {summary.holyBeastCount}
          {summary.heroCount > 0 ? `/${summary.heroCount}` : ""}
        </span>
      )}
    </div>
  );
}

export function HeroCultivationMeta({ hero }: { hero: HeroCultivationFields }) {
  const hb = formatHolyBeastBadge(hero);
  const hasRed = typeof hero.redQuench === "number";
  if (!hasRed && !hb) return null;

  return (
    <div className="flex flex-col items-center gap-0.5 text-[9.5px] leading-tight">
      {hasRed && (
        <span
          title={`红淬 ${hero.redQuench}`}
          className="rounded-full bg-[var(--status-danger-soft)] px-1.5 py-[1px] font-mono font-semibold text-[var(--status-danger)] tabular-nums"
        >
          {hero.redQuench}红
        </span>
      )}
      {hb &&
        (hb.active ? (
          <span
            title={hb.title}
            className="inline-flex max-w-full items-center gap-0.5 rounded-full bg-[var(--status-warn-soft)] px-1.5 py-[1px] font-mono font-semibold text-[var(--status-warn)] tabular-nums"
          >
            <span>{hb.starsText}</span>
            <span>{hb.levelText}</span>
          </span>
        ) : (
          <span title={hb.title} className="text-[9px] text-[var(--ink-muted)]">
            {hb.label}
          </span>
        ))}
    </div>
  );
}

export interface OpponentFormationBoardProps {
  targetId: number;
  verified: boolean;
  heroes: readonly OpponentHero[];
  opponentProfile?: SparringSideSummary | null;
  compact?: boolean;
}

/**
 * Tactical Front/Back lane formation board for opponent lookups (slot 1–2 Front, 3–5 Back).
 */
export function OpponentFormationBoard({
  targetId,
  verified,
  heroes,
  opponentProfile,
  compact = false,
}: OpponentFormationBoardProps) {
  const lineupType = heroes.length > 0 ? getLineupType(heroes) : "其他";
  const frontHeroes = heroes
    .filter((h) => h.slot === 1 || h.slot === 2)
    .sort((a, b) => a.slot - b.slot);
  const backHeroes = heroes
    .filter((h) => h.slot >= 3 && h.slot <= 5)
    .sort((a, b) => a.slot - b.slot);
  const extraHeroes = heroes
    .filter((h) => h.slot < 1 || h.slot > 5)
    .sort((a, b) => a.slot - b.slot);

  const renderHeroTile = (hero: OpponentHero) => {
    const style = getFactionStyle(hero.heroId);
    const displayName = resolveHeroDisplayName(hero.heroId, hero.name);
    const shortName = resolveHeroDisplayName(hero.heroId, hero.name, {
      includeId: false,
    });
    const skinName = getHeroSkinName(hero.skinId, hero.heroId);
    const compactSkin = formatCompactSkinTag(skinName, shortName);
    const hb = formatHolyBeastBadge(hero);
    const metaSummary = [
      hero.level !== undefined ? `Lv.${hero.level}` : null,
      hero.redQuench !== undefined ? `${hero.redQuench}红` : null,
      hb?.active ? hb.label : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <div
        key={`${hero.slot}-${hero.heroId}`}
        title={skinName ? `${displayName} · ${skinName}` : displayName}
        className="flex min-w-0 flex-col items-center gap-1 rounded-[10px] border border-[var(--status-danger)]/30 bg-white/95 px-2 py-2 text-center shadow-[0_1px_3px_rgba(220,91,102,0.06)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]"
      >
        <span className="max-w-full truncate text-[11px] font-bold text-[var(--ink-secondary)] dark:text-[var(--ink-primary)]">
          {shortName}
        </span>
        <HeroSkinPortrait
          heroId={hero.heroId}
          heroName={shortName}
          skinId={hero.skinId}
          avatarTone="opponent"
          className="h-12 w-12 rounded-[10px]"
          fallbackClassName={`${style.surface} ${style.border}`}
          monogramClassName={`text-[13px] font-bold ${style.monogram}`}
          monogramText={getHeroMonogram(shortName)}
          metaSummary={metaSummary || undefined}
          slotBadge={
            <span className="pointer-events-none absolute right-0.5 bottom-0.5 rounded-full bg-[var(--status-danger)] px-1 py-0 font-mono text-[8px] font-bold leading-[12px] text-white tabular-nums">
              {hero.slot}号
            </span>
          }
        />
        {compactSkin && (
          <span
            title={skinName ?? undefined}
            className="max-w-full truncate rounded-full bg-[var(--accent-primary-soft)] px-1.5 py-[1px] text-[9px] font-medium leading-[12px] text-[var(--accent-primary)]"
          >
            {compactSkin}
          </span>
        )}
        <div className="font-mono text-[10px] leading-tight text-[var(--ink-secondary)] tabular-nums dark:text-[var(--ink-muted)]">
          {hero.level !== undefined ? `Lv.${hero.level}` : `ID ${hero.heroId}`}
        </div>
        <HeroCultivationMeta hero={hero} />
      </div>
    );
  };

  return (
    <div className="min-w-0 max-w-full space-y-2.5 rounded-[14px] border border-[var(--border-strong)] bg-[var(--surface-tinted)] p-3 text-[12px] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-panel)]">
      <div className="space-y-1.5 rounded-[11px] border border-[var(--status-danger)]/30 bg-gradient-to-b from-[var(--status-danger-soft)] to-white px-3 py-2 dark:border-[var(--status-danger)]/30 dark:bg-[var(--status-danger-soft)]/25">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[var(--status-danger)] text-[10px] font-bold text-white">
              敌
            </span>
            <span className="font-bold text-[var(--ink-primary)]">
              {opponentProfile?.name
                ? `${opponentProfile.name}（ID ${targetId}）`
                : `对手 ID ${targetId}`}{" "}
              出战阵容
            </span>
            {lineupType !== "其他" && (
              <span className="rounded-full bg-[var(--status-danger-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-danger)]">
                流派：{lineupType}
              </span>
            )}
          </div>
          {verified ? (
            <Badge tone="ok" className="font-mono text-[10px]">
              已核实目标 ID {targetId}
            </Badge>
          ) : (
            <Badge tone="warn" className="font-mono text-[10px]">
              未核实目标身份
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-[var(--ink-muted)] tabular-nums">
            {opponentProfile?.server && <span>{opponentProfile.server}</span>}
            {opponentProfile?.power && (
              <span
                title={formatPowerDisplay(opponentProfile.power)}
                className="font-semibold text-[var(--status-danger)]"
              >
                战力 {formatPowerCompact(opponentProfile.power)}
              </span>
            )}
            {opponentProfile?.clubName && (
              <span>俱乐部 {opponentProfile.clubName}</span>
            )}
          </div>
          <SideCultivationBadges heroes={heroes} profile={opponentProfile} />
        </div>
        <SparringPetStrip pet={opponentProfile?.pet} side="opponent" align="left" />
      </div>

      {heroes.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] px-3 py-4 text-center text-[11px] text-[var(--ink-muted)] dark:border-[var(--border-subtle)]">
          对手 ID {targetId} 暂无出战武将
        </div>
      ) : (
        <div
          className={`grid min-w-0 gap-2.5 rounded-[12px] bg-gradient-to-r from-[rgba(220,91,102,0.08)] to-[rgba(220,91,102,0.03)] p-2.5 ${
            compact ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2"
          }`}
        >
          <div className="min-w-0 space-y-1.5">
            <div className="text-center text-[10px] font-semibold text-[var(--ink-muted)]">
              前排（1–2 号位）
            </div>
            {frontHeroes.length === 0 ? (
              <div className="rounded-[9px] border border-dashed border-[var(--status-danger)]/30 py-4 text-center text-[11px] text-[var(--ink-muted)]">
                暂无前排武将
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                {frontHeroes.map(renderHeroTile)}
              </div>
            )}
          </div>

          <div className="min-w-0 space-y-1.5">
            <div className="text-center text-[10px] font-semibold text-[var(--ink-muted)]">
              后排（3–5 号位）
            </div>
            {backHeroes.length === 0 ? (
              <div className="rounded-[9px] border border-dashed border-[var(--status-danger)]/30 py-4 text-center text-[11px] text-[var(--ink-muted)]">
                暂无后排武将
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-1.5">
                {backHeroes.map(renderHeroTile)}
              </div>
            )}
          </div>

          {extraHeroes.length > 0 && (
            <div className="grid min-w-0 grid-cols-3 gap-1.5 sm:col-span-2">
              {extraHeroes.map(renderHeroTile)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
