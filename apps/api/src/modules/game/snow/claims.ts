import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  SNOW_EVENT,
  snowMissionId,
  snowPending,
  snowTiers,
  type SnowBatch,
  type SnowClaim,
  type SnowTask,
  type SnowTrack,
  type SnowOverview,
  type SnowLog,
} from "@xyzw/contracts";
import { parseReceipt } from "@xyzw/protocol";
import { iso } from "../../../plugins/auth.js";
import type { Definitions } from "../../../scheduler/automation/definitions.js";
import type { Send } from "../actions.js";
import { ensureSnowOpen, readSnow } from "./overview.js";

export class SnowHalt extends Error {}

type Snapshot = Awaited<ReturnType<typeof readSnow>>;
type Context = {
  batch: SnowBatch;
  send: Send;
  definitions: Definitions;
  checkSession: () => void;
  save: () => void;
  observe: (data: SnowOverview) => void;
  sample: (profile: unknown) => void;
  pause: (last: number) => Promise<void>;
};
export function tierGains(
  claim: Pick<SnowClaim, "task" | "tier" | "track">,
): NonNullable<SnowLog["rewards"]> {
  const tier = snowTiers(claim.task)[claim.tier - 1]!;
  const line = (itemId: number, n: number) => ({ type: 3, itemId, quantity: String(n), key: null });
  return claim.track === "snow"
    ? [line(5304, tier.globe), line(5303, tier.remote)]
    : [line(5311, tier.wish)];
}
const reply = z.object({
  success: z.literal(true).optional(),
  activityId: z.int().optional(),
  missionId: z.int().optional(),
  reward: z.unknown().optional(),
});

function matchesReward(
  before: SnowOverview,
  after: SnowOverview,
  claim: SnowClaim,
  result: unknown,
) {
  const { track, task, tier } = claim;
  const data = reply.safeParse(result).data;
  const activityId = track === "snow" ? SNOW_EVENT.id : SNOW_EVENT.wishId;
  if (
    !data ||
    (data.activityId !== undefined && data.activityId !== activityId) ||
    (data.missionId !== undefined && data.missionId !== snowMissionId(track, task, tier))
  )
    return false;
  if (
    after.claimed?.[track][task] !== tier ||
    before.claimed?.[track][task] !== tier - 1 ||
    !isDeepStrictEqual(before.progress, after.progress) ||
    !isDeepStrictEqual(before.wishProgress, after.wishProgress)
  )
    return false;
  const expected = tierGains(claim);
  if (
    !expected.every((r) => after.items[r.itemId]! - before.items[r.itemId]! === Number(r.quantity))
  )
    return false;
  if (data.reward === undefined) return true;
  const rewards = parseReceipt(result).rewards;
  return (
    rewards?.length === expected.length &&
    expected.every((r) =>
      rewards.some((g) => r.itemId === g.itemId && r.type === g.type && r.quantity === g.quantity),
    )
  );
}

// Claims are writes in the same role reservation. Store their wire sequence
// separately so inserting rewards cannot shift any subsequent debit receipt.
export async function collectTiers(
  ctx: Context,
  state: Snapshot,
  task: SnowTask,
  track: SnowTrack,
  last: number,
) {
  const { batch, send } = ctx;
  const pending = snowPending(state.overview, track, task);
  if (!pending) throw new SnowHalt("领取记录未能核实，已停止，请刷新后查看档位");
  for (let tier = pending.from; tier <= pending.through; tier++) {
    if (batch.status !== "running") break;
    await ctx.pause(last);
    if (batch.status !== "running") break;
    ctx.checkSession();
    ensureSnowOpen();
    const latest = snowPending(state.overview, track, task);
    if (!latest || latest.from !== tier || latest.through !== pending.through)
      throw new SnowHalt("悬赏进度或已领取档位发生变化，已停止");
    const claims = (batch.claims ??= []);
    const claim: SnowClaim = {
      track,
      task,
      tier,
      confirmed: false,
      sequence: batch.completed + claims.length + 1,
    };
    claims.push(claim);
    batch.lastSentAt = iso();
    ctx.save();
    try {
      const result = await send("activity_claimtaskreward", {
        activityId: track === "snow" ? SNOW_EVENT.id : SNOW_EVENT.wishId,
        missionId: snowMissionId(track, task, tier),
      });
      last = Date.now();
      const next = await readSnow(batch.roleId, send, ctx.definitions, state.overview);
      batch.overview = next.overview;
      if (!matchesReward(state.overview, next.overview, claim, result))
        throw new Error("Unconfirmed mission claim");
      ctx.observe(next.overview);
      claim.confirmed = true;
      ctx.save();
      ctx.sample(next.profile);
      state = next;
    } catch {
      throw new SnowHalt("第 " + tier + " 档领取结果待核对，已停止，未自动重发");
    }
  }
  return { state, last };
}
