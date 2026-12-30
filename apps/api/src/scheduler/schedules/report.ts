import type { CommandName } from "@xyzw/protocol";
import { ZodError } from "zod";
import { ApiError } from "../../plugins/errorHandler.js";
import { renewableReads } from "../../modules/wechat/renewal.js";
import { GameFailure } from "../gameFailure.js";

// Display-only classification. These additional queries must never expand
// the allowlist for a credential refresh and second attempt.
export const taskReads: ReadonlySet<CommandName> = new Set<CommandName>([
  ...renewableReads,
  "legacy_getinfo",
  "apex_getguesslist",
  "apex_getvotelist",
  "legion_getpayloadlegioninfo",
  "legion_storegoodslist",
  "store_getpurchase",
  "store_goodslist",
  "collection_goodslist",
  "discount_getdiscountinfo",
  "bottlehelper_getinfo",
  "club_getdefenserecord",
  "towers_getinfo",
  "pkroom_getfightroominfo",
  "mergebox_getinfo",
]);

// Map keys and messages can be supplied by the game. Never print a raw
// Zod path, received value, exception, or the contents of an API error.
const sections = new Set([
  "dailyTask",
  "statistics",
  "statisticsTime",
  "signInReward",
  "cardTime",
  "hangUp",
  "items",
  "levelId",
  "study",
  "genie",
  "roleLegacy",
  "roleGacha",
  "apexRoleInfo",
  "evoTower",
  "mergeBox",
  "presetTeamInfo",
  "activity",
]);
export function taskFailure(error: unknown, stage: string) {
  if (error instanceof GameFailure)
    return stage.includes(" / ")
      ? stage + " · " + error.message
      : error.message;
  if (error instanceof ZodError) {
    const path = error.issues[0]?.path;
    const section = path?.[0] === "role" ? path[1] : path?.[0];
    const field =
      typeof section === "string" && sections.has(section)
        ? "（" + section + "）"
        : "";
    return stage + " · 数据校验失败" + field + "，已停止后续操作";
  }
  if (error instanceof ApiError)
    return (
      stage +
      (error.code === "PROTOCOL_ERROR"
        ? " · 游戏资料核验失败，已停止后续操作"
        : " · 角色状态或执行条件不符，已停止后续操作")
    );
  return stage + " · 任务执行失败，请核对本轮操作记录";
}
