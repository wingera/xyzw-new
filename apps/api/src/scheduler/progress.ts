import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { parseArenaFreeCounters, parseFishingCounters } from "@xyzw/protocol";
import { gameDate, type Send } from "../modules/game/actions.js";
import { formation } from "../modules/game/formation.js";
import {
  ARENA_HELPER_PACE_MS,
  ARENA_MAX_FREE_PER_DAY,
  arenaLevelAllowed,
  arenaSession,
  defaultPaceWait,
  MONTHLY_FISH_PACE_MS,
  type PaceWait,
} from "../modules/game/battles.js";
import { remainingFreeAttempts } from "../modules/game/resources/freeAttempts.js";
import { monthlyPeriod } from "../modules/game/monthly.js";
import { returnedNormalRods } from "../modules/game/fishing.js";
import { readBatchBalances } from "../modules/game/resources.js";
import { dataVersion, midnight, type Definitions } from "./automation/definitions.js";
import { GameFailure } from "./gameFailure.js";
import type { Settings } from "./shops.js";

export const GOLD_TOUCH_PACE_MS = 1200;
export const GOLD_TOUCH_RETRY_DELAYS_MS = [2500, 4000, 5500] as const;

const uint = z.int().nonnegative();
const map = z.record(z.string(), uint);
const matchRoom = z.object({
  roomId: z
    .union([uint, z.string().regex(/^\d+$/).transform(Number)])
    .pipe(uint.positive()),
  startTime: uint.positive(),
});
const booking = z.object({
  role: z.object({
    dailyTask: z.object({ dailyTime: uint }),
    statistics: z.record(z.string(), z.int()),
  }),
});
function parseMatchRoom(room: unknown) {
  const active = z
    .union([
      matchRoom,
      z.object({ roomInfo: matchRoom }).transform((v) => v.roomInfo),
    ])
    .safeParse(room);
  if (active.success) return active.data;
  const record = z.record(z.string(), z.unknown()).safeParse(room);
  if (record.success) {
    const candidate =
      record.data.roomInfo !== undefined
        ? record.data.roomInfo
        : record.data;
    if (candidate === null) return null;
    const nested = z.record(z.string(), z.unknown()).safeParse(candidate);
    if (nested.success) {
      const { roomId, startTime } = nested.data;
      const isEmptyId =
        roomId === undefined ||
        roomId === null ||
        roomId === 0 ||
        roomId === "0";
      const isEmptyTime =
        startTime === undefined ||
        startTime === null ||
        startTime === 0 ||
        startTime === "0";
      if (isEmptyId && isEmptyTime) return null;
    }
  }
  throw active.error;
}
export async function runMatch(
  send: Send,
  settings: Settings,
  stamp: number,
  reserve: (
    key: "event.reserveMatchGold" | "event.reserveMatchGold.reward",
  ) => boolean,
  log?: (text: string, level?: "warn") => void,
) {
  const room = await send("pkroom_getfightroominfo");
  const parsed = parseMatchRoom(room);
  if (!parsed) {
    log?.("暂无开放中的官方赛事房间，已跳过预约");
    return;
  }
  const { roomId, startTime } = parsed;
  const read = async () => {
    const { role } = booking.parse(await send("role_getroleinfo"));
    if (role.dailyTask.dailyTime !== stamp)
      throw new Error("Match date changed");
    return role.statistics["pk:appoint:room:id"] ?? 0;
  };
  const booked = await read();
  if (booked === -roomId || !settings()["event.reserveMatchGold"]) return;
  if (Date.now() < startTime * 1000) {
    if (booked > 0 || !reserve("event.reserveMatchGold")) return;
    await send("pkroom_appoint");
    if ((await read()) !== roomId) throw new Error("Booking not confirmed");
  } else if (booked === roomId && reserve("event.reserveMatchGold.reward")) {
    await send("pkroom_appointreward");
    if ((await read()) !== -roomId)
      throw new Error("Match reward not confirmed");
  }
}
const clubProgress = z.object({
  evoTower: z.object({
    legionTaskMap: map,
    legionTaskClaimMap: z.record(z.string(), z.union([uint, z.boolean()])),
  }),
});
export async function towerClub(
  send: Send,
  settings: Settings,
  reserve: () => boolean,
  confirm?: () => void,
) {
  const read = async () =>
    clubProgress.parse(await send("evotower_getinfo")).evoTower;
  const day = gameDate();
  let info = await read(),
    started = false;
  for (const taskId of [4, 5, 6, 7, 8, 9]) {
    const v = settings();
    if (
      !v["dungeon.weirdTowerEnable"] ||
      !v["dungeon.weirdTowerClubReward"] ||
      gameDate() !== day
    )
      return "设置或日期已变化";
    if (
      info.legionTaskClaimMap[taskId] ||
      (info.legionTaskMap[taskId] ?? 0) <
        (taskId === 4 || taskId === 9 ? 5 : 10)
    )
      continue;
    if (!started && !reserve()) return "今日已尝试";
    started = true;
    await send("evotower_claimlegiontask", { taskId });
    info = await read();
    if (!info.legionTaskClaimMap[taskId])
      throw new Error("Club reward not confirmed");
    confirm?.();
  }
}
const progress = z.object({
  role: z.object({
    dailyTask: z.object({
      dailyTime: uint.positive(),
      complete: z.record(z.string(), z.int().min(-1)),
    }),
    hangUp: z.object({ lastTime: uint }).optional(),
  }),
});

export async function runProgress(
  send: Send,
  settings: Settings,
  key: "daily.claimHangup5" | "daily.goldTouch",
  stamp: number,
  reserve: () => boolean,
  wait: PaceWait = defaultPaceWait,
) {
  const hang = key === "daily.claimHangup5",
    condition = hang ? 5 : 6,
    goal = hang ? 5 : 3;
  const day = gameDate();
  const read = async () => {
    const { role } = progress.parse(await send("role_getroleinfo"));
    if (role.dailyTask.dailyTime !== stamp)
      throw new Error("Progress date changed");
    // The game server omits dailyTask.complete keys while today's count is 0.
    const n = role.dailyTask.complete[condition] ?? 0;
    return { count: n === -1 ? goal : n, last: role.hangUp?.lastTime };
  };
  let result = await read();
  let started = false;
  let completed = 0;
  while (result.count < goal) {
    if (hang) {
      if (!result.last || result.last * 1000 > Date.now()) return completed > 0;
      const pause = result.last * 1000 + 5000 - Date.now();
      if (pause > 0) await delay(pause);
    } else if (started) {
      await wait(GOLD_TOUCH_PACE_MS);
    }
    if (!settings()[key] || gameDate() !== day || (!started && !reserve()))
      return completed > 0;
    started = true;
    let next: Awaited<ReturnType<typeof read>> | undefined;
    if (hang) {
      await send("system_claimhangupreward");
      next = await read();
    } else {
      for (let attempt = 0; ; attempt++) {
        try {
          await send("system_buygold", { buyNum: 1 });
        } catch (error) {
          const tooFast =
            error instanceof GameFailure &&
            error.rejected &&
            error.message.includes("操作太快");
          if (!tooFast) throw error;
          const observed = await read();
          if (observed.count > result.count) {
            next = observed;
            break;
          }
          const backoff = GOLD_TOUCH_RETRY_DELAYS_MS[attempt];
          if (backoff === undefined) throw error;
          await wait(backoff);
          if (!settings()[key] || gameDate() !== day) return completed > 0;
          continue;
        }
        // A throttled verification read is not a refusal of the gold touch.
        next = await read();
        break;
      }
    }
    if (
      !next ||
      next.count !== result.count + 1 ||
      (hang && (!next.last || next.last <= result.last!))
    )
      throw new Error("Daily progress not confirmed");
    completed++;
    result = next;
  }
  return completed > 0;
}

const gachaRule = z.object({
  gachaFreeDay: z.array(z.int().min(1).max(7)).min(1).max(7)
    .refine((days) => new Set(days).size === days.length),
  gachaFreeNum: z.literal(1),
});
const gachaStats = z.object({ "gacha:free": uint.optional() });
const gachaProfile = z.object({
  role: z.object({
    dailyTask: z.object({ dailyTime: uint.positive() }),
    statistics: gachaStats,
    statisticsTime: gachaStats.optional(),
  }),
});
export class GachaUnconfirmed extends Error {
  constructor() {
    super("免费扭蛋抽取后未能确认当日记录，今日不再尝试");
  }
}
const WEEKDAY_NAMES = ["", "一", "二", "三", "四", "五", "六", "日"] as const;

function parseGachaConstant(raw: unknown) {
  const direct = gachaRule.safeParse(raw);
  if (direct.success) return direct.data;
  if (Array.isArray(raw) && raw.length === 1)
    return gachaRule.safeParse(raw[0]).data;
  const wrapped = z.record(z.string(), z.unknown()).safeParse(raw).data;
  if (wrapped) {
    const entries = Object.values(wrapped);
    if (entries.length === 1) return gachaRule.safeParse(entries[0]).data;
  }
  return undefined;
}

export async function runFreeGacha(
  send: Send,
  settings: Settings,
  stamp: number,
  weekday: number,
  reserve: () => boolean,
  log: (message: string, level?: "warn") => void,
  definitions: Definitions,
): Promise<"done" | "skipped"> {
  const day = gameDate();
  const start = midnight(day) / 1000;
  if (stamp < start || stamp > Date.now() / 1000 + 300 ||
      weekday !== new Date(Date.now() + 28800000).getUTCDay()) return "skipped";
  const version = dataVersion.safeParse(
    await send("system_getdatabundlever"),
  ).data;
  if (!version) {
    log("未能获取游戏配置版本，跳过免费扭蛋", "warn");
    return "skipped";
  }
  const rules = await definitions(version.dataBundleVer).catch(() => undefined);
  if (!rules || rules.COMMIT_ID !== version.dataBundleVer) {
    log("未能核实同版游戏配置，跳过免费扭蛋", "warn");
    return "skipped";
  }
  const active = parseGachaConstant(rules.GachaConstant);
  if (!active) {
    log("无已核实的当日免费扭蛋（配置未开启或规则缺失），已跳过", "warn");
    return "skipped";
  }
  const today = weekday || 7;
  if (!active.gachaFreeDay.includes(today)) {
    const openDays = active.gachaFreeDay
      .map((d) => "周" + WEEKDAY_NAMES[d])
      .join("、");
    log(
      "今日（周" +
        WEEKDAY_NAMES[today] +
        "）非免费扭蛋开放日（开放日：" +
        openDays +
        "），已跳过",
    );
    return "skipped";
  }
  const read = async () => gachaProfile.safeParse(await send("role_getroleinfo")).data?.role;
  const before = await read();
  if (!before || before.dailyTask.dailyTime !== stamp || gameDate() !== day) {
    log("未核实当日免费扭蛋进度，已跳过", "warn");
    return "skipped";
  }
  const value = before.statistics["gacha:free"];
  const time = before.statisticsTime?.["gacha:free"];
  // Sparse maps omit unused counters. A positive counter without a dated
  // reset is ambiguous, even when it is numerically below a Unix timestamp.
  if ((value ?? 0) >= start || (time ?? 0) >= start) {
    log("今日免费扭蛋已有抽取记录，已跳过");
    return "skipped";
  }
  if ((value === undefined && !before.statisticsTime) ||
      (value && value < 1_000_000_000 && (time ?? 0) < 1_000_000_000)) {
    log("免费扭蛋次数缺少可核实的日期，已跳过", "warn");
    return "skipped";
  }
  if (!settings()["event.gachaWorkshop"] || !reserve()) return "skipped";
  const ack = z.object({ success: z.literal(true).optional() }).safeParse(
    await send("gacha_drawreward", { num: 1, isGroup: false }),
  );
  const after = await read();
  const confirmed = [after?.statistics["gacha:free"], after?.statisticsTime?.["gacha:free"]]
    .some((at) => at !== undefined && at >= stamp && at < start + 86400 &&
      at <= Date.now() / 1000 + 300);
  if (!ack.success || after?.dailyTask.dailyTime !== stamp || gameDate() !== day || !confirmed)
    throw new GachaUnconfirmed();
  log("免费扭蛋已抽取 1 次，已回读确认");
  return "done";
}

const FISH_EXCHANGE_THRESHOLD = 20;
const fishPointValue = z
  .union([
    uint,
    z
      .bigint()
      .nonnegative()
      .max(BigInt(Number.MAX_SAFE_INTEGER))
      .transform(Number),
    z
      .string()
      .regex(/^\d{1,16}$/)
      .transform(Number),
  ])
  .pipe(uint);
const fishPointState = z.object({
  role: z
    .object({
      statistics: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});

export async function runFishPointExchange(
  send: Send,
  settings: Settings,
  reserve: () => boolean,
  log: (message: string, level?: "warn") => void,
): Promise<"done" | "skipped" | "attempted"> {
  const info = fishPointState.parse(await send("role_getroleinfo"));
  const rawPoints = info.role?.statistics?.["artifact:point"];
  const points =
    rawPoints == null ? 0 : fishPointValue.safeParse(rawPoints).data ?? 0;
  if (points < FISH_EXCHANGE_THRESHOLD) {
    log(
      "钓鱼积分不足（" +
        points +
        "/" +
        FISH_EXCHANGE_THRESHOLD +
        "），跳过积分兑换",
    );
    return "skipped";
  }
  if (!settings()["living.fishPointExchange"]) return "skipped";
  if (!reserve()) return "attempted";
  try {
    await send("artifact_exchange");
    return "done";
  } catch (error) {
    if (
      error instanceof GameFailure &&
      error.rejected &&
      error.message.includes("400180")
    ) {
      log("钓鱼积分暂不可兑换（400180），已跳过", "warn");
      return "skipped";
    }
    throw error;
  }
}

const FISH_TIME_KEY = "artifact:normal:lottery:time";
const FISH_COUNT_KEY = "ar:normal:lo:cnt";
const ARENA_FREE_KEY = "area:arena:last";
const counterMap = z.record(z.string(), z.unknown()).optional();
const roleCounterBags = z.object({
  role: z
    .object({
      statistics: counterMap,
      stat: counterMap,
      statisticsTime: counterMap,
    })
    .optional(),
});
// A truncated role profile is not proof that a counter has never existed.
function freeCounter(data: unknown, kind: "fish" | "arena", now = Date.now()) {
  const fish = kind === "fish";
  const limit = fish ? 3 : ARENA_MAX_FREE_PER_DAY;
  const parsed = fish
    ? parseFishingCounters(data)
    : parseArenaFreeCounters(data);
  if (parsed) {
    const free = remainingFreeAttempts(parsed, limit, now);
    // Never let clamping to zero mask a jump from two used to four.
    if (free === null || parsed.used > limit) return null;
    return { free, lastAt: parsed.lastAt, used: parsed.used };
  }
  const role = roleCounterBags.safeParse(data).data?.role;
  if (!role?.statisticsTime || !(role.statistics || role.stat)) return null;
  const keys = fish ? [FISH_COUNT_KEY, FISH_TIME_KEY] : [ARENA_FREE_KEY];
  const bags = [role.statistics, role.stat, role.statisticsTime];
  if (bags.some((bag) => bag && keys.some((key) => Object.hasOwn(bag, key))))
    return null;
  return { free: limit, lastAt: null, used: null };
}

type FreeCounter = ReturnType<typeof freeCounter>;
function unchanged(before: FreeCounter, after: FreeCounter) {
  return (
    before &&
    after &&
    before.free === after.free &&
    before.used === after.used &&
    before.lastAt === after.lastAt
  );
}
const freeReceipt = z.object({
  success: z.literal(true).optional(),
  cost: z.array(z.unknown()).max(0).optional(),
});

export async function runFreeFishing(
  send: Send,
  settings: Settings,
  day: string,
  reserve: () => boolean,
  log: (message: string, level?: "warn") => void,
  wait: PaceWait = defaultPaceWait,
  initial?: unknown,
): Promise<"done" | "skipped" | "attempted"> {
  const active = () =>
    gameDate() === day &&
    settings()["living.normalFish"] &&
    !settings()["living.normalFishMonthly"];
  if (!active()) return "skipped";
  const read = async () => {
    const data = await send("role_getroleinfo");
    return {
      rods: readBatchBalances(data, ["normal-fishing-rod"])[0]!.value,
      counter: freeCounter(data, "fish"),
    };
  };
  let before = await read();
  if (
    !before.counter ||
    (initial !== undefined &&
      !unchanged(freeCounter(initial, "fish"), before.counter))
  ) {
    log("免费钓鱼次数状态异常，跳过免费钓鱼", "warn");
    return "skipped";
  }
  if (before.counter.free <= 0) {
    log("今日 3 次免费钓鱼已用完，跳过");
    return "skipped";
  }
  let fished = 0;
  while (fished < 3 && active() && before.counter && before.counter.free > 0) {
    if (fished > 0) {
      await wait(MONTHLY_FISH_PACE_MS);
      if (!active()) break;
      const fresh = await read();
      if (!active()) break;
      if (
        fresh.rods !== before.rods ||
        !unchanged(before.counter, fresh.counter)
      ) {
        log("等待期间鱼竿或免费次数变化，停止免费钓鱼", "warn");
        break;
      }
    } else if (!reserve()) return "attempted";
    const reply = await send("artifact_lottery", {
      type: 1,
      newFree: true,
      lotteryNumber: 1,
    });
    if (gameDate() !== day) throw new Error("Fishing day changed");
    const after = await read();
    if (after.rods - returnedNormalRods(reply) !== before.rods)
      throw new Error("Free fishing rod balance changed");
    if (
      gameDate() !== day ||
      !freeReceipt.safeParse(reply).success ||
      after.counter?.free !== before.counter.free - 1
    )
      throw new Error("Free fishing progress not confirmed");
    fished++;
    before = after;
  }
  if (!fished) return "skipped";
  const left = before.counter!.free;
  log("免费钓鱼已回读确认 " + fished + " 次（剩余免费 " + left + " 次）");
  return "done";
}

export async function runDailyArena(
  send: Send,
  settings: Settings,
  slot: ReturnType<Settings>["daily.arenaFormation"],
  day: string,
  log: (message: string, level?: "warn") => void,
  wait: PaceWait = defaultPaceWait,
  reserve?: () => boolean,
  initial?: unknown,
): Promise<"done" | "skipped" | "attempted"> {
  const active = () =>
    gameDate() === day &&
    monthlyPeriod().arenaOpen &&
    settings()["daily.arena"] &&
    settings()["daily.arenaFormation"] === slot;
  const read = async () => {
    const data = await send("role_getroleinfo");
    return {
      tickets: readBatchBalances(data, ["arena-ticket"])[0]!.value,
      counter: freeCounter(data, "arena"),
      levelOk: arenaLevelAllowed(data, true),
    };
  };
  if (!active()) return "skipped";
  let before = await read();
  if (!active()) return "skipped";
  if (!before.levelOk) {
    log("未确认主线关卡已达 401 关，跳过每日竞技场");
    return "skipped";
  }
  if (
    !before.counter ||
    (initial !== undefined &&
      !unchanged(freeCounter(initial, "arena"), before.counter))
  ) {
    log("竞技场免费次数状态异常，跳过每日竞技场", "warn");
    return "skipped";
  }
  if (before.counter.free <= 0) {
    log("今日 3 次免费竞技场已用完，跳过");
    return "skipped";
  }
  const guard = () => {
    if (!active()) throw new Error("Arena plan changed");
  };
  try {
    let fought = 0;
    let attempted = false;
    await formation(
      send,
      slot,
      async () => {
        const prepare = arenaSession(send, guard);
        while (
          fought < ARENA_MAX_FREE_PER_DAY &&
          active() &&
          before.counter &&
          before.counter.free > 0
        ) {
          if (fought > 0) {
            await wait(ARENA_HELPER_PACE_MS);
            guard();
          }
          const fight = await prepare();
          if (!fight) {
            log(
              fought
                ? "竞技场暂无更多可挑战对手，已停止"
                : "竞技场暂无可挑战对手，已跳过",
            );
            break;
          }
          // Switching formations and selecting a target both yield to the server.
          // The earlier allowance must still be intact immediately before combat.
          const fresh = await read();
          guard();
          if (
            !fresh.levelOk ||
            fresh.tickets !== before.tickets ||
            !unchanged(before.counter, fresh.counter)
          ) {
            log("准备期间门票、关卡或免费次数变化，停止每日竞技场", "warn");
            break;
          }
          if (!fought && reserve && !reserve()) {
            attempted = true;
            return;
          }
          const reply = await fight();
          if (gameDate() !== day) throw new Error("Arena day changed");
          const after = await read();
          if (after.tickets !== before.tickets)
            throw new Error("Free arena ticket balance changed");
          if (
            gameDate() !== day ||
            !freeReceipt.safeParse(reply).success ||
            after.counter?.free !== before.counter.free - 1
          )
            throw new Error("Free arena progress not confirmed");
          fought++;
          before = after;
        }
      },
      guard,
    );
    if (attempted) return "attempted";
    if (!fought) return "skipped";
    const left = before.counter.free;
    log(
      "每日免费竞技场已回读确认 " + fought + " 场（剩余免费 " + left + " 次）",
    );
    return "done";
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "Missing arena opponent") {
        log("竞技场暂无可挑战对手，已跳过");
        return "skipped";
      }
      if (error.message === "Missing arena area evidence") {
        log("竞技场当前未开放或分区状态未就绪，已跳过", "warn");
        return "skipped";
      }
    }
    throw error;
  }
}

const legacyUnlock = z.object({
  10139: z.object({
    type: z.literal(10139),
    name: z.literal("梦魇遗物"),
    condition: z.tuple([
      z.object({ type: z.literal(2), value: z.literal(6000) }),
      z.object({ type: z.literal(1), value: z.literal(8001) }),
    ]),
  }),
});

// Only suppress a lookup when the current release confirms both conditions.
// Older profiles and unrecognized rules still use the server's read-only check.
export async function legacyLocked(
  initial: unknown,
  send: Send,
  definitions: Definitions,
) {
  const role = z
    .object({
      role: z.object({
        levelId: uint,
        lord: z.object({ level: uint }),
        legacy: z.unknown(),
      }),
    })
    .safeParse(initial).data?.role;
  if (
    !role ||
    role.legacy === undefined ||
    (role.levelId >= 8001 && role.lord.level >= 6000)
  )
    return false;
  const version = dataVersion.safeParse(await send("system_getdatabundlever"))
    .data?.dataBundleVer;
  if (!version) return false;
  const rules = await definitions(version).catch(() => undefined);
  return (
    rules?.COMMIT_ID === version &&
    legacyUnlock.safeParse(rules.ModuleConf).success
  );
}

const legacy = z.object({
  roleLegacy: z.object({
    hangUpBeginTime: uint.optional(),
    giftTask: map.optional(),
    giftTaskClaim: map.optional(),
  }),
});
export async function runLegacy(
  send: Send,
  settings: Settings,
  key: "daily.claimGongfa" | "daily.gongfaRaiseCap",
  reserve: () => boolean,
) {
  const read = async () =>
    legacy.parse(await send("legacy_getinfo")).roleLegacy;
  let role = await read();
  if (!settings()[key]) return;
  if (key === "daily.claimGongfa") {
    const start = role.hangUpBeginTime;
    const startMs = start && start < 1e12 ? start * 1000 : start;
    if (!startMs || startMs + 60_000 > Date.now() || !reserve()) return;
    await send("legacy_claimhangup");
    const after = (await read()).hangUpBeginTime;
    const afterMs = after && after < 1e12 ? after * 1000 : after;
    if (afterMs === undefined || (afterMs !== 0 && afterMs <= startMs))
      throw new Error("Legacy claim not confirmed");
    return;
  }
  const day = gameDate();
  let started = false;
  for (const id of [1, 2, 3, 4, 5]) {
    if (
      !role.giftTask ||
      !role.giftTaskClaim ||
      !settings()[key] ||
      day !== gameDate()
    )
      return;
    const claimed = role.giftTaskClaim[id] ?? 0;
    if ((role.giftTask[id] ?? 0) - claimed < (id === 5 ? 10 : 1)) continue;
    if (!started && !reserve()) return;
    started = true;
    await send("legacy_claimgifttask", { id });
    role = await read();
    if ((role.giftTaskClaim?.[id] ?? 0) <= claimed)
      throw new Error("Legacy task not confirmed");
  }
}
