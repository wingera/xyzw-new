import {
  BOX_STAGES,
  boxReturns,
  returnedKeys,
  snowSteps,
  type BoxWallet,
  type ReturnCounts,
  type SnowPlan,
  type SnowOverview,
} from "@xyzw/contracts";
import { Amount, fmt, ItemIcon, itemInfo } from "./Item";

const rewardKeys = {
  2002: "bronze-chest",
  2003: "golden-chest",
  2004: "platinum-chest",
  2005: "diamond-chest",
} as const;

function Returned({ counts }: { counts: ReturnCounts }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {returnedKeys.map(
        (id) =>
          counts[id] > 0 && <Amount key={id} item={rewardKeys[id]} value={counts[id]} named />,
      )}
    </span>
  );
}

export function BoxBalance({
  box,
  maximum,
  enabled,
  toggle,
}: {
  box: BoxWallet;
  maximum: number;
  enabled: boolean;
  toggle: (value: boolean) => void;
}) {
  const now = boxReturns(box);
  const next = BOX_STAGES[box.lastReward % BOX_STAGES.length]!;
  return (
    <section className="space-y-2 rounded-xl border border-[var(--border-subtle)] px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5">
          <ItemIcon item="box-points" size={22} />
          兑换积分{" "}
          <b className="tabular-nums">
            {fmt(box.balance)} / {next[0]}
          </b>
          <span className="text-[var(--ink-secondary)]">
            当前档 · {itemInfo(rewardKeys[next[1]]).label}
          </span>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => toggle(e.target.checked)}
            className="size-4 accent-[var(--accent-primary)]"
          />
          配箱时计入返箱
        </label>
      </div>
      {now.spent > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          现在可兑 {fmt(now.spent)} 分 <Returned counts={now.rewards} /> 余 {fmt(now.after.balance)}{" "}
          分
        </div>
      ) : (
        <p className="text-[12px] text-[var(--ink-secondary)]">
          再积 {fmt(next[0] - box.balance)} 分可兑下一箱
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="font-medium text-[var(--accent-primary)]">
          含循环返箱，整批预计可开 {fmt(maximum)} 活动分
        </span>
        <details className="group w-full">
          <summary className="cursor-pointer text-[var(--ink-secondary)]">
            每轮 500 分 · 查看 9 档返箱顺序
          </summary>
          <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-9">
            {BOX_STAGES.map(([cost, id], i) => (
              <div
                key={i}
                className={
                  "flex flex-col items-center rounded-lg py-1 " +
                  (i === box.lastReward % 9
                    ? "bg-[var(--accent-primary-soft)]"
                    : "bg-[var(--surface-tinted)]")
                }
              >
                <span>第 {i + 1} 档</span>
                <ItemIcon item={rewardKeys[id]} size={25} />
                <b>{cost} 分</b>
              </div>
            ))}
          </div>
          <p className="mt-2">
            每档返 1 箱，领完第 9 档后从头循环。兑换不增加悬赏进度，只有开箱才增加活动分。
          </p>
        </details>
      </div>
    </section>
  );
}

export function ExchangePreview({
  plan,
  box,
  confirm = false,
}: {
  plan: SnowPlan;
  box: SnowOverview["box"];
  confirm?: boolean;
}) {
  if (plan.task !== "chest" || !box) return null;
  const steps = snowSteps(plan);
  if (!steps.length) return null;
  const exchanges = steps.flatMap((s, i) =>
    s.key === "box-points" ? [{ ...s, position: i + 1 }] : [],
  );
  const gains: ReturnCounts = { 2002: 0, 2003: 0, 2004: 0, 2005: 0 };
  const total = exchanges.reduce((n, s) => {
    for (const id of returnedKeys) gains[id] += s.claim.rewards[id];
    return n + s.count;
  }, 0);
  const last = exchanges.at(-1);
  const after = last?.claim.after ?? box;
  const unclaimed = steps.slice(last?.position ?? 0).reduce((sum, s) => sum + s.credit, 0);
  const more = boxReturns(after, unclaimed);
  return (
    <div className="space-y-2 rounded-xl bg-[var(--surface-tinted)] p-3 text-[12px]">
      {total > 0 ? (
        <>
          <p className="font-semibold text-[var(--status-warn)]">
            需自动兑换 {exchanges.length} 次，共用 {fmt(total)} 兑换积分
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            预计返还 <Returned counts={gains} />
          </div>
          {confirm && (
            <ol className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
              {exchanges.map((s) => (
                <li key={s.position} className="flex flex-wrap items-center gap-x-2">
                  <b>第 {s.position} 步</b> 用 {fmt(s.count)} 分，余 {fmt(s.claim.after.balance)} 分
                  <Returned counts={s.claim.rewards} />
                </li>
              ))}
            </ol>
          )}
          <p>每次领取当时所有可兑档，核对到账后再开箱。不会开启钻石箱。</p>
        </>
      ) : (
        <p>现有库存足够，本次不兑换积分。</p>
      )}
      <div className="flex flex-wrap items-center gap-1.5 text-[var(--ink-secondary)]">
        结束后预计余 {fmt(after.balance + unclaimed)} 分
        {more.spent > 0 && (
          <>
            · 可兑未领 <Returned counts={more.rewards} />
          </>
        )}
      </div>
    </div>
  );
}
