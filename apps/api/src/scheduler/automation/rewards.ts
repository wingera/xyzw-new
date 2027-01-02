import { z } from "zod";
import { commands } from "@xyzw/protocol";
import { flags, id, numericId, reward, table, uint } from "../../config/gameRules.js";
import {
  check,
  requireEvidence,
  skip,
  type Inspect,
  type Plan,
} from "./inspect.js";
import { calendar } from "./legion.js";
import { currentLevel, jadeLevels, upgrade } from "./upgrade.js";

const gacha = z.object({
  roleGacha: z.object({
    roleId: numericId,
    stageGachaCnt: uint.default(0),
    claimedStageIdMap: flags.default({}),
  }),
});
async function gachaState(ctx: Inspect) {
  const { roleGacha } = gacha.parse(await ctx.read("gacha_getinfo"));
  check(roleGacha.roleId === ctx.role.roleId);
  return roleGacha;
}
async function claimGacha(ctx: Inspect): Promise<Plan> {
  const rows = table(
    (await ctx.rules()).GachaAccumRewardConf,
    z.object({ id: id.max(10), num: id }),
    10,
  );
  check(
    rows.every(
      (r, i) => r.id === i + 1 && (i === 0 || rows[i - 1]!.num < r.num),
    ),
  );
  const before = await gachaState(ctx);
  const step = rows.find(
    (r) => r.num <= before.stageGachaCnt && !before.claimedStageIdMap[r.id],
  );
  if (!step) return skip("当前没有可领的扭蛋累抽奖励");
  return {
    reason: "累计次数已达第 " + step.id + " 档",
    work: {
      command: "gacha_claimstagereward",
      payload: { stageId: step.id },
      verify: async (after) => {
        const next = await gachaState(after);
        return (
          next.stageGachaCnt === before.stageGachaCnt &&
          !!next.claimedStageIdMap[step.id]
        );
      },
    },
  };
}
const clothing = z.object({
  id,
  open: uint,
  studyClothesType: uint,
  studyActId: id,
  totRightNum: uint,
});
const contest = z.object({ id, actType: id, startTime: id, endTime: id });
const study = z.object({
  unlockedSkin: flags,
  totRightNum: uint,
  totCplTaskNum: uint,
  actTotCplTaskMap: z.record(z.string(), uint).nullish(),
});
async function skin(ctx: Inspect): Promise<Plan> {
  const rules = await ctx.rules();
  const results = study.parse(ctx.role.study);
  const active = table(rules.StudyActConf, contest, 64).filter(
    (r) => r.startTime * 1000 <= ctx.now && ctx.now < r.endTime * 1000,
  );
  for (const row of table(rules.StudyClothesConf, clothing, 128)) {
    if (
      row.open !== 1 ||
      !row.totRightNum ||
      Object.hasOwn(results.unlockedSkin, row.id) ||
      !commands.study_unlockskin.payload.safeParse({ id: row.id }).success
    )
      continue;
    const event = active.find((r) => r.id === row.studyActId);
    if (!event) continue;
    const done =
      event.actType === 1 && event.id === 1
        ? row.studyClothesType === 1
          ? results.totRightNum
          : row.studyClothesType === 2
            ? results.totCplTaskNum
            : 0
        : event.actType === 2 && row.studyClothesType === 3
          ? (results.actTotCplTaskMap?.[event.id] ?? 0)
          : 0;
    if (done < row.totRightNum) continue;
    return {
      reason: "答题累计条件达标，仅解锁皮肤 " + row.id,
      work: {
        command: "study_unlockskin",
        payload: { id: row.id },
        validUntil: event.endTime * 1000,
        verify: (after) =>
          Object.hasOwn(study.parse(after.role.study).unlockedSkin, row.id),
      },
    };
  }
  return skip("没有符合条件的未解锁答题皮肤");
}
const tenPalaceKey = "night:mare:buy:17";
function bought(ctx: Inspect) {
  const count = uint.parse(
    requireEvidence(ctx.role.statistics)[tenPalaceKey] ?? 0,
  );
  const time =
    uint.parse(requireEvidence(ctx.role.statisticsTime)[tenPalaceKey] ?? 0) *
    1000;
  check(time <= ctx.now && (!count || time > 0));
  return time >= ctx.week ? count : 0;
}
async function tenPalace(ctx: Inspect): Promise<Plan> {
  if (ctx.midnight !== ctx.week) return skip("十殿精选礼包仅在上海周一核对");
  if (bought(ctx)) return skip("本周已领取免费十殿礼包");
  const tables = await ctx.rules();
  const pack = z.object({
    id: z.literal(17),
    paymentType: z.literal(0),
    price: z.literal(0),
    limit: z.literal(1),
    moduleType: z.literal(10055),
    packSet: z.literal(6),
    buyOrder: z.literal(0),
    merchandise: z.tuple([
      reward.extend({ itemId: z.literal(1022), value: z.literal(100) }),
    ]),
    condition: z.tuple([
      z.object({ type: z.literal(2), value: z.literal(4001) }),
      z.object({ type: z.literal(11), value: z.literal(3) }),
    ]),
  });
  pack.parse(z.object({ "17": z.unknown() }).parse(tables.RollUpPackConf)[17]);
  if (
    requireEvidence(ctx.role.lord).level < 4001 ||
    (await calendar(ctx)).season < 3
  )
    return skip("十殿礼包的主公等级或赛季条件不足");
  return {
    reason: "仅领取十殿首档免费 100 白玉",
    work: {
      command: "activity_claimrolluppack",
      payload: { id: 17 },
      verify: (after) => bought(after) === 1,
    },
  };
}
function jadeLevel(ctx: Inspect) {
  return currentLevel.parse(requireEvidence(ctx.role.statistics)["qc:l"] ?? 0);
}
async function jade(ctx: Inspect): Promise<Plan> {
  const rules = await ctx.rules();
  z.object({ levelUpItemID: z.literal(38000) }).parse(
    rules.QuenchCarnivalConstant,
  );
  const { TenDayDuration } = z
    .object({ TenDayDuration: id.max(90) })
    .parse(rules.TenDayConstantConf);
  const created = requireEvidence(ctx.role.createAt);
  const joined = created < 1e12 ? created * 1000 : created;
  if (
    !joined ||
    joined + TenDayDuration * 86400000 > ctx.now ||
    requireEvidence(ctx.role.levelId) < 21
  )
    return skip("角色仍在新手期或未达到灵脉开放关卡");
  return upgrade(
    ctx,
    jadeLevels(rules.QuenchCarnivalLevelConf),
    jadeLevel(ctx),
    38000,
    "activity_upgradequenchcarnivallevel",
    async (after) => jadeLevel(after),
  );
}
export const rewards = {
  "event.gachaClaimTotal": claimGacha,
  "event.tenPalacePack": tenPalace,
  "event.colorJadeVein": jade,
  "other.unlockSkinAdventure": skin,
};
