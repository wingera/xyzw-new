import { isDeepStrictEqual } from "node:util";
import { attempted, reserveOnce } from "./reservation.js";
import { z } from "zod";
import {
  AutomationApprovalKeySchema,
  AutomationKeySchema,
  AutomationPreviewSchema,
  automationModule,
  type AutomationCheck,
  type AutomationKey,
  type AutomationModule,
  type AutomationPreviewRequest,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import type { Role } from "../../db/schema/roles.js";
import type { Send } from "../../modules/game/actions.js";
import {
  enabled,
  readAutomation,
  type AutomationState,
} from "../../modules/roles/automationApproval.js";
import { shanghaiDay } from "../../modules/game/reports.js";
import { iso } from "../../plugins/auth.js";
import { conflict } from "../../plugins/errorHandler.js";
import type { Definitions } from "./definitions.js";
import {
  inspector,
  MissingEvidence,
  type Inspect,
  type Plan,
  type Work,
} from "./inspect.js";
import { apexPlan } from "./apex.js";
import { campPlan } from "./camp.js";
import { legionPlan } from "./legion.js";
import { market, recruitPurchase } from "./market.js";
import { rewards } from "./rewards.js";

function plan(ctx: Inspect, key: AutomationKey): Promise<Plan> {
  switch (key) {
    case "club.campSignup":
    case "club.campBonfireDraw":
    case "club.campClaimReputationReward":
    case "club.campUpgradeReputation":
      return campPlan(ctx, key);
    case "club.bigEventGift":
    case "club.monthlyCheer":
      return legionPlan(ctx, key);
    case "daily.recruitBuyIfShort":
      return recruitPurchase(ctx);
    case "event.apexClaimTask":
    case "event.apexClaimBet":
    case "event.apexShopEnable":
    case "event.apexShopCookie":
    case "event.apexShopFruit":
    case "event.apexShopMirror":
      return apexPlan(ctx, key);
    case "event.gachaClaimTotal":
    case "event.tenPalacePack":
    case "event.colorJadeVein":
    case "other.unlockSkinAdventure":
      return rewards[key](ctx);
    default:
      return market(ctx, key);
  }
}
function target(state: AutomationState) {
  const grant = state.approval.grants.find(
    (g) => g.key === "club.monthlyCheer",
  );
  return grant?.key === "club.monthlyCheer" ? grant.legionId : undefined;
}
function unchanged(before: AutomationState, after: AutomationState) {
  return (
    before.binding === after.binding &&
    before.approval.updatedAt === after.approval.updatedAt &&
    before.approval.settingsUpdatedAt === after.approval.settingsUpdatedAt
  );
}
function occurrence(key: AutomationKey, work: Work) {
  // Only free per-stage claims can have several distinct attempts per day.
  const stage =
    work.command === "gacha_claimstagereward"
      ? work.payload?.stageId
      : work.command === "study_unlockskin"
        ? work.payload?.id
        : work.command === "apex_taskclaim"
          ? work.payload?.confId
          : work.command === "apex_guessclaim"
            ? work.payload?.scheduleId
            : undefined;
  return stage === undefined
    ? key
    : key + "." + z.int().positive().parse(stage);
}
type Result = { check: AutomationCheck; work?: Work };
async function inspect(
  db: Db,
  state: AutomationState,
  ctx: Inspect,
  key: AutomationKey,
): Promise<Result> {
  const { roleId, grants } = state.approval;
  let offer: Plan;
  const result = (
    status: AutomationCheck["status"],
    reason: string,
  ): Result => ({
    check: {
      key,
      module: automationModule(key),
      status,
      reason,
      expense: offer?.expense ?? null,
      legionId: offer?.legionId ?? null,
    },
    work: status === "ready" ? offer?.work : undefined,
  });
  if (!enabled(state.values, key))
    return result("disabled", "本项或其上级开关未开启");
  try {
    offer = await plan(ctx, key);
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof MissingEvidence)
      return result("incomplete", "身份、周期、配置或游戏字段不足，未下发");
    throw error;
  }
  if (!offer.work)
    return result(offer.gate ? "ready" : "unavailable", offer.reason);
  const grant = grants.find((g) => g.key === key);
  const expense = offer.expense;
  const already =
    attempted(db, roleId, occurrence(key, offer.work), ctx.date) ||
    (key === "daily.recruitBuyIfShort" &&
      attempted(db, roleId, "daily.recruitEnable", ctx.date));
  if (already) return result("attempted", "当日已尝试，不重复下发");
  if (expense && expense.amount > expense.balance)
    return result("unavailable", "可用余额不足");
  if (AutomationApprovalKeySchema.safeParse(key).success) {
    if (grant && "legionId" in grant && grant.legionId !== offer.legionId)
      return result("needs_approval", "当前目标军团与已设置军团不一致");
    if (grant && "maxCost" in grant) {
      if (!expense) return result("incomplete", "缺少可核对的消耗数量");
      if (expense.amount > grant.maxCost)
        return result("over_limit", "预计消耗超过已设置的单次上限");
    }
  } else if (expense) return result("incomplete", "免费动作出现消耗，已停止");
  return result("ready", offer.reason);
}
export async function previewAutomation(
  db: Db,
  role: Role,
  send: Send,
  definitions: Definitions,
  body: AutomationPreviewRequest,
) {
  const initial = await send("role_getroleinfo");
  const state = readAutomation(db, role);
  const ctx = await inspector(
    send,
    definitions,
    state.values,
    state.approval.gameRoleId,
    body.cheerLegionId ?? target(state),
  )(initial);
  const items: AutomationCheck[] = [];
  for (const key of body.keys)
    items.push((await inspect(db, state, ctx, key)).check);
  const latest = readAutomation(db, role);
  if (
    shanghaiDay(ctx.now) !== shanghaiDay() ||
    !unchanged(state, latest) ||
    latest.approval.gameRoleId !== ctx.role.roleId
  )
    throw conflict();
  return AutomationPreviewSchema.parse({
    roleId: role.id,
    gameRoleId: ctx.role.roleId,
    checkedAt: iso(ctx.now),
    settingsUpdatedAt: state.approval.settingsUpdatedAt,
    approvalUpdatedAt: state.approval.updatedAt,
    items,
  });
}
type Log = (text: string, level?: "warn") => void;
export async function runAutomation(
  db: Db,
  role: Role,
  module: AutomationModule,
  send: Send,
  definitions: Definitions,
  log: Log,
  selected?: ReadonlySet<string>,
) {
  let state = readAutomation(db, role);
  // Re-evaluate shortfalls after free rewards, and evaluate camp reward
  // tiers after any authorized upgrade. Order never comes from a request.
  const priority = (key: AutomationKey) =>
    key === "event.recruitWelfare"
      ? -2
      : key === "daily.recruitBuyIfShort" ||
          key === "club.campClaimReputationReward"
        ? 2
        : AutomationApprovalKeySchema.safeParse(key).success
          ? 1
          : 0;
  const active = AutomationKeySchema.options
    .filter(
      (k) =>
        automationModule(k) === module &&
        state.values[k] &&
        (!selected || selected.has(k)),
    )
    .sort((a, b) => priority(a) - priority(b));
  if (!active.length) return;
  if (!state.approval.gameRoleId) {
    await send("role_getroleinfo");
    const next = readAutomation(db, role);
    if (
      !next.approval.gameRoleId ||
      next.approval.settingsUpdatedAt !== state.approval.settingsUpdatedAt ||
      next.approval.updatedAt !== state.approval.updatedAt
    )
      throw conflict();
    state = next;
  }
  const { approval } = state;
  const view = inspector(
    send,
    definitions,
    state.values,
    approval.gameRoleId,
    target(state),
  );
  const start = shanghaiDay();
  let ctx: Inspect | undefined;
  let welfareUnknown = false;
  for (const key of active) {
    if (key === "daily.recruitBuyIfShort" && welfareUnknown) {
      log("招募福利未能核实，本轮不补购招募令", "warn");
      continue;
    }
    for (let step = 0; step < 10; step++) {
      if (
        !unchanged(state, readAutomation(db, role)) ||
        start !== shanghaiDay()
      )
        throw conflict();
      ctx ??= await view();
      let { check, work } = await inspect(db, state, ctx, key);
      if (!work) {
        if (
          key === "event.recruitWelfare" &&
          ["incomplete", "attempted"].includes(check.status)
        )
          welfareUnknown = true;
        if (
          !step ||
          check.status === "incomplete" ||
          check.status === "attempted"
        )
          log(
            key + " " + check.reason,
            [
              "incomplete",
              "over_limit",
              "needs_approval",
              "attempted",
            ].includes(check.status)
              ? "warn"
              : undefined,
          );
        break;
      }
      if (AutomationApprovalKeySchema.safeParse(key).success) {
        if (
          !unchanged(state, readAutomation(db, role)) ||
          start !== shanghaiDay() ||
          (work.validUntil !== undefined && work.validUntil <= Date.now())
        )
          throw conflict();
        const fresh = await view();
        const next = await inspect(db, state, fresh, key);
        if (
          !next.work ||
          fresh.role.dailyTask.dailyTime !== ctx.role.dailyTask.dailyTime ||
          !isDeepStrictEqual(check, next.check) ||
          work.command !== next.work.command ||
          !isDeepStrictEqual(work.payload, next.work.payload) ||
          work.validUntil !== next.work.validUntil ||
          work.fingerprint !== next.work.fingerprint
        ) {
          log(key + " 下发前报价、资格或目标变化，本轮已停止", "warn");
          throw conflict();
        }
        ctx = fresh;
        check = next.check;
        work = next.work;
      }
      const day = ctx.date,
        observedAt = ctx.now,
        occurrenceKey = occurrence(key, work);
      const reserve = db.transaction(
        () => {
          if (
            !unchanged(state, readAutomation(db, role)) ||
            start !== shanghaiDay() ||
            (work.validUntil !== undefined && work.validUntil <= Date.now()) ||
            Date.now() - observedAt > 30000
          )
            throw conflict();
          return reserveOnce(db, role.id, occurrenceKey, day);
        },
        { behavior: "immediate" },
      );
      if (!reserve) {
        log(key + " 已尝试，未重复下发", "warn");
        break;
      }
      let failure: { error: unknown } | undefined;
      try {
        const ack = z
          .object({ success: z.boolean().optional() })
          .parse(await send(work.command, work.payload));
        if (ack.success === false) throw Error("Automation rejected");
      } catch (error) {
        failure = { error };
      }
      try {
        const next = await view();
        if (
          start !== shanghaiDay() ||
          next.role.dailyTask.dailyTime !== ctx.role.dailyTask.dailyTime ||
          !(await work.verify(next))
        )
          throw new Error("Unconfirmed automation");
        ctx = next;
      } catch (error) {
        log(key + " 下发后结果未确认，停止后续操作，请核对游戏进度", "warn");
        throw failure?.error ?? error;
      }
      log(
        key +
          " 回读已确认" +
          (check.expense ? "，消耗 " + check.expense.amount : ""),
      );
      if (failure) throw failure.error;
      if (occurrenceKey === key) break;
    }
  }
}
