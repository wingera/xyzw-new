import { z } from "zod";
import type { GameOperation } from "@xyzw/contracts";
import {
  operationLegion,
  operationParticipants,
  parseMergeGrid,
  parseOperationBoard,
  parseOperationTower,
  parseRewardPool,
  type RoleOperationRequest,
} from "@xyzw/protocol";
import type { Send } from "../../../core/gameCommand.js";
import {
  Blocked,
  eligible,
  requireState,
  type Inspection,
} from "./inspection.js";
import {
  natural,
  positive,
  one,
  rows,
  rule,
  RulesUnavailable,
} from "./rules.js";
import { dayNumber, weekStart, slashDate, midnight } from "../../../core/gameCalendar.js";

const clubSeason = z.object({
  id: positive,
  startDate: slashDate,
  endDate: slashDate,
});
const chest = z.object({
  id: positive,
  changeCost: z.object({
    type: z.literal(3),
    itemId: positive,
    value: positive,
  }),
});
const season = z.object({
  id: positive,
  evoTowerStart: positive,
  evoTowerEnd: positive,
});
const task = z.object({
  Id: positive,
  evoTowerTaskGroup: z.int(),
  evoTowerTaskType: z.int(),
  taskPara: positive,
});
const privilege = z.object({ Id: positive, memberNeed: positive });
const progression = z.object({
  id: positive,
  actId: positive,
  costNum: positive,
});
const mergeUnlock = z.object({
  id: positive,
  actId: positive,
  mergeItemId: positive,
});
const tier = z.object({
  mergeItemId: positive,
  groupId: positive,
  nextLevelMergeItemId: natural,
});
const enabled = (value: number | boolean | undefined) =>
  value === true || (typeof value === "number" && value > 0);
function active<T>(matches: T[]) {
  if (!matches.length)
    throw new Blocked("outside_window", "当前不在配置表所列的活动时间内");
  return one(matches);
}
function towerWindow(ctx: Inspection) {
  const current = active(
    rows(ctx.rules.EvoTowerScheduleConf, season).filter(
      (r) =>
        r.evoTowerStart * 1000 <= ctx.now &&
        ctx.now < (r.evoTowerEnd + 1) * 1000,
    ),
  );
  ctx.pin(current.id, current.evoTowerStart, current.evoTowerEnd);
  ctx.until((current.evoTowerEnd + 1) * 1000);
}
type EventOp = Extract<
  GameOperation,
  {
    kind:
      | "camp.replaceReward"
      | "tower.buyEnergy"
      | "tower.claimTask"
      | "tower.claimPrivilege"
      | "merge.auto"
      | "merge.claimCost";
  }
>;
export async function eventOperation(
  ctx: Inspection,
  op: EventOp,
  send: Send,
): Promise<RoleOperationRequest> {
  const { actor, rules, after } = ctx;
  if (op.kind === "camp.replaceReward") {
    const date = ctx.date.replaceAll("-", "/");
    const schedule = active(
      rows(rules.ClubWarScheduleConf, clubSeason).filter(
        (r) => r.startDate <= date && date <= r.endDate,
      ),
    );
    const legion = operationLegion(actor);
    const pool = parseRewardPool(
      await send("club_getinfo"),
      actor.roleId,
      legion,
    );
    requireState(
      pool.phase === dayNumber(weekStart(ctx.now)),
      "当前奖池不属于本周营地",
    );
    const prize = pool.rewards[op.index];
    requireState(prize, "所选奖池格不存在");
    ctx.pin(
      schedule.id,
      legion,
      pool.phase,
      pool.boxId,
      pool.rewards.filter((_, i) => i !== op.index),
    );
    ctx.until(midnight(schedule.endDate) + 86400000);
    const { changeCost } = rule(rules.ClubWarChestConf, pool.boxId, chest);
    const { chestItemId } = z
      .object({ chestItemId: z.literal(41004) })
      .parse(rules.ClubWarConstantConf);
    requireState(changeCost.itemId === chestItemId);
    ctx.cost("item", chestItemId, changeCost.value);
    ctx.change(
      "camp.reward." + op.index,
      "第 " + (op.index + 1) + " 格奖励（类型/物品/数量）",
      [prize.type, prize.itemId, prize.quantity].join("/"),
      null,
    );
    return { command: "club_replacereward", payload: { rewardIdx: op.index } };
  }
  towerWindow(ctx);
  if (op.kind === "merge.auto" || op.kind === "merge.claimCost") {
    const board = parseOperationBoard(
      await send("mergebox_getinfo", { actType: 1 }),
      actor.roleId,
    );
    const unlock = rule(rules.ActMergeProgressConf, 251212207, mergeUnlock);
    requireState(
      unlock.mergeItemId === 8 &&
        (board.actId === undefined || board.actId === unlock.actId),
    );
    ctx.pin(unlock.actId);
    if (op.kind === "merge.claimCost") {
      const current = natural.parse(board.costClaimCnt),
        total = natural.parse(board.costTotalCnt);
      const stages = rows(rules.ActMergeItemCostProgressConf, progression)
        .filter((r) => r.actId === unlock.actId)
        .map((r) => r.costNum)
        .sort((a, b) => a - b);
      if (!stages.length || new Set(stages).size !== stages.length)
        throw new RulesUnavailable();
      requireState(
        (current === 0 || stages.includes(current)) && current <= total,
      );
      const next = stages.find((n) => n > current);
      if (!after)
        eligible(
          next !== undefined && total >= next,
          "尚未达到下一个累计开箱档位",
        );
      ctx.pin(total);
      ctx.change("merge.claimed", "已领累计开箱档位", current, next ?? null);
      return { command: "mergebox_claimcostprogress", payload: { actType: 1 } };
    }
    eligible(enabled(board.taskMap?.[unlock.id]), "当前尚未解锁官方一键合成");
    const cells = parseMergeGrid(board.gridMap);
    const tiers = rows(rules.ActMergeItemConf, tier, "mergeItemId").filter(
      (r) => r.groupId === 1,
    );
    const chain = new Map(
      tiers.map((r) => [r.mergeItemId, r.nextLevelMergeItemId]),
    );
    requireState(
      tiers.length === 12 &&
        tiers.every(
          (r) =>
            r.mergeItemId <= 12 &&
            r.nextLevelMergeItemId ===
              (r.mergeItemId === 12 ? 0 : r.mergeItemId + 1),
        ),
    );
    const pieces = cells.filter(
      (c) => c.gridType === 2 && !c.isLock && chain.has(c.gridItemId),
    );
    const ids = pieces
      .filter((c) => chain.get(c.gridItemId)! > 0)
      .map((c) => c.gridItemId);
    if (!after)
      eligible(ids.length > new Set(ids).size, "没有可合成的同级未锁定道具");
    // A normal merge halves the piece count for a pair, but conserves its
    // combined units. Locked tiles and box counters must not be consumed.
    ctx.pin(
      natural.parse(board.costTotalCnt),
      cells.filter((c) => c.isLock || c.gridType === 1),
      pieces.reduce((n, c) => n + 2 ** (c.gridItemId - 1), 0),
    );
    ctx.watch(cells);
    ctx.change("merge.pieces", "主合成道具件数", pieces.length, null);
    return { command: "mergebox_automergeitem", payload: { actType: 1 } };
  }
  const tower = parseOperationTower(
    await send("evotower_getinfo"),
    actor.roleId,
  );
  if (op.kind === "tower.buyEnergy") {
    const { evoTowerEnergyPrice } = z
      .object({ evoTowerEnergyPrice: positive })
      .parse(rules.ConstantConf);
    const energy = natural.parse(tower.energy);
    ctx.cost("diamond", null, op.energy * evoTowerEnergyPrice);
    ctx.change(
      "tower.energy",
      "怪异塔体力",
      energy,
      natural.parse(energy + op.energy),
    );
    return { command: "evotower_buyenergy", payload: { energy: op.energy } };
  }
  if (op.kind === "tower.claimTask") {
    const today = dayNumber(ctx.now);
    const row = one(
      rows(rules.EvoTowerTaskConf, task, "Id").filter(
        (r) => r.Id === op.taskId,
      ),
    );
    requireState(row.evoTowerTaskGroup === 1 && row.evoTowerTaskType === 1);
    const count = natural.parse(tower.taskMap?.[today]?.[op.taskId]);
    requireState(
      tower.taskClaimMap &&
        (tower.taskClaimMap[today] ||
          Object.keys(tower.taskClaimMap).length === 0),
      "缺少当日挑战奖励记录",
    );
    const claimed = enabled(tower.taskClaimMap[today]?.[op.taskId]);
    if (!after)
      eligible(
        count >= row.taskPara && !claimed,
        "今日挑战进度不足或本档已领取",
      );
    ctx.watch(count, row.taskPara);
    ctx.change(
      "tower.task." + op.taskId,
      "当日挑战奖励领取标记",
      Number(claimed),
      1,
    );
    return { command: "evotower_claimtask", payload: { taskId: op.taskId } };
  }
  const legion = operationLegion(actor);
  const thresholds = rows(rules.EvoTowerClubPrivilegeConf, privilege, "Id", 32);
  const claimed = tower.legionPrivilege;
  requireState(
    claimed &&
      thresholds.every(
        (r, i) =>
          r.Id === i + 1 &&
          (!i || thresholds[i - 1]!.memberNeed < r.memberNeed),
      ),
  );
  const level = Object.keys(claimed)
    .filter((k) => enabled(claimed[k]))
    .map(Number)
    .sort((a, b) => a - b);
  requireState(
    level.length <= thresholds.length && level.every((n, i) => n === i + 1),
  );
  ctx.pin(legion);
  if (!after) {
    const next = thresholds[level.length];
    eligible(next, "军团权限已经全部领取");
    const count = operationParticipants(
      await send("evotower_getlegionjoinmembers"),
      legion,
    );
    eligible(count >= next.memberNeed, "本轮参与人数尚未达到下一档");
    ctx.watch(count, next.memberNeed);
  }
  ctx.change("tower.privilege", "军团权限等级", level.length, level.length + 1);
  return { command: "evotower_claimlegionprivilege", payload: {} };
}
