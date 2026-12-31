import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  getMostRecentShanghaiWeekday,
  isIsoDateWeekday,
} from "@/features/game/reportCanvasExport";

const WEEKDAY_HEADERS = ["日", "一", "二", "三", "四", "五", "六"] as const;
const WEEKDAY_LABELS: Record<0 | 6, string> = { 0: "周日", 6: "周六" };

export interface WeekdayDatePickerProps {
  id?: string;
  value: string;
  onChange: (nextDate: string) => void;
  weekday: 0 | 6;
  maxDate: string;
  ariaLabel: string;
  variant?: "surface" | "hero";
  disabled?: boolean;
  className?: string;
}

function parseYearMonth(isoDate: string): { year: number; month: number } {
  const parts = isoDate.split("-").map(Number);
  return {
    year: parts[0] && Number.isFinite(parts[0]) ? parts[0] : 2026,
    month: parts[1] && Number.isFinite(parts[1]) ? parts[1] : 1,
  };
}

function formatIso(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function shiftYearMonth(
  year: number,
  month: number,
  delta: number
): { year: number; month: number } {
  const dt = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1 };
}

export function buildWeekdayCalendarCells(
  year: number,
  month: number,
  weekday: 0 | 6,
  maxDate: string
): Array<{
  date: string | null;
  day: number | null;
  enabled: boolean;
}> {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: Array<{ date: string | null; day: number | null; enabled: boolean }> = [];
  for (let i = 0; i < firstDow; i += 1) {
    cells.push({ date: null, day: null, enabled: false });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const iso = formatIso(year, month, day);
    const dow = (firstDow + day - 1) % 7;
    cells.push({
      date: iso,
      day,
      enabled: dow === weekday && iso <= maxDate,
    });
  }
  return cells;
}

export function WeekdayDatePicker({
  id,
  value,
  onChange,
  weekday,
  maxDate,
  ariaLabel,
  variant = "surface",
  disabled = false,
  className,
}: WeekdayDatePickerProps) {
  const popoverId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const latestValid = useMemo(
    () => getMostRecentShanghaiWeekday(weekday, maxDate),
    [weekday, maxDate]
  );
  const displayDate =
    value && isIsoDateWeekday(value, weekday) && value <= maxDate
      ? value
      : latestValid;
  const [view, setView] = useState(() => parseYearMonth(displayDate));
  const [fallbackOpen, setFallbackOpen] = useState(false);

  const supportsPopover =
    typeof HTMLElement !== "undefined" &&
    Object.hasOwn(HTMLElement.prototype, "popover");

  useEffect(() => {
    setView(parseYearMonth(displayDate));
  }, [displayDate]);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el || !supportsPopover) return;
    const onBeforeToggle = (event: Event) => {
      const toggle = event as ToggleEvent;
      if (toggle.newState !== "open") return;
      setView(parseYearMonth(displayDate));
      const supportsAnchor =
        typeof CSS !== "undefined" &&
        typeof CSS.supports === "function" &&
        CSS.supports("position-area: block-end");
      if (supportsAnchor) {
        el.style.removeProperty("top");
        el.style.removeProperty("left");
        return;
      }
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const panelWidth = 272;
      const panelHeight = 310;
      const spaceBelow = window.innerHeight - rect.bottom;
      const top =
        spaceBelow >= panelHeight || spaceBelow >= rect.top
          ? Math.min(rect.bottom + 6, window.innerHeight - panelHeight - 8)
          : Math.max(8, rect.top - panelHeight - 6);
      const left = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - panelWidth - 8)
      );
      el.style.inset = "auto";
      el.style.margin = "0";
      el.style.top = `${Math.round(top)}px`;
      el.style.left = `${Math.round(left)}px`;
    };
    el.addEventListener("beforetoggle", onBeforeToggle);
    return () => el.removeEventListener("beforetoggle", onBeforeToggle);
  }, [displayDate, supportsPopover]);

  const closePopover = () => {
    if (supportsPopover) {
      try {
        popoverRef.current?.hidePopover();
      } catch {
        // Ignore if already closed.
      }
    } else {
      setFallbackOpen(false);
    }
  };

  const handleSelect = (iso: string) => {
    onChange(iso);
    closePopover();
  };

  const maxYm = parseYearMonth(latestValid);
  const canGoNext =
    view.year < maxYm.year ||
    (view.year === maxYm.year && view.month < maxYm.month);
  const cells = useMemo(
    () => buildWeekdayCalendarCells(view.year, view.month, weekday, maxDate),
    [view.year, view.month, weekday, maxDate]
  );
  const weekdayLabel = WEEKDAY_LABELS[weekday];

  const triggerClass =
    variant === "hero"
      ? "inline-flex h-[34px] items-center justify-between gap-2 rounded-[9px] border border-white/35 bg-white/12 px-2.5 font-mono text-[12px] text-white transition-[background-color,border-color,transform] duration-150 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white active:scale-[0.98] disabled:opacity-45 cursor-pointer"
      : "inline-flex h-8 items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-fill)] px-2.5 font-mono text-xs text-[var(--ink-primary)] transition-[background-color,border-color,transform] duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--surface-fill-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)] active:scale-[0.98] disabled:opacity-45 cursor-pointer";

  const calendarBody = (
    <div
      className="w-[272px] rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 text-[var(--ink-primary)] shadow-[0_18px_48px_rgba(0,0,0,0.22)]"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          closePopover();
        }
      }}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-label="上一月"
          onClick={() => setView((v) => shiftYearMonth(v.year, v.month, -1))}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-fill)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="font-mono text-[13px] font-semibold tabular-nums text-[var(--ink-primary)]">
          {view.year}年{String(view.month).padStart(2, "0")}月
        </span>
        <button
          type="button"
          aria-label="下一月"
          disabled={!canGoNext}
          onClick={() => setView((v) => shiftYearMonth(v.year, v.month, 1))}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-[8px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-fill)] hover:text-[var(--ink-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)] disabled:cursor-not-allowed disabled:opacity-30"
        >
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="mb-1 grid grid-cols-7 text-center text-[11px] font-medium">
        {WEEKDAY_HEADERS.map((label, idx) => (
          <div
            key={label}
            className={cn(
              "py-1",
              idx === weekday
                ? "font-semibold text-[var(--accent-primary)]"
                : "text-[var(--ink-muted)]"
            )}
          >
            {label}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-0.5 text-center font-mono text-[12px] tabular-nums">
        {cells.map((cell, idx) => {
          if (!cell.date || cell.day === null) {
            return <span key={`empty-${idx}`} className="h-8" />;
          }
          const selected = cell.date === displayDate;
          return (
            <button
              key={cell.date}
              type="button"
              disabled={!cell.enabled}
              aria-label={`${cell.date} ${WEEKDAY_HEADERS[idx % 7]}`}
              aria-pressed={selected}
              onClick={() => cell.enabled && handleSelect(cell.date!)}
              className={cn(
                "flex h-8 w-full items-center justify-center rounded-[8px] transition-[background-color,color,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-primary)]",
                selected
                  ? "bg-[var(--accent-primary)] font-semibold text-white cursor-pointer"
                  : cell.enabled
                    ? "bg-[var(--accent-primary-soft)]/55 font-medium text-[var(--ink-primary)] hover:bg-[var(--accent-primary)]/20 active:scale-95 cursor-pointer"
                    : "text-[var(--ink-muted)] opacity-30 cursor-not-allowed"
              )}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 text-[11px]">
        <span className="text-[var(--ink-muted)]">仅限{weekdayLabel}可选</span>
        <button
          type="button"
          onClick={() => handleSelect(latestValid)}
          className="cursor-pointer rounded-full bg-[var(--surface-fill)] px-2.5 py-0.5 font-medium text-[var(--accent-primary)] transition-colors hover:bg-[var(--surface-fill-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]"
        >
          最近{weekdayLabel} ({latestValid.slice(5)})
        </button>
      </div>
    </div>
  );

  return (
    <div className="relative inline-block">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        popoverTarget={supportsPopover ? popoverId : undefined}
        onClick={
          supportsPopover
            ? undefined
            : () => {
                setView(parseYearMonth(displayDate));
                setFallbackOpen((prev) => !prev);
              }
        }
        className={cn(triggerClass, className)}
      >
        <span className="inline-flex items-center gap-1.5">
          <Calendar className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
          <span className="tabular-nums">{displayDate}</span>
          <span className="text-[10px] opacity-75">{weekdayLabel}</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" aria-hidden="true" />
      </button>

      {supportsPopover ? (
        <div
          ref={popoverRef}
          id={popoverId}
          popover="auto"
          className="xyzw-weekday-popover bg-transparent p-0 border-0 overflow-visible"
        >
          {calendarBody}
        </div>
      ) : (
        fallbackOpen && (
          <div className="absolute left-0 top-full z-50 mt-1.5">
            {calendarBody}
          </div>
        )
      )}
    </div>
  );
}
