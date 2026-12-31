import {
  useEffect,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Sparkles, X } from "lucide-react";
import {
  getHeroBodyUrl,
  getHeroInfo,
  getHeroSkinInfo,
  getHeroSkinRarityLabel,
  type HeroSkinEntry,
} from "@xyzw/shared";
import { Badge } from "@/components/ui/Badge";
import { getHeroAvatarUrl } from "@/features/game/constants/heroAvatars";

export interface HeroSkinDisplayMeta {
  skin: HeroSkinEntry | null;
  skinName: string | null;
  rarityLabel: string | null;
  rarityTone: "ok" | "warn" | "danger" | "accent" | "neutral";
  headUrl: string | null;
  fallbackHeadUrl: string | null;
  bodyUrl: string | null;
  defaultBodyUrl: string | null;
}

export function formatCompactSkinTag(
  skinName: string | null | undefined,
  heroName: string
): string | null {
  if (!skinName) return null;
  const trimmed = skinName.trim();
  if (!trimmed || trimmed === heroName) return null;
  const suffix = `·${heroName}`;
  if (trimmed.endsWith(suffix) && trimmed.length > suffix.length) {
    return trimmed.slice(0, -suffix.length);
  }
  return trimmed;
}

export function resolveHeroSkinDisplay(
  heroId: number,
  skinId?: number | null
): HeroSkinDisplayMeta {
  const skin = getHeroSkinInfo(skinId, heroId);
  const fallbackHeadUrl = getHeroAvatarUrl(heroId);
  const rarityLabel = skin ? getHeroSkinRarityLabel(skin.color) : null;
  const rarityTone: HeroSkinDisplayMeta["rarityTone"] = !skin
    ? "neutral"
    : skin.color >= 6
      ? "warn"
      : skin.color === 5
        ? "danger"
        : skin.color === 4
          ? "accent"
          : "ok";
  return {
    skin,
    skinName: skin?.name ?? null,
    rarityLabel,
    rarityTone,
    headUrl: skin?.headUrl ?? fallbackHeadUrl,
    fallbackHeadUrl,
    bodyUrl: getHeroBodyUrl(heroId, skin?.id),
    defaultBodyUrl: getHeroBodyUrl(heroId),
  };
}

export interface HeroSkinPortraitProps {
  heroId: number;
  heroName: string;
  skinId?: number;
  slotBadge?: ReactNode;
  bottomOverlay?: ReactNode;
  className?: string;
  imageClassName?: string;
  avatarTone?: string;
  fallbackClassName?: string;
  monogramClassName?: string;
  monogramText?: string;
  metaSummary?: string;
}

interface HoverPosition {
  top: number;
  left: number;
}

const HOVER_CARD_WIDTH = 204;
const HOVER_CARD_HEIGHT = 236;
const VIEWPORT_GAP = 10;

function computeHoverPosition(trigger: HTMLElement): HoverPosition {
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = rect.left + rect.width / 2 - HOVER_CARD_WIDTH / 2;
  left = Math.max(
    VIEWPORT_GAP,
    Math.min(left, vw - HOVER_CARD_WIDTH - VIEWPORT_GAP)
  );
  const fitsAbove = rect.top >= HOVER_CARD_HEIGHT + VIEWPORT_GAP + 8;
  const top = fitsAbove
    ? rect.top - HOVER_CARD_HEIGHT - 8
    : Math.min(rect.bottom + 8, Math.max(VIEWPORT_GAP, vh - HOVER_CARD_HEIGHT - VIEWPORT_GAP));
  return { top, left };
}

function isOutsideDialog(e: PointerEvent, dialog: HTMLDialogElement): boolean {
  const r = dialog.getBoundingClientRect();
  return (
    e.clientX < r.left ||
    e.clientX > r.right ||
    e.clientY < r.top ||
    e.clientY > r.bottom
  );
}

/**
 * Hero portrait showing equipped skin 80x80 avatar (with graceful fallback to local `/team/*.png`),
 * top-layer hover preview for the 185x190 full-body standee, and click-to-zoom native `<dialog>`.
 */
export function HeroSkinPortrait({
  heroId,
  heroName,
  skinId,
  slotBadge,
  bottomOverlay,
  className = "h-12 w-12 rounded-[10px]",
  imageClassName = "h-full w-full object-cover",
  avatarTone,
  fallbackClassName = "",
  monogramClassName = "text-[13px] font-bold text-[var(--ink-secondary)]",
  monogramText,
  metaSummary,
}: HeroSkinPortraitProps) {
  const titleId = useId();
  const hoverId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const hoverRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const enterTimerRef = useRef<number | null>(null);
  const leaveTimerRef = useRef<number | null>(null);

  const display = resolveHeroSkinDisplay(heroId, skinId);
  const heroInfo = getHeroInfo(heroId);
  const [headStage, setHeadStage] = useState<0 | 1 | 2>(0);
  const [bodyFailed, setBodyFailed] = useState(false);
  const [hoverPos, setHoverPos] = useState<HoverPosition | null>(null);
  const [hoverVisible, setHoverVisible] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [compareDefault, setCompareDefault] = useState(false);

  useEffect(() => {
    setHeadStage(0);
    setBodyFailed(false);
    setCompareDefault(false);
  }, [heroId, skinId]);

  const clearTimers = () => {
    if (enterTimerRef.current !== null) {
      window.clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const hideHover = () => {
    clearTimers();
    setHoverVisible(false);
    const el = hoverRef.current;
    if (el && typeof el.hidePopover === "function") {
      try {
        if (el.matches(":popover-open")) el.hidePopover();
      } catch {
        // Ignore browsers where popover API is unavailable
      }
    }
  };

  useEffect(() => () => clearTimers(), []);

  // Safari fallback for `<dialog closedby="any">` light-dismiss
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !modalOpen) return;
    if ("closedBy" in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutsideDialog(e, dialog);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutsideDialog(e, dialog)) {
        dialog.close();
      }
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [modalOpen]);

  const activeHeadUrl =
    headStage === 0
      ? display.headUrl
      : headStage === 1 && display.skin
        ? display.fallbackHeadUrl
        : null;

  const activeBodyUrl = !bodyFailed
    ? compareDefault
      ? display.defaultBodyUrl
      : display.bodyUrl
    : activeHeadUrl;

  const activeLabel =
    display.skinName && !compareDefault
      ? display.skinName
      : `${heroName} · 原皮`;

  const previewTitle = display.skinName
    ? `${display.skinName}（点击查看大图）`
    : `${heroName}（点击查看立绘）`;

  const showHover = () => {
    if (modalOpen) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    setHoverPos(computeHoverPosition(trigger));
    setHoverVisible(true);
    const el = hoverRef.current;
    if (el && typeof el.showPopover === "function") {
      try {
        if (!el.matches(":popover-open")) el.showPopover();
      } catch {
        // Fallback renders fixed overlay even if Popover API is missing
      }
    }
  };

  const handlePointerEnter = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType !== "mouse" || modalOpen) return;
    clearTimers();
    enterTimerRef.current = window.setTimeout(showHover, 160);
  };

  const handlePointerLeave = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType !== "mouse") return;
    clearTimers();
    leaveTimerRef.current = window.setTimeout(hideHover, 90);
  };

  const openModal = () => {
    hideHover();
    setCompareDefault(false);
    setModalOpen(true);
    const dialog = dialogRef.current;
    if (dialog && typeof dialog.showModal === "function" && !dialog.open) {
      dialog.showModal();
    }
  };

  const closeModal = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    } else {
      setModalOpen(false);
    }
  };

  const hasPreviewImage = Boolean(display.bodyUrl || activeHeadUrl);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openModal}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        onBlur={hideHover}
        aria-label={`查看 ${display.skinName ?? heroName} 立绘`}
        title={previewTitle}
        className={`group relative flex shrink-0 cursor-pointer items-center justify-center overflow-hidden border transition-transform duration-150 hover:scale-[1.03] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:outline-none ${className} ${
          activeHeadUrl
            ? display.skin
              ? "border-[var(--accent-primary)]/60 bg-[var(--surface-panel)]"
              : "border-[var(--border-subtle)] bg-[var(--surface-panel)]"
            : fallbackClassName
        }`}
      >
        {activeHeadUrl ? (
          <img
            src={activeHeadUrl}
            alt={display.skinName ?? heroName}
            loading="lazy"
            data-avatar-tone={avatarTone}
            data-skin-id={display.skin ? String(display.skin.id) : undefined}
            onError={() => {
              setHeadStage((prev) =>
                prev === 0 && display.skin && display.fallbackHeadUrl ? 1 : 2
              );
            }}
            className={imageClassName}
          />
        ) : (
          <span className={monogramClassName}>
            {monogramText ?? heroName.slice(0, 1)}
          </span>
        )}
        {display.skin && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0.5 right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[var(--accent-primary-ink)] shadow-xs"
          >
            <Sparkles className="h-2 w-2" />
          </span>
        )}
        {slotBadge}
        {bottomOverlay}
      </button>

      {/* Top-layer desktop hover preview card (185x190 full-body standee) */}
      {hasPreviewImage && (
        <div
          ref={hoverRef}
          id={hoverId}
          {...({ popover: "manual" } as Record<string, string>)}
          role="tooltip"
          style={
            hoverPos
              ? {
                  position: "fixed",
                  top: `${hoverPos.top}px`,
                  left: `${hoverPos.left}px`,
                  width: `${HOVER_CARD_WIDTH}px`,
                }
              : undefined
          }
          className={`xyzw-skin-hovercard ${hoverVisible ? "" : "hidden"}`}
        >
          <div className="overflow-hidden rounded-[14px] border border-[var(--border-strong)] bg-[var(--glass-bg-dense)] p-2.5 shadow-[var(--glass-shadow)] backdrop-blur-md">
            <div className="flex h-[156px] w-full items-center justify-center rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] p-1.5">
              {hoverVisible && (display.bodyUrl ?? activeHeadUrl) && (
                <img
                  src={display.bodyUrl ?? activeHeadUrl ?? undefined}
                  alt={display.skinName ?? heroName}
                  onError={() => setBodyFailed(true)}
                  className="max-h-full max-w-full object-contain drop-shadow-sm"
                />
              )}
            </div>
            <div className="mt-2 space-y-1 text-center">
              <div className="flex items-center justify-center gap-1">
                <span className="truncate text-[12px] font-semibold text-[var(--ink-primary)]">
                  {display.skinName ?? `${heroName} · 原皮`}
                </span>
                {display.rarityLabel && (
                  <Badge tone={display.rarityTone} className="shrink-0 text-[9.5px]">
                    {display.rarityLabel}
                  </Badge>
                )}
              </div>
              <div className="text-[10px] text-[var(--ink-muted)]">
                点击放大查看立绘
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Click/Tap native modal spotlight dialog with light-dismiss */}
      <dialog
        ref={dialogRef}
        {...({ closedby: "any" } as Record<string, string>)}
        aria-labelledby={titleId}
        onClose={() => {
          setModalOpen(false);
          setCompareDefault(false);
        }}
        className="xyzw-skin-dialog"
      >
        {modalOpen && (
          <div className="overflow-hidden rounded-[18px] border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-[var(--glass-shadow)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="min-w-0">
                <h1
                  id={titleId}
                  className="truncate text-[15px] font-semibold text-[var(--ink-primary)]"
                >
                  {activeLabel}
                </h1>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                  <span>{heroName}</span>
                  {heroInfo?.faction && <span>· {heroInfo.faction}</span>}
                  {display.rarityLabel && !compareDefault && (
                    <Badge tone={display.rarityTone} className="text-[10px]">
                      {display.rarityLabel}皮肤
                    </Badge>
                  )}
                  {(!display.skin || compareDefault) && (
                    <Badge tone="neutral" className="text-[10px]">
                      默认原皮
                    </Badge>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                aria-label="关闭立绘预览"
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-fill)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="p-4">
              <div className="flex h-[228px] w-full items-center justify-center rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] p-3">
                {activeBodyUrl ? (
                  <img
                    src={activeBodyUrl}
                    alt={activeLabel}
                    onError={() => setBodyFailed(true)}
                    className="max-h-full max-w-full object-contain drop-shadow-md"
                  />
                ) : (
                  <span className="text-sm text-[var(--ink-muted)]">
                    暂无该武将立绘资源
                  </span>
                )}
              </div>

              {metaSummary && (
                <p className="mt-2.5 text-center text-[11px] text-[var(--ink-secondary)]">
                  {metaSummary}
                </p>
              )}

              {display.skin && display.defaultBodyUrl && (
                <div className="mt-3 flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setBodyFailed(false);
                      setCompareDefault(false);
                    }}
                    className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-medium transition-colors ${
                      !compareDefault
                        ? "bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]"
                        : "border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:bg-[var(--surface-fill)]"
                    }`}
                  >
                    当前皮肤
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBodyFailed(false);
                      setCompareDefault(true);
                    }}
                    className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-medium transition-colors ${
                      compareDefault
                        ? "bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]"
                        : "border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--ink-secondary)] hover:bg-[var(--surface-fill)]"
                    }`}
                  >
                    对比原皮
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
