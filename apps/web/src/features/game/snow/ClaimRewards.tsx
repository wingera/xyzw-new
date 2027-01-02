import { Gift } from "lucide-react";
import {
  snowPending,
  snowTaskNames,
  snowTiers,
  type SnowBatch,
  type SnowOverview,
  type SnowPlan,
  type SnowTask,
  type SnowTrack,
} from "@xyzw/contracts";
import { Button } from "@/components/ui/Button";
import { Amount } from "./Item";
import type { SpendProps } from "./spendTypes";

function Rewards({
  task,
  track,
  from,
  through,
}: {
  task: SnowTask;
  track: SnowTrack;
  from: number;
  through: number;
}) {
  const wish = track === "wish";
  const amount = snowTiers(task)
    .slice(from - 1, through)
    .reduce((n, t) => n + (wish ? t.wish : t.globe), 0);
  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Amount item={wish ? 5311 : 5304} value={amount} named />
      {!wish && <Amount item={5303} value={amount * 2} named />}
    </span>
  );
}

export function PendingRewards({
  data,
  task,
  track,
  disabled,
  review,
}: SpendProps & { task: SnowTask; track: SnowTrack }) {
  const range = snowPending(data, track, task);
  if (!data.claimed) return null;
  const current = (track === "snow" ? data.progress : data.wishProgress)?.[task] ?? 0;
  if (!range)
    return current >= snowTiers(task)[0]!.target ? (
      <p className="mt-2 text-[12px] text-[var(--status-warn)]">
        档位状态待核对，暂不支持补领。
      </p>
    ) : null;
  if (!range.count) return null;
  const { from, through } = range;
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-fill)] px-3 py-2 text-[12px]">
      <span className="inline-flex flex-wrap items-center gap-2">
        <b className="inline-flex items-center gap-1 text-[var(--accent-primary)]">
          <Gift size={15} />
          待领 {range.count} 档
        </b>
        <Rewards task={task} track={track} from={from} through={through} />
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        aria-label={"补领" + snowTaskNames[task] + "奖励"}
        onClick={() => review({ task: "claim", track, category: task, from, through })}
      >
        补领
      </Button>
    </div>
  );
}

export function ClaimReview({
  data,
  plan,
  disabled,
  cancel,
  confirm,
}: {
  data: SnowOverview;
  plan: Extract<SnowPlan, { task: "claim" }>;
  disabled: boolean;
  cancel: () => void;
  confirm: () => void;
}) {
  const { category, from, through, track } = plan;
  const live = snowPending(data, track, category);
  const stale = !live || from !== live.from || through !== live.through;
  return (
    <section className="space-y-4 text-[13px]">
      <h3 className="font-semibold text-[16px]">
        补领{track === "snow" ? "雪山" : "星愿"}悬赏 · {snowTaskNames[category]}第 {from}
        {through > from ? "–" + through : ""} 档
      </h3>
      <div className="rounded-xl bg-[var(--surface-fill)] p-4">
        <Rewards task={category} track={track} from={from} through={through} />
      </div>
      <p>
        {stale
          ? "待领档位已变动，请返回刷新。"
          : "仅领取这 " + (through - from + 1) + " 档奖励，不消耗道具、不自动开启。"}
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={cancel}>
          取消
        </Button>
        <Button disabled={disabled || stale} onClick={confirm}>
          确认补领
        </Button>
      </div>
    </section>
  );
}

export function ClaimStatus({ batch }: { batch: SnowBatch }) {
  const claims = batch.claims ?? [];
  const last = claims.at(-1);
  const verified = claims.filter((x) => x.confirmed).length;
  const manual = batch.input.plan.task === "claim";
  if (!last && !manual) return null;
  return (
    <span className="ml-1 inline-flex flex-wrap gap-x-2">
      <b className="text-[var(--accent-primary)]">已领取 {verified} 档</b>
      {last && !last.confirmed && (
        <span>
          {snowTaskNames[last.task]}第 {last.tier} 档
          {batch.status === "running" ? "领取中" : "待核对"}
        </span>
      )}
    </span>
  );
}

export function ClaimMessage({ batch }: { batch: SnowBatch }) {
  if (!batch.message) return null;
  const checked = batch.claims?.at(-1)?.readbackAt ?? batch.packReadback;
  return (
    <p className={checked ? "mt-1 text-[var(--status-ok)]" : "mt-1 text-[var(--status-warn)]"}>
      {batch.message}
    </p>
  );
}
