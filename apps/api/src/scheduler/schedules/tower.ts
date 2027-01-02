import { gameDate } from "../../core/gameCalendar.js";
import type { Send } from "../../core/gameCommand.js";
import type { PaceWait } from "../../modules/game/battles.js";
import { formation } from "../../modules/game/formation.js";
import {
  weirdTower,
  weirdTowerSteps,
  claimTowerPass,
  type TowerStep,
  type TowerStepRunner,
} from "../dungeon.js";
import { mergeBox } from "../mergeBox.js";
import { towerClub } from "../progress.js";
import type { Settings } from "../shops.js";

export async function runTowerSteps({
  send,
  settings,
  reserve,
  log,
  day,
  current,
  wait,
}: {
  send: Send;
  settings: Settings;
  reserve: (
    key: "dungeon.weirdTowerPass" | "dungeon.weirdTowerClubReward",
  ) => boolean;
  log: (message: string, level?: "warn") => void;
  day: string;
  current: boolean;
  wait?: PaceWait;
}) {
  const selected = new Map<TowerStep, { confirmed: number; detail?: string }>();
  const initial = settings();
  for (const key of Object.keys(weirdTowerSteps) as TowerStep[]) {
    if (initial[key]) selected.set(key, { confirmed: 0 });
  }
  let failed: TowerStep | undefined;
  const step: TowerStepRunner = async (key, work) => {
    const receipt = selected.get(key);
    if (!receipt) return;
    const latest = settings();
    if (
      !latest["dungeon.weirdTowerEnable"] ||
      !latest[key] ||
      gameDate() !== day
    ) {
      receipt.detail = "设置或日期已变化";
      return;
    }
    try {
      const detail = await work(() => receipt.confirmed++);
      receipt.detail =
        detail ?? (receipt.confirmed ? undefined : "未满足执行条件");
    } catch (error) {
      failed ??= key;
      throw error;
    }
  };
  try {
    const refusal = await weirdTower(send, settings, formation, step, { wait });
    await step("dungeon.weirdTowerPass", async (confirm) =>
      current
        ? claimTowerPass(
            send,
            settings,
            () => reserve("dungeon.weirdTowerPass"),
            confirm,
          )
        : "缺少当日角色进度",
    );
    await step("dungeon.weirdTowerClubReward", async (confirm) =>
      current
        ? towerClub(
            send,
            settings,
            () => reserve("dungeon.weirdTowerClubReward"),
            confirm,
          )
        : "缺少当日角色进度",
    );
    if (gameDate() === day) await mergeBox(send, settings, step);
    return refusal;
  } finally {
    for (const [key, receipt] of selected) {
      const prefix = "怪异塔 · " + weirdTowerSteps[key] + "：";
      const confirmed = receipt.confirmed
        ? "已回读确认 " + receipt.confirmed + " 次；"
        : "";
      if (key === failed) {
        log(prefix + confirmed + "本次操作结果未确认，已停止后续写入", "warn");
      } else {
        const detail =
          receipt.detail ??
          (receipt.confirmed
            ? "本项已结束"
            : failed
              ? "前序操作中止，本项未执行"
              : "未满足执行条件，本项未执行");
        log(prefix + confirmed + detail);
      }
    }
  }
}
