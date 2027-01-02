import {
  GameContactsSchema,
  type GameContactsRequest,
  CampRecordsSchema,
  type CampRecordsRequest,
  SaltGroupsSchema,
  PeachLiveSchema,
  type PeachLive,
} from "@xyzw/contracts";
import {
  checkWarScope,
  parseCampAttacks,
  parseCampDraws,
  parseCampRanking,
  parseContacts,
  parseContactProfile,
  parseCurrentClub,
  parseSaltPhase,
  parseSaltGroup,
  parseWarScores,
  parsePeachField,
  parsePeach,
} from "@xyzw/protocol";
import { iso } from "../../core/time.js";
import { conflict, missing } from "../../core/errors.js";
import { GameFailure, type Send } from "../../core/gameCommand.js";
import { readProfileRoleId } from "../wechat/direct.js";
import { safeAvatarUrl } from "../../core/avatar.js";
import { z } from "zod";
import { battlefield } from "./reports.js";
import { shanghaiDay } from "../../core/gameCalendar.js";
import { guessAlliance } from "./war/warRules.js";

export async function gameContacts(
  roleId: string,
  request: GameContactsRequest,
  send: Send,
) {
  const { source, targetId } = request;
  const profileData = await send("role_getroleinfo");
  const selfId = GameContactsSchema.shape.selfId.parse(readProfileRoleId(profileData));
  const serverId = z.union([z.int().positive(), GameContactsSchema.shape.selfId]).transform(String);
  const server = z.object({ role: z.object({
    serverViewId: serverId.nullish().catch(undefined),
    serverId: serverId.nullish().catch(undefined),
  }) }).safeParse(profileData).data?.role;
  const data =
    source === "friends"
      ? await send("friend_list")
      : await send("friend_getfollowinfo", {
          friendId: z.int().positive().parse(Number(selfId)),
        });
  const items = parseContacts(data, source).map((item) => ({
    ...item,
    avatarUrl: safeAvatarUrl(item.avatarUrl),
  }));
  let profile = null;
  if (targetId !== undefined) {
    if (
      String(targetId) === selfId ||
      !items.some((item) => item.playerId === String(targetId))
    )
      throw missing();
    const rawProfile = parseContactProfile(
      await send("rank_getroleinfo", {
        roleId: targetId,
        includeBottleTeam: false,
        isSearch: false,
        bottleType: 0,
        includeHero: true,
        includeHeroDetail: true,
      }),
      targetId,
    );
    profile = { ...rawProfile, avatarUrl: safeAvatarUrl(rawProfile.avatarUrl) };
  }
  return GameContactsSchema.parse({
    roleId,
    checkedAt: iso(),
    source,
    selfId,
    selfServerId: server?.serverViewId ?? server?.serverId ?? undefined,
    items,
    profile,
  });
}

export async function campRecords(
  roleId: string,
  request: CampRecordsRequest,
  send: Send,
) {
  const { kind } = request;
  const finish = (rows: object) =>
    CampRecordsSchema.parse({ roleId, checkedAt: iso(), kind, ...rows });
  const rejected = (error: unknown) =>
    error instanceof GameFailure && error.rejected;
  switch (kind) {
    case "attack":
      try {
        return finish({
          items: parseCampAttacks(await send("club_getattackrecord")),
        });
      } catch (error) {
        if (rejected(error)) return finish({ items: [] });
        throw error;
      }
    case "draw":
      try {
        const data = await send("club_getdrawrecord", {
          replace: false,
          page: request.page,
        });
        return finish({ page: request.page, ...parseCampDraws(data) });
      } catch (error) {
        if (rejected(error))
          return finish({ page: request.page, last: true, items: [] });
        throw error;
      }
    case "group":
    case "player":
      try {
        return finish(
          parseCampRanking(
            await send(
              kind === "group" ? "club_getgrouprank" : "club_getrolerank",
            ),
            kind,
          ),
        );
      } catch (error) {
        if (rejected(error))
          return finish(
            kind === "player" ? { myRank: null, items: [] } : { items: [] },
          );
        throw error;
      }
  }
}

export async function saltGroups(roleId: string, date: string, send: Send) {
  const today = shanghaiDay();
  const own = parseCurrentClub(await send("legion_getinfo"));
  const currentClubId = own?.clubId ?? null;
  const field = date === today ? await send("legion_getbattlefield") : null;
  if (field) checkWarScope(field, date);
  const phase = field ? parseSaltPhase(field) : null;
  const history =
    date !== today || (phase?.endsAt != null && phase.endsAt <= Date.now());
  const source = history ? "history" : "live";
  function guard() {
    if (
      shanghaiDay() !== today ||
      (!history && phase?.endsAt != null && phase.endsAt <= Date.now())
    )
      throw conflict();
  }
  function finish(items: object[]) {
    guard();
    return SaltGroupsSchema.parse({
      roleId,
      date,
      source,
      checkedAt: iso(),
      currentClubId,
      status: items.length
        ? "available"
        : history
          ? "no_records"
          : "not_grouped",
      items,
    });
  }
  if (!history && (!phase?.phase || !phase.battlefieldId)) return finish([]);
  guard();
  const data = history
    ? await send("legion_getwarrank", { date: date.replaceAll("-", "/") })
    : await send("legion_getopponent", {
        battlefieldId: phase!.battlefieldId,
        phase: phase!.phase,
      });
  checkWarScope(data, date, history ? undefined : phase!.battlefieldId!);
  const rows = parseSaltGroup(data, source);
  if (!rows.length) return finish([]);
  // A live opponent list often excludes the querying club. Never insert today's
  // affiliation into a historical group.
  if (!history && own && !rows.some((r) => r.clubId === own.clubId))
    rows.push(own);
  guard();
  const fieldId = history
    ? await battlefield(send, date)
    : phase!.battlefieldId;
  let scores = new Map<string, number>();
  if (fieldId) {
    guard();
    checkWarScope(data, date, fieldId);
    const result = await send(
      history ? "warguess_getlegionwarresult" : "legion_getlegionwarscore",
      { battlefieldId: fieldId },
    );
    checkWarScope(result, date, fieldId);
    scores = parseWarScores(result);
  }
  return finish(
    rows.map(({ announcement, ...row }) => ({
      ...row,
      battleScore: scores.get(row.clubId) ?? null,
      alliance: guessAlliance(announcement),
    })),
  );
}

export function peachWindow(now = Date.now()) {
  const local = new Date(now + 8 * 3600000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return (
    local.getUTCDay() === 0 && minutes >= 18 * 60 && minutes <= 20 * 60 + 30
  );
}

export async function peachLive(
  roleId: string,
  send: Send,
): Promise<PeachLive> {
  const date = shanghaiDay();
  function guard() {
    if (!peachWindow() || shanghaiDay() !== date) throw conflict();
  }
  const read: Send = async (command, payload) => {
    guard();
    const data = await send(command, payload);
    guard();
    checkWarScope(data, date);
    return data;
  };
  const task = await read("legion_getpayloadtask");
  const field = await read("legion_getpayloadbf");
  const rawFirst =
    task && typeof task === "object" && !Array.isArray(task)
      ? (task as Record<string, unknown>).firstLegionId
      : undefined;
  const hasPositiveTaskClub =
    (typeof rawFirst === "number" && Number.isInteger(rawFirst) && rawFirst > 0) ||
    (typeof rawFirst === "bigint" && rawFirst > 0n) ||
    (typeof rawFirst === "string" && /^[1-9]\d{0,31}$/.test(rawFirst));
  const fallbackClubId = hasPositiveTaskClub
    ? null
    : (parseCurrentClub(await read("legion_getinfo"))?.clubId ?? null);
  const pair = parsePeachField(task, field, fallbackClubId);
  const waiting = () =>
    PeachLiveSchema.parse({
      roleId,
      date,
      checkedAt: iso(),
      status: "not_matched",
    });
  if (!pair) return waiting();
  const data = await read("legion_getpayloadkillrecord", {
    date: date.slice(2).replaceAll("-", ""),
  });
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const rawMap = (data as Record<string, unknown>).recordsMap;
    if (
      rawMap == null ||
      (typeof rawMap === "object" &&
        !Array.isArray(rawMap) &&
        Object.keys(rawMap).length === 0)
    ) {
      return waiting();
    }
  }
  const { own, opponent } = parsePeach(data, pair);
  if (!own.memberCount || !opponent) return waiting();
  own.name = pair.ownName;
  return PeachLiveSchema.parse({
    roleId,
    date,
    checkedAt: iso(),
    status: "available",
    own,
    opponent,
  });
}
