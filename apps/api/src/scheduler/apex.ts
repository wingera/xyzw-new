import { randomInt } from "node:crypto";
import { z } from "zod";
import { ne } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { dailyActions } from "../db/schema/game.js";
import { gameDate } from "../core/gameCalendar.js";
import type { Send } from "../core/gameCommand.js";
import type { Settings } from "./shops.js";

const uint = z.int().nonnegative(),
  teamId = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9_:-]+$/);
const team = z.object({
  teamId,
  cheerCnt: uint,
  isOut: z.boolean().optional(),
  isWin: z.boolean().optional(),
});
const state = z.object({
  apexRoleInfo: z.object({
    resetTime: z.object({
      day: z.union([uint, z.string()]).transform(String),
      season: z.coerce.number().int().positive(),
    }),
    guessMap: z.record(z.string(), z.array(teamId).max(64)).optional(),
    voteMap: z
      .record(z.string(), z.record(z.string(), z.object({ cnt: uint })))
      .optional(),
    group: z.record(z.string(), uint).optional(),
    voteItemCnt: uint.optional(),
  }),
});
const matches = z.object({
  apexGuessList: z.array(z.tuple([team, team])).max(64),
});
const board = z.object({
  apexVoteList: z.array(team).max(200),
  last: z.boolean(),
});

// Season 1 knockout schedule in ApexScheduleConf, through March 16, 2027.
export function knockout(now = Date.now()) {
  const local = now + 28800000;
  const elapsed = local - Date.UTC(2026, 6, 20);
  const day = Math.floor(elapsed / 86400000);
  if (day < 0 || day >= 12 * 21) return;
  const round = 1 + Math.floor(day / 21),
    offset = day % 21;
  const first = 20 + 26 * (round - 1);
  const second = Math.floor((local % 86400000) / 1000);
  if (offset === 8) {
    if (second < 72000)
      return {
        round,
        first,
        scheduleId: first + 6,
        vote: second < 68400,
        limit: 1,
      };
    return;
  }
  if (offset !== 0 && offset !== 1 && offset !== 7) return;
  const index = offset === 7 ? 4 : offset * 2;
  if (second < 68400)
    return {
      round,
      first,
      scheduleId: first + index,
      vote: second < 64800,
      limit: 32 >> index,
    };
  if (second >= 71100 && second < 77400 && index !== 4)
    return {
      round,
      first,
      scheduleId: first + index + 1,
      vote: second < 73800,
      limit: 16 >> index,
    };
}

export async function runApex(
  db: Db,
  roleId: string,
  send: Send,
  settings: Settings,
  log?: (message: string) => void,
) {
  const slot = knockout(),
    day = gameDate(),
    initial = settings();
  if (
    !initial["event.apexEnable"] ||
    !(initial["event.apexAutoBet"] || initial["event.apexAutoCheer"])
  )
    return;
  if (!slot) {
    log?.("当前不在逐鹿竞猜或助威时段，已跳过");
    return;
  }
  const { round, scheduleId, first } = slot;
  const read = async () => {
    const info = state.parse(await send("apex_getroleinfo")).apexRoleInfo;
    if (
      info.resetTime.day !== day.replaceAll("/", "").slice(2) ||
      info.resetTime.season !== 1
    )
      throw new Error("Apex date mismatch");
    return info;
  };
  const reserve = (key: "event.apexAutoBet" | "event.apexAutoCheer") => {
    const v = settings(),
      current = knockout(),
      bet = key === "event.apexAutoBet";
    if (
      !initial[key] ||
      !v[key] ||
      !v["event.apexEnable"] ||
      day !== gameDate() ||
      current?.scheduleId !== scheduleId ||
      (!bet && !current.vote)
    )
      return false;
    return (
      db
        .insert(dailyActions)
        .values({ roleId, key: key + "." + (bet ? scheduleId : round), day })
        .onConflictDoUpdate({
          target: [dailyActions.roleId, dailyActions.key],
          set: { day },
          setWhere: ne(dailyActions.day, day),
        })
        .run().changes === 1
    );
  };
  let info = await read();
  const existing = new Set(info.guessMap?.[scheduleId]);
  if (
    initial["event.apexAutoBet"] &&
    info.guessMap &&
    existing.size < slot.limit
  ) {
    const pairs = matches.parse(
      await send("apex_getguesslist", { scheduleId, idx: 0 }),
    ).apexGuessList;
    const pair = pairs.find(
      ([a, b]) =>
        a.teamId !== b.teamId &&
        [a, b].every((t) => !t.isWin && !t.isOut && !existing.has(t.teamId)),
    );
    if (pair && reserve("event.apexAutoBet")) {
      const [a, b] = pair;
      const pick =
        a.cheerCnt === b.cheerCnt
          ? randomInt(2)
            ? a
            : b
          : a.cheerCnt > b.cheerCnt
            ? a
            : b;
      await send("apex_guess", { teamId: pick.teamId });
      info = await read();
      if (!info.guessMap?.[scheduleId]?.includes(pick.teamId))
        throw new Error("Apex guess not confirmed");
    }
  }
  if (
    !slot.vote ||
    !initial["event.apexAutoCheer"] ||
    !info.voteItemCnt ||
    !info.voteMap ||
    !info.group
  )
    return;
  if (Object.values(info.voteMap[round] ?? {}).some((t) => t.cnt > 0)) return;
  const groupId = info.group[first] || 1;
  const candidates: z.infer<typeof team>[] = [];
  for (let page = 0; page < 10; page++) {
    const { apexVoteList, last } = board.parse(
      await send("apex_getvotelist", {
        groupId,
        round,
        idx: candidates.length,
      }),
    );
    if (!apexVoteList.length || candidates.length + apexVoteList.length > 200)
      return;
    candidates.push(...apexVoteList);
    if (!last) continue;
    if (new Set(candidates.map((t) => t.teamId)).size !== candidates.length)
      return;
    const best = candidates
      .filter((t) => t.isOut === false)
      .sort((a, b) => b.cheerCnt - a.cheerCnt)[0];
    if (!best || !reserve("event.apexAutoCheer")) return;
    await send("apex_vote", { round, teamId: best.teamId, voteCnt: 1 });
    const after = await read();
    if (
      after.voteItemCnt !== info.voteItemCnt - 1 ||
      after.voteMap?.[round]?.[best.teamId]?.cnt !== 1
    )
      throw new Error("Apex vote not confirmed");
    return;
  }
}
