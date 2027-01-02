import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import * as c from "@xyzw/contracts";
import {
  campTargets,
  parseMatch,
  parseDuel,
  parseSalt,
  parseSaltPair,
  parseWarScores,
  parseClubAnnouncement,
  parseCurrentClub,
  parseBattlefield,
  parseBattlefieldId,
  checkWarScope,
  hasPeachRecordForDay,
  parsePeachPair,
  parsePeach,
  parseClubRoster,
} from "@xyzw/protocol";
import type { Db } from "../../db/client.js";
import { reports } from "../../db/schema/game.js";
import { GameFailure } from "../../scheduler/gameFailure.js";
import {
  guessAlliance,
  pillEstimate,
  saltKillDeathRatio,
  saltPills,
} from "./warRules.js";
import { iso } from "../../plugins/auth.js";
import { safeAvatarUrl } from "../../core/avatar.js";
import { ApiError, conflict } from "../../plugins/errorHandler.js";
import type { Send } from "./actions.js";
import type { EnterBattlefield } from "@xyzw/shared";

function stableId(parts: unknown[]) {
  const raw = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return [
    raw.slice(0, 8),
    raw.slice(8, 12),
    "4" + raw.slice(13, 16),
    "8" + raw.slice(17, 20),
    raw.slice(20, 32),
  ].join("-");
}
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
const PEACH_NO_DATA_MESSAGE =
  "游戏服务拒绝请求（出了点小问题，请尝试重启游戏解决）";
function isPeachNoDataError(error: unknown) {
  return (
    error instanceof GameFailure &&
    error.rejected &&
    error.message === PEACH_NO_DATA_MESSAGE
  );
}
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const object = z.record(z.string(), z.unknown());
const entries = z
  .union([
    z.array(object),
    z.record(z.string(), object).transform(Object.values),
  ])
  .pipe(z.array(object).max(1000));
const matchFields = c.MatchReportSchema.omit({
  duel: true,
  id: true,
  roleId: true,
  mode: true,
});
type Target = ReturnType<typeof campTargets>[number];

function matches(
  roleId: string,
  mode: c.Report["mode"],
  data: unknown,
  target?: Target,
) {
  const body = object.parse(data);
  const rawList =
    body.list ??
    body.records ??
    body.battleRecords ??
    body.recordList ??
    (body.battleData || body.result ? [body] : undefined);
  if (
    mode === "camp" &&
    (rawList === undefined || rawList === null) &&
    (Object.keys(body).length === 0 || body.records === null)
  )
    return [];
  const list = entries.parse(rawList);
  return list.map((entry) => {
    const parsed = entry.foughtAt
      ? { source: null, fields: matchFields.parse(entry) }
      : parseMatch(entry, iso(), target);
    const fields = matchFields.parse(parsed.fields);
    const id = stableId([
      roleId,
      mode,
      parsed.source === null
        ? fields
        : [target?.targetId, parsed.source, fields.foughtAt],
    ]);
    return c.MatchReportSchema.parse({ id, roleId, mode, ...fields });
  });
}
function store(db: Db, rows: c.Report[]) {
  const ids = new Set<string>();
  db.transaction(() => {
    for (const report of rows) {
      const { id, roleId } = report;
      const foughtAt =
        "date" in report
          ? iso(Date.parse(report.date + "T00:00:00+08:00"))
          : report.foughtAt;
      db.insert(reports)
        .values({ id, roleId, foughtAt, report, mode: report.mode })
        .onConflictDoUpdate({
          target: reports.id,
          set: { foughtAt, report, mode: report.mode },
        })
        .run();
      ids.add(id);
    }
  });
  return { count: ids.size, reportId: ids.values().next().value };
}
export function storeDuel(
  db: Db,
  roleId: string,
  selfId: string,
  targetId: number,
  data: unknown,
) {
  const report = saveDuelReport(db, roleId, selfId, targetId, data);
  return { count: 1, reportId: report.id };
}
export function saveDuelReport(db: Db, roleId: string, selfId: string, targetId: number, data: unknown) {
  const parsed = parseDuel(data, selfId, targetId, iso());
  const {
    selfAvatarUrl: rawSelfAvatar,
    opponentAvatarUrl: rawOpponentAvatar,
    ...duelBase
  } = parsed.duel;
  const selfAvatarUrl = safeAvatarUrl(rawSelfAvatar);
  const opponentAvatarUrl = safeAvatarUrl(rawOpponentAvatar);
  const report = c.MatchReportSchema.parse({
    ...parsed,
    duel: {
      ...duelBase,
      ...(selfAvatarUrl ? { selfAvatarUrl } : {}),
      ...(opponentAvatarUrl ? { opponentAvatarUrl } : {}),
    },
    id: randomUUID(),
    roleId,
    mode: "duel",
  });
  store(db, [report]);
  return report;
}
export function storeMatches(
  db: Db,
  roleId: string,
  mode: c.Report["mode"],
  data: unknown,
) {
  return store(db, matches(roleId, mode, data));
}
export async function battlefield(send: Send, date: string) {
  const data = await send("legion_getbattlefieldid", {
    date: date.replaceAll("-", "/"),
  });
  checkWarScope(data, date);
  return parseBattlefieldId(data);
}
export async function saltMap(send: Send, enter: EnterBattlefield) {
  const { info } = z
    .object({
      info: z
        .object({
          sid: z
            .union([
              z.int().positive(),
              z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
            ])
            .transform(String),
          battlefieldId: z.string().min(1).max(128),
        })
        .nullish(),
    })
    .parse(await send("legion_getbattlefield"));
  if (!info) return { saltMap: null };
  // Align with Monster battlefield snapshot order: resolve current club info on
  // the main channel before switching to the battlefield channel.
  await send("legion_getinfo").catch(() => null);
  await enter(info);
  const snapshot = await send("war_getbattlefieldinfo", {
    battlefieldId: info.battlefieldId,
  });
  const { buildings, clubs } = parseBattlefield(snapshot);
  return {
    saltMap: c.SaltMapSchema.parse({
      buildings,
      clubs: clubs.map(({ announcement, ...club }) => ({
        ...club,
        alliance: guessAlliance(announcement),
      })),
    }),
  };
}
export async function liveSalt(send: Send) {
  const date = shanghaiDay();
  const battlefieldId = await battlefield(send, date);
  if (!battlefieldId)
    throw new ApiError(409, "CONFLICT", "今日盐场暂无可查询的场次");
  if (date !== shanghaiDay()) throw conflict();
  const data = await send("legion_getlegionwarscore", { battlefieldId });
  if (date !== shanghaiDay()) throw conflict();
  checkWarScope(data, date, battlefieldId);
  const { list } = z
    .object({
      list: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(100),
            score: z.int().nonnegative(),
            id: z
              .union([z.int().positive(), z.bigint().positive(), z.string()])
              .transform(String)
              .pipe(z.string().regex(/^[1-9]\d{0,31}$/))
              .optional()
              .catch(undefined),
            level: z.int().nonnegative().optional(),
            serverId: z
              .union([z.int().nonnegative(), z.string().regex(/^\d{1,32}$/)])
              .transform(String)
              .optional(),
          }),
        )
        .max(500),
    })
    .parse(data);
  return {
    standings: list
      .sort((a, b) => b.score - a.score)
      .map(({ id, ...row }) => ({ ...row, clubId: id })),
  };
}
async function clubInfo(send: Send, legionId: string) {
  try {
    return parseClubAnnouncement(
      await send("legion_getinfobyid", { legionId }),
      legionId,
    );
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return null;
  }
}
export async function liveAlliances(
  send: Send,
  roleId: string,
  { clubIds }: c.SaltAlliancesRequest,
) {
  const date = shanghaiDay();
  const { standings } = await liveSalt(send);
  const selected = clubIds.map((clubId) => {
    const rows = standings.filter((r) => r.clubId === clubId);
    if (rows.length !== 1 || !rows[0]) throw conflict();
    return { clubId, name: rows[0].name };
  });
  const items: c.SaltAlliances["items"] = [];
  for (const club of selected) {
    if (shanghaiDay() !== date) throw conflict();
    const info = await clubInfo(send, club.clubId);
    const announcement = info?.announcement ?? null;
    items.push({
      ...club,
      announcement,
      alliance: guessAlliance(announcement),
    });
  }
  if (shanghaiDay() !== date) throw conflict();
  return { roleId, date, checkedAt: iso(), items };
}
async function saltOpponent(
  send: Send,
  date: string,
  own: ReturnType<typeof parseSalt>,
  ownResponse: unknown,
) {
  if (own.members.some((member) => !member.id))
    return { pair: null, battlefieldId: null, status: "unverified" as const };
  try {
    const battlefieldId = await battlefield(send, date);
    if (!battlefieldId)
      return { pair: null, battlefieldId, status: "no_record" as const };
    checkWarScope(ownResponse, date, battlefieldId);
    const details = await send("legionwar_getkillrecord", {
      bfId: battlefieldId,
    });
    checkWarScope(details, date, battlefieldId);
    const pair = parseSaltPair(details, own);
    if (!pair) return { pair, battlefieldId, status: "unverified" as const };
    return {
      pair,
      battlefieldId,
      status: pair.opponent ? ("available" as const) : ("no_record" as const),
    };
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 409) throw error;
    return { pair: null, battlefieldId: null, status: "read_failed" as const };
  }
}
async function historicalSaltScores(
  send: Send,
  date: string,
  battlefieldId: string,
) {
  try {
    const reply = await send("warguess_getlegionwarresult", { battlefieldId });
    checkWarScope(reply, date, battlefieldId);
    return parseWarScores(reply);
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 409) throw error;
    return null;
  }
}
type War = z.infer<typeof c.WarReportSchema>;
export function withSaltKillDeathRatios(
  report: c.Report,
  includeMembers = true,
): c.Report {
  if (
    !("kind" in report) ||
    report.kind !== "standings" ||
    report.mode !== "club_war"
  )
    return report;
  const explicit = report.counterSource === "explicit";
  function summarize(side: War["own"]) {
    let ratio: number | null = null;
    if (
      explicit &&
      side.members.length > 0 &&
      side.members.length === side.memberCount
    ) {
      const deaths = side.members.reduce<number | undefined>(
        (total, member) => total === undefined || member.deaths === undefined
          ? undefined
          : total + member.deaths,
        0,
      );
      const kills = side.members.reduce((total, member) => total + member.kills, 0);
      if (kills === side.kills && deaths === side.deaths)
        ratio = saltKillDeathRatio(kills, deaths);
    }
    return {
      ...side,
      killDeathRatio: ratio,
      members: includeMembers
        ? side.members.map((member) => ({
            ...member,
            killDeathRatio: explicit
              ? saltKillDeathRatio(member.kills, member.deaths)
              : null,
          }))
        : side.members,
    };
  }
  return {
    ...report,
    own: summarize(report.own),
    opponent: report.opponent ? summarize(report.opponent) : null,
  };
}

async function enrichClub(
  send: Send,
  side: War["own"],
  date: string,
  salt: boolean,
  includeAnnouncements: boolean,
) {
  if (salt) {
    for (const member of side.members) {
      member.pills = saltPills(date, member.deaths);
      member.pillEstimateYuan = pillEstimate(member.pills);
    }
    if (side.members.length && side.members.every((m) => m.pills !== undefined)) {
      const total = side.members.reduce((sum, m) => sum + m.pills!, 0);
      if (Number.isSafeInteger(total)) {
        side.pills = total;
        side.pillEstimateYuan = pillEstimate(total);
      }
    }
  }
  side.announcement = null;
  if (includeAnnouncements && side.id) {
    const info = await clubInfo(send, side.id);
    side.name = side.name ?? info?.name ?? null;
    side.announcement = info?.announcement ?? null;
  }
  side.alliance = guessAlliance(side.announcement);
}
export async function syncWar(
  db: Db,
  roleId: string,
  send: Send,
  mode: "club_war" | "peach",
  date = recentDay(mode === "club_war" ? 6 : 0),
  includeAnnouncements = false,
) {
  const id = stableId([roleId, mode, date]);
  let sides: Pick<War, "own" | "opponent" | "opponentStatus" | "outcome">;
  let legionInfoRaw: unknown;
  if (mode === "club_war") {
    const historical = date < shanghaiDay();
    const data = object.parse(
      await send("legionwar_getdetails", { date: date.replaceAll("-", "/") }),
    );
    checkWarScope(data, date);
    if (!Object.hasOwn(data, "roleDetailsList"))
      return storeMatches(db, roleId, mode, data);
    const own = parseSalt(data);
    if (!own.memberCount) return { count: 0 };
    const { pair, status, battlefieldId } = await saltOpponent(
      send,
      date,
      own,
      data,
    );
    const ownExtra = new Map(
      (pair?.ownMembers ?? []).map((member) => [member.id, member]),
    );
    const mergedOwnMembers = own.members.map((member) => {
      const extra = member.id ? ownExtra.get(member.id) : undefined;
      if (!extra) return member;
      return {
        ...member,
        deaths: member.deaths ?? extra.deaths,
        revives: extra.revives,
        streak: extra.streak ?? member.streak,
      };
    });
    const ownRevives = mergedOwnMembers.every((m) => typeof m.revives === "number")
      ? mergedOwnMembers.reduce((sum, m) => sum + (m.revives ?? 0), 0)
      : undefined;
    sides = {
      own: {
        ...own,
        id: pair?.ownId ?? null,
        members: mergedOwnMembers,
        ...(ownRevives !== undefined ? { revives: ownRevives } : {}),
      },
      opponent: pair?.opponent ?? null,
      opponentStatus: status,
    };
    if (historical && pair && battlefieldId) {
      const scores = await historicalSaltScores(send, date, battlefieldId);
      for (const team of [sides.own, sides.opponent]) {
        const score = team?.id ? scores?.get(team.id) : undefined;
        if (team && score !== undefined) team.battleScore = score;
      }
    }
  } else {
    const day = date.slice(2).replaceAll("-", "");
    let task: unknown;
    let record: unknown;
    try {
      task = await send("legion_getpayloadtask");
      record = await send("legion_getpayloadrecord");
    } catch (error) {
      if (isPeachNoDataError(error)) return { count: 0 };
      throw error;
    }
    let pair = parsePeachPair(task, record, day);
    if (!pair && hasPeachRecordForDay(record, day)) {
      legionInfoRaw = await send("legion_getinfo");
      const currentClubId = parseCurrentClub(legionInfoRaw)?.clubId ?? null;
      pair = parsePeachPair(task, record, day, currentClubId);
    }
    if (!pair) return { count: 0 };
    let kills: unknown;
    try {
      kills = await send("legion_getpayloadkillrecord", { date: day });
    } catch (error) {
      if (isPeachNoDataError(error)) return { count: 0 };
      throw error;
    }
    checkWarScope(kills, date);
    if (!isPlainObject(kills)) throw new Error("Invalid peach kill record");
    const rawMap = kills.recordsMap;
    if (
      rawMap == null ||
      (isPlainObject(rawMap) && Object.keys(rawMap).length === 0)
    ) {
      return { count: 0 };
    }
    if (isPlainObject(rawMap) && !Object.hasOwn(rawMap, pair.own)) {
      if (legionInfoRaw === undefined) {
        legionInfoRaw = await send("legion_getinfo").catch(() => undefined);
      }
      const currentClubId =
        legionInfoRaw !== undefined
          ? (parseCurrentClub(legionInfoRaw)?.clubId ?? null)
          : null;
      if (
        currentClubId &&
        currentClubId !== pair.enemy.id &&
        Object.hasOwn(rawMap, currentClubId)
      ) {
        pair = { ...pair, own: currentClubId };
      } else if (Object.hasOwn(rawMap, pair.enemy.id)) {
        return { count: 0 };
      }
    }
    sides = parsePeach(kills, pair);
    if (!sides.own.memberCount) return { count: 0 };
  }
  if (!sides.own.name || sides.own.members.some((m) => !m.avatarUrl)) {
    try {
      const roster = parseClubRoster(
        legionInfoRaw !== undefined
          ? legionInfoRaw
          : await send("legion_getinfo"),
      );
      if (!sides.own.id || sides.own.id === roster.clubId) {
        const avatarMap = new Map(
          roster.items.map((item) => [item.playerId, safeAvatarUrl(item.avatarUrl)]),
        );
        sides = {
          ...sides,
          own: {
            ...sides.own,
            id: sides.own.id ?? roster.clubId,
            name: sides.own.name ?? roster.clubName,
            members: sides.own.members.map((m) => ({
              ...m,
              avatarUrl:
                safeAvatarUrl(m.avatarUrl) ??
                (m.id ? avatarMap.get(m.id) ?? null : null),
            })),
          },
        };
      }
    } catch {
      // Best-effort club name & avatar backfill; never fail report sync.
    }
  }
  if (sides.opponent) {
    sides = {
      ...sides,
      opponent: {
        ...sides.opponent,
        members: sides.opponent.members.map((m) => ({
          ...m,
          avatarUrl: safeAvatarUrl(m.avatarUrl),
        })),
      },
    };
  }
  for (const side of [sides.own, sides.opponent])
    if (side)
      await enrichClub(
        send,
        side,
        date,
        mode === "club_war",
        includeAnnouncements,
      );
  const prev = db
    .select({ report: reports.report })
    .from(reports)
    .where(eq(reports.id, id))
    .get()?.report;
  const updatedAt = iso(
    Math.max(
      Date.now(),
      prev && "updatedAt" in prev ? Date.parse(prev.updatedAt) + 1 : 0,
    ),
  );
  return store(db, [
    c.WarReportSchema.parse({
      id,
      roleId,
      mode,
      date,
      kind: "standings",
      updatedAt,
      counterSource: "explicit",
      ...sides,
    }),
  ]);
}
export async function syncCamp(
  db: Db,
  roleId: string,
  send: Send,
  info?: unknown,
) {
  let campInfo = info;
  if (campInfo === undefined) {
    try {
      campInfo = await send("club_getinfo");
    } catch (error) {
      if (error instanceof GameFailure && error.rejected) return { count: 0 };
      throw error;
    }
  }
  const targets = campTargets(campInfo);
  const rows: c.Report[] = [];
  for (const target of targets) {
    const { targetId, targetIsMirror } = target;
    let response: unknown;
    try {
      response = await send("club_getdefenserecord", {
        targetId,
        targetIsMirror,
      });
    } catch (error) {
      if (error instanceof GameFailure && error.rejected) continue;
      throw error;
    }
    rows.push(...matches(roleId, "camp", response, target));
    if (rows.length > 5000) throw new Error("Too many camp records");
  }
  return store(db, rows);
}
