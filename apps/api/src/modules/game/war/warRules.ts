import type { AllianceHint, AllianceName, WarDate } from "@xyzw/contracts";
import { saltSchedule } from "./saltSchedule.js";

// Longest match per alliance. Never resolve conflicting alliances by keyword order.
const aliases: Record<AllianceName, string[]> = {
  龙盟: ["龙盟", "龍盟", "龙", "龍"],
  曦盟: ["曦联盟", "曦聯盟", "曦盟", "曦"],
  大联盟: ["大联盟", "大聯盟", "大联", "大聯"],
  正义联盟: ["正义联盟", "正義聯盟", "正义", "正義"],
  战盟: ["战盟", "戰盟"],
  梦盟: ["梦盟", "夢盟"],
  金砖联盟: [
    "金砖联盟",
    "金磚聯盟",
    "金钻联盟",
    "金鑽聯盟",
    "金砖",
    "金磚",
    "金钻",
    "金鑽",
  ],
};
export function guessAlliance(announcement?: string | null): AllianceHint {
  const text = announcement?.normalize("NFKC").trim() ?? "";
  const hits = (Object.keys(aliases) as AllianceName[]).flatMap((name) => {
    const keyword = aliases[name].find((word) => text.includes(word));
    return keyword ? [{ name, keyword }] : [];
  });
  return {
    status:
      hits.length === 0
        ? "unknown"
        : hits.length === 1
          ? "inferred"
          : "ambiguous",
    hits,
  };
}
export function saltPills(date: string, deaths?: number) {
  const rule = saltSchedule.get(date);
  return rule && deaths !== undefined
    ? Math.max(0, deaths - 1 - rule.freeRevives)
    : undefined;
}
export function pillEstimate(pills?: number | null) {
  if (pills == null) return;
  const yuan = pills * 30;
  return Number.isSafeInteger(yuan) ? yuan : undefined;
}
export function saltKillDeathRatio(
  kills: number | null | undefined,
  deaths: number | null | undefined,
) {
  return kills != null && deaths != null && deaths > 0 ? kills / deaths : null;
}
export function warCalendar(
  mode: "club_war" | "peach",
  month: string,
  asOf: string,
  synced: Iterable<string>,
) {
  const dates = new Set(synced);
  let scheduleVersion: string | null = null;
  if (mode === "club_war") {
    for (const day of saltSchedule.keys())
      if (day.startsWith(month + "-")) {
        dates.add(day);
        scheduleVersion = "0d6eb0483b";
      }
  } else {
    scheduleVersion = "peach-first-three-sundays";
    const firstSunday =
      1 + ((7 - new Date(month + "-01T00:00:00Z").getUTCDay()) % 7);
    for (let n = 0; n < 3; n++)
      dates.add(`${month}-${String(firstSunday + n * 7).padStart(2, "0")}`);
  }
  const calendar = Array.from(dates)
    .sort()
    .map((date): WarDate => {
      const rule = mode === "club_war" ? saltSchedule.get(date) : undefined;
      const peach =
        mode === "peach" &&
        new Date(date).getUTCDay() === 0 &&
        Number(date.slice(-2)) <= 21;
      return {
        date,
        source: rule
          ? "salt_reference"
          : peach
            ? "peach_reference"
            : "synced_only",
        status: date > asOf ? "upcoming" : "missing",
        season: rule?.season ?? null,
        type: rule?.type ?? null,
        freeRevives: rule?.freeRevives ?? null,
        reportId: null,
        updatedAt: null,
        outcome: null,
        ownClubId: null,
        opponentClubId: null,
        ownClubName: null,
        opponentClubName: null,
        ownRevives: null,
        opponentRevives: null,
        ownKills: null,
        opponentKills: null,
        ownPills: null,
        opponentPills: null,
        ownAlliance: null,
        opponentAlliance: null,
      };
    });
  return { calendar, scheduleVersion };
}
