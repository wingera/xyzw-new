import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  DailyExtrasSchema,
  DailyExtrasPreviewSchema,
  monthlyNeed,
  type DailyExtras,
  type DailyExtrasPreview,
} from "@xyzw/contracts";
import type { Db } from "../../db/client.js";
import { dailyActions } from "../../db/schema/game.js";
import type { Role } from "../../db/schema/roles.js";
import { iso } from "../../plugins/auth.js";
import {
  arenaSession,
  checkArenaBalance,
  freeArenaRemaining,
} from "../../modules/game/battles.js";
import { conflict } from "../../plugins/errorHandler.js";
import type { Send } from "../../modules/game/actions.js";
import { monthlyPeriod, readProgress } from "../../modules/game/monthly.js";
import { readAutomation } from "../../modules/roles/automationApproval.js";
import { id, table, uint, type Definitions } from "./definitions.js";
import {
  check,
  inspector,
  MissingEvidence,
  quantity,
  requireEvidence,
  type Inspect,
} from "./inspect.js";
import { attempted, reserveOnce } from "./reservation.js";

type Key = keyof DailyExtras;
type Check = DailyExtrasPreview["items"][number];
const keys = DailyExtrasSchema.keyof().options;
const HANGUP_EXTEND_PER_RUN = 4;
const pendingHangupExtend = "daily.hangupExtend.pending";
const bag = z.record(z.string(), z.unknown());

function clearPendingHangupExtend(db: Db, roleId: string, day: string) {
  db.delete(dailyActions)
    .where(
      and(
        eq(dailyActions.roleId, roleId),
        eq(dailyActions.key, pendingHangupExtend),
        eq(dailyActions.day, day),
      ),
    )
    .run();
}
const hangup = z.object({
  lastTime: id,
  hangUpTime: id,
  helpFriend: z.array(z.object({ slot: uint.max(3), helpTime: uint })).max(4).nullish(),
});
const pass = z.object({
  purchased: z.boolean().default(false),
  rewardClaimed: z
    .record(z.string().regex(/^[1-9]\d{0,4}$/), z.literal([0, 1, 2]))
    .nullish()
    .transform((v) => v ?? {}),
  phaseTh: uint.optional(),
  phaseEndTime: uint.optional(),
  dailyTime: uint.optional(),
});
const passBase = z.object({
  id: z.literal(1),
  battlePassType: z.literal(2),
  itemId: z.literal(4203),
  periodType: z.literal(6),
  start: id,
  end: id,
  parameters: z.tuple([uint, z.literal(2419200), id, id]),
});
const tier = z.object({ id, actId: id, level: id, exp: uint });
const arenaTier = tier.extend({
  loopId: z.tuple([id, id]),
  newFreeReward: z
    .array(z.unknown())
    .max(20)
    .nullish()
    .transform((v) => v ?? []),
  newPayRewardV2: z
    .array(z.unknown())
    .max(20)
    .nullish()
    .transform((v) => v ?? []),
});
async function arenaPass(ctx: Inspect) {
  const rules = await ctx.rules();
  const startTime = z
    .object({ NewServerBattlePassActivationTime: id })
    .parse(rules.ConstantConf).NewServerBattlePassActivationTime;
  const duration = z
    .object({ TenDayDuration: id.max(90) })
    .parse(rules.TenDayConstantConf).TenDayDuration;
  if (ctx.role.createAt == null)
    throw new MissingEvidence("角色缺少建号时间，暂无法确认竞技场通行证资格");
  const joined = id.parse(ctx.role.createAt);
  const base = passBase.parse(bag.parse(rules.BattlePassBaseConf)[1]);
  const roundLength = base.parameters[1] * 1000,
    round = Math.floor((ctx.now - base.start * 1000) / roundLength) + 1;
  const end = base.start * 1000 + round * roundLength;
  if (requireEvidence(ctx.role.levelId) < 401)
    throw new MissingEvidence("主线关卡未达 401 关，暂未开启竞技场通行证");
  if ((joined < 1e12 ? joined * 1000 : joined) + duration * 86400000 > ctx.now)
    throw new MissingEvidence("建号天数未满足开服周期，暂未开启竞技场通行证");
  if (
    !(
      ctx.now > Math.max(startTime * 1000, 1788127200000) &&
      ctx.now < base.end * 1000 &&
      round >= 1 &&
      end <= base.end * 1000 + roundLength
    )
  )
    throw new MissingEvidence("当前不在竞技场通行证开放周期内");
  const progress =
    ctx.role.items && ctx.role.items[base.itemId] === undefined
      ? 0
      : quantity(ctx.role, base.itemId);
  const raw = bag.parse(await ctx.read("activity_get"));
  const body = bag.parse(raw.body ?? raw);
  const activity = Array.isArray(body.activity)
    ? body
    : bag.parse(body.activity ?? body);
  const passMap = bag.safeParse(activity.warOrderActivityInfo).data;
  if (!passMap || passMap[1] == null)
    throw new MissingEvidence(
      "活动回包缺少竞技场通行证进度（请先进入一次竞技场或等待本期激活）",
    );
  const current = pass.parse(passMap[1]);
  if (current.phaseTh && current.phaseTh !== round)
    throw new MissingEvidence("竞技场通行证期数与当前周期未对齐，暂不领取");
  if (current.phaseEndTime && current.phaseEndTime * 1000 !== end)
    throw new MissingEvidence("竞技场通行证结束时间与当前周期未对齐，暂不领取");
  const stamp = (current.dailyTime ?? 0) * 1000;
  if (stamp > 0 && (stamp < end - roundLength || stamp > ctx.now + 300_000))
    throw new MissingEvidence("竞技场通行证记录时间与当前周期未对齐，暂不领取");
  const list = table(
    rules.BattlePassConf,
    z.object({ id, actId: id }).loose(),
    4096,
  )
    .filter((x) => x.actId === 1)
    .map((x) => arenaTier.parse(x))
    .filter((r) => r.loopId[0] <= round && r.loopId[1] >= round);
  check(
    list.length === base.parameters[3] &&
      list.length <= 100 &&
      list.every(
        (r, i) => r.level === i + 1 && r.exp > (list[i - 1]?.exp ?? 0),
      ),
  );
  const pending = list.flatMap((row) => {
    const claimed = current.rewardClaimed[row.id] ?? 0;
    if (progress < row.exp) return [];
    const expected =
      current.purchased && row.newPayRewardV2.length
        ? 2
        : row.newFreeReward.length
          ? 1
          : 0;
    return expected > claimed ? [{ id: row.id, expected }] : [];
  });
  return { end, round, pending, current, progress };
}
type Plan = {
  key: Key;
  planned: number;
  reason: string;
  verify?: (next: Inspect) => Promise<boolean> | boolean;
  end?: number;
};
async function plan(
  key: Key,
  options: DailyExtras,
  ctx: Inspect,
): Promise<Plan> {
  if (key === "daily.hangupExtend") {
    const before = hangup.parse(ctx.role.hangUp);
    check(before.lastTime * 1000 <= Math.max(ctx.now, Date.now()) + 60_000);
    const slots = before.helpFriend ?? [];
    check(new Set(slots.map((s) => s.slot)).size === slots.length);
    const remaining =
      HANGUP_EXTEND_PER_RUN - slots.filter((s) => s.helpTime > 0).length;
    return {
      key,
      planned: remaining,
      reason: remaining
        ? "领取挂机奖励后逐次加钟（最多 4 次，时长无增加时停止）"
        : "挂机加钟槽位已满",
      verify: (next) => {
        const after = hangup.parse(next.role.hangUp);
        check(
          before.lastTime === after.lastTime &&
            after.hangUpTime >= before.hangUpTime,
        );
        return after.hangUpTime > before.hangUpTime;
      },
    };
  }
  if (key === "daily.monthlyArena") {
    const period = monthlyPeriod(ctx.now);
    if (!period.arenaOpen) return { key, planned: 0, reason: "竞技场休赛中" };
    const before = await readProgress(async () => ctx.read("activity_get"));
    const tickets = quantity(ctx.role, 1007);
    const free = freeArenaRemaining({ role: ctx.role }, ctx.now);
    const goal = Math.ceil((240 * period.day) / period.days);
    const due = monthlyNeed("arena", before.arena, period).today;
    const planned = Math.min(
      tickets + (free ?? 0),
      options[key]!.maxPerDay,
      due,
      Math.max(free ?? 0, goal - before.arena),
    );
    return {
      key,
      planned,
      reason: planned
        ? "使用当前阵容，按当月进度逐次核对"
        : "门票不足或已达当日折算目标",
      verify: async (next) => {
        const after = await readProgress(async () => next.read("activity_get"));
        return (
          after.arena === before.arena + 1 &&
          after.fish === before.fish &&
          checkArenaBalance(
            { tickets, free },
            {
              tickets: quantity(next.role, 1007),
              free: freeArenaRemaining({ role: next.role }, next.now),
            },
            1,
          ) === null
        );
      },
    };
  }
  const before = await arenaPass(ctx);
  return {
    key,
    planned: before.pending.length,
    reason: before.pending.length
      ? "领取当前竞技场通行证已达标奖励"
      : "本期没有待领的已达标奖励",
    end: before.end,
    verify: async (next) => {
      const after = await arenaPass(next);
      return (
        after.round === before.round &&
        after.progress === before.progress &&
        after.current.purchased === before.current.purchased &&
        before.pending.every(
          (r) => (after.current.rewardClaimed[r.id] ?? 0) >= r.expected,
        )
      );
    },
  };
}
async function inspect(
  db: Db,
  roleId: string,
  key: Key,
  options: DailyExtras,
  ctx: Inspect,
): Promise<{ item: Check; action?: Plan }> {
  const isHangup = key === "daily.hangupExtend";
  const reserveKey = isHangup ? pendingHangupExtend : key;
  if (attempted(db, roleId, reserveKey, ctx.date))
    return {
      item: {
        key,
        status: "attempted",
        reason: isHangup
          ? "当日有未确认的加钟请求，暂不自动重试"
          : "当天已尝试，暂不重复执行",
        planned: 0,
      },
    };
  try {
    const action = await plan(key, options, ctx);
    const { reason, planned } = action;
    return {
      item: { key, planned, reason, status: planned ? "ready" : "unavailable" },
      action,
    };
  } catch (error) {
    if (!(error instanceof MissingEvidence || error instanceof z.ZodError))
      throw error;
    return {
      item: {
        key,
        status: "incomplete",
        planned: 0,
        reason:
          error instanceof MissingEvidence && error.message
            ? error.message
            : "资格、周期、余额或进度不足以确认",
      },
    };
  }
}
export async function previewExtras(
  db: Db,
  role: Role,
  send: Send,
  definitions: Definitions,
  options: DailyExtras,
) {
  const { values, approval } = readAutomation(db, role);
  const ctx = await inspector(send, definitions, values, approval.gameRoleId)();
  const items: Check[] = [];
  for (const key of keys)
    if (options[key])
      items.push((await inspect(db, role.id, key, options, ctx)).item);
  if (ctx.date !== monthlyPeriod().date.replaceAll("-", "/")) throw conflict();
  return DailyExtrasPreviewSchema.parse({
    roleId: role.id,
    checkedAt: iso(ctx.now),
    items,
  });
}
export async function runExtras(
  db: Db,
  role: Role,
  send: Send,
  definitions: Definitions,
  log: (text: string, level?: "warn") => void,
  phase: "all" | "hangup" | "arena" = "all",
) {
  const state = readAutomation(db, role),
    { approval } = state,
    { options } = approval;
  const selected = keys.filter((key) => {
    const group = key === "daily.hangupExtend" ? "hangup" : "arena";
    return options[key] && (phase === "all" || phase === group);
  });
  if (!approval.gameRoleId || !selected.length) return;
  const view = inspector(send, definitions, state.values, approval.gameRoleId);
  const today = monthlyPeriod().date;
  function guard() {
    const next = readAutomation(db, role);
    if (
      state.binding !== next.binding ||
      next.approval.updatedAt !== approval.updatedAt ||
      next.approval.settingsUpdatedAt !== approval.settingsUpdatedAt ||
      today !== monthlyPeriod().date
    )
      throw conflict();
  }
  for (const key of selected) {
    guard();
    const isHangup = key === "daily.hangupExtend";
    const reserveKey = isHangup ? pendingHangupExtend : key;
    if (attempted(db, role.id, reserveKey, today.replaceAll("-", "/"))) {
      log(
        key +
          (isHangup
            ? " 当日有未确认的加钟请求，暂不自动重试"
            : " 当天已尝试，暂不重复执行"),
      );
      continue;
    }
    let ctx = await view();
    const { item, action } = await inspect(db, role.id, key, options, ctx);
    if (!action || !action.planned) {
      log(
        key + " " + item.reason,
        item.status === "incomplete" ? "warn" : undefined,
      );
      continue;
    }
    const prepareArena = arenaSession(send, guard);
    const max = key === "daily.arenaPass" ? 1 : action.planned;
    for (let i = 0; i < max; i++) {
      const step = i === 0 ? action : await plan(key, options, ctx);
      if (!step.planned || !step.verify) break;
      const fight =
        key === "daily.monthlyArena" ? await prepareArena() : undefined;
      guard();
      if (
        (step.end && step.end <= Date.now()) ||
        Date.now() - ctx.now > 30000 ||
        (fight && !monthlyPeriod().arenaOpen)
      )
        throw conflict();
      if ((isHangup || !i) && !reserveOnce(db, role.id, reserveKey, ctx.date))
        break;
      try {
        if (key === "daily.arenaPass")
          await send("activity_recyclewarorderrewardclaim", { actId: 1 });
        else if (isHangup)
          await send("system_mysharecallback", {
            type: 2,
            isSkipShareCard: true,
          });
        else if (fight) await fight();
        else throw conflict();
        const next = await view();
        if (
          next.date !== ctx.date ||
          next.role.dailyTask.dailyTime !== ctx.role.dailyTask.dailyTime
        )
          throw conflict();
        if (!(await step.verify(next))) {
          if (isHangup) {
            clearPendingHangupExtend(db, role.id, ctx.date);
            log("挂机时长无增加，停止加钟");
            break;
          }
          throw Error("Progress not confirmed");
        }
        if (isHangup) clearPendingHangupExtend(db, role.id, ctx.date);
        log(
          key +
            " 已回读确认" +
            (key === "daily.arenaPass" ? " " + step.planned + " 档" : " 1 次"),
        );
        ctx = next;
      } catch (error) {
        log(key + " 结果未确认，请核对，今日不自动重试", "warn");
        throw error;
      }
    }
  }
}
