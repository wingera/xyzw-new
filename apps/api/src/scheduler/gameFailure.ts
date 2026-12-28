export class GameFailure extends Error {
  constructor(
    message: string,
    readonly rejected = false,
  ) {
    super(message);
  }
}
export function commandFailure(reason?: string) {
  if (
    reason === "游戏服务拒绝请求" ||
    reason?.startsWith("游戏服务拒绝请求（")
  ) {
    return new GameFailure(reason, true);
  }
  switch (reason) {
    case "指令超时":
    case "游戏回包解析失败":
      return new GameFailure(reason);
    case "连接已断开":
      return new GameFailure("等待游戏回包时连接断开");
    case "游戏角色凭证已过期":
      return new GameFailure(
        "游戏角色凭证已过期，请重新扫码导入该角色或更新角色凭证",
      );
    default:
      return new GameFailure("游戏指令执行失败");
  }
}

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
