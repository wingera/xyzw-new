import { GameFailure } from "../core/gameCommand.js";

// A known refusal on a standalone reward leaves no ambiguous spending,
// formation change or compound operation to reconcile.
const optionalRewards = new Set([
  "daily.loginReward",
  "daily.dailyDeal",
  "daily.welfareCard",
  "daily.claimHangup",
  "living.fishPointExchange",
  "other.claimMail",
  "other.claimCodex",
  "treasure.claimWelfare",
  "club.sign",
]);
const noReward = new Set(
  [
    "没有可领取的签到奖励",
    "今天已经领取过奖励了",
    "已经领取过这个任务",
    "没有购买该月卡，不能领取每日奖励",
    "今天已经签到过了",
    "今日已领取免费奖励",
    "没有可领取的奖励",
    "没有可领取的挂机奖励",
    "钓鱼积分不足，暂无法兑换（错误码 400180）",
    "活动未开放",
    "模块未开启",
  ].map((text) => "游戏服务拒绝请求（" + text + "）"),
);
export function unavailableReward(
  key: string,
  error: unknown,
): error is GameFailure {
  return (
    optionalRewards.has(key) &&
    error instanceof GameFailure &&
    error.rejected &&
    noReward.has(error.message)
  );
}
