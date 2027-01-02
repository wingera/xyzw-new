import { useEffect, useState } from "react";
import { Crown } from "lucide-react";
import type { SparringPet } from "@xyzw/contracts";
import {
  getPetIconUrl,
  getPetInfo,
  resolvePetDisplayName,
  resolvePetStarProgress,
  type PetStarProgress,
} from "@xyzw/shared";

interface PetRarityStyle {
  readonly frame: string;
  readonly fallbackText: string;
}

const PET_RARITY_STYLES: Readonly<Record<number, PetRarityStyle>> = {
  1: {
    frame: "border-[var(--border-subtle)] bg-[var(--surface-canvas)]",
    fallbackText: "text-[var(--ink-secondary)]",
  },
  2: {
    frame: "border-emerald-500/35 bg-emerald-500/10",
    fallbackText: "text-emerald-700 dark:text-emerald-300",
  },
  3: {
    frame: "border-sky-500/35 bg-sky-500/10",
    fallbackText: "text-sky-700 dark:text-sky-300",
  },
  4: {
    frame: "border-purple-500/35 bg-purple-500/10",
    fallbackText: "text-purple-700 dark:text-purple-300",
  },
  5: {
    frame: "border-orange-500/40 bg-orange-500/12",
    fallbackText: "text-orange-700 dark:text-orange-300",
  },
  6: {
    frame: "border-[var(--status-danger)]/45 bg-[var(--status-danger-soft)]",
    fallbackText: "text-[var(--status-danger)]",
  },
  7: {
    frame: "border-amber-500/50 bg-amber-500/15",
    fallbackText: "text-amber-700 dark:text-amber-300",
  },
};

const DEFAULT_PET_RARITY_STYLE: PetRarityStyle = {
  frame: "border-[var(--border-subtle)] bg-[var(--surface-fill)]",
  fallbackText: "text-[var(--ink-secondary)]",
};

export interface PetStarDisplayMeta {
  readonly showStar: number;
  readonly tier: "none" | "yellow" | "purple" | "red" | "crown";
  readonly starsText: string;
  readonly label: string;
  readonly title: string;
  readonly badgeClass: string;
}

export function formatPetStarDisplay(
  progress: PetStarProgress | null,
): PetStarDisplayMeta | null {
  if (!progress) return null;
  const showStar = progress.showStar;
  const evoSuffix = progress.evolutionLabel ? ` · ${progress.evolutionLabel}` : "";
  const rawSuffix =
    progress.star !== null && progress.subNodes !== null && progress.subNodes > 0
      ? ` (+${progress.subNodes})`
      : "";
  const title = `${showStar}星${rawSuffix}${evoSuffix}`;

  if (showStar <= 0) {
    return {
      showStar: 0,
      tier: "none",
      starsText: "",
      label: "0星",
      title,
      badgeClass: "bg-[var(--surface-subtle)] text-[var(--ink-muted)]",
    };
  }
  if (showStar <= 5) {
    const starsText = "★".repeat(showStar);
    return {
      showStar,
      tier: "yellow",
      starsText,
      label: `${showStar}星`,
      title,
      badgeClass: "bg-amber-500/12 text-amber-700 dark:text-amber-300",
    };
  }
  if (showStar <= 10) {
    const starsText = "★".repeat(showStar - 5);
    return {
      showStar,
      tier: "purple",
      starsText,
      label: `${showStar}星`,
      title,
      badgeClass: "bg-purple-500/12 text-purple-700 dark:text-purple-300",
    };
  }
  if (showStar <= 15) {
    const starsText = "★".repeat(showStar - 10);
    return {
      showStar,
      tier: "red",
      starsText,
      label: `${showStar}星`,
      title,
      badgeClass: "bg-[var(--status-danger-soft)] text-[var(--status-danger)]",
    };
  }
  const starsText = "★".repeat(Math.min(5, showStar - 15));
  return {
    showStar,
    tier: "crown",
    starsText,
    label: `${showStar}星`,
    title,
    badgeClass:
      "bg-amber-500/18 text-amber-700 ring-1 ring-amber-500/35 dark:text-amber-300",
  };
}

export interface SparringPetStripProps {
  pet?: SparringPet | null;
  side: "self" | "opponent";
  align?: "left" | "right";
}

export function SparringPetStrip({
  pet,
  side,
  align = side === "opponent" ? "right" : "left",
}: SparringPetStripProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const starInfo = pet ? resolvePetStarProgress(pet.petId, pet) : null;
  const iconUrl = pet ? getPetIconUrl(pet.petId, starInfo?.evolution ?? 0) : null;

  useEffect(() => {
    setImgFailed(false);
  }, [iconUrl]);

  if (pet === undefined) return null;

  if (pet === null) {
    return (
      <div
        className={`flex items-center text-[10px] text-[var(--ink-muted)] ${
          align === "right" ? "justify-end" : "justify-start"
        }`}
      >
        <span className="rounded-full border border-dashed border-[var(--border-subtle)] px-2 py-0.5">
          宠物 · 未上阵
        </span>
      </div>
    );
  }

  const info = getPetInfo(pet.petId);
  const displayName = resolvePetDisplayName(pet.petId, pet.name);
  const rarity = (info ? PET_RARITY_STYLES[info.color] : undefined) ?? DEFAULT_PET_RARITY_STYLE;
  const starDisplay = formatPetStarDisplay(starInfo);
  const isRight = align === "right";
  const sideBorder =
    side === "self"
      ? "border-[var(--border-strong)] bg-[var(--surface-panel)]/85"
      : "border-[var(--status-danger)]/25 bg-[var(--surface-panel)]/85";

  const tooltip = [
    displayName,
    pet.level !== undefined ? `Lv.${pet.level}` : null,
    starDisplay?.title ?? null,
    pet.redQuench !== undefined ? `${pet.redQuench}红` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      title={tooltip}
      data-sparring-pet={side}
      className={`flex min-w-0 items-center gap-2 rounded-[10px] border px-2 py-1.5 ${sideBorder} ${
        isRight ? "flex-row-reverse text-right" : "text-left"
      }`}
    >
      <div
        className={`relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[9px] border ${rarity.frame}`}
      >
        {iconUrl && !imgFailed ? (
          <img
            src={iconUrl}
            alt={displayName}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-contain p-0.5"
          />
        ) : (
          <span className={`text-[12px] font-bold ${rarity.fallbackText}`}>
            {displayName.slice(0, 2)}
          </span>
        )}
      </div>

      <div className="min-w-0 flex-1 space-y-1">
        <div
          className={`flex flex-wrap items-center gap-1 ${
            isRight ? "justify-end" : "justify-start"
          }`}
        >
          <span className="truncate text-[11.5px] font-semibold text-[var(--ink-primary)]">
            {displayName}
          </span>
          {pet.level !== undefined && (
            <span className="rounded-full bg-[var(--surface-fill)] px-1.5 py-[1px] font-mono text-[9.5px] font-semibold text-[var(--ink-secondary)] tabular-nums">
              Lv.{pet.level}
            </span>
          )}
          {pet.redQuench !== undefined && (
            <span
              title={`宠物红词条 ${pet.redQuench}`}
              className="rounded-full bg-[var(--status-danger-soft)] px-1.5 py-[1px] font-mono text-[9.5px] font-semibold text-[var(--status-danger)] tabular-nums"
            >
              {pet.redQuench}红
            </span>
          )}
        </div>

        {starDisplay && (
          <div
            className={`flex flex-wrap items-center gap-1 ${
              isRight ? "justify-end" : "justify-start"
            }`}
          >
            <span
              title={starDisplay.title}
              className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-[1px] font-mono text-[9.5px] font-semibold leading-tight tabular-nums ${starDisplay.badgeClass}`}
            >
              {starDisplay.tier === "crown" && (
                <Crown className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              )}
              {starDisplay.starsText && <span>{starDisplay.starsText}</span>}
              <span>{starDisplay.label}</span>
            </span>
            {starInfo?.evolutionLabel && (
              <span className="text-[9.5px] text-[var(--ink-muted)]">
                {starInfo.evolutionLabel}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
