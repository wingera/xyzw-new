import { z } from "zod";
import { iso } from "./time.js";

export const shanghaiDay = (now = Date.now()) =>
  iso(now + 8 * 3600000).slice(0, 10);
export function shanghaiWeekday(date: string) {
  return new Date(Date.parse(date + "T00:00:00Z")).getUTCDay();
}
export function recentDay(weekday: 0 | 6, now = Date.now()) {
  const today = Date.parse(shanghaiDay(now));
  return iso(
    today - ((new Date(today).getUTCDay() + 7 - weekday) % 7) * 86400000,
  ).slice(0, 10);
}

export const gameDate = () => shanghaiDay().replaceAll("-", "/");

export const slashDate = z
  .string()
  .refine(
    (x) =>
      /^20\d\d\/\d\d\/\d\d$/.test(x) &&
      z.iso.date().safeParse(x.replaceAll("/", "-")).success,
  );
export const midnight = (date: string) =>
  Date.parse(slashDate.parse(date).replaceAll("/", "-") + "T00:00:00+08:00");

const dayMs = 86400000;
export const dayNumber = (ms: number) =>
  shanghaiDay(ms).slice(2).replaceAll("-", "");
export const weekStart = (ms: number) =>
  midnight(shanghaiDay(ms).replaceAll("-", "/")) -
  ((new Date(ms + 28800000).getUTCDay() + 6) % 7) * dayMs;
