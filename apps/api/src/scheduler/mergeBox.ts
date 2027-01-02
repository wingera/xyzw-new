import { z } from "zod";
import type { RoleSettingValues } from "@xyzw/contracts";
import type { Send } from "../core/gameCommand.js";
import { shanghaiDay } from "../core/gameCalendar.js";
import type { TowerStepRunner } from "./dungeon.js";

const uint = z.int().nonnegative();
const axis = z.string().regex(/^(?:[0-9]|[12][0-9]|3[01])$/);
const cell = z.object({
  gridType: uint.optional(),
  gridConfId: uint,
  gridItemId: uint,
  openCnt: uint.optional(),
  isLock: z.boolean().default(false),
});
const taskId = z.string().regex(/^[1-9]\d{0,9}$/);
const info = z.object({
  mergeBox: z.object({
    freeEnergy: uint.optional(),
    costTotalCnt: uint.optional(),
    costClaimCnt: uint.optional(),
    gridMap: z.record(axis, z.record(axis, cell)).optional(),
    taskMap: z.record(taskId, uint).optional(),
    taskClaimMap: z.record(taskId, z.union([uint, z.boolean()])).optional(),
  }),
});
type Board = z.infer<typeof info>["mergeBox"];
type Position = { gridX: number; gridY: number };
type GridEntry = Position & {
  gridType?: number;
  gridConfId: number;
  gridItemId: number;
  openCnt: number;
  isLock: boolean;
};

const MAX_STEPS = 1000;
const AUTO_MERGE_TASK_KEY = "251212207";
const BOX_OPEN_LIMITS: Record<number, number> = {
  1: 50,
  2: 30,
  3: 20,
  4: 75,
  5: 45,
  6: 30,
  7: 100,
  8: 60,
  9: 40,
  10001: 2,
};
const COST_TARGETS = [
  5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 120, 140, 160, 180, 200, 220, 240,
  250, 260, 280, 300, 320, 340, 350, 360, 380, 400, 420, 440, 460, 480, 500,
  520, 540, 550, 560, 580, 600, 620, 640, 660, 680, 700, 720, 740, 750, 760,
  780, 800, 820, 840, 860, 880, 900, 920, 940, 950, 960, 980, 1000, 1050, 1100,
  1150, 1200, 1250, 1300, 1350, 1400, 1450, 1500, 1550, 1600, 1650, 1700, 1750,
  1800, 1850, 1900, 1950, 2000, 2050, 2100, 2150, 2200, 2250, 2300, 2350, 2400,
  2450, 2500, 2550, 2600, 2650, 2700, 2750, 2800, 2850, 2900, 2950, 3000,
];

function entries(grid: Board["gridMap"]): GridEntry[] {
  const list: GridEntry[] = [];
  for (const [x, column] of Object.entries(grid ?? {})) {
    for (const [y, item] of Object.entries(column)) {
      list.push({
        gridX: Number(x),
        gridY: Number(y),
        gridType: item.gridType,
        gridConfId: item.gridConfId,
        gridItemId: item.gridItemId,
        openCnt: item.openCnt ?? 0,
        isLock: item.isLock,
      });
    }
  }
  return list;
}

function signature(grid: Board["gridMap"]) {
  return entries(grid)
    .sort((a, b) => a.gridX - b.gridX || a.gridY - b.gridY)
    .map(
      (e) =>
        `${e.gridX},${e.gridY}:${e.gridType ?? 0}:${e.gridConfId}:${e.gridItemId}:${e.openCnt}:${Number(e.isLock)}`,
    )
    .join("|");
}

function pair(grid: Board["gridMap"]) {
  const grouped = new Map<number, Position[]>();
  for (const item of entries(grid)) {
    if (
      item.isLock ||
      item.gridConfId !== 0 ||
      item.gridItemId <= 0 ||
      item.gridItemId >= 12 ||
      (item.gridType !== undefined && item.gridType !== 2)
    )
      continue;
    const positions = grouped.get(item.gridItemId) ?? [];
    positions.push({ gridX: item.gridX, gridY: item.gridY });
    grouped.set(item.gridItemId, positions);
  }
  const match = [...grouped.entries()]
    .filter(([, positions]) => positions.length >= 2)
    .sort(([a], [b]) => b - a)[0];
  if (!match) return undefined;
  const [itemId, positions] = match;
  return {
    sourcePos: positions[0]!,
    targetPos: positions[1]!,
    itemId,
  };
}

function boxPosition(board: Board): Position | undefined {
  const dynamicBoxes = entries(board.gridMap)
    .filter((e) => e.gridType === 1 && e.gridConfId > 0 && !e.isLock)
    .sort((a, b) => {
      const ra = (BOX_OPEN_LIMITS[a.gridConfId] ?? Number.MAX_SAFE_INTEGER) - a.openCnt;
      const rb = (BOX_OPEN_LIMITS[b.gridConfId] ?? Number.MAX_SAFE_INTEGER) - b.openCnt;
      if (ra !== rb) return ra - rb;
      if (a.openCnt !== b.openCnt) return a.openCnt - b.openCnt;
      return a.gridX === b.gridX ? b.gridY - a.gridY : b.gridX - a.gridX;
    });
  if (dynamicBoxes.length) {
    const first = dynamicBoxes[0]!;
    return { gridX: first.gridX, gridY: first.gridY };
  }
  const n = board.costTotalCnt;
  if (n === undefined) return undefined;
  return n < 2 ? { gridX: 4, gridY: 5 } : { gridX: n < 102 ? 7 : 6, gridY: 3 };
}

function nextCostTarget(board: Board): number | null {
  if (board.costClaimCnt === undefined || board.costTotalCnt === undefined)
    return null;
  const next = COST_TARGETS[COST_TARGETS.indexOf(board.costClaimCnt) + 1] ?? null;
  return next !== null && board.costTotalCnt >= next ? next : null;
}

function nextProgressTask(board: Board): string | undefined {
  return Object.entries(board.taskMap ?? {})
    .filter(
      ([id, value]) =>
        value > 0 &&
        !board.taskClaimMap?.[id] &&
        id !== AUTO_MERGE_TASK_KEY,
    )
    .sort(([a], [b]) => Number(a) - Number(b))[0]?.[0];
}

export async function mergeBox(
  send: Send,
  settings: () => RoleSettingValues,
  step: TowerStepRunner = async (_key, work) => {
    await work(() => {});
  },
) {
  const day = shanghaiDay();
  const enabled = (
    key:
      | "dungeon.weirdTowerKey"
      | "dungeon.weirdTowerMergeReward"
      | "dungeon.weirdTowerAutoMerge",
  ) => {
    const v = settings();
    return v["dungeon.weirdTowerEnable"] && v[key] && shanghaiDay() === day;
  };
  const keyOn = () => enabled("dungeon.weirdTowerKey");
  const autoOn = () => enabled("dungeon.weirdTowerAutoMerge");
  const rewardOn = () => enabled("dungeon.weirdTowerMergeReward");
  if (!keyOn() && !autoOn() && !rewardOn()) return;

  const activity = { actType: 1 } as const;
  const readBoard = async () =>
    info.parse(await send("mergebox_getinfo", activity)).mergeBox;
  const readKeys = async () =>
    z
      .object({ evoTower: z.object({ lotteryLeftCnt: uint }) })
      .parse(await send("evotower_getinfo")).evoTower.lotteryLeftCnt;

  let board = await readBoard();
  let keys: number | undefined;
  const currentKeys = async () => (keys ??= await readKeys());

  // Follow the Monster single-loop priority so free keys, rewards and board
  // merges always clear space before opening more boxes.
  for (let steps = 0; steps < MAX_STEPS; steps++) {
    if (keyOn() && (board.freeEnergy ?? 0) > 0) {
      await step("dungeon.weirdTowerKey", async (confirm) => {
        if (!keyOn()) return "设置或日期已变化";
        const beforeFree = board.freeEnergy ?? 0;
        if (!beforeFree) return "没有可领取的免费钥匙";
        const beforeKeys = keys;
        await send("mergebox_claimfreeenergy", activity);
        board = await readBoard();
        if (autoOn() || beforeKeys !== undefined) keys = await readKeys();
        if (
          (board.freeEnergy ?? 0) >= beforeFree &&
          (beforeKeys === undefined || (keys ?? 0) <= beforeKeys)
        )
          throw new Error("Free items not confirmed");
        confirm();
      });
      continue;
    }

    const progressTaskId = rewardOn() ? nextProgressTask(board) : undefined;
    if (progressTaskId) {
      await step("dungeon.weirdTowerMergeReward", async (confirm) => {
        if (!rewardOn()) return "设置或日期已变化";
        if (!board.taskMap?.[progressTaskId] || board.taskClaimMap?.[progressTaskId])
          return;
        await send("mergebox_claimmergeprogress", {
          ...activity,
          taskId: Number(progressTaskId),
        });
        board = await readBoard();
        if (!board.taskClaimMap?.[progressTaskId])
          throw new Error("Merge reward not confirmed");
        confirm();
      });
      continue;
    }

    if (rewardOn() && nextCostTarget(board) !== null) {
      await step("dungeon.weirdTowerMergeReward", async (confirm) => {
        if (!rewardOn()) return "设置或日期已变化";
        const beforeClaimed = board.costClaimCnt ?? 0;
        await send("mergebox_claimcostprogress", activity);
        board = await readBoard();
        if (autoOn() || keys !== undefined) keys = await readKeys();
        if ((board.costClaimCnt ?? 0) <= beforeClaimed)
          throw new Error("Cost progress reward not confirmed");
        confirm();
      });
      continue;
    }

    if (autoOn()) {
      const match = pair(board.gridMap);
      if (match) {
        await step("dungeon.weirdTowerAutoMerge", async (confirm) => {
          if (!autoOn()) return "设置或日期已变化";
          const beforeSig = signature(board.gridMap);
          const useAutoMerge =
            Number(board.taskMap?.[AUTO_MERGE_TASK_KEY] ?? 0) > 0;
          if (useAutoMerge) {
            await send("mergebox_automergeitem", activity);
          } else {
            const { sourcePos, targetPos } = match;
            await send("mergebox_mergeitem", {
              ...activity,
              sourcePos,
              targetPos,
            });
          }
          board = await readBoard();
          if (signature(board.gridMap) === beforeSig)
            throw new Error("Merge not confirmed");
          if (!useAutoMerge) {
            const result =
              board.gridMap?.[match.targetPos.gridX]?.[match.targetPos.gridY];
            const source =
              board.gridMap?.[match.sourcePos.gridX]?.[match.sourcePos.gridY];
            if (
              !result?.gridItemId ||
              result.gridItemId === match.itemId ||
              source?.gridItemId === match.itemId
            )
              throw new Error("Merge not confirmed");
          }
          confirm();
        });
        continue;
      }

      const left = await currentKeys();
      const pos = left > 0 ? boxPosition(board) : undefined;
      if (left > 0 && pos) {
        await step("dungeon.weirdTowerAutoMerge", async (confirm) => {
          if (!autoOn()) return "设置或日期已变化";
          const beforeCost = board.costTotalCnt;
          const beforeSig = signature(board.gridMap);
          await send("mergebox_openbox", { ...activity, pos });
          board = await readBoard();
          const afterKeys = await readKeys();
          keys = afterKeys;
          const costAdvanced =
            beforeCost !== undefined && board.costTotalCnt === beforeCost + 1;
          const boardChanged = signature(board.gridMap) !== beforeSig;
          if (afterKeys !== left - 1 || (!costAdvanced && !boardChanged))
            throw new Error("Box opening not confirmed");
          confirm();
        });
        continue;
      }
    }

    break;
  }
}
