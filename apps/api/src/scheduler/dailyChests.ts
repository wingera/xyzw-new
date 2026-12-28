import { z } from "zod";
import { resourceBatchPlan } from "@xyzw/contracts";
import { gameDate, type Send } from "../modules/game/actions.js";
import {
  defaultPaceWait,
  RESOURCE_CONSUME_PACE_MS,
  type PaceWait,
} from "../modules/game/battles.js";
import { readBatchBalances } from "../modules/game/resources.js";
import { progressToday } from "../modules/task-control/dailyStatus.js";
import { GameFailure } from "./gameFailure.js";
import type { ReadOptions, Settings } from "./shops.js";

export class ChestDenied extends Error {
  constructor(suggestWoodenBatch10 = false) {
    super(
      suggestWoodenBatch10
        ? "游戏拒绝本次宝箱数量（400122），已核对库存和进度未变，今日不再尝试；木箱库存≥10 时可在角色设置开启「木箱 10 连」"
        : "游戏拒绝本次宝箱数量（400122），已核对库存和进度未变，今日不再尝试",
    );
  }
}

const ack = z.object({ success: z.literal(true).optional() });
export async function openDailyChests(
  send: Send,
  settings: Settings,
  boxType: ReturnType<Settings>["daily.openBoxType"],
  itemId: number,
  count: number,
  day: string,
  reserve: () => boolean,
  options: ReadOptions,
  log: (message: string, level?: "warn") => void,
  wait: PaceWait = defaultPaceWait,
) {
  const { key } = resourceBatchPlan(
    { actionId: "chest", itemId, count },
    null,
  )[0]!;
  const fullBatch = () =>
    boxType === "wood" &&
    itemId === 2001 &&
    options()["daily.woodenChestBatchSize"] === 10;
  const ten = fullBatch();
  function check() {
    const latest = settings();
    if (
      gameDate() !== day ||
      fullBatch() !== ten ||
      !latest["daily.openBoxes3"] ||
      latest["daily.openBoxType"] !== boxType
    )
      throw new Error("Chest plan changed");
  }
  async function read() {
    const data = await send("role_getroleinfo");
    check();
    const progress = progressToday(data);
    if (!progress) throw new Error("Missing chest progress");
    const done = progress[7] ?? 0;
    const stock = readBatchBalances(data, [key])[0]!.value;
    return { stock, done, remaining: done === -1 ? 0 : Math.max(0, 3 - done) };
  }
  let before = await read();
  if (!before.remaining || !count) return "skipped";
  if (ten && before.stock < 10) {
    log("木箱不足 10 个，跳过整批开箱");
    return "skipped";
  }
  const planned = ten ? 10 : Math.min(before.stock, before.remaining, count);
  if (!planned) return "skipped";
  if (!reserve()) return "attempted";
  let single = false,
    opened = 0;
  while (opened < planned && before.remaining) {
    check();
    const number = ten
      ? 10
      : Math.min(single ? 1 : planned - opened, before.remaining, before.stock);
    if (!number) throw new Error("Chest inventory depleted");
    try {
      ack.parse(await send("item_openbox", { itemId, number }));
    } catch (error) {
      if (!(error instanceof GameFailure && error.rejected)) throw error;
      // A rejection is safe to isolate only if the game still shows the
      // original stock and progress. Never infer the outcome of a timeout.
      const after = await read();
      if (after.stock !== before.stock || after.done !== before.done)
        throw new Error("Chest rejection did not match inventory or progress");
      if (
        error.message === "游戏服务拒绝请求（错误码 400122）" ||
        error.message ===
          "游戏服务拒绝请求（宝箱数量不符合要求，错误码 400122）"
      )
        throw new ChestDenied(!ten && boxType === "wood" && before.stock >= 10);
      if (ten || number === 1) throw error;
      single = true;
      log("批量开箱被拒（" + error.message + "），改按单次开启补足", "warn");
      continue;
    }
    const after = await read();
    if (before.stock - after.stock !== number)
      throw new Error("Chest inventory not confirmed");
    if (ten && after.remaining)
      throw new Error("Wooden chest daily progress not confirmed");
    before = after;
    opened += number;
    if (opened < planned && before.remaining)
      await wait(RESOURCE_CONSUME_PACE_MS);
  }
  log(
    "开箱回读确认消耗 " +
      opened +
      " 个，" +
      (before.remaining ? "日常目标尚未达成" : "日常目标已达成"),
  );
  return "opened";
}
