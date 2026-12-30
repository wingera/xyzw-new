import { z } from "zod";
import type { GameOperation, TeamSnapshot } from "@xyzw/contracts";
import {
  activeHeroes,
  gearIdentity,
  growthOf,
  lordLevel,
  operationHero,
  type OperationActor,
  type RoleOperationRequest,
} from "@xyzw/protocol";
import {
  eligible,
  checkBalance,
  fingerprint,
  requireState,
  type Inspection,
} from "./inspection.js";
import {
  natural,
  one,
  positive,
  rows,
  rule,
  RulesUnavailable,
  type OperationRules,
} from "./rules.js";

const orderRow = z.object({
  id: natural.max(19),
  heroLv: positive.max(6000),
  orderSpend: positive,
});
const levelRow = z.object({ id: positive.max(6000), LvSpend: positive });
const book = z.object({
  id: positive,
  heroId: positive,
  star: z.array(natural).min(1).max(100),
});
const stone = z.object({ heroOrderItemId: z.literal(1003) });
const limit = positive.max(100);
const heroStarFacts = z.object({
  color: positive.max(32),
  heroFragmentId: positive,
  maxStar: limit,
});
const starRules = z.object({
  id: positive.max(32),
  starSpend: z.array(positive).min(1).max(100),
});
const heroStarRule = heroStarFacts
  .omit({ maxStar: true })
  .extend({ id: positive, star: limit });

function orders(ctx: Pick<Inspection, "rules">) {
  const result = rows(ctx.rules.HeroOrder, orderRow, "id", 20);
  if (
    result.some(
      (r, i) => r.id !== i || (i && result[i - 1]!.heroLv >= r.heroLv),
    )
  )
    throw new RulesUnavailable();
  return result;
}
function goldFor(ctx: Pick<Inspection, "rules">, from: number, to: number) {
  let amount = 0;
  for (let level = from; level < to; level++)
    amount += rule(ctx.rules.HeroLvSpend, level, levelRow).LvSpend;
  return natural.parse(amount);
}
function stonesFor(tiers: ReturnType<typeof orders>, from: number, to: number) {
  if (!tiers[from] || !tiers[to]) throw new RulesUnavailable();
  let amount = 0;
  for (let i = from; i < to; i++) amount += tiers[i]!.orderSpend;
  return natural.parse(amount);
}

type GrowthState = NonNullable<TeamSnapshot["heroes"][number]["growth"]>;
export type GrowthDelta = { before: GrowthState; target: GrowthState };

// Count the whole lineup before changing any slot. Never budget a future
// refund or assume that a benched hero will gain levels on deployment.
export function lineupGrowthBudget(
  actor: OperationActor,
  deltas: GrowthDelta[],
  rules: OperationRules,
) {
  const tiers = orders({ rules });
  const cap = lordLevel(actor);
  let gold = 0,
    stones = 0;
  for (const { before, target } of deltas) {
    eligible(target.level <= cap, "目标等级超过主公等级");
    const reset = target.level === before.level && target.order < before.order;
    const from = reset ? { level: 1, order: 0 } : before;
    const tier = tiers.find((r) => r.heroLv >= target.level);
    if (!tier || !tiers[target.order] || target.order < tier.id)
      throw new RulesUnavailable();
    gold += goldFor({ rules }, from.level, target.level);
    stones += stonesFor(tiers, from.order, target.order);
  }
  if (gold) checkBalance(actor, "gold", null, gold);
  if (stones)
    checkBalance(
      actor,
      "item",
      stone.parse(rules.ConstantConf).heroOrderItemId,
      stones,
    );
  return { gold, stones };
}
function team(ctx: Inspection) {
  const active = activeHeroes(ctx.actor);
  ctx.pin(active);
  return new Set(Object.values(active));
}
function levelChanges(
  ctx: Inspection,
  heroId: number,
  level: number,
  order: number,
) {
  const now = growthOf(operationHero(ctx.actor, heroId));
  ctx.change(
    "hero." + heroId + ".level",
    "武将 " + heroId + " 等级",
    now.level,
    level,
  );
  ctx.change(
    "hero." + heroId + ".order",
    "武将 " + heroId + " 阶数",
    now.order,
    order,
  );
}
type Growth = Extract<
  GameOperation,
  {
    kind:
      | "book.upgrade"
      | "hero.setLevels"
      | "hero.exchange"
      | "hero.upgradeLevel"
      | "hero.upgradeOrder"
      | "hero.upgradeStar"
      | "hero.rebirth";
  }
>;
export function growthOperation(
  ctx: Inspection,
  op: Growth,
): RoleOperationRequest {
  const { actor, after } = ctx;
  if (op.kind === "hero.setLevels") {
    const active = team(ctx);
    const cap = lordLevel(actor);
    const tiers = orders(ctx);
    let gold = 0,
      stones = 0;
    const directions = new Set<number>();
    const levelMap: Record<string, number> = {};
    for (const { heroId, level } of op.levels) {
      const h = operationHero(actor, heroId);
      const before = growthOf(h);
      if (!after) {
        eligible(active.has(heroId), "批量调级只允许当前在阵武将");
        eligible(level <= cap, "目标等级超过主公等级");
        eligible(level !== before.level, "请去掉等级无需变化的武将");
        directions.add(Math.sign(level - before.level));
      }
      const target = tiers.find((r) => r.heroLv >= level);
      if (!target || !tiers[before.order]) throw new RulesUnavailable();
      levelChanges(ctx, heroId, level, target.id);
      if (!after) {
        gold += goldFor(ctx, before.level, level);
        stones += stonesFor(tiers, before.order, target.id);
        ctx.watch(heroId, gearIdentity(h));
      }
      levelMap[heroId] = level;
    }
    if (!after) {
      eligible(
        directions.size === 1,
        "升降级需分开预览和确认，不能依赖未确认的返还资源",
      );
      ctx.watch(cap);
      ctx.cost("gold", null, gold);
      if (stones)
        ctx.cost(
          "item",
          stone.parse(ctx.rules.ConstantConf).heroOrderItemId,
          stones,
        );
    }
    return { command: "hero_batchsetlevel", payload: { levelMap } };
  }
  const { heroId } = op;
  const h = operationHero(actor, heroId);
  if (op.kind === "book.upgrade") {
    const current = z.int().min(-1).parse(h.bookStar);
    const star = natural.parse(h.star);
    if (!after) {
      const row = one(
        rows(ctx.rules.BookConf, book).filter((r) => r.heroId === heroId),
      );
      eligible(
        star > current && current + 1 < row.star.length,
        "武将星级不足或图鉴已达到本版上限",
      );
      ctx.watch(star, row.star[current + 1]);
    }
    ctx.change("book.star", "图鉴星级", current, current + 1);
    return { command: "book_upgrade", payload: { heroId } };
  }
  if (op.kind === "hero.upgradeStar") {
    const star = natural.parse(h.star);
    const live = heroStarFacts.partial().parse(h);
    const config = ctx.rules.HeroConf;
    const facts = config
      ? (() => {
          const {
            star: maxStar,
            color,
            heroFragmentId,
          } = rule(config, heroId, heroStarRule);
          return { maxStar, color, heroFragmentId };
        })()
      : heroStarFacts.safeParse(live).data;
    requireState(facts, "无法核实该武将的颜色、碎片编号和升星上限");
    for (const key of ["color", "heroFragmentId", "maxStar"] as const)
      requireState(
        live[key] === undefined || live[key] === facts[key],
        "游戏档案的武将升星条件与当前版本不一致",
      );
    ctx.pin(heroId, facts);
    requireState(star <= facts.maxStar);
    if (!after) {
      eligible(star < facts.maxStar, "该武将已达到本版星级上限");
      const { starSpend } = rule(
        ctx.rules.HeroStarSpend,
        facts.color,
        starRules,
      );
      if (starSpend.length < facts.maxStar) throw new RulesUnavailable();
      ctx.cost("item", facts.heroFragmentId, starSpend[star]!);
    }
    ctx.change("hero.star", "武将星级", star, star + 1);
    return { command: "hero_heroupgradestar", payload: { heroId } };
  }
  const before = growthOf(h);
  switch (op.kind) {
    case "hero.rebirth": {
      const active = team(ctx);
      if (!after) {
        eligible(
          !active.has(heroId) &&
            (h.battleTeamSlot === undefined || h.battleTeamSlot < 0),
          "重生前请先自行下阵该武将",
        );
        eligible(
          before.level > 1 || before.order > 0,
          "武将已经处于初始成长状态",
        );
        ctx.watch(gearIdentity(h), h.artifactId, h.pearlId);
      }
      levelChanges(ctx, heroId, 1, 0);
      return { command: "hero_rebirth", payload: { heroId } };
    }
    case "hero.exchange": {
      const other = operationHero(actor, op.targetHeroId);
      const dest = growthOf(other);
      levelChanges(ctx, heroId, dest.level, dest.order);
      levelChanges(ctx, op.targetHeroId, before.level, before.order);
      const left = gearIdentity(h),
        right = gearIdentity(other);
      requireState(left && right, "无法同时核实两名武将的装备");
      const a = fingerprint(left),
        b = fingerprint(right);
      ctx.change("exchange.first", "原武将装备特征", a, b);
      ctx.change("exchange.second", "目标武将装备特征", b, a);
      if (!after)
        ctx.watch(
          activeHeroes(actor),
          h.artifactId,
          other.artifactId,
          h.pearlId,
          other.pearlId,
        );
      return {
        command: "hero_exchange",
        payload: { heroId, targetHeroId: op.targetHeroId },
      };
    }
    case "hero.upgradeLevel": {
      const target = before.level + op.levels;
      if (!after) {
        const cap = lordLevel(actor);
        const tier = orders(ctx)[before.order];
        requireState(tier);
        eligible(
          target <= cap && target <= tier.heroLv,
          "超过当前主公或武将阶数允许的等级",
        );
        ctx.watch(cap, tier.heroLv);
        ctx.cost("gold", null, goldFor(ctx, before.level, target));
      }
      levelChanges(ctx, heroId, target, before.order);
      return {
        command: "hero_heroupgradelevel",
        payload: { heroId, upgradeNum: op.levels },
      };
    }
    case "hero.upgradeOrder": {
      if (!after) {
        const tiers = orders(ctx),
          tier = tiers[before.order];
        eligible(
          tier && tiers[before.order + 1] && before.level === tier.heroLv,
          "尚未达到升阶等级或已满阶",
        );
        ctx.cost(
          "item",
          stone.parse(ctx.rules.ConstantConf).heroOrderItemId,
          tier.orderSpend,
        );
      }
      levelChanges(ctx, heroId, before.level, before.order + 1);
      return { command: "hero_heroupgradeorder", payload: { heroId } };
    }
  }
}
