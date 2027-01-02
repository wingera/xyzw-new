import { isDeepStrictEqual } from "node:util";
import { matchesClaim, matchesOpen, matchesSeed } from "./returns.js";
import { z } from "zod";
import {
  SNOW_EVENT,
  chestQuantityValid,
  SNOW_PACKS,
  spendableBoxes,
  snowStartValue,
  snowPending,
  snowTiers,
  snowIntervalMs,
  snowSteps,
  type SnowBatch,
  type SnowOverview,
} from "@xyzw/contracts";
import { parseConsumptionCooldown, parseReceipt } from "@xyzw/protocol";
import { GameFailure, type Send } from "../../../core/gameCommand.js";
import { iso } from "../../../core/time.js";
import type { Definitions } from "../../../config/gameRules.js";
import { consumeResourceGroup } from "../actions.js";
import type { PaceWait } from "../battles.js";
import { readBatchBalances } from "../resources.js";
import { itemIds } from "../../../core/itemIds.js";
import { verifyPackReadback } from "./packReadback.js";
import { collectTiers, SnowHalt } from "./claims.js";
import { ensureSnowOpen, readSnow } from "./overview.js";

type Step = ReturnType<typeof snowSteps>[number];
type Snapshot = Awaited<ReturnType<typeof readSnow>>;
const ack = z.object({ success: z.literal(true).optional() });

function balance(state: Snapshot, step: Step) {
  if (step.key === "globe" || step.key === "bottle")
    return state.overview.items[SNOW_PACKS[step.key].itemId]!;
  if (step.key === "box-points") return state.overview.box?.balance ?? null;
  if (step.key === "jar") return state.overview.jars;
  return readBatchBalances(state.profile, [step.key])[0]!.value;
}

// The game can remove a depleted stack from its sparse bag. Only accept
// this after an exact full debit with independently verified point progress.
function balanceAfter(state: Snapshot, step: Step, before: number) {
  if (step.itemId && before === step.count && state.overview.stock[step.key] === 0) {
    const role = z
      .object({
        role: z.object({
          items: z.record(z.string().regex(/^\d+$/), z.unknown()),
          itemList: z.never().optional(),
          inventory: z.never().optional(),
          bag: z.never().optional(),
        }),
      })
      .safeParse(state.profile).data?.role;
    if (role && Object.keys(role.items).length && !Object.hasOwn(role.items, step.itemId)) return 0;
  }
  return balance(state, step);
}

function issue(send: Send, step: Step) {
  const { count, key, itemId } = step;
  if (key === "globe" || key === "bottle")
    return send("item_openpack", { itemId: SNOW_PACKS[key].itemId, number: count, index: 0 });
  if (key === "box-points") return send("item_batchclaimboxpointreward");
  if (key === "jar") return send("bottlehelper_claim");
  if (itemId) return consumeResourceGroup(send, { actionId: "chest", itemId, count }, count);
  return consumeResourceGroup(
    send,
    key === "recruit-token" ? { actionId: "recruit", count } : { actionId: "fish", count, type: 2 },
    count,
  );
}

function verifiedDebit(before: number, after: number | null, step: Step, response: unknown) {
  if (step.key === "globe" || step.key === "bottle") return after === before - step.count;
  if (step.key === "box-points") return false;
  if (step.key === "jar") return after === 0 && before === step.count;
  // A draw can return the same resource. Only count it back when the
  // command's own reward list names that exact item.
  const id = itemIds[step.key];
  const returned = parseReceipt(response, true).rewards?.find(
    (reward) => reward.type === 3 && reward.itemId === id,
  );
  return (
    after !== null &&
    BigInt(after) === BigInt(before - step.count) + BigInt(returned?.quantity ?? "0")
  );
}

export { SnowHalt } from "./claims.js";

function refusal(error: unknown, step: Step) {
  if (!(error instanceof GameFailure && error.rejected)) return;
  if (error.message === "游戏服务拒绝请求（操作太快，请稍后再试）") return 200400;
  if (step.itemId && error.message === "游戏服务拒绝请求（错误码 400312）") return 400312;
  if (step.itemId && error.message === "游戏服务拒绝请求（宝箱数量不符合要求，错误码 400122）")
    return 400122;
}

export async function executeSnow({
  batch,
  send,
  definitions,
  save,
  checkSession,
  wait,
  lastSent,
  observe,
  sample,
}: {
  batch: SnowBatch;
  send: Send;
  definitions: Definitions;
  save: () => void;
  checkSession: () => void;
  wait: PaceWait;
  lastSent: number;
  observe: (data: SnowOverview) => void;
  sample: (profile: unknown) => void;
}) {
  const { plan, expectedProgress } = batch.input;
  const steps = snowSteps(plan);
  const stopping = () => batch.status !== "running";
  const pause = async (last: number) => {
    // Rod draws never inherit the box/recruit cooldown. Their own one-second
    // minimum still applies, and they must not clear a running box timer.
    const clock = batch.cooldown;
    const until =
      clock && plan.task !== "catch"
        ? Date.parse(clock.receivedAt) + snowIntervalMs(clock.seconds)
        : 0;
    const delay = Math.max(last + SNOW_EVENT.minimumMs, until) - Date.now();
    if (delay > 0) await wait(delay);
  };
  await pause(lastSent);
  if (stopping()) return;
  let state = await readSnow(
    batch.roleId,
    send,
    definitions,
    undefined,
    plan.task === "pack" ? plan : undefined,
  );
  observe(state.overview);
  batch.overview = state.overview;
  if (snowStartValue(state.overview, plan) !== expectedProgress)
    throw new SnowHalt(
      plan.task === "pack"
        ? "道具库存已变化，请重新确认开启数量"
        : "悬赏进度已变化，请按最新进度重新确认",
    );
  const claimContext = { batch, send, definitions, save, checkSession, observe, sample, pause };
  if (plan.task === "claim") {
    const range = snowPending(state.overview, plan.track, plan.category);
    if (!range || range.from !== plan.from || range.through !== plan.through)
      throw new SnowHalt("待领档位已变化，请刷新后重新确认");
    await collectTiers(claimContext, state, plan.category, plan.track, 0);
    return;
  }
  if (
    plan.task === "chest" &&
    plan.counts[2001] > spendableBoxes(2001, state.overview.stock["wooden-chest"])
  )
    throw new SnowHalt("木箱必须保留 100 个，库存不足，未发送任何指令");
  if (plan.task === "chest" && !plan.exchange) {
    for (const step of steps) {
      if (
        step.itemId &&
        !chestQuantityValid(
          step.itemId,
          state.overview.stock[step.key],
          plan.counts[step.itemId],
          plan.batchSizes?.[2001],
        )
      )
        throw new SnowHalt("箱数与实际库存不符，只有不足 30 个的实际尾箱才可一次开完，未发送指令");
    }
  }
  if (plan.task !== "pack") {
    const first = snowTiers(plan.task)[0]!.target;
    const projected = expectedProgress + steps.reduce((n, s) => n + s.credit, 0);
    if (projected >= first && !snowPending(state.overview, "snow", plan.task))
      throw new SnowHalt("领取记录未核实，暂不消耗，请刷新悬赏");
  }
  const recycling = plan.task === "chest" && !!plan.exchange;
  if (recycling && !matchesSeed(state.overview, plan))
    throw new SnowHalt("宝箱余额、档位或库存已变化，请重新配箱确认");
  const required = new Map<Step["key"], number>();
  for (const step of steps) required.set(step.key, (required.get(step.key) ?? 0) + step.count);
  for (const [key, count] of required) {
    if (key === "box-points" || recycling) continue;
    if (key === "globe" || key === "bottle") {
      if (state.overview.items[SNOW_PACKS[key].itemId]! < count)
        throw new SnowHalt("普通道具数量不足");
      continue;
    }
    if (key === "jar") {
      if (state.overview.jars !== count) throw new SnowHalt("可收盐罐数量已变化，请刷新后重新确认");
    } else if (readBatchBalances(state.profile, [key])[0]!.value < count) {
      throw new SnowHalt("库存不足，未发送消耗指令");
    }
  }
  for (const step of steps) {
    if (stopping()) return;
    checkSession();
    ensureSnowOpen();
    if (step.key === "box-points" && !isDeepStrictEqual(step.before, state.overview.box))
      throw new SnowHalt("返箱前积分余额或档位已变化，请重新确认");
    const before = balance(state, step);
    if (before === null || spendableBoxes(step.itemId ?? 0, before) < step.count)
      throw new SnowHalt("剩余库存不足或无法核实，已停止");
    if (step.itemId && step.count < 30 && (step.itemId === 2001 || before !== step.count))
      throw new SnowHalt("尾箱数量已变化，已停止。请按当前库存重新配箱");
    batch.inFlight = { key: step.key, count: step.count };
    batch.lastSentAt = iso();
    save();
    // Persist before dispatch. No branch can replay a request after an
    // ambiguous result, even if the process disappears during this await.
    let response: unknown;
    try {
      response = await issue(send, step);
    } catch (error) {
      if (plan.task === "pack" && error instanceof GameFailure && error.message === "指令超时") {
        batch.packCheck = "timeout";
        save();
        const checked = await readSnow(batch.roleId, send, definitions, state.overview).catch(
          () => null,
        );
        if (!checked || !verifyPackReadback(batch, checked.overview))
          throw new SnowHalt("开启回包超时，请刷新核对背包。未重发开启指令");
        observe(checked.overview);
        save();
        sample(checked.profile);
        return;
      }
      const code = refusal(error, step);
      if (!code) throw error;
      const check = await readSnow(
        batch.roleId,
        send,
        definitions,
        step.key === "jar" ? undefined : state.overview,
      );
      batch.overview = check.overview;
      if (
        balance(check, step) !== before ||
        snowStartValue(check.overview, plan) !== snowStartValue(state.overview, plan)
      )
        throw new SnowHalt("游戏拒绝请求，但库存或进度发生变化，请核对本组结果");
      batch.inFlight = null;
      batch.rejectedCode = code;
      throw new SnowHalt(
        code === 400122
          ? "游戏拒绝开箱数量（400122），已核实未扣箱，未改量重试"
          : "服务器限速，本组未扣除，后续已停止",
      );
    }
    const acknowledgedAt = Date.now();
    ack.parse(response);
    if (plan.task === "pack" && !parseReceipt(response, true).rewards?.length) {
      // Persist the reason before the first read. A disconnect can interrupt
      // that read even after an otherwise successful command.
      batch.packCheck = "missing-rewards";
      save();
    }
    if (step.key !== "box-points" && (plan.task === "chest" || plan.task === "recruit")) {
      batch.cooldown = {
        task: plan.task,
        seconds: parseConsumptionCooldown(response, plan.task),
        receivedAt: iso(acknowledgedAt),
      };
      // An interruption during readback must not discard a known deadline.
      save();
    }
    const next = await readSnow(
      batch.roleId,
      send,
      definitions,
      step.key === "jar" ? undefined : state.overview,
    );
    if (plan.task === "pack" && batch.packCheck === "missing-rewards") {
      if (!verifyPackReadback(batch, next.overview))
        throw new SnowHalt("未收到有效奖励明细，库存变化无法核实，已停止");
      observe(next.overview);
      save();
      sample(next.profile);
      return;
    }
    batch.overview = next.overview;
    const progress =
      plan.task === "pack"
        ? 0
        : next.overview.progress[plan.task] - state.overview.progress[plan.task];
    if (plan.task === "pack") {
      const pair = SNOW_PACKS[plan.kind];
      const rewards = parseReceipt(response, true).rewards;
      const gold = Number(
        rewards?.find((r) => r.type === 3 && r.itemId === pair.goldId)?.quantity ?? 0,
      );
      if (
        !rewards?.length ||
        gold > step.count ||
        next.overview.items[pair.goldId]! - state.overview.items[pair.goldId]! !== gold ||
        !isDeepStrictEqual(next.overview.progress, state.overview.progress)
      )
        throw new SnowHalt("开启奖励或金道具增量无法核实，本组待核对，不会重复开启");
    }
    if (step.key === "box-points") {
      if (!matchesClaim(step, state.overview, next.overview, response))
        throw new SnowHalt("兑换结果与预计返箱不符，请核对积分及宝箱，已停止后续开箱");
    } else if (
      progress !== step.credit ||
      !verifiedDebit(before, balanceAfter(next, step, before), step, response) ||
      (recycling && step.itemId !== null && !matchesOpen(step, state.overview, next.overview))
    )
      throw new SnowHalt("库存或悬赏进度与预期不符，本组待核对，已停止");
    observe(next.overview);
    batch.completed++;
    batch.inFlight = null;
    save();
    sample(next.profile);
    state = next;
    let last = acknowledgedAt;
    if (plan.task !== "pack" && step.credit > 0 && !stopping()) {
      const task = plan.task;
      for (const track of ["snow", "wish"] as const) {
        const progress = track === "snow" ? state.overview.progress : state.overview.wishProgress;
        // A locked wish board has no independent progress. Never substitute
        // base progress for the wish track or claim unearned stages.
        if (!progress || progress[task] < snowTiers(task)[0]!.target) continue;
        const pending = snowPending(state.overview, track, task);
        if (pending?.count === 0) continue;
        const result = await collectTiers(claimContext, state, task, track, last);
        state = result.state;
        last = result.last;
        if (stopping()) break;
      }
    }
    if (batch.completed < steps.length && !stopping()) await pause(last);
  }
}
