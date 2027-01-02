import {
  MonthlyReportsSchema,
  WarReportSchema,
  type MonthlyReports,
  type MonthlyReportsQuery,
  type Report,
  type AllianceName,
} from "@xyzw/contracts";
import { shanghaiDay } from "../../../core/gameCalendar.js";
import {
  guessAlliance,
  pillEstimate,
  saltKillDeathRatio,
  saltPills,
  warCalendar,
} from "./warRules.js";
import { warCsv } from "./warCsv.js";

type War = Extract<Report, { kind: "standings" }>;
type Club = MonthlyReports["clubTotals"][number];
type Member = MonthlyReports["memberRankings"][number];
type Alliance = MonthlyReports["alliances"][number];
const metrics = ["kills", "deaths", "buildings", "revives", "pills"] as const;
type Counts = Pick<Club, (typeof metrics)[number] | "matches" | "battleScore"> & {
  incompleteRatio: boolean;
};
function add(a: number | null, b: number | null) {
  if (a === null || b === null) return null;
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : null;
}
function accumulate<T extends Counts>(
  map: Map<string, T>,
  key: string,
  entry: T,
) {
  const current = map.get(key);
  if (!current) {
    map.set(key, entry);
    return;
  }
  current.matches++;
  current.incompleteRatio ||= entry.incompleteRatio;
  for (const key of metrics) current[key] = add(current[key], entry[key]);
  if (entry.battleScore !== undefined)
    current.battleScore = add(current.battleScore ?? null, entry.battleScore);
}
function byKills(a: Counts, b: Counts) {
  return (b.kills ?? -1) - (a.kills ?? -1);
}
function byIdentity(a: Club & Counts, b: Club & Counts) {
  return byKills(a, b) || (a.id ?? "").localeCompare(b.id ?? "");
}
function memberCounts(report: War, member: War["own"]["members"][number]) {
  // Older decoders materialized absent counters as zeros. Never backfill those values.
  const read = (n?: number) =>
    n === undefined || (!report.counterSource && n === 0) ? null : n;
  const deaths = read(member.deaths);
  return {
    kills: read(member.kills),
    deaths,
    buildings: read(member.buildings),
    revives: read(member.revives),
    streak: read(member.streak),
    pills:
      report.mode === "club_war" && deaths !== null
        ? (saltPills(report.date, deaths) ?? null)
        : null,
  };
}
function latestWars(query: MonthlyReportsQuery, rows: Report[]) {
  const latest = new Map<string, War>();
  for (const raw of rows) {
    if (
      !("kind" in raw) ||
      raw.kind !== "standings" ||
      raw.roleId !== query.roleId ||
      raw.mode !== query.mode ||
      raw.date.slice(0, 7) !== query.month
    )
      continue;
    const war = WarReportSchema.parse(raw);
    const prior = latest.get(war.date);
    if (
      !prior ||
      Date.parse(war.updatedAt) > Date.parse(prior.updatedAt) ||
      (war.updatedAt === prior.updatedAt && war.id > prior.id)
    )
      latest.set(war.date, war);
  }
  return latest;
}
export function monthlyReports(
  query: MonthlyReportsQuery,
  rows: Report[],
  asOf = shanghaiDay(),
): MonthlyReports {
  const { roleId, mode, month } = query;
  const latest = latestWars(query, rows);
  const { calendar, scheduleVersion } = warCalendar(
    mode,
    month,
    asOf,
    latest.keys(),
  );
  const clubs = new Map<string, Club & Counts>(),
    members = new Map<string, Member & Counts>();
  const alliances = new Map<string, Alliance & Counts>(),
    clubIds = new Map<AllianceName, Set<string>>();
  const legacyDates: string[] = [];
  for (const day of calendar) {
    const report = latest.get(day.date);
    if (!report) continue;
    day.status = "synced";
    day.reportId = report.id;
    day.updatedAt = report.updatedAt;
    day.outcome = report.outcome ?? null;
    if (!report.counterSource) legacyDates.push(day.date);
    for (const side of ["own", "opponent"] as const) {
      const club = report[side];
      if (!club) continue;
      const clubKey = club.id ?? `${report.id}:${side}`;
      const complete =
        club.members.length > 0 && club.memberCount === club.members.length;
      const total: Counts = {
        matches: 1,
        kills: 0,
        deaths: 0,
        buildings: 0,
        revives: 0,
        pills: 0,
        incompleteRatio: report.counterSource !== "explicit",
      };
      club.members.forEach((m, i) => {
        const key = m.id ?? `${report.id}:${side}:${i}`;
        const entry = {
          id: m.id,
          name: m.name,
          clubId: club.id,
          matches: 1,
          incompleteRatio: report.counterSource !== "explicit",
          ...memberCounts(report, m),
        };
        const previous = members.get(key);
        if (previous) {
          if (previous.clubId !== club.id) previous.clubId = null;
          previous.name = m.name ?? previous.name;
          previous.streak =
            previous.streak === null || entry.streak === null
              ? null
              : Math.max(previous.streak, entry.streak);
        }
        accumulate(members, key, entry);
        for (const k of metrics) total[k] = add(total[k], entry[k]);
      });
      if (!complete) for (const k of metrics) total[k] = null;
      if (mode === "club_war") {
        total.incompleteRatio ||=
          total.kills !== club.kills || total.deaths !== club.deaths;
        total.battleScore = club.battleScore ?? null;
        day[`${side}BattleScore`] = total.battleScore;
      }
      const prior = clubs.get(clubKey);
      if (prior) prior.name = club.name ?? prior.name;
      accumulate(clubs, clubKey, { ...total, id: club.id, name: club.name });
      const hint = club.alliance ?? guessAlliance(club.announcement);
      day[`${side}ClubId`] = club.id;
      day[`${side}ClubName`] = club.name;
      day[`${side}Revives`] = total.revives;
      day[`${side}Kills`] = total.kills;
      day[`${side}Pills`] = total.pills;
      day[`${side}Alliance`] = hint;
      const name = hint.status === "inferred" ? hint.hits[0]?.name : undefined;
      if (name && club.id) {
        const ids = clubIds.get(name) ?? new Set<string>();
        ids.add(club.id);
        clubIds.set(name, ids);
        accumulate(alliances, name, {
          ...total,
          name,
          source: "announcement",
          clubCount: ids.size,
        });
        alliances.get(name)!.clubCount = ids.size;
      }
    }
  }
  function present<T extends Counts>(entry: T) {
    const { incompleteRatio, ...row } = entry;
    const estimate = pillEstimate(row.pills);
    return {
      ...row,
      ...(estimate !== undefined && { pillEstimateYuan: estimate }),
      ...(mode === "club_war" && {
        killDeathRatio: incompleteRatio
          ? null
          : saltKillDeathRatio(row.kills, row.deaths),
      }),
    };
  }
  const result: MonthlyReports = {
    roleId,
    mode,
    month,
    source: "synced",
    asOf,
    scheduleVersion,
    calendar,
    matchCount: latest.size,
    legacyDates,
    missingDates: calendar
      .filter((d) => d.status === "missing")
      .map((d) => d.date),
    clubTotals: [...clubs.values()].sort(byIdentity).map(present),
    memberRankings: [...members.values()].sort(byIdentity).map(present),
    alliances: [...alliances.values()].sort(
      (a, b) => byKills(a, b) || a.name.localeCompare(b.name, "zh-CN"),
    ).map(present),
    csv: null,
  };
  if (query.includeCsv === "true" && result.matchCount)
    result.csv = warCsv(result);
  return MonthlyReportsSchema.parse(result);
}
