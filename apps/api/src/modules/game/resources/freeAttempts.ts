import { shanghaiDay } from "../../../core/gameCalendar.js";

export function remainingFreeAttempts(
  counters: { lastAt: number; used: number } | null,
  limit: number,
  now: number,
) {
  if (!counters || (!counters.lastAt && counters.used)) return null;
  const { lastAt, used } = counters;
  if (lastAt > now + 300_000) return null;
  const today = shanghaiDay(now);
  const lastDay = shanghaiDay(lastAt);
  // A small clock skew is only safe within one server day.
  if (lastDay > today) return null;
  return lastAt > 0 && lastDay === today ? Math.max(0, limit - used) : limit;
}
