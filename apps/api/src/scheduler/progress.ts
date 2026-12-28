import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  gameDate,
  runScheduledResource,
  type Send,
} from "../modules/game/actions.js";
import { formation } from "../modules/game/formation.js";
import { defaultPaceWait, type PaceWait } from "../modules/game/battles.js";
import {
  dataVersion,
  type Definitions,
} from "./automation/definitions.js";
import { state } from "./dailyState.js";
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
  while (result.count < goal) {
    if (hang) {
      if (!result.last || result.last * 1000 > Date.now()) return;
      const pause = result.last * 1000 + 5000 - Date.now();
      if (pause > 0) await delay(pause);
    } else if (started) {
      await wait(GOLD_TOUCH_PACE_MS);
    }
    if (!settings()[key] || gameDate() !== day || (!started && !reserve()))
      return;
    started = true;
    let next: Awaited<ReturnType<typeof read>> | undefined;
    if (hang) {
      await send("system_claimhangupreward");
      next = await read();
    } else {
      for (let attempt = 0; ; attempt++) {
        try {
          await send("system_buygold", { buyNum: 1 });
          next = await read();
          break;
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
          if (!settings()[key] || gameDate() !== day) return;
        }
      }
    }
    if (
      !next ||
      next.count !== result.count + 1 ||
      (hang && (!next.last || next.last <= result.last!))
    )
      throw new Error("Daily progress not confirmed");
    result = next;
  }
}

const gachaRule = z.object({
  gachaFreeDay: z.array(z.int().min(1).max(7)).min(1).max(7),
  gachaFreeNum: z.literal(1),
});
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
  const version = dataVersion.safeParse(
    await send("system_getdatabundlever"),
  ).data;
  if (!version) {
    log("未能获取游戏配置版本，跳过免费扭蛋", "warn");
    return "skipped";
  }
  const rules = await definitions(version.dataBundleVer).catch(() => undefined);
  if (!rules) {
    log("未能读取游戏配置表，跳过免费扭蛋", "warn");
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
  const available = (ts: number | undefined) => (ts ?? 0) < stamp;
  const before = z
    .object({ role: state })
    .parse(await send("role_getroleinfo")).role;
  if (
    !before.statistics ||
    before.dailyTask?.dailyTime !== stamp ||
    !available(before.statistics["gacha:free"]) ||
    !available(before.statisticsTime?.["gacha:free"]) ||
    !settings()["event.gachaWorkshop"] ||
    !reserve()
  )
    return "skipped";
  await send("gacha_drawreward", { num: 1, isGroup: false });
  const after = z
    .object({ role: state })
    .parse(await send("role_getroleinfo")).role;
  const nowSec = Date.now() / 1000;
  const maxAllowed = Math.min(stamp + 86400, nowSec + 300);
  const statAt = after.statistics?.["gacha:free"];
  const timeAt = after.statisticsTime?.["gacha:free"];
  const confirmed =
    (statAt !== undefined && statAt >= stamp && statAt <= maxAllowed) ||
    (timeAt !== undefined && timeAt >= stamp && timeAt <= maxAllowed);
  if (after.dailyTask?.dailyTime !== stamp || !confirmed)
    throw Error("Free gacha not confirmed");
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

export async function runDailyArena(
  send: Send,
  settings: Settings,
  slot: ReturnType<Settings>["daily.arenaFormation"],
  day: string,
  log: (message: string, level?: "warn") => void,
  wait?: PaceWait,
): Promise<"done" | "skipped"> {
  try {
    const outcome = await formation(send, slot, () =>
      runScheduledResource(
        (cmd, payload) => {
          const latest = settings();
          if (
            gameDate() !== day ||
            !latest["daily.arena"] ||
            latest["daily.arenaFormation"] !== slot
          )
            throw new Error("Arena plan changed");
          return send(cmd, payload);
        },
        { actionId: "arena", count: 1 },
        wait,
      ),
    );
    if ("arenaStopped" in outcome && outcome.arenaStopped) {
      log("竞技场暂无可挑战对手，已跳过");
      return "skipped";
    }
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
