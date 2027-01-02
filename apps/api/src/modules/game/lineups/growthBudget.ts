import type { GameOperationReady, TeamSnapshot } from "@xyzw/contracts";
import { growthOf, operationHero } from "@xyzw/protocol";
import { ApiError } from "../../../core/errors.js";
import type { Send } from "../../../core/gameCommand.js";
import type { LineupObservation } from "../lineupAssets.js";
import { stale } from "../lineupReview.js";
import { lineupGrowthBudget, type GrowthDelta } from "../operations/growth.js";
import { Blocked } from "../operations/inspection.js";
import {
  operationVersion,
  type OperationRulesLoader,
} from "../operations/rules.js";

export type GrowthBudget = {
  gold: number;
  stones: number;
  version: string | null;
};

export async function quoteGrowth(
  saved: TeamSnapshot,
  obs: LineupObservation,
  origins: ReadonlyMap<number, number>,
  send: Send,
  load: OperationRulesLoader,
): Promise<GrowthBudget> {
  const deltas: GrowthDelta[] = [];
  try {
    for (const h of saved.heroes) {
      if (!h.growth) continue;
      if (!obs.actor) throw stale("无法核对武将成长，已停止恢复");
      const source = origins.get(h.heroId) ?? h.heroId;
      const before = growthOf(operationHero(obs.actor, source));
      if (before.level !== h.growth.level || before.order !== h.growth.order) {
        if (!h.gearFingerprint || source !== h.heroId)
          throw stale("无损替换无法恢复目标成长，已停止，不会自动升级");
        deltas.push({ before, target: h.growth });
      }
    }
    if (!deltas.length || !obs.actor)
      return { gold: 0, stones: 0, version: null };
    const version = await operationVersion("hero.setLevels", send);
    const rules = await load("hero.setLevels", version);
    const cost = lineupGrowthBudget(obs.actor, deltas, rules);
    return { ...cost, version };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof Blocked) throw stale(error.message);
    throw stale("无法核实武将调级费用或库存，已停止恢复");
  }
}

// A later write may cost less than previewed, but never more. Check each
// currency separately and do not fund upgrades from a hypothetical refund.
export function reserveGrowth(budget: GrowthBudget, quote: GameOperationReady) {
  if (
    quote.operation.kind !== "hero.setLevels" &&
    quote.operation.kind !== "hero.upgradeOrder"
  )
    return;
  if (quote.configVersion !== budget.version)
    throw stale("调级条件已变化，请重新预览");
  for (const cost of quote.costs) {
    const key =
      cost.currency === "gold"
        ? "gold"
        : cost.currency === "item" && cost.itemId === 1003
          ? "stones"
          : null;
    if (!key || cost.amount > budget[key])
      throw stale("调级费用超出预览，请重新核对阵容");
    budget[key] -= cost.amount;
  }
}
