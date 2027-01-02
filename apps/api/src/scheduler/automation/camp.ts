import { z } from "zod";
import { flags, id, numericId, reward, table, uint } from "../../config/gameRules.js";
import { slashDate, dayNumber } from "../../core/gameCalendar.js";
import { check, expense, quantity, skip, type Inspect, type Plan } from "./inspect.js";
import { upgrade } from "./upgrade.js";

const current = z.object({
  club: z.object({ legionId: numericId, phase: z.string().regex(/^\d{6}$/) }),
  siege: z.object({ roleId: numericId }).loose(),
});
const schedule = z.object({ id, startDate: slashDate, endDate: slashDate });
const legion = z.object({
  id: numericId,
  members: z.record(
    z.string().regex(/^[1-9]\d{0,30}$/),
    z.object({
      roleId: numericId,
      job: id,
      power: z.union([
        uint,
        z.bigint().nonnegative(),
        z.string().regex(/^\d{1,30}$/),
      ]),
    }),
  ),
  statistics: z.object({ "week:sign:in": uint }),
  statisticsTime: z.object({ "week:sign:in": uint }),
});
async function readCamp(ctx: Inspect) {
  const state = current.parse(await ctx.read("club_getinfo"));
  check(
    state.siege.roleId === ctx.role.roleId &&
      state.club.legionId === numericId.parse(ctx.role.legionId),
  );
  return state;
}
const constants = z.object({ peopleNum: id, powerNum: id, signUpNum: id });
async function signup(ctx: Inspect): Promise<Plan> {
  const date = new Date(ctx.now + 28800000);
  if (date.getUTCDay() !== 0 || date.getUTCHours() < 20)
    return skip("报名限上海周日 20:00 至次日零点前");
  const { club } = await readCamp(ctx);
  const next = dayNumber(ctx.week + 7 * 86400000);
  if (club.phase === next) return skip("当前军团已完成下周报名");
  check(club.phase === dayNumber(ctx.week));
  const rules = await ctx.rules();
  const { peopleNum, powerNum, signUpNum } = constants.parse(
    rules.ClubWarConstantConf,
  );
  const info = z
    .object({ info: legion })
    .parse(await ctx.read("legion_getinfo")).info;
  const members = Object.entries(info.members);
  check(
    info.id === club.legionId &&
      members.length <= 200 &&
      members.every(([id, m]) => m.roleId === id),
  );
  if (![1, 2].includes(info.members[ctx.role.roleId]?.job ?? 0))
    return skip("仅团长或副团长可报名");
  const signedAt = info.statisticsTime["week:sign:in"] * 1000;
  if (
    members.length < peopleNum ||
    members.reduce((p, [, m]) => p + BigInt(m.power), 0n) < BigInt(powerNum) ||
    signedAt < ctx.week ||
    signedAt > ctx.now ||
    info.statistics["week:sign:in"] < signUpNum
  )
    return skip("军团人数、总战力或本周签到次数不足");
  z.object({ cnt: uint }).parse(await ctx.read("club_getsignupcnt"));
  return {
    reason: "已核实职位、人数、战力和本周签到",
    legionId: club.legionId,
    work: {
      command: "club_signup",
      verify: async (after) => {
        const actual = await readCamp(after);
        return (
          actual.club.legionId === club.legionId && actual.club.phase === next
        );
      },
    },
  };
}
const talent = z.object({
  level: uint,
  levelReward: flags,
  talentResetTime: id,
});
type Key =
  | "club.campSignup"
  | "club.campUpgradeReputation"
  | "club.campClaimReputationReward"
  | "club.campBonfireDraw";
export async function campPlan(ctx: Inspect, key: Key): Promise<Plan> {
  const rules = await ctx.rules();
  const seasons = table(rules.ClubWarScheduleConf, schedule, 128).filter(
    (r) => r.startDate <= ctx.date && r.endDate >= ctx.date,
  );
  if (!seasons.length) return skip("不在已核实的营地赛季内");
  check(seasons.length === 1);
  if (key === "club.campSignup") return signup(ctx);
  const state = await readCamp(ctx);
  const sameCamp = async (after: Inspect) => {
    const next = await readCamp(after);
    check(
      next.club.legionId === state.club.legionId &&
        next.club.phase === state.club.phase,
    );
    return next.siege;
  };
  if (key === "club.campBonfireDraw") {
    const chest = z.object({
      boxId: id,
      poolRewards: z.array(z.unknown()).max(100),
    });
    const { boxId } = chest.parse(state.siege);
    const row = table(
      rules.ClubWarChestConf,
      z.object({ id, drawCost: reward }),
      128,
    ).find((r) => r.id === boxId);
    check(
      row &&
        row.drawCost.itemId === 41004 &&
        row.drawCost.value === 10 &&
        z
          .object({ chestItemId: z.literal(41004) })
          .safeParse(rules.ClubWarConstantConf).success,
    );
    if (ctx.role.items && !Object.hasOwn(ctx.role.items, 41004))
      return skip("背包中没有篝火抽奖材料，已跳过抽奖");
    const cost = expense(ctx.role, 41004, row.drawCost.value);
    return {
      reason: "仅进行一次篝火抽奖，不替换奖品",
      expense: cost,
      work: {
        command: "club_draw",
        fingerprint: JSON.stringify([state.club, boxId]),
        verify: async (after) => {
          const next = chest.parse(await sameCamp(after));
          return (
            next.boxId !== boxId &&
            quantity(after.role, 41004) === cost.balance - cost.amount
          );
        },
      },
    };
  }
  const { talentStartTime, talentResetDay } = z
    .object({
      talentStartTime: id,
      talentResetDay: id.max(365),
      talentItemId: z.literal(41003),
    })
    .parse(rules.ClubWarConstantConf);
  const before = talent.parse(state.siege);
  const period = talentResetDay * 86400000;
  const start =
    talentStartTime * 1000 +
    Math.floor((ctx.now - talentStartTime * 1000) / period) * period;
  check(
    ctx.now >= talentStartTime * 1000 &&
      before.talentResetTime * 1000 >= start &&
      before.talentResetTime * 1000 <= ctx.now,
  );
  const levels = table(
    rules.ClubWarTalentConf,
    z.object({
      id,
      level: id,
      exp: id,
      talentReward: z.array(z.unknown()).min(1).max(20),
    }),
    128,
  );
  check(
    levels.every((r, i) => r.id === i + 1 && r.level === r.id) &&
      before.level <= levels.length,
  );
  const read = async (after: Inspect) => {
    const result = talent.parse(await sameCamp(after));
    check(
      result.talentResetTime === before.talentResetTime &&
        after.now < start + period,
    );
    return result;
  };
  if (key === "club.campClaimReputationReward") {
    const pending = levels.filter(
      (r) =>
        r.level <= before.level && !Object.hasOwn(before.levelReward, r.level),
    );
    if (!pending.length) return skip("当前声望档位没有可领奖励");
    return {
      reason: "领取已达到的声望档位奖励",
      work: {
        command: "club_claimlevelreward",
        validUntil: start + period,
        verify: async (after) => {
          const result = await read(after);
          return (
            result.level === before.level &&
            pending.every((r) => Object.hasOwn(result.levelReward, r.level))
          );
        },
      },
    };
  }
  if (before.level === levels.length) return skip("已达到已知最高声望等级");
  if (ctx.role.items && !Object.hasOwn(ctx.role.items, 41003))
    return skip("背包中没有声望材料，已跳过升级");
  const plan = upgrade(
    ctx,
    Object.fromEntries(levels.map((r) => [r.id, { id: r.id, cost: r.exp }])),
    before.level,
    41003,
    "club_upgradelevel",
    async (after) => (await read(after)).level,
  );
  if (plan.work) {
    plan.work.validUntil = start + period;
    plan.work.fingerprint = JSON.stringify([
      state.club,
      before.level,
      before.talentResetTime,
    ]);
  }
  return plan;
}
