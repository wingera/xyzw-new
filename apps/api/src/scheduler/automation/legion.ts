import { z } from "zod";
import { id, numericId, table, uint } from "../../config/gameRules.js";
import { midnight, slashDate } from "../../core/gameCalendar.js";
import {
  check,
  expense,
  quantity,
  requireEvidence,
  skip,
  type Inspect,
  type Plan,
} from "./inspect.js";

const divisions = z.array(id).max(16).optional();
const war = z.object({
  id,
  season: id,
  legionWarType: id,
  serverDate: slashDate,
  secondLegionWarType: divisions,
  thirdLegionWarType_1: divisions,
  thirdLegionWarType_2: divisions,
  thirdLegionWarType_3: divisions,
  thirdLegionWarType_4: divisions,
  thirdLegionWarType_5: divisions,
});
const majorEvents = z.object({
  success: z.literal(true).optional(),
  warType: id,
  legionRankList: z
    .array(z.object({ id: numericId }))
    .max(1000)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
});
const final = z.object({ id, seasonLegionWarType: id, serverDate: slashDate });
const start = z.object({ firstMonthDate: slashDate });
export async function calendar(ctx: Inspect) {
  const tables = await ctx.rules();
  const { firstMonthDate } = start.parse(
    await ctx.read("role_getfirstmonthdate"),
  );
  const rows = table(tables.LegionScheduleConf, war, 1024);
  const months = rows.filter(
    (r) => r.legionWarType === 2 && r.serverDate >= firstMonthDate,
  );
  check(
    months.length &&
      months.every(
        (r, i) => i === 0 || months[i - 1]!.serverDate < r.serverDate,
      ),
  );
  const last = new Map<number, string>();
  for (const row of rows)
    if ((last.get(row.season) ?? "") < row.serverDate)
      last.set(row.season, row.serverDate);
  const season =
    Math.min(
      ...[...last].filter(([, date]) => date >= ctx.date).map(([n]) => n),
    ) -
    months[0]!.season +
    1;
  check(Number.isSafeInteger(season) && season >= 1);
  return { months, season };
}
async function majorEvent(ctx: Inspect): Promise<Plan> {
  const tables = await ctx.rules();
  const { months } = await calendar(ctx);
  const finals = table(tables.SeasonLegionScheduleConf, final, 256).filter(
    (row) => [32, 39].includes(row.seasonLegionWarType),
  );
  const stats = requireEvidence(ctx.role.statistics);
  // A previous day's completed event is safe even when today's battle clock is unknown.
  for (const [index, month] of [...months.entries()].reverse()) {
    const replacements = finals.filter(
      (t) =>
        index >= 6 && t.serverDate.slice(0, 7) === month.serverDate.slice(0, 7),
    );
    check(replacements.length <= 1);
    const date = replacements[0]?.serverDate ?? month.serverDate;
    if (
      midnight(date) >= ctx.midnight ||
      ctx.midnight - midnight(date) > 62 * 86400000
    )
      continue;
    const key = "war:rank:reward:" + date;
    if (uint.parse(stats[key] ?? 0) > 0) continue;
    const rawEvents = z
      .record(z.string(), z.unknown())
      .parse(await ctx.read("legionwar_getmajoreventslist", { date }));
    if (Object.keys(rawEvents).length === 0) continue;
    // Ordinary months can report the division (e.g. 21) instead of type 2.
    // A season final has its own date and type, never borrow a monthly division.
    const data = majorEvents.parse(rawEvents);
    const allowed = replacements[0]
      ? [replacements[0].seasonLegionWarType]
      : [
          month.legionWarType,
          ...(month.secondLegionWarType ?? []),
          ...(month.thirdLegionWarType_1 ?? []),
          ...(month.thirdLegionWarType_2 ?? []),
          ...(month.thirdLegionWarType_3 ?? []),
          ...(month.thirdLegionWarType_4 ?? []),
          ...(month.thirdLegionWarType_5 ?? []),
        ];
    check(allowed.includes(data.warType));
    if (data.legionRankList.length === 0) continue;
    return {
      reason: "领取已结束且有排名的大事件礼包 " + date,
      work: {
        command: "legion_claimwarrankreward",
        payload: { date },
        verify: (after) => id.safeParse(after.role.statistics?.[key]).success,
      },
    };
  }
  return skip("最近已结束的月赛没有待领大事件礼包");
}
const guess = z.object({
  id: numericId,
  myTotalCnt: uint,
  legionWarType: z.literal(2).optional(),
});
const entries = z
  .array(guess)
  .max(1000)
  .refine((s) => new Set(s.map((x) => x.id)).size === s.length);
async function cheers(ctx: Inspect) {
  return z
    .object({ warType: z.literal(2), guessLegionList: entries })
    .parse(await ctx.read("warguess_getguessinfo")).guessLegionList;
}
async function cheer(ctx: Inspect): Promise<Plan> {
  if (!ctx.cheerLegionId) return skip("需明确指定要助威的月赛军团");
  const target = ctx.cheerLegionId;
  const rules = await ctx.rules();
  const { legionWarWarmTime, betLimit } = z
    .object({
      legionWarWarmTime: id.max(3600),
      monthMatchBetCoin: z.object({
        type: z.literal(3),
        itemId: z.literal(1025),
      }),
      betLimit: z.tuple([z.object({ type: z.literal(1), value: id })]),
    })
    .parse(rules.ConstantConf);
  const end = ctx.midnight + (72000 - legionWarWarmTime) * 1000;
  if (ctx.now >= end || requireEvidence(ctx.role.levelId) < betLimit[0].value)
    return skip("已进入月赛准备阶段或主线未达标");
  const { months, season } = await calendar(ctx);
  if (
    !months.some((r) => r.serverDate === ctx.date) ||
    (season >= 7 &&
      table(rules.SeasonLegionScheduleConf, final, 256).some(
        (r) => r.serverDate.slice(0, 7) === ctx.date.slice(0, 7),
      ))
  )
    return skip("非普通月赛助威日");
  const { list } = z
    .object({ warType: z.literal(2), list: entries })
    .parse(await ctx.read("warguess_getrank", { bfId: "" }));
  if (!list.some((r) => r.id === target))
    return skip("当前月赛没有已指定的军团");
  if (
    list.some((r) => r.myTotalCnt > 0) ||
    (await cheers(ctx)).some((r) => r.myTotalCnt > 0)
  )
    return skip("本场已有助威记录");
  const cost = expense(ctx.role, 1025, 1);
  return {
    reason: "使用一个拍手器为指定军团助威",
    expense: cost,
    legionId: target,
    work: {
      command: "warguess_startguess",
      payload: { legionId: id.parse(Number(target)), guessCoin: 1 },
      validUntil: end,
      verify: async (after) =>
        quantity(after.role, 1025) === cost.balance - 1 &&
        (await cheers(after)).find((r) => r.id === target)?.myTotalCnt === 1,
    },
  };
}
export function legionPlan(
  ctx: Inspect,
  key: "club.bigEventGift" | "club.monthlyCheer",
) {
  return key === "club.bigEventGift" ? majorEvent(ctx) : cheer(ctx);
}
