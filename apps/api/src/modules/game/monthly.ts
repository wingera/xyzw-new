import { z } from "zod";
import { MONTHLY_TARGETS, monthlyPeriodAt, type RoleAction, type MonthlyStopSchema } from "@xyzw/contracts";
import type { Send } from "./actions.js";
import {
  arenaBalance,
  arenaLevelAllowed,
  arenaSession,
  checkArenaBalance,
  defaultPaceWait,
  MONTHLY_ARENA_PACE_MS,
  MONTHLY_FISH_PACE_MS,
  type PaceWait,
} from "./battles.js";
import { fishingBalance, checkFishingBalance } from "./fishing.js";
import { formation } from "./formation.js";
import { shanghaiDay } from "./reports.js";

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
  const progress = await readProgress(send);
  return { period: monthlyPeriod(), progress };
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
  if (crossedMonth()) return finish("period_changed");
  const fishGoal = scheduled
    ? Math.ceil((MONTHLY_TARGETS.fish * period.day) / period.days)
    : MONTHLY_TARGETS.fish;
  const prepareArena = arenaSession(send);
  const readArenaRole = async () => {
    const data = await send("role_getroleinfo");
    return {
      ...arenaBalance(data),
      levelOk: arenaLevelAllowed(data),
    };
  };
  let fishing: ReturnType<typeof fishingBalance> | undefined;
  let arenaState: ReturnType<typeof arenaBalance> | undefined;
  let reserved = false;
  async function fill(key: "fish" | "arena"): Promise<Reason | undefined> {
    const goal = key === "fish" ? fishGoal : MONTHLY_TARGETS.arena;
    while (progress[key] < goal && completed[key] < input[key]) {
      if (crossedMonth()) return "period_changed";
      if (key === "fish") {
        fishing ??= fishingBalance(await send("role_getroleinfo"));
        if (period.date !== shanghaiDay()) return "period_changed";
      }
      const free =
        key === "fish"
          ? (fishing?.free ?? 0) > 0
          : (arenaState?.free ?? 0) > 0;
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
      if (key === "fish") {
        await send("artifact_lottery", {
          type: 1,
          newFree: true,
          lotteryNumber: n,
        });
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
        const reason = checkFishingBalance(fishing!, next, gain);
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
  if (reason || !input.arena || progress.arena >= MONTHLY_TARGETS.arena) return finish(reason);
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
