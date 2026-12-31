import { Layers, Shield, Sparkles, User, Wand2 } from "lucide-react";
import type { CloudLineup, TeamSnapshot } from "@xyzw/contracts";
import {
  formatFishLabel,
  formatHeroLabel,
  formatWeaponLabel,
  getHeroInfo,
  getHeroSkinName,
  getLineupType,
  getPearlSkillName,
  getPearlSlotColor,
  resolveHeroDisplayName,
  type HeroFaction,
} from "@xyzw/shared";
import { Badge } from "@/components/ui/Badge";
import {
  HeroSkinPortrait,
  formatCompactSkinTag,
} from "@/features/game/components/hero/HeroSkinPortrait";
export {
  CorsAvatarImage,
  OpponentFormationBoard,
  SideCultivationBadges,
  SparringFormationArena,
  SparringPreviewArenaCard,
  type OpponentFormationBoardProps,
  type SparringFormationHero,
} from "@/features/game/rankings/SparringFormationCards";

interface FactionVisualStyle {
  readonly surface: string;
  readonly border: string;
  readonly monogram: string;
  readonly slotBg: string;
  readonly tag: string;
}

const FACTION_STYLES: Readonly<Record<HeroFaction, FactionVisualStyle>> = {
  魏国: {
    surface: "bg-sky-500/[0.08] dark:bg-sky-400/[0.12]",
    border: "border-sky-500/25 dark:border-sky-400/30",
    monogram: "text-sky-700 dark:text-sky-300",
    slotBg: "bg-sky-600 dark:bg-sky-500 text-white",
    tag: "魏",
  },
  蜀国: {
    surface: "bg-emerald-500/[0.08] dark:bg-emerald-400/[0.12]",
    border: "border-emerald-500/25 dark:border-emerald-400/30",
    monogram: "text-emerald-700 dark:text-emerald-300",
    slotBg: "bg-emerald-600 dark:bg-emerald-500 text-white",
    tag: "蜀",
  },
  吴国: {
    surface: "bg-rose-500/[0.08] dark:bg-rose-400/[0.12]",
    border: "border-rose-500/25 dark:border-rose-400/30",
    monogram: "text-rose-700 dark:text-rose-300",
    slotBg: "bg-rose-600 dark:bg-rose-500 text-white",
    tag: "吴",
  },
  群雄: {
    surface: "bg-amber-500/[0.09] dark:bg-amber-400/[0.13]",
    border: "border-amber-500/30 dark:border-amber-400/35",
    monogram: "text-amber-700 dark:text-amber-300",
    slotBg: "bg-amber-600 dark:bg-amber-500 text-white",
    tag: "群",
  },
};

const NEUTRAL_HERO_STYLE: FactionVisualStyle = {
  surface: "bg-[var(--surface-fill)]/70",
  border: "border-[var(--border-subtle)]",
  monogram: "text-[var(--ink-secondary)]",
  slotBg: "bg-[var(--ink-secondary)] text-white dark:text-black",
  tag: "将",
};

const PEARL_DOT_CLASS: Readonly<Record<string, string>> = {
  white: "bg-zinc-200 ring-1 ring-zinc-400/70 dark:bg-zinc-300",
  green: "bg-emerald-500",
  blue: "bg-sky-500",
  purple: "bg-violet-500",
  orange: "bg-amber-500",
  red: "bg-rose-500",
};

function getHeroMonogram(name: string): string {
  const clean = name.replace(/\s+/g, "").trim();
  if (!clean) return "?";
  if (clean.length <= 2) return clean;
  if (clean.startsWith("司马") || clean.startsWith("诸葛") || clean.startsWith("公孙") || clean.startsWith("夏侯")) {
    return clean.slice(0, 2);
  }
  return clean.slice(0, 2);
}

function getFactionStyle(heroId: number): FactionVisualStyle {
  const info = getHeroInfo(heroId);
  return info ? FACTION_STYLES[info.faction] : NEUTRAL_HERO_STYLE;
}

function getPearlSlotEntries(slotMap: Record<string, number> | undefined) {
  if (!slotMap) return [];
  return Object.entries(slotMap)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([slot, colorId]) => {
      const color = getPearlSlotColor(colorId);
      return {
        slot,
        colorId,
        color,
        dotClass: color ? PEARL_DOT_CLASS[color.value] : "bg-[var(--ink-muted)]/40",
        label: color ? `${slot}:${color.label}(${color.id})` : `${slot}:${colorId}`,
      };
    });
}

function getFormationPositions(
  heroes: TeamSnapshot["heroes"]
): number[] {
  const usesZeroBase =
    heroes.some((h) => h.position === 0) ||
    !heroes.some((h) => h.position === 5);
  const base = usesZeroBase ? [0, 1, 2, 3, 4] : [1, 2, 3, 4, 5];
  const extras = heroes
    .map((h) => h.position)
    .filter((pos) => !base.includes(pos))
    .sort((a, b) => a - b);
  return [...base, ...extras];
}

export interface TeamFormationGridProps {
  snapshot: TeamSnapshot;
  compact?: boolean;
}

/**
 * 5-column hero formation grid + companion strip (toy, archetype, club tech)
 * built natively with Tailwind CSS v4 and XYZW semantic tokens (Light & Dark).
 */
export function TeamFormationGrid({
  snapshot,
  compact = false,
}: TeamFormationGridProps) {
  const heroByPosition = new Map(snapshot.heroes.map((h) => [h.position, h]));
  const positions = getFormationPositions(snapshot.heroes);
  const lineupType =
    snapshot.heroes.length > 0 ? getLineupType(snapshot.heroes) : "其他";
  const clubTechCount = snapshot.clubTech
    ? Object.keys(snapshot.clubTech).length
    : 0;
  const equipCount = snapshot.heroes.filter(
    (h) => h.equip && Object.keys(h.equip).length > 0
  ).length;
  const enchantCount = snapshot.heroes.filter(
    (h) => h.enchant && Object.keys(h.enchant).length > 0
  ).length;

  return (
    <div className="min-w-0 max-w-full space-y-2.5">
      {/* 5 Hero Formation Cards — 1:1 Monster lineup-formation */}
      <div
        aria-label="武将阵容"
        className="grid min-w-0 grid-cols-5 items-start gap-[6px]"
      >
        {positions.map((pos, index) => {
          const displaySlotNumber =
            positions[0] === 0 ? pos + 1 : pos > 0 ? pos : index + 1;
          const hero = heroByPosition.get(pos);
          if (!hero) {
            return (
              <div
                key={`empty-${pos}`}
                className="grid min-w-0 gap-[5px] text-center"
              >
                <div className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] dark:border-[var(--border-subtle)] dark:bg-[var(--surface-canvas)]">
                  <span className="absolute top-0 left-0 rounded-br-[5px] bg-[var(--accent-primary)] px-[4px] py-[1px] text-[9px] leading-[14px] text-white tabular-nums">
                    {displaySlotNumber}号
                  </span>
                  <User
                    aria-hidden="true"
                    className="h-5 w-5 text-[var(--ink-muted)]"
                  />
                </div>
                <span className="w-full truncate text-[12px] font-semibold leading-[16px] text-[var(--ink-muted)]">
                  空位
                </span>
              </div>
            );
          }

          const info = getHeroInfo(hero.heroId);
          const style = getFactionStyle(hero.heroId);
          const displayName = info?.name ?? `武将 #${hero.heroId}`;
          const skinName = getHeroSkinName(hero.skinId, hero.heroId);
          const compactSkin = formatCompactSkinTag(skinName, displayName);
          const fishName = hero.fish
            ? formatFishLabel(hero.fish, { includeId: false })
            : null;
          const pearlSkillName =
            hero.pearls?.skillId !== undefined
              ? getPearlSkillName(hero.pearls.skillId)
              : null;
          const slotDots = getPearlSlotEntries(hero.pearls?.slotMap);
          const metaSummary = [
            hero.growth?.level !== undefined ? `Lv.${hero.growth.level}` : null,
            fishName ? `鱼灵：${fishName}` : null,
            pearlSkillName ? `鱼珠：${pearlSkillName}` : null,
          ]
            .filter(Boolean)
            .join(" · ");

          return (
            <div
              key={`${pos}-${hero.heroId}`}
              className="grid min-w-0 gap-[5px] text-center"
            >
              <HeroSkinPortrait
                heroId={hero.heroId}
                heroName={displayName}
                skinId={hero.skinId}
                className="aspect-square w-full rounded-[10px]"
                imageClassName="h-full w-full object-contain p-[4px]"
                fallbackClassName={`${style.surface} ${style.border}`}
                monogramClassName={`select-none tracking-tight font-bold ${
                  compact ? "text-[13px] sm:text-[15px]" : "text-[14px] sm:text-[16px]"
                } ${style.monogram}`}
                monogramText={getHeroMonogram(displayName)}
                metaSummary={metaSummary || undefined}
                slotBadge={
                  <span className="pointer-events-none absolute top-0 left-0 rounded-br-[5px] bg-[var(--accent-primary)] px-[4px] py-[1px] text-[9px] leading-[14px] text-white tabular-nums">
                    {displaySlotNumber}号
                  </span>
                }
                bottomOverlay={
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-[rgba(22,47,35,0.78)] px-[2px] py-[1px] font-mono text-[9.5px] leading-[14px] text-white tabular-nums">
                    #{hero.heroId}
                  </span>
                }
              />

              <div className="w-full min-w-0 space-y-0.5">
                <div
                  className="truncate text-[12px] font-semibold leading-[16px] text-[var(--ink-primary)] dark:text-[var(--ink-primary)]"
                  title={skinName ? `${formatHeroLabel(hero.heroId)} · ${skinName}` : formatHeroLabel(hero.heroId)}
                >
                  {displayName}
                </div>
                {compactSkin && (
                  <div
                    title={skinName ?? undefined}
                    className="mx-auto max-w-full truncate rounded-full bg-[var(--accent-primary-soft)] px-1.5 py-[1px] text-[9.5px] font-medium leading-[13px] text-[var(--accent-primary)]"
                  >
                    {compactSkin}
                  </div>
                )}

                {(fishName || hero.pearls) && (
                  <div className="space-y-0.5 text-[11px] leading-[15px] text-[var(--ink-muted)] dark:text-[var(--ink-muted)]">
                    <div
                      className="truncate"
                      title={
                        [
                          hero.fish ? formatFishLabel(hero.fish) : null,
                          hero.pearls
                            ? `鱼珠 #${hero.pearls.id}${
                                hero.pearls.skillId !== undefined
                                  ? ` · ${pearlSkillName ?? hero.pearls.skillId}`
                                  : ""
                              }`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || undefined
                      }
                    >
                      {[
                        fishName,
                        hero.pearls
                          ? (pearlSkillName ?? `珠#${hero.pearls.id}`)
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                    {slotDots.length > 0 && (
                      <div className="flex flex-wrap items-center justify-center gap-0.5">
                        <span
                          className="inline-flex items-center gap-0.5"
                          aria-label={`鱼珠洗练 ${slotDots.map((d) => d.label).join(" ")}`}
                        >
                          {slotDots.map((dot) => (
                            <span
                              key={dot.slot}
                              title={dot.label}
                              className={`inline-block h-1.5 w-1.5 rounded-full ${dot.dotClass}`}
                            />
                          ))}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Companion Strip: 1:1 Monster lineup-formation__companions */}
      <div className="grid min-w-0 grid-cols-2 gap-[8px]">
        <div className="flex min-w-0 items-center gap-[7px] rounded-[12px] bg-[var(--surface-canvas)] p-[8px] dark:bg-[var(--surface-canvas)]/80">
          <div className="grid h-[34px] w-[30px] shrink-0 place-items-center text-[var(--accent-primary)]">
            <Wand2 className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="grid min-w-0 flex-1 gap-[2px] text-[11px] leading-[15px] text-[var(--ink-secondary)] dark:text-[var(--ink-primary)]">
            <span className="text-[10px] text-[var(--ink-muted)]">主公玩具</span>
            <strong className="truncate font-semibold">
              {snapshot.toyId !== undefined
                ? formatWeaponLabel(snapshot.toyId)
                : "未记录"}
            </strong>
          </div>
        </div>

        <div className="flex min-w-0 items-center gap-[7px] rounded-[12px] bg-[var(--surface-canvas)] p-[8px] dark:bg-[var(--surface-canvas)]/80">
          <div className="grid h-[34px] w-[30px] shrink-0 place-items-center text-[var(--accent-primary)]">
            {lineupType !== "其他" ? (
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Layers className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <div className="grid min-w-0 flex-1 gap-[2px] text-[11px] leading-[15px] text-[var(--ink-secondary)] dark:text-[var(--ink-primary)]">
            <span className="text-[10px] text-[var(--ink-muted)]">流派与养成</span>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <strong className="font-semibold">
                {lineupType !== "其他" ? `${lineupType}队` : "常规阵容"}
              </strong>
              {clubTechCount > 0 && (
                <span className="text-[10px] text-[var(--ink-muted)] tabular-nums">
                  科技 {clubTechCount}
                </span>
              )}
              {equipCount > 0 && (
                <span className="text-[10px] text-[var(--ink-muted)] tabular-nums">
                  装备 {equipCount}
                </span>
              )}
              {enchantCount > 0 && (
                <span className="text-[10px] text-[var(--ink-muted)] tabular-nums">
                  赐福 {enchantCount}
                </span>
              )}
              {clubTechCount === 0 && equipCount === 0 && enchantCount === 0 && (
                <span className="text-[10px] text-[var(--ink-muted)]">仅站位快照</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Compact 5-column slot preview for manual draft lineups that have no game snapshot.
 */
export function DraftSlotsGrid({
  slots,
}: {
  slots: CloudLineup["slots"];
}) {
  if (slots.length === 0) {
    return (
      <div className="rounded-[10px] border border-dashed border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--ink-muted)]">
        未填写手工槽位记录
      </div>
    );
  }
  return (
    <div className="grid min-w-0 grid-cols-2 gap-1.5 sm:grid-cols-5">
      {slots.map((slot) => {
        const numericId = /^\d+$/.test(slot.heroName.trim())
          ? Number(slot.heroName.trim())
          : null;
        const resolvedName =
          numericId !== null
            ? resolveHeroDisplayName(numericId, slot.heroName)
            : slot.heroName;
        return (
          <div
            key={`${slot.slot}-${slot.heroName}`}
            className="min-w-0 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-2.5 py-1.5 text-center"
          >
            <div className="font-mono text-[10px] text-[var(--ink-muted)] tabular-nums">
              #{slot.slot} · {slot.roleTag}
            </div>
            <div className="mt-0.5 truncate text-[12px] font-semibold text-[var(--ink-primary)]">
              {resolvedName}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * 5-column hero portrait grid for unordered hero ID lists (e.g. Salt War real-time lineup).
 * Explicitly avoids fabricating front/back lanes when slot positions are unknown.
 */
export function UnorderedHeroGrid({
  heroIds,
}: {
  heroIds: readonly number[];
}) {
  const lineupType = heroIds.length > 0 ? getLineupType(heroIds) : "其他";
  return (
    <div className="min-w-0 max-w-full space-y-2">
      {lineupType !== "其他" && (
        <div className="flex items-center gap-1.5">
          <Badge tone="neutral" className="text-[11px]">
            <Shield className="h-3 w-3" aria-hidden="true" />
            流派：{lineupType}
          </Badge>
        </div>
      )}
      <div className="grid min-w-0 grid-cols-5 gap-1.5 sm:gap-2">
        {heroIds.map((heroId) => {
          const info = getHeroInfo(heroId);
          const style = getFactionStyle(heroId);
          const shortName = info?.name ?? `武将 #${heroId}`;
          return (
            <div
              key={heroId}
              className="flex min-w-0 flex-col items-center gap-1 text-center"
            >
              <HeroSkinPortrait
                heroId={heroId}
                heroName={shortName}
                className="aspect-square w-full rounded-[11px]"
                fallbackClassName={`${style.surface} ${style.border}`}
                monogramClassName={`text-[13px] font-bold sm:text-[15px] ${style.monogram}`}
                monogramText={getHeroMonogram(shortName)}
                bottomOverlay={
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-[var(--ink-primary)]/78 px-1 py-0.5 font-mono text-[9px] font-medium leading-[12px] text-white/95 tabular-nums">
                    #{heroId}
                  </span>
                }
              />
              <span className="w-full truncate text-[11px] font-semibold leading-[15px] text-[var(--ink-primary)]">
                {shortName}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
