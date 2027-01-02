import { z } from "zod";
import {
  resourceBatchPlan,
  type ResourceBatch,
  type ResourceBatchReason,
  type ResourceBatchStart,
} from "@xyzw/contracts";
import { iso } from "../../../core/time.js";
import { consumeResourceGroup, resourceGroupSize } from "../actions.js";
import type { Send } from "../../../core/gameCommand.js";
import { readProfileRoleId } from "../../wechat/direct.js";
import { hasArenaOptions, type ArenaSelection } from "../arena/targeting.js";
import { formation, FormationUnconfirmed } from "../formation.js";
import {
  ARENA_HELPER_PACE_MS,
  ARENA_MAX_FREE_PER_DAY,
  arenaLevelAllowed,
  arenaSession,
  checkArenaBalance,
  defaultPaceWait,
  freeArenaRemaining,
  MONTHLY_ARENA_PACE_MS,
  MONTHLY_FISH_PACE_MS,
  RESOURCE_CONSUME_PACE_MS,
  type PaceWait,
} from "../battles.js";
import { monthlyPeriod, readFishingProgress, readProgress } from "../monthly.js";
import {
  freeFishingRemaining,
  checkFishingBalance,
  returnedNormalRods,
} from "../fishing.js";
import { shanghaiDay } from "../../../core/gameCalendar.js";
import { readBatchBalances } from "../resources.js";

type Line = ResourceBatch["lines"][number];
export function appendBatchLog(batch: ResourceBatch, message: string) {
  const time = new Date().toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
  batch.logs = [
    ...(batch.logs ?? []),
    (time + " " + message).slice(0, 240),
  ].slice(-120);
}
function lines(
  action: ResourceBatch["action"],
  initial: ResourceBatch["initial"],
) {
  return resourceBatchPlan(action, initial).map(({ key, planned }) => ({
    key,
    planned,
    completed: 0,
    unconfirmed: 0,
    remaining: planned,
    before: null,
    balance: null,
  }));
}
export function newResourceBatch(
  roleId: string,
  batchId: string,
  input: ResourceBatchStart,
): ResourceBatch {
  const startedAt = iso();
  return {
    ...input,
    roleId,
    batchId,
    version: 1,
    status: "running",
    reason: null,
    startedAt,
    updatedAt: startedAt,
    initial: null,
    progress: null,
    lines: lines(input.action, null),
  };
}

export async function verifyBatch(send: Send, batch: ResourceBatch) {
  const date = shanghaiDay();
  const role = await send("role_getroleinfo");
  const balances = readBatchBalances(
    role,
    batch.lines.map((line) => line.key),
  );
  const progress =
    batch.action.actionId === "monthly.fill" ? await readProgress(send) : null;
  const fishing = batch.lines.some((l) => l.fishing)
    ? {
        date,
        freeRemaining: freeFishingRemaining(role),
        progress: progress?.fish ?? (await readFishingProgress(send)),
      }
    : undefined;
  if (fishing && shanghaiDay() !== date) throw new Error("Fishing day changed");
  return {
    roleId: batch.roleId,
    batchId: batch.batchId,
    checkedAt: iso(),
    balances,
    progress,
    fishing,
  };
}

class Halt extends Error {
  constructor(readonly reason: ResourceBatchReason) {
    super(reason);
  }
}
const acknowledgment = z.object({ success: z.boolean().optional() });
export async function executeResourceBatch(
  send: Send,
  batch: ResourceBatch,
  persist: () => void,
  signal?: AbortSignal,
  wait: PaceWait = defaultPaceWait,
  context?: Pick<ArenaSelection, "selfId" | "history">,
): Promise<ResourceBatchReason | null> {
  const { action } = batch;
  const monthly = action.actionId === "monthly.fill";
  const selection: ArenaSelection | undefined =
    action.actionId === "arena" && hasArenaOptions(action)
      ? {
          options: action,
          history: context?.history ?? [],
          selfId: context?.selfId ?? null,
          verifyRefresh: async () => {
            const tickets = batch.lines[0]!;
            const current = await balance(tickets);
            check(true);
            if (current.value !== tickets.balance)
              throw new Halt("balance_mismatch");
            if (!current.arenaLevelOk) throw new Halt("arena_closed");
          },
        }
      : undefined;
  const date = shanghaiDay(Date.parse(batch.startedAt));
  function samePeriod() {
    if (signal?.aborted) throw new Halt("interrupted");
    const today = shanghaiDay();
    if (today !== date) throw new Halt("period_changed");
  }
  function check(arena = false) {
    if (batch.status === "stopping") throw new Halt("user_stop");
    samePeriod();
    if (arena && !monthlyPeriod().arenaOpen) throw new Halt("arena_closed");
  }
  async function balance(line: Line) {
    const role = await send("role_getroleinfo");
    if (selection)
      selection.selfId = readProfileRoleId(role) ?? selection.selfId;
    return {
      value: readBatchBalances(role, [line.key])[0]!.value,
      free:
        line.key === "normal-fishing-rod"
          ? freeFishingRemaining(role)
          : line.key === "arena-ticket"
            ? freeArenaRemaining(role)
            : null,
      arenaLevelOk: arenaLevelAllowed(role, !!selection),
    };
  }
  const appendLog = (message: string) => appendBatchLog(batch, message);
  const prepareArena = arenaSession(
    send,
    () => check(true),
    (msg) => {
      appendLog(msg);
      persist();
    },
  );
  async function run(
    line: Line,
    arena: boolean,
    initialFree: number | null = null,
  ) {
    let arenaFree = arena ? initialFree : null;
    while (line.remaining) {
      check(arena);
      const fish = line.fishing;
      const freeBefore = arena ? arenaFree : (fish?.freeRemaining ?? null);
      const free = (freeBefore ?? 0) > 0;
      const n =
        arena || free
          ? 1
          : resourceGroupSize(line.remaining, action.actionId === "recruit");
      const before = line.balance!;
      if (!free && before < n) throw new Halt("insufficient_balance");
      let consume: () => Promise<unknown>;
      if (arena) {
        const fightIndex = line.completed + 1;
        appendLog(`第 ${fightIndex} 场：筛选对手…`);
        persist();
        const fight = await prepareArena(
          action.actionId === "arena" ? action.avoid : undefined,
          selection,
        );
        if (!fight) throw new Halt("no_eligible_target");
        consume = fight;
      } else {
        if (action.actionId === "arena") throw new Halt("upstream_error");
        const group =
          action.actionId === "monthly.fill"
            ? { actionId: "fish" as const, type: 1 as const, count: n }
            : action;
        consume = () => consumeResourceGroup(send, group, n);
      }
      check(arena);
      // Persist the maximum uncertain quantity before handing off to the transport.
      line.remaining -= n;
      line.unconfirmed = n;
      persist();
      let failed = false;
      let returned = 0;
      let fightWon: boolean | undefined;
      try {
        const rawResult = await consume();
        const result = acknowledgment.parse(rawResult);
        failed = result.success === false;
        if (!failed && line.key === "normal-fishing-rod")
          returned = returnedNormalRods(rawResult);
        if (arena && rawResult && typeof rawResult === "object") {
          const bd = (
            rawResult as { battleData?: { result?: { isWin?: unknown } } }
          ).battleData;
          if (typeof bd?.result?.isWin === "boolean")
            fightWon = bd.result.isWin;
        }
      } catch {
        failed = true;
      }
      if (arena) {
        appendLog(
          failed
            ? `第 ${line.completed + 1} 场：战斗请求失败`
            : `第 ${line.completed + 1} 场：${
                fightWon === true
                  ? "胜利"
                  : fightWon === false
                    ? "失败"
                    : "已完成"
              }`,
        );
      }
      // No repeat writes, including when an acknowledgement was lost.
      samePeriod();
      const after = await balance(line).catch(() => null);
      samePeriod();
      const previous = batch.progress;
      const progress = monthly
        ? await readProgress(send).catch(() => null)
        : null;
      const fishProgress = monthly
        ? progress?.fish
        : fish
          ? await readFishingProgress(send).catch(() => undefined)
          : undefined;
      samePeriod();
      if (after !== null) line.balance = after.value;
      if (line.arena) line.arena.freeRemaining = after?.free ?? null;
      if (progress) batch.progress = progress;
      const lastFish = fish?.progress;
      if (fish) {
        fish.freeRemaining = after?.free ?? null;
        if (fishProgress !== undefined) fish.progress = fishProgress;
      }
      if (
        (arena && failed) ||
        after === null ||
        (monthly && !progress) ||
        (fish && fishProgress === undefined)
      )
        throw new Halt("upstream_error");
      if (fish || (monthly && line.key === "normal-fishing-rod")) {
        const reason = checkFishingBalance(
          { rods: before, free: freeBefore },
          { rods: after.value, free: after.free },
          n,
          returned,
        );
        if (reason) throw new Halt(reason);
        if (
          fish &&
          (fish.progress !== lastFish! + n || fish.freeRemaining === null)
        )
          throw new Halt("progress_mismatch");
      } else if (arena) {
        const reason = checkArenaBalance(
          { tickets: before, free: freeBefore },
          { tickets: after.value, free: after.free },
          n,
        );
        if (reason) throw new Halt(reason);
        // With no previous counter, the only confirmed free first fight
        // has unchanged tickets and two free entries left after readback.
        if (freeBefore === null && after.value === before) {
          if (line.completed) throw new Halt("progress_mismatch");
          line.arena = {
            date,
            freeBefore: ARENA_MAX_FREE_PER_DAY,
            freeRemaining: after.free,
            freeCompleted: 0,
            ticketsUsed: 0,
          };
        }
        if (line.arena && after.free === null)
          throw new Halt("progress_mismatch");
        arenaFree = after.free;
      } else if (before - after.value + returned !== n)
        throw new Halt("balance_mismatch");
      if (
        progress &&
        previous &&
        (progress.fish - previous.fish !== (arena ? 0 : n) ||
          progress.arena - previous.arena !== (arena ? 1 : 0))
      )
        throw new Halt("progress_mismatch");
      if (fish) {
        if (free) fish.freeCompleted++;
        else fish.rodsUsed += n;
      }
      if (returned) {
        line.rodsReturned = (line.rodsReturned ?? 0) + returned;
        appendLog(
          `普通钓鱼 ${n} 次，用竿 ${free ? 0 : n} 根，返还 ${returned} 根，库存 ${before} → ${after.value}`,
        );
      }
      if (line.arena) {
        if (after.value === before) line.arena.freeCompleted++;
        else line.arena.ticketsUsed++;
      }
      line.completed += n;
      line.unconfirmed = 0;
      persist();
      if (failed) throw new Halt("upstream_error");
      if (line.remaining) {
        check(arena);
        if (arena && !after.arenaLevelOk) throw new Halt("arena_closed");
        const paceMs = arena
          ? monthly
            ? MONTHLY_ARENA_PACE_MS
            : ARENA_HELPER_PACE_MS
          : free
            ? 0
            : monthly
              ? MONTHLY_FISH_PACE_MS
              : RESOURCE_CONSUME_PACE_MS;
        if (paceMs > 0) await wait(paceMs, signal);
      }
    }
  }
  try {
    check();
    if (monthly) {
      const initial = await readProgress(send);
      samePeriod();
      batch.initial = batch.progress = initial;
      batch.lines = lines(action, initial);
      persist();
    }
    for (const line of batch.lines) {
      if (!line.remaining) continue;
      const arena = line.key === "arena-ticket";
      check(arena);
      const initial = await balance(line);
      check(arena);
      if (action.actionId === "monthly.fill" && action.monthEnd) {
        const kind = arena ? "arena" : "fish";
        const approved = Math.max(
          0,
          action[kind] - (action.monthEnd[kind] ?? 0),
        );
        if (line.remaining - (initial.free ?? 0) > approved)
          throw new Halt("progress_mismatch");
      }
      line.before = line.balance = initial.value;
      if (arena && initial.free && initial.free > 0) {
        line.arena = {
          date,
          freeBefore: initial.free,
          freeRemaining: initial.free,
          freeCompleted: 0,
          ticketsUsed: 0,
        };
      }
      if (
        line.key === "normal-fishing-rod" &&
        initial.free &&
        initial.free > 0
      ) {
        const progress =
          batch.progress?.fish ?? (await readFishingProgress(send));
        samePeriod();
        line.fishing = {
          date,
          freeBefore: initial.free,
          freeRemaining: initial.free,
          freeCompleted: 0,
          rodsUsed: 0,
          progressBefore: progress,
          progress,
        };
      }
      persist();
      check(arena);
      if (arena && !initial.arenaLevelOk) throw new Halt("arena_closed");
      if (arena && line.balance < 1 && !(initial.free ?? 0))
        throw new Halt("insufficient_balance");
      if (
        arena &&
        (action.actionId === "monthly.fill" || action.actionId === "arena") &&
        action.teamId
      )
        await formation(
          send,
          action.teamId,
          () => run(line, true, initial.free),
          () => check(true),
          action.actionId === "monthly.fill" ||
            action.restoreTeamAfter !== false,
        );
      else await run(line, arena, initial.free);
    }
    return null;
  } catch (error) {
    if (error instanceof Halt) return error.reason;
    if (error instanceof FormationUnconfirmed) return "lineup_unconfirmed";
    if (signal?.aborted) return "interrupted";
    return "upstream_error";
  }
}
