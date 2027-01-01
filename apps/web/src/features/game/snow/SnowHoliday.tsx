import { useEffect, useState } from "react";
import { ChevronDown, Clock3, ListChecks, RefreshCw, Snowflake } from "lucide-react";
import {
  SNOW_EVENT,
  SNOW_TASKS,
  snowIntervalMs,
  snowProgress,
  snowSteps,
  type SnowBatch,
  type SnowLog,
  type SnowTask,
  type StartSnowBatch,
} from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { H5LaunchModalContent } from "@/features/tokens/components/quick-actions/H5LaunchModalContent";
import type { QuickActionProps } from "@/features/tokens/components/quick-actions/quickActionShared";
import { closeGameWindow, focusGameWindow } from "../h5Window";
import { Amount, fmt, ItemIcon, itemInfo } from "./Item";
import { ChestCalculator, ConfirmSpend, prepareSpend, SpendTarget, type SpendProps } from "./Spend";
import { ClaimStatus, PendingRewards } from "./ClaimRewards";
import { Logs } from "./Logs";
import { PackPanel, ResourceTotals, GoldPreview } from "./Packs";
import { useSnow } from "./useSnow";

const tabs = ["雪山悬赏", "宝箱积分", "星愿悬赏", "开启道具", "活动统计", "消耗日志"] as const;
type Tab = (typeof tabs)[number];
const tasks = {
  recruit: ["招募悬赏", "recruit-token", "招募", "次"],
  chest: ["宝箱悬赏", "golden-chest", "开箱", "分"],
  catch: ["高级捕获", "gold-fishing-rod", "捕获", "次"],
  jar: ["盐罐悬赏", "jar", "收取", "个"],
  gold: ["金砖悬赏", "diamond", "去 H5", "金砖"],
} as const;
const time = (stamp: string) =>
  new Date(stamp).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

function Countdown() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);
  const minutes = Math.max(0, Math.ceil((SNOW_EVENT.closes - now) / 60000));
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] tabular-nums text-[var(--ink-secondary)]">
      <Clock3 size={14} />
      {now < SNOW_EVENT.opens
        ? "尚未开放"
        : minutes
          ? "剩余 " +
            Math.floor(minutes / 1440) +
            " 天 " +
            (Math.floor(minutes / 60) % 24) +
            " 小时 " +
            (minutes % 60) +
            " 分"
          : "悬赏已结束"}
    </span>
  );
}

function TierTable({
  task,
  current,
  wish,
  claimed,
}: {
  task: SnowTask;
  current: number;
  wish: boolean;
  claimed?: number | null;
}) {
  const result = snowProgress(task, current);
  return (
    <div className="mt-3 overflow-hidden rounded-xl border border-[var(--border-subtle)]">
      <div className="flex flex-wrap items-center gap-2 bg-[var(--surface-fill)] px-3 py-2 text-[12px]">
        剩余 {result.remaining} 档合计
        {wish ? (
          <Amount item={5311} value={result.remainingWishes} />
        ) : (
          <>
            <Amount item={5304} value={result.remainingGlobes} />
            <Amount item={5303} value={result.remainingGlobes * 2} />
          </>
        )}
      </div>
      <div className="max-h-60 overflow-y-auto">
        <table className="w-full text-left text-[12px] tabular-nums">
          <thead className="sticky top-0 bg-[var(--surface-tinted)] text-[var(--ink-secondary)]">
            <tr>
              <th className="py-2 pl-3">档位</th>
              <th>目标</th>
              <th>还差</th>
              <th>本档奖励</th>
            </tr>
          </thead>
          <tbody>
            {result.tiers.map((tier, i) => (
              <tr className="border-t border-[var(--border-subtle)]" key={tier.target}>
                <td className="py-2 pl-3">{i + 1}</td>
                <td>{fmt(tier.target)}</td>
                <td>
                  {current >= tier.target
                    ? claimed == null
                      ? "待核对"
                      : claimed > i
                        ? "已领取"
                        : "待领取"
                    : fmt(tier.target - current)}
                </td>
                <td>
                  <div className="flex flex-wrap gap-2">
                    {wish ? (
                      <Amount item={5311} value={tier.wish} />
                    ) : (
                      <>
                        <Amount item={5304} value={tier.globe} />
                        <Amount item={5303} value={tier.remote} />
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Missions({
  wish,
  loading,
  toH5,
  chest,
  ...props
}: SpendProps & {
  wish: boolean;
  loading: boolean;
  toH5: () => void;
  chest: () => void;
}) {
  const [editing, setEditing] = useState<SnowTask | null>(null);
  const [detail, setDetail] = useState<SnowTask | null>(null);
  const { data, disabled } = props;
  const counters = wish ? data.wishProgress : data.progress;
  if (!counters) return <Alert>游戏暂未返回星愿悬赏进度，请在 H5 中查看解锁状态。</Alert>;
  const totals = SNOW_TASKS.map((task) => snowProgress(task, counters[task]));
  const done = totals.reduce((n, t) => n + t.completed, 0);
  const claims = data.claimed?.[wish ? "wish" : "snow"];
  const claimedCount =
    claims && SNOW_TASKS.every((task) => claims[task] !== null)
      ? SNOW_TASKS.reduce((n, task) => n + (claims[task] ?? 0), 0)
      : null;
  const remaining = totals.reduce((n, t) => n + (wish ? t.remainingWishes : t.remainingGlobes), 0);
  return (
    <>
      {wish && (
        <div className="space-y-2 rounded-xl bg-[var(--surface-fill)] p-3 text-[12px] leading-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <b>解锁条件</b>
            {[5305, 5307, 5309].map((id) => (
              <Amount key={id} item={id} value={250} named />
            ))}
          </div>
          本期、2026 年中秋和端午三期各累计获得 250
          个对应金道具后解锁。星愿奖励仅按星愿页独立进度领取。
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--ink-secondary)]">
        <span className="inline-flex items-center gap-1">
          <ListChecks size={15} />
          已达成 {done} / 100 档{claimedCount !== null && <> · 已领 {claimedCount} 档</>}
        </span>
        <span className="inline-flex flex-wrap items-center gap-2">
          {wish ? "剩余档位奖励" : "剩余可得"}
          <Amount item={wish ? 5311 : 5304} value={remaining} />
          {!wish && <Amount item={5303} value={remaining * 2} />}
        </span>
      </div>
      {!claims && (
        <p className="text-[12px] text-[var(--ink-secondary)]">
          {loading
            ? "正在同步领取记录…"
            : "当前为历史快照，未包含领取记录。同步游戏后可查看待领档位。"}
        </p>
      )}
      <GoldPreview
        kind={wish ? "bottle" : "globe"}
        count={remaining}
        label={wish ? "解锁后剩余档位" : "剩余档位"}
      />
      <div className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
        {SNOW_TASKS.map((task, i) => {
          const [name, key, verb, unit] = tasks[task];
          const current = counters[task];
          const { next, remaining, gap } = totals[i]!;
          const value = key === "jar" ? data.jars : task === "chest" ? null : data.stock[key];
          const isOpen = editing === task;
          const details = detail === task;
          return (
            <div key={task} className="py-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 sm:grid-cols-[minmax(0,1fr)_176px_80px]">
                <button
                  type="button"
                  className="flex min-w-0 cursor-pointer items-center gap-2.5 text-left max-sm:col-span-2"
                  onClick={() => setDetail(details ? null : task)}
                  aria-expanded={details}
                  aria-label={name + "全部档位"}
                >
                  <ItemIcon item={key} size={36} />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="flex flex-wrap items-center justify-between gap-x-2">
                      <span className="inline-flex items-center gap-1 text-[14px] font-semibold">
                        {name}
                        <ChevronDown size={14} className={details ? "rotate-180" : ""} />
                      </span>
                      <span className="text-[12px] font-medium text-[var(--accent-primary)]">
                        {next ? "还差 " + fmt(gap) + " " + unit : "全部达成"}
                      </span>
                    </span>
                    <span className="block h-1.5 overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                      <span
                        className="block h-full rounded-full bg-[var(--accent-primary)]"
                        style={{
                          width: (next ? Math.min(100, (current / next.target) * 100) : 100) + "%",
                        }}
                      />
                    </span>
                    <span className="flex flex-wrap items-center justify-between gap-x-1 text-[11px] tabular-nums text-[var(--ink-secondary)]">
                      <span>
                        {fmt(current)} / {fmt(next?.target ?? totals[i]!.tiers.at(-1)!.target)} · 余{" "}
                        {remaining} 档
                      </span>
                      {!wish && task !== "chest" && (
                        <span>
                          {task === "jar" ? "可收" : "持有"} {value === null ? "—" : fmt(value)}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
                <div className="flex items-center gap-2 text-[12px] sm:justify-center">
                  {next ? (
                    <>
                      <span className="text-[var(--ink-secondary)]">下档</span>
                      {wish ? (
                        <Amount item={5311} value={next.wish} />
                      ) : (
                        <>
                          <Amount item={5304} value={next.globe} />
                          <Amount item={5303} value={next.remote} />
                        </>
                      )}
                    </>
                  ) : (
                    <span className="text-[var(--ink-secondary)]">已完成</span>
                  )}
                </div>
                {wish ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setDetail(details ? null : task)}
                  >
                    {details ? "收起" : "档位"}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant={task === "gold" ? "secondary" : "outline"}
                    disabled={
                      task === "gold"
                        ? disabled
                        : task === "chest"
                          ? false
                          : disabled || !next || (task === "jar" && !data.jars)
                    }
                    onClick={() =>
                      task === "gold"
                        ? toH5()
                        : task === "chest"
                          ? chest()
                          : setEditing(isOpen ? null : task)
                    }
                  >
                    {isOpen ? "收起" : verb}
                  </Button>
                )}
              </div>
              {isOpen && !wish && task !== "chest" && task !== "gold" && (
                <SpendTarget task={task} {...props} />
              )}
              <PendingRewards {...props} task={task} track={wish ? "wish" : "snow"} />
              {details && (
                <TierTable
                  task={task}
                  current={current}
                  wish={wish}
                  claimed={data.claimed?.[wish ? "wish" : "snow"][task]}
                />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

function Pace({ batch }: { batch: SnowBatch }) {
  if (batch.input.plan.task === "claim") return null;
  if (batch.input.plan.task === "pack")
    return (
      <p className="mt-1 text-[12px] text-[var(--ink-secondary)]">
        每批最多 30 个，末批按剩余数量开启
      </p>
    );
  const clock = batch.cooldown;
  const rod = batch.input.plan.task === "catch";
  if (!clock && !rod) return null;
  return (
    <p className="mt-1 text-[12px] text-[var(--ink-secondary)]">
      {rod && "黄金鱼竿 · 全天 1 秒一批"}
      {!rod && clock && (
        <>
          {time(clock.receivedAt)} {clock.task === "chest" ? "开箱" : "招募"}回包 ·{" "}
          {clock.seconds === null
            ? "未报告冷却"
            : clock.seconds === 0
              ? "未限速"
              : "冷却 " + clock.seconds + " 秒"}
          {" · "}间隔 {snowIntervalMs(clock.seconds) / 1000} 秒
        </>
      )}
    </p>
  );
}

export function SnowHoliday({ role, onClose }: QuickActionProps) {
  const [tab, setTab] = useState<Tab>("雪山悬赏");
  const [confirm, setConfirm] = useState<StartSnowBatch | null>(null);
  const [launch, setLaunch] = useState(false);
  const {
    batch,
    overview,
    h5,
    refresh,
    busy,
    disabled,
    running,
    control,
    loading,
    logs,
    totals,
    error,
  } = useSnow(role.id);
  function toH5() {
    if (h5) {
      focusGameWindow(role.id);
      onClose();
    } else setLaunch(true);
  }
  if (launch)
    return (
      <div className="space-y-3">
        <Button size="sm" variant="secondary" onClick={() => setLaunch(false)}>
          返回悬赏
        </Button>
        <H5LaunchModalContent role={role} onClose={onClose} />
      </div>
    );
  const panels: SpendProps | null = overview
    ? {
        data: overview,
        disabled: disabled || Date.now() >= SNOW_EVENT.closes,
        review: (plan) => setConfirm(prepareSpend(overview, plan)),
      }
    : null;
  const steps = batch ? snowSteps(batch.input.plan) : [];
  const pending = batch?.inFlight;
  const used = new Map<SnowLog["key"], number>();
  for (const step of steps.slice(0, batch?.completed ?? 0))
    used.set(step.key, (used.get(step.key) ?? 0) + step.count);
  const wish = tab === "星愿悬赏";
  const inventory = wish ? [5311, 5310] : [5304, 5305, 5303];
  return (
    <div className="min-w-0 space-y-3.5 text-[var(--ink-primary)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5">
          <Snowflake className="text-[var(--accent-primary)]" size={19} />
          <Countdown />
        </span>
        <div className="flex items-center gap-2">
          {overview && (
            <span className="text-[11px] text-[var(--ink-secondary)]">
              {time(overview.sampledAt)} 更新
            </span>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !!confirm}
            onClick={() => void refresh()}
          >
            <RefreshCw
              size={14}
              className={loading ? "animate-spin motion-reduce:animate-none" : ""}
            />
            {h5 ? "刷新记录" : "刷新"}
          </Button>
        </div>
      </div>
      <div className="flex rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] py-3">
        {inventory.map((id) => (
          <div
            key={id}
            className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 border-l border-[var(--border-subtle)] first:border-l-0 sm:flex-row sm:gap-3"
          >
            <ItemIcon item={id} size={40} />
            <div className="text-center sm:text-left">
              <div className="text-[12px] text-[var(--ink-secondary)]">{itemInfo(id).label}</div>
              <div className="text-[17px] font-semibold tabular-nums">
                {overview ? fmt(overview.items[id]!) : "—"}
              </div>
            </div>
          </div>
        ))}
      </div>
      {h5 && (
        <Alert>
          <p>该角色正在运行 H5。收起游戏仍会占用角色，结束后可刷新进度并消耗。</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="secondary" onClick={toH5}>
              返回 H5
            </Button>
            <Button size="sm" variant="outline" onClick={() => closeGameWindow(role.id)}>
              结束 H5 并同步
            </Button>
          </div>
        </Alert>
      )}
      {error && <Alert tone="danger">{error.message}。请先刷新并核对消耗记录。</Alert>}
      {batch && !confirm && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-fill)] px-3 py-2.5 text-[13px]"
        >
          <div>
            <b>
              {batch.input.plan.task === "pack"
                ? "开启" + itemInfo(batch.input.plan.kind).label
                : batch.input.plan.task === "claim"
                  ? "补领悬赏"
                  : tasks[batch.input.plan.task][0]}{" "}
              ·{" "}
              {
                {
                  running: "执行中",
                  stopping: "停止中",
                  completed: "已完成",
                  stopped: "已停止",
                  interrupted: "已中断",
                }[batch.status]
              }
            </b>
            {batch.input.plan.task !== "claim" && (
              <>
                {" · "}已核实 {batch.completed} / {steps.length}{" "}
                {steps.some((s) => s.key === "box-points") ? "步" : "批"}
              </>
            )}
            <ClaimStatus batch={batch} />
            {pending && (
              <span className="ml-2">
                待核对 <Amount item={pending.key} value={pending.count} named />
              </span>
            )}
            {used.size > 0 && (
              <div className="mt-1 flex flex-wrap items-center gap-x-3 text-[12px]">
                {batch.input.plan.task === "jar" ? "本次已收取" : "本次已消耗"}
                {[...used].map(([key, count]) => (
                  <Amount key={key} item={key} value={count} named />
                ))}
              </div>
            )}
            <Pace batch={batch} />
            {batch.message && <p className="mt-1 text-[var(--status-warn)]">{batch.message}</p>}
          </div>
          {running ? (
            <Button
              variant="danger"
              size="sm"
              disabled={batch.status === "stopping" || control.isPending}
              onClick={() => control.mutate(batch.input.requestId)}
            >
              停止后续批次
            </Button>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setConfirm(null);
                setTab("消耗日志");
              }}
            >
              查看日志
            </Button>
          )}
        </div>
      )}
      {confirm && panels && (
        <ConfirmSpend
          input={confirm}
          data={panels.data}
          disabled={panels.disabled}
          cancel={() => setConfirm(null)}
          start={(input) => {
            control.mutate(input, {
              onSettled: () => {
                setConfirm(null);
                setTab("消耗日志");
              },
            });
          }}
        />
      )}
      <div hidden={!!confirm} className="space-y-3.5">
        <nav
          aria-label="活动功能"
          className="grid grid-cols-3 rounded-xl bg-[var(--surface-fill)] p-1 sm:grid-cols-6"
        >
          {tabs.map((label) => (
            <button
              type="button"
              key={label}
              aria-pressed={label === tab}
              onClick={() => setTab(label)}
              className={
                "min-h-9 flex-1 cursor-pointer rounded-[9px] text-[12px] font-semibold sm:text-[13px] " +
                (tab === label
                  ? "bg-[var(--surface-panel)] text-[var(--accent-primary)] shadow-xs"
                  : "text-[var(--ink-secondary)]")
              }
            >
              {label}
            </button>
          ))}
        </nav>
        {tab === "活动统计" ? (
          <ResourceTotals totals={totals} data={overview} />
        ) : tab === "消耗日志" ? (
          <Logs logs={logs} />
        ) : panels ? (
          tab === "开启道具" ? (
            <PackPanel {...panels} totals={totals} />
          ) : tab === "宝箱积分" ? (
            <ChestCalculator {...panels} />
          ) : (
            <Missions
              key={tab}
              {...panels}
              wish={wish}
              loading={loading}
              toH5={toH5}
              chest={() => setTab("宝箱积分")}
            />
          )
        ) : (
          <p className="py-6 text-center text-[13px] text-[var(--ink-secondary)]">
            {loading ? "正在核对悬赏与背包…" : "同步角色后可查看任务进度和库存。"}
          </p>
        )}
        <p className="text-[12px] leading-5 text-[var(--ink-secondary)]">
          {tab === "开启道具" || tab === "活动统计"
            ? "累计获得按本期已同步的库存变化记录。两次同步之间已获得又用掉的道具可能无法计入。"
            : wish
              ? "许愿瓶有机会开出金许愿瓶。持有量与历史累计获得量分开计算。"
              : "开箱、招募按游戏冷却加 0.5 秒，最短 1 秒。黄金鱼竿全天 1 秒一批。木箱每批 100 个，其他悬赏消耗每批 30 个。每批核实后自动领取本项已达档奖励。"}
        </p>
      </div>
    </div>
  );
}
