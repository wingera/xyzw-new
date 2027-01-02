import { useMemo, useState } from "react";
import { ArrowLeft, Calculator, Minus, Plus } from "lucide-react";
import {
  boxSeed,
  DEFAULT_CHEST_BATCHES,
  type SnowChestBatches,
  chestQuantityValid,
  woodCapacity,
  chestRoute,
  returnCapacity,
  planSnowChests,
  SNOW_CHESTS,
  SNOW_EVENT,
  SnowPlanSchema,
  snowPlanFits,
  snowProgress,
  snowSteps,
  snowStartValue,
  StartSnowBatchSchema,
  type SnowChestCounts,
  type SnowOverview,
  type SnowPlan,
  type StartSnowBatch,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { generateResourceBatchRequestId } from "../resourceBatches";
import { SendSize, SendBreakdown } from "./SendSize";
import { useTargetDraft } from "./useTargetDraft";
import { ClaimReview } from "./ClaimRewards";
import { GoldPreview } from "./Packs";
import { BoxBalance, ExchangePreview } from "./BoxReturns";
import { Amount, fmt, ItemIcon, itemInfo } from "./Item";

export type SpendProps = {
  data: SnowOverview;
  disabled: boolean;
  review: (plan: SnowPlan) => void;
};
const field =
  "h-9 min-w-0 rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-panel)] px-2 text-center text-[14px] font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]";
const parse = (text: string) => (/^\d{1,6}$/.test(text) ? Number(text) : NaN);
const rodSizes = Array.from({ length: 30 }, (_, i) => i + 1);
const unit = (task: SnowPlan["task"]) => (task === "chest" ? "分" : task === "jar" ? "个" : "次");

function Target({
  label,
  value,
  change,
  batch,
  max,
  tail,
  wood,
}: {
  label: string;
  value: string;
  change: (n: string) => void;
  batch: number;
  max?: number;
  tail?: number;
  wood?: 30 | 100;
}) {
  const n = parse(value) || 0;
  const increment = wood === 100 && max !== undefined && n + 100 > max ? 30 : batch;
  const decrement =
    wood === 100 && (n < 100 || !chestQuantityValid(2001, n + 100, n - 100, wood)) ? 30 : batch;
  return (
    <div className="inline-flex items-center gap-1">
      <Button
        aria-label={label + "减少一批"}
        size="icon"
        variant="secondary"
        disabled={n <= 0}
        onClick={() =>
          change(
            String(tail && n === tail && n % batch ? n - (n % batch) : Math.max(0, n - decrement)),
          )
        }
      >
        <Minus size={14} />
      </Button>
      <input
        aria-label={label + "目标数量"}
        inputMode="numeric"
        autoComplete="off"
        className={field + " w-[70px]"}
        value={value}
        maxLength={6}
        onChange={(e) => change(e.target.value)}
      />
      <Button
        aria-label={label + "增加一批"}
        size="icon"
        variant="secondary"
        disabled={(max !== undefined && n + increment > max) || (tail !== undefined && n >= tail)}
        onClick={() =>
          change(String(tail !== undefined ? Math.min(tail, n + increment) : n + increment))
        }
      >
        <Plus size={14} />
      </Button>
    </div>
  );
}

function Preview({
  data,
  task,
  credit,
}: {
  data: SnowOverview;
  task: Exclude<SnowPlan["task"], "pack" | "claim">;
  credit: number;
}) {
  const n = data.progress[task];
  const result = snowProgress(task, n, credit);
  const after = snowProgress(task, n + credit);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
      <span>
        预计进度{" "}
        <b>
          {fmt(n)} → {fmt(n + credit)} {unit(task)}
        </b>
      </span>
      {result.newTiers > 0 ? (
        <>
          <span>达成 {result.newTiers} 档，自动领取</span>
          <Amount item={5304} value={result.globes} />
          <Amount item={5303} value={result.globes * 2} />
          <GoldPreview kind="globe" count={result.globes} label="本次可领道具开启后" />
        </>
      ) : (
        <span>
          距下档还差 {fmt(after.gap)} {unit(task)}
        </span>
      )}
    </div>
  );
}

function valid(data: SnowOverview, plan: SnowPlan) {
  return snowPlanFits(plan, snowStartValue(data, plan));
}

export function SpendTarget({
  data,
  task,
  disabled,
  review,
}: SpendProps & {
  task: "recruit" | "catch" | "jar";
}) {
  const jar = task === "jar";
  const key = jar ? "jar" : task === "catch" ? "gold-fishing-rod" : "recruit-token";
  const stock = key === "jar" ? data.jars : data.stock[key];
  const gap = snowProgress(task, data.progress[task]).gap;
  const [text, change] = useTargetDraft(
    data.progress[task],
    String(Math.min(gap, stock ?? 0) || 1),
  );
  const [rodSize, setRodSize] = useState(30);
  const [recruitSize, setRecruitSize] = useState<1 | 30>(30);
  const count = jar ? (data.jars ?? 0) : parse(text);
  const plan: SnowPlan =
    task === "jar"
      ? { task, count }
      : task === "catch"
        ? { task, count, batchSize: rodSize }
        : { task, count, batchSize: recruitSize };
  const size = task === "catch" ? rodSize : recruitSize;
  const label = itemInfo(key).label;
  const issue =
    stock === null
      ? "可收数量未知，请刷新"
      : jar && !stock
        ? "暂无可收取的盐罐"
        : !Number.isSafeInteger(count) || count <= 0
          ? "请输入大于 0 的整数"
          : stock < count
            ? label + "库存不足"
            : !jar && Math.ceil(count / size) > 1000
              ? "每个计划最多 1,000 条，请提高每条数量或减少目标"
              : !valid(data, plan)
                ? "目标超出末档所需批数"
                : null;
  return (
    <div className="mt-3 space-y-2 rounded-xl bg-[var(--surface-fill)] p-3 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold">{jar ? "本次全部收取" : label + "消耗目标"}</div>
          <div className="text-[12px] text-[var(--ink-secondary)]">
            {jar ? "可收 " : "持有 "}
            {stock === null ? "—" : fmt(stock)}
            {jar ? " 个 · 不续罐" : " · 下档还差 " + fmt(gap)}
          </div>
        </div>
        {!jar && (
          <div className="flex flex-wrap items-center gap-3">
            {task === "catch" ? (
              <SendSize label={label} choices={rodSizes} value={rodSize} change={setRodSize} />
            ) : (
              <SendSize
                label={label}
                choices={[1, 30] as const}
                value={recruitSize}
                change={setRecruitSize}
              />
            )}
            <Target label={label} batch={size} value={text} change={change} />
          </div>
        )}
        <Button size="sm" disabled={disabled || !!issue} onClick={() => review(plan)}>
          {jar ? "核对收取" : "核对消耗"}
        </Button>
      </div>
      {issue ? (
        <p className="text-[var(--status-warn)]">{issue}</p>
      ) : (
        <>
          <SendBreakdown plan={plan} />
          <Preview data={data} task={task} credit={count} />
        </>
      )}
      {!jar && count > gap && gap > 0 && !issue && (
        <p className="text-[12px] text-[var(--status-warn)]">超出下档 {fmt(count - gap)} 次</p>
      )}
    </div>
  );
}

const empty = { 2001: "0", 2002: "0", 2003: "0", 2004: "0" };
export function ChestCalculator({ data, disabled, review }: SpendProps) {
  const { stock } = data;
  const gap = snowProgress("chest", data.progress.chest).gap;
  const [text, setText] = useTargetDraft(data.progress.chest, String(gap));
  const goal = parse(text);
  const [include, setInclude] = useState(true);
  const [sizes, setSizes] = useState<SnowChestBatches>(DEFAULT_CHEST_BATCHES);
  const seed = useMemo(() => boxSeed(data), [data]);
  const suggested = useMemo(
    () => planSnowChests(stock, goal, include ? seed : null, sizes),
    [stock, goal, seed, include, sizes],
  );
  const [raw, setRaw] = useTargetDraft(data.progress.chest, empty);
  const counts: SnowChestCounts = {
    2001: parse(raw[2001]),
    2002: parse(raw[2002]),
    2003: parse(raw[2003]),
    2004: parse(raw[2004]),
  };
  const total = SNOW_CHESTS.reduce((sum, r) => sum + stock[r.key] * r.unitPoints, 0);
  const points = SNOW_CHESTS.reduce((sum, r) => sum + counts[r.itemId] * r.unitPoints, 0);
  const plain = { task: "chest", counts, batchSizes: sizes } as const;
  const route =
    seed && include && SnowPlanSchema.safeParse(plain).success
      ? chestRoute(counts, seed, false, sizes)
      : null;
  const plan: SnowPlan =
    seed && route?.spend ? { ...plain, exchange: { ...seed, spend: route.spend } } : plain;
  const exceeds = SNOW_CHESTS.find((r) => counts[r.itemId] > stock[r.key]);
  const woodLimit = woodCapacity(stock["wooden-chest"], sizes[2001]);
  const invalidStack = SNOW_CHESTS.find(
    (r) =>
      counts[r.itemId] <= stock[r.key] &&
      !chestQuantityValid(r.itemId, stock[r.key], counts[r.itemId], sizes[2001]),
  );
  const issue = !gap
    ? "宝箱悬赏已全部完成"
    : !SnowPlanSchema.safeParse(plan).success
      ? "请输入有效的整数箱数，未使用的箱子填 0"
      : counts[2001] > woodLimit
        ? "木箱必须保留 100 个，本次最多可开 " + fmt(woodLimit) + " 个"
        : invalidStack
          ? invalidStack.itemId === 2001
            ? "木箱需要按所选的 30 或 100 个组合，且保留 100 个"
            : invalidStack.name +
              "须按 30 的倍数开启，或开完实际库存 " +
              fmt(stock[invalidStack.key]) +
              " 个"
          : exceeds && !route
            ? seed && include
              ? "库存和返箱不足，或方案超过 1,000 步，请调整数量"
              : exceeds.name + "库存不足"
            : points && !valid(data, plan)
              ? "请调整目标或每条数量，方案最多 1,000 步且不能超过末档所需批次"
              : null;
  function calculate() {
    if (!suggested.points) return;
    const v = suggested.counts;
    setRaw({
      2001: String(v[2001]),
      2002: String(v[2002]),
      2003: String(v[2003]),
      2004: String(v[2004]),
    });
  }
  return (
    <div className="space-y-3 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          库存折合 <b>{fmt(total)}</b> 分 · 保留木箱后可用 <b>{fmt(suggested.available)}</b> 分
        </span>
        <span>
          下档还差 <b>{fmt(gap)}</b> 分
        </span>
      </div>
      {seed ? (
        <BoxBalance
          box={seed}
          maximum={returnCapacity(seed, sizes[2001])}
          enabled={include}
          toggle={(value) => {
            setInclude(value);
            setRaw(empty);
          }}
        />
      ) : (
        <Alert tone="info">未获取兑换积分，仅按库存配箱。</Alert>
      )}
      <div className="space-y-2 rounded-xl bg-[var(--surface-fill)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 font-medium">
            想增加
            <input
              inputMode="numeric"
              aria-label="目标宝箱积分"
              className={field + " w-[72px] sm:w-24"}
              maxLength={6}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />{" "}
            分
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={!suggested.points || !gap}
            onClick={calculate}
          >
            <Calculator size={15} />
            按积分配箱
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto px-1.5"
            onClick={() => setRaw(empty)}
          >
            清空
          </Button>
        </div>
        {(!Number.isFinite(goal) || goal < 1 || goal > 100000 || !suggested.points) && (
          <p className="text-[12px] text-[var(--ink-secondary)]">
            {!Number.isFinite(goal) || goal < 1 || goal > 100000
              ? "请输入 1–100,000 的整数"
              : "1,000 步内无法达到目标，请调整数量"}
          </p>
        )}
      </div>
      <div className="divide-y divide-[var(--border-subtle)]">
        {SNOW_CHESTS.map((r) => (
          <div
            key={r.key}
            className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 py-2.5"
          >
            <div className="flex items-center gap-2">
              <ItemIcon item={r.key} size={32} />
              <div>
                <b>{r.name}</b> <span className="text-[11px]">{r.unitPoints} 分/个</span>
                <div className="text-[12px] text-[var(--ink-secondary)]">
                  有 {fmt(stock[r.key])}
                  {r.itemId === 2001 && (
                    <b className="text-[var(--accent-primary)]"> · 留 100，可开 {fmt(woodLimit)}</b>
                  )}
                  {route && counts[r.itemId] > stock[r.key] && (
                    <span className="text-[var(--status-warn)]">
                      {" "}
                      · 需返 {fmt(counts[r.itemId] - stock[r.key])}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 max-sm:w-full sm:justify-end">
              {r.itemId === 2001 ? (
                <SendSize
                  label={r.name}
                  choices={[30, 100] as const}
                  value={sizes[2001]}
                  change={(n) => {
                    setSizes({ ...sizes, 2001: n });
                    setRaw(empty);
                  }}
                />
              ) : (
                <span className="text-[12px] text-[var(--ink-secondary)]">
                  {stock[r.key] === 0
                    ? "暂无库存"
                    : stock[r.key] < 30
                      ? "余 " + stock[r.key] + " 个全开"
                      : "每条 30 个"}
                </span>
              )}
              <Target
                label={r.name}
                batch={sizes[r.itemId]}
                wood={r.itemId === 2001 ? sizes[2001] : undefined}
                tail={r.itemId === 2001 ? undefined : stock[r.key]}
                max={r.itemId === 2001 ? woodLimit : undefined}
                value={raw[r.itemId]}
                change={(v) => setRaw({ ...raw, [r.itemId]: v })}
              />
              <span className="w-[76px] text-right font-semibold tabular-nums text-[var(--accent-primary)]">
                +{fmt((counts[r.itemId] || 0) * r.unitPoints)} 分
              </span>
            </div>
          </div>
        ))}
      </div>
      <p className="flex items-center gap-1.5 text-[12px] text-[var(--ink-secondary)]">
        <ItemIcon item="diamond-chest" size={20} />
        钻石宝箱 {fmt(stock["diamond-chest"])} 个（不计分、不开启）
      </p>
      {issue && <Alert tone="warn">{issue}</Alert>}
      {!issue && points > 0 && (
        <>
          <SendBreakdown plan={plan} />
          <ExchangePreview plan={plan} box={data.box} />
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
        <div>
          <strong className="text-[16px]">合计 {fmt(points || 0)} 分</strong>
          {points > 0 && goal > 0 && points !== goal && (
            <span className="ml-2 text-[var(--status-warn)]">
              {points > goal ? "超出" : "距目标还差"} {fmt(Math.abs(points - goal))} 分
            </span>
          )}
          {points > 0 && !issue && <Preview task="chest" credit={points} data={data} />}
        </div>
        <Button disabled={disabled || !!issue || !points} onClick={() => review(plan)}>
          核对开箱
        </Button>
      </div>
    </div>
  );
}

export function ConfirmSpend({
  input,
  data,
  cancel,
  start,
  disabled,
}: {
  input: StartSnowBatch;
  data: SnowOverview;
  cancel: () => void;
  start: (input: StartSnowBatch) => void;
  disabled: boolean;
}) {
  const { plan } = input;
  if (plan.task === "claim")
    return (
      <ClaimReview
        data={data}
        plan={plan}
        disabled={disabled || input.expectedProgress !== snowStartValue(data, plan)}
        cancel={cancel}
        confirm={() => start(input)}
      />
    );
  const steps = snowSteps(plan);
  const amounts = new Map<(typeof steps)[number]["key"], number>();
  for (const s of steps)
    if (s.key !== "box-points") amounts.set(s.key, (amounts.get(s.key) ?? 0) + s.count);
  const credit = steps.reduce((sum, s) => sum + s.credit, 0);
  const jar = plan.task === "jar";
  const gap = plan.task === "pack" ? 0 : snowProgress(plan.task, input.expectedProgress).gap;
  const exchanging = plan.task === "chest" && plan.exchange;
  const current = boxSeed(data);
  const stale =
    input.expectedProgress !== snowStartValue(data, plan) ||
    (plan.task === "chest" &&
      !plan.exchange &&
      SNOW_CHESTS.some(
        (r) =>
          !chestQuantityValid(
            r.itemId,
            data.stock[r.key],
            plan.counts[r.itemId],
            plan.batchSizes?.[2001],
          ),
      )) ||
    !!(
      exchanging &&
      (!current ||
        current.balance !== exchanging.balance ||
        current.lastReward !== exchanging.lastReward ||
        SNOW_CHESTS.some((r) => current.inventory[r.itemId] !== exchanging.inventory[r.itemId]))
    );
  return (
    <section className="space-y-4">
      <button
        type="button"
        className="inline-flex cursor-pointer items-center gap-1 text-[13px] text-[var(--accent-primary)]"
        onClick={cancel}
      >
        <ArrowLeft size={15} />
        返回修改
      </button>
      <div>
        <h3 className="text-[17px] font-semibold">
          {plan.task === "pack"
            ? "确认开启普通道具"
            : jar
              ? "确认收取全部可领盐罐"
              : "确认本次消耗"}
        </h3>
        <div className="my-3 flex flex-wrap gap-4 rounded-xl bg-[var(--surface-fill)] p-4 text-[15px]">
          {[...amounts].map(([key, count]) => (
            <Amount key={key} item={key} value={count} named />
          ))}
        </div>
        {plan.task === "pack" ? (
          <>
            <p className="mb-2 text-[13px]">
              一次开启 {fmt(plan.count)} 个，库存 {fmt(input.expectedProgress)} →{" "}
              {fmt(input.expectedProgress - plan.count)}。
            </p>
            <GoldPreview kind={plan.kind} count={plan.count} label="本次开启" />
          </>
        ) : (
          <Preview data={data} task={plan.task} credit={credit} />
        )}
        {credit > gap && (
          <p className="mt-1 text-[13px] text-[var(--status-warn)]">
            超出下档 {fmt(credit - gap)} {unit(plan.task)}，请核对数量。
          </p>
        )}
      </div>
      {plan.task === "chest" && plan.counts[2001] > 0 && (
        <p className="text-[13px] text-[var(--ink-secondary)]">
          开箱后余木箱 {fmt(data.stock["wooden-chest"] - plan.counts[2001])} 个（保留 ≥100）
        </p>
      )}
      <SendBreakdown plan={plan} />
      <ExchangePreview plan={plan} box={data.box} confirm />
      <Alert tone="warn">
        {stale ? (
          "进度或库存已变动，请返回重设。"
        ) : plan.task === "pack" ? (
          "确认后立即开启且不可撤销，超时仅核对库存不重发。"
        ) : (
          <>
            共 {steps.length} {exchanging ? "步（含兑换）" : "批"}
            ，确认后后台执行、已执行不可撤销，达档自动领奖。
          </>
        )}
      </Alert>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={cancel}>
          取消
        </Button>
        <Button disabled={disabled || stale} onClick={() => start(input)}>
          {plan.task === "pack"
            ? "确认开启"
            : jar
              ? "确认收取"
              : exchanging
                ? "确认兑换并开箱"
                : "确认消耗"}
        </Button>
      </div>
    </section>
  );
}

export function prepareSpend(data: SnowOverview, plan: SnowPlan) {
  return StartSnowBatchSchema.parse({
    activityId: SNOW_EVENT.id,
    requestId: generateResourceBatchRequestId(),
    expectedProgress: snowStartValue(data, plan),
    plan,
  });
}
