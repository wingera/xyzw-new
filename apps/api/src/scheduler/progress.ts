import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Send } from "../modules/game/actions.js";
import { gameDate } from "../modules/game/actions.js";
import type { Settings } from "./shops.js";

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
      const wait = result.last * 1000 + 5000 - Date.now();
      if (wait > 0) await delay(wait);
    }
    if (!settings()[key] || gameDate() !== day || (!started && !reserve()))
      return;
    started = true;
    if (hang) await send("system_claimhangupreward");
    else await send("system_buygold", { buyNum: 1 });
    const next = await read();
    if (
      next.count !== result.count + 1 ||
      (hang && (!next.last || next.last <= result.last!))
    )
      throw new Error("Daily progress not confirmed");
    result = next;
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
