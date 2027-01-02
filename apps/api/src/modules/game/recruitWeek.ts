import { z } from "zod";
import type { RoleAction } from "@xyzw/contracts";
import { conflict } from "../../core/errors.js";
import type { Send } from "../../core/gameCommand.js";

const counter = z.int().nonnegative();
const list = z.object({
  activity: z.array(z.object({ type: counter }).loose()).max(500),
  myTotalInfo: z.record(z.string(), z.unknown()).optional(),
});
const activityTime = z
  .union([counter, z.date().transform((d) => d.getTime())])
  .refine((n) => Number.isSafeInteger(n) && n >= 0);
const event = z.object({
  id: counter.positive(),
  openTime: activityTime,
  endTime: activityTime,
  data: z.object({
    rounds: counter.positive(),
    rewards: z
      .array(z.object({ num: counter.positive() }))
      .min(1)
      .max(100),
  }),
});
const progress = z.object({ rounds: counter, num: counter });
const key = "week:act:cr:cnt:1";
const stats = z.object({
  role: z.object({
    statistics: z.record(z.string(), z.unknown()),
    statisticsTime: z.record(z.string(), z.unknown()),
  }),
});

async function read(send: Send) {
  const obj = z.record(z.string(), z.unknown());
  const raw = obj.parse(await send("activity_get"));
  const body = obj.parse(raw.body ?? raw);
  const info = list.parse(Array.isArray(body.activity) ? body : body.activity);
  const now = Date.now();
  const active = info.activity
    .filter((item) => item.type === 1)
    .map((item) => event.parse(item))
    .filter((item) => item.openTime <= now && item.endTime > now);
  if (!active.length) return null;
  const [item] = active;
  if (!item || active.length !== 1)
    throw new Error("Ambiguous recruitment activity");
  const { rounds, num } = progress.parse(info.myTotalInfo?.[item.id]);
  const maxRounds = item.data.rounds;
  const maxNum = Math.max(...item.data.rewards.map((reward) => reward.num));
  if (rounds > maxRounds) throw new Error("Invalid recruitment rounds");
  const completedRounds =
    rounds === maxRounds && num >= maxNum ? rounds : Math.max(0, rounds - 1);
  const { role } = stats.parse(await send("role_getroleinfo"));
  if (
    role.statistics[key] !== undefined &&
    role.statisticsTime[key] === undefined
  )
    throw new Error("Missing recruitment reward time");
  const timestamp = counter.parse(role.statisticsTime[key] ?? 0) * 1000;
  const claimed =
    timestamp >= item.openTime && timestamp <= item.endTime
      ? counter.parse(role.statistics[key])
      : 0;
  if (claimed > completedRounds) throw new Error("Invalid reward count");
  return {
    activityId: item.id,
    rounds,
    num,
    maxRounds,
    maxNum,
    completedRounds,
    unclaimedRounds: completedRounds - claimed,
  };
}

export async function recruitWeek(
  send: Send,
  claim?: Extract<RoleAction, { actionId: "recruit.claim" }>,
) {
  const before = await read(send);
  if (!claim) return { recruitWeek: before };
  const count = Object.values(claim.selectRewardsMap).reduce(
    (sum, n) => sum + n,
    0,
  );
  if (
    !before ||
    before.activityId !== claim.activityId ||
    count > before.unclaimedRounds
  )
    throw conflict();
  await send("activity_claimweekactreward", {
    typ: 1,
    selectRewardsMap: claim.selectRewardsMap,
  });
  const after = await read(send);
  if (
    !after ||
    after.activityId !== before.activityId ||
    after.unclaimedRounds !== before.unclaimedRounds - count
  )
    throw new Error("Recruitment reward unconfirmed");
  return { recruitWeek: after, count };
}
