import { z } from "zod";
import {
  MONTHLY_TARGETS,
  monthlyPeriodAt,
  monthlyNeed,
  type RoleAction,
  type MonthlyStopSchema,
} from "@xyzw/contracts";
import type { Send } from "../../core/gameCommand.js";
import {
  arenaBalance,
  arenaLevelAllowed,
  arenaSession,
  freeArenaRemaining,
  checkArenaBalance,
  defaultPaceWait,
  MONTHLY_ARENA_PACE_MS,
  MONTHLY_FISH_PACE_MS,
  type PaceWait,
} from "./battles.js";
import {
  fishingBalance,
  checkFishingBalance,
  freeFishingRemaining,
  returnedNormalRods,
} from "./fishing.js";
import { formation } from "./formation.js";
import { shanghaiDay } from "../../core/gameCalendar.js";

type Fill = Extract<RoleAction, { actionId: "monthly.fill" }>;
type Reason = z.infer<typeof MonthlyStopSchema>;
const count = z.int().nonnegative();
const progressSchema = z.object({
  myMonthInfo: z.object({ "2": z.object({ num: count.default(0) }) }),
  myArenaInfo: z.object({ num: count.default(0) }),
});
const record = z.record(z.string(), z.unknown());
export function monthlyPeriod(now = Date.now()) {
  return monthlyPeriodAt(now);
}
async function readActivity(send: Send) {
  const data = record.parse(await send("activity_get"));
  const body = data.body === undefined ? data : record.parse(data.body);
  return body.activity ?? body;
}
export async function readFishingProgress(send: Send) {
  return progressSchema
    .pick({ myMonthInfo: true })
    .parse(await readActivity(send)).myMonthInfo["2"].num;
}
export async function readProgress(send: Send) {
  const { myMonthInfo, myArenaInfo } = progressSchema.parse(
    await readActivity(send),
  );
  return { fish: myMonthInfo["2"].num, arena: myArenaInfo.num };
}
export async function monthlyStatus(send: Send) {
  const period = monthlyPeriod();
  const progress = await readProgress(send);
  const role = await send("role_getroleinfo");
  const now = Date.now();
  const current = monthlyPeriod(now);
  if (current.date !== period.date) throw Error("Monthly day changed");
  return {
    period: current,
    progress,
    monthlyFree: {
      fish: freeFishingRemaining(role, now),
      arena: freeArenaRemaining(role, now),
    },
  };
}

type ScheduledFishing = { enabled: () => boolean; reserve: () => boolean };
export async function fillMonthly(
  send: Send,
  input: Fill,
  scheduled?: ScheduledFishing,
  wait: PaceWait = defaultPaceWait,
) {
  const period = monthlyPeriod();
  const month = period.date.slice(0, 7);
  const crossedMonth = () => shanghaiDay().slice(0, 7) !== month;
  const completed = { fish: 0, arena: 0 };
  let progress = await readProgress(send);
  const finish = (stoppedReason?: Reason) => ({
    period: crossedMonth() ? period : monthlyPeriod(),
    progress,
    completed,
    stoppedReason,
  });
  if (crossedMonth() || (input.monthEnd && input.monthEnd.date !== period.date))
    return finish("period_changed");
  const fishDue =
    progress.fish + monthlyNeed("fish", progress.fish, period).today;
  const dailyGoal = Math.ceil(
    (MONTHLY_TARGETS.fish * period.day) / period.days,
  );
  const prepareArena = arenaSession(send);
  const readArenaRole = async () => {
    const data = await send("role_getroleinfo");
    return {
      ...arenaBalance(data),
      levelOk: arenaLevelAllowed(data),
    };
  };
  let fishing: ReturnType<typeof fishingBalance> | undefined;
  if (scheduled && input.fish && fishDue > progress.fish) {
    fishing = fishingBalance(await send("role_getroleinfo"));
    if (period.date !== shanghaiDay()) return finish("period_changed");
  }
  // The daily scheduler may use today's freebies when ahead of pace. It never
  // advances paid work beyond the opted-in daily schedule.
  const fishGoal = scheduled
    ? Math.min(
        fishDue,
        Math.max(dailyGoal, progress.fish + (fishing?.free ?? 0)),
      )
    : input.monthEnd
      ? fishDue
      : MONTHLY_TARGETS.fish;
  let arenaState: ReturnType<typeof arenaBalance> | undefined;
  let reserved = false;
  async function fill(key: "fish" | "arena"): Promise<Reason | undefined> {
    const goal =
      key === "fish"
        ? fishGoal
        : input.monthEnd
          ? progress.arena + monthlyNeed("arena", progress.arena, period).today
          : MONTHLY_TARGETS.arena;
    while (progress[key] < goal && completed[key] < input[key]) {
      if (crossedMonth()) return "period_changed";
      if (key === "fish") {
        fishing ??= fishingBalance(await send("role_getroleinfo"));
        if (period.date !== shanghaiDay()) return "period_changed";
      }
      const free =
        key === "fish" ? (fishing?.free ?? 0) > 0 : (arenaState?.free ?? 0) > 0;
      if (input.monthEnd && !completed[key]) {
        const approved = Math.max(0, input[key] - (input.monthEnd[key] ?? 0));
        const live = (key === "fish" ? fishing?.free : arenaState?.free) ?? 0;
        if (Math.min(goal - progress[key], input[key]) - live > approved)
          return "progress_mismatch";
      }
      const n = Math.min(
        key === "fish" && !free ? 10 : 1,
        goal - progress[key],
        input[key] - completed[key],
      );
      if (!free && (key === "fish" ? fishing!.rods : arenaState!.tickets) < n)
        return "insufficient_balance";
      if (scheduled) {
        if (period.date !== shanghaiDay()) return "period_changed";
        if (!scheduled.enabled()) return;
        if (!reserved) {
          if (!scheduled.reserve()) return;
          reserved = true;
        }
      }
      let returned = 0;
      if (key === "fish") {
        const reply = await send("artifact_lottery", {
          type: 1,
          newFree: true,
          lotteryNumber: n,
        });
        z.object({ success: z.literal(true).optional() }).parse(reply);
        returned = returnedNormalRods(reply);
      } else {
        if (!monthlyPeriod().arenaOpen) return "arena_closed";
        const fight = await prepareArena();
        if (crossedMonth()) return "period_changed";
        if (!monthlyPeriod().arenaOpen) return "arena_closed";
        if (!fight) throw new Error("Missing arena opponent");
        await fight();
      }
      if (crossedMonth() || (key === "fish" && period.date !== shanghaiDay()))
        return "period_changed";
      const after = await readProgress(send);
      if (crossedMonth() || (key === "fish" && period.date !== shanghaiDay()))
        return "period_changed";
      const gain = after[key] - progress[key];
      const other = key === "fish" ? "arena" : "fish";
      const changed = after[other] !== progress[other];
      progress = after;
      if (gain <= 0 || gain > n || changed) return "progress_mismatch";
      if (key === "fish") {
        const next = fishingBalance(await send("role_getroleinfo"));
        if (period.date !== shanghaiDay()) return "period_changed";
        const reason = checkFishingBalance(fishing!, next, gain, returned);
        if (reason) return reason;
        fishing = next;
      } else {
        const next = await readArenaRole();
        if (crossedMonth()) return "period_changed";
        const reason = checkArenaBalance(arenaState!, next, gain);
        if (reason) return reason;
        arenaState = next;
      }
      completed[key] += gain;
      if (gain !== n) return "progress_mismatch";
      if (progress[key] < goal && completed[key] < input[key]) {
        const paceMs =
          key === "arena"
            ? MONTHLY_ARENA_PACE_MS
            : free
              ? 0
              : MONTHLY_FISH_PACE_MS;
        if (paceMs > 0) await wait(paceMs);
      }
    }
  }
  const reason = await fill("fish");
  if (reason || !input.arena || progress.arena >= MONTHLY_TARGETS.arena)
    return finish(reason);
  if (!monthlyPeriod().arenaOpen) return finish("arena_closed");
  const arenaRole = await readArenaRole();
  if (crossedMonth()) return finish("period_changed");
  if (!monthlyPeriod().arenaOpen || !arenaRole.levelOk)
    return finish("arena_closed");
  arenaState = { tickets: arenaRole.tickets, free: arenaRole.free };
  if (!arenaState.tickets && !(arenaState.free ?? 0))
    return finish("insufficient_balance");
  const stop = input.teamId
    ? await formation(send, input.teamId, () => fill("arena"))
    : await fill("arena");
  return finish(stop);
}
