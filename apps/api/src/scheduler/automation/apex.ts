import { z } from "zod";
import type { ApexProductKey } from "@xyzw/contracts";
import {
  counts,
  flags,
  id,
  numericId,
  reward,
  table,
  uint,
} from "../../config/gameRules.js";
import { midnight, slashDate, dayNumber } from "../../core/gameCalendar.js";
import { check, expense, quantity, skip, type Inspect, type Plan } from "./inspect.js";

const stamp = z.union([uint, z.string().regex(/^\d{4,8}$/)]).transform(String);
const base = z.object({
  roleId: numericId,
  resetTime: z.object({
    day: stamp,
    week: stamp.optional(),
    month: stamp.optional(),
    season: id,
  }),
});
const event = z.object({
  id,
  season: id,
  startDate: slashDate,
  endDate: slashDate,
});
const task = z.object({
  id: id.max(7),
  ApexTaskType: id,
  ResetTimeType: z.literal(2),
  completeValue: id,
});
const slot = z.object({
  id,
  season: id,
  ApexStage: id,
  round: id,
  endDate: z.union([slashDate, z.literal("")]).optional(),
  serverDate: slashDate,
  endTime: uint.max(86400),
});
const product = z.object({
  id,
  buyPrice: z.tuple([reward]),
  buyReward: z.tuple([reward]),
  ResetTimeType: z.literal(3),
  limitNum: id,
});
const teamId = z.string().regex(/^[a-zA-Z0-9:-][a-zA-Z0-9_:-]{0,127}$/);
const teams = z
  .array(teamId)
  .max(64)
  .refine((ids) => new Set(ids).size === ids.length);
const bets = z.object({
  guessMap: z.record(z.string().regex(/^\d{1,4}$/), teams),
  guessClaimMap: z.record(
    z.string().regex(/^\d{1,4}$/),
    z.record(z.string().max(128), z.boolean()),
  ),
});
const opponent = z.object({ teamId, isWin: z.boolean().optional() });
const matchPage = z.object({
  apexGuessList: z.array(z.tuple([opponent, opponent])).max(32),
  last: z.boolean().optional(),
});

// A false flag alone does not establish a win. Check the actual results of
// the selected teams, never using our own guess or a different round as proof.
async function winningPicks(
  ctx: Inspect,
  scheduleId: number,
  pending: string[],
) {
  const seen = new Set<string>();
  const winners = new Set<string>();
  let idx = 0;
  for (let page = 0; page < 8 && idx < 32; page++) {
    const { apexGuessList, last } = matchPage.parse(
      await ctx.read("apex_getguesslist", { scheduleId, idx }),
    );
    if (!apexGuessList.length) break;
    idx += apexGuessList.length;
    check(idx <= 32);
    for (const [a, b] of apexGuessList) {
      check(
        a.teamId !== b.teamId && !seen.has(a.teamId) && !seen.has(b.teamId),
      );
      seen.add(a.teamId);
      seen.add(b.teamId);
      check(!(a.isWin && b.isWin));
      if (a.isWin) winners.add(a.teamId);
      if (b.isWin) winners.add(b.teamId);
    }
    if (last !== false || pending.every((key) => seen.has(key))) break;
  }
  return pending.filter((key) => winners.has(key));
}

async function state(ctx: Inspect) {
  const { apexRoleInfo: raw } = z
    .object({ apexRoleInfo: z.unknown() })
    .parse(await ctx.read("apex_getroleinfo"));
  const { roleId, resetTime } = base.parse(raw);
  check(roleId === ctx.role.roleId && resetTime.day === ctx.day);
  const rules = await ctx.rules();
  const seasons = table(rules.ApexSeasonConf, event, 32).filter(
    (s) => s.startDate <= ctx.date && s.endDate >= ctx.date,
  );
  check(seasons.length === 1 && seasons[0]?.season === resetTime.season);
  return { raw, resetTime, rules };
}
type Key =
  | "event.apexClaimTask"
  | "event.apexClaimBet"
  | "event.apexShopEnable"
  | ApexProductKey;
const products = {
  "event.apexShopCookie": [1, 15001, 1000, 20, 25],
  "event.apexShopFruit": [2, 15002, 20, 20, 75],
  "event.apexShopMirror": [3, 30003, 1, 1500, 1],
} as const;
export async function apexPlan(ctx: Inspect, key: Key): Promise<Plan> {
  const { raw, resetTime, rules } = await state(ctx);
  if (key === "event.apexClaimTask") {
    check(resetTime.week === dayNumber(ctx.week));
    const { taskProgress, taskClaimedMap } = z
      .object({ taskProgress: counts, taskClaimedMap: flags })
      .parse(raw);
    const pending = table(rules.ApexTaskConf, task, 7).find(
      (row) =>
        (taskProgress[row.ApexTaskType] ?? 0) >= row.completeValue &&
        !taskClaimedMap[row.id],
    );
    if (!pending) return skip("本周没有已达标且未领的逐鹿任务");
    const confId = pending.id;
    return {
      reason: "逐鹿任务已达标，领取第 " + confId + " 档",
      work: {
        command: "apex_taskclaim",
        payload: { confId },
        verify: async (after) => {
          const s = await state(after);
          return (
            s.resetTime.week === resetTime.week &&
            s.resetTime.season === resetTime.season &&
            !!z.object({ taskClaimedMap: flags }).parse(s.raw).taskClaimedMap[
              confId
            ]
          );
        },
      },
    };
  }
  if (key === "event.apexClaimBet") {
    const { guessMap, guessClaimMap } = bets.parse(raw);
    const list = table(rules.ApexScheduleConf, slot, 1024);
    let expired = 0;
    for (const row of list) {
      if (
        row.season !== resetTime.season ||
        row.ApexStage < 4 ||
        row.ApexStage > 10 ||
        row.id > 312 ||
        midnight(row.serverDate) + row.endTime * 1000 > ctx.now
      )
        continue;
      const claimed = guessClaimMap[row.id];
      if (!claimed) continue;
      const teams = Object.keys(claimed).filter((k) => !k.startsWith("_"));
      const pending = teams.filter((k) => claimed[k] === false);
      if (!pending.length) continue;
      // Only the final of each round carries its administrative cutoff.
      // Guess history includes closed rounds of the same season.
      const finals = list.filter(
        (s) =>
          s.season === row.season &&
          s.round === row.round &&
          s.ApexStage === 10,
      );
      const final = finals[0];
      check(
        finals.length === 1 &&
          final?.endDate &&
          final.endDate >= final.serverDate &&
          final.serverDate >= row.serverDate,
      );
      const validUntil = midnight(final.endDate) + 86400000;
      if (ctx.now >= validUntil) {
        expired++;
        continue;
      }
      check(
        teams.length <= 64 &&
          pending.length <= 32 &&
          teams.every((key) => guessMap[row.id]?.includes(key)),
      );
      const ids = await winningPicks(ctx, row.id, pending);
      if (!ids.length) continue;
      return {
        reason: "本期已结算场次有核实猜中的未领奖队伍",
        work: {
          command: "apex_guessclaim",
          validUntil,
          payload: { scheduleId: row.id, teamId: "" },
          verify: async (after) => {
            const s = await state(after);
            const next = bets.parse(s.raw).guessClaimMap[row.id];
            return (
              s.resetTime.season === resetTime.season &&
              ids.every((k) => next?.[k] === true)
            );
          },
        },
      };
    }
    return skip(
      expired
        ? `已排除 ${expired} 个超过截止日的竞猜场次，当前无可核实的奖励`
        : "没有可核实的已结算竞猜奖励",
    );
  }
  check(
    resetTime.month === ctx.day.slice(0, 4) ||
      resetTime.month === ctx.day.slice(0, 4) + "01",
  );
  const { buyRecord } = z.object({ buyRecord: counts }).parse(raw);
  const list = table(rules.ApexShopConf, product, 64);
  if (key === "event.apexShopEnable") {
    if (!Object.keys(products).some((k) => ctx.values[k as ApexProductKey]))
      return skip("尚未选择逐鹿商店商品");
    return { gate: true, reason: "商店周期及限购记录已核对，按商品分别授权" };
  }
  const [shopId, itemId, amount, price, limit] = products[key];
  const row = list.find((r) => r.id === shopId);
  check(
    row &&
      row.buyPrice[0].itemId === 16002 &&
      row.buyPrice[0].value === price &&
      row.buyReward[0].itemId === itemId &&
      row.buyReward[0].value === amount &&
      row.limitNum === limit,
  );
  const used = buyRecord[shopId] ?? 0;
  if (used >= limit) return skip("本月已达逐鹿商店兑换上限");
  if (ctx.role.items && !Object.hasOwn(ctx.role.items, 16002))
    return skip("背包中未找到盐山金币，已跳过兑换");
  const cost = expense(ctx.role, 16002, price);
  return {
    reason: "核对商品与盐山金币后兑换一份",
    expense: cost,
    work: {
      command: "apex_buy",
      fingerprint: JSON.stringify([used, resetTime]),
      payload: { shopId, buyCnt: 1 },
      verify: async (after) => {
        const s = await state(after);
        return (
          s.resetTime.month === resetTime.month &&
          s.resetTime.season === resetTime.season &&
          z.object({ buyRecord: counts }).parse(s.raw).buyRecord[shopId] ===
            used + 1 &&
          quantity(after.role, 16002) === cost.balance - price
        );
      },
    },
  };
}
