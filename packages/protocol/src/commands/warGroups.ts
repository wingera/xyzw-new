import { z } from "zod";
import {
  boundedRows,
  gameId,
  gameCount,
  gameMap,
  gamePower,
  gameText,
  gameTime,
  sameValue,
  readField,
} from "./queryFields.js";

const fieldId = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\p{Cc}]+$/u);
const phase = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\p{Cc}]+$/u);
const club = z.object({
  id: gameId.nullish(),
  legionId: gameId.nullish(),
  name: gameText,
  legionName: gameText,
  rank: gameCount.nullish(),
  serverId: gameId.nullish(),
  power: gamePower.nullish(),
  sRScore: gameCount.nullish(),
  announcement: z.string().max(2000).nullish(),
});

function parseClub(row: z.infer<typeof club>) {
  return {
    clubId: gameId.parse(sameValue(row.id, row.legionId)),
    name: row.name ?? row.legionName,
    serverId: row.serverId ?? null,
    rank: row.rank || null,
    power: row.power ?? null,
    seasonScore: row.sRScore ?? null,
    announcement: row.announcement ?? null,
  };
}
export function parseCurrentClub(data: unknown) {
  const body = gameMap.parse(data);
  if (body.info === null) return null;
  const current = club.parse(body.info ?? body);
  if (!current.id && !current.legionId) return null;
  return parseClub(current);
}

export function parseBattlefieldId(data: unknown) {
  const id = readField(data, ["battleFieldId", "battlefieldId"]);
  return id == null || id === "" ? null : fieldId.parse(id);
}

export function parseSaltPhase(data: unknown) {
  const phaseValue = readField(data, ["phase"]);
  const end = readField(data, ["endTime"]);
  return {
    battlefieldId: parseBattlefieldId(data),
    phase:
      phaseValue == null || phaseValue === "" ? null : phase.parse(phaseValue),
    endsAt:
      end == null || end === 0 || end === "0" ? null : gameTime.parse(end),
  };
}

// Some replies echo the queried date or battlefield. Reject a conflicting
// echo instead of joining another match by club name.
export function checkWarScope(
  data: unknown,
  date: string,
  battlefieldId?: string,
) {
  const echo = readField(data, ["date"]);
  if (echo != null && echo !== "") {
    const value = z
      .union([z.string(), z.int().nonnegative().transform(String)])
      .parse(echo);
    if (
      ![
        date,
        date.replaceAll("-", "/"),
        date.slice(2).replaceAll("-", ""),
        date.replaceAll("-", ""),
      ].includes(value)
    )
      throw new Error("Unexpected match date");
  }
  if (battlefieldId) {
    const id = parseBattlefieldId(data);
    if (id && id !== battlefieldId) throw new Error("Unexpected battlefield");
  }
}
export function parseSaltGroup(data: unknown, source: "live" | "history") {
  if (
    source === "history" &&
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    Object.keys(data).length === 0
  ) {
    return [];
  }
  const field = source === "live" ? "opponentList" : "legionRankList";
  const items = boundedRows(club, 500)
    .parse(readField(data, [field]))
    .map(parseClub);
  if (new Set(items.map((v) => v.clubId)).size !== items.length)
    throw new Error("Duplicate club");
  return items;
}
const score = z.object({ id: gameId, score: gameCount });
export function parseWarScores(data: unknown) {
  const rows = boundedRows(score, 500).parse(readField(data, ["list"]));
  const scores = new Map(rows.map((r) => [r.id, r.score]));
  if (scores.size !== rows.length) throw new Error("Ambiguous club score");
  return scores;
}

export function parsePeachField(
  task: unknown,
  data: unknown,
  fallbackOwnClubId?: string | null,
) {
  const teams = boundedRows(club, 2)
    .parse(readField(data, ["legions"]))
    .map(parseClub);
  if (!teams.length) return null;
  const parsedOwn = gameId.safeParse(readField(task, ["firstLegionId"]));
  const own = parsedOwn.success
    ? parsedOwn.data
    : fallbackOwnClubId
      ? gameId.parse(fallbackOwnClubId)
      : gameId.parse(readField(task, ["firstLegionId"]));
  const home = teams.find((t) => t.clubId === own);
  if (!home) throw new Error("No home club in peach field");
  if (teams.length < 2) return null;
  const other = teams.find((t) => t.clubId !== own);
  if (!other) throw new Error("Duplicate peach club");
  return {
    own,
    ownName: home.name,
    enemy: { id: other.clubId, name: other.name ?? undefined },
    outcome: undefined,
  };
}
