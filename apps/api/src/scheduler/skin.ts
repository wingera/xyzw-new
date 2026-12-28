import { z } from "zod";
import { formation } from "../modules/game/formation.js";
import { gameDate, type Send } from "../modules/game/actions.js";
import { dataVersion, type Definitions } from "./automation/definitions.js";
import { GameFailure } from "./gameFailure.js";
import type { Settings } from "./shops.js";

const tower = z.object({
  actId: z.int().positive(),
  todayUseTickCnt: z.int().min(0).max(11),
  useTickCnt: z.int().min(0).max(60),
  levelRewardMap: z
    .record(z.string(), z.union([z.boolean(), z.int().nonnegative()]))
    .nullish()
    .transform((v) => v ?? {}),
  towerData: z.record(z.string(), z.object({ fighting: z.boolean() })),
});
const info = z.union([
  tower,
  z.object({ towerData: tower }).transform((t) => t.towerData),
]);
const result = z.object({
  battleData: z.object({
    result: z.object({
      accept: z.object({ ext: z.object({ curHP: z.number().nonnegative() }) }),
    }),
  }),
});
const dailyWindow = z.object({
  actMultiTowerDailyStartTime: z.int().min(0).max(23),
  actMultiTowerDailyEndTime: z.int().min(1).max(24),
});
function isSkinUnavailable(error: unknown): error is GameFailure {
  return (
    error instanceof GameFailure &&
    error.rejected &&
    (error.message.includes("7900021") ||
      error.message.includes("已达到使用次数上限") ||
      error.message.includes("活动未开放"))
  );
}
export async function runSkin(
  send: Send,
  settings: Settings,
  reserve: () => boolean,
  definitions?: Definitions,
  log?: (message: string, level?: "warn") => void,
) {
  const day = gameDate(),
    now = new Date(Date.now() + 28800000);
  const hour = now.getUTCHours();
  const offset = (now.getUTCDay() + 2) % 7;
  if (offset === 0 && hour < 12) return;
  if (definitions) {
    const ver = dataVersion.safeParse(
      await send("system_getdatabundlever").catch(() => undefined),
    ).data;
    const rules =
      ver && (await definitions(ver.dataBundleVer).catch(() => undefined));
    const win = dailyWindow.safeParse(rules?.ConstantConf).data;
    if (
      win &&
      (hour < win.actMultiTowerDailyStartTime ||
        hour >= win.actMultiTowerDailyEndTime)
    ) {
      log?.(
        `换皮闯关当前不在每日开放时段（${win.actMultiTowerDailyStartTime}:00-${win.actMultiTowerDailyEndTime}:00），已跳过`,
      );
      return;
    }
  }
  now.setUTCDate(now.getUTCDate() - offset);
  const actId = Number(
    now.toISOString().slice(2, 10).replaceAll("-", "") + "1",
  );
  const slot = settings()["event.skinFormation"];
  const active = () =>
    settings()["event.skinEnable"] &&
    slot === settings()["event.skinFormation"] &&
    day === gameDate();
  const read = async () => {
    const t = info.parse(await send("towers_getinfo", { actId }));
    if (t.actId !== actId) throw new Error("Skin event changed");
    return t;
  };
  let current: Awaited<ReturnType<typeof read>>;
  try {
    current = await read();
  } catch (error) {
    if (isSkinUnavailable(error)) {
      log?.("换皮闯关当前不可挑战（" + error.message + "），已跳过", "warn");
      return;
    }
    throw error;
  }
  const targets = offset === 6 ? [1, 2, 3, 4, 5, 6] : [offset + 1];
  const cleared = (id: number) => Boolean(current.levelRewardMap[id]);
  const towerType = targets.find((n) => !cleared(n * 1000 + 8));
  if (!towerType || Object.values(current.towerData).some((t) => t.fighting))
    return;
  const canStart = () => {
    const free = current.todayUseTickCnt === 0;
    const eventLeft = Math.max(0, 60 - current.useTickCnt);
    const left = free
      ? Math.min(1, eventLeft)
      : Math.min(eventLeft, 11 - current.todayUseTickCnt);
    const v = settings();
    return (
      active() &&
      (free || v["event.skinUseItems"]) &&
      left > Number(v["event.skinKeepTimes"])
    );
  };
  if (!canStart()) return;
  await formation(send, slot, async () => {
    if (!canStart() || !reserve()) return;
    const before = current.todayUseTickCnt;
    try {
      await send("towers_start", { actId, towerType });
    } catch (error) {
      if (!isSkinUnavailable(error)) throw error;
      const after = await read();
      if (
        after.todayUseTickCnt !== before ||
        after.towerData[towerType]?.fighting
      )
        throw error;
      log?.("换皮闯关当前不可开启（" + error.message + "），已跳过", "warn");
      return;
    }
    current = await read();
    if (
      current.todayUseTickCnt !== before + 1 ||
      !current.towerData[towerType]?.fighting
    )
      throw new Error("Skin start not confirmed");
    for (let level = 1; level <= 8 && active(); level++) {
      const id = towerType * 1000 + level;
      if (cleared(id)) continue;
      if (!current.towerData[towerType]?.fighting) return;
      const fight = result.parse(
        await send("towers_fight", { actId, towerType }),
      );
      if (fight.battleData.result.accept.ext.curHP !== 0) return;
      current = await read();
      if (!cleared(id)) throw new Error("Skin level not confirmed");
    }
  });
}
