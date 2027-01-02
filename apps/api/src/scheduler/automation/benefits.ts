import { z } from "zod";
import { gameDate, midnight } from "../../core/gameCalendar.js";
import type { Send } from "../../core/gameCommand.js";
import { signIn } from "../dailyState.js";
import type { Settings } from "../shops.js";
import { uint } from "../../config/gameRules.js";

export const benefitKeys = [
  "daily.loginReward",
  "daily.dailyDeal",
  "daily.welfareCard",
  "treasure.claimWelfare",
] as const;
type Key = (typeof benefitKeys)[number];
const discount = z.object({
  discountList: z.array(z.object({ discountId: uint, discountState: uint })).max(100),
});
const cards = z.object({
  role: z.object({
    cardTime: z.record(z.string(), z.object({ lastClaimTime: uint.optional() })).optional(),
  }),
});
const collection = z.object({ storeInfo: z.object({ freeRewardTime: uint }) });
const receipt = z.looseObject({ success: z.literal(true).optional() });

export class BenefitUnconfirmed extends Error {}

// These four rewards have independent eligibility and receipts. Never reserve
// an attempt on a lookup, or interpret a generic response as proof of a claim.
export async function claimBenefit(
  key: Key,
  initial: unknown,
  day: string,
  send: Send,
  settings: Settings,
  reserve: () => boolean,
  log: (text: string, level?: "warn") => void,
) {
  const start = midnight(day) / 1000;
  const today = (time: number | undefined) =>
    time !== undefined && time >= start && time < start + 86400;
  const enabled = () => gameDate() === day && settings()[key];
  function skip(reason: string, level?: "warn") {
    log(key + " " + reason + "，跳过领取", level);
    return false;
  }
  function confirm(ok: boolean, title: string) {
    if (!ok || gameDate() !== day)
      throw new BenefitUnconfirmed(title + "领取回包未能确认，今日不再尝试");
    log(title + "已确认领取");
    return true;
  }

  if (key === "daily.loginReward") {
    const sign = signIn.safeParse(initial);
    if (!sign.success) return skip("签到记录 signInReward 缺失或格式异常", "warn");
    const pending = Object.entries(sign.data.role.signInReward)
      .filter(([, stamp]) => stamp < 0);
    if (!pending.length) return skip("没有待领签到奖励");
    if (!enabled() || !reserve()) return false;
    const result = receipt.parse(await send("system_signinreward"));
    const after = signIn.safeParse(result).data?.role.signInReward;
    return confirm(pending.some(([slot]) => today(after?.[slot])), "签到奖励");
  }

  if (key === "daily.dailyDeal") {
    const read = async () => {
      const rows = discount.safeParse(await send("discount_getdiscountinfo"))
        .data?.discountList.filter((row) => row.discountId === 1);
      return rows?.length === 1 ? rows[0]!.discountState : undefined;
    };
    const state = await read();
    if (state === 3) return skip("今日特惠已领取");
    if (state !== 2) return skip("免费特惠可领状态未确认", "warn");
    if (!enabled() || !reserve()) return false;
    receipt.parse(await send("discount_claimreward", { discountId: 1 }));
    return confirm((await read()) === 3, "每日特惠");
  }

  if (key === "daily.welfareCard") {
    const before = cards.safeParse(initial);
    if (!before.success) return skip("福利卡状态异常", "warn");
    const times = before.data.role.cardTime;
    const eligible = [1, 4003].filter((id) =>
      (id === 1 || times?.[id]) && (times?.[id]?.lastClaimTime ?? 0) < start,
    );
    if (!eligible.length) return skip("福利卡已领取");
    if (!enabled() || !reserve()) return false;
    for (const cardId of eligible) {
      if (!enabled()) break;
      const result = receipt.parse(await send("card_claimreward", { cardId }));
      const stamp = cards.safeParse(result).data?.role.cardTime?.[cardId]?.lastClaimTime;
      confirm(today(stamp), "福利卡 " + cardId + " ");
    }
    return true;
  }

  const before = collection.safeParse(await send("collection_goodslist"));
  if (!before.success) return skip("珍宝阁免费福利时间未确认", "warn");
  if (before.data.storeInfo.freeRewardTime >= start) return skip("珍宝阁今日福利已领取");
  if (!enabled() || !reserve()) return false;
  const result = receipt.parse(await send("collection_claimfreereward"));
  const stamp = collection.safeParse(result).data?.storeInfo.freeRewardTime;
  return confirm(today(stamp), "珍宝阁福利");
}
