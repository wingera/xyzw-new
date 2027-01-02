import type { CommandName } from "@xyzw/protocol";

export type Send = (
  command: CommandName,
  payload?: Record<string, unknown>,
) => Promise<unknown>;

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
