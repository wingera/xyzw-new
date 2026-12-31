import { z } from "zod";
import {
  storeDuel,
  storeMatches,
  syncWar,
  syncCamp,
  liveSalt,
} from "./reports.js";
import {
  challengeTower,
  consumption,
  dream,
  hangup,
  jar,
  points,
  greatRoute,
} from "./helpers.js";
import { setTimeout as delay } from "node:timers/promises";
import * as c from "@xyzw/contracts";
import {
  parseClubRoster,
  parseContacts,
  activeHeroes,
  extractHeroSkinId,
  parseHeroCultivation,
  parseOperationActor,
  operationHero,
  parseOpponent,
  parseOpponentProfile,
  parsePushStage,
  type CommandName,
} from "@xyzw/protocol";
import type { Db } from "../../db/client.js";
import { iso } from "../../plugins/auth.js";
import { monthlyPeriod, monthlyStatus, readFishingProgress } from "./monthly.js";
import { freeFishingRemaining, checkFishingBalance } from "./fishing.js";
import { readBatchBalances } from "./resources.js";
import { ApiError, conflict } from "../../plugins/errorHandler.js";
import { readProfileRoleId } from "../wechat/direct.js";
import { safeAvatarUrl } from "../roles/avatar.js";
import {
  ARENA_HELPER_PACE_MS,
  arenaLevelAllowed,
  arenaSession,
  checkArenaBalance,
  defaultPaceWait,
  freeArenaRemaining,
  readBattleVersion,
  RESOURCE_CONSUME_PACE_MS,
  type PaceWait,
} from "./battles.js";
import { pushLineupSession, PushStopped } from "./pushLineups.js";
import { recruitWeek } from "./recruitWeek.js";

export type Send = (
  command: CommandName,
  payload?: Record<string, unknown>,
) => Promise<unknown>;
const object = z.record(z.string(), z.unknown());
const number = z.int().nonnegative();
export async function apexProgress(send: Send) {
  const response = z
    .object({
      apexRoleInfo: z.object({
        guessMap: z
          .record(
            z.string().regex(/^\d+$/),
            z.array(z.union([z.string().max(128), number])).max(1024),
          )
          .default({}),
      }),
    })
    .parse(await send("apex_getroleinfo"));
  const rounds = Object.entries(response.apexRoleInfo.guessMap).map(
    ([key, ids]) => ({
      scheduleId: number.parse(Number(key)),
      picks: new Set(ids.map(String)).size,
    }),
  );
  return c.ActionResponseSchema.shape.apex.unwrap().parse({ rounds });
}
const list = z.union([
  z.array(object),
  z.record(z.string(), object).transform((v) => Object.values(v)),
]);
export const gameDate = () =>
  iso(Date.now() + 28800000).slice(0, 10).replaceAll("-", "/");
export async function push(
  send: Send,
  log: (message: string, category: c.PushLogCategory) => void,
  signal: AbortSignal,
  recordLevel: (level: number) => void,
  readLineups: () => c.PushLineupRecord,
  torch?: (level: number, checkLineups: () => void) => Promise<boolean>,
) {
  const session = pushLineupSession(send, readLineups, (message) =>
    log(message, "lineup"),
  );
  const start = () => readBattleVersion(send);
  const readLevel = async () =>
    parsePushStage(await send("role_getroleinfo")).level;
  const calcTime = async () => {
    const data = object.parse(await send("fight_calcleveltime"));
    return {
      data,
      seconds: z
        .int()
        .min(1)
        .max(600)
        .parse(data.battleTime ?? data.time),
      level: number.parse(data.currLevel ?? data.levelId),
    };
  };
  let battleVersion = await start();
  let expectedLevel: number | undefined;
  for (let i = 0; i < 100; i++) {
    session.checkVersion();
    let calc = await calcTime();
    const { level } = calc;
    if (expectedLevel !== undefined && level !== expectedLevel)
      throw new PushStopped("关卡进度未确认，已停止推图");
    recordLevel(level);
    const plan = session.enabled ? await session.prepare(calc.data) : undefined;
    if (plan?.changed) {
      battleVersion = await start();
      calc = await calcTime();
      plan.verifyStage(calc.data);
    }
    if (i === 0 && torch) {
      const check = () => {
        signal.throwIfAborted();
        session.checkVersion();
      };
      check();
      await plan?.verify();
      if (await torch(level, check)) {
        check();
        battleVersion = await start();
        calc = await calcTime();
        if (calc.level !== level)
          throw new PushStopped("使用火把后关卡已变化，已停止推图");
        plan?.verifyStage(calc.data);
      }
    }
    log(`挑战第 ${level} 关，等待 ${calc.seconds} 秒`, "progress");
    await delay(calc.seconds * 1000, undefined, { signal });
    session.checkVersion();
    if (plan) await plan.verify();
    else if ((await readLevel()) !== level)
      throw new PushStopped("等待期间关卡变化，已停止推图");
    session.checkVersion();
    signal.throwIfAborted();
    const fight = object.parse(await send("fight_level", { battleVersion }));
    const won = z.boolean().parse(fight.success ?? fight.isWin);
    const next = await readLevel();
    if (next !== (won ? level + 1 : level))
      throw new PushStopped("挑战后关卡进度未确认，已停止推图");
    if (won) {
      log(`通过第 ${level} 关`, "result");
      recordLevel(next);
      expectedLevel = next;
    }
    const restored = await plan?.restore();
    if (!won) return `第 ${level} 关挑战未通过`;
    if (restored && i < 99) {
      session.checkVersion();
      battleVersion = await start();
    }
  }
}
export function resourceGroupSize(remaining: number, recruit: boolean) {
  return recruit && remaining < 10 ? 1 : Math.min(remaining, 10);
}

export function consumeResourceGroup(
  send: Send,
  input: Extract<c.ResourceAction, { actionId: "chest" | "fish" | "recruit" }>,
  n: number,
) {
  if (input.actionId === "chest")
    return send("item_openbox", { itemId: input.itemId, number: n });
  if (input.actionId === "fish")
    return send("artifact_lottery", {
      type: input.type,
      newFree: true,
      lotteryNumber: n,
    });
  return send("hero_recruit", {
    recruitType: 1,
    recruitNumber: n,
    byClub: false,
  });
}

export async function runScheduledResource(
  send: Send,
  input: Exclude<c.ResourceAction, { actionId: "monthly.fill" }>,
  wait: PaceWait = defaultPaceWait,
) {
  const date = gameDate();
  const { key } = c.resourceBatchPlan(input, null)[0]!;
  const normal = key === "normal-fishing-rod";
  const arena = input.actionId === "arena";
  const check = () => {
    if (gameDate() !== date || (arena && !monthlyPeriod().arenaOpen))
      throw conflict();
  };
  async function read() {
    const data = await send("role_getroleinfo");
    return {
      balance: readBatchBalances(data, [key])[0]!.value,
      free: normal
        ? freeFishingRemaining(data)
        : arena
          ? freeArenaRemaining(data)
          : null,
      arenaLevelOk: arenaLevelAllowed(data),
    };
  }
  check();
  let before = await read();
  if (arena && !before.arenaLevelOk) throw conflict();
  let progress =
    normal && before.free ? await readFishingProgress(send) : undefined;
  const prepare = arenaSession(send, check);
  for (let left = input.count; left > 0; ) {
    const wasFree = (before.free ?? 0) > 0;
    const n = arena || wasFree
      ? 1
      : resourceGroupSize(left, input.actionId === "recruit");
    check();
    if (!wasFree && before.balance < n) throw conflict();
    if (input.actionId === "arena") {
      const fight = await prepare(input.avoid);
      if (!fight) return { count: input.count - left, arenaStopped: "no_eligible_target" as const };
      await fight();
    } else {
      const result = await consumeResourceGroup(send, input, n);
      z.object({ success: z.literal(true).optional() }).parse(result);
    }
    if (gameDate() !== date) throw conflict();
    const after = await read();
    const invalid = normal
      ? checkFishingBalance(
          { rods: before.balance, free: before.free },
          { rods: after.balance, free: after.free },
          n,
        )
      : arena
        ? checkArenaBalance(
            { tickets: before.balance, free: before.free },
            { tickets: after.balance, free: after.free },
            n,
          )
        : before.balance - after.balance !== n;
    if (invalid) throw new Error("Resource change not confirmed");
    if (progress !== undefined) {
      const observed = await readFishingProgress(send);
      if (observed !== progress + n || after.free === null)
        throw new Error("Fishing progress changed");
      progress = observed;
    }
    if (gameDate() !== date) throw conflict();
    left -= n;
    before = after;
    if (left > 0) {
      const paceMs = arena
        ? ARENA_HELPER_PACE_MS
        : wasFree
          ? 0
          : RESOURCE_CONSUME_PACE_MS;
      if (paceMs > 0) await wait(paceMs);
    }
  }
  return { count: input.count };
}

export async function action(
  db: Db,
  roleId: string,
  input: Exclude<c.RoleAction, c.ResourceAction>,
  send: Send,
) {
  const actionId = input.actionId;
  switch (input.actionId) {
    case "salt.live":
      return liveSalt(send);
    case "rank.greatRoute":
      return greatRoute(send);
    case "recruit.week":
      return recruitWeek(send);
    case "recruit.claim":
      return recruitWeek(send, input);
    case "hangup.status":
    case "hangup.extend":
    case "hangup.claim":
      return hangup(send, input.actionId);
    case "jar.status":
    case "jar.reset":
      return jar(send, input.actionId === "jar.reset");
    case "chest.points":
    case "chest.claim":
      return points(send, input.actionId === "chest.claim");
    case "consumption":
      return consumption(send);
    case "tower.challenge":
    case "boss.challenge":
      return challengeTower(send, input.actionId === "boss.challenge");
    case "dream.challenge":
      return dream(send, input.heroId);
    case "monthly":
      return monthlyStatus(send);
    case "level":
    case "tower": {
      const body = object.parse(
        await send(
          actionId === "level" ? "role_getroleinfo" : "evotower_getinfo",
        ),
      );
      const v = object.parse(
        actionId === "tower"
          ? (body.evoTower ?? body.role ?? body)
          : (body.role ?? body.evoTower ?? body),
      );
      if (actionId === "tower" && v.towerId !== undefined) {
        const towerId = number.parse(v.towerId);
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Asia/Shanghai",
          year: "2-digit",
          month: "2-digit",
          day: "2-digit",
        })
          .format(new Date())
          .replaceAll("-", "");
        const taskMap = object.safeParse(v.taskMap).data;
        const claimMap = object.safeParse(v.taskClaimMap).data;
        const todayProgress = object.safeParse(taskMap?.[today]).data;
        const todayClaim = object.safeParse(claimMap?.[today]).data;
        const targets: ReadonlyArray<[1 | 2 | 3, number]> = [
          [1, 3],
          [2, 6],
          [3, 10],
        ];
        const isFlagSet = (raw: unknown) => {
          if (raw === true || raw === "true") return true;
          const n = number.safeParse(raw).data;
          return typeof n === "number" && n > 0;
        };
        const dailyTasks = targets.map(([taskId, target]) => {
          const rawProg = todayProgress?.[String(taskId)];
          const rawClaim = todayClaim?.[String(taskId)];
          const progress = number.safeParse(rawProg).data ?? 0;
          const claimed = isFlagSet(rawClaim);
          return { taskId, progress, target, claimed };
        });
        const privObj = object.safeParse(v.legionPrivilege).data;
        const privilegeLevel = privObj
          ? Object.values(privObj).filter((val) => isFlagSet(val)).length
          : null;
        let mergeCost:
          | { total: number; claimed: number; nextTarget: number | null }
          | undefined;
        try {
          const mergeRaw = object.parse(
            await send("mergebox_getinfo", { actType: 1 }),
          );
          const mergeObj = object.safeParse(
            mergeRaw.mergeBox ?? mergeRaw.info ?? mergeRaw,
          ).data;
          const total = number.safeParse(mergeObj?.costTotalCnt).data;
          const claimed = number.safeParse(mergeObj?.costClaimCnt).data;
          if (total !== undefined && claimed !== undefined) {
            mergeCost = { total, claimed, nextTarget: null };
          }
        } catch {
          // Best-effort mergebox status; never fail tower query.
        }
        return {
          level: towerId,
          tower: {
            towerId,
            chapter: Math.floor(towerId / 10) + 1,
            floor: (towerId % 10) + 1,
            energy: number.safeParse(v.energy).data ?? null,
            dailyTasks,
            ...(mergeCost ? { mergeCost } : {}),
            privilegeLevel,
          },
        };
      }
      const levelNumber = z.union([
        number,
        z
          .string()
          .regex(/^\d{1,16}$/)
          .transform(Number)
          .pipe(number),
      ]);
      return {
        level: levelNumber.parse(
          v.currLevel ??
            v.levelId ??
            v.maxLevelId ??
            v.level ??
            v.floor ??
            body.currLevel ??
            body.levelId,
        ),
      };
    }
    case "duel": {
      const selfId = readProfileRoleId(await send("role_getroleinfo"));
      if (!selfId)
        throw new ApiError(502, "PROTOCOL_ERROR", "无法核实发起切磋的游戏角色");
      if (selfId === String(input.targetId))
        throw new ApiError(400, "VALIDATION_ERROR", "不能与当前游戏角色切磋");
      return storeDuel(
        db,
        roleId,
        selfId,
        input.targetId,
        await send("fight_startpvp", {
          targetId: input.targetId,
          battleVersion: await readBattleVersion(send),
        }),
      );
    }
    case "salt":
      return syncWar(
        db,
        roleId,
        send,
        "club_war",
        input.date,
        input.includeAnnouncements,
      );
    case "peach":
      return syncWar(
        db,
        roleId,
        send,
        "peach",
        input.date,
        input.includeAnnouncements,
      );
    case "camp":
      return syncCamp(db, roleId, send);
    case "arena.records":
      return storeMatches(
        db,
        roleId,
        "arena",
        await send("arena_getbattlerecord"),
      );
    case "apex":
      return { apex: await apexProgress(send) };
    case "club": {
      const roster = parseClubRoster(await send("legion_getinfo"));
      return {
        items: roster.items.map(({ playerId, name, power, serverId, avatarUrl }) => ({
          id: z.int().positive().parse(Number(playerId)),
          name: name ?? "ID " + playerId,
          power: power ?? undefined,
          server: serverId ?? undefined,
          avatarUrl: safeAvatarUrl(avatarUrl) ?? undefined,
        })),
      };
    }
    case "opponent": {
      const { targetId } = input;
      const summarizeSide = (
        rows: ReadonlyArray<z.infer<typeof c.OpponentHeroSchema>>,
      ) => {
        const withRed = rows.filter((h) => h.redQuench !== undefined);
        const withHoles = rows.filter((h) => h.quenchHoles !== undefined);
        const withHb = rows.filter((h) => h.holyBeastActive !== undefined);
        return {
          redQuench:
            withRed.length > 0
              ? withRed.reduce((sum, h) => sum + (h.redQuench ?? 0), 0)
              : null,
          quenchHoles:
            withHoles.length > 0
              ? withHoles.reduce((sum, h) => sum + (h.quenchHoles ?? 0), 0)
              : null,
          holyBeastCount:
            withHb.length > 0
              ? withHb.filter((h) => h.holyBeastActive === true).length
              : null,
        };
      };
      const profile = await send("role_getroleinfo");
      let selfHeroes: z.infer<typeof c.ActionResponseSchema>["selfHeroes"];
      let selfProfile: z.infer<typeof c.ActionResponseSchema>["selfProfile"];
      try {
        const actor = parseOperationActor(profile);
        const rawHeroes =
          actor.heroes &&
          typeof actor.heroes === "object" &&
          !Array.isArray(actor.heroes)
            ? (actor.heroes as Record<string, unknown>)
            : undefined;
        selfHeroes = Object.entries(activeHeroes(actor)).flatMap(
          ([slot, heroId]) => {
            if (!heroId) return [];
            const opHero = operationHero(actor, heroId);
            const rawHero = rawHeroes?.[String(heroId)];
            const cultivation = parseHeroCultivation(rawHero, {
              detailMode: rawHero !== undefined,
            });
            const skinId = extractHeroSkinId(rawHero, heroId);
            return [
              {
                slot: Number(slot) + 1,
                heroId,
                ...(opHero.level !== undefined ? { level: opHero.level } : {}),
                ...(skinId !== undefined ? { skinId } : {}),
                ...cultivation,
              },
            ];
          },
        );
        const selfSummary = summarizeSide(selfHeroes);
        if (
          selfSummary.redQuench !== null ||
          selfSummary.quenchHoles !== null ||
          selfSummary.holyBeastCount !== null
        ) {
          selfProfile = selfSummary;
        }
      } catch {
        // A partial profile cannot establish which heroes are currently deployed.
      }
      const parsedTeam = parseOpponent(
        await send("role_gettargetteam", { targetId }),
        targetId,
      );
      let heroes: Array<z.infer<typeof c.OpponentHeroSchema>> =
        parsedTeam.heroes;
      let verified = parsedTeam.verified;
      let opponentProfile: z.infer<
        typeof c.ActionResponseSchema
      >["opponentProfile"];
      try {
        const detail = parseOpponentProfile(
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
        verified = true;
        heroes = parsedTeam.heroes.map((hero) => {
          const extra = detail.heroesById.get(hero.heroId);
          if (!extra) return hero;
          return {
            ...hero,
            ...(hero.level === undefined && extra.level !== undefined
              ? { level: extra.level }
              : {}),
            ...(hero.power === undefined && extra.power !== undefined
              ? { power: extra.power }
              : {}),
            ...(hero.skinId === undefined && extra.skinId !== undefined
              ? { skinId: extra.skinId }
              : {}),
            ...(extra.star !== undefined ? { star: extra.star } : {}),
            ...(extra.redQuench !== undefined
              ? { redQuench: extra.redQuench }
              : {}),
            ...(extra.quenchHoles !== undefined
              ? { quenchHoles: extra.quenchHoles }
              : {}),
            ...(extra.holyBeastActive !== undefined
              ? { holyBeastActive: extra.holyBeastActive }
              : {}),
            ...(extra.holyBeastLevel !== undefined
              ? { holyBeastLevel: extra.holyBeastLevel }
              : {}),
            ...(extra.holyBeastStars !== undefined
              ? { holyBeastStars: extra.holyBeastStars }
              : {}),
          };
        });
        const oppSummary = summarizeSide(heroes);
        opponentProfile = {
          name: detail.name,
          server: detail.server,
          power: detail.power,
          avatarUrl: safeAvatarUrl(detail.avatarUrl),
          clubName: detail.clubName,
          redQuench: oppSummary.redQuench ?? detail.fallbackRedQuench,
          quenchHoles: oppSummary.quenchHoles,
          holyBeastCount: oppSummary.holyBeastCount,
        };
      } catch {
        const fallbackSummary = summarizeSide(heroes);
        if (
          fallbackSummary.redQuench !== null ||
          fallbackSummary.quenchHoles !== null ||
          fallbackSummary.holyBeastCount !== null
        ) {
          opponentProfile = fallbackSummary;
        }
      }
      return {
        heroes,
        selfHeroes,
        opponentTarget: { roleId, targetId, verified },
        ...(opponentProfile ? { opponentProfile } : {}),
        ...(selfProfile ? { selfProfile } : {}),
      };
    }
    case "friends": {
      const rows = parseContacts(await send("friend_list"), "friends");
      return {
        items: rows.map((r) => ({
          id: z.int().positive().parse(Number(r.playerId)),
          name: r.name ?? "ID " + r.playerId,
          power: r.power ?? undefined,
          server: r.displayServerId ?? r.serverId ?? undefined,
          avatarUrl: safeAvatarUrl(r.avatarUrl) ?? undefined,
        })),
      };
    }
    case "rank": {
      const res = object.parse(await send("rank_getserverrank"));
      const rows = list.parse(
        res.rankList ?? res.list ?? [res.role ?? res.info ?? res],
      );
      rows.sort(
        (a, b) =>
          (number.optional().parse(a.rank) ?? Infinity) -
          (number.optional().parse(b.rank) ?? Infinity),
      );
      return {
        items: rows.slice(0, 500).map((row) => ({
          id: number.parse(row.roleId ?? row.id),
          rank: number.optional().parse(row.rank),
          score: z.int().optional().parse(row.score),
          name: z
            .string()
            .max(100)
            .parse(row.name ?? row.roleName),
          power: z
            .union([number, z.string().max(40)])
            .transform(String)
            .optional()
            .parse(row.power),
          server: z
            .union([number, z.string().max(64)])
            .transform(String)
            .optional()
            .parse(row.server ?? row.serverId),
          avatarUrl:
            safeAvatarUrl(
              typeof row.headImg === "string"
                ? row.headImg
                : typeof row.avatarUrl === "string"
                  ? row.avatarUrl
                  : typeof row.headUrl === "string"
                    ? row.headUrl
                    : null,
            ) ?? undefined,
        })),
      };
    }
    default:
      throw new Error("Unsupported action");
  }
}
